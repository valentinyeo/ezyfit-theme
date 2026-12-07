#!/usr/bin/env node
// Wiper fitment compiler for the wiper-only store.
// Maps each car (make -> model -> year) to the real physical blade SKUs Matt stocks in the warehouse,
// plus the adaptor code, the reusable kit photo and the fitting video for that adaptor.
// Zero dependencies, Node 22 ESM.
//
//   node scripts/build-wiper-fitment.mjs --build      write assets/wiper-fitment-index.json + the two docs/ CSVs
//   node scripts/build-wiper-fitment.mjs --self-test  prove the mapping, the failures and the cart payloads
//
// The CSV tables in data/ are the only input. Nothing here knows about a live store, so a bad row fails
// at build time with the file, the row number and the size that is missing, never at the shopper's click.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { finderSelfTest } from './wiper-finder-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PATHS = {
  skus: 'data/wiper-skus.example.csv',
  adaptors: 'data/wiper-adaptors.example.csv',
  vehicles: 'data/wiper-vehicles.example.csv',
  index: 'assets/wiper-fitment-index.json',
  shopifySkus: 'docs/wiper-shopify-skus.csv',
  review: 'docs/wiper-staff-review-sheet.csv',
};

const POSITIONS = ['front', 'rear'];
const BLADE_SLOTS = ['driver', 'passenger', 'rear'];
const SLOT_LABEL = { driver: 'Driver', passenger: 'Passenger', rear: 'Rear' };
const SLOT_POSITION = { driver: 'front', passenger: 'front', rear: 'rear' };
const INDEX_VERSION = 1;

// A thrown bundle of every row-level problem found in one compile, so one build reports them all.
export class FitmentError extends Error {
  constructor(errors) {
    super(errors.map((e) => e.message).join('\n'));
    this.name = 'FitmentError';
    this.errors = errors;
  }
}

function problem(code, file, line, message) {
  return { code, file, line, message };
}

function quote(value) {
  const s = value == null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(headers, rows) {
  const lines = [headers.map(quote).join(',')];
  for (const row of rows) lines.push(headers.map((h) => quote(row[h])).join(','));
  return lines.join('\n') + '\n';
}

function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ---------------------------------------------------------------------------------------------------------------
// CSV. RFC 4180 quoting, CRLF, BOM, blank lines. Each row carries _line, its 1-based line in the file, so a
// failure can name the row a human will look at instead of "row 7 of the parsed array".

export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let fields = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  let sawAnything = false;

  const endField = () => { fields.push(field); field = ''; };
  const endRow = () => {
    endField();
    if (sawAnything || fields.some((f) => f !== '')) rows.push({ fields, line: rowLine });
    fields = [];
    sawAnything = false;
    rowLine = line;
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
      continue;
    }
    if (c === '"') { quoted = true; sawAnything = true; continue; }
    if (c === ',') { endField(); sawAnything = true; continue; }
    if (c === '\r') continue;
    if (c === '\n') { line++; endRow(); rowLine = line; continue; }
    field += c;
    if (c.trim() !== '') sawAnything = true;
  }
  if (quoted) throw new Error('CSV has an unterminated quoted field');
  if (field !== '' || fields.length) endRow();

  const header = rows.shift();
  if (!header) return { headers: [], rows: [] };
  const headers = header.fields.map((h) => h.trim());
  const out = [];
  for (const row of rows) {
    if (row.fields.every((f) => f.trim() === '')) continue;
    const record = { _line: row.line };
    headers.forEach((h, idx) => { record[h] = (row.fields[idx] ?? '').trim(); });
    out.push(record);
  }
  return { headers, rows: out };
}

function requireHeaders(parsed, file, needed) {
  const missing = needed.filter((h) => !parsed.headers.includes(h));
  if (missing.length) {
    throw new FitmentError([
      problem('missing-columns', file, 1, `${file} row 1: missing column(s) ${missing.join(', ')}`),
    ]);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Tables in, one index out.

function readTable(input, key, file, needed, errors) {
  try {
    const parsed = parseCsv(input[key]);
    requireHeaders(parsed, file, needed);
    return parsed.rows;
  } catch (e) {
    if (e instanceof FitmentError) { errors.push(...e.errors); return []; }
    errors.push(problem('unreadable-csv', file, null, `${file}: ${e.message}`));
    return [];
  }
}

// "0000000000000" and "" both mean Matt has not bound a Shopify variant yet. Null travels to the storefront,
// which then shows the matched SKUs instead of posting a dead variant id.
function normalizeVariantId(raw) {
  const digits = String(raw ?? '').replace(/^gid:\/\/shopify\/ProductVariant\//, '').replace(/\D/g, '');
  if (!digits || /^0+$/.test(digits)) return null;
  return digits;
}

function parseSkuTable(rows, file, errors) {
  const byPositionSize = new Map();
  const seenSku = new Set();
  for (const row of rows) {
    const where = `${file} row ${row._line}`;
    const sku = row.sku;
    const position = (row.position || '').toLowerCase();
    const sizeIn = Number(row.size_in);
    const priceAud = Number(row.price_aud);
    if (!sku) { errors.push(problem('missing-sku', file, row._line, `${where}: sku is empty`)); continue; }
    if (seenSku.has(sku)) { errors.push(problem('duplicate-sku', file, row._line, `${where}: sku ${sku} appears twice`)); continue; }
    seenSku.add(sku);
    if (!POSITIONS.includes(position)) {
      errors.push(problem('bad-position', file, row._line, `${where}: position "${row.position}" is not front or rear`));
      continue;
    }
    if (!Number.isInteger(sizeIn) || sizeIn <= 0) {
      errors.push(problem('bad-size', file, row._line, `${where}: size_in "${row.size_in}" is not a whole number of inches`));
      continue;
    }
    if (!Number.isFinite(priceAud) || priceAud <= 0) {
      errors.push(problem('bad-price', file, row._line, `${where}: price_aud "${row.price_aud}" is not a positive amount`));
      continue;
    }
    const key = `${position}:${sizeIn}`;
    if (byPositionSize.has(key)) {
      errors.push(problem('duplicate-size', file, row._line, `${where}: ${sizeIn} in ${position} is already mapped to ${byPositionSize.get(key).sku}`));
      continue;
    }
    byPositionSize.set(key, {
      sku,
      position,
      sizeIn,
      priceAud: Math.round(priceAud * 100) / 100,
      variantId: normalizeVariantId(row.variant_id),
    });
  }
  return byPositionSize;
}

function parseAdaptorTable(rows, file, errors) {
  const byCode = new Map();
  for (const row of rows) {
    const where = `${file} row ${row._line}`;
    const code = (row.connector_code || '').toLowerCase();
    if (!code) { errors.push(problem('missing-connector-code', file, row._line, `${where}: connector_code is empty`)); continue; }
    if (byCode.has(code)) { errors.push(problem('duplicate-connector', file, row._line, `${where}: connector_code ${code} appears twice`)); continue; }
    if (!row.adaptor_sku) { errors.push(problem('missing-adaptor-sku', file, row._line, `${where}: adaptor_sku is empty for connector ${code}`)); continue; }
    byCode.set(code, {
      connectorCode: code,
      adaptorSku: row.adaptor_sku,
      adaptorLabel: row.adaptor_label || row.adaptor_sku,
      kitImageUrl: row.kit_image_url || '',
      installVideoUrl: row.install_video_url || '',
    });
  }
  return byCode;
}

function buildBlade(slot, sizeIn, skus) {
  const key = `${SLOT_POSITION[slot]}:${sizeIn}`;
  const matched = skus.get(key);
  if (!matched) return null;
  return {
    position: slot,
    sizeIn: matched.sizeIn,
    sku: matched.sku,
    variantId: matched.variantId,
    priceAud: matched.priceAud,
  };
}

/**
 * Compile the three tables into the storefront index plus the two review/import tables.
 * Row-level problems come back in `errors`; `strict` also throws so a build cannot ship a broken index.
 */
export function compileFitment(input, options = {}) {
  const strict = options.strict !== false;
  const sources = { skus: PATHS.skus, adaptors: PATHS.adaptors, vehicles: PATHS.vehicles, ...(options.sources || {}) };
  const errors = [];
  const warnings = [];

  const skuRows = readTable(input, 'skusCsv', sources.skus, ['sku', 'position', 'size_in', 'price_aud', 'variant_id'], errors);
  const adaptorRows = readTable(input, 'adaptorsCsv', sources.adaptors, ['connector_code', 'adaptor_sku', 'adaptor_label', 'kit_image_url', 'install_video_url'], errors);
  const vehicleRows = readTable(input, 'vehiclesCsv', sources.vehicles, ['make', 'model', 'year_from', 'year_to', 'driver_size_in', 'passenger_size_in', 'rear_size_in', 'connector_code'], errors);

  const skus = parseSkuTable(skuRows, sources.skus, errors);
  const adaptors = parseAdaptorTable(adaptorRows, sources.adaptors, errors);

  const vehicles = [];
  const reviewRows = [];
  const ids = new Set();

  for (const row of vehicleRows) {
    const file = sources.vehicles;
    const where = `${file} row ${row._line}`;
    const make = row.make;
    const model = row.model;
    const yearFrom = Number(row.year_from);
    const yearTo = Number(row.year_to);
    const connectorCode = (row.connector_code || '').toLowerCase();
    if (!make || !model) { errors.push(problem('missing-vehicle-name', file, row._line, `${where}: make and model are required`)); continue; }
    if (!Number.isInteger(yearFrom) || !Number.isInteger(yearTo) || yearFrom > yearTo) {
      errors.push(problem('bad-years', file, row._line, `${where}: year_from/year_to "${row.year_from}"/"${row.year_to}" is not a valid year range`));
      continue;
    }
    if (yearTo - yearFrom > 40) {
      errors.push(problem('bad-years', file, row._line, `${where}: ${yearFrom}-${yearTo} spans more than 40 years, check the row`));
      continue;
    }

    const label = `${make} ${model} ${yearFrom}-${yearTo}`;
    let adaptor = adaptors.get(connectorCode);
    if (!adaptor) {
      const message = `${where} (${label}): connector_code "${row.connector_code}" is not in ${sources.adaptors}`;
      if (strict) errors.push(problem('unknown-connector', file, row._line, message));
      else warnings.push(problem('unknown-connector', file, row._line, `${message}; flagged for review`));
      adaptor = {
        connectorCode: connectorCode || 'unknown',
        adaptorSku: '',
        adaptorLabel: `Unknown connector (${row.connector_code || 'blank'})`,
        kitImageUrl: '',
        installVideoUrl: '',
      };
    }

    const wanted = { driver: Number(row.driver_size_in), passenger: Number(row.passenger_size_in) };
    if (row.rear_size_in !== '' && row.rear_size_in != null) wanted.rear = Number(row.rear_size_in);

    const blades = {};
    let ok = true;
    for (const slot of Object.keys(wanted)) {
      const sizeIn = wanted[slot];
      if (!Number.isInteger(sizeIn) || sizeIn <= 0) {
        errors.push(problem('bad-size', file, row._line, `${where} (${label}): ${slot}_size_in "${row[`${slot}_size_in`]}" is not a whole number of inches`));
        ok = false;
        continue;
      }
      const blade = buildBlade(slot, sizeIn, skus);
      if (!blade) {
        const wantedPosition = SLOT_POSITION[slot];
        errors.push(problem('missing-blade-sku', file, row._line,
          `${where} (${label}): no ${wantedPosition} blade SKU for ${sizeIn} in - add a row with position=${wantedPosition} and size_in=${sizeIn} to ${sources.skus}`));
        ok = false;
        continue;
      }
      blades[slot] = blade;
    }
    if (!ok) continue;

    const id = slug(`${make}-${model}-${yearFrom}-${yearTo}`);
    if (ids.has(id)) {
      errors.push(problem('duplicate-vehicle', file, row._line, `${where}: ${label} is listed twice`));
      continue;
    }
    ids.add(id);

    const rowWarnings = [];
    if (!adaptor.kitImageUrl) rowWarnings.push('kit photo missing');
    if (!adaptor.installVideoUrl) rowWarnings.push('fitting video missing');
    if (adaptor.installVideoUrl && /PLACEHOLDER/i.test(adaptor.installVideoUrl)) rowWarnings.push('fitting video is a placeholder');
    const bound = Object.values(blades).every((b) => b.variantId);
    if (!bound) rowWarnings.push('Shopify variant IDs not bound yet');

    const years = [];
    for (let y = yearFrom; y <= yearTo; y++) years.push(y);

    const priceAud = Math.round(BLADE_SLOTS.reduce((sum, slot) => sum + (blades[slot] ? blades[slot].priceAud : 0), 0) * 100) / 100;
    const vehicle = {
      id,
      make,
      model,
      yearFrom,
      yearTo,
      years,
      connectorCode: adaptor.connectorCode,
      adaptorSku: adaptor.adaptorSku,
      adaptorLabel: adaptor.adaptorLabel,
      kitImageUrl: adaptor.kitImageUrl,
      installVideoUrl: adaptor.installVideoUrl,
      blades,
      frontPairPriceAud: Math.round(((blades.driver?.priceAud || 0) + (blades.passenger?.priceAud || 0)) * 100) / 100,
      setPriceAud: priceAud,
      variantIdsBound: bound,
      needsReview: rowWarnings.length > 0,
      notes: row.notes || '',
    };
    vehicles.push(vehicle);

    reviewRows.push({
      status: rowWarnings.length ? 'NEEDS REVIEW' : 'READY',
      make,
      model,
      years: `${yearFrom}-${yearTo}`,
      driver_in: `${blades.driver.sizeIn}"`,
      driver_sku: blades.driver.sku,
      passenger_in: `${blades.passenger.sizeIn}"`,
      passenger_sku: blades.passenger.sku,
      rear_in: blades.rear ? `${blades.rear.sizeIn}"` : '',
      rear_sku: blades.rear ? blades.rear.sku : '',
      connector_code: vehicle.connectorCode,
      adaptor_sku: vehicle.adaptorSku,
      adaptor_label: vehicle.adaptorLabel,
      kit_image_url: vehicle.kitImageUrl,
      install_video_url: vehicle.installVideoUrl,
      variant_ids_bound: bound ? 'yes' : 'no',
      review_notes: rowWarnings.join('; '),
      notes: vehicle.notes,
    });
  }

  vehicles.sort((a, b) => a.make.localeCompare(b.make) || a.model.localeCompare(b.model) || a.yearFrom - b.yearFrom);

  const adaptorIndex = {};
  for (const code of [...adaptors.keys()].sort()) adaptorIndex[code] = adaptors.get(code);

  const skuIndex = [...skus.values()]
    .sort((a, b) => a.position.localeCompare(b.position) || a.sizeIn - b.sizeIn)
    .map((s) => ({ sku: s.sku, position: s.position, sizeIn: s.sizeIn, priceAud: s.priceAud, variantId: s.variantId }));

  const result = {
    index: {
      version: INDEX_VERSION,
      currency: 'AUD',
      sources: { skus: sources.skus, adaptors: sources.adaptors, vehicles: sources.vehicles },
      adaptors: adaptorIndex,
      skus: skuIndex,
      vehicles,
    },
    errors,
    warnings,
    reviewRows,
    shopifyRows: skuIndex.map(shopifyRow),
  };

  if (strict && errors.length) throw new FitmentError(errors);
  return result;
}

// One product per blade size, so Shopify deducts the exact blade Matt pulls off the shelf.
function shopifyRow(sku) {
  const side = sku.position === 'front' ? 'Front' : 'Rear';
  return {
    Handle: `wiper-blade-${sku.sizeIn}-inch-${sku.position}`,
    Title: `Wiper Blade ${sku.sizeIn}" ${side}`,
    'Body (HTML)': '',
    Vendor: 'EZYFIT',
    Type: 'Wiper Blade',
    Tags: `Wiper Blade, ${side}, ${sku.sizeIn} inch`,
    Published: 'TRUE',
    'Option1 Name': 'Size',
    'Option1 Value': `${sku.sizeIn}" ${side}`,
    'Variant SKU': sku.sku,
    'Variant Grams': 250,
    'Variant Inventory Tracker': 'shopify',
    'Variant Inventory Qty': 0,
    'Variant Inventory Policy': 'deny',
    'Variant Fulfillment Service': 'manual',
    'Variant Price': sku.priceAud.toFixed(2),
    'Variant Requires Shipping': 'TRUE',
    'Variant Taxable': 'TRUE',
    'Variant Barcode': '',
    'Image Src': '',
  };
}

const SHOPIFY_HEADERS = ['Handle', 'Title', 'Body (HTML)', 'Vendor', 'Type', 'Tags', 'Published', 'Option1 Name', 'Option1 Value', 'Variant SKU', 'Variant Grams', 'Variant Inventory Tracker', 'Variant Inventory Qty', 'Variant Inventory Policy', 'Variant Fulfillment Service', 'Variant Price', 'Variant Requires Shipping', 'Variant Taxable', 'Variant Barcode', 'Image Src'];
const REVIEW_HEADERS = ['status', 'make', 'model', 'years', 'driver_in', 'driver_sku', 'passenger_in', 'passenger_sku', 'rear_in', 'rear_sku', 'connector_code', 'adaptor_sku', 'adaptor_label', 'kit_image_url', 'install_video_url', 'variant_ids_bound', 'review_notes', 'notes'];

export function serializeIndex(index) {
  return JSON.stringify(index, null, 2) + '\n';
}

export function renderShopifyCsv(shopifyRows) {
  return toCsv(SHOPIFY_HEADERS, shopifyRows);
}

export function renderReviewCsv(reviewRows) {
  return toCsv(REVIEW_HEADERS, reviewRows);
}

// ---------------------------------------------------------------------------------------------------------------
// Cart payload. One physical blade per line, so stock leaves the warehouse and the packing slip prints SKUs.

function positionLabel(position) {
  return SLOT_LABEL[position] || position;
}

export function buildCartItemsForVehicle(vehicle, options = {}) {
  if (!vehicle || !vehicle.blades) throw new Error('buildCartItemsForVehicle needs a compiled vehicle');
  const includeRear = options.includeRear === true;
  const year = Number.isInteger(options.year) ? options.year : vehicle.yearTo;
  const fitsVehicle = `${year} ${vehicle.make} ${vehicle.model}`;
  const slots = includeRear ? ['driver', 'passenger', 'rear'] : ['driver', 'passenger'];
  const items = [];
  for (const slot of slots) {
    const blade = vehicle.blades[slot];
    if (!blade) continue;
    items.push({
      id: blade.variantId,
      quantity: 1,
      properties: {
        'Fits Vehicle': fitsVehicle,
        Adaptor: vehicle.adaptorLabel,
        Position: positionLabel(slot),
      },
      sku: blade.sku,
      sizeIn: blade.sizeIn,
    });
  }
  return items;
}

export function hasUnboundVariants(items) {
  return items.some((item) => !item.id);
}

// The storefront only needs the payload fields; sku and sizeIn ride along for the preview message and the
// packing-slip check, so strip them here rather than trusting the section to remember.
export function cartPayload(items) {
  return items.map((item) => ({ id: item.id, quantity: item.quantity, properties: item.properties }));
}

// ---------------------------------------------------------------------------------------------------------------
// CLI

function readInputs() {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  return { skusCsv: read(PATHS.skus), adaptorsCsv: read(PATHS.adaptors), vehiclesCsv: read(PATHS.vehicles) };
}

function writeFile(rel, contents) {
  const abs = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, contents);
  return `${rel} (${contents.length} bytes)`;
}

function build() {
  let compiled;
  try {
    compiled = compileFitment(readInputs());
  } catch (e) {
    if (e instanceof FitmentError) {
      console.error(`BUILD FAILED: ${e.errors.length} problem(s) in the tables.`);
      for (const err of e.errors) console.error(`  [${err.code}] ${err.message}`);
      return 1;
    }
    throw e;
  }
  const written = [
    writeFile(PATHS.index, serializeIndex(compiled.index)),
    writeFile(PATHS.shopifySkus, renderShopifyCsv(compiled.shopifyRows)),
    writeFile(PATHS.review, renderReviewCsv(compiled.reviewRows)),
  ];
  for (const line of written) console.log(`wrote ${line}`);
  const unbound = compiled.index.vehicles.filter((v) => !v.variantIdsBound).length;
  console.log(`fitment index: ${compiled.index.vehicles.length} vehicles, ${compiled.index.skus.length} blade SKUs, ${Object.keys(compiled.index.adaptors).length} adaptors`);
  console.log(`review: ${compiled.reviewRows.filter((r) => r.status === 'NEEDS REVIEW').length} row(s) need review, ${unbound} vehicle(s) have unbound Shopify variant IDs`);
  return 0;
}

export async function selfTest() {
  const checks = [];
  const check = async (name, fn) => {
    try { await fn(); checks.push({ name, ok: true }); } catch (e) { checks.push({ name, ok: false, error: e.message }); }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  const equal = (actual, expected, msg) => assert(actual === expected, `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  const deepEqual = (actual, expected, msg) => assert(JSON.stringify(actual) === JSON.stringify(expected), `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);

  const real = readInputs();

  await check('parseCsv keeps quoted commas, escaped quotes, blank lines and row numbers', () => {
    const parsed = parseCsv('\uFEFFa,b\r\n"x,1","he said ""no"""\n\nc,d\n');
    deepEqual(parsed.headers, ['a', 'b'], 'headers');
    equal(parsed.rows.length, 2, 'row count');
    equal(parsed.rows[0].a, 'x,1', 'quoted comma');
    equal(parsed.rows[0].b, 'he said "no"', 'escaped quote');
    equal(parsed.rows[0]._line, 2, 'first data row line');
    equal(parsed.rows[1]._line, 4, 'blank line is skipped but counted');
  });

  await check('every example vehicle resolves 2 or 3 real blade SKUs', () => {
    const { index } = compileFitment(real);
    equal(index.vehicles.length, 12, 'vehicle count');
    for (const v of index.vehicles) {
      const count = Object.keys(v.blades).length;
      assert(count === 2 || count === 3, `${v.id} resolved ${count} blades`);
      for (const blade of Object.values(v.blades)) {
        assert(/^WW-[FR]-\d+$/.test(blade.sku), `${v.id} got a non-blade SKU ${blade.sku}`);
        equal(blade.sizeIn, Number(blade.sku.split('-')[2]), `${v.id} ${blade.position} size matches its SKU`);
      }
      equal(v.blades.driver.position, 'driver', 'driver slot');
      assert(v.blades.passenger.position === 'passenger', `${v.id} passenger slot`);
      assert(!v.blades.rear || v.blades.rear.position === 'rear', `${v.id} rear slot`);
    }
  });

  await check('Front Pair gives 2 items and Front & Rear gives 3, each with vehicle and adaptor properties', () => {
    const { index } = compileFitment(real);
    const rav4 = index.vehicles.find((v) => v.model === 'RAV4');
    const pair = buildCartItemsForVehicle(rav4, { year: 2022, includeRear: false });
    const full = buildCartItemsForVehicle(rav4, { year: 2022, includeRear: true });
    equal(pair.length, 2, 'front pair item count');
    equal(full.length, 3, 'front and rear item count');
    deepEqual(pair.map((i) => i.properties.Position), ['Driver', 'Passenger'], 'pair positions');
    deepEqual(full.map((i) => i.properties.Position), ['Driver', 'Passenger', 'Rear'], 'full positions');
    equal(pair[0].properties['Fits Vehicle'], '2022 Toyota RAV4', 'fits vehicle property');
    equal(pair[0].properties.Adaptor, 'Pinch Tab', 'adaptor property');
    deepEqual(Object.keys(pair[0].properties), ['Fits Vehicle', 'Adaptor', 'Position'], 'property order');
    deepEqual(pair.map((i) => i.sku), ['WW-F-26', 'WW-F-16'], 'pair SKUs');
    deepEqual(full.map((i) => i.sku), ['WW-F-26', 'WW-F-16', 'WW-R-12'], 'full SKUs');
    equal(pair[0].quantity, 1, 'quantity');
    deepEqual(cartPayload(pair)[0], { id: null, quantity: 1, properties: { 'Fits Vehicle': '2022 Toyota RAV4', Adaptor: 'Pinch Tab', Position: 'Driver' } }, 'payload strips preview fields');
  });

  await check('a ute with no rear blade still gives 2 items when Front & Rear is chosen', () => {
    const { index } = compileFitment(real);
    const hilux = index.vehicles.find((v) => v.model === 'Hilux');
    equal(hilux.blades.rear, undefined, 'no rear blade on a ute');
    equal(buildCartItemsForVehicle(hilux, { includeRear: true }).length, 2, 'still a front pair');
  });

  await check('bound variant IDs reach the payload, placeholders stay unbound', () => {
    const skusCsv = real.skusCsv.replace('WW-F-24,front,24,26.95,0000000000000', 'WW-F-24,front,24,26.95,4455667788990');
    assert(skusCsv !== real.skusCsv, 'the fixture bound one variant id');
    const compiled = compileFitment({ ...real, skusCsv });
    const hilux = compiled.index.vehicles.find((v) => v.model === 'Hilux');
    const items = buildCartItemsForVehicle(hilux, { includeRear: false });
    equal(items[0].id, '4455667788990', 'real id kept');
    equal(items[1].id, null, 'placeholder id dropped');
    assert(hasUnboundVariants(items), 'unbound variants detected');
    assert(!hasUnboundVariants([items[0]]), 'bound variants not flagged');
  });

  await check('a missing blade SKU fails loudly with the file, the row and the size', () => {
    const vehiclesCsv = 'make,model,year_from,year_to,driver_size_in,passenger_size_in,rear_size_in,connector_code,notes\nToyota,Hilux,2015,2024,24,16,,jh,\nNissan,Navara,2015,2024,99,16,,jh,\n';
    let thrown = null;
    try { compileFitment({ ...real, vehiclesCsv }); } catch (e) { thrown = e; }
    assert(thrown instanceof FitmentError, 'FitmentError thrown');
    const err = thrown.errors.find((e) => e.code === 'missing-blade-sku');
    assert(err, `missing-blade-sku reported, got ${JSON.stringify(thrown.errors.map((e) => e.code))}`);
    assert(err.message.includes('row 3'), `message names row 3, got ${err.message}`);
    assert(err.message.includes('99'), `message names the 99 inch size, got ${err.message}`);
    assert(err.message.includes('Nissan Navara'), `message names the car, got ${err.message}`);
    assert(err.message.includes(PATHS.skus), 'message names the SKU table to fix');
  });

  await check('an unknown connector fails the build', () => {
    const vehiclesCsv = 'make,model,year_from,year_to,driver_size_in,passenger_size_in,rear_size_in,connector_code,notes\nToyota,Hilux,2015,2024,24,16,,zz,jh\n';
    let thrown = null;
    try { compileFitment({ ...real, vehiclesCsv }); } catch (e) { thrown = e; }
    assert(thrown instanceof FitmentError, 'strict compile throws');
    const err = thrown.errors.find((e) => e.code === 'unknown-connector');
    assert(err, 'unknown-connector reported');
    assert(err.message.includes('row 2'), `message names row 2, got ${err.message}`);
    const lenient = compileFitment({ ...real, vehiclesCsv }, { strict: false });
    equal(lenient.errors.length, 0, 'lenient compile has no errors');
    equal(lenient.warnings[0].code, 'unknown-connector', 'lenient compile warns');
    equal(lenient.index.vehicles[0].needsReview, true, 'flagged for review');
  });

  await check('the same tables always compile to byte-identical JSON', () => {
    const first = serializeIndex(compileFitment(real).index);
    const second = serializeIndex(compileFitment({ ...real }).index);
    equal(first, second, 'deterministic index');
    assert(first.endsWith('}\n'), 'index ends with one newline');
    assert(!/\d{4}-\d{2}-\d{2}T/.test(first), 'no timestamp in the index');
  });

  await check('the Shopify import table has one product per blade SKU and the review sheet one row per vehicle', () => {
    const compiled = compileFitment(real);
    const shopify = renderShopifyCsv(compiled.shopifyRows);
    const review = renderReviewCsv(compiled.reviewRows);
    equal(compiled.shopifyRows.length, compiled.index.skus.length, 'one shopify row per SKU');
    equal(compiled.shopifyRows.length, 24, '17 front plus 7 rear blade SKUs');
    equal(compiled.reviewRows.length, compiled.index.vehicles.length, 'one review row per vehicle');
    assert(shopify.split('\n')[0].startsWith('Handle,Title,'), 'shopify header');
    assert(shopify.includes('WW-F-12,250,shopify,0,deny,manual,19.95'), 'shopify row carries SKU, stock and price');
    assert(review.split('\n')[0].startsWith('status,make,model,years,'), 'review header');
    assert(review.includes('"24""",WW-F-24,"16""",WW-F-16'), 'review sheet lists the resolved driver and passenger SKUs');
    assert(!review.includes('undefined'), 'review sheet has no undefined cells');
  });

  await check('every example adaptor has a code, a label and a kit photo, and top lock is present', () => {
    const { index } = compileFitment(real);
    equal(Object.keys(index.adaptors).length, 10, 'adaptor count');
    for (const [code, a] of Object.entries(index.adaptors)) {
      equal(a.connectorCode, code, 'code keyed consistently');
      assert(a.adaptorSku && a.adaptorLabel && a.kitImageUrl, `${code} is complete`);
    }
    assert(index.adaptors.tl.adaptorLabel.includes('Top Lock'), 'Top Lock r02/r03 present');
    assert(index.adaptors.jh.adaptorLabel.includes('J-Hook'), 'J-Hook present');
  });

  await check('the section and its script point at the index the build just wrote', () => {
    const { index } = compileFitment(real);
    const indexPath = path.join(ROOT, PATHS.index);
    assert(fs.existsSync(indexPath), `${PATHS.index} is missing, run --build first`);
    const shipped = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    equal(shipped.version, index.version, 'shipped index version');
    equal(shipped.vehicles.length, index.vehicles.length, 'shipped index vehicle count');
    const liquid = fs.readFileSync(path.join(ROOT, 'sections/wiper-sku-finder.liquid'), 'utf8');
    const script = fs.readFileSync(path.join(ROOT, 'assets/wiper-sku-finder.js'), 'utf8');
    assert(liquid.includes('wiper-fitment-index.json'), 'section defaults to the index asset');
    assert(liquid.includes("wiper-sku-finder.js"), 'section loads its own script');
    assert(script.includes('/cart/add.js'), 'script posts to /cart/add.js');
    for (const key of ["'Fits Vehicle'", 'Adaptor', 'Position']) {
      assert(script.includes(key), `line-item properties include ${key}`);
    }
  });

  await check('the storefront asset finds a car, shows its blades and posts the matched variant ids', () => finderSelfTest(ROOT));

  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : `\n     ${c.error}`}`);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  return failed.length === 0 ? 0 : 1;
}

async function main(argv) {
  const modes = argv.slice(2);
  if (modes.includes('--self-test')) return selfTest();
  if (modes.includes('--build')) return build();
  console.log('usage: node scripts/build-wiper-fitment.mjs --build | --self-test');
  return modes.length ? 2 : 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) process.exitCode = await main(process.argv);

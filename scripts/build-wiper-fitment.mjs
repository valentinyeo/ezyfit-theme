#!/usr/bin/env node
// Wiper fitment compiler for the Click Blades store.
//
//   node scripts/build-wiper-fitment.mjs --build      write the index + the three docs/ tables
//   node scripts/build-wiper-fitment.mjs --self-test  prove the data, the failures and the cart payloads
//
// Maps each Australian car (make -> model -> year) to the real physical blade SKUs, the adaptor it clips into,
// the kit photo and the fitting video. The three CSVs in data/ are the only input. Nothing here knows about a
// live store, so a bad row fails at build time with the file, the row number and the offending value, never at
// the shopper's click. Zero dependencies, Node 22 ESM.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { finderSelfTest } from './wiper-finder-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PATHS = {
  skus: 'data/clickblades-skus.csv',
  adaptors: 'data/clickblades-adaptors.csv',
  vehicles: 'data/clickblades-vehicles-au.csv',
  index: 'assets/wiper-fitment-index.json',
  shopifySkus: 'docs/clickblades-shopify-skus.csv',
  mattMap: 'docs/clickblades-matt-adaptor-map.csv',
  review: 'docs/clickblades-staff-review-sheet.csv',
};

const INDEX_VERSION = 2;
const BRAND = 'Click Blades';
const CURRENCY = 'AUD';
const MAX_INDEX_BYTES = 600 * 1024;

const POSITIONS = ['front', 'rear'];
const SLOT_LABEL = { driver: 'Driver', passenger: 'Passenger', rear: 'Rear' };
const SLOT_POSITION = { driver: 'front', passenger: 'front', rear: 'rear' };
const SLOT_SKU_COLUMN = { driver: 'front_driver_sku', passenger: 'front_passenger_sku', rear: 'rear_blade_sku' };
const SLOT_SIZE_COLUMN = { driver: 'driver_in', passenger: 'passenger_in', rear: 'rear_in' };

const SKU_COLUMNS = ['sku', 'position', 'size_in', 'price_aud', 'compare_at_aud', 'shopify_variant_id'];
const ADAPTOR_COLUMNS = ['position', 'connector_code', 'adaptor_sku', 'adaptor_label', 'arm_code', 'car_count',
  'matt_adaptor_sku', 'matt_kit_image_url', 'matt_fitting_video_url', 'reference_connector_img',
  'reference_video_url', 'example_cars'];
const VEHICLE_COLUMNS = ['make', 'model', 'year_start', 'year_end', 'series', 'body_variant', 'vehicle_clean',
  'has_rear', 'driver_in', 'driver_mm', 'passenger_in', 'passenger_mm', 'rear_in', 'rear_mm',
  'front_connector_code', 'front_arm_code', 'rear_connector_code', 'rear_arm_code', 'front_driver_sku',
  'front_passenger_sku', 'front_adaptor_sku', 'rear_blade_sku', 'front_video_slot', 'rear_video_slot'];

const SHOPIFY_HEADERS = ['Handle', 'Title', 'Body (HTML)', 'Vendor', 'Type', 'Tags', 'Published', 'Option1 Name',
  'Option1 Value', 'Variant SKU', 'Variant Grams', 'Variant Inventory Tracker', 'Variant Inventory Qty',
  'Variant Inventory Policy', 'Variant Fulfillment Service', 'Variant Price', 'Variant Requires Shipping',
  'Variant Taxable', 'Variant Barcode', 'Image Src'];
const MATT_HEADERS = ['position', 'connector_code', 'adaptor_sku', 'adaptor_label', 'arm_code', 'car_count',
  'pct_of_cars', 'example_cars', 'matt_adaptor_sku', 'matt_kit_image_url', 'matt_fitting_video_url',
  'reference_connector_img', 'reference_video_url'];
const REVIEW_HEADERS = ['needs_staff_review', 'review_reason', 'make', 'model', 'series', 'body_variant', 'years',
  'driver_in', 'driver_mm', 'driver_sku', 'passenger_in', 'passenger_mm', 'passenger_sku', 'rear_in', 'rear_mm',
  'rear_sku', 'rear_size_missing', 'front_connector_code', 'front_adaptor_sku', 'front_adaptor_label',
  'rear_connector_code', 'rear_adaptor_sku', 'rear_adaptor_label', 'front_video_slot', 'rear_video_slot',
  'vehicle_clean'];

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

// Code-unit order, not locale order, so the artifact is byte-identical on every machine.
function cmp(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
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

// A size is a token, never a number: 9.5 in must stay "9.5" all the way to the cart.
function isSizeToken(token) {
  return token !== '' && /^\d+(\.\d+)?$/.test(token) && Number(token) > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Tables in.

function parseSkuTable(rows, file, errors) {
  const bySku = new Map();
  for (const row of rows) {
    const where = `${file} row ${row._line}`;
    const sku = row.sku;
    const position = String(row.position || '').toLowerCase();
    if (!sku) { errors.push(problem('missing-sku', file, row._line, `${where}: sku is empty`)); continue; }
    if (bySku.has(sku)) { errors.push(problem('duplicate-sku', file, row._line, `${where}: sku ${sku} appears twice`)); continue; }
    if (!POSITIONS.includes(position)) {
      errors.push(problem('bad-position', file, row._line, `${where}: position "${row.position}" is not front or rear`));
      continue;
    }
    if (!isSizeToken(row.size_in)) {
      errors.push(problem('bad-size', file, row._line, `${where}: size_in "${row.size_in}" is not a size in inches`));
      continue;
    }
    const priceAud = Number(row.price_aud);
    if (row.price_aud === '' || !Number.isFinite(priceAud) || priceAud <= 0) {
      errors.push(problem('bad-price', file, row._line, `${where}: price_aud "${row.price_aud}" is not a positive amount`));
      continue;
    }
    let compareAtAud = null;
    if (row.compare_at_aud !== '') {
      compareAtAud = Number(row.compare_at_aud);
      if (!Number.isFinite(compareAtAud) || compareAtAud <= 0) {
        errors.push(problem('bad-price', file, row._line, `${where}: compare_at_aud "${row.compare_at_aud}" is not a positive amount`));
        continue;
      }
      compareAtAud = round2(compareAtAud);
    }
    bySku.set(sku, {
      sku,
      position,
      sizeIn: row.size_in,
      priceAud: round2(priceAud),
      compareAtAud,
      variantId: normalizeVariantId(row.shopify_variant_id),
    });
  }
  return bySku;
}

function parseAdaptorTable(rows, file, errors) {
  const byKey = new Map();
  for (const row of rows) {
    const where = `${file} row ${row._line}`;
    const position = String(row.position || '').toLowerCase();
    const connectorCode = String(row.connector_code || '').toLowerCase();
    if (!POSITIONS.includes(position)) {
      errors.push(problem('bad-position', file, row._line, `${where}: position "${row.position}" is not front or rear`));
      continue;
    }
    if (!connectorCode) {
      errors.push(problem('missing-connector-code', file, row._line, `${where}: connector_code is empty`));
      continue;
    }
    const key = `${position}:${connectorCode}`;
    if (byKey.has(key)) {
      errors.push(problem('duplicate-connector', file, row._line, `${where}: ${position} connector "${connectorCode}" appears twice`));
      continue;
    }
    if (!row.adaptor_sku) {
      errors.push(problem('missing-adaptor-sku', file, row._line, `${where}: adaptor_sku is empty for ${key}`));
      continue;
    }
    const carCount = Number(row.car_count);
    if (row.car_count === '' || !Number.isInteger(carCount) || carCount < 0) {
      errors.push(problem('bad-car-count', file, row._line, `${where}: car_count "${row.car_count}" is not a whole number of cars`));
      continue;
    }
    byKey.set(key, {
      position,
      connectorCode,
      adaptorSku: row.adaptor_sku,
      adaptorLabel: row.adaptor_label || row.adaptor_sku,
      armCode: row.arm_code || '',
      carCount,
      mattAdaptorSku: row.matt_adaptor_sku || '',
      mattKitImageUrl: row.matt_kit_image_url || '',
      mattVideoUrl: row.matt_fitting_video_url || '',
      referenceConnectorImg: row.reference_connector_img || '',
      referenceVideoUrl: row.reference_video_url || '',
      exampleCars: row.example_cars || '',
    });
  }
  return byKey;
}

// The year selector alone cannot tell a 2007-2013 Impreza WRX sedan (no rear blade) from the hatch (16 in
// rear blade), so when a make and model occur more than once the label carries the series and the body.
function displayLabel(row, modelCounts) {
  const parts = [row.series, row.body_variant].filter((part) => part !== '');
  if ((modelCounts.get(`${row.make}|${row.model}`) || 0) > 1 && parts.length) {
    return `${row.model} (${parts.join(', ')})`;
  }
  return row.model;
}

// The bracketed notes vehicle_clean keeps, such as the "N14" or the "2-door" in
// "Nissan Pulsar 1990-1995 (N14) Hatch (2-door)". These are the only words a row can be told apart by when its
// make, series, body and years are shared with a sibling.
function bracketedNotes(vehicleClean) {
  return [...String(vehicleClean || '').matchAll(/\(([^()]*)\)/g)].map((match) => match[1].trim()).filter(Boolean);
}

// "2-door" becomes "2 Door": a shopper reads a model name, not a CSV cell.
function titleWords(note) {
  return String(note).split(/[\s-]+/).filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

// The words go inside the existing bracket, so "Pulsar (N14, Hatch)" reads "Pulsar (N14, Hatch, 2 Door)".
function withVariantWords(modelLabel, notes) {
  if (!notes.length) return modelLabel;
  const extra = notes.map(titleWords).join(' ');
  const bracketed = modelLabel.match(/^(.*) \((.*)\)$/);
  return bracketed ? `${bracketed[1]} (${bracketed[2]}, ${extra})` : `${modelLabel} ${extra}`;
}

// Two rows can share make, model, series, body and years yet carry different kits: the Nissan Pulsar N14
// hatch sold as a 2-door and as a 4-door is two cars with two rear blades. The year picker cannot tell them
// apart, so the words vehicle_clean keeps apart move into the model label and each becomes its own car. A
// clash with nothing in vehicle_clean to separate it is a build error, never a quiet double sale.
function disambiguateSharedLabels(vehicles, file, errors) {
  const groups = new Map();
  for (const vehicle of vehicles) {
    const key = `${vehicle.make}|${vehicle.model}|${vehicle.yearFrom}|${vehicle.yearTo}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(vehicle);
  }
  for (const [key, group] of groups) {
    if (new Set(group.map((vehicle) => vehicle.kit)).size < 2) continue;
    const notes = group.map((vehicle) => bracketedNotes(vehicle.vehicleClean));
    group.forEach((vehicle, index) => {
      const others = notes.filter((_, otherIndex) => otherIndex !== index);
      const own = notes[index].filter((note) => !others.every((sibling) => sibling.includes(note)));
      vehicle.model = withVariantWords(vehicle.model, own);
    });
    if (new Set(group.map((vehicle) => vehicle.model)).size < group.length) {
      errors.push(problem('ambiguous-vehicle', file, null,
        `${key.replace(/\|/g, ' ')} carries ${group.length} rows with different kits and nothing in vehicle_clean tells them apart; add the door or body note to vehicle_clean`));
    }
  }
  for (const vehicle of vehicles) delete vehicle.vehicleClean;
  return vehicles;
}

// ---------------------------------------------------------------------------------------------------------------
// One compile. Row problems come back in `errors`; `strict` also throws so a build cannot ship a broken index.

export function compileFitment(input, options = {}) {
  const strict = options.strict !== false;
  const sources = {
    skus: PATHS.skus,
    adaptors: PATHS.adaptors,
    vehicles: PATHS.vehicles,
    ...(options.sources || {}),
  };
  const errors = [];
  const warnings = [];

  const skuRows = readTable(input, 'skusCsv', sources.skus, SKU_COLUMNS, errors);
  const adaptorRows = readTable(input, 'adaptorsCsv', sources.adaptors, ADAPTOR_COLUMNS, errors);
  const vehicleRows = readTable(input, 'vehiclesCsv', sources.vehicles, VEHICLE_COLUMNS, errors);

  const skus = parseSkuTable(skuRows, sources.skus, errors);
  const adaptors = parseAdaptorTable(adaptorRows, sources.adaptors, errors);

  const modelCounts = new Map();
  for (const row of vehicleRows) {
    const key = `${row.make}|${row.model}`;
    modelCounts.set(key, (modelCounts.get(key) || 0) + 1);
  }

  const vehicles = [];
  const kitsSeen = new Set();
  const kitList = [];
  const reviewRecords = [];
  let rearSizeMissing = 0;

  for (const row of vehicleRows) {
    const file = sources.vehicles;
    const where = `${file} row ${row._line}`;
    const make = row.make;
    const model = row.model;
    if (!make || !model) {
      errors.push(problem('missing-vehicle-name', file, row._line, `${where}: make and model are required`));
      continue;
    }
    const label = `${make} ${model} ${row.year_start}-${row.year_end}`;
    const yearFrom = row.year_start === '' ? NaN : Number(row.year_start);
    const yearTo = row.year_end === '' ? NaN : Number(row.year_end);
    if (!Number.isInteger(yearFrom) || !Number.isInteger(yearTo)) {
      errors.push(problem('bad-years', file, row._line, `${where} (${label}): year_start/year_end "${row.year_start}"/"${row.year_end}" are not whole years`));
      continue;
    }
    if (yearFrom > yearTo) {
      errors.push(problem('bad-years', file, row._line, `${where} (${label}): year_start ${yearFrom} is after year_end ${yearTo}`));
      continue;
    }
    if (yearTo - yearFrom > 40) {
      errors.push(problem('bad-years', file, row._line, `${where} (${label}): ${yearFrom}-${yearTo} spans more than 40 years`));
      continue;
    }
    if (!row.driver_in) {
      errors.push(problem('missing-driver-size', file, row._line, `${where} (${label}): driver_in is empty`));
      continue;
    }
    if (!row.front_driver_sku) {
      errors.push(problem('missing-driver-sku', file, row._line, `${where} (${label}): front_driver_sku is empty`));
      continue;
    }
    if (!isSizeToken(row.driver_in)) {
      errors.push(problem('bad-size', file, row._line, `${where} (${label}): driver_in "${row.driver_in}" is not a size in inches`));
      continue;
    }

    // An empty connector code becomes tbc: the two tbc adaptor rows carry the "Needs staff check" label.
    const frontCode = String(row.front_connector_code || '').toLowerCase();
    const frontKey = frontCode ? `front:${frontCode}` : 'front:tbc';
    const frontAdaptor = adaptors.get(frontKey);
    const rearCode = String(row.rear_connector_code || '').toLowerCase();

    const blades = [
      { slot: 'driver', size: row.driver_in, sku: row.front_driver_sku },
    ];
    if (row.passenger_in !== '') blades.push({ slot: 'passenger', size: row.passenger_in, sku: row.front_passenger_sku });
    if (row.rear_in !== '') blades.push({ slot: 'rear', size: row.rear_in, sku: row.rear_blade_sku });

    let rowOk = true;
    if (!frontAdaptor) {
      errors.push(problem('unknown-connector', file, row._line,
        `${where} (${label}): front connector "${row.front_connector_code}" is not in ${sources.adaptors}`));
      rowOk = false;
    } else if (row.front_adaptor_sku && row.front_adaptor_sku !== frontAdaptor.adaptorSku) {
      errors.push(problem('adaptor-sku-mismatch', file, row._line,
        `${where} (${label}): front_adaptor_sku "${row.front_adaptor_sku}" is not ${frontAdaptor.adaptorSku}, the adaptor for front:${frontAdaptor.connectorCode}`));
      rowOk = false;
    }

    let rearAdaptor = null;
    if (rearCode) {
      rearAdaptor = adaptors.get(`rear:${rearCode}`);
      if (!rearAdaptor) {
        errors.push(problem('unknown-connector', file, row._line,
          `${where} (${label}): rear connector "${row.rear_connector_code}" is not in ${sources.adaptors}`));
        rowOk = false;
      }
    } else if (row.rear_blade_sku) {
      rearAdaptor = adaptors.get('rear:tbc');
    }

    for (const blade of blades) {
      if (!blade.sku) {
        errors.push(problem('missing-blade-sku', file, row._line,
          `${where} (${label}): ${SLOT_SKU_COLUMN[blade.slot]} is empty while ${SLOT_SIZE_COLUMN[blade.slot]} is ${blade.size}`));
        rowOk = false;
        continue;
      }
      if (!isSizeToken(blade.size)) {
        errors.push(problem('bad-size', file, row._line, `${where} (${label}): ${blade.slot} size "${blade.size}" is not a size in inches`));
        rowOk = false;
        continue;
      }
      const wantedPosition = SLOT_POSITION[blade.slot];
      const sku = skus.get(blade.sku);
      if (!sku) {
        errors.push(problem('unknown-sku', file, row._line,
          `${where} (${label}): ${blade.slot} blade SKU "${blade.sku}" is not in ${sources.skus}`));
        rowOk = false;
        continue;
      }
      if (sku.position !== wantedPosition) {
        errors.push(problem('sku-position', file, row._line,
          `${where} (${label}): SKU ${blade.sku} is a ${sku.position} blade but the row uses it as the ${blade.slot} blade`));
        rowOk = false;
        continue;
      }
      if (sku.sizeIn !== blade.size) {
        errors.push(problem('sku-size', file, row._line,
          `${where} (${label}): SKU ${blade.sku} is ${sku.sizeIn} in but the ${blade.slot} blade is ${blade.size} in`));
        rowOk = false;
      }
    }
    if (row.rear_in === '' && row.rear_blade_sku) {
      errors.push(problem('sku-size', file, row._line,
        `${where} (${label}): rear_blade_sku "${row.rear_blade_sku}" is named but rear_in is empty`));
      rowOk = false;
    }
    if (!rowOk) continue;

    const kit = {
      driver: row.front_driver_sku,
      passenger: row.passenger_in !== '' ? row.front_passenger_sku : null,
      rear: row.rear_in !== '' ? row.rear_blade_sku : null,
      frontAdaptor: frontKey,
      rearAdaptor: rearAdaptor ? `rear:${rearAdaptor.connectorCode}` : null,
    };
    const kitKey = JSON.stringify([kit.driver, kit.passenger, kit.rear, kit.frontAdaptor, kit.rearAdaptor]);
    if (!kitsSeen.has(kitKey)) {
      kitsSeen.add(kitKey);
      kitList.push(kit);
    }
    const modelLabel = displayLabel(row, modelCounts);
    vehicles.push({ make, model: modelLabel, yearFrom, yearTo, kit: kitKey, vehicleClean: row.vehicle_clean });

    // A rear wiper with no recorded size is a real car we cannot sell a rear blade for, not an error.
    const rearBlade = kit.rear;
    if (row.has_rear === 'Yes' && row.rear_in === '' && !row.rear_blade_sku) rearSizeMissing += 1;

    const reasons = [];
    if (!frontCode) reasons.push('tbc front connector');
    if (row.rear_blade_sku && !rearCode) reasons.push('tbc rear connector');
    reviewRecords.push({
      yearFrom,
      row: {
        needs_staff_review: reasons.length ? 'Yes' : 'No',
        review_reason: reasons.join('; '),
        make,
        model,
        series: row.series,
        body_variant: row.body_variant,
        years: `${yearFrom}-${yearTo}`,
        driver_in: row.driver_in,
        driver_mm: row.driver_mm,
        driver_sku: row.front_driver_sku,
        passenger_in: row.passenger_in,
        passenger_mm: row.passenger_mm,
        passenger_sku: row.passenger_in !== '' ? row.front_passenger_sku : '',
        rear_in: row.rear_in,
        rear_mm: row.rear_mm,
        rear_sku: rearBlade || '',
        rear_size_missing: row.has_rear === 'Yes' && row.rear_in === '' ? 'Yes' : 'No',
        front_connector_code: frontCode,
        front_adaptor_sku: frontAdaptor.adaptorSku,
        front_adaptor_label: frontAdaptor.adaptorLabel,
        rear_connector_code: rearCode,
        rear_adaptor_sku: rearAdaptor ? rearAdaptor.adaptorSku : '',
        rear_adaptor_label: rearAdaptor ? rearAdaptor.adaptorLabel : '',
        front_video_slot: row.front_video_slot,
        rear_video_slot: row.rear_video_slot,
        vehicle_clean: row.vehicle_clean,
      },
    });
  }

  disambiguateSharedLabels(vehicles, sources.vehicles, errors);

  // Kits are ordered, not first-seen, so a row edit cannot renumber the artifact.
  const sortedKits = kitList.slice().sort((a, b) => cmp(a.driver, b.driver)
    || cmp(a.passenger || '', b.passenger || '')
    || cmp(a.rear || '', b.rear || '')
    || cmp(a.frontAdaptor, b.frontAdaptor)
    || cmp(a.rearAdaptor || '', b.rearAdaptor || ''));
  const sortedKitIndex = new Map();
  sortedKits.forEach((kit, index) => {
    sortedKitIndex.set(JSON.stringify([kit.driver, kit.passenger, kit.rear, kit.frontAdaptor, kit.rearAdaptor]), index);
  });
  // The kit number is the position of its kit in the ordered table, never the order the rows happened to come in.
  for (const vehicle of vehicles) vehicle.kit = sortedKitIndex.get(vehicle.kit);

  vehicles.sort((a, b) => cmp(a.make, b.make) || cmp(a.model, b.model) || a.yearFrom - b.yearFrom || a.yearTo - b.yearTo);

  const skuList = [...skus.values()].sort((a, b) => cmp(a.position, b.position)
    || Number(a.sizeIn) - Number(b.sizeIn) || cmp(a.sku, b.sku));
  const adaptorKeys = [...adaptors.keys()].sort(cmp);

  const skuIndex = {};
  for (const sku of skuList) {
    skuIndex[sku.sku] = {
      position: sku.position,
      sizeIn: sku.sizeIn,
      priceAud: sku.priceAud,
      compareAtAud: sku.compareAtAud,
      variantId: sku.variantId,
    };
  }
  const adaptorIndex = {};
  for (const key of adaptorKeys) {
    const adaptor = adaptors.get(key);
    adaptorIndex[key] = {
      position: adaptor.position,
      connectorCode: adaptor.connectorCode,
      adaptorSku: adaptor.adaptorSku,
      adaptorLabel: adaptor.adaptorLabel,
      armCode: adaptor.armCode,
      mattKitImageUrl: adaptor.mattKitImageUrl,
      mattVideoUrl: adaptor.mattVideoUrl,
    };
  }

  reviewRecords.sort((a, b) => cmp(b.row.needs_staff_review, a.row.needs_staff_review)
    || cmp(a.row.make, b.row.make) || cmp(a.row.model, b.row.model) || a.yearFrom - b.yearFrom);
  const reviewRows = reviewRecords.map((record) => record.row);

  const totalCars = vehicles.length;
  const mattRows = adaptorKeys.map((key) => adaptors.get(key)).map((adaptor) => ({
    position: adaptor.position,
    connector_code: adaptor.connectorCode,
    adaptor_sku: adaptor.adaptorSku,
    adaptor_label: adaptor.adaptorLabel,
    arm_code: adaptor.armCode,
    car_count: adaptor.carCount,
    pct_of_cars: totalCars ? `${((adaptor.carCount / totalCars) * 100).toFixed(1)}%` : '',
    example_cars: adaptor.exampleCars,
    matt_adaptor_sku: adaptor.mattAdaptorSku,
    matt_kit_image_url: adaptor.mattKitImageUrl,
    matt_fitting_video_url: adaptor.mattVideoUrl,
    reference_connector_img: adaptor.referenceConnectorImg,
    reference_video_url: adaptor.referenceVideoUrl,
  })).sort((a, b) => b.car_count - a.car_count
    || cmp(a.position, b.position) || cmp(a.connector_code, b.connector_code));

  const stats = {
    vehicles: totalCars,
    makes: new Set(vehicles.map((v) => v.make)).size,
    models: new Set(vehicles.map((v) => `${v.make}|${v.model}`)).size,
    skus: skus.size,
    adaptors: adaptors.size,
    kits: sortedKits.length,
    withRearBlade: vehicles.filter((v) => sortedKits[v.kit].rear !== null).length,
    singleWiperFront: vehicles.filter((v) => sortedKits[v.kit].passenger === null).length,
    needsStaffReview: reviewRows.filter((row) => row.needs_staff_review === 'Yes').length,
  };

  if (rearSizeMissing) {
    warnings.push(problem('rear-size-missing', sources.vehicles, null,
      `${rearSizeMissing} row(s) have a rear wiper with no recorded size; no rear blade is sold for them`));
  }
  const tbcFront = reviewRows.filter((row) => row.review_reason.includes('tbc front connector')).length;
  const tbcRear = reviewRows.filter((row) => row.review_reason.includes('tbc rear connector')).length;
  if (tbcFront || tbcRear) {
    warnings.push(problem('connector-tbc', sources.adaptors, null,
      `${tbcFront} row(s) need a front connector and ${tbcRear} a rear connector; they fall back to EF-ADP-TBC`));
  }
  const index = {
    version: INDEX_VERSION,
    brand: BRAND,
    currency: CURRENCY,
    stats,
    skus: skuIndex,
    adaptors: adaptorIndex,
    kits: sortedKits,
    vehicles,
  };

  const result = {
    index,
    errors,
    warnings,
    reviewRows,
    shopifyRows: skuList.map(shopifyRow),
    mattRows,
  };

  if (strict && errors.length) throw new FitmentError(errors);
  return result;
}

// One product per physical blade SKU, never one per car, so Shopify deducts the exact blade Matt pulls off
// the shelf. The handle carries the SKU because several rear blades share one size.
function shopifyRow(sku) {
  const side = sku.position === 'front' ? 'Front' : 'Rear';
  return {
    Handle: `wiper-blade-${slug(sku.sku)}`,
    Title: `Wiper Blade ${sku.sizeIn}" ${side}`,
    'Body (HTML)': '',
    Vendor: BRAND,
    Type: 'Wiper Blade',
    Tags: `Wiper Blade, ${side}, ${sku.sizeIn} inch, ${sku.sku}`,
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

export function serializeIndex(index) {
  return JSON.stringify(index) + '\n';
}

export function renderShopifyCsv(shopifyRows) {
  return toCsv(SHOPIFY_HEADERS, shopifyRows);
}

export function renderMattCsv(mattRows) {
  return toCsv(MATT_HEADERS, mattRows);
}

export function renderReviewCsv(reviewRows) {
  return toCsv(REVIEW_HEADERS, reviewRows);
}

// ---------------------------------------------------------------------------------------------------------------
// Cart payload. One physical blade per line, so stock leaves the warehouse and the packing slip prints SKUs.

export function buildCartItemsForVehicle(index, vehicle, options = {}) {
  if (!index || !index.kits || !Array.isArray(index.kits)) throw new Error('buildCartItemsForVehicle needs a compiled index');
  if (!vehicle || typeof vehicle.kit !== 'number') throw new Error('buildCartItemsForVehicle needs a compiled vehicle');
  const kit = index.kits[vehicle.kit];
  if (!kit) throw new Error(`vehicle ${vehicle.make} ${vehicle.model} points at kit ${vehicle.kit}, which is not in the index`);
  const includeRear = options.includeRear === true;
  const year = Number.isInteger(options.year) ? options.year : vehicle.yearTo;
  const fitsVehicle = `${year} ${vehicle.make} ${vehicle.model}`;
  const slots = includeRear ? ['driver', 'passenger', 'rear'] : ['driver', 'passenger'];
  const items = [];
  for (const slot of slots) {
    const sku = kit[slot];
    if (!sku) continue;
    const blade = index.skus[sku];
    if (!blade) throw new Error(`kit ${vehicle.kit} names ${slot} SKU ${sku}, which is not in the SKU table`);
    const adaptorKey = slot === 'rear' ? kit.rearAdaptor : kit.frontAdaptor;
    const adaptor = adaptorKey ? index.adaptors[adaptorKey] : null;
    items.push({
      id: blade.variantId,
      quantity: 1,
      properties: {
        'Fits Vehicle': fitsVehicle,
        Adaptor: adaptor ? adaptor.adaptorLabel : '',
        Position: SLOT_LABEL[slot],
      },
      sku,
      sizeIn: blade.sizeIn,
      position: slot,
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
  const serialized = serializeIndex(compiled.index);
  const bytes = Buffer.byteLength(serialized);
  if (bytes > MAX_INDEX_BYTES) {
    console.error(`BUILD FAILED: the storefront index is ${(bytes / 1024).toFixed(1)} KB, over the ${MAX_INDEX_BYTES / 1024} KB budget.`);
    return 1;
  }
  const written = [
    writeFile(PATHS.index, serialized),
    writeFile(PATHS.shopifySkus, renderShopifyCsv(compiled.shopifyRows)),
    writeFile(PATHS.mattMap, renderMattCsv(compiled.mattRows)),
    writeFile(PATHS.review, renderReviewCsv(compiled.reviewRows)),
  ];
  for (const line of written) console.log(`wrote ${line}`);
  const { stats } = compiled.index;
  console.log(`fitment index: ${stats.vehicles} cars, ${stats.makes} makes, ${stats.models} models, ${stats.skus} blade SKUs, ${stats.adaptors} adaptors, ${stats.kits} kits`);
  console.log(`storefront: ${stats.withRearBlade} car(s) with a rear blade, ${stats.singleWiperFront} single-wiper, ${stats.needsStaffReview} need a staff check`);
  for (const warning of compiled.warnings) console.log(`warning [${warning.code}] ${warning.message}`);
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
  const excludes = (haystack, needle, msg) => assert(!String(haystack).includes(needle), `${msg}: ${JSON.stringify(needle)} should not be there`);

  const real = readInputs();
  const compiled = compileFitment(real);
  const { index } = compiled;
  const kitOf = (vehicle) => index.kits[vehicle.kit];
  const serialize = () => serializeIndex(index);
  const findVehicle = (predicate) => index.vehicles.find((vehicle) => predicate(vehicle, kitOf(vehicle)));
  const vehicleRows = (rows) => [VEHICLE_COLUMNS.join(','), ...rows].join('\n') + '\n';
  const fixtureRow = (overrides = {}) => {
    const base = {
      make: 'Test', model: 'Car', year_start: '2020', year_end: '2024', series: '', body_variant: '',
      vehicle_clean: 'Test Car 2020-2024', has_rear: 'No', driver_in: '24', driver_mm: '600',
      passenger_in: '16', passenger_mm: '400', rear_in: '', rear_mm: '', front_connector_code: 'aero',
      front_arm_code: 'hook', rear_connector_code: '', rear_arm_code: '', front_driver_sku: 'EF-BLADE-24IN',
      front_passenger_sku: 'EF-BLADE-16IN', front_adaptor_sku: 'EF-ADP-AERO', rear_blade_sku: '',
      front_video_slot: 'video-front-aero', rear_video_slot: '',
    };
    const merged = { ...base, ...overrides };
    return VEHICLE_COLUMNS.map((column) => merged[column]).join(',');
  };

  await check('parseCsv keeps quoted commas, escaped quotes, blank lines and row numbers', () => {
    const parsed = parseCsv('\uFEFFa,b\r\n"x,1","he said ""no"""\n\nc,d\n');
    deepEqual(parsed.headers, ['a', 'b'], 'headers');
    equal(parsed.rows.length, 2, 'row count');
    equal(parsed.rows[0].a, 'x,1', 'quoted comma');
    equal(parsed.rows[0].b, 'he said "no"', 'escaped quote');
    equal(parsed.rows[0]._line, 2, 'first data row line');
    equal(parsed.rows[1]._line, 4, 'blank line is skipped but counted');
  });

  await check('the real tables compile with 0 errors: 2,506 cars, 82 makes, 174 SKUs, 72 adaptors', () => {
    equal(compiled.errors.length, 0, 'compile errors');
    equal(index.vehicles.length, 2506, 'vehicle rows in');
    equal(index.stats.vehicles, 2506, 'stats.vehicles');
    equal(index.stats.makes, 82, 'stats.makes');
    equal(Object.keys(index.skus).length, 174, 'blade SKUs');
    equal(Object.keys(index.adaptors).length, 72, 'adaptors');
    for (const vehicle of index.vehicles) {
      const kit = kitOf(vehicle);
      const skus = [kit.driver, kit.passenger, kit.rear].filter((sku) => sku !== null);
      assert(skus.length >= 1 && skus.length <= 3, `${vehicle.make} ${vehicle.model} resolved ${skus.length} blades`);
      for (const sku of skus) assert(index.skus[sku], `${vehicle.make} ${vehicle.model} names ${sku}, which is not in the SKU table`);
      if (kit.passenger) equal(index.skus[kit.passenger].position, 'front', 'a passenger blade is a front blade');
      if (kit.rear) equal(index.skus[kit.rear].position, 'rear', 'a rear blade is a rear blade');
      assert(index.adaptors[kit.frontAdaptor], `front adaptor ${kit.frontAdaptor} is in the table`);
      if (kit.rearAdaptor) assert(index.adaptors[kit.rearAdaptor], `rear adaptor ${kit.rearAdaptor} is in the table`);
    }
  });

  await check('two compiles are byte-identical and the artifact holds no date or timestamp', () => {
    const first = serialize();
    const second = serializeIndex(compileFitment({ ...real }).index);
    equal(first, second, 'deterministic index');
    assert(first.endsWith('}\n'), 'index ends with one newline');
    assert(!first.includes('\n  '), 'index is minified');
    assert(!/\d{4}-\d{2}-\d{2}/.test(first), 'no date in the index');
    assert(!/\d{10}/.test(first), 'no epoch timestamp in the index');
  });

  await check('no competitor link reaches the index, and the Matt map carries every reference image and video', () => {
    const serialized = serialize();
    for (const needle of ['uniwiper', 'youtube', 'youtu.be', 'http']) excludes(serialized, needle, 'the storefront index');
    for (const adaptor of Object.values(index.adaptors)) {
      equal(adaptor.mattKitImageUrl, '', 'Matt has not filled a kit photo yet');
      equal(adaptor.mattVideoUrl, '', 'Matt has not filled a video yet');
    }
    const parsed = parseCsv(renderMattCsv(compiled.mattRows)).rows;
    const byKey = new Map(parsed.map((row) => [`${row.position}:${row.connector_code}`, row]));
    const adaptorRows = parseCsv(real.adaptorsCsv).rows;
    let images = 0;
    let videos = 0;
    for (const row of adaptorRows) {
      const matt = byKey.get(`${row.position}:${row.connector_code}`);
      assert(matt, `${row.position}:${row.connector_code} is in the Matt map`);
      equal(matt.reference_connector_img, row.reference_connector_img, `${row.connector_code} reference image`);
      equal(matt.reference_video_url, row.reference_video_url, `${row.connector_code} reference video`);
      if (row.reference_connector_img) images += 1;
      if (row.reference_video_url) videos += 1;
    }
    assert(images > 0 && videos > 0, `the Matt map carries ${images} reference image(s) and ${videos} reference video(s)`);
    console.log(`     the Matt map carries ${images} reference connector images and ${videos} reference videos, the index carries none`);
  });

  await check('9.5 survives: the Haval Jolion rear blade keeps the token all the way to the cart', () => {
    const sku = index.skus['EF-REAR-9.5IN-10Q-HAVAL'];
    assert(sku, 'the 9.5 in rear SKU is in the index');
    equal(sku.sizeIn, '9.5', 'the size is the string "9.5"');
    equal(sku.position, 'rear', 'the 9.5 in blade is a rear blade');
    const jolion = findVehicle((vehicle, kit) => kit.rear === 'EF-REAR-9.5IN-10Q-HAVAL');
    assert(jolion, 'a Haval Jolion resolves the 9.5 in rear blade');
    equal(jolion.make, 'Haval', 'the car is a Haval');
    assert(jolion.model.startsWith('Jolion'), `the car is a Jolion, got ${jolion.model}`);
    const items = buildCartItemsForVehicle(index, jolion, { year: 2025, includeRear: true });
    const rear = items.find((item) => item.position === 'rear');
    assert(rear, 'the set carries a rear blade');
    equal(rear.sizeIn, '9.5', 'the cart item keeps the token');
    equal(rear.sku, 'EF-REAR-9.5IN-10Q-HAVAL', 'the cart item keeps the SKU');
  });

  await check('cart items: 1 for a single-wiper car, 2 for a front pair, 3 for a set, and equal-size blades stay 2', () => {
    const single = findVehicle((vehicle, kit) => kit.passenger === null);
    assert(single, 'a single-wiper car is in the index');
    equal(buildCartItemsForVehicle(index, single, { year: single.yearTo, includeRear: true }).length, 1, 'single-wiper item count');

    const pairOnly = findVehicle((vehicle, kit) => kit.passenger !== null && kit.rear === null);
    assert(pairOnly, 'a front-pair-only car is in the index');
    const pair = buildCartItemsForVehicle(index, pairOnly, { year: pairOnly.yearTo, includeRear: true });
    equal(pair.length, 2, 'a car with no rear blade still gives 2 when Front & Rear is chosen');
    deepEqual(pair.map((item) => item.properties.Position), ['Driver', 'Passenger'], 'front pair positions');

    const withRear = findVehicle((vehicle, kit) => kit.rear !== null && kit.passenger !== null);
    const set = buildCartItemsForVehicle(index, withRear, { year: withRear.yearTo, includeRear: true });
    equal(set.length, 3, 'a car with a rear blade gives 3');
    deepEqual(set.map((item) => item.properties.Position), ['Driver', 'Passenger', 'Rear'], 'set positions');
    deepEqual(Object.keys(set[0].properties), ['Fits Vehicle', 'Adaptor', 'Position'], 'property order');
    equal(set[0].properties['Fits Vehicle'], `${withRear.yearTo} ${withRear.make} ${withRear.model}`, 'fits vehicle property');
    equal(set[2].properties.Adaptor, index.adaptors[kitOf(withRear).rearAdaptor].adaptorLabel, 'the rear blade carries the rear adaptor label');
    equal(set[0].quantity, 1, 'one blade each');
    for (const item of set) equal(item.id, null, 'no variant id is bound yet');
    assert(hasUnboundVariants(set), 'unbound variants are detected');
    deepEqual(cartPayload(set)[0], { id: null, quantity: 1, properties: set[0].properties }, 'the payload strips preview fields');

    const equalSize = findVehicle((vehicle, kit) => kit.passenger !== null && kit.passenger === kit.driver);
    assert(equalSize, 'a car with two equal front blades is in the index');
    const twins = buildCartItemsForVehicle(index, equalSize, { year: equalSize.yearTo, includeRear: false });
    equal(twins.length, 2, 'two equal-size front blades stay two items');
    equal(twins[0].sku, twins[1].sku, 'both items carry the same SKU');
    deepEqual(twins.map((item) => item.properties.Position), ['Driver', 'Passenger'], 'the two positions differ');
  });

  await check('a bad SKU, an unknown connector and an empty connector each behave as the build promises', () => {
    let thrown = null;
    try {
      compileFitment({ ...real, vehiclesCsv: vehicleRows([fixtureRow({ front_driver_sku: 'EF-BLADE-99IN' })]) });
    } catch (e) { thrown = e; }
    assert(thrown instanceof FitmentError, 'a missing SKU throws FitmentError');
    const skuError = thrown.errors.find((e) => e.code === 'unknown-sku');
    assert(skuError, `unknown-sku reported, got ${JSON.stringify(thrown.errors.map((e) => e.code))}`);
    assert(skuError.message.includes(PATHS.vehicles), `the message names the vehicles file, got ${skuError.message}`);
    assert(skuError.message.includes('row 2'), `the message names row 2, got ${skuError.message}`);
    assert(skuError.message.includes('EF-BLADE-99IN'), `the message names the SKU, got ${skuError.message}`);

    thrown = null;
    try {
      compileFitment({ ...real, vehiclesCsv: vehicleRows([fixtureRow({ front_connector_code: 'zz', front_adaptor_sku: '' })]) });
    } catch (e) { thrown = e; }
    assert(thrown instanceof FitmentError, 'an unknown connector throws FitmentError');
    const connectorError = thrown.errors.find((e) => e.code === 'unknown-connector');
    assert(connectorError, 'unknown-connector reported');
    assert(connectorError.message.includes('row 2') && connectorError.message.includes('zz'), `the message names the row and the code, got ${connectorError.message}`);

    const tbc = compileFitment({ ...real, vehiclesCsv: vehicleRows([fixtureRow({ front_connector_code: '', front_adaptor_sku: '' })]) });
    const kit = tbc.index.kits[tbc.index.vehicles[0].kit];
    equal(kit.frontAdaptor, 'front:tbc', 'an empty connector becomes the tbc adaptor');
    equal(tbc.index.adaptors['front:tbc'].adaptorSku, 'EF-ADP-TBC', 'the tbc adaptor SKU');
    equal(tbc.index.adaptors['front:tbc'].adaptorLabel, 'Needs staff check', 'the tbc adaptor label');
    equal(tbc.reviewRows[0].needs_staff_review, 'Yes', 'the row needs a staff review');
    equal(tbc.reviewRows[0].review_reason, 'tbc front connector', 'the review reason');
    equal(buildCartItemsForVehicle(tbc.index, tbc.index.vehicles[0], { year: 2022 })[0].properties.Adaptor, 'Needs staff check', 'the cart item shows the staff-check label');
  });

  await check('the Shopify table is one product per blade SKU with the price from the SKU table', () => {
    const rows = parseCsv(renderShopifyCsv(compiled.shopifyRows)).rows;
    equal(rows.length, 174, 'one row per physical blade SKU');
    equal(new Set(rows.map((row) => row['Variant SKU'])).size, 174, 'every SKU appears once');
    equal(new Set(rows.map((row) => row.Handle)).size, 174, 'every handle is unique');
    for (const row of rows) {
      const sku = index.skus[row['Variant SKU']];
      assert(sku, `${row['Variant SKU']} is in the SKU table`);
      equal(row['Variant Price'], sku.priceAud.toFixed(2), `${row['Variant SKU']} price`);
      equal(row['Image Src'], '', 'Matt adds the images');
    }
    const csv = renderShopifyCsv(compiled.shopifyRows);
    assert(csv.startsWith('Handle,Title,Body (HTML),Vendor,'), 'the Shopify bulk-import header is kept');
  });

  await check('the Matt map has 72 rows by car count and the top 10 front adaptors cover the fleet', () => {
    const rows = parseCsv(renderMattCsv(compiled.mattRows)).rows;
    equal(rows.length, 72, 'every adaptor plus the two tbc rows');
    for (let i = 1; i < rows.length; i++) {
      assert(Number(rows[i - 1].car_count) >= Number(rows[i].car_count), `row ${i + 1} is out of car-count order`);
    }
    for (const column of ['matt_adaptor_sku', 'matt_kit_image_url', 'matt_fitting_video_url']) {
      assert(MATT_HEADERS.includes(column), `${column} is a column Matt fills in`);
    }
    const front = rows.filter((row) => row.position === 'front').slice(0, 10);
    const covered = front.reduce((sum, row) => sum + Number(row.car_count), 0);
    const pct = (covered / index.stats.vehicles) * 100;
    console.log(`     top 10 front adaptors cover ${covered} of ${index.stats.vehicles} cars = ${pct.toFixed(2)}%`);
    assert(front.length === 10, 'ten front adaptors are listed');
    assert(pct >= 93, `the top 10 front adaptors cover ${pct.toFixed(2)}%, under 93%`);
  });

  await check('the staff review sheet lists every car, the 25 tbc rows first, and no undefined cell', () => {
    const rows = parseCsv(renderReviewCsv(compiled.reviewRows)).rows;
    equal(rows.length, 2506, 'one row per car');
    for (const row of rows.slice(0, 25)) {
      equal(row.needs_staff_review, 'Yes', 'the first rows need a staff check');
      assert(!row.front_connector_code || !row.rear_connector_code, `${row.make} ${row.model} has a tbc connector`);
    }
    for (const row of rows.slice(25)) equal(row.needs_staff_review, 'No', `${row.make} ${row.model} is checked`);
    const single = rows.filter((row) => row.passenger_sku === '');
    equal(single.length, 28, 'the 28 single-wiper cars show no passenger SKU');
    const rearMissing = rows.filter((row) => row.rear_size_missing === 'Yes');
    equal(rearMissing.length, 31, 'the 31 cars with a rear wiper and no size are flagged');
    for (const row of rows) {
      for (const column of REVIEW_HEADERS) {
        assert(row[column] !== undefined, `${row.make} ${row.model} ${row.years} has no ${column} value`);
        excludes(row[column], 'undefined', `${row.make} ${row.model} ${row.year} ${column}`);
      }
    }
  });

  await check('no car is hidden and no two cars share make, model and years with different kits', () => {
    const groups = new Map();
    for (const vehicle of index.vehicles) {
      const key = `${vehicle.make}|${vehicle.model}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(vehicle);
    }
    const collisions = new Set();
    const shared = new Map();
    for (const vehicle of index.vehicles) {
      const key = `${vehicle.make}|${vehicle.model}|${vehicle.yearFrom}|${vehicle.yearTo}`;
      if (!shared.has(key)) shared.set(key, new Set());
      shared.get(key).add(vehicle.kit);
      if (shared.get(key).size > 1) collisions.add(`${key} carries ${shared.get(key).size} kits`);
    }
    assert(collisions.size === 0, `${collisions.size} car(s) share make, model and years with different kits: ${[...collisions].join('; ')}`);
    for (const [key, list] of groups) {
      const years = new Set();
      for (const vehicle of list) {
        for (let year = vehicle.yearFrom; year <= vehicle.yearTo; year++) years.add(year);
      }
      const winners = new Set();
      for (const year of years) {
        const covering = list.filter((vehicle) => vehicle.yearFrom <= year && year <= vehicle.yearTo);
        const newest = Math.max(...covering.map((vehicle) => vehicle.yearFrom));
        for (const vehicle of covering) if (vehicle.yearFrom === newest) winners.add(vehicle);
      }
      for (const vehicle of list) {
        if (winners.has(vehicle)) continue;
        const twin = list.some((other) => other !== vehicle
          && other.yearFrom === vehicle.yearFrom && other.yearTo === vehicle.yearTo
          && JSON.stringify(index.kits[other.kit]) === JSON.stringify(index.kits[vehicle.kit]));
        assert(twin, `${key} hides the ${vehicle.yearFrom}-${vehicle.yearTo} row and it has no identical twin`);
      }
    }
  });

  await check('the 2-door and 4-door Nissan Pulsar N14 hatch resolve their own kit and their own SKUs', () => {
    const pulsars = index.vehicles.filter((vehicle) => vehicle.make === 'Nissan'
      && vehicle.model.startsWith('Pulsar') && vehicle.model.includes('N14') && vehicle.model.includes('Hatch')
      && vehicle.yearFrom === 1990);
    equal(pulsars.length, 2, 'the two 1990-1995 N14 hatch rows are two cars');
    const twoDoor = pulsars.find((vehicle) => vehicle.model.includes('2 Door'));
    const fourDoor = pulsars.find((vehicle) => vehicle.model.includes('4 Door'));
    assert(twoDoor, `one label names the 2 Door, got ${pulsars.map((v) => v.model).join(' / ')}`);
    assert(fourDoor, `one label names the 4 Door, got ${pulsars.map((v) => v.model).join(' / ')}`);
    const twoDoorKit = kitOf(twoDoor);
    const fourDoorKit = kitOf(fourDoor);
    equal(twoDoorKit.passenger, 'EF-BLADE-19IN', 'the 2 Door passenger blade');
    equal(fourDoorKit.passenger, 'EF-BLADE-20IN', 'the 4 Door passenger blade');
    equal(twoDoorKit.rear, 'EF-REAR-12IN-FRAME', 'the 2 Door rear blade');
    equal(fourDoorKit.rear, 'EF-REAR-18IN-FRAME', 'the 4 Door rear blade');
    equal(index.skus[twoDoorKit.passenger].sizeIn, '19', 'the 2 Door passenger blade is 19 in');
    equal(index.skus[fourDoorKit.passenger].sizeIn, '20', 'the 4 Door passenger blade is 20 in');
    equal(index.skus[twoDoorKit.rear].sizeIn, '12', 'the 2 Door rear blade is 12 in');
    equal(index.skus[fourDoorKit.rear].sizeIn, '18', 'the 4 Door rear blade is 18 in');
    const twoDoorRear = buildCartItemsForVehicle(index, twoDoor, { year: 1992, includeRear: true })
      .find((item) => item.position === 'rear');
    const fourDoorRear = buildCartItemsForVehicle(index, fourDoor, { year: 1992, includeRear: true })
      .find((item) => item.position === 'rear');
    equal(twoDoorRear.sku, 'EF-REAR-12IN-FRAME', 'a 4-door buyer can never be handed the 2-door rear blade');
    equal(fourDoorRear.sku, 'EF-REAR-18IN-FRAME', 'a 4-door buyer gets the 18 in rear blade');
    equal(twoDoorRear.properties['Fits Vehicle'], '1992 Nissan Pulsar (N14, Hatch, 2 Door)', 'the cart names the door count');
  });

  await check('the storefront finds a car, shows its blades and posts the matched variant ids', () => finderSelfTest(ROOT));

  await check('the section and its script point at the index the build just wrote', () => {
    const indexPath = path.join(ROOT, PATHS.index);
    assert(fs.existsSync(indexPath), `${PATHS.index} is missing, run --build first`);
    const shipped = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    equal(shipped.version, index.version, 'shipped index version');
    equal(shipped.brand, 'Click Blades', 'shipped brand');
    equal(shipped.vehicles.length, index.vehicles.length, 'shipped index vehicle count');
    equal(shipped.vehicles.length, 2506, 'the shipped index carries every car');
    const liquid = fs.readFileSync(path.join(ROOT, 'sections/wiper-sku-finder.liquid'), 'utf8');
    const script = fs.readFileSync(path.join(ROOT, 'assets/wiper-sku-finder.js'), 'utf8');
    assert(liquid.includes('wiper-fitment-index.json'), 'the section defaults to the index asset');
    assert(liquid.includes('wiper-sku-finder.js'), 'the section loads its own script');
    assert(script.includes('/cart/add.js'), 'the script posts to /cart/add.js');
    for (const key of ["'Fits Vehicle'", 'Adaptor', 'Position']) {
      assert(script.includes(key), `line-item properties include ${key}`);
    }
  });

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

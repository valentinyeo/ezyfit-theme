/*
 * Click Blades storefront runtime.
 *
 * One file runs on both surfaces:
 *   - the Shopify sections (header, hero finder, trust, footer) in templates/index.clickblades.json
 *   - the standalone preview built by scripts/build-clickblades-preview.mjs
 *
 * It owns the fitment model, the cart lines, the warehouse packing slip and the cart drawer.
 * It renders text with textContent and never puts index data into innerHTML, except select
 * options, which go through escapeHtml. Zero dependencies, no build step.
 *
 * Exports (window.ClickBlades) so the preview self-test can exercise the pure helpers in Node:
 *   normalizeIndex, normalizeVehicle, searchVehicles, kitLines, kitPrice, packingSlip,
 *   cartAddPlan, cartAddResult, adaptorSkuFor, bladeSkuFor, sizeMm, escapeHtml, isRemoteUrl
 */
(function (global) {
  'use strict';

  // Both the header and the hero section load this file. The first copy wins, so a Shopify
  // template that includes the sections in any order still initialises exactly once.
  if (global.ClickBlades) return;

  /* ---------------------------------------------------------------- domain */

  // Wiper blade length in millimetres. The trade table, not a formula:
  // 22 inch is sold as 550 mm, not 558.8. Data may pass sizeMm and overrides this.
  var MM_BY_INCH = {
    11: 280, 12: 300, 13: 330, 14: 350, 15: 380, 16: 400, 17: 430,
    18: 450, 19: 480, 20: 500, 21: 530, 22: 550, 23: 580, 24: 600,
    25: 630, 26: 650, 27: 680, 28: 700
  };

  // Connector family to the Click Blades adaptor SKU suffix. Schools of hook, push button,
  // pinch tab, side pin, bayonet, top lock, rear clip and screw arm are all sold separately.
  var ADAPTOR_SUFFIX = {
    jh: 'JHOOK', hook: 'JHOOK', jhook: 'JHOOK', u: 'JHOOK',
    pb16: 'PB16', pb19: 'PB19', push: 'PB19', button: 'PB19',
    pt: 'PINCHTAB', pinch: 'PINCHTAB', pt22: 'PT22',
    sp: 'SPIN', side: 'SPIN', pin: 'SPIN',
    bay: 'BAYONET', bayonet: 'BAYONET',
    tl: 'TOPLOCK', top: 'TOPLOCK', toplock: 'TOPLOCK',
    rc: 'REARCLIP', rear: 'REARCLIP',
    scr: 'SCREW', screw: 'SCREW',
    aero: 'AERO'
  };

  var ADAPTOR_LABEL = {
    jh: 'J-Hook (U-Hook)',
    pb16: 'Push Button 16mm',
    pb19: 'Push Button 19mm',
    pt: 'Pinch Tab',
    pt22: 'Pinch Tab 22mm (Wide)',
    sp: 'Side Pin',
    bay: 'Bayonet (Lucas)',
    tl: 'Top Lock r02/r03',
    rc: 'Rear Clip (Plastic Arm)',
    scr: 'Screw Fit (Classic Arm)',
    aero: 'Aero Flat'
  };

  var POSITION_LABEL = { driver: 'Front Driver', passenger: 'Front Passenger', rear: 'Rear' };
  var POSITION_ORDER = ['driver', 'passenger', 'rear'];

  function str(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
  }

  function firstValue(object, keys) {
    if (!object) return undefined;
    for (var i = 0; i < keys.length; i += 1) {
      var value = object[keys[i]];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
  }

  function toNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    var n = Number(value);
    return isFinite(n) ? n : null;
  }

  function escapeHtml(value) {
    return str(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Only absolute or protocol-relative URLs survive. A relative /assets path from a fitment
  // index would be a broken image on the preview file, and javascript: must never reach src.
  function isRemoteUrl(value) {
    var url = str(value);
    if (!url) return false;
    if (/^https?:\/\//i.test(url)) return true;
    return /^\/\//.test(url);
  }

  function isPlaceholderUrl(value) {
    return /placeholder|example\.com|TODO|FIXME/i.test(str(value));
  }

  function sizeMm(sizeIn, explicit) {
    var given = toNumber(explicit);
    if (given !== null) return given;
    var inch = toNumber(sizeIn);
    if (inch === null) return null;
    if (MM_BY_INCH[inch]) return MM_BY_INCH[inch];
    return Math.round(inch * 25.4);
  }

  function connectorCode(raw) {
    var code = str(
      firstValue(raw, ['connectorCode', 'connector', 'adaptorCode', 'adaptor_code'])
    ).toLowerCase();
    if (code) return code;
    var nested = raw && raw.adaptor;
    if (nested && typeof nested === 'object') return str(firstValue(nested, ['code', 'connectorCode'])).toLowerCase();
    return '';
  }

  // The warehouse picks from Click Blades' own SKUs, so a legacy supplier SKU in the fitment
  // data is replaced rather than printed on the packing slip. A record that already carries an
  // EF SKU keeps it, which is what the 2,506-car index will do once it is merged.
  function adaptorSkuFor(code, givenSku) {
    var explicit = str(givenSku);
    if (/^EF-ADP-/i.test(explicit)) return explicit;
    var family = ADAPTOR_SUFFIX[code] || str(code).toUpperCase() || 'GENERIC';
    return 'EF-ADP-' + family;
  }

  function bladeSkuFor(position, sizeIn, givenSku) {
    var explicit = str(givenSku);
    // The merged index names rear blades EF-REAR-<size>IN-<arm>, so a real rear SKU is kept
    // exactly as the warehouse shelf carries it.
    if (/^EF-(BLADE|REAR)-/i.test(explicit)) return explicit;
    var inch = toNumber(sizeIn);
    if (inch === null) return '';
    return position === 'rear' ? 'EF-BLADE-R' + inch + 'IN' : 'EF-BLADE-' + inch + 'IN';
  }

  function adaptorLabelFor(code, givenLabel) {
    var explicit = str(givenLabel);
    if (explicit) return explicit;
    return ADAPTOR_LABEL[code] || 'Clip-on adaptor';
  }

  function normalizeBlade(raw, position) {
    if (!raw || typeof raw !== 'object') return null;
    var sizeIn = toNumber(firstValue(raw, ['sizeIn', 'size_in', 'inch', 'lengthIn', 'length']));
    if (sizeIn === null) return null;
    var price = toNumber(firstValue(raw, ['priceAud', 'price', 'price_aud']));
    return {
      position: position,
      positionLabel: POSITION_LABEL[position],
      sizeIn: sizeIn,
      sizeMm: sizeMm(sizeIn, firstValue(raw, ['sizeMm', 'size_mm', 'lengthMm'])),
      sku: bladeSkuFor(position, sizeIn, firstValue(raw, ['sku', 'bladeSku', 'blade_sku'])),
      variantId: toNumber(firstValue(raw, ['variantId', 'variant_id', 'id'])),
      price: price === null ? 0 : price
    };
  }

  function normalizeBlades(raw) {
    var blades = (raw && raw.blades) || {};
    var driverRaw = blades.driver || firstValue(raw, ['frontDriver', 'front_driver']);
    var passengerRaw = blades.passenger || firstValue(raw, ['frontPassenger', 'front_passenger']);
    var rearRaw = blades.rear || firstValue(raw, ['rearBlade', 'rear_blade']);
    return {
      driver: normalizeBlade(driverRaw, 'driver'),
      passenger: normalizeBlade(passengerRaw, 'passenger'),
      rear: normalizeBlade(rearRaw, 'rear')
    };
  }

  function yearRange(raw) {
    var years = Array.isArray(raw && raw.years) ? raw.years.map(Number).filter(function (n) { return isFinite(n); }) : [];
    var from = toNumber(firstValue(raw || {}, ['yearFrom', 'year_from', 'from', 'year']));
    var to = toNumber(firstValue(raw || {}, ['yearTo', 'year_to', 'to']));
    if (years.length) {
      var sorted = years.slice().sort(function (a, b) { return a - b; });
      return { years: sorted, from: from === null ? sorted[0] : from, to: to === null ? sorted[sorted.length - 1] : to };
    }
    if (from === null) return { years: [], from: null, to: null };
    if (to === null) to = from;
    var filled = [];
    for (var y = from; y <= to; y += 1) filled.push(y);
    return { years: filled, from: from, to: to };
  }

  function normalizeVehicle(raw, currency) {
    if (!raw || typeof raw !== 'object') return null;
    var blades = normalizeBlades(raw);
    if (!blades.driver) return null;
    var make = str(firstValue(raw, ['make', 'brand']));
    var model = str(firstValue(raw, ['model']));
    var range = yearRange(raw);
    if (!make || !model) return null;

    var code = connectorCode(raw);
    var adaptorSource = raw.adaptor && typeof raw.adaptor === 'object' ? raw.adaptor : {};
    var videoUrl = firstValue(raw, ['mattVideoUrl', 'installVideoUrl', 'videoUrl', 'install_video_url']) ||
      firstValue(adaptorSource, ['installVideoUrl', 'videoUrl']);
    var videoSlot = str(firstValue(raw, ['videoSlot', 'video_slot', 'adaptorVideoSlot'])) ||
      firstValue(adaptorSource, ['videoSlot']) || code;
    var kitImage = firstValue(raw, ['mattKitImageUrl', 'kitImageUrl', 'kit_image_url', 'imageUrl']) ||
      firstValue(adaptorSource, ['kitImageUrl', 'imageUrl']);

    var pricesSource = (raw && raw.prices) || {};
    var storedFront = toNumber(firstValue(raw, ['frontPairPriceAud', 'frontPairPrice'])) ||
      toNumber(pricesSource.frontPair);
    var storedSet = toNumber(firstValue(raw, ['setPriceAud', 'setPrice', 'fullSetPriceAud'])) ||
      toNumber(pricesSource.set);

    var vehicle = {
      id: str(raw.id) || make + '-' + model,
      make: make,
      model: model,
      years: range.years,
      yearFrom: range.from,
      yearTo: range.to,
      yearLabel: range.from && range.to ? (range.from === range.to ? String(range.from) : range.from + '\u2013' + range.to) : '',
      blades: blades,
      hasRear: !!blades.rear,
      connector: {
        code: code,
        label: adaptorLabelFor(code, firstValue(raw, ['adaptorLabel', 'connectorLabel']) || firstValue(adaptorSource, ['label'])),
        sku: adaptorSkuFor(code, firstValue(raw, ['adaptorSku', 'adaptor_sku']) || firstValue(adaptorSource, ['sku'])),
        armCode: str(firstValue(raw, ['armCode', 'arm_code']) || firstValue(adaptorSource, ['armCode'])),
        videoUrl: isRemoteUrl(videoUrl) && !isPlaceholderUrl(videoUrl) ? str(videoUrl) : '',
        videoSlot: videoSlot,
        kitImageUrl: isRemoteUrl(kitImage) ? str(kitImage) : ''
      },
      currency: currency || 'AUD'
    };
    vehicle.fitLabel = vehicle.make + ' ' + vehicle.model + (vehicle.yearLabel ? ' ' + vehicle.yearLabel : '');
    vehicle.searchText = (vehicle.make + ' ' + vehicle.model + ' ' + vehicle.yearLabel + ' ' + vehicle.years.join(' ')).toLowerCase();
    vehicle.prices = {
      front: storedFront,
      set: storedSet
    };
    return vehicle;
  }

  // The merged 2,506-car index shares blades, adaptors and kits across cars: a vehicle carries a
  // kit index, the kit names SKU keys, and the SKU record carries the size, price and variant.
  // Expanding it here keeps normalizeVehicle the only place that knows the vehicle shape.
  function kitFor(kits, ref) {
    if (!kits) return null;
    if (Array.isArray(kits)) {
      var at = toNumber(ref);
      return at === null ? null : kits[at] || null;
    }
    if (typeof kits === 'object') return kits[str(ref)] || null;
    return null;
  }

  function bladeFromSku(skus, key, position) {
    if (!key) return null;
    var record = skus && skus[str(key)];
    if (!record || typeof record !== 'object') return null;
    return {
      position: position,
      sizeIn: firstValue(record, ['sizeIn', 'size_in', 'inch', 'lengthIn']),
      sizeMm: firstValue(record, ['sizeMm', 'size_mm', 'lengthMm']),
      sku: str(key),
      variantId: firstValue(record, ['variantId', 'variant_id']),
      priceAud: firstValue(record, ['priceAud', 'price', 'price_aud'])
    };
  }

  function adaptorFromIndex(adaptors, key) {
    if (!key) return {};
    var record = adaptors && adaptors[str(key)];
    return record && typeof record === 'object' ? record : {};
  }

  function slug(value) {
    return str(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  function expandNormalizedVehicle(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.blades) return raw;
    var kit = kitFor(index.kits, raw.kit);
    if (!kit) return null;
    var front = adaptorFromIndex(index.adaptors, kit.frontAdaptor);
    var blades = {
      driver: bladeFromSku(index.skus, kit.driver, 'driver'),
      passenger: bladeFromSku(index.skus, kit.passenger, 'passenger'),
      rear: bladeFromSku(index.skus, kit.rear, 'rear')
    };
    if (!blades.driver) return null;
    return {
      id: slug(raw.make + ' ' + raw.model + ' ' + (raw.yearFrom || '') + ' ' + (raw.yearTo || '')),
      make: raw.make,
      model: raw.model,
      yearFrom: raw.yearFrom,
      yearTo: raw.yearTo,
      years: raw.years,
      connectorCode: front.connectorCode || '',
      adaptorSku: front.adaptorSku || '',
      adaptorLabel: front.adaptorLabel || '',
      armCode: front.armCode || '',
      mattKitImageUrl: front.mattKitImageUrl || '',
      mattVideoUrl: front.mattVideoUrl || '',
      videoSlot: front.armCode || front.connectorCode || '',
      blades: blades
    };
  }

  function normalizeIndex(index, options) {
    var currency = str((index && index.currency) || (options && options.currency)) || 'AUD';
    var rawVehicles = (index && (index.vehicles || index.rows || index.cars)) || [];
    var normalized = !!(index && index.kits && index.skus && index.adaptors);
    var vehicles = [];
    for (var i = 0; i < rawVehicles.length; i += 1) {
      var source = normalized ? expandNormalizedVehicle(rawVehicles[i], index) : rawVehicles[i];
      var vehicle = normalizeVehicle(source, currency);
      if (vehicle) vehicles.push(vehicle);
    }
    vehicles.sort(function (a, b) {
      if (a.make !== b.make) return a.make < b.make ? -1 : 1;
      if (a.model !== b.model) return a.model < b.model ? -1 : 1;
      return (a.yearFrom || 0) - (b.yearFrom || 0);
    });
    return {
      version: (index && index.version) || 1,
      currency: currency,
      vehicles: vehicles,
      count: vehicles.length
    };
  }

  /* ---------------------------------------------------------------- cart */

  function kitPositions(vehicle, kit) {
    var positions = ['driver'];
    if (vehicle.blades.passenger) positions.push('passenger');
    if (kit === 'set' && vehicle.blades.rear) positions.push('rear');
    return positions;
  }

  // One cart line per blade, even when both front blades are the same length: the driver and
  // passenger blades are different physical parts and the warehouse picks them by position.
  function kitLines(vehicle, kit) {
    if (!vehicle) return [];
    return kitPositions(vehicle, kit).map(function (position) {
      var blade = vehicle.blades[position];
      return {
        position: position,
        positionLabel: POSITION_LABEL[position],
        title: vehicle.fitLabel + ' ' + POSITION_LABEL[position],
        sizeIn: blade.sizeIn,
        sizeMm: blade.sizeMm,
        sku: blade.sku,
        variantId: blade.variantId,
        quantity: 1,
        unitPrice: blade.price,
        properties: {
          'Fits Vehicle': vehicle.fitLabel,
          Position: POSITION_LABEL[position],
          Adaptor: vehicle.connector.label
        }
      };
    });
  }

  function kitPrice(vehicle, kit) {
    if (!vehicle) return 0;
    var lines = kitLines(vehicle, kit);
    var total = lines.reduce(function (sum, line) { return sum + (line.unitPrice || 0); }, 0);
    if (total > 0) return Math.round(total * 100) / 100;
    var stored = kit === 'set'
      ? (vehicle.prices.set !== null ? vehicle.prices.set : vehicle.prices.front)
      : vehicle.prices.front;
    return stored === null || stored === undefined ? 0 : stored;
  }

  // What the warehouse picker reads: the exact blade SKUs plus the adaptor SKU off the shelf.
  function packingSlip(vehicle, kit) {
    if (!vehicle) return { blades: [], adaptor: null, totalUnits: 0 };
    var rows = kitLines(vehicle, kit).map(function (line) {
      return {
        sku: line.sku,
        position: line.position,
        positionLabel: line.positionLabel,
        sizeIn: line.sizeIn,
        sizeMm: line.sizeMm,
        quantity: line.quantity,
        kind: 'blade'
      };
    });
    var adaptor = {
      sku: vehicle.connector.sku,
      label: vehicle.connector.label,
      quantity: 1,
      kind: 'adaptor'
    };
    return {
      blades: rows,
      adaptor: adaptor,
      totalUnits: rows.reduce(function (sum, row) { return sum + row.quantity; }, 0) + 1
    };
  }

  /* -------------------------------------------------------------- search */

  function searchVehicles(vehicles, query, limit) {
    var q = str(query).toLowerCase();
    var cap = limit || 8;
    if (!q) return [];
    var words = q.split(/\s+/).filter(Boolean);
    var hits = [];
    for (var i = 0; i < vehicles.length && hits.length < cap; i += 1) {
      var haystack = vehicles[i].searchText;
      var matches = true;
      for (var w = 0; w < words.length; w += 1) {
        if (haystack.indexOf(words[w]) === -1) { matches = false; break; }
      }
      if (matches) hits.push(vehicles[i]);
    }
    return hits;
  }

  function uniqueMakes(vehicles) {
    var seen = {};
    var out = [];
    vehicles.forEach(function (v) {
      if (!seen[v.make]) { seen[v.make] = true; out.push(v.make); }
    });
    return out.sort();
  }

  function modelsFor(vehicles, make) {
    var seen = {};
    var out = [];
    vehicles.forEach(function (v) {
      if (v.make !== make) return;
      if (!seen[v.model]) { seen[v.model] = true; out.push(v.model); }
    });
    return out.sort();
  }

  function vehiclesFor(vehicles, make, model) {
    return vehicles.filter(function (v) { return v.make === make && v.model === model; });
  }

  // A quick pick like "Toyota Hilux" names a family with a dozen generations in the merged index,
  // so the newest generation wins: a shopper clicking the chip owns the current car, not the 1989 one.
  function findVehicle(vehicles, query) {
    var want = str(query).toLowerCase();
    if (!want) return null;
    var prefix = null;
    for (var i = 0; i < vehicles.length; i += 1) {
      var v = vehicles[i];
      var label = (v.make + ' ' + v.model).toLowerCase();
      if (label === want) return v;
      var make = v.make.toLowerCase();
      var model = v.model.toLowerCase();
      var startsWith = label.indexOf(want) === 0;
      var makeThenModel = want.indexOf(make + ' ') === 0 && model.indexOf(want.slice(make.length + 1)) === 0;
      if (!startsWith && !makeThenModel) continue;
      if (!prefix ||
          (v.yearTo || 0) > (prefix.yearTo || 0) ||
          ((v.yearTo || 0) === (prefix.yearTo || 0) && (v.yearFrom || 0) > (prefix.yearFrom || 0))) {
        prefix = v;
      }
    }
    return prefix || searchVehicles(vehicles, want, 1)[0] || null;
  }

  function money(amount, currency) {
    var value = toNumber(amount) || 0;
    var prefix = str(currency).toUpperCase() === 'AUD' ? 'A$' : '$';
    return prefix + value.toFixed(2);
  }

  /* ------------------------------------------------------------ DOM build */

  var NS = 'http://www.w3.org/2000/svg';

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function svgNode(tag, attrs) {
    var element = document.createElementNS(NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        element.setAttribute(key, String(attrs[key]));
      });
    }
    return element;
  }

  function setOptions(select, values, placeholder, formatLabel) {
    var html = '<option value="">' + escapeHtml(placeholder) + '</option>';
    html += values.map(function (value) {
      var label = formatLabel ? formatLabel(value) : value;
      return '<option value="' + escapeHtml(value) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    select.innerHTML = html;
  }

  function icon(name) {
    var spec = {
      tick: '<path d="M20 6 9 17l-5-5"/>',
      cart: '<circle cx="9" cy="20" r="1.6"/><circle cx="18" cy="20" r="1.6"/><path d="M2 3h2.6l2.4 11.2A2 2 0 0 0 9 15.8h9.4A2 2 0 0 0 20.3 14L22 7H6"/>',
      close: '<path d="M18 6 6 18M6 6l12 12"/>',
      play: '<path d="M6 3v18l15-9z"/>',
      bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6z"/>',
      shield: '<path d="M12 2 3 6v6c0 6 9 10 9 10s9-4 9-10V6z"/>',
      box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'
    };
    var element = svgNode('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    element.setAttribute('focusable', 'false');
    element.innerHTML = spec[name] || spec.tick;
    return element;
  }

  // Connector drawings by family: an arm and the clip that slides onto it.
  function adaptorDrawing(code) {
    var family = ADAPTOR_SUFFIX[code] || '';
    var parts = [
      { tag: 'rect', attrs: { x: 6, y: 34, width: 62, height: 12, rx: 6, fill: '#94a3b8' } }
    ];
    if (family === 'JHOOK') {
      parts.push({ tag: 'path', attrs: { d: 'M68 40h8a10 10 0 0 1 0 20h-6', fill: 'none', stroke: '#0f172a', 'stroke-width': 6, 'stroke-linecap': 'round' } });
    } else if (family === 'PB16' || family === 'PB19') {
      parts.push({ tag: 'rect', attrs: { x: 64, y: 26, width: 34, height: 28, rx: 6, fill: '#0f172a' } });
      parts.push({ tag: 'circle', attrs: { cx: 81, cy: 40, r: 6, fill: '#f59e0b' } });
    } else if (family === 'PINCHTAB' || family === 'PT22') {
      parts.push({ tag: 'rect', attrs: { x: 64, y: 26, width: 30, height: 10, rx: 3, fill: '#0f172a' } });
      parts.push({ tag: 'rect', attrs: { x: 64, y: 44, width: 30, height: 10, rx: 3, fill: '#0f172a' } });
    } else if (family === 'SPIN') {
      parts.push({ tag: 'rect', attrs: { x: 64, y: 28, width: 22, height: 24, rx: 4, fill: '#0f172a' } });
      parts.push({ tag: 'circle', attrs: { cx: 94, cy: 40, r: 7, fill: 'none', stroke: '#0f172a', 'stroke-width': 5 } });
    } else if (family === 'BAYONET') {
      parts.push({ tag: 'rect', attrs: { x: 64, y: 30, width: 40, height: 20, rx: 3, fill: '#0f172a' } });
      parts.push({ tag: 'rect', attrs: { x: 72, y: 36, width: 12, height: 8, rx: 2, fill: '#f59e0b' } });
    } else if (family === 'TOPLOCK') {
      parts.push({ tag: 'path', attrs: { d: 'M66 24h30v10H76v22h20v10H66z', fill: '#0f172a' } });
    } else if (family === 'REARCLIP') {
      parts.push({ tag: 'path', attrs: { d: 'M66 30h14v20H66z', fill: '#0f172a' } });
      parts.push({ tag: 'path', attrs: { d: 'M84 36h18a6 6 0 0 1 0 12H84', fill: 'none', stroke: '#0f172a', 'stroke-width': 5 } });
    } else if (family === 'SCREW') {
      parts.push({ tag: 'rect', attrs: { x: 64, y: 30, width: 30, height: 20, rx: 3, fill: '#0f172a' } });
      parts.push({ tag: 'path', attrs: { d: 'm74 36 10 8M84 36l-10 8', stroke: '#f59e0b', 'stroke-width': 2.5, fill: 'none' } });
    } else {
      parts.push({ tag: 'rect', attrs: { x: 64, y: 28, width: 32, height: 24, rx: 5, fill: '#0f172a' } });
      parts.push({ tag: 'rect', attrs: { x: 72, y: 34, width: 16, height: 12, rx: 3, fill: '#f59e0b' } });
    }
    var group = svgNode('svg', { viewBox: '0 0 116 80', role: 'img', 'aria-label': 'Connector diagram' });
    parts.forEach(function (part) {
      group.appendChild(svgNode(part.tag, part.attrs));
    });
    return group;
  }

  // Blade kit drawing: bars scaled to the real blade lengths, so a 16/22 pair reads as unequal.
  function kitDrawing(vehicle) {
    var positions = kitPositions(vehicle, 'set');
    var svg = svgNode('svg', {
      viewBox: '0 0 320 ' + (positions.length * 34 + 10),
      role: 'img',
      'aria-label': 'Blade kit: ' + positions.map(function (position) {
        return POSITION_LABEL[position] + ' ' + vehicle.blades[position].sizeIn + ' inch';
      }).join(', ')
    });
    svg.setAttribute('class', 'cb-kit__svg');
    positions.forEach(function (position, index) {
      var blade = vehicle.blades[position];
      var top = 6 + index * 34;
      var width = 70 + ((blade.sizeIn - 10) / 18) * 200;
      var label = svgNode('text', { x: 0, y: top + 9, fill: '#64748b', 'font-size': 10, 'font-weight': 600 });
      label.textContent = POSITION_LABEL[position].toUpperCase() + ' \u00b7 ' + blade.sizeIn + '\u2033';
      svg.appendChild(label);
      svg.appendChild(svgNode('rect', { x: 0, y: top + 14, width: Math.round(width), height: 14, rx: 7, fill: '#1e293b' }));
      svg.appendChild(svgNode('rect', { x: 8, y: top + 18, width: Math.max(20, Math.round(width) - 26), height: 3, rx: 1.5, fill: '#475569' }));
      svg.appendChild(svgNode('rect', { x: Math.round(width) - 12, y: top + 14, width: 6, height: 14, rx: 3, fill: '#0f172a' }));
      var mm = svgNode('text', { x: Math.round(width) + 6, y: top + 25, fill: '#0f172a', 'font-size': 11, 'font-weight': 700 });
      mm.textContent = blade.sizeMm + ' mm';
      svg.appendChild(mm);
    });
    return svg;
  }

  function videoSlot(vehicle) {
    var wrap = node('div', 'cb-video');
    var url = vehicle.connector.videoUrl;
    if (url) {
      var youtube = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
      if (youtube) {
        var frame = node('iframe', 'cb-video__frame');
        frame.src = 'https://www.youtube-nocookie.com/embed/' + youtube[1];
        frame.title = 'Fitting video: ' + vehicle.connector.label;
        frame.loading = 'lazy';
        frame.setAttribute('allow', 'accelerometer; encrypted-media; picture-in-picture');
        frame.setAttribute('allowfullscreen', '');
        wrap.appendChild(frame);
        return wrap;
      }
      if (/\.(mp4|webm|ogv|mov)(\?|$)/i.test(url)) {
        var video = node('video', 'cb-video__frame');
        video.src = url;
        video.controls = true;
        video.preload = 'metadata';
        video.setAttribute('playsinline', '');
        wrap.appendChild(video);
        return wrap;
      }
      var link = node('a', 'cb-btn cb-btn--ghost');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Watch the fit video';
      wrap.appendChild(link);
      wrap.classList.add('cb-video--link');
      return wrap;
    }
    var placeholder = node('div', 'cb-video__placeholder');
    var playIcon = icon('play');
    playIcon.classList.add('cb-video__icon');
    placeholder.appendChild(playIcon);
    placeholder.appendChild(node('strong', null, '2-Minute Install Video'));
    placeholder.appendChild(node('span', null, 'Adaptor: ' + vehicle.connector.label + ' \u00b7 ready for Matt\u2019s clip'));
    wrap.appendChild(placeholder);
    return wrap;
  }

  /* ----------------------------------------------------------- app state */

  var state = {
    index: null,
    vehicle: null,
    kit: 'front',
    config: { cartMode: 'preview', currency: 'AUD', indexUrl: '' },
    localCart: [],
    shopifyCart: null,
    lastFocus: null
  };

  var STORAGE_KEY = 'clickblades.cart.v1';

  function configFromDom() {
    var config = { cartMode: 'preview', currency: 'AUD', indexUrl: '' };
    var script = document.querySelector('[data-cb-config]');
    if (script) {
      try {
        var parsed = JSON.parse(script.textContent || '{}');
        Object.keys(parsed).forEach(function (key) { config[key] = parsed[key]; });
      } catch (error) {
        config.error = 'The shop settings could not be read.';
      }
    }
    var scope = document.querySelector('[data-cb-scope]');
    if (!config.cartMode) config.cartMode = (scope && scope.getAttribute('data-cb-cart-mode')) || 'preview';
    // The local preview drawer is opt-in: a live Shopify section never falls back to it just
    // because a blade has no variant yet.
    if (config.preview === undefined && scope && scope.getAttribute('data-cb-mode') === 'preview') {
      config.preview = true;
    }
    if (!config.currency && config.cartMode === 'shopify') config.currency = 'AUD';
    return config;
  }

  function loadIndex(config, done) {
    var inline = document.getElementById('cb-fitment-index');
    if (inline) {
      try {
        done(null, JSON.parse(inline.textContent || '{}'));
      } catch (error) {
        done(new Error('inline index unreadable'));
      }
      return;
    }
    if (!config.indexUrl || typeof fetch !== 'function') {
      done(new Error('no index url'));
      return;
    }
    fetch(config.indexUrl, { credentials: 'same-origin' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (json) { done(null, json); })
      .catch(function () { done(new Error('index unavailable')); });
  }

  function loadLocalCart() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  function saveLocalCart() {
    try {
      if (global.localStorage) global.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.localCart));
    } catch (error) {
      /* private mode: the cart still works for this page view */
    }
  }

  function setStatus(message, tone) {
    var target = document.querySelector('[data-cb-finder-status]');
    if (!target) return;
    target.textContent = message || '';
    if (tone) target.setAttribute('data-tone', tone);
    else target.removeAttribute('data-tone');
  }

  function announce(message) {
    var live = document.querySelector('[data-cb-live]');
    if (!live) return;
    live.textContent = '';
    global.setTimeout(function () { live.textContent = message; }, 30);
  }

  /* -------------------------------------------------------------- render */

  function renderBladeList(vehicle, target) {
    target.textContent = '';
    kitPositions(vehicle, 'set').forEach(function (position) {
      var blade = vehicle.blades[position];
      var row = node('div', 'cb-blade');
      row.appendChild(node('span', 'cb-blade__pos', blade.positionLabel));
      var size = node('span', 'cb-blade__size');
      size.appendChild(node('span', null, blade.sizeIn + '\u2033'));
      size.appendChild(node('small', null, ' / ' + blade.sizeMm + ' mm'));
      row.appendChild(size);
      row.appendChild(node('span', 'cb-blade__sku', blade.sku));
      target.appendChild(row);
    });
  }

  function renderKitVisual(vehicle, target) {
    target.textContent = '';
    if (vehicle.connector.kitImageUrl) {
      var image = node('img', 'cb-kit__img');
      image.src = vehicle.connector.kitImageUrl;
      image.alt = 'Blade kit for ' + vehicle.fitLabel + ' with the ' + vehicle.connector.label + ' adaptor';
      image.loading = 'lazy';
      target.appendChild(image);
      return;
    }
    target.appendChild(kitDrawing(vehicle));
  }

  function renderAdaptor(vehicle, target) {
    target.textContent = '';
    var figure = node('figure', 'cb-adaptor__fig');
    figure.appendChild(adaptorDrawing(vehicle.connector.code));
    target.appendChild(figure);
    var copy = node('div', null);
    copy.appendChild(node('span', 'cb-adaptor__badge', 'Adaptor ' + (vehicle.connector.code || 'included').toUpperCase()));
    copy.appendChild(node('div', 'cb-adaptor__label', vehicle.connector.label));
    copy.appendChild(node('div', 'cb-adaptor__note', 'Pre-fitted to your blades, so it clips straight on.'));
    target.appendChild(copy);
  }

  function renderPackingSlip(vehicle, kit, target) {
    target.textContent = '';
    var slip = packingSlip(vehicle, kit);
    var details = node('details', 'cb-slip');
    var summary = node('summary', 'cb-slip__summary');
    summary.appendChild(node('span', null, 'See what your warehouse picker sees'));
    details.appendChild(summary);
    var body = node('div', 'cb-slip__body');
    slip.blades.forEach(function (row) {
      var line = node('div', 'cb-slip__row');
      line.appendChild(node('strong', null, row.quantity + ' \u00d7 ' + row.sku));
      line.appendChild(node('span', null, row.positionLabel));
      body.appendChild(line);
    });
    var adaptorRow = node('div', 'cb-slip__row');
    adaptorRow.appendChild(node('strong', null, slip.adaptor.quantity + ' \u00d7 ' + slip.adaptor.sku));
    adaptorRow.appendChild(node('span', null, 'Adaptor'));
    body.appendChild(adaptorRow);
    body.appendChild(node('p', 'cb-slip__hint', 'Exactly these SKUs leave the Australian warehouse. No substitutions, no cut-down blades.'));
    details.appendChild(body);
    target.appendChild(details);
  }

  function renderKitPicker(vehicle, target) {
    target.textContent = '';
    var options = [
      { kit: 'front', name: 'Front Pair', note: 'Driver and passenger blades', price: kitPrice(vehicle, 'front') },
      { kit: 'set', name: 'Front & Rear', note: 'Front pair plus rear blade', price: kitPrice(vehicle, 'set'), unavailable: !vehicle.hasRear }
    ];
    options.forEach(function (option) {
      var label = node('label', 'cb-option');
      if (option.unavailable) label.setAttribute('data-unavailable', 'true');
      var input = node('input');
      input.type = 'radio';
      input.name = 'cb-kit';
      input.value = option.kit;
      input.checked = state.kit === option.kit && !option.unavailable;
      input.addEventListener('change', function () {
        state.kit = option.kit;
        updateKitUi();
      });
      label.appendChild(input);
      label.appendChild(node('span', 'cb-option__name', option.name));
      label.appendChild(node('span', 'cb-option__price', money(option.price, vehicle.currency)));
      label.appendChild(node('span', 'cb-option__sub', option.unavailable ? 'No rear wiper on this vehicle' : option.note));
      target.appendChild(label);
    });
  }

  function currentKit() {
    if (!state.vehicle) return state.kit;
    if (state.kit === 'set' && !state.vehicle.hasRear) return 'front';
    return state.kit;
  }

  function updateKitUi() {
    var vehicle = state.vehicle;
    if (!vehicle) return;
    var kit = currentKit();
    var price = document.querySelector('[data-cb-price]');
    if (price) price.textContent = money(kitPrice(vehicle, kit), vehicle.currency);
    var note = document.querySelector('[data-cb-price-note]');
    if (note) note.textContent = kit === 'set' ? 'Front and rear blades, adaptor included' : 'Front pair, adaptor included';
    var slip = document.querySelector('[data-cb-slip]');
    if (slip) renderPackingSlip(vehicle, kit, slip);
    var button = document.querySelector('[data-cb-add]');
    if (button) {
      button.disabled = false;
      button.textContent = kit === 'set' ? 'Add Front & Rear Set to Cart' : 'Add Front Pair to Cart';
    }
  }

  function renderResult(vehicle) {
    var target = document.querySelector('[data-cb-result]');
    if (!target) return;
    target.textContent = '';
    if (!vehicle) return;

    var card = node('div', 'cb-result__card');

    var head = node('div', 'cb-result__head');
    head.appendChild(node('div', 'cb-result__vehicle', vehicle.make + ' ' + vehicle.model));
    head.appendChild(node('div', 'cb-result__years', vehicle.yearLabel ? 'Fits ' + vehicle.yearLabel : 'Fits this model'));
    card.appendChild(head);

    var body = node('div', 'cb-result__body');

    var bladesSection = node('div', 'cb-result__section');
    bladesSection.appendChild(node('div', 'cb-result__section-title', 'Your blades'));
    var bladeList = node('div', 'cb-blades');
    renderBladeList(vehicle, bladeList);
    bladesSection.appendChild(bladeList);
    var kitVisual = node('div', 'cb-kit');
    renderKitVisual(vehicle, kitVisual);
    bladesSection.appendChild(kitVisual);
    body.appendChild(bladesSection);

    var fitSection = node('div', 'cb-result__section');
    fitSection.appendChild(node('div', 'cb-result__section-title', 'Your connector'));
    var adaptor = node('div', 'cb-adaptor');
    renderAdaptor(vehicle, adaptor);
    fitSection.appendChild(adaptor);
    fitSection.appendChild(videoSlot(vehicle));
    body.appendChild(fitSection);

    var buySection = node('div', 'cb-result__section cb-result__section--split');
    buySection.appendChild(node('div', 'cb-result__section-title', 'Choose your kit'));
    var picker = node('div', 'cb-kitpick');
    renderKitPicker(vehicle, picker);
    buySection.appendChild(picker);
    var slip = node('div');
    slip.setAttribute('data-cb-slip', '');
    buySection.appendChild(slip);
    body.appendChild(buySection);

    card.appendChild(body);

    var buy = node('div', 'cb-buy');
    var row = node('div', 'cb-buy__row');
    var price = node('div', 'cb-buy__price');
    price.setAttribute('data-cb-price', '');
    row.appendChild(price);
    var note = node('div', 'cb-buy__note');
    note.setAttribute('data-cb-price-note', '');
    row.appendChild(note);
    buy.appendChild(row);

    var button = node('button', 'cb-btn cb-btn--cta');
    button.type = 'button';
    button.setAttribute('data-cb-add', '');
    button.addEventListener('click', function () { addCurrentKit(button); });
    buy.appendChild(button);
    buy.appendChild(node('div', 'cb-buy__fine', 'Free express shipping in Australia \u00b7 12-month streak-free warranty'));
    var addStatus = node('div', 'cb-add-status');
    addStatus.setAttribute('data-cb-add-status', '');
    addStatus.setAttribute('role', 'status');
    buy.appendChild(addStatus);
    card.appendChild(buy);

    target.appendChild(card);
    updateKitUi();
  }

  /* ------------------------------------------------------------- finder */

  var finder = {};

  function applyVehicle(vehicle, options) {
    state.vehicle = vehicle;
    state.kit = 'front';
    renderResult(vehicle);
    if (!options || options.scroll !== false) {
      var result = document.querySelector('[data-cb-result]');
      if (result && result.scrollIntoView && global.matchMedia && global.matchMedia('(max-width: 959px)').matches) {
        result.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
    var status = document.querySelector('[data-cb-finder-status]');
    if (status) status.textContent = '';
    announce('Found your blades for the ' + vehicle.fitLabel);
  }

  function populateYears(make, model, options) {
    if (!finder.year) return;
    var matches = vehiclesFor(state.index.vehicles, make, model);
    if (!matches.length) {
      setOptions(finder.year, [], 'Year', null);
      finder.year.disabled = true;
      return;
    }
    var startYears = matches.map(function (v) { return v.yearFrom || (v.years[0] || 0); });
    var endYears = matches.map(function (v) { return v.yearTo || (v.years[v.years.length - 1] || 0); });
    var from = Math.min.apply(null, startYears);
    var to = Math.max.apply(null, endYears);
    var years = [];
    for (var y = to; y >= from; y -= 1) years.push(String(y));
    setOptions(finder.year, years, 'Year', function (value) { return value; });
    finder.year.disabled = false;
    finder.year.value = '';
    // Single generation: no year choice to make, so show the blades straight away.
    if (matches.length === 1 && from === to) {
      finder.year.value = String(from);
      if (!options || options.autoApply !== false) applyVehicle(matches[0]);
    }
  }

  function resolveFromSelects() {
    if (!state.index) return;
    var make = finder.make.value;
    var model = finder.model.value;
    var year = Number(finder.year.value);
    if (!make || !model) return;
    var matches = vehiclesFor(state.index.vehicles, make, model);
    var picked = matches.filter(function (v) {
      if (!year) return true;
      return v.years.indexOf(year) !== -1;
    })[0] || matches[0];
    if (picked) applyVehicle(picked);
  }

  function setSelectValue(select, value) {
    if (!select) return;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function selectVehicle(vehicle, options) {
    if (!finder.make) return;
    finder.make.value = vehicle.make;
    setOptions(finder.model, modelsFor(state.index.vehicles, vehicle.make), 'Model', null);
    finder.model.disabled = false;
    finder.model.value = vehicle.model;
    populateYears(vehicle.make, vehicle.model, { autoApply: false });
    finder.year.value = vehicle.yearFrom ? String(vehicle.yearFrom) : finder.year.value;
    applyVehicle(vehicle, options);
  }

  function renderSearchResults(results, query) {
    var list = finder.list;
    if (!list) return;
    list.textContent = '';
    finder.activeIndex = -1;
    if (!query) {
      list.hidden = true;
      if (finder.search) finder.search.setAttribute('aria-expanded', 'false');
      return;
    }
    if (!results.length) {
      var empty = node('div', 'cb-search__empty', 'No match for \u201c' + query + '\u201d. Try the make and model, or call us and we will confirm.');
      list.appendChild(empty);
      list.hidden = false;
      if (finder.search) finder.search.setAttribute('aria-expanded', 'true');
      return;
    }
    results.forEach(function (vehicle, index) {
      var option = node('button', 'cb-search__option');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('data-cb-search-option', String(index));
      option.appendChild(node('span', null, vehicle.make + ' ' + vehicle.model));
      option.appendChild(node('span', null, vehicle.yearLabel));
      option.addEventListener('click', function () {
        finder.search.value = '';
        hideSearchList();
        selectVehicle(vehicle);
      });
      list.appendChild(option);
    });
    list.hidden = false;
    if (finder.search) finder.search.setAttribute('aria-expanded', 'true');
  }

  function hideSearchList() {
    if (!finder.list) return;
    finder.list.hidden = true;
    if (finder.search) finder.search.setAttribute('aria-expanded', 'false');
  }

  function moveActiveResult(direction) {
    var options = Array.prototype.slice.call(finder.list.querySelectorAll('[data-cb-search-option]'));
    if (!options.length) return;
    finder.activeIndex = (finder.activeIndex + direction + options.length) % options.length;
    options.forEach(function (option, index) {
      option.setAttribute('data-active', index === finder.activeIndex ? 'true' : 'false');
    });
    options[finder.activeIndex].scrollIntoView({ block: 'nearest' });
  }

  function initFinder() {
    finder.make = document.querySelector('[data-cb-make]');
    finder.model = document.querySelector('[data-cb-model]');
    finder.year = document.querySelector('[data-cb-year]');
    finder.search = document.querySelector('[data-cb-search]');
    finder.list = document.querySelector('[data-cb-search-list]');
    if (!finder.make || !state.index) return;

    var vehicles = state.index.vehicles;
    setOptions(finder.make, uniqueMakes(vehicles), 'Make', null);
    finder.make.disabled = false;
    setOptions(finder.model, [], 'Model', null);
    finder.model.disabled = true;
    setOptions(finder.year, [], 'Year', null);
    finder.year.disabled = true;

    finder.make.addEventListener('change', function () {
      var models = modelsFor(vehicles, finder.make.value);
      setOptions(finder.model, models, 'Model', null);
      finder.model.disabled = !models.length;
      finder.model.value = '';
      setOptions(finder.year, [], 'Year', null);
      finder.year.disabled = true;
      document.querySelectorAll('[data-cb-chip]').forEach(function (chip) {
        chip.setAttribute('aria-pressed', chip.getAttribute('data-cb-chip') === finder.make.value ? 'true' : 'false');
      });
      if (!finder.make.value) setStatus('Pick your make to start.');
    });

    finder.model.addEventListener('change', function () {
      populateYears(finder.make.value, finder.model.value);
    });

    finder.year.addEventListener('change', resolveFromSelects);

    if (finder.search) {
      var searchTimer = null;
      finder.search.addEventListener('input', function () {
        global.clearTimeout(searchTimer);
        var query = finder.search.value;
        searchTimer = global.setTimeout(function () {
          renderSearchResults(searchVehicles(vehicles, query, 8), query.trim());
        }, 80);
      });
      finder.search.addEventListener('keydown', function (event) {
        if (event.key === 'ArrowDown') { event.preventDefault(); moveActiveResult(1); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); moveActiveResult(-1); }
        else if (event.key === 'Escape') { hideSearchList(); }
        else if (event.key === 'Enter') {
          var options = finder.list.querySelectorAll('[data-cb-search-option]');
          if (!finder.list.hidden && options.length) {
            event.preventDefault();
            var index = finder.activeIndex >= 0 ? finder.activeIndex : 0;
            options[index].click();
          }
        }
      });
      document.addEventListener('click', function (event) {
        if (!finder.list || finder.list.hidden) return;
        if (!finder.search.contains(event.target) && !finder.list.contains(event.target)) hideSearchList();
      });
    }

    document.querySelectorAll('[data-cb-chip]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var vehicle = findVehicle(vehicles, chip.getAttribute('data-cb-chip'));
        if (!vehicle) {
          setStatus('That car is not in the fitment list yet. Search the make and model, or call us and we will confirm.', 'warn');
          return;
        }
        setStatus('Found ' + vehicle.make + ' ' + vehicle.model + '.', null);
        selectVehicle(vehicle);
      });
    });

    setStatus('Pick your make, model and year, or search your car.');
  }

  /* --------------------------------------------------------------- cart */

  var UNBOUND_SKUS_MESSAGE = 'These blade SKUs are not linked to live Shopify products yet. Bind variant IDs in data/clickblades-skus.csv first.';

  function isPreviewMode(config) {
    var settings = config || state.config || {};
    if (settings.preview === true) return true;
    return settings.cartMode !== 'shopify';
  }

  function isBoundVariant(variantId) {
    return typeof variantId === 'number' && isFinite(variantId) && variantId > 0 && Math.floor(variantId) === variantId;
  }

  // One decision for the whole add: preview drawer, live Shopify, or refused because the blade
  // SKUs are not bound to live variants. A live storefront never pretends an add worked, and the
  // cart only grows in preview mode.
  function cartAddPlan(vehicle, kit, config) {
    var lines = kitLines(vehicle, kit);
    if (isPreviewMode(config)) return { mode: 'preview', lines: lines, message: '', tone: '' };
    var bound = lines.every(function (line) { return isBoundVariant(line.variantId); });
    if (!bound) return { mode: 'unavailable', lines: lines, message: UNBOUND_SKUS_MESSAGE, tone: 'warn' };
    return { mode: 'shopify', lines: lines, message: '', tone: '' };
  }

  // The whole add as one pure result: the mode, the message to show, and the cart it leaves
  // behind. Live Shopify and a refused add both leave the cart untouched.
  function cartAddResult(vehicle, kit, config, cart) {
    var plan = cartAddPlan(vehicle, kit, config);
    return {
      mode: plan.mode,
      lines: plan.lines,
      message: plan.message,
      tone: plan.tone,
      cart: plan.mode === 'preview' ? addLocalLines(cart || [], vehicle, plan.lines) : (cart || [])
    };
  }

  function localLineKey(vehicle, position) {
    return vehicle.id + '|' + position;
  }

  function addLocalLines(cart, vehicle, lines) {
    var next = cart.slice();
    lines.forEach(function (line) {
      var key = localLineKey(vehicle, line.position) + '|' + line.sku;
      for (var i = 0; i < next.length; i += 1) {
        if (next[i].key !== key) continue;
        next[i] = Object.assign({}, next[i], { quantity: next[i].quantity + 1 });
        return;
      }
      next.push({
        key: key,
        title: line.title,
        sku: line.sku,
        meta: line.positionLabel + ' \u00b7 ' + line.sizeIn + '\u2033 / ' + line.sizeMm + ' mm',
        properties: line.properties,
        quantity: line.quantity,
        price: line.unitPrice
      });
    });
    return next;
  }

  function addCurrentKit(button) {
    var vehicle = state.vehicle;
    if (!vehicle) return;
    var result = cartAddResult(vehicle, currentKit(), state.config, state.localCart);
    var lines = result.lines;
    var statusEl = document.querySelector('[data-cb-add-status]');

    if (result.mode === 'unavailable') {
      if (button) button.disabled = false;
      if (statusEl) {
        statusEl.setAttribute('data-tone', result.tone);
        statusEl.textContent = result.message;
      }
      announce(result.message);
      return;
    }

    if (button) button.disabled = true;
    if (statusEl) {
      statusEl.removeAttribute('data-tone');
      statusEl.textContent = 'Adding your blades\u2026';
    }

    var finish = function (message, tone) {
      if (button) button.disabled = false;
      if (statusEl) {
        if (tone) statusEl.setAttribute('data-tone', tone);
        statusEl.textContent = message;
      }
      announce(message);
    };

    if (result.mode === 'shopify') {
      var payload = {
        items: lines.map(function (line) {
          return { id: line.variantId, quantity: line.quantity, properties: line.properties };
        })
      };
      fetch('/cart/add.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload)
      })
        .then(function (response) {
          if (!response.ok) throw new Error('cart add failed');
          return refreshShopifyCart();
        })
        .then(function () {
          finish('Added to cart.');
          openDrawer();
        })
        .catch(function () {
          finish('We could not add that set. Refresh and try again, or call us.', 'warn');
        });
      return;
    }

    state.localCart = result.cart;
    saveLocalCart();
    renderCartCount();
    finish('Added ' + lines.length + ' blade' + (lines.length === 1 ? '' : 's') + ' to cart.');
    openDrawer();
  }

  function shopifyItemsFromCart(cart) {
    return (cart.items || []).map(function (item) {
      var props = item.properties || {};
      var clean = {};
      Object.keys(props).forEach(function (key) {
        if (key.indexOf('_') === 0) return;
        if (props[key] === null || props[key] === '') return;
        clean[key] = props[key];
      });
      return {
        key: item.key,
        title: item.product_title || item.title,
        sku: item.sku || '',
        meta: item.variant_title || '',
        properties: clean,
        quantity: item.quantity,
        price: (item.final_price !== undefined ? item.final_price : item.price) / 100
      };
    });
  }

  function refreshShopifyCart() {
    return fetch('/cart.js', { credentials: 'same-origin' })
      .then(function (response) { return response.json(); })
      .then(function (cart) {
        state.shopifyCart = cart;
        renderCartCount();
        renderDrawer();
      });
  }

  function cartItems() {
    if (state.config.cartMode === 'shopify' && state.shopifyCart) return shopifyItemsFromCart(state.shopifyCart);
    return state.localCart.slice();
  }

  function cartCount() {
    return cartItems().reduce(function (sum, item) { return sum + item.quantity; }, 0);
  }

  function renderCartCount() {
    var count = cartCount();
    document.querySelectorAll('[data-cb-cart-count]').forEach(function (badge) {
      badge.textContent = String(count);
      badge.setAttribute('data-empty', count === 0 ? 'true' : 'false');
    });
  }

  function drawerElement() {
    return document.querySelector('[data-cb-drawer]');
  }

  function propertyList(properties) {
    var list = node('dl', 'cb-line__props');
    Object.keys(properties || {}).forEach(function (key) {
      var row = node('div', 'cb-line__prop');
      row.appendChild(node('dt', null, key + ':'));
      row.appendChild(node('dd', null, properties[key]));
      list.appendChild(row);
    });
    return list;
  }

  function renderDrawer() {
    var drawer = drawerElement();
    if (!drawer) return;
    var body = drawer.querySelector('[data-cb-drawer-body]');
    var foot = drawer.querySelector('[data-cb-drawer-foot]');
    if (!body || !foot) return;
    var items = cartItems();
    body.textContent = '';
    foot.textContent = '';
    if (!items.length) {
      var empty = node('div', 'cb-drawer__empty');
      empty.appendChild(node('p', null, 'Your cart is empty.'));
      empty.appendChild(node('p', null, 'Find your car to see the exact blades for it.'));
      body.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      var line = node('div', 'cb-line');
      line.appendChild(node('div', 'cb-line__name', item.title));
      line.appendChild(node('div', 'cb-line__price', money(item.price * item.quantity, state.config.currency)));
      line.appendChild(node('div', 'cb-line__meta', (item.sku ? item.sku + ' \u00b7 ' : '') + (item.meta || '')));
      line.appendChild(propertyList(item.properties));
      var footer = node('div', 'cb-line__foot');
      var qty = node('div', 'cb-qty');
      var minus = node('button', null, '\u2212');
      minus.type = 'button';
      minus.setAttribute('aria-label', 'Decrease quantity of ' + item.title);
      minus.addEventListener('click', function () { changeQuantity(item, -1); });
      var value = node('span', null, String(item.quantity));
      var plus = node('button', null, '+');
      plus.type = 'button';
      plus.setAttribute('aria-label', 'Increase quantity of ' + item.title);
      plus.addEventListener('click', function () { changeQuantity(item, 1); });
      qty.appendChild(minus);
      qty.appendChild(value);
      qty.appendChild(plus);
      footer.appendChild(qty);
      var remove = node('button', 'cb-line__remove', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', function () { changeQuantity(item, -item.quantity); });
      footer.appendChild(remove);
      line.appendChild(footer);
      body.appendChild(line);
    });

    var total = items.reduce(function (sum, item) { return sum + item.price * item.quantity; }, 0);
    var totalRow = node('div', 'cb-drawer__total');
    totalRow.appendChild(node('span', null, 'Subtotal'));
    var strong = node('strong', null, money(total, state.config.currency));
    totalRow.appendChild(strong);
    foot.appendChild(totalRow);
    if (state.config.cartMode === 'shopify') {
      var checkout = node('a', 'cb-btn cb-btn--cta', 'Checkout');
      checkout.href = '/checkout';
      foot.appendChild(checkout);
    } else {
      var preview = node('button', 'cb-btn cb-btn--cta', 'Checkout on the live store');
      preview.type = 'button';
      preview.disabled = true;
      foot.appendChild(preview);
      foot.appendChild(node('p', 'cb-drawer__note', 'Preview only. The live store opens checkout with these exact SKUs.'));
    }
  }

  function changeQuantity(item, delta) {
    var mode = state.config.cartMode === 'shopify' && state.shopifyCart ? 'shopify' : 'preview';
    if (mode === 'shopify') {
      var quantity = item.quantity + delta;
      fetch('/cart/change.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id: item.key, quantity: Math.max(0, quantity) })
      })
        .then(function () { return refreshShopifyCart(); })
        .then(function () { renderDrawer(); })
        .catch(function () { announce('The cart did not update. Refresh and try again.'); });
      return;
    }
    var target = state.localCart.filter(function (entry) { return entry.key === item.key; })[0];
    if (!target) return;
    target.quantity += delta;
    if (target.quantity <= 0) {
      state.localCart = state.localCart.filter(function (entry) { return entry.key !== item.key; });
    }
    saveLocalCart();
    renderCartCount();
    renderDrawer();
  }

  function openDrawer() {
    var drawer = drawerElement();
    if (!drawer) return;
    state.lastFocus = document.activeElement;
    renderDrawer();
    drawer.setAttribute('data-open', 'true');
    drawer.removeAttribute('aria-hidden');
    var close = drawer.querySelector('[data-cb-drawer-close]');
    if (close) close.focus();
    document.documentElement.style.overflow = 'hidden';
  }

  function closeDrawer() {
    var drawer = drawerElement();
    if (!drawer) return;
    drawer.setAttribute('data-open', 'false');
    drawer.setAttribute('aria-hidden', 'true');
    document.documentElement.style.overflow = '';
    if (state.lastFocus && state.lastFocus.focus) state.lastFocus.focus();
  }

  function initCart() {
    document.querySelectorAll('[data-cb-drawer-open]').forEach(function (button) {
      button.addEventListener('click', openDrawer);
    });
    document.querySelectorAll('[data-cb-drawer-close], [data-cb-drawer-overlay]').forEach(function (button) {
      button.addEventListener('click', closeDrawer);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeDrawer();
    });
    if (state.config.cartMode === 'shopify' && typeof fetch === 'function') {
      fetch('/cart.js', { credentials: 'same-origin' })
        .then(function (response) { return response.json(); })
        .then(function (cart) {
          state.shopifyCart = cart;
          renderCartCount();
        })
        .catch(function () { renderCartCount(); });
    } else {
      renderCartCount();
    }
  }

  function init() {
    if (typeof document === 'undefined') return;
    state.config = configFromDom();
    state.localCart = loadLocalCart();
    initCart();
    renderCartCount();
    loadIndex(state.config, function (error, raw) {
      if (error) {
        setStatus('Fitment data did not load. Refresh the page, or call us and we will confirm your blades.', 'warn');
        return;
      }
      state.index = normalizeIndex(raw, { currency: state.config.currency });
      if (!state.index.vehicles.length) {
        setStatus('The fitment list is empty. Add the wiper fitment index to the theme assets.', 'warn');
        return;
      }
      initFinder();
      renderDrawer();
    });
  }

  var api = {
    normalizeIndex: normalizeIndex,
    normalizeVehicle: normalizeVehicle,
    normalizeBlade: normalizeBlade,
    searchVehicles: searchVehicles,
    findVehicle: findVehicle,
    uniqueMakes: uniqueMakes,
    modelsFor: modelsFor,
    vehiclesFor: vehiclesFor,
    kitPositions: kitPositions,
    kitLines: kitLines,
    kitPrice: kitPrice,
    cartAddPlan: cartAddPlan,
    cartAddResult: cartAddResult,
    isPreviewMode: isPreviewMode,
    isBoundVariant: isBoundVariant,
    UNBOUND_SKUS_MESSAGE: UNBOUND_SKUS_MESSAGE,
    packingSlip: packingSlip,
    adaptorSkuFor: adaptorSkuFor,
    bladeSkuFor: bladeSkuFor,
    adaptorLabelFor: adaptorLabelFor,
    sizeMm: sizeMm,
    money: money,
    escapeHtml: escapeHtml,
    isRemoteUrl: isRemoteUrl,
    toNumber: toNumber
  };

  global.ClickBlades = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);

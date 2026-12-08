#!/usr/bin/env node
// Click Blades standalone preview (MACL-61).
//
// Renders the exact Click Blades storefront experience into one self-contained HTML file:
// finder, fitment result, connector diagram, blade kit, install video slot, Front Pair vs
// Front & Rear, the multi-SKU cart drawer and the warehouse packing slip.
//
// It reads the real theme files, so the preview cannot drift from the Shopify sections:
//   assets/clickblades-storefront.css
//   assets/clickblades-storefront.js
//
// Fitment data, first match wins:
//   --index <path>
//   assets/wiper-fitment-index.json                        (ship with the theme)
//   ../ezyfit-wt-wiper-engine/assets/wiper-fitment-index.json
//   the 12-car fixture below (so the preview always builds)
//
// Usage:
//   node scripts/build-clickblades-preview.mjs --self-test
//   node scripts/build-clickblades-preview.mjs [--out _preview/out/clickblades-preview.html]
//   node scripts/build-clickblades-preview.mjs --index ./wiper-fitment-index.json --out /tmp/cb.html
//
// Plain Node 22 ESM. No packages, no network, no browser.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS_FILE = path.join(ROOT, 'assets', 'clickblades-storefront.css');
const JS_FILE = path.join(ROOT, 'assets', 'clickblades-storefront.js');
const THEME_INDEX = path.join(ROOT, 'assets', 'wiper-fitment-index.json');
const ENGINE_INDEX = path.resolve(ROOT, '..', 'ezyfit-wt-wiper-engine', 'assets', 'wiper-fitment-index.json');
const DEFAULT_OUT = path.join(ROOT, '_preview', 'out', 'clickblades-preview.html');

const LIQUID_SECTIONS = [
  path.join(ROOT, 'sections', 'clickblades-header.liquid'),
  path.join(ROOT, 'sections', 'clickblades-hero-finder.liquid'),
  path.join(ROOT, 'sections', 'clickblades-trust-sections.liquid'),
  path.join(ROOT, 'sections', 'clickblades-footer.liquid')
];

// Copy and links that must never reach a Click Blades shopper. The store sells wipers only.
const BRAND_LEAKS = [/click\s*shades/i, /sun\s*shades?/i, /uniwiper/i, /ezy\s?fit/i];

// The wiring contract between the Liquid sections and the runtime. Both surfaces must carry
// every hook, or a section renders a finder that the JavaScript never finds.
const PARITY_HOOKS = [
  'data-cb-scope',
  'data-cb-config',
  'data-cb-cart-mode',
  'data-cb-make',
  'data-cb-model',
  'data-cb-year',
  'data-cb-search',
  'data-cb-search-list',
  'data-cb-finder-status',
  'data-cb-result',
  'data-cb-live',
  'data-cb-chip',
  'data-cb-cart-count',
  'data-cb-drawer-open',
  'data-cb-drawer',
  'data-cb-drawer-body',
  'data-cb-drawer-foot'
];

// Warehouse SKUs follow Matt's own naming: size in inches, R prefix for a rear blade,
// connector family for the adaptor. Fixture data carries no SKUs on purpose, so the preview
// shows exactly what a warehouse picker reads.
const BLADE_PRICE = {
  12: 16.95, 13: 16.95, 14: 17.95, 15: 17.95, 16: 19.95, 17: 22.95,
  18: 22.95, 19: 22.95, 20: 22.95, 21: 26.95, 22: 26.95, 23: 26.95,
  24: 26.95, 25: 29.95, 26: 29.95, 27: 29.95, 28: 29.95
};
const REAR_PRICE = { 12: 16.95, 13: 16.95, 14: 17.95, 15: 17.95, 16: 19.95 };

// 12 Australian cars used only when no fitment index is on disk.
// [make, model, yearFrom, yearTo, connectorCode, driverIn, passengerIn, rearIn]
const FIXTURE_ROWS = [
  ['Toyota', 'Hilux', 2015, 2024, 'jh', 22, 20, 0],
  ['Ford', 'Ranger', 2011, 2022, 'jh', 22, 20, 0],
  ['Toyota', 'RAV4', 2019, 2024, 'pt', 24, 16, 12],
  ['Mazda', 'CX-5', 2017, 2024, 'pt22', 24, 18, 14],
  ['BYD', 'Atto 3', 2022, 2024, 'sp', 24, 18, 14],
  ['Hyundai', 'Kona', 2017, 2023, 'pb16', 24, 16, 12],
  ['Kia', 'Sportage', 2016, 2021, 'pb16', 24, 18, 12],
  ['Isuzu', 'D-Max', 2020, 2024, 'jh', 22, 20, 0],
  ['Mitsubishi', 'Triton', 2015, 2024, 'jh', 22, 20, 0],
  ['Toyota', 'Corolla', 2018, 2024, 'pt', 24, 16, 14],
  ['MG', 'ZS', 2017, 2024, 'pb19', 24, 16, 12],
  ['Geely', 'EX2', 2024, 2025, 'pb19', 24, 16, 12]
];

function fixtureBlade(position, inches) {
  const price = position === 'rear'
    ? (REAR_PRICE[inches] || 19.95)
    : (BLADE_PRICE[inches] || 24.95);
  return { position, sizeIn: inches, priceAud: price, variantId: null };
}

const FIXTURE_INDEX = {
  version: 1,
  currency: 'AUD',
  vehicles: FIXTURE_ROWS.map(([make, model, from, to, connector, driver, passenger, rear]) => {
    const vehicle = {
      id: (make + '-' + model).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      make,
      model,
      yearFrom: from,
      yearTo: to,
      connectorCode: connector,
      mattKitImageUrl: '',
      mattVideoUrl: '',
      videoSlot: connector,
      blades: { driver: fixtureBlade('driver', driver), passenger: fixtureBlade('passenger', passenger) }
    };
    if (rear) vehicle.blades.rear = fixtureBlade('rear', rear);
    return vehicle;
  })
};

/* ------------------------------------------------------------------ input */

function parseArgs(argv) {
  const args = { selfTest: false, index: '', out: '', help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--self-test') args.selfTest = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--index') { args.index = argv[i + 1] || ''; i += 1; }
    else if (arg === '--out') { args.out = argv[i + 1] || ''; i += 1; }
    else if (arg.startsWith('--index=')) args.index = arg.slice('--index='.length);
    else if (arg.startsWith('--out=')) args.out = arg.slice('--out='.length);
    else throw new Error('Unknown argument: ' + arg);
  }
  return args;
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function resolveIndex(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) throw new Error('Fitment index not found: ' + explicitPath);
    return { path: path.resolve(explicitPath), source: 'given by --index' };
  }
  if (fs.existsSync(THEME_INDEX)) return { path: THEME_INDEX, source: 'theme asset' };
  if (fs.existsSync(ENGINE_INDEX)) return { path: ENGINE_INDEX, source: 'wiper engine checkout' };
  return { path: '', source: 'bundled 12-car fixture' };
}

function loadIndex(explicitPath) {
  const resolved = resolveIndex(explicitPath);
  if (!resolved.path) return { index: FIXTURE_INDEX, ...resolved };
  const index = readJsonFile(resolved.path);
  if (!index || !Array.isArray(index.vehicles)) {
    throw new Error('Fitment index has no vehicles array: ' + resolved.path);
  }
  return { index, ...resolved };
}

/* ------------------------------------------------------------- rendering */

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Inside <script type="application/json"> a raw "</script>" or "<!--" ends the block early,
// so every < and > becomes a JSON unicode escape. JSON.parse reads it back unchanged.
function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"></path></svg>';
const CART_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="9" cy="20" r="1.6"></circle><circle cx="18" cy="20" r="1.6"></circle><path d="M2 3h2.6l2.4 11.2A2 2 0 0 0 9 15.8h9.4A2 2 0 0 0 20.3 14L22 7H6"></path></svg>';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M18 6 6 18M6 6l12 12"></path></svg>';

const TRUST_POINTS = ['Free express AU shipping', 'Exact fit guarantee', 'Dispatched from our Australian warehouse'];
const HERO_POINTS = ['Exact fit for your Australian car', 'Adaptor included and pre-fitted', '2-minute clip-on install, no tools'];
const QUICK_PICKS = ['Toyota Hilux', 'Ford Ranger', 'Toyota RAV4', 'Mazda CX-5', 'BYD Atto 3', 'Hyundai Tucson'];
const REASONS = [
  ['shield', 'Exact Australian fitment', 'Sized to your car from a 2,500-car fitment list, not a one-size compromise.'],
  ['box', 'Real warehouse stock', 'We hold the blades and the connectors, so your order leaves the same day.'],
  ['bolt', '2-minute clip-on install', 'The right connector arrives pre-fitted. No tools, no adaptor guessing.'],
  ['clock', '12-month streak-free warranty', 'If it smears or chatters inside a year, we replace it.']
];
const STEPS = [
  ['Find your car', 'Pick make, model and year, or search the model.'],
  ['Check the blades', 'You see the driver, passenger and rear sizes plus the connector for your car.'],
  ['Clip them on', 'Watch the fit video for your connector, then clip both blades on in minutes.']
];
const FAQS = [
  ['How do I know the blades will fit?', 'Every set is matched to your exact make, model and year, and the connector your car uses arrives already fitted to the blades.'],
  ['When will my order arrive?', 'Orders leave our Australian warehouse the same business day when placed before 2pm. Express shipping is free.'],
  ['What if I order the wrong size?', 'Send it back unused within 30 days and we will swap it for the right set or refund you.']
];

function headerHtml() {
  const trust = TRUST_POINTS.map((text) => `<li class="cb-trustbar__item">${TICK}${esc(text)}</li>`).join('');
  return `<header class="cb-header">
      <div class="cb-wrap cb-header__bar">
        <a class="cb-wordmark" href="#cb-find">
          <span class="cb-wordmark__text">Click Blades</span>
          <span class="cb-wordmark__tag">Wiper blades, exact fit</span>
        </a>
        <button class="cb-cart-btn" type="button" data-cb-drawer-open aria-controls="cb-drawer">
          ${CART_ICON}
          <span>Cart</span>
          <span class="cb-cart-count" data-cb-cart-count data-empty="true">0</span>
        </button>
      </div>
      <div class="cb-trustbar">
        <div class="cb-wrap">
          <ul class="cb-trustbar__list">${trust}</ul>
        </div>
      </div>
    </header>`;
}

function heroHtml() {
  const points = HERO_POINTS.map((text) => `<li class="cb-hero__point">${TICK}<span>${esc(text)}</span></li>`).join('');
  const chips = QUICK_PICKS.map((pick) => `<button class="cb-chip" type="button" data-cb-chip="${esc(pick)}" aria-pressed="false">${esc(pick)}</button>`).join('');
  return `<section class="cb-hero" id="cb-find">
      <div class="cb-wrap cb-hero__inner">
        <div class="cb-hero__copy">
          <h1 class="cb-hero__title">Wiper blades that fit your car, first time</h1>
          <p class="cb-hero__lede">Pick your car and we show the exact driver and passenger blades, the connector it needs, and the fitting video for that clip.</p>
          <ul class="cb-hero__points">${points}</ul>
        </div>
        <form class="cb-finder" data-cb-finder role="search" aria-label="Find your wiper blades" onsubmit="return false">
          <h2 class="cb-finder__title">Find my blades</h2>
          <p class="cb-finder__hint">Takes about 10 seconds. Nothing to download.</p>
          <div class="cb-chips" aria-label="Popular cars">${chips}</div>
          <div class="cb-finder__grid">
            <div class="cb-field">
              <label class="cb-field__label" for="cb-make">Make</label>
              <select class="cb-select" id="cb-make" data-cb-make disabled><option value="">Make</option></select>
            </div>
            <div class="cb-field">
              <label class="cb-field__label" for="cb-model">Model</label>
              <select class="cb-select" id="cb-model" data-cb-model disabled><option value="">Model</option></select>
            </div>
            <div class="cb-field">
              <label class="cb-field__label" for="cb-year">Year</label>
              <select class="cb-select" id="cb-year" data-cb-year disabled><option value="">Year</option></select>
            </div>
            <div class="cb-field cb-field--search">
              <label class="cb-field__label" for="cb-search">Or search your car</label>
              <div class="cb-search">
                <input class="cb-search__input" id="cb-search" type="search" data-cb-search placeholder="e.g. Hilux 2020" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="cb-search-list" aria-autocomplete="list">
                <div class="cb-search__list" id="cb-search-list" data-cb-search-list role="listbox" aria-label="Matching cars" hidden></div>
              </div>
            </div>
          </div>
          <p class="cb-finder__status" data-cb-finder-status role="status"></p>
          <div class="cb-result" data-cb-result></div>
          <p class="cb-sr-only" data-cb-live aria-live="polite"></p>
        </form>
      </div>
    </section>`;
}

const CARD_ICONS = {
  shield: '<path d="M12 2 3 6v6c0 6 9 10 9 10s9-4 9-10V6z"></path>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"></path><path d="M3 8l9 5 9-5M12 13v8"></path>',
  bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6z"></path>',
  clock: '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3.5 2"></path>'
};

function trustHtml() {
  const cards = REASONS.map(([icon, title, text]) => `<article class="cb-card">
              <svg class="cb-card__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${CARD_ICONS[icon]}</svg>
              <h3 class="cb-card__title">${esc(title)}</h3>
              <p class="cb-card__text">${esc(text)}</p>
            </article>`).join('');
  const steps = STEPS.map(([title, text]) => `<li class="cb-step">
              <div>
                <h3 class="cb-step__title">${esc(title)}</h3>
                <p class="cb-step__text">${esc(text)}</p>
              </div>
            </li>`).join('');
  const faqs = FAQS.map(([question, answer]) => `<details class="cb-faq__item">
              <summary class="cb-faq__q">${esc(question)}</summary>
              <div class="cb-faq__a">${esc(answer)}</div>
            </details>`).join('');
  return `<section class="cb-section cb-section--tint">
      <div class="cb-wrap">
        <div class="cb-section__head">
          <h2 class="cb-section__title">Why drivers buy Click Blades</h2>
          <p class="cb-section__lede">Wipers only. One range, matched to your car and picked from our own shelf in Australia.</p>
        </div>
        <div class="cb-cards">${cards}</div>
      </div>
    </section>
    <section class="cb-section">
      <div class="cb-wrap">
        <div class="cb-section__head">
          <h2 class="cb-section__title">How it works</h2>
          <p class="cb-section__lede">From your rego to clear glass in about two minutes.</p>
        </div>
        <ol class="cb-steps">${steps}</ol>
      </div>
    </section>
    <section class="cb-section cb-section--tint">
      <div class="cb-wrap">
        <div class="cb-section__head">
          <h2 class="cb-section__title">Wiper questions</h2>
          <p class="cb-section__lede">The things people ask us before they order.</p>
        </div>
        <div class="cb-faq">${faqs}</div>
      </div>
    </section>`;
}

function footerHtml() {
  return `<footer class="cb-footer">
      <div class="cb-wrap">
        <div class="cb-footer__grid">
          <div>
            <p class="cb-footer__brand">Click Blades</p>
            <p class="cb-footer__tagline">Wiper blades sized to your car, picked and posted from our Australian warehouse.</p>
          </div>
          <div>
            <p class="cb-footer__heading">Shop</p>
            <ul class="cb-footer__links">
              <li><a href="#cb-find">Front wiper blades</a></li>
              <li><a href="#cb-find">Rear wiper blades</a></li>
            </ul>
          </div>
          <div>
            <p class="cb-footer__heading">Help</p>
            <ul class="cb-footer__links">
              <li><a href="#cb-find">Fitment guide</a></li>
              <li><a href="#cb-find">Shipping and returns</a></li>
            </ul>
          </div>
        </div>
        <div class="cb-footer__bottom">
          <p>Free express AU shipping \u00b7 Exact fit guarantee \u00b7 Dispatched from Australian warehouse</p>
          <p>&copy; 2026 Click Blades. Australian owned and operated.</p>
        </div>
      </div>
    </footer>`;
}

function drawerHtml() {
  return `<div class="cb-drawer" id="cb-drawer" data-cb-drawer data-open="false" aria-hidden="true" role="dialog" aria-modal="true" aria-label="Your cart">
      <button class="cb-drawer__overlay" type="button" data-cb-drawer-overlay aria-label="Close cart"></button>
      <div class="cb-drawer__panel">
        <div class="cb-drawer__head">
          <h2 class="cb-drawer__title">Your cart</h2>
          <button class="cb-drawer__close" type="button" data-cb-drawer-close aria-label="Close cart">${CLOSE_ICON}</button>
        </div>
        <div class="cb-drawer__body" data-cb-drawer-body></div>
        <div class="cb-drawer__foot" data-cb-drawer-foot></div>
      </div>
    </div>`;
}

function pageHtml({ index, css, js, title }) {
  const config = { cartMode: 'preview', currency: index.currency || 'AUD', indexUrl: '' };
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="description" content="Click Blades wiper finder preview: exact blades, connector and fitting video for your car.">
<title>${esc(title)}</title>
<style>
/* Preview chrome only. The Shopify theme supplies its own body reset. */
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: #ffffff; }
${css}
</style>
</head>
<body>
<div class="cb-scope" data-cb-scope data-cb-cart-mode="preview">
    ${headerHtml()}
    ${heroHtml()}
    ${trustHtml()}
    ${footerHtml()}
    ${drawerHtml()}
  </div>
  <script type="application/json" data-cb-config>${jsonForScript(config)}</script>
  <script type="application/json" id="cb-fitment-index">${jsonForScript(index)}</script>
  <script>
${js}
  </script>
</body>
</html>
`;
}

function buildPreview({ indexPath = '', outPath = DEFAULT_OUT, title = 'Click Blades wiper finder', index = null } = {}) {
  const css = fs.readFileSync(CSS_FILE, 'utf8');
  const js = fs.readFileSync(JS_FILE, 'utf8');
  const loaded = index
    ? { index, source: 'supplied in memory', path: '' }
    : loadIndex(indexPath);
  const html = pageHtml({ index: loaded.index, css, js, title });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html);
  return {
    outPath,
    bytes: Buffer.byteLength(html),
    source: loaded.source,
    sourcePath: loaded.path,
    vehicleCount: loaded.index.vehicles.length
  };
}

/* ------------------------------------------------------------- self-test */

function loadHelpers() {
  const source = fs.readFileSync(JS_FILE, 'utf8');
  const sandbox = { window: {}, console: { log() {}, warn() {}, error() {} } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: JS_FILE });
  const api = sandbox.window.ClickBlades;
  if (!api) throw new Error('clickblades-storefront.js did not export window.ClickBlades');
  return api;
}

function inlineIndexFromHtml(html) {
  const match = html.match(/<script type="application\/json" id="cb-fitment-index">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('inline fitment index is missing from the preview');
  return JSON.parse(match[1]);
}

function selfContainmentProblems(html) {
  const problems = [];
  if (/<link\b[^>]*stylesheet/i.test(html)) problems.push('external stylesheet link');
  if (/<link\b[^>]*\bhref=/i.test(html)) problems.push('external link tag');
  // Only the markup can point at a file. Script bodies hold JSON and runtime strings, and the
  // runtime guards every URL it renders through isRemoteUrl.
  const markup = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  const refs = markup.matchAll(/\b(?:src|href)\s*=\s*["']([^"']*)["']/gi);
  for (const ref of refs) {
    const value = ref[1].trim();
    const ok = !value ||
      value.startsWith('#') ||
      value.startsWith('data:') ||
      value.startsWith('mailto:') ||
      /^https?:\/\//i.test(value) ||
      value.startsWith('//');
    if (!ok) problems.push('relative asset reference: ' + value);
  }
  if (/click\s*shades/i.test(html)) problems.push('Click Shades leak');
  if (/uniwiper\.com\.au/i.test(html)) problems.push('uniwiper.com.au leak');
  if (/\{\{|\{%/.test(html)) problems.push('unrendered Liquid');
  if (!/data-cb-cart-mode="preview"/.test(html)) problems.push('cart mode is not preview');
  if (!/id="cb-fitment-index"/.test(html)) problems.push('inline fitment index missing');
  return problems;
}

function syntheticIndex(count) {
  const makes = ['Toyota', 'Ford', 'Mazda', 'Hyundai', 'Kia', 'BYD', 'MG', 'Isuzu', 'Mitsubishi', 'Geely'];
  const models = ['Hilux', 'Ranger', 'CX-5', 'Kona', 'Sportage', 'Atto 3', 'ZS', 'D-Max', 'Triton', 'Corolla', 'RAV4', 'Tucson'];
  const connectors = ['jh', 'pb16', 'pb19', 'pt', 'pt22', 'sp', 'bay', 'tl', 'rc', 'scr'];
  const vehicles = [];
  for (let i = 0; i < count; i += 1) {
    const make = makes[i % makes.length];
    const model = models[i % models.length];
    const from = 2000 + (i % 20);
    const connector = connectors[i % connectors.length];
    const vehicle = {
      id: `car-${i}`,
      make,
      model,
      yearFrom: from,
      yearTo: from + 3,
      connectorCode: connector,
      blades: {
        driver: { sizeIn: 16 + (i % 9) },
        passenger: { sizeIn: 14 + (i % 7) }
      }
    };
    if (i % 3 === 0) vehicle.blades.rear = { sizeIn: 12 + (i % 4) };
    vehicles.push(vehicle);
  }
  return { version: 1, currency: 'AUD', vehicles };
}

// The merged 2,506-car index shares one kit between cars: vehicles point at a kit index, the kit
// names SKU keys, and the SKU record carries size, price and variant. This fixture mirrors the
// real file, including a single-wiper car, a decimal rear blade, equal-size front blades and a
// connector that still needs Matt's staff check.
const NORMALIZED_INDEX = {
  version: 2,
  brand: 'Click Blades',
  currency: 'AUD',
  stats: { vehicles: 4, makes: 3 },
  skus: {
    'EF-BLADE-24IN': { position: 'front', sizeIn: '24', priceAud: 24.95, compareAtAud: null, variantId: null },
    'EF-BLADE-17IN': { position: 'front', sizeIn: '17', priceAud: 22.95, compareAtAud: null, variantId: null },
    'EF-BLADE-22IN': { position: 'front', sizeIn: '22', priceAud: 26.95, compareAtAud: null, variantId: null },
    'EF-REAR-12IN-12M': { position: 'rear', sizeIn: '12', priceAud: 16.95, compareAtAud: null, variantId: null },
    'EF-REAR-9.5IN-12M': { position: 'rear', sizeIn: '9.5', priceAud: 14.95, compareAtAud: null, variantId: null }
  },
  adaptors: {
    'front:r02-r03': {
      position: 'front', connectorCode: 'r02-r03', adaptorSku: 'EF-ADP-TOPLOCK', adaptorLabel: 'Front Top Lock',
      armCode: 'r02', mattKitImageUrl: 'https://cdn.clickblades.com.au/kit.jpg', mattVideoUrl: ''
    },
    'front:tbc': {
      position: 'front', connectorCode: 'tbc', adaptorSku: 'EF-ADP-TBC', adaptorLabel: 'Needs staff check',
      armCode: '', mattKitImageUrl: '', mattVideoUrl: ''
    },
    'rear:12m': {
      position: 'rear', connectorCode: 'rc', adaptorSku: 'EF-ADP-REARCLIP', adaptorLabel: 'Rear Clip',
      armCode: '12m', mattKitImageUrl: '', mattVideoUrl: ''
    }
  },
  kits: [
    { driver: 'EF-BLADE-24IN', passenger: 'EF-BLADE-17IN', rear: 'EF-REAR-12IN-12M', frontAdaptor: 'front:r02-r03', rearAdaptor: 'rear:12m' },
    { driver: 'EF-BLADE-22IN', passenger: 'EF-BLADE-22IN', rear: 'EF-REAR-9.5IN-12M', frontAdaptor: 'front:tbc', rearAdaptor: 'rear:12m' },
    { driver: 'EF-BLADE-24IN', passenger: null, rear: null, frontAdaptor: 'front:r02-r03', rearAdaptor: null }
  ],
  vehicles: [
    { make: 'Toyota', model: 'Hilux (GUN126)', yearFrom: 2015, yearTo: 2025, kit: 0 },
    { make: 'Mazda', model: 'CX-5 (KF)', yearFrom: 2017, yearTo: 2026, kit: 1 },
    { make: 'Toyota', model: 'Hiace (Single Wiper)', yearFrom: 2005, yearTo: 2019, kit: 2 },
    { make: 'Ford', model: 'Ranger (PY, Ute)', yearFrom: 2022, yearTo: 2026, kit: 0 }
  ]
};

function record(results, name, pass, detail) {
  results.push({ name, pass: Boolean(pass), detail: detail || '' });
}

function runSelfTest() {
  const results = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-preview-'));

  // 1. Every file the preview inlines parses.
  try {
    execFileSync(process.execPath, ['--check', JS_FILE], { stdio: 'pipe' });
    record(results, 'assets/clickblades-storefront.js parses (node --check)', true, 'node --check exit 0');
  } catch (error) {
    record(results, 'assets/clickblades-storefront.js parses (node --check)', false, String(error.stderr || error.message).split('\n')[0]);
  }

  const CB = loadHelpers();
  const fx = CB.normalizeIndex(FIXTURE_INDEX);

  // 2. The fixture normalises, and the helper surface the sections rely on exists.
  const helperNames = ['normalizeIndex', 'kitLines', 'kitPrice', 'packingSlip', 'searchVehicles', 'escapeHtml'];
  record(
    results,
    'helpers are exported and the 12-car fixture normalises',
    fx.count === 12 && helperNames.every((name) => typeof CB[name] === 'function'),
    `vehicles=${fx.count}, helpers=${helperNames.filter((name) => typeof CB[name] === 'function').length}/${helperNames.length}`
  );

  // 3. Single-wiper trucks: driver only, one SKU, and no phantom rear line.
  const single = CB.normalizeVehicle({
    make: 'Toyota',
    model: 'Hiace',
    yearFrom: 2005,
    yearTo: 2019,
    connectorCode: 'jh',
    blades: { driver: { sizeIn: 22, priceAud: 26.95 } }
  });
  const singleLines = CB.kitLines(single, 'front');
  const singleSet = CB.kitLines(single, 'set');
  record(
    results,
    'single-wiper truck builds one cart line for both kits',
    singleLines.length === 1 && singleSet.length === 1 && singleLines[0].position === 'driver',
    `front=${singleLines.length} lines, set=${singleSet.length} lines, position=${singleLines[0].position}`
  );

  // 4. Standard front pair: two distinct positions and two distinct SKUs.
  const pair = CB.findVehicle(fx.vehicles, 'Ford Ranger');
  const pairLines = CB.kitLines(pair, 'front');
  record(
    results,
    'standard front pair builds two lines (driver and passenger)',
    pairLines.length === 2 &&
      pairLines[0].position === 'driver' &&
      pairLines[1].position === 'passenger' &&
      pairLines[0].sku !== pairLines[1].sku,
    pairLines.map((line) => `${line.position}:${line.sku}`).join(', ')
  );

  // 5. Front and rear: three lines, rear SKU keeps its own prefix.
  const withRear = CB.findVehicle(fx.vehicles, 'Toyota RAV4');
  const setLines = CB.kitLines(withRear, 'set');
  record(
    results,
    'front and rear set builds three lines with a rear SKU',
    setLines.length === 3 &&
      setLines[2].position === 'rear' &&
      /^EF-BLADE-R\d+IN$/.test(setLines[2].sku),
    setLines.map((line) => `${line.position}:${line.sku}`).join(', ')
  );

  // 6. Equal-size blades stay two lines with Driver and Passenger properties.
  const equalSize = CB.normalizeVehicle({
    make: 'Test',
    model: 'Equal',
    yearFrom: 2020,
    yearTo: 2020,
    connectorCode: 'pb19',
    blades: { driver: { sizeIn: 22, priceAud: 26.95 }, passenger: { sizeIn: 22, priceAud: 26.95 } }
  });
  const equalLines = CB.kitLines(equalSize, 'front');
  const equalSlip = CB.packingSlip(equalSize, 'front');
  record(
    results,
    'equal-size blades stay two lines with distinct positions',
    equalLines.length === 2 &&
      equalLines[0].sku === equalLines[1].sku &&
      equalLines[0].properties.Position === 'Front Driver' &&
      equalLines[1].properties.Position === 'Front Passenger' &&
      equalSlip.blades.length === 2,
    `skus=${equalLines[0].sku}/${equalLines[1].sku}, positions=${equalLines.map((line) => line.properties.Position).join('+')}, slipRows=${equalSlip.blades.length}`
  );

  // 7. Warehouse SKU naming when the index carries none, plus the target schema aliases.
  const aliased = CB.normalizeVehicle({
    make: 'Mazda',
    model: 'BT-50',
    years: [2016, 2017, 2018],
    connectorCode: 'jh',
    mattKitImageUrl: 'https://cdn.clickblades.com.au/kit.jpg',
    mattVideoUrl: 'https://cdn.clickblades.com.au/fit.mp4',
    videoSlot: 'jh-hook',
    blades: {
      driver: { sizeIn: 22, sizeMm: 550, priceAud: 26.95 },
      passenger: { sizeIn: 16, priceAud: 19.95 },
      rear: { sizeIn: 14, priceAud: 17.95 }
    }
  });
  record(
    results,
    'warehouse SKUs and Matt aliases resolve from a SKU-less record',
    aliased.blades.driver.sku === 'EF-BLADE-22IN' &&
      aliased.blades.passenger.sku === 'EF-BLADE-16IN' &&
      aliased.blades.rear.sku === 'EF-BLADE-R14IN' &&
      aliased.connector.sku === 'EF-ADP-JHOOK' &&
      aliased.connector.videoUrl === 'https://cdn.clickblades.com.au/fit.mp4' &&
      aliased.connector.kitImageUrl === 'https://cdn.clickblades.com.au/kit.jpg' &&
      aliased.connector.videoSlot === 'jh-hook' &&
      aliased.blades.driver.sizeMm === 550 &&
      CB.bladeSkuFor('driver', 22, 'WW-F-22') === 'EF-BLADE-22IN' &&
      CB.adaptorSkuFor('jh', 'AD-JHOOK') === 'EF-ADP-JHOOK' &&
      CB.bladeSkuFor('driver', 22, 'EF-BLADE-22IN') === 'EF-BLADE-22IN' &&
      CB.adaptorSkuFor('jh', 'EF-ADP-AERO') === 'EF-ADP-AERO',
    `${aliased.blades.driver.sku}, ${aliased.blades.passenger.sku}, ${aliased.blades.rear.sku}, ${aliased.connector.sku}, video=${aliased.connector.videoUrl}, legacy SKUs replaced, real EF SKUs kept`
  );

  // 8. The placeholder YouTube URLs in the shipped index never reach the page as a video.
  const placeholderCar = CB.normalizeVehicle({
    make: 'Test',
    model: 'Placeholder',
    yearFrom: 2021,
    yearTo: 2021,
    connectorCode: 'bay',
    installVideoUrl: 'https://www.youtube.com/watch?v=PLACEHOLDER-BAYO',
    blades: { driver: { sizeIn: 20 }, passenger: { sizeIn: 18 } }
  });
  record(
    results,
    'placeholder install videos stay an empty slot',
    placeholderCar.connector.videoUrl === '' && placeholderCar.connector.videoSlot === 'bay',
    `url="${placeholderCar.connector.videoUrl}", slot=${placeholderCar.connector.videoSlot}`
  );

  // 9. Kit prices add up from the blades: RAV4 is 26.95 + 19.95 front, plus 16.95 rear.
  const priceFront = CB.kitPrice(withRear, 'front');
  const priceSet = CB.kitPrice(withRear, 'set');
  record(
    results,
    'kit price adds the blade prices for each kit',
    Math.abs(priceFront - 46.9) < 0.001 && Math.abs(priceSet - 63.85) < 0.001,
    `front=A$${priceFront.toFixed(2)}, set=A$${priceSet.toFixed(2)}`
  );

  // 10. XSS: escaped markup, and only absolute URLs ever reach src.
  const payload = '<img src=x onerror="alert(1)">';
  const escaped = CB.escapeHtml(payload);
  record(
    results,
    'escapeHtml neutralises markup in select options',
    !/[<>]/.test(escaped) && escaped.includes('&lt;img') && escaped.includes('&quot;'),
    escaped
  );
  record(
    results,
    'only absolute URLs are accepted for images and video',
    CB.isRemoteUrl('https://cdn.example.com/a.jpg') === true &&
      CB.isRemoteUrl('//cdn.example.com/a.jpg') === true &&
      CB.isRemoteUrl('/assets/kit.jpg') === false &&
      CB.isRemoteUrl('javascript:alert(1)') === false,
    'https yes, protocol-relative yes, /assets no, javascript: no'
  );

  // 11. Search finds a car by make, model and year, and returns nothing for noise.
  const found = CB.findVehicle(fx.vehicles, 'toyota hilux');
  record(
    results,
    'search finds a car by make and model',
    Boolean(found) && found.model === 'Hilux' && CB.searchVehicles(fx.vehicles, 'zzzz', 5).length === 0,
    found ? found.fitLabel : 'no match'
  );

  // 12. The generated file is self-contained, wired to the runtime, and leaks nothing.
  const built = buildPreview({ outPath: path.join(tmpDir, 'fixture-preview.html') });
  const html = fs.readFileSync(built.outPath, 'utf8');
  const problems = selfContainmentProblems(html);
  record(
    results,
    'generated preview is self-contained with no brand or URL leaks',
    problems.length === 0,
    problems.length ? problems.join('; ') : `${(built.bytes / 1024).toFixed(1)} KB, source=${built.source}, vehicles=${built.vehicleCount}`
  );
  const missingHooks = PARITY_HOOKS.filter((hook) => !html.includes(hook));
  record(
    results,
    'generated preview carries every runtime hook',
    missingHooks.length === 0,
    missingHooks.length ? 'missing: ' + missingHooks.join(', ') : `${PARITY_HOOKS.length} hooks present`
  );
  const inlineCount = inlineIndexFromHtml(html).vehicles.length;
  record(
    results,
    'fitment data is inlined, so the file works from a USB stick',
    inlineCount === built.vehicleCount,
    `${inlineCount} vehicles inline`
  );
  const styleTags = (html.match(/<style>/g) || []).length;
  const plainScripts = (html.match(/<script>/g) || []).length;
  record(
    results,
    'the page inlines one stylesheet and one runtime script',
    styleTags === 1 && plainScripts === 1,
    `style=${styleTags}, script=${plainScripts}`
  );

  // 13. The Shopify sections carry the same hooks, so the preview cannot drift from the theme.
  const liquidSources = LIQUID_SECTIONS.map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));
  const liquid = liquidSources.map((entry) => entry.text).join('\n');
  const liquidMissing = PARITY_HOOKS.filter((hook) => !liquid.includes(hook));
  record(
    results,
    'Shopify sections carry the same runtime hooks as the preview',
    liquidMissing.length === 0,
    liquidMissing.length ? 'missing in sections: ' + liquidMissing.join(', ') : `${LIQUID_SECTIONS.length} sections checked`
  );

  // 13b. Nothing from the sunshade brand leaks into the wiper storefront.
  const leaked = liquidSources
    .map((entry) => ({ file: path.basename(entry.file), hits: BRAND_LEAKS.filter((re) => re.test(entry.text)) }))
    .filter((entry) => entry.hits.length);
  record(
    results,
    'Click Blades sections carry no shade brand or rival URL',
    leaked.length === 0,
    leaked.length ? leaked.map((entry) => entry.file).join(', ') : `${LIQUID_SECTIONS.length} sections clean`
  );

  // 14. 2,506 cars build, inline and stay a single usable file.
  const big = syntheticIndex(2506);
  const started = Date.now();
  const bigBuild = buildPreview({ index: big, outPath: path.join(tmpDir, 'big-preview.html'), title: 'Click Blades 2,506 car preview' });
  const bigMs = Date.now() - started;
  const bigHtml = fs.readFileSync(bigBuild.outPath, 'utf8');
  const bigInline = inlineIndexFromHtml(bigHtml).vehicles;
  record(
    results,
    'a 2,506-car index still builds one self-contained file',
    bigInline.length === 2506 && selfContainmentProblems(bigHtml).length === 0 && bigBuild.bytes < 8 * 1024 * 1024,
    `${bigInline.length} cars, ${(bigBuild.bytes / 1024 / 1024).toFixed(2)} MB, ${bigMs} ms`
  );

  // 15. The cart payload uses the property names Matt's warehouse picks from.
  const propertyNames = Object.keys(pairLines[0].properties);
  record(
    results,
    'cart lines carry Fits Vehicle, Position and Adaptor properties',
    ['Fits Vehicle', 'Position', 'Adaptor'].every((name) => propertyNames.includes(name)),
    propertyNames.join(', ')
  );

  // 16. The merged index resolves every car through kits, skus and adaptors.
  const shared = CB.normalizeIndex(NORMALIZED_INDEX);
  const hilux = shared.vehicles.filter((v) => v.model.indexOf('Hilux') === 0)[0];
  const cx5 = shared.vehicles.filter((v) => v.model.indexOf('CX-5') === 0)[0];
  const hiace = shared.vehicles.filter((v) => v.model.indexOf('Hiace') === 0)[0];
  const hiluxSet = CB.kitLines(hilux, 'set');
  const cx5Set = CB.kitLines(cx5, 'set');
  record(
    results,
    'every car in a merged kits/skus/adaptors index resolves to a blade kit',
    shared.count === NORMALIZED_INDEX.vehicles.length &&
      shared.vehicles.every((v) => Boolean(v.blades.driver) && /^EF-/.test(v.blades.driver.sku)) &&
      hiluxSet.length === 3 &&
      hiluxSet[0].sku === 'EF-BLADE-24IN' &&
      hiluxSet[0].sizeIn === 24 &&
      hiluxSet[0].sizeMm === 600 &&
      hiluxSet[0].unitPrice === 24.95 &&
      hiluxSet[1].sku === 'EF-BLADE-17IN' &&
      hiluxSet[2].sku === 'EF-REAR-12IN-12M' &&
      hiluxSet[2].sizeMm === 300 &&
      hilux.connector.code === 'r02-r03' &&
      hilux.connector.sku === 'EF-ADP-TOPLOCK' &&
      hilux.connector.label === 'Front Top Lock' &&
      hilux.connector.armCode === 'r02' &&
      hilux.connector.kitImageUrl === 'https://cdn.clickblades.com.au/kit.jpg' &&
      hiace.blades.passenger === null &&
      CB.kitLines(hiace, 'set').length === 1,
    `${shared.count}/${NORMALIZED_INDEX.vehicles.length} cars, hilux=${hiluxSet.map((l) => l.sku).join('+')}, hiace=${CB.kitLines(hiace, 'set').length} line`
  );

  // 17. Decimal and equal-size blades keep the real SKUs and the real sizes.
  record(
    results,
    'equal-size front blades and a decimal rear blade keep their real SKUs and sizes',
    cx5Set.length === 3 &&
      cx5Set[0].sku === 'EF-BLADE-22IN' &&
      cx5Set[1].sku === 'EF-BLADE-22IN' &&
      cx5Set[0].properties.Position === 'Front Driver' &&
      cx5Set[1].properties.Position === 'Front Passenger' &&
      cx5Set[2].sku === 'EF-REAR-9.5IN-12M' &&
      cx5Set[2].sizeIn === 9.5 &&
      cx5Set[2].sizeMm === Math.round(9.5 * 25.4) &&
      cx5.connector.code === 'tbc' &&
      cx5.connector.label === 'Needs staff check' &&
      cx5.connector.sku === 'EF-ADP-TBC',
    `front=${cx5Set[0].sku}/${cx5Set[1].sku}, rear=${cx5Set[2].sku} ${cx5Set[2].sizeIn}in=${cx5Set[2].sizeMm}mm, adaptor=${cx5.connector.sku}`
  );

  // 18. Kits shipped as an object keyed by string resolve too.
  const objectKits = CB.normalizeIndex({
    ...NORMALIZED_INDEX,
    kits: Object.fromEntries(NORMALIZED_INDEX.kits.map((kit, i) => ['kit-' + i, kit])),
    vehicles: NORMALIZED_INDEX.vehicles.map((v) => ({ ...v, kit: 'kit-' + v.kit }))
  });
  record(
    results,
    'a kits object keyed by string resolves the same cars',
    objectKits.count === shared.count &&
      objectKits.vehicles[0].blades.driver.sku === hilux.blades.driver.sku &&
      objectKits.vehicles[0].connector.sku === hilux.connector.sku,
    `${objectKits.count} cars from an object-keyed kit list`
  );

  // 19. Owner 1's real 2,506-car export, when this checkout can see it, plus the six quick picks.
  const clickbladesTemplate = readJsonFile(path.join(ROOT, 'templates', 'index.clickblades.json'));
  const quickPickSetting = Object.values(clickbladesTemplate.sections || {})
    .map((section) => section.settings && section.settings.quick_picks)
    .filter(Boolean)[0] || '';
  const quickPicks = quickPickSetting.split(',').map((pick) => pick.trim()).filter(Boolean);
  if (fs.existsSync(ENGINE_INDEX)) {
    const realRaw = readJsonFile(ENGINE_INDEX);
    const realIndex = CB.normalizeIndex(realRaw);
    const realMakes = new Set(realIndex.vehicles.map((v) => v.make)).size;
    const unresolved = realIndex.vehicles.filter((v) => !v.blades.driver || !v.blades.driver.sku).length;
    record(
      results,
      'the real 2,506-car index resolves every car',
      realIndex.count === 2506 && realMakes === 82 && unresolved === 0 && realRaw.vehicles.length === 2506,
      `${realIndex.count}/${realRaw.vehicles.length} cars, ${realMakes} makes, ${unresolved} unresolved`
    );
    const missedPicks = quickPicks.filter((pick) => !CB.findVehicle(realIndex.vehicles, pick));
    const pickedLabels = quickPicks.map((pick) => {
      const vehicle = CB.findVehicle(realIndex.vehicles, pick);
      return vehicle ? `${pick} -> ${vehicle.model} ${vehicle.yearFrom}-${vehicle.yearTo}` : `${pick} -> MISSING`;
    });
    record(
      results,
      'every quick-pick chip finds a real car in the merged index',
      quickPicks.length === 6 && missedPicks.length === 0,
      pickedLabels.join(', ')
    );
  } else {
    record(results, 'the real 2,506-car index resolves every car', true, 'skipped: no wiper engine checkout on disk');
  }

  // 20. A live storefront refuses an unbound blade instead of adding it locally.
  const liveRefused = CB.cartAddResult(hilux, 'set', { cartMode: 'shopify', currency: 'AUD' }, []);
  record(
    results,
    'a live storefront refuses unbound blade SKUs and leaves the cart alone',
    liveRefused.mode === 'unavailable' &&
      liveRefused.cart.length === 0 &&
      liveRefused.message === CB.UNBOUND_SKUS_MESSAGE &&
      /data\/clickblades-skus\.csv/.test(liveRefused.message),
    `mode=${liveRefused.mode}, cart=${liveRefused.cart.length} lines, message="${liveRefused.message}"`
  );

  const previewAdd = CB.cartAddResult(hilux, 'set', { cartMode: 'preview', currency: 'AUD' }, []);
  const previewAgain = CB.cartAddResult(hilux, 'set', { cartMode: 'preview' }, previewAdd.cart);
  const explicitPreview = CB.cartAddResult(hilux, 'set', { cartMode: 'shopify', preview: true }, []);
  record(
    results,
    'preview mode adds cleanly to the preview cart drawer',
    previewAdd.mode === 'preview' &&
      previewAdd.cart.length === 3 &&
      previewAgain.cart.reduce((sum, item) => sum + item.quantity, 0) === 6 &&
      explicitPreview.mode === 'preview' &&
      explicitPreview.cart.length === 3,
    `preview=${previewAdd.cart.length} lines, second click=${previewAgain.cart.reduce((sum, item) => sum + item.quantity, 0)} units, explicit preview=${explicitPreview.mode}`
  );

  const boundVehicle = CB.normalizeVehicle({
    make: 'Test',
    model: 'Bound',
    yearFrom: 2024,
    yearTo: 2024,
    connectorCode: 'jh',
    blades: {
      driver: { sizeIn: 22, priceAud: 26.95, variantId: 41122334455 },
      passenger: { sizeIn: 20, priceAud: 22.95, variantId: 41122334456 }
    }
  });
  const liveBound = CB.cartAddResult(boundVehicle, 'front', { cartMode: 'shopify' }, []);
  record(
    results,
    'a bound live storefront hands the add to Shopify and never to the local cart',
    liveBound.mode === 'shopify' && liveBound.cart.length === 0 && liveBound.lines.length === 2,
    `mode=${liveBound.mode}, cart=${liveBound.cart.length} lines, variants=${liveBound.lines.map((l) => l.variantId).join('+')}`
  );

  // 21. The Click Blades template uses its own layout, so no shade header or footer leaks in.
  const layoutFile = path.join(ROOT, 'layout', 'clickblades.liquid');
  const layoutSource = fs.existsSync(layoutFile) ? fs.readFileSync(layoutFile, 'utf8') : '';
  record(
    results,
    'the Click Blades template uses its own layout with no shade header or footer',
    clickbladesTemplate.layout === 'clickblades' &&
      layoutSource.length > 0 &&
      /content_for_header/.test(layoutSource) &&
      /content_for_layout/.test(layoutSource) &&
      /'clickblades-storefront\.css' \| asset_url \| stylesheet_tag/.test(layoutSource) &&
      /id="MainContent"/.test(layoutSource) &&
      !/click\s*shades/i.test(layoutSource) &&
      !/header-group|footer-group/.test(layoutSource),
    `layout=${clickbladesTemplate.layout}, ${layoutSource.length} bytes`
  );

  // 22. The cart button stays readable on the live theme, which resets button colour to inherit.
  const cssSource = fs.readFileSync(CSS_FILE, 'utf8');
  const cartButtonRule = (cssSource.match(/\.cb-scope \.cb-cart-btn \{[^}]*\}/) || [''])[0];
  const cartBadgeRule = (cssSource.match(/\.cb-scope \.cb-cart-btn \.cb-cart-count \{[^}]*\}/) || [''])[0];
  record(
    results,
    'the cart button and its badge carry their own high-contrast colours',
    /color:\s*#ffffff/i.test(cartButtonRule) &&
      /background:\s*#fbbf24/i.test(cartBadgeRule) &&
      /color:\s*#0f172a/i.test(cartBadgeRule) &&
      /\.cb-scope \.cb-cart-btn \.cb-cart-count\[data-empty='true'\]/.test(cssSource),
    `button=${
      /color:\s*#ffffff/i.test(cartButtonRule) ? '#ffffff text' : 'MISSING white text'
    }, badge=${
      /background:\s*#fbbf24/i.test(cartBadgeRule) ? '#fbbf24 pill' : 'MISSING amber pill'
    }`
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });

  const failed = results.filter((result) => !result.pass);
  for (const result of results) {
    console.log(`${result.pass ? 'PASS' : 'FAIL'}  ${result.name}  | ${result.detail}`);
  }
  console.log('');
  console.log(`${results.length - failed.length}/${results.length} self-test cases pass`);
  if (failed.length) {
    for (const result of failed) console.log(`FAILED  ${result.name}  | ${result.detail}`);
    return 1;
  }
  return 0;
}

/* ------------------------------------------------------------------ main */

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node scripts/build-clickblades-preview.mjs [--index <path>] [--out <path>] [--self-test]');
    return 0;
  }
  if (args.selfTest) return runSelfTest();

  const result = buildPreview({ indexPath: args.index, outPath: args.out || DEFAULT_OUT });
  console.log(`Preview written: ${result.outPath}`);
  console.log(`Fitment source: ${result.source}${result.sourcePath ? ' (' + result.sourcePath + ')' : ''}`);
  console.log(`Vehicles: ${result.vehicleCount}`);
  console.log(`Size: ${(result.bytes / 1024).toFixed(1)} KB, self-contained (no network assets)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error('Preview build failed: ' + error.message);
    process.exitCode = 1;
  }
}

export { buildPreview, selfContainmentProblems, resolveIndex, FIXTURE_INDEX, PARITY_HOOKS };

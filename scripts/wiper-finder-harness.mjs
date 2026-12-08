// Drives assets/wiper-sku-finder.js in a stub DOM, so the storefront path is proven by running the real asset,
// not by reading it. Only the browser is stubbed; every branch under test is the shipped code.
// No browser, Playwright or Chromium runs here. Node 22 ESM, zero dependencies.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function equal(actual, expected, message) {
  assert(actual === expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function includes(haystack, needle, message) {
  assert(String(haystack).includes(needle), `${message}: ${JSON.stringify(needle)} is missing`);
}

function excludes(haystack, needle, message) {
  assert(!String(haystack).includes(needle), `${message}: ${JSON.stringify(needle)} should not be there`);
}

// The smallest usable element: attribute lookups, events, and selector lookups answered from a fixed map.
function stubNode(attrs = {}) {
  const listeners = new Map();
  const el = {
    attrs,
    children: new Map(),
    innerHTML: '',
    textContent: '',
    className: '',
    value: '',
    disabled: false,
    hidden: false,
    getAttribute: (key) => (key in el.attrs ? el.attrs[key] : null),
    setAttribute: (key, value) => { el.attrs[key] = String(value); },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit: (type, event = {}) => {
      for (const fn of listeners.get(type) || []) fn({ type, target: el, ...event });
    },
    querySelector: (selector) => (el.children.has(selector) ? el.children.get(selector) : null),
    querySelectorAll: (selector) => (el.children.has(selector) ? [el.children.get(selector)] : []),
  };
  return el;
}

class StubCustomEvent {
  constructor(type, init) {
    this.type = type;
    this.detail = init && init.detail;
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function stubFetch(index, cart) {
  const calls = [];
  const fetchImpl = (url, options = {}) => {
    const method = options.method || 'GET';
    const call = { url, method, body: options.body ? JSON.parse(options.body) : null };
    calls.push(call);
    if (method === 'POST' && url === '/cart/add.js') {
      if (cart.fail) return Promise.resolve({ ok: false, json: () => Promise.resolve({ description: cart.fail }) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    }
    if (index.fail) return Promise.resolve({ ok: false, status: index.fail, json: () => Promise.resolve({}) });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(index.payload) });
  };
  fetchImpl.calls = calls;
  fetchImpl.cartPosts = () => calls.filter((c) => c.method === 'POST' && c.url === '/cart/add.js');
  return fetchImpl;
}

/** Load the real asset into a stub page holding one finder section. */
export async function openFinder({ source, index, allowRear = true, cart = {} }) {
  const root = stubNode({
    'data-index-url': '/cdn/shop/t/1/assets/wiper-fitment-index.json',
    'data-cart-url': '/cart',
    'data-allow-rear': allowRear ? 'true' : 'false',
  });
  const make = stubNode();
  const model = stubNode();
  const year = stubNode();
  // The shipped Liquid renders model and year disabled until a parent is chosen.
  model.disabled = true;
  year.disabled = true;
  const card = stubNode();
  card.hidden = true; // the shipped Liquid renders the card hidden until a car is matched
  const status = stubNode();
  const message = stubNode();
  const button = stubNode();
  const kitFigure = stubNode();
  const kitImage = stubNode();
  root.children.set('[data-wf-card]', card);
  root.children.set('[data-wf-status]', status);
  root.children.set('[data-wf-select="make"]', make);
  root.children.set('[data-wf-select="model"]', model);
  root.children.set('[data-wf-select="year"]', year);
  card.children.set('[data-wf-msg]', message);
  card.children.set('[data-wf-add]', button);
  card.children.set('.wf__kit', kitFigure);
  card.children.set('.wf__kit img', kitImage);

  const fetchImpl = stubFetch(index, cart);
  const document = {
    readyState: 'complete',
    dispatched: [],
    querySelectorAll: (selector) => (selector === '[data-wiper-finder]' ? [root] : []),
    addEventListener: () => {},
    dispatchEvent: (event) => { document.dispatched.push(event.type); return true; },
  };

  const sandbox = { document, fetch: fetchImpl, CustomEvent: StubCustomEvent, console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  new vm.Script(source, { filename: 'assets/wiper-sku-finder.js' }).runInContext(sandbox);
  await flush();

  const frame = { make, model, year, card, status, message, button, root, document, calls: fetchImpl.calls, cartPosts: fetchImpl.cartPosts, kitFigure, kitImage };

  frame.failKitImage = () => { kitImage.emit('error'); return kitFigure.outerHTML; };

  frame.choose = (select, value) => { select.value = value; select.emit('change'); };
  frame.pickCar = (makeName, modelName, yearValue) => {
    frame.choose(make, makeName);
    frame.choose(model, modelName);
    frame.choose(year, String(yearValue));
    return card.innerHTML;
  };
  frame.chooseSet = (value) => {
    card.emit('change', { target: { classList: { contains: (c) => c === 'wf__radio' }, value } });
    return card.innerHTML;
  };
  frame.addToCart = async () => {
    card.emit('click', { target: { closest: (selector) => (selector === '[data-wf-add]' ? button : null) } });
    await flush();
  };
  return frame;
}

// Matt binds variant ids against the blade SKUs, never per car, so one binding fixes every car that uses it.
function boundIndex(index) {
  const copy = JSON.parse(JSON.stringify(index));
  const ids = new Map();
  let next = 4455000000000;
  for (const sku of Object.keys(copy.skus)) {
    next += 1;
    copy.skus[sku].variantId = String(next);
    ids.set(sku, next);
  }
  return { index: copy, ids };
}

function kitOf(index, vehicle) {
  return index.kits[vehicle.kit];
}

function adaptorLabel(index, key) {
  const adaptor = key ? index.adaptors[key] : null;
  return adaptor ? adaptor.adaptorLabel : '';
}

function priceOf(index, skus) {
  let total = 0;
  for (const sku of skus) if (sku && index.skus[sku]) total += index.skus[sku].priceAud;
  return Math.round(total * 100) / 100;
}

function money(amount) {
  return `$${(Math.round(amount * 100) / 100).toFixed(2)}`;
}

// The year the finder resolves back to this exact row, using the same newest-generation rule the asset runs.
function yearFor(index, vehicle) {
  const list = index.vehicles.filter((v) => v.make === vehicle.make && v.model === vehicle.model);
  for (let year = vehicle.yearTo; year >= vehicle.yearFrom; year -= 1) {
    let best = null;
    for (const candidate of list) {
      if (candidate.yearFrom <= year && year <= candidate.yearTo && (!best || candidate.yearFrom > best.yearFrom)) best = candidate;
    }
    if (best === vehicle) return year;
  }
  return null;
}

// A real car from the built index that the picker can actually reach.
function findCar(index, predicate) {
  for (const vehicle of index.vehicles) {
    const year = yearFor(index, vehicle);
    if (year !== null && predicate(vehicle, kitOf(index, vehicle))) return { vehicle, year };
  }
  throw new Error('no car in the index matches the storefront case under test');
}

/** Run every storefront check. Throws on the first failure with the reason. */
export async function finderSelfTest(rootDir) {
  const source = fs.readFileSync(path.join(rootDir, 'assets/wiper-sku-finder.js'), 'utf8');
  const built = JSON.parse(fs.readFileSync(path.join(rootDir, 'assets/wiper-fitment-index.json'), 'utf8'));

  const set = findCar(built, (vehicle, kit) => kit.rear && kit.passenger);
  const pairOnly = findCar(built, (vehicle, kit) => !kit.rear && kit.passenger);
  const single = findCar(built, (vehicle, kit) => !kit.passenger);
  const tbc = findCar(built, (vehicle, kit) => kit.frontAdaptor === 'front:tbc');

  const page = await openFinder({ source, index: { payload: built } });
  includes(page.root.getAttribute('data-index-url'), 'wiper-fitment-index.json', 'the section points at the index');
  includes(page.make.innerHTML, `<option value="${set.vehicle.make}">`, 'make list is filled from the index');
  includes(page.make.innerHTML, '<option value="Toyota">', 'every make is offered');
  equal(page.make.disabled, false, 'make becomes selectable');
  equal(page.model.disabled, true, 'model waits for a make');
  includes(page.status.textContent, 'pick your make', 'status tells the shopper the next step');
  equal(page.card.hidden, true, 'no card before a car is chosen');

  page.choose(page.make, set.vehicle.make);
  includes(page.model.innerHTML, set.vehicle.model, 'model list follows the make');
  const modelsOfMake = new Set(built.vehicles.filter((v) => v.make === set.vehicle.make).map((v) => v.model));
  const offeredModels = [...page.model.innerHTML.matchAll(/<option value="([^"]+)">/g)].map((match) => match[1]);
  assert(offeredModels.length > 0, 'the model list is filled');
  for (const offered of offeredModels) assert(modelsOfMake.has(offered), `${offered} is not a ${set.vehicle.make} model`);
  equal(page.model.disabled, false, 'model becomes selectable');
  equal(page.year.disabled, true, 'year waits for a model');

  page.choose(page.model, set.vehicle.model);
  includes(page.year.innerHTML, String(set.year), 'year list holds the chosen year');
  const offeredYears = [...page.year.innerHTML.matchAll(/<option value="([0-9]{4})">/g)].map((match) => Number(match[1]));
  assert(offeredYears.length > 1, 'the year list holds several years');
  for (let i = 1; i < offeredYears.length; i += 1) assert(offeredYears[i - 1] > offeredYears[i], 'years run newest first');

  const setKit = kitOf(built, set.vehicle);
  const card = page.pickCar(set.vehicle.make, set.vehicle.model, set.year);
  equal(page.card.hidden, false, 'the card shows');
  includes(card, `${set.year} ${set.vehicle.make} ${set.vehicle.model}`, 'card names the chosen car and year');
  includes(card, setKit.driver, 'card shows the driver SKU');
  includes(card, setKit.passenger, 'card shows the passenger SKU');
  includes(card, setKit.rear, 'card shows the rear SKU');
  includes(card, adaptorLabel(built, setKit.frontAdaptor), 'card names the adaptor');
  includes(card, money(priceOf(built, [setKit.driver, setKit.passenger])), 'the front pair price comes from the SKU table');
  includes(card, money(priceOf(built, [setKit.driver, setKit.passenger, setKit.rear])), 'the set price comes from the SKU table');
  includes(card, 'Front pair', 'card offers the front pair');
  includes(card, 'Front &amp; rear (3 blades)', 'card offers the front and rear set');
  includes(card, 'Fitting video for the ', 'a missing fitting video degrades to a note');
  includes(card, 'Add set to cart', 'the add button is rendered');

  await page.addToCart();
  includes(page.message.innerHTML, 'Preview only', 'an unbound set says it is a preview');
  includes(page.message.innerHTML, setKit.driver, 'the preview names the matched SKUs');
  equal(page.cartPosts().length, 0, 'an unbound set never posts to the cart');

  const withPhoto = JSON.parse(JSON.stringify(built));
  withPhoto.adaptors[setKit.frontAdaptor].mattKitImageUrl = 'https://cdn.example.test/kit.jpg';
  const photoPage = await openFinder({ source, index: { payload: withPhoto } });
  const photoCard = photoPage.pickCar(set.vehicle.make, set.vehicle.model, set.year);
  includes(photoCard, 'https://cdn.example.test/kit.jpg', 'a filled kit photo is shown');
  includes(photoCard, `Kit contents for the ${adaptorLabel(built, setKit.frontAdaptor)} adaptor`, 'the kit photo has alt text naming the adaptor');
  includes(photoPage.failKitImage(), 'Kit photo for the ', 'a kit photo that fails to load degrades to a note');

  const bound = boundIndex(built);
  const live = await openFinder({ source, index: { payload: bound.index } });
  live.pickCar(set.vehicle.make, set.vehicle.model, set.year);
  live.chooseSet('both');
  await live.addToCart();
  const posts = live.cartPosts();
  equal(posts.length, 1, 'one /cart/add.js call per click');
  equal(posts[0].body.items.length, 3, 'front and rear posts three blades');
  equal(posts[0].body.items[0].quantity, 1, 'one blade each');
  assert(Number.isInteger(posts[0].body.items[0].id), 'a real variant id goes as a number');
  equal(JSON.stringify(posts[0].body.items.map((i) => i.properties)), JSON.stringify([
    { 'Fits Vehicle': `${set.year} ${set.vehicle.make} ${set.vehicle.model}`, Adaptor: adaptorLabel(built, setKit.frontAdaptor), Position: 'Driver' },
    { 'Fits Vehicle': `${set.year} ${set.vehicle.make} ${set.vehicle.model}`, Adaptor: adaptorLabel(built, setKit.frontAdaptor), Position: 'Passenger' },
    { 'Fits Vehicle': `${set.year} ${set.vehicle.make} ${set.vehicle.model}`, Adaptor: adaptorLabel(built, setKit.rearAdaptor), Position: 'Rear' },
  ]), 'every blade carries the vehicle, its own adaptor and the position');
  equal(JSON.stringify(posts[0].body.items.map((i) => i.id)), JSON.stringify([
    bound.ids.get(setKit.driver), bound.ids.get(setKit.passenger), bound.ids.get(setKit.rear),
  ]), 'ids match the bound variants');
  assert(live.document.dispatched.includes('cart:updated'), 'the theme is told the cart changed');
  includes(live.message.innerHTML, 'View cart', 'the shopper gets a way to the cart');

  live.chooseSet('front');
  await live.addToCart();
  equal(live.cartPosts().length, 2, 'a second click posts once more');
  equal(live.cartPosts()[1].body.items.length, 2, 'the front pair posts two blades');
  equal(live.cartPosts()[1].body.items[2], undefined, 'no rear blade in the front pair');

  const pairPage = await openFinder({ source, index: { payload: bound.index } });
  const pairCard = pairPage.pickCar(pairOnly.vehicle.make, pairOnly.vehicle.model, pairOnly.year);
  excludes(pairCard, 'Front &amp; rear', 'a car with no rear blade has no rear option');
  includes(pairCard, kitOf(built, pairOnly.vehicle).driver, 'the pair card names the driver SKU');
  await pairPage.addToCart();
  equal(pairPage.cartPosts()[0].body.items.length, 2, 'that car posts two blades');

  const noRear = await openFinder({ source, index: { payload: bound.index }, allowRear: false });
  excludes(noRear.pickCar(set.vehicle.make, set.vehicle.model, set.year), 'Front &amp; rear', 'the section setting can hide the rear option');

  const oneBlade = await openFinder({ source, index: { payload: bound.index } });
  const singleCard = oneBlade.pickCar(single.vehicle.make, single.vehicle.model, single.year);
  includes(singleCard, 'Front blade', 'a single-wiper car offers one front blade');
  await oneBlade.addToCart();
  equal(oneBlade.cartPosts()[0].body.items.length, 1, 'a single-wiper car posts one blade');
  equal(oneBlade.cartPosts()[0].body.items[0].properties.Position, 'Driver', 'the single blade is the driver blade');

  const staffCheck = await openFinder({ source, index: { payload: bound.index } });
  const tbcCard = staffCheck.pickCar(tbc.vehicle.make, tbc.vehicle.model, tbc.year);
  includes(tbcCard, 'Needs staff check', 'a car with no known connector shows the staff-check label');

  // 20 cars sell a rear blade with no confirmed rear connector. The rear adaptor label has to reach the card,
  // or the shopper is offered a rear blade with nothing telling them it needs a staff check.
  const starray = built.vehicles.find((vehicle) => vehicle.make === 'Geely' && vehicle.model.indexOf('Starray') === 0);
  assert(starray, 'the Geely Starray is in the index');
  const starrayKit = kitOf(built, starray);
  assert(starrayKit.rear, 'the Geely Starray offers a rear blade');
  equal(starrayKit.rearAdaptor, 'rear:tbc', 'the Geely Starray rear connector is still unconfirmed');
  assert(adaptorLabel(built, starrayKit.frontAdaptor) !== 'Needs staff check', 'the Starray front connector is known, so the check below is about the rear');
  const rearTbc = await openFinder({ source, index: { payload: built } });
  const rearTbcCard = rearTbc.pickCar(starray.make, starray.model, starray.yearFrom);
  includes(rearTbcCard, 'Rear adaptor', 'a car with a rear blade names its rear adaptor');
  includes(rearTbcCard, 'Needs staff check', 'the Geely Starray card shows the rear needs a staff check');
  includes(rearTbcCard, 'Front adaptor', 'the front adaptor label stays on the card too');
  includes(rearTbcCard, adaptorLabel(built, starrayKit.frontAdaptor), 'the known front label is shown next to the rear one');
  const knownRear = findCar(built, (vehicle, kit) => kit.rear && kit.rearAdaptor && kit.rearAdaptor !== 'rear:tbc');
  const knownRearPage = await openFinder({ source, index: { payload: built } });
  includes(knownRearPage.pickCar(knownRear.vehicle.make, knownRear.vehicle.model, knownRear.year),
    adaptorLabel(built, kitOf(built, knownRear.vehicle).rearAdaptor), 'a rear blade with a known adaptor names it');

  const broken = await openFinder({ source, index: { payload: bound.index }, cart: { fail: 'Not enough stock for this blade' } });
  broken.pickCar(set.vehicle.make, set.vehicle.model, set.year);
  await broken.addToCart();
  includes(broken.message.textContent, 'Not enough stock for this blade', 'a Shopify cart error reaches the shopper');
  equal(broken.message.className.includes('is-error'), true, 'the error is styled as an error');

  const offline = await openFinder({ source, index: { fail: 503 } });
  includes(offline.status.textContent, 'Could not load the car list', 'a failed index fetch tells the shopper');
  includes(offline.status.className, 'is-error', 'the load failure is styled as an error');

  const noCars = await openFinder({ source, index: { payload: { ...built, vehicles: [] } } });
  includes(noCars.status.textContent, 'No cars are listed yet', 'an empty index says so');

  return 'the storefront finds a car, shows its blades and posts the matched variant ids';
}

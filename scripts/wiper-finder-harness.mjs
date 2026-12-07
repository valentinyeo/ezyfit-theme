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

function boundCopy(index) {
  const copy = JSON.parse(JSON.stringify(index));
  for (const vehicle of copy.vehicles) {
    for (const [slot, blade] of Object.entries(vehicle.blades || {})) {
      const side = slot === 'rear' ? '3' : '1';
      blade.variantId = `44556677${String(blade.sizeIn).padStart(2, '0')}${side}`;
    }
    vehicle.variantIdsBound = true;
  }
  return copy;
}

/** Run every storefront check. Throws on the first failure with the reason. */
export async function finderSelfTest(rootDir) {
  const source = fs.readFileSync(path.join(rootDir, 'assets/wiper-sku-finder.js'), 'utf8');
  const built = JSON.parse(fs.readFileSync(path.join(rootDir, 'assets/wiper-fitment-index.json'), 'utf8'));
  const index = { payload: built };

  const empty = await openFinder({ source, index: { payload: built } });
  includes(empty.make.innerHTML, '<option value="Toyota">Toyota</option>', 'make list is filled from the index');
  includes(empty.make.innerHTML, '<option value="BYD">BYD</option>', 'every make is offered');
  equal(empty.make.disabled, false, 'make becomes selectable');
  equal(empty.model.disabled, true, 'model waits for a make');
  includes(empty.status.textContent, 'pick your make', 'status tells the shopper the next step');
  equal(empty.card.hidden, true, 'no card before a car is chosen');

  empty.choose(empty.make, 'Toyota');
  includes(empty.model.innerHTML, 'RAV4', 'model list follows the make');
  excludes(empty.model.innerHTML, 'Ranger', 'model list holds only that make');
  equal(empty.model.disabled, false, 'model becomes selectable');
  equal(empty.year.disabled, true, 'year waits for a model');

  empty.choose(empty.model, 'RAV4');
  includes(empty.year.innerHTML, '2024', 'year list starts at the newest year');
  includes(empty.year.innerHTML, '2019', 'year list reaches the oldest year');
  assert(empty.year.innerHTML.indexOf('2024') < empty.year.innerHTML.indexOf('2019'), 'years run newest first');

  const card = empty.pickCar('Toyota', 'RAV4', 2022);
  equal(empty.card.hidden, false, 'the card shows');
  includes(card, '2022 Toyota RAV4', 'card names the chosen car and year');
  includes(card, 'WW-F-26', 'card shows the driver SKU');
  includes(card, 'WW-F-16', 'card shows the passenger SKU');
  includes(card, 'WW-R-12', 'card shows the rear SKU');
  includes(card, 'Pinch Tab', 'card names the adaptor');
  includes(card, 'Front pair', 'card offers the front pair');
  includes(card, 'Front &amp; rear (3 blades)', 'card offers the front and rear set');
  includes(card, 'Kit contents for the Pinch Tab adaptor', 'the kit photo has alt text naming the adaptor');
  includes(card, 'Pinch Tab adaptor kit', 'the kit photo is captioned');
  includes(empty.failKitImage(), 'Kit photo for the Pinch Tab adaptor is coming soon', 'a kit photo that fails to load degrades to a note');
  includes(card, 'Fitting video for the Pinch Tab adaptor is coming soon', 'a placeholder video degrades to a note');
  includes(card, 'Add set to cart', 'the add button is rendered');

  await empty.addToCart();
  includes(empty.message.innerHTML, 'Preview only', 'an unbound set says it is a preview');
  includes(empty.message.innerHTML, 'WW-F-26', 'the preview names the matched SKUs');
  equal(empty.cartPosts().length, 0, 'an unbound set never posts to the cart');

  const bound = boundCopy(built);
  const live = await openFinder({ source, index: { payload: bound } });
  live.pickCar('Toyota', 'RAV4', 2022);
  live.chooseSet('both');
  await live.addToCart();
  const posts = live.cartPosts();
  equal(posts.length, 1, 'one /cart/add.js call per click');
  equal(posts[0].body.items.length, 3, 'front and rear posts three blades');
  equal(posts[0].body.items[0].quantity, 1, 'one blade each');
  assert(Number.isInteger(posts[0].body.items[0].id), 'a real variant id goes as a number');
  equal(JSON.stringify(posts[0].body.items.map((i) => i.properties)), JSON.stringify([
    { 'Fits Vehicle': '2022 Toyota RAV4', Adaptor: 'Pinch Tab', Position: 'Driver' },
    { 'Fits Vehicle': '2022 Toyota RAV4', Adaptor: 'Pinch Tab', Position: 'Passenger' },
    { 'Fits Vehicle': '2022 Toyota RAV4', Adaptor: 'Pinch Tab', Position: 'Rear' },
  ]), 'every blade carries the vehicle, adaptor and position');
  equal(JSON.stringify(posts[0].body.items.map((i) => i.id)), JSON.stringify([44556677261, 44556677161, 44556677123]), 'ids match the bound variants');
  assert(live.document.dispatched.includes('cart:updated'), 'the theme is told the cart changed');
  includes(live.message.innerHTML, 'View cart', 'the shopper gets a way to the cart');

  live.chooseSet('front');
  await live.addToCart();
  equal(live.cartPosts().length, 2, 'a second click posts once more');
  equal(live.cartPosts()[1].body.items.length, 2, 'the front pair posts two blades');
  equal(live.cartPosts()[1].body.items[2], undefined, 'no rear blade in the front pair');

  const ute = await openFinder({ source, index: { payload: bound } });
  const uteCard = ute.pickCar('Toyota', 'Hilux', 2022);
  excludes(uteCard, 'Front &amp; rear', 'a ute with no rear blade has no rear option');
  includes(uteCard, 'WW-F-24', 'the ute driver SKU is right');
  await ute.addToCart();
  equal(ute.cartPosts()[0].body.items.length, 2, 'the ute set is two blades');

  const noRear = await openFinder({ source, index: { payload: bound }, allowRear: false });
  excludes(noRear.pickCar('Toyota', 'RAV4', 2022), 'Front &amp; rear', 'the section setting can hide the rear option');

  const broken = await openFinder({ source, index: { payload: bound }, cart: { fail: 'Not enough stock for WW-F-26' } });
  broken.pickCar('Toyota', 'RAV4', 2022);
  await broken.addToCart();
  includes(broken.message.textContent, 'Not enough stock for WW-F-26', 'a Shopify cart error reaches the shopper');
  equal(broken.message.className.includes('is-error'), true, 'the error is styled as an error');

  const offline = await openFinder({ source, index: { fail: 503 } });
  includes(offline.status.textContent, 'Could not load the car list', 'a failed index fetch tells the shopper');
  includes(offline.status.className, 'is-error', 'the load failure is styled as an error');

  const noCars = await openFinder({ source, index: { payload: { ...built, vehicles: [] } } });
  includes(noCars.status.textContent, 'No cars are listed yet', 'an empty index says so');

  return 'the storefront finds a car, shows its blades and posts the matched variant ids';
}

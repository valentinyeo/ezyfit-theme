// Shopper test-drive gates for project-12322/48. Runs only on GitHub Actions via gates.yml.
// Usage: PLAYWRIGHT_PATH=... node .claude/skills/verify-ezyfit/scripts/gates-mobile-shopper.mjs [themeId]
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);

const THEME = process.argv[2] || '158148984988';
if (THEME === '149894070428') { console.error('Refusing the live theme.'); process.exit(2); }
if (process.env.GITHUB_ACTIONS !== 'true') { console.error('Browser gates run only on GitHub Actions, never on the VPS.'); process.exit(2); }
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const BASE = 'https://easy-fit-store1.myshopify.com';
const pv = (p) => `${BASE}${p}${p.includes('?') ? '&' : '?'}preview_theme_id=${THEME}`;
const SEARCH = '/search?q=Toyota+RAV4';
const WIPER = '/products/front-windscreen-wipers-for-toyota-rav4-2018';
const GATES = ['MS0', 'MS1', 'MS2', 'MS3', 'MS4', 'MS5', 'MS6a', 'MS6b', 'MS7', 'MS8'];
const results = [];
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const OUT = path.join(ROOT, '_preview/evidence', 'mobile-shopper-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(OUT, { recursive: true });
const snap = (p, name) => p.screenshot({ path: path.join(OUT, name + '.png'), timeout: 30000 });
const gate = (id, name, pass, evidence) => { results.push({ id, name, pass, evidence }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  | ${evidence}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

async function theme(p) {
  const id = await p.evaluate(() => window.Shopify && Shopify.theme && Shopify.theme.id);
  assert.equal(String(id), THEME, `Wrong theme: Shopify.theme.id=${id}, expected ${THEME}`);
  return String(id);
}

async function settle(p) {
  await p.waitForLoadState('load', { timeout: 90000 });
  await p.waitForTimeout(2500);
  await theme(p);
  // These are Shopify's preview chrome, not storefront content.
  await p.evaluate(() => document.querySelectorAll('#preview-bar-iframe, #PBarNextFrameWrapper').forEach((e) => e.remove()));
  for (const selector of ['#attribution-popup .popup-close', '#newsletter-popup .popup-close', '#shopify-pc__banner__btn-decline']) {
    const button = p.locator(selector);
    if (await button.isVisible()) await button.click();
  }
}

const layout = (p, selector) => p.evaluate((s) => ({
  width: document.documentElement.scrollWidth,
  selects: [...document.querySelectorAll(s)].map((el) => ({ id: el.id, fontSize: parseFloat(getComputedStyle(el).fontSize), visible: el.getBoundingClientRect().height > 0 })),
}), selector);

async function populated(p, selector) {
  await p.waitForFunction((s) => { const el = document.querySelector(s); return el && !el.disabled && el.options.length > 1; }, selector, { timeout: 45000 });
  return p.locator(selector).evaluate((el) => [...el.options].filter((o) => o.value && !o.disabled).map((o) => o.value));
}

async function stockBox(p) {
  if (!await p.locator('#filter-in-stock-desktop').isVisible()) {
    await p.locator('[data-ezy-fs]').click();
    assert.equal(await p.locator('dialog#ezy-fs').evaluate((el) => el.open), true, 'Filter dialog did not open');
  }
  const box = p.locator('[data-ezy-instock]:visible');
  assert.equal(await box.count(), 1, 'Expected one visible In Stock Only checkbox');
  return box;
}

// Each gate owns a fresh cart/session and one result, including when navigation or a screenshot fails.
let b;
async function run(id, name, url, screenshot, action, width = 390, height = 844) {
  let ctx, p, error;
  const evidence = {};
  try {
    ctx = await b.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    // Prevent the theme's delayed survey/newsletter from interrupting longer picker/cart flows.
    await ctx.addInitScript(() => {
      localStorage.setItem('clickshades_survey_completed', 'true');
      sessionStorage.setItem('clickshades_newsletter_shown', 'true');
    });
    p = await ctx.newPage();
    p.setDefaultTimeout(30000);
    p.setDefaultNavigationTimeout(90000);
    const response = await p.goto(pv(url), { waitUntil: 'load', timeout: 90000 });
    assert(response && response.ok(), `Page load failed: HTTP ${response && response.status()}`);
    await settle(p);
    await action(p, evidence);
  } catch (e) {
    error = e.message;
  } finally {
    if (p) {
      evidence.url = p.url();
      try {
        if (!fs.existsSync(path.join(OUT, screenshot + '.png'))) await snap(p, screenshot);
      } catch (e) { error = [error, `Screenshot failed: ${e.message}`].filter(Boolean).join('; '); }
    }
    if (ctx) {
      try { await ctx.close(); } catch (e) { error = [error, `Context close failed: ${e.message}`].filter(Boolean).join('; '); }
    }
    if (error) evidence.error = error;
    gate(id, name, !error, JSON.stringify(evidence));
    await sleep(1200);
  }
}

try {
  b = await chromium.launch(process.env.PW_EXEC ? { executablePath: process.env.PW_EXEC } : {});

  await run('MS0', 'draft/QA theme is served', '/', 'MS0-draft-theme', async (p, e) => {
    e.theme = await theme(p);
  });

  await run('MS1', 'mobile search renders real RAV4 cards without overflow or select zoom', SEARCH, 'MS1-mobile-search-rav4', async (p, e) => {
    await p.locator('.ezy-coll__item').first().waitFor({ state: 'visible' });
    const cards = p.locator('.ezy-coll__item');
    e.cards = await cards.evaluateAll((items) => items.map((item) => ({
      title: item.querySelector('.ezy-coll__name')?.textContent.trim(),
      href: item.querySelector('a.ezy-coll__card')?.getAttribute('href'),
      price: item.querySelector('.ezy-coll__price strong')?.textContent.trim(),
    })));
    assert(e.cards.length > 0 && e.cards.every((c) => c.title && c.price && /^\/products\/.+/.test(c.href)), 'Missing or broken product cards');
    await p.locator('#toolbar-picker-toggle').click();
    e.layout = await layout(p, '#srch-car-picker select');
    assert(e.layout.width <= 391, `Horizontal overflow: ${e.layout.width}px`);
    assert(e.layout.selects.length === 3 && e.layout.selects.every((s) => s.visible && s.fontSize >= 16), 'Search selects must be visible and at least 16px');
  });

  await run('MS2', 'mobile search has a clean empty state and no broken cards', '/search?q=xyznonexistentcar9999', 'MS2-mobile-search-empty', async (p, e) => {
    const empty = p.locator('[data-ezy-empty-plain]');
    await empty.waitFor({ state: 'visible' });
    e.message = await empty.innerText();
    e.cards = await p.locator('.ezy-coll__item, .ezy-coll__card').count();
    e.width = await p.evaluate(() => document.documentElement.scrollWidth);
    e.bounds = await empty.boundingBox();
    assert(/No products match "xyznonexistentcar9999"/.test(e.message), 'Wrong or missing no-results message');
    assert.equal(e.cards, 0, 'Empty search rendered product cards');
    assert(e.width <= 391 && e.bounds && e.bounds.x >= 0 && e.bounds.x + e.bounds.width <= 391, 'Empty state overflows the phone');
    assert(await empty.getByRole('link', { name: 'See every car we fit' }).isVisible(), 'Empty state has no recovery link');
  });

  await run('MS3', 'mobile In Stock Only survives navigation and can be unticked', SEARCH, 'MS3-mobile-search-instock', async (p, e) => {
    let box = await stockBox(p);
    assert.equal(await box.isChecked(), false, 'In Stock Only started checked');
    await Promise.all([
      p.waitForURL((u) => u.searchParams.get('filter.v.availability') === '1', { waitUntil: 'load', timeout: 90000 }),
      box.click(),
    ]);
    await settle(p);
    e.on = p.url();
    assert.equal(new URL(e.on).searchParams.get('q'), 'Toyota RAV4', 'Filter lost the search query');
    box = await stockBox(p);
    assert(await box.isVisible() && await box.isChecked(), 'In Stock Only disappeared or lost its checked state');
    await snap(p, 'MS3-mobile-search-instock-on');
    await Promise.all([
      p.waitForURL((u) => !u.searchParams.has('filter.v.availability'), { waitUntil: 'load', timeout: 90000 }),
      box.click(),
    ]);
    await settle(p);
    e.off = p.url();
    assert.equal(new URL(e.off).searchParams.get('q'), 'Toyota RAV4', 'Unticking lost the search query');
    box = await stockBox(p);
    assert(await box.isVisible() && !await box.isChecked(), 'In Stock Only did not stay off');
  });

  await run('MS4', 'mobile native car picker populates make/model/year and navigates', '/search?q=wipers', 'MS4-mobile-search-picker', async (p, e) => {
    // A non-vehicle query shows the toolbar without racing car preselection.
    await p.locator('#toolbar-picker-toggle').click();
    const makes = await populated(p, '#srch-ymm-make');
    e.make = makes.find((m) => m === 'Toyota');
    assert(e.make, 'Toyota is missing from the Make select');
    await p.locator('#srch-ymm-make').selectOption(e.make);
    const models = await populated(p, '#srch-ymm-model');
    e.models = models.length;
    models.sort((a, b) => Number(norm(b) === 'rav4') - Number(norm(a) === 'rav4'));
    let years = [];
    for (const model of models) {
      await p.locator('#srch-ymm-model').selectOption(model);
      await p.waitForFunction(() => {
        const el = document.querySelector('#srch-ymm-year');
        return el && ((!el.disabled && el.options.length > 1) || el.options[0]?.textContent === 'No years found');
      }, null, { timeout: 45000 });
      if (await p.locator('#srch-ymm-year').isDisabled()) continue;
      years = await populated(p, '#srch-ymm-year');
      e.model = model;
      break;
    }
    assert(e.model, 'No Toyota model has available years');
    e.years = years.length;
    e.year = years.includes('2018') ? '2018' : years[0];
    await p.locator('#srch-ymm-year').selectOption(e.year);
    await snap(p, 'MS4-mobile-search-picker-selected');
    await Promise.all([
      p.waitForNavigation({ waitUntil: 'load', timeout: 90000 }),
      p.locator('#srch-ymm-submit').click(),
    ]);
    await settle(p);
    const u = new URL(p.url());
    e.destination = u.href;
    const heading = p.locator('main h1').first();
    await heading.waitFor({ state: 'visible' });
    e.heading = await heading.innerText();
    const car = norm(e.make + e.model);
    const productOrCollection = /^\/(products|collections)\/[^/]+\/?$/.test(u.pathname) && norm(e.heading).includes(car);
    const filteredSearch = u.pathname === '/search' && norm(u.searchParams.get('q') || '') === car && await p.locator('.ezy-coll__item').count() > 0;
    assert(['easy-fit-store1.myshopify.com', 'clickshades.com.au', 'www.clickshades.com.au'].includes(u.hostname) && (productOrCollection || filteredSearch), 'Picker did not reach a matching product/collection or filtered search');
  });

  await run('MS5', 'mobile shade collection picker and Sort / Filter dialog work', '/collections/car-window-shades', 'MS5-mobile-shade-sort', async (p, e) => {
    await p.locator('#toolbar-picker-toggle').click();
    await p.locator('#coll-ymm-make').waitFor({ state: 'visible' });
    e.layout = await layout(p, '#coll-car-picker select');
    assert(e.layout.width <= 391, `Horizontal overflow: ${e.layout.width}px`);
    assert(e.layout.selects.length === 3 && e.layout.selects.every((s) => s.visible && s.fontSize >= 16), 'Collection selects must be visible and at least 16px');
    await p.locator('[data-ezy-fs]').click();
    const dialog = p.locator('dialog#ezy-fs');
    e.open = await dialog.evaluate((el) => el.open);
    assert.equal(e.open, true, 'Sort / Filter dialog did not open');
    const select = dialog.locator('#SortByMobile');
    const options = await select.evaluate((el) => [...el.options].map((o) => o.value));
    const ascending = options.find((v) => new URL(v, BASE).searchParams.get('sort_by') === 'price-ascending');
    assert(ascending, 'price-ascending sort option is missing');
    // Always change the selection, even when the collection already defaults to ascending price.
    if (await select.inputValue() === ascending) {
      const other = options.find((v) => v !== ascending);
      assert(other, 'No alternate sort option');
      await Promise.all([p.waitForNavigation({ waitUntil: 'load' }), select.selectOption(other)]);
      await settle(p);
      await p.locator('[data-ezy-fs]').click();
    }
    await snap(p, 'MS5-mobile-shade-sort-dialog');
    await Promise.all([
      p.waitForURL((u) => u.searchParams.get('sort_by') === 'price-ascending', { waitUntil: 'load', timeout: 90000 }),
      p.locator('dialog#ezy-fs #SortByMobile').selectOption(ascending),
    ]);
    await settle(p);
    e.sorted = p.url();
    assert.equal(new URL(e.sorted).pathname, '/collections/car-window-shades');
    assert.equal(new URL(e.sorted).searchParams.get('sort_by'), 'price-ascending');
  });

  for (const mobile of [true, false]) {
    const id = mobile ? 'MS6a' : 'MS6b';
    const screenshot = mobile ? 'MS6b-mobile-cart-page' : 'MS6c-desktop-cart-drawer';
    await run(id, `${mobile ? 'mobile cart page' : 'desktop cart drawer'} shade add, quantity and remove`, '/', screenshot, async (p, e) => {
      if (mobile) {
        await p.locator('.ezy-finder__mode').filter({ has: p.locator('input[value="shades"]') }).click();
        assert(await p.locator('[data-ezy-finder-type][value="shades"]').isChecked(), 'Sun Shades mode did not activate');
        await p.locator('[data-ezy-dd="make"] .ezy-dd__btn').click();
        e.makes = (await p.locator('[data-ezy-dd="make"] [role="option"]').allTextContents()).map((s) => s.trim());
        assert(e.makes.includes('Tesla') && e.makes.includes('Toyota') && !e.makes.includes('BMW'), 'Shade makes must include Tesla/Toyota and exclude empty BMW');
        await p.locator('[data-ezy-dd="make"]').getByRole('option', { name: 'Toyota', exact: true }).click();
      }
      const cards = await p.locator('#ezy-shade-picks .ezy-pick:has(button[data-pick-add]:not([disabled]):not([aria-disabled="true"]))').evaluateAll((items) => items.map((item) => ({
        name: item.querySelector('.ezy-pick__name').textContent.trim(),
        variant: item.querySelector('[data-pick-add]').dataset.pickAdd,
        href: item.querySelector('.ezy-pick__link').getAttribute('href'),
      })));
      const card = cards.find((c) => /shade/i.test(c.href));
      assert(card, 'No available single-variant homepage shade card');
      e.card = card;
      if (mobile) await snap(p, 'MS6a-mobile-home-shades');
      const [response] = await Promise.all([
        p.waitForResponse((r) => new URL(r.url()).pathname === '/cart/add.js' && r.request().method() === 'POST'),
        p.locator(`[data-pick-add="${card.variant}"]`).click(),
      ]);
      assert(response.ok(), `Real cart add failed: HTTP ${response.status()}`);
      const addedCart = await response.json();
      assert(!addedCart.errors && addedCart.items?.some((i) => String(i.variant_id || i.id) === card.variant), 'Add response does not contain the selected shade');
      await p.waitForFunction(() => Number(document.querySelector('[data-cart-count]')?.textContent) >= 1, null, { timeout: 45000 });
      e.count = Number(await p.locator('[data-cart-count]').first().innerText());
      const home = p.url();
      const documentStart = await p.evaluate(() => performance.timeOrigin);
      if (mobile) {
        await Promise.all([
          p.waitForURL(/\/cart(?:\?|$)/, { waitUntil: 'load', timeout: 90000 }),
          p.locator('[data-ezy-cart]').click(),
        ]);
        await settle(p);
        assert.equal(new URL(p.url()).pathname, '/cart', 'Mobile cart link did not reach /cart');
        const scope = p.locator('.cart-v7');
        await scope.locator('.cart-v7__title').waitFor({ state: 'visible' });
        assert.equal(await scope.locator('.cart-v7__item').count(), 1, 'Expected the added shade as the only cart item');
        const item = scope.locator('.cart-v7__item').first();
        const title = item.locator('.cart-v7__item-title');
        e.title = await title.innerText();
        assert(norm(e.title).includes(norm(card.name)), 'Cart title does not match the selected shade');
        await item.scrollIntoViewIfNeeded();
        await p.waitForFunction(() => {
          const img = document.querySelector('.cart-v7__item-image img');
          return img && img.complete && img.naturalWidth > 0;
        });
        e.item = await item.boundingBox();
        e.width = await p.evaluate(() => document.documentElement.scrollWidth);
        assert(e.item && e.item.width > 0 && e.item.height > 0 && e.item.x >= 0 && e.item.x + e.item.width <= 390 && e.width <= 390, 'Mobile cart item overflows or is not rendered');
        assert(await title.isVisible() && await item.locator('.cart-v7__item-price').isVisible(), 'Mobile cart title or price is hidden');
        const footer = scope.locator('.cart-v7__footer');
        const checkout = footer.getByRole('button', { name: 'Checkout Securely' });
        assert(await checkout.isVisible() && await checkout.isEnabled(), 'Mobile checkout is inaccessible');
        await footer.scrollIntoViewIfNeeded();
        e.footer = await footer.evaluate((el) => {
          const rect = (selector) => {
            const r = el.querySelector(selector).getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
          };
          return { shipping: rect('.cart-v7__shipping'), total: rect('.cart-v7__total'), checkout: rect('.cart-v7__checkout') };
        });
        const { shipping: shippingRect, total: totalRect, checkout: checkoutRect } = e.footer;
        assert(shippingRect.bottom <= totalRect.top + 1, 'Shipping overlaps Total in the mobile cart footer');
        assert(totalRect.bottom <= checkoutRect.top + 1, 'Total overlaps Checkout in the mobile cart footer');
        assert([shippingRect, totalRect].every((r) => r.height >= 16 && r.top >= 0 && r.bottom <= 844 && r.left >= 0 && r.right <= 390), 'Shipping or Total is not fully visible in the mobile viewport');
        assert(checkoutRect.top >= 0 && checkoutRect.bottom <= 844 && checkoutRect.left >= 0 && checkoutRect.right <= 390, 'Mobile Checkout is outside the viewport');
        await snap(p, screenshot);

        const quantity = item.locator('.cart-v7__item-qty select');
        assert(await quantity.isVisible(), 'Mobile cart quantity is inaccessible');
        const wanted = Number(await quantity.inputValue()) + 1;
        const posts = [];
        p.on('request', (request) => {
          if (request.method() === 'POST' && /^\/cart(?:\/(?:change|update))?(?:\.js)?\/?$/.test(new URL(request.url()).pathname)) posts.push(new URL(request.url()).pathname);
        });
        const quantityDocument = await p.evaluate(() => performance.timeOrigin);
        const [reload] = await Promise.all([
          p.waitForNavigation({ waitUntil: 'load', timeout: 90000 }),
          quantity.selectOption(String(wanted)),
        ]);
        assert(reload && reload.ok(), `Mobile cart quantity reload failed: HTTP ${reload && reload.status()}`);
        await settle(p);
        e.quantityPosts = posts;
        assert.equal(posts.length, 1, `Mobile quantity sent ${posts.length} cart POSTs instead of one`);
        assert.equal(posts[0], '/cart', 'Mobile quantity did not submit the V7 cart form');
        assert.equal(new URL(p.url()).pathname, '/cart', 'Mobile quantity left the cart page');
        assert.notEqual(await p.evaluate(() => performance.timeOrigin), quantityDocument, 'Mobile quantity did not reload the cart page');
        assert.equal(await quantity.inputValue(), String(wanted), 'Mobile quantity did not survive the reload');
        const cartResponse = await p.request.get(new URL('/cart.js', p.url()).href);
        assert(cartResponse.ok(), `Mobile cart read failed: HTTP ${cartResponse.status()}`);
        const cart = await cartResponse.json();
        assert(!cart.errors && cart.item_count === wanted && cart.items.some((i) => String(i.variant_id) === card.variant && i.quantity === wanted), 'Mobile cart did not store the incremented quantity');
        e.quantity = wanted;
        e.errors = await p.locator('.cart-v7 .cart-item__error-text, #cart-errors, #CartDrawer-CartErrors').allTextContents();
        assert(e.errors.every((s) => !s.trim()), `Mobile cart errors after quantity change: ${e.errors.join('; ')}`);
        assert(!/There was an error while updating your cart/i.test(await scope.textContent()), 'Generic mobile cart error appeared');
        await p.waitForFunction((n) => Number(document.querySelector('[data-cart-count]')?.textContent) === n, wanted);
        const [removeReload] = await Promise.all([
          p.waitForNavigation({ waitUntil: 'load', timeout: 90000 }),
          item.locator('.cart-v7__item-remove').click(),
        ]);
        assert(removeReload && removeReload.ok(), `Mobile cart removal failed: HTTP ${removeReload && removeReload.status()}`);
        await settle(p);
        assert.equal(new URL(p.url()).pathname, '/cart', 'Mobile removal left the cart page');
        await scope.locator('.cart-v7__empty-title').waitFor({ state: 'visible' });
        assert.equal(await scope.locator('.cart-v7__item').count(), 0, 'Removed item remains in the mobile cart');
        const emptyResponse = await p.request.get(new URL('/cart.js', p.url()).href);
        assert(emptyResponse.ok(), `Empty mobile cart read failed: HTTP ${emptyResponse.status()}`);
        const empty = await emptyResponse.json();
        assert(!empty.errors && empty.item_count === 0 && empty.items.length === 0, 'Mobile cart did not empty after removal');
        await p.waitForFunction(() => document.querySelector('[data-cart-count]')?.textContent.trim() === '0');
        assert((await p.locator('.cart-v7 .cart-item__error-text, #cart-errors, #CartDrawer-CartErrors').allTextContents()).every((s) => !s.trim()), 'Mobile cart errors after removal');
        e.empty = true;
        await snap(p, 'MS6-mobile-cart-empty');
        return;
      }
      await p.locator('[data-ezy-cart]').click();
      const scope = '#CartDrawer';
      const items = '#CartDrawer-CartItems';
      const errors = `${scope} .cart-item__error-text, #CartDrawer-CartErrors`;
      const title = p.locator(`${scope} .cart-item__name`).first();
      await title.waitFor({ state: 'visible' });
      e.title = await title.innerText();
      assert(norm(e.title).includes(norm(card.name)), 'Cart title does not match the selected shade');
      assert.equal(new URL(await title.getAttribute('href'), p.url()).pathname, new URL(card.href, BASE).pathname, 'Cart item links to a different product');
      assert.equal(p.url(), home, 'Desktop cart click navigated away from home');
      assert.equal(await p.evaluate(() => performance.timeOrigin), documentStart, 'Desktop drawer required a reload');
      const subtotal = p.locator(`${scope} .totals__total-value`);
      e.subtotalBefore = (await subtotal.innerText()).trim();
      const quantity = p.locator(`${scope} .cart-quantity-select`).first();
      assert(await quantity.isVisible(), 'Cart quantity is inaccessible');
      const wanted = Number(await quantity.inputValue()) + 1;
      const changePosts = [];
      const countChange = (request) => {
        if (request.method() === 'POST' && /\/cart\/change(?:\.js)?$/.test(new URL(request.url()).pathname)) changePosts.push(request);
      };
      p.on('request', countChange);
      const [changeResponse] = await Promise.all([
        p.waitForResponse((r) => /\/cart\/change(?:\.js)?$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST'),
        quantity.selectOption(String(wanted)),
      ]);
      assert(changeResponse.ok(), `Cart quantity change failed: HTTP ${changeResponse.status()}`);
      const cart = await changeResponse.json();
      assert(!cart.errors && cart.items.some((i) => String(i.variant_id) === card.variant && i.quantity === wanted), 'Cart did not store the incremented quantity');
      await p.waitForFunction(({ selector, items, wanted }) => {
        const quantity = document.querySelector(selector);
        return quantity?.value === String(wanted) && quantity.getAttribute('value') === String(wanted) && !document.querySelector(items)?.classList.contains('cart__items--disabled');
      }, { selector: `${scope} input.quantity__input`, items, wanted });
      await p.waitForTimeout(2500);
      p.off('request', countChange);
      e.quantityPosts = changePosts.length;
      assert.equal(e.quantityPosts, 1, `Drawer quantity sent ${e.quantityPosts} /cart/change POSTs instead of one`);
      assert.equal(await quantity.inputValue(), String(wanted), 'Drawer quantity select did not update');
      e.subtotalAfter = (await subtotal.innerText()).trim();
      assert(e.subtotalBefore && e.subtotalAfter && e.subtotalAfter !== e.subtotalBefore, 'Drawer subtotal did not update after quantity change');
      await p.waitForFunction((n) => Number(document.querySelector('[data-cart-count]')?.textContent) === n, wanted);
      e.quantity = wanted;
      e.errors = await p.locator(errors).allTextContents();
      assert(e.errors.every((s) => !s.trim()), `Cart errors after quantity change: ${e.errors.join('; ')}`);
      assert(!/There was an error while updating your cart/i.test(await p.locator(scope).textContent()), 'Generic cart error appeared');
      await snap(p, screenshot);
      const [removeResponse] = await Promise.all([
        p.waitForResponse((r) => /\/cart\/change(?:\.js)?$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST'),
        p.locator(`${scope} cart-remove-button button`).first().click(),
      ]);
      assert(removeResponse.ok(), `Cart removal failed: HTTP ${removeResponse.status()}`);
      const empty = await removeResponse.json();
      assert(!empty.errors && empty.item_count === 0 && empty.items.length === 0, 'Cart did not empty after removal');
      await p.locator(`${scope} .cart__empty-text`).waitFor({ state: 'visible' });
      await p.waitForFunction(() => document.querySelector('[data-cart-count]')?.textContent.trim() === '0');
      assert.equal(await p.locator(`${scope} .cart-item`).count(), 0, 'Removed item remains in the cart');
      assert((await p.locator(errors).allTextContents()).every((s) => !s.trim()), 'Cart errors after removal');
      e.empty = true;
      await snap(p, 'MS6-desktop-cart-empty');
    }, mobile ? 390 : 1280, mobile ? 844 : 900);
  }

  await run('MS7', 'desktop wiper gallery thumbnails switch slides and back', WIPER, 'MS7a-desktop-wiper-gallery', async (p, e) => {
    const media = p.locator('.ezy-pdp__media');
    const slides = media.locator('.ezy-pdp__slide');
    const thumbs = media.locator('[data-ezy-thumbs] button[data-ezy-goto]');
    e.slides = await slides.count();
    e.thumbnails = await thumbs.count();
    assert(e.slides > 1 && e.thumbnails === e.slides, 'Gallery needs multiple slides and matching thumbnail buttons');
    await photo(p, 0);
    await thumbs.nth(1).click();
    await photo(p, 1);
    e.afterThumbnail = 1;
    await snap(p, 'MS7a-desktop-wiper-gallery');
    await thumbs.nth(0).click();
    await photo(p, 0);
    e.afterBack = 0;
  }, 1280, 900);

  await run('MS8', 'mobile wiper gallery dots work and sticky CTA fits within the viewport', WIPER, 'MS8-mobile-wiper-sticky', async (p, e) => {
    const dots = p.locator('[data-ezy-dots] button[data-ezy-goto]');
    e.slides = await p.locator('.ezy-pdp__slide').count();
    e.dots = await dots.count();
    assert(e.slides > 1 && e.dots === e.slides, 'Mobile gallery needs multiple slides and matching dot buttons');
    for (const dot of await dots.all()) assert(await dot.isVisible(), 'Gallery dot is hidden on mobile');
    await photo(p, 0);
    await dots.nth(1).click();
    await photo(p, 1);
    e.afterDot = 1;
    await snap(p, 'MS7b-mobile-wiper-gallery');
    e.widthAtLoad = await p.evaluate(() => document.documentElement.scrollWidth);
    assert(e.widthAtLoad <= 390, `Horizontal overflow at load: ${e.widthAtLoad}px`);
    await p.locator('[data-ezy-add]').evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().bottom + window.scrollY + 160));
    const sticky = p.locator('.ezy-pdp__sticky[data-ezy-sticky]');
    await sticky.waitFor({ state: 'visible' });
    e.sticky = await sticky.evaluate((el) => {
      const button = el.querySelector('[data-ezy-add-proxy]');
      const bar = el.getBoundingClientRect();
      if (!button) return { missingCTA: true };
      const r = button.getBoundingClientRect();
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      const lines = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.width > 0) lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
      }
      return { scrollY, width: document.documentElement.scrollWidth, bar: { left: bar.left, right: bar.right, top: bar.top, bottom: bar.bottom }, button: { height: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right, clientWidth: button.clientWidth, scrollWidth: button.scrollWidth, clientHeight: button.clientHeight, scrollHeight: button.scrollHeight }, lines };
    });
    const s = e.sticky;
    assert(!s.missingCTA && s.scrollY > 0 && s.width <= 390, 'Sticky CTA is missing or page overflows after scrolling');
    assert(s.bar.top >= 0 && s.bar.bottom <= 844 && s.bar.left >= 0 && s.bar.right <= 390, 'Sticky bar is outside the viewport');
    assert(s.button.height >= 40 && s.button.height <= 56 && s.button.left >= s.bar.left && s.button.right <= s.bar.right && s.button.top >= s.bar.top && s.button.bottom <= s.bar.bottom, 'Sticky CTA is too short, too tall or clipped');
    assert(s.lines.length > 0 && s.lines.every((r) => r.left >= s.button.left - 1 && r.right <= s.button.right + 1 && r.top >= s.button.top - 1 && r.bottom <= s.button.bottom + 1) && s.button.scrollWidth <= s.button.clientWidth + 1 && s.button.scrollHeight <= s.button.clientHeight + 1, 'Sticky CTA text is clipped');
  });
} catch (e) {
  console.error('ERROR', e.message);
  for (const id of GATES) if (!results.some((r) => r.id === id)) gate(id, 'gate could not run', false, e.message);
} finally {
  if (b) {
    try { await b.close(); } catch (e) { gate('ERR', 'browser closed cleanly', false, e.message); }
  }
  const passed = results.filter((r) => r.pass).length;
  fs.writeFileSync(path.join(OUT, 'gates.json'), JSON.stringify({ theme: THEME, at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  console.log(`\n${passed}/${results.length} gates pass\nevidence: ${OUT}`);
  process.exitCode = results.length === GATES.length && passed === results.length && GATES.every((id) => results.some((r) => r.id === id)) ? 0 : 1;
}

async function photo(p, index) {
  await p.waitForFunction((i) => {
    const slides = document.querySelector('[data-ezy-slides]');
    const thumb = document.querySelector(`[data-ezy-thumbs] [data-ezy-goto="${i}"]`);
    const dot = document.querySelector(`[data-ezy-dots] [data-ezy-goto="${i}"]`);
    return slides && slides.clientWidth > 0 && Math.abs(slides.scrollLeft - i * slides.clientWidth) <= 2 && [thumb, dot].every((button) => button?.classList.contains('is-on') && button.getAttribute('aria-current') === 'true');
  }, index, { timeout: 15000 });
}

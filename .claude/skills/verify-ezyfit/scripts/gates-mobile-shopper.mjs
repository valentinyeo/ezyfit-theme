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
      box.check(),
    ]);
    await settle(p);
    e.on = p.url();
    assert.equal(new URL(e.on).searchParams.get('q'), 'Toyota RAV4', 'Filter lost the search query');
    box = await stockBox(p);
    assert(await box.isVisible() && await box.isChecked(), 'In Stock Only disappeared or lost its checked state');
    await snap(p, 'MS3-mobile-search-instock-on');
    await Promise.all([
      p.waitForURL((u) => !u.searchParams.has('filter.v.availability'), { waitUntil: 'load', timeout: 90000 }),
      box.uncheck(),
    ]);
    await settle(p);
    e.off = p.url();
    assert.equal(new URL(e.off).searchParams.get('q'), 'Toyota RAV4', 'Unticking lost the search query');
    box = await stockBox(p);
    assert(await box.isVisible() && !await box.isChecked(), 'In Stock Only did not stay off');
  });

  await run('MS4', 'mobile native car picker populates make/model/year and navigates', SEARCH, 'MS4-mobile-search-picker', async (p, e) => {
    await p.locator('#toolbar-picker-toggle').click();
    // Let query preselection finish before making a fresh selection.
    await populated(p, '#srch-ymm-year');
    const makes = await populated(p, '#srch-ymm-make');
    e.make = makes.find((m) => m === 'Toyota');
    assert(e.make, 'Toyota is missing from the Make select');
    await p.locator('#srch-ymm-make').selectOption('');
    await p.locator('#srch-ymm-make').selectOption(e.make);
    const models = await populated(p, '#srch-ymm-model');
    e.models = models.length;
    e.model = models.find((m) => norm(m) === 'rav4');
    assert(e.model, 'RAV4 is missing from the Model select');
    await p.locator('#srch-ymm-model').selectOption(e.model);
    const years = await populated(p, '#srch-ymm-year');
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
    const filteredSearch = u.pathname === '/search' && norm(u.searchParams.get('q') || '') === car && u.searchParams.get('preview_theme_id') === THEME && await p.locator('.ezy-coll__item').count() > 0;
    assert(['easy-fit-store1.myshopify.com', 'clickshades.com.au', 'www.clickshades.com.au'].includes(u.hostname) && (productOrCollection || filteredSearch), 'Picker did not reach a matching product/collection or preview-filtered search');
  });

  await run('MS5', 'mobile shade collection picker and Sort / Filter dialog work', '/collections/car-window-shades', 'MS5-mobile-shade-sort', async (p, e) => {
    await p.locator('#toolbar-picker-toggle').click();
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

  await run('MS6', 'mobile Sun Shades finder, real add, drawer quantity and remove', '/', 'MS6b-mobile-cart-drawer', async (p, e) => {
    // The finder lives in ezy-hero.liquid; homepage adds live in ezy-shade-picks.liquid.
    await p.locator('.ezy-finder__mode').filter({ has: p.locator('input[value="shades"]') }).click();
    assert(await p.locator('[data-ezy-finder-type][value="shades"]').isChecked(), 'Sun Shades mode did not activate');
    await p.locator('[data-ezy-dd="make"] .ezy-dd__btn').click();
    e.makes = await p.locator('[data-ezy-dd="make"] [role="option"]').allTextContents();
    assert(e.makes.includes('Tesla') && e.makes.includes('Toyota') && !e.makes.includes('BMW'), 'Shade makes must include Tesla/Toyota and exclude empty BMW');
    const cards = await p.locator('#ezy-shade-picks .ezy-pick:has(button[data-pick-add]:not([disabled]):not([aria-disabled="true"]))').evaluateAll((items) => items.map((item) => ({
      name: item.querySelector('.ezy-pick__name').textContent.trim(),
      variant: item.querySelector('[data-pick-add]').dataset.pickAdd,
      href: item.querySelector('.ezy-pick__link').getAttribute('href'),
    })));
    cards.sort((a, b) => Number(/toyota.*rav\s*4/i.test(b.name)) - Number(/toyota.*rav\s*4/i.test(a.name)));
    const card = cards.find((c) => e.makes.some((m) => norm(c.name).startsWith(norm(m))) && /shade/i.test(c.href));
    assert(card, 'No available single-variant shade card matches the finder makes');
    e.card = card;
    e.make = e.makes.find((m) => norm(card.name).startsWith(norm(m)));
    await p.locator('[data-ezy-dd="make"]').getByRole('option', { name: e.make, exact: true }).click();
    const modelDD = p.locator('[data-ezy-dd="model"]');
    const models = await modelDD.getByRole('option', { includeHidden: true }).allTextContents();
    e.model = models.filter((m) => norm(card.name).startsWith(norm(e.make + m))).sort((a, b) => b.length - a.length)[0];
    assert(e.model, 'Available shade card has no matching finder model');
    await modelDD.locator('.ezy-dd__btn').click();
    await modelDD.getByRole('option', { name: e.model, exact: true }).click();
    const yearDD = p.locator('[data-ezy-dd="year"]');
    const years = await yearDD.getByRole('option', { includeHidden: true }).allTextContents();
    e.year = years.find((y) => (y.match(/\d{4}/g) || []).length > 0 && (y.match(/\d{4}/g) || []).every((n) => card.name.includes(n)));
    assert(e.year, 'Available shade card has no matching finder year');
    await yearDD.locator('.ezy-dd__btn').click();
    await yearDD.getByRole('option', { name: e.year, exact: true }).click();
    await snap(p, 'MS6a-mobile-home-shades');
    const add = p.locator(`[data-pick-add="${card.variant}"]`);
    const [response] = await Promise.all([
      p.waitForResponse((r) => new URL(r.url()).pathname === '/cart/add.js' && r.request().method() === 'POST'),
      add.click(),
    ]);
    assert(response.ok(), `Real cart add failed: HTTP ${response.status()}`);
    const addedCart = await response.json();
    assert(!addedCart.errors && addedCart.items?.some((i) => String(i.variant_id || i.id) === card.variant), 'Add response does not contain the selected shade');
    await p.waitForFunction(() => Number(document.querySelector('[data-cart-count]')?.textContent) >= 1 && document.querySelector('#CartDrawer .cart-item__name')?.textContent.trim(), null, { timeout: 45000 });
    e.count = Number(await p.locator('[data-cart-count]').first().innerText());
    e.drawerTitle = await p.locator('#CartDrawer .cart-item__name').first().textContent();
    assert(norm(e.drawerTitle).includes(norm(e.make + e.model)), 'Drawer title does not match the selected shade');
    if (!await p.locator('#CartDrawer .cart-quantity-select').first().isVisible()) {
      await p.locator('[data-ezy-cart]').click();
      await settle(p);
    }
    // Do not force hidden controls or resize to desktop to make a mobile drawer gate pass.
    const quantity = p.locator('#CartDrawer .cart-quantity-select').first();
    assert(await quantity.isVisible(), `Mobile drawer quantity is inaccessible; cart link reached ${p.url()}`);
    await snap(p, 'MS6b-mobile-cart-drawer-added');
    const before = Number(await quantity.inputValue());
    const wanted = before + 1;
    const [changeResponse] = await Promise.all([
      p.waitForResponse((r) => /\/cart\/change(?:\.js)?$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST'),
      quantity.selectOption(String(wanted)),
    ]);
    assert(changeResponse.ok(), `Cart quantity change failed: HTTP ${changeResponse.status()}`);
    const cart = await changeResponse.json();
    assert(!cart.errors && cart.items.some((i) => String(i.variant_id) === card.variant && i.quantity === wanted), 'Cart did not store the incremented quantity');
    await p.waitForFunction((n) => document.querySelector('#CartDrawer .cart-quantity-select')?.value === String(n) && !document.querySelector('#CartDrawer-CartItems')?.classList.contains('cart__items--disabled'), wanted);
    e.quantity = wanted;
    e.errors = await p.locator('#CartDrawer .cart-item__error-text, #CartDrawer-CartErrors').allTextContents();
    assert(e.errors.every((s) => !s.trim()), `Cart errors after quantity change: ${e.errors.join('; ')}`);
    assert(!/There was an error while updating your cart/i.test(await p.locator('#CartDrawer').textContent()), 'Generic cart error appeared');
    await snap(p, 'MS6b-mobile-cart-drawer');
    const [removeResponse] = await Promise.all([
      p.waitForResponse((r) => /\/cart\/change(?:\.js)?$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST'),
      p.locator('#CartDrawer cart-remove-button button').first().click(),
    ]);
    assert(removeResponse.ok(), `Cart removal failed: HTTP ${removeResponse.status()}`);
    const empty = await removeResponse.json();
    assert(!empty.errors && empty.item_count === 0 && empty.items.length === 0, 'Cart did not empty after removal');
    await p.locator('#CartDrawer .cart__empty-text').waitFor({ state: 'visible' });
    await p.waitForFunction(() => document.querySelector('[data-cart-count]')?.textContent.trim() === '0');
    assert.equal(await p.locator('#CartDrawer .cart-item').count(), 0, 'Removed item remains in the drawer');
    assert((await p.locator('#CartDrawer .cart-item__error-text, #CartDrawer-CartErrors').allTextContents()).every((s) => !s.trim()), 'Cart errors after removal');
    e.empty = true;
    await snap(p, 'MS6-mobile-cart-empty');
  });

  await run('MS7', 'desktop wiper gallery thumbnails, Next arrow and dots switch slides', WIPER, 'MS7-desktop-wiper-gallery', async (p, e) => {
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
    const failures = [];
    // The current markup has no Next arrow and hides dots on desktop. Record those as failures, not skips.
    const next = media.getByRole('button', { name: /^next(?:\s+(?:photo|image|slide))?$/i });
    if (await next.count() === 1 && await next.isVisible()) {
      await next.click();
      await photo(p, 2 % e.slides);
      e.afterNext = 2 % e.slides;
    } else {
      failures.push('No visible, accessible Next arrow in the desktop gallery');
    }
    const dotIndex = ((e.afterNext ?? e.afterThumbnail) + 1) % e.slides;
    const dot = media.locator(`[data-ezy-dots] button[data-ezy-goto="${dotIndex}"]`);
    if (await dot.isVisible()) {
      await dot.click();
      await photo(p, dotIndex);
      e.afterDot = dotIndex;
    } else {
      failures.push('Photo dots are not visible/clickable at 1280x900');
    }
    e.failures = failures;
    assert.equal(failures.length, 0, failures.join('; '));
  }, 1280, 900);

  await run('MS8', 'mobile wiper sticky CTA is visible, single-row and within the viewport', WIPER, 'MS8-mobile-wiper-sticky', async (p, e) => {
    e.widthAtLoad = await p.evaluate(() => document.documentElement.scrollWidth);
    assert(e.widthAtLoad <= 391, `Horizontal overflow at load: ${e.widthAtLoad}px`);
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
        for (const rect of range.getClientRects()) if (rect.width > 0) lines.push({ top: rect.top, bottom: rect.bottom });
      }
      return { scrollY, width: document.documentElement.scrollWidth, bar: { left: bar.left, right: bar.right, top: bar.top, bottom: bar.bottom }, button: { height: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right }, lineTops: lines.map((r) => r.top), textHeight: lines.length ? Math.max(...lines.map((r) => r.bottom)) - Math.min(...lines.map((r) => r.top)) : 0, lineHeight: parseFloat(getComputedStyle(button).lineHeight), viewport: innerHeight };
    });
    const s = e.sticky;
    assert(!s.missingCTA && s.scrollY > 0 && s.width <= 391, 'Sticky CTA is missing or page overflows after scrolling');
    assert(s.bar.top >= 0 && s.bar.bottom <= s.viewport + 1 && s.bar.left >= 0 && s.bar.right <= 391, 'Sticky bar is outside the viewport');
    assert(s.button.height > 0 && s.button.height <= 56 && s.button.left >= 0 && s.button.right <= 391 && s.button.top >= s.bar.top && s.button.bottom <= s.bar.bottom, 'Sticky CTA is too tall or clipped');
    assert(s.lineTops.length > 0 && Math.max(...s.lineTops) - Math.min(...s.lineTops) <= 2 && s.textHeight <= s.lineHeight + 2, 'Sticky CTA text wraps onto multiple rows');
  });
} catch (e) {
  console.error('ERROR', e.message);
  for (let n = 0; n <= 8; n++) if (!results.some((r) => r.id === `MS${n}`)) gate(`MS${n}`, 'gate could not run', false, e.message);
} finally {
  if (b) {
    try { await b.close(); } catch (e) { gate('ERR', 'browser closed cleanly', false, e.message); }
  }
  const passed = results.filter((r) => r.pass).length;
  fs.writeFileSync(path.join(OUT, 'gates.json'), JSON.stringify({ theme: THEME, at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  console.log(`\n${passed}/${results.length} gates pass\nevidence: ${OUT}`);
  process.exitCode = results.length === 9 && passed === results.length ? 0 : 1;
}

async function photo(p, index) {
  await p.waitForFunction((i) => {
    const slides = document.querySelector('[data-ezy-slides]');
    const thumb = document.querySelector(`[data-ezy-thumbs] [data-ezy-goto="${i}"]`);
    return slides && slides.clientWidth > 0 && Math.abs(slides.scrollLeft - i * slides.clientWidth) <= 2 && thumb?.classList.contains('is-on') && thumb.getAttribute('aria-current') === 'true';
  }, index, { timeout: 15000 });
}

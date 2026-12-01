// Cart gates for the EZYFIT draft theme (MACL-49). Each gate prints PASS or FAIL with evidence.
// Usage: node .claude/skills/verify-ezyfit/scripts/gates-cart.mjs [themeId]
// C1 phone /cart: Checkout bar pinned to the screen bottom and never covers Shipping or Total.
// C2 phone /cart: changing the quantity dropdown posts the cart form once.
// C3 desktop drawer: changing the quantity dropdown sends one /cart/change and shows no error.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const THEME = process.argv[2] || '158148984988';
const BASE = 'https://easy-fit-store1.myshopify.com';
const pv = (p) => `${BASE}${p}${p.includes('?') ? '&' : '?'}preview_theme_id=${THEME}`;
const results = [];
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const OUT = path.join(ROOT, '_preview/evidence', 'cart-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(OUT, { recursive: true });
const snap = async (p, name) => { try { await p.screenshot({ path: path.join(OUT, name + '.png') }); } catch (e) {} };
const gate = (id, name, pass, evidence) => { results.push({ id, name, pass, evidence }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  | ${evidence}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isPost = (r, paths) => r.method() === 'POST' && paths.includes(new URL(r.url()).pathname);

const b = await chromium.launch(process.env.PW_EXEC ? { executablePath: process.env.PW_EXEC } : {});

// Fresh session with one in-stock item at quantity 1 that also allows quantity 2,
// so a stock limit can never be mistaken for the duplicate-request error.
async function sessionWithItem(w, h) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  await p.goto(pv('/'), { waitUntil: 'load', timeout: 90000 });
  const variants = await p.$$eval('[data-pick-add]:not([disabled]):not([aria-disabled="true"])', (els) => [...new Set(els.map((e) => e.dataset.pickAdd))]);
  for (const id of variants) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await p.evaluate(async (id) => {
        const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
        const add = await post('/cart/add.js', { items: [{ id: Number(id), quantity: 2 }] });
        if (add.status === 429) return 'throttled';
        if (!add.ok) return 'no-stock';
        const change = await post('/cart/change.js', { id: String(id), quantity: 1 });
        return change.ok ? 'ok' : 'throttled';
      }, id);
      if (res === 'ok') return { ctx, p, variant: id };
      if (res === 'no-stock') break;
      await sleep(5000);
    }
  }
  throw new Error(`No homepage pick allows quantity 2 (tried ${variants.length})`);
}

async function run(id, name, w, h, fn) {
  let ctx;
  try {
    const s = await sessionWithItem(w, h);
    ctx = s.ctx;
    gate(id, name, ...(await fn(s)));
  } catch (e) {
    gate(id, name, false, `error: ${e.message.split('\n')[0]}`);
  } finally {
    if (ctx) await ctx.close();
    await sleep(1500);
  }
}

try {
  await run('C1', 'phone /cart: Checkout bar pinned and clear of Shipping and Total', 390, 844, async ({ p }) => {
    await p.goto(pv('/cart'), { waitUntil: 'load', timeout: 90000 });
    await p.locator('.cart-v7__footer').waitFor({ state: 'visible' });
    await p.waitForTimeout(2500); // upsell carousel loads after the page
    const rect = (sel) => p.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }, sel);
    const vh = await p.evaluate(() => innerHeight);
    const atLoad = await rect('.cart-v7__footer');
    await snap(p, 'C1a-phone-cart-top');
    await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForTimeout(500);
    const footer = await rect('.cart-v7__footer');
    const shipping = await rect('.cart-v7__shipping');
    const total = await rect('.cart-v7__total');
    await snap(p, 'C1b-phone-cart-bottom');
    const pinned = Math.abs(atLoad.bottom - vh) <= 2;
    const clear = shipping.bottom <= footer.top && total.bottom <= footer.top && total.top >= 0;
    return [pinned && clear, `viewport=${vh} footerAtLoad.bottom=${atLoad.bottom} scrolled: shipping.bottom=${shipping.bottom} total.bottom=${total.bottom} footer.top=${footer.top}`];
  });

  await run('C2', 'phone /cart: quantity dropdown posts the cart once', 390, 844, async ({ p }) => {
    await p.goto(pv('/cart'), { waitUntil: 'load', timeout: 90000 });
    let posts = 0;
    p.on('request', (r) => { if (isPost(r, ['/cart', '/cart/update'])) posts++; });
    await Promise.all([
      p.waitForNavigation({ waitUntil: 'load', timeout: 90000 }),
      p.locator('.cart-v7__item-qty select').first().selectOption('2'),
    ]);
    await p.waitForTimeout(1500);
    const qty = await p.evaluate(async () => (await (await fetch('/cart.js')).json()).items[0]?.quantity);
    const shown = await p.locator('.cart-v7__item-qty select').first().inputValue();
    return [posts === 1 && qty === 2 && shown === '2', `cart form POSTs=${posts} cart quantity=${qty} dropdown shows=${shown}`];
  });

  await run('C3', 'desktop drawer: quantity dropdown sends one /cart/change, no error', 1280, 900, async ({ p }) => {
    await p.goto(pv('/'), { waitUntil: 'load', timeout: 90000 });
    await p.locator('[data-ezy-cart]').first().click();
    const select = p.locator('#CartDrawer .cart-quantity-select').first();
    await select.waitFor({ state: 'visible', timeout: 30000 });
    let changes = 0;
    p.on('request', (r) => { if (isPost(r, ['/cart/change', '/cart/change.js'])) changes++; });
    const [res] = await Promise.all([
      p.waitForResponse((r) => isPost(r.request(), ['/cart/change', '/cart/change.js'])),
      select.selectOption('2'),
    ]);
    const body = await res.json();
    await p.waitForTimeout(1500); // longer than the 300 ms change debounce
    const errors = (await p.locator('#CartDrawer .cart-item__error-text, #CartDrawer-CartErrors').allTextContents()).map((s) => s.trim()).filter(Boolean);
    const shown = await p.locator('#CartDrawer .cart-quantity-select').first().inputValue();
    await snap(p, 'C3-desktop-drawer-after-change');
    return [changes === 1 && body.items?.[0]?.quantity === 2 && errors.length === 0 && shown === '2',
      `/cart/change requests=${changes} stored quantity=${body.items?.[0]?.quantity} dropdown shows=${shown} errors=${JSON.stringify(errors)}`];
  });
} finally {
  await b.close();
  fs.writeFileSync(path.join(OUT, 'gates-cart.json'), JSON.stringify(results, null, 2));
  const passed = results.filter((r) => r.pass).length;
  console.log(`${passed}/${results.length} gates pass`);
  if (passed !== results.length || results.length !== 3) process.exitCode = 1;
}

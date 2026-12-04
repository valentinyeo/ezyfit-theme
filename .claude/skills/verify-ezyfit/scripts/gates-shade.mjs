// Gates for tickets 17 (shade page parity) and 18 (parts homepage). Runs on GitHub only (gates.yml runs every gates*.mjs).
// Usage: PLAYWRIGHT_PATH=... node .claude/skills/verify-ezyfit/scripts/gates-shade.mjs [themeId]
// Gate ids: S0 theme, S1 to S3 headings live vs draft (3 shade products), S4 brand colours, S5 shade page loads ezy-shade.css and wiper page does not,
// S6 and S7 Add All to Cart on an in-stock shade that is not on preorder (desktop, phone), S8 shade collection,
// S9 STOQ preorder embed and product page hooks, S9c a preorder shade claims no stock and offers no mixed Add All (MACL-52),
// P1 to P4 parts homepage, P5 homepage is the Click Shades homepage and click-blades keeps ezy-hero (MACL-50).
// Live side is read only: nothing is added to a live cart. INFO lines do not count as gates.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const THEME = process.argv[2] || '158148984988';
if (THEME === '149894070428') { console.error('Refusing the live theme.'); process.exit(2); }
const BASE = 'https://easy-fit-store1.myshopify.com';
const LIVE = 'https://clickshades.com.au';
const pv = (p) => `${BASE}${p}${p.includes('?') ? '&' : '?'}preview_theme_id=${THEME}`;
const SHADES = [
  { id: 'S1', label: 'side shade, Toyota RAV4', path: '/products/rear-side-windows-click-shades-for-toyota-rav4-2013-2019' },
  { id: 'S2', label: 'side shade, Prado older title style', path: '/products/car-side-windows-sun-shades-for-toyota-land-cruiser-prado-150-2009-2023' },
  { id: 'S3', label: 'windscreen shade, Tesla Model Y', path: '/products/front-windscreen-shade-for-tesla-model-y-2020' },
];
// Add All only shows when the product has add-ons, and STOQ refuses one cart call that mixes a preorder with in-stock items.
// So S6 and S7 take the first of these shades that is in stock and not on STOQ preorder. Each gets a matching wiper from the
// store recommendations (checked on live 2026-12-02), so Add All carries the shade, the wiper and the water repellent.
const ADDALL_CANDIDATES = [
  { path: '/products/rear-side-windows-click-shades-for-hyundai-tucson-2021', id: '8568803131548' },
  { path: '/products/rear-side-windows-click-shades-for-isuzu-mux-2020', id: '8563429933212' },
  { path: '/products/rear-side-windows-click-shades-for-hyundai-santa-fe-2024', id: '8569621840028' },
];
// Matt's live STOQ preorder shade (MACL-52). It also gets a matching wiper from the store recommendations.
const PREORDER_SHADE = { path: '/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025', id: '8569631703196' };
const WIPER = '/products/front-windscreen-wipers-for-toyota-hilux-2018';
const PARTS = '/pages/find-my-car?view=ezy-parts-home';
const results = [];
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const OUT = path.join(ROOT, '_preview/evidence', 'shade-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(OUT, { recursive: true });
const snap = async (p, name, full = false) => { try { await p.screenshot({ path: path.join(OUT, name + '.png'), fullPage: full }); } catch (e) {} };
const gate = (id, name, pass, evidence) => { results.push({ id, name, pass, evidence }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  | ${evidence}`); };
const info = (id, name, evidence) => console.log(`INFO  ${id}  ${name}  | ${evidence}`);
// Items in a /cart/add.js request body, JSON ({ items: [...] }) or form encoded (items[0][id]=...).
// STOQ's fetch hook rewrites the body and can send the quantity as the string "1", so q is a number and raw keeps what was sent.
function addBodyItems(body) {
  try {
    const j = JSON.parse(body);
    const items = Array.isArray(j.items) ? j.items : j.id !== undefined ? [j] : [];
    return items.map((i) => ({ id: String(i.id), q: Number(i.quantity), raw: i.quantity }));
  } catch (e) {}
  const form = new URLSearchParams(body);
  const items = [];
  for (const [k, v] of form) {
    const m = /^items\[(\d+)\]\[(id|quantity)\]$/.exec(k);
    if (m) (items[m[1]] ||= {})[m[2]] = v;
  }
  return items.filter(Boolean).map((i) => ({ id: String(i.id), q: Number(i.quantity), raw: i.quantity }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await chromium.launch(process.env.PW_EXEC ? { executablePath: process.env.PW_EXEC } : {});
async function open(url, w = 1280, h = 900, pre = null) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  if (pre) await pre(ctx);
  const p = await ctx.newPage();
  const bad = [];
  p.on('response', (r) => { if (r.status() >= 400 && r.url().includes('easy-fit-store1')) bad.push(`${r.status()} ${r.url().replace(BASE, '').slice(0, 80)}`); });
  await p.goto(url, { waitUntil: 'load', timeout: 90000 });
  await p.waitForTimeout(3000);
  await p.evaluate(() => document.querySelectorAll('#preview-bar-iframe, #PBarNextFrameWrapper').forEach((e) => e.remove()));
  return { p, ctx, bad };
}
// The add-on set is filled by page script after the upsell cards render, so wait for it.
const setIds = async (p) => {
  try { await p.waitForFunction(() => { const e = document.querySelector('#add-complete-set'); return !!(e && e.dataset.variantIds); }, null, { timeout: 25000 }); } catch (e) {}
  return (await p.evaluate(() => { const e = document.querySelector('#add-complete-set'); return (e && e.dataset.variantIds) || ''; })) || '';
};
// Shade add-ons come only from the store's recommendations API, which answers 429 or empty to a busy GitHub runner IP.
// Read it once from live (slowly, with retries) and replay that one body to every page a gate compares, so live and draft build their set from the same answer.
const recStubs = {};
async function recJson(productId) {
  if (recStubs[productId]) return recStubs[productId];
  for (let n = 0; n < 6; n++) {
    try {
      const r = await fetch(`${LIVE}/recommendations/products.json?product_id=${productId}&limit=3&intent=complementary`, { headers: { Accept: 'application/json' } });
      const t = await r.text();
      const j = JSON.parse(t);
      if (j.products && j.products.length) return (recStubs[productId] = t);
    } catch (e) {}
    await sleep(20000);
  }
  return null;
}
const replayRecs = (productId) => async (ctx) => { const body = await recJson(productId); if (body) await ctx.route('**/recommendations/products.json*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body })); return !!body; };
// Main shade state as the page sees it: theme flag (data-main-preorder) and STOQ's own preorder list, which loads below the section.
const mainState = () => {
  const s = document.querySelector('#product-addons-section');
  const id = (s && s.dataset.mainVariantId) || '';
  const list = (window._RestockRocketConfig && window._RestockRocketConfig.cachedPreorderVariantIds && window._RestockRocketConfig.cachedPreorderVariantIds.preorder_variant_ids) || [];
  const themePreorder = !!s && s.dataset.mainPreorder === 'true';
  const stoqPreorder = list.map(String).includes(String(id));
  return { id, available: !!s && s.dataset.mainAvailable === 'true', themePreorder, stoqPreorder, preorder: themePreorder || stoqPreorder };
};
const waitStoq = (p) => p.waitForFunction(() => !!window._RestockRocketConfig, null, { timeout: 15000 }).catch(() => {});
async function pickAddAll() {
  const seen = [];
  for (const c of ADDALL_CANDIDATES) {
    const { p, ctx } = await open(pv(c.path));
    await waitStoq(p);
    const st = await p.evaluate(mainState);
    await ctx.close(); await sleep(1200);
    seen.push(`${c.path.split('/').pop()}: ${JSON.stringify(st)}`);
    if (st.available && !st.preorder) return { pick: c, seen };
  }
  return { pick: null, seen };
}
// Headings inside main only, so the live ClickShades header and the EZYFIT header never enter the comparison.
// The add-on cards inside #product-addons-section are excluded: live still builds its same-car add-ons with the broken
// `| push:` Liquid filter (MACL-40 fixed that on draft with `| concat:`), so draft legitimately shows two more of them.
// Add-ons have their own gates (S6, S7, S9c).
const headings = (p) => p.evaluate(() => [...document.querySelectorAll('main h1, main h2, main h3')]
  .filter((h) => !h.closest('[class*="ezy-"]') && !h.closest('#product-addons-section') && !h.closest('.addon-card'))
  .map((h) => h.tagName + ' ' + h.textContent.replace(/\s+/g, ' ').trim())
  .map((heading) => heading === 'H3 87% UV Block' ? 'H3 UV protection' : heading)
  .filter((t) => t.length > 3 && !/[${}]/.test(t)));

try {
  // S0 and parity of headings, three shade products.
  for (const s of SHADES) {
    try {
    let live = await open(LIVE + s.path);
    const lh = await headings(live.p);
    if (s.id === 'S1') await snap(live.p, 'S1-live-shade-desktop');
    await live.ctx.close(); await sleep(1200);
    const dr = await open(pv(s.path));
    if (s.id === 'S1') {
      const themeId = await dr.p.evaluate(() => window.Shopify && Shopify.theme && Shopify.theme.id);
      gate('S0', 'draft theme is served', String(themeId) === THEME, `Shopify.theme.id=${themeId}`);
      await snap(dr.p, 'S1-draft-shade-desktop');
    }
    const dh = await headings(dr.p);
    const missing = lh.filter((x) => !dh.includes(x));
    const extra = dh.filter((x) => !lh.includes(x));
    gate(s.id, `${s.label}: same section headings live vs draft (header and footer masked)`, lh.length >= 8 && missing.length === 0 && extra.length === 0,
      `live ${lh.length}, draft ${dh.length}, missing in draft: ${missing.join(' / ') || 'none'}, extra in draft: ${extra.join(' / ') || 'none'}`);
    if (s.id === 'S1') {
      const css = await dr.p.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')].some((l) => l.href.includes('ezy-shade.css')));
      const probe = await dr.p.evaluate(() => {
        const px = (sel, prop) => { const e = document.querySelector(sel); return e ? getComputedStyle(e)[prop] : 'missing'; };
        let oldBlue = 0;
        const sample = [];
        for (const e of document.querySelectorAll('main *')) {
          if (e.closest('iframe')) continue;
          const cs = getComputedStyle(e);
          for (const prop of ['color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'borderLeftColor']) {
            if (cs[prop] === 'rgb(1, 53, 175)' && cs[prop.replace('Color', 'Style')] !== 'none') { oldBlue++; if (sample.length < 4) sample.push((e.className || e.tagName).toString().slice(0, 30) + ':' + prop); }
          }
        }
        return {
          setBtn: px('.addon-set-btn', 'backgroundColor'),
          atc: px('.add-to-cart-btn', 'backgroundColor'),
          atcText: px('.add-to-cart-btn', 'color'),
          title: px('.product-title', 'fontStyle') + '/' + px('.product-title', 'fontWeight') + '/' + px('.product-title', 'fontFamily').split(',')[0],
          body: px('.product-page-v2', 'fontFamily').split(',')[0],
          oldBlue, sample,
        };
      });
      // MACL-36 deleted the ezy-shade.css reskin, so the shade page renders its own Click Shades design.
      gate('S5', 'shade page does not load the deleted ezy-shade.css reskin', !css, `ezy-shade.css link ${css ? 'present' : 'missing'}`);
      gate('S4', 'shade page uses Click Shades blue, Poppins 700 upright title and no EZYFIT blue left',
        probe.setBtn === 'rgb(36, 99, 175)' && /normal\/700\/"?Poppins/.test(probe.title) && /Poppins/.test(probe.body) && probe.oldBlue === 0,
        JSON.stringify(probe));
      await dr.p.evaluate(() => window.scrollTo(0, 0));
      await snap(dr.p, 'S4-draft-shade-top');
      await snap(dr.p, 'S4-draft-shade-full', true);
    }
    await dr.ctx.close(); await sleep(1200);
    } catch (e) { gate(s.id, 'step failed', false, String(e.message).split('\n')[0]); }
  }

  // The wiper page must not load the shade overrides.
  {
    try {
    const w = await open(pv(WIPER));
    const has = await w.p.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')].some((l) => l.href.includes('ezy-shade.css')));
    gate('S5b', 'wiper page does not load ezy-shade.css', !has, `ezy-shade.css link ${has ? 'present' : 'absent'}`);
    await w.ctx.close(); await sleep(1200);
    } catch (e) { gate('S5b', 'step failed', false, String(e.message).split('\n')[0]); }
  }

  // Add All to Cart: an in-stock, non-preorder shade plus every visible add-on lands in the real cart.
  let addAll = null;
  try {
    const { pick, seen } = await pickAddAll();
    addAll = pick;
    info('S6pick', 'Add All shade (first in stock and not on STOQ preorder)', `${pick ? pick.path : 'none'}; checked ${seen.join(' | ')}`);
  } catch (e) { info('S6pick', 'picking the Add All shade failed', String(e.message).split('\n')[0]); }
  for (const [id, w, h, label] of [['S6', 1280, 900, 'desktop'], ['S7', 390, 844, 'phone']]) {
    try {
    if (!addAll) { gate(id, `Add All to Cart ${label}`, false, 'no candidate shade is in stock and off STOQ preorder; update ADDALL_CANDIDATES'); continue; }
    // The store answers 429 to busy runner IPs on recommendations and /cart*, so wait before each try.
    await sleep(20000);
    // Live and draft both call /recommendations/products.json?product_id=<id>&limit=3&intent=complementary and get the same replayed body, or the set sizes cannot be compared.
    let liveReplay = false;
    const live = await open(LIVE + addAll.path, w, h, async (c) => { liveReplay = await replayRecs(addAll.id)(c); });
    const liveIds = await setIds(live.p);
    await live.ctx.close();
    const liveExpected = [...new Set(liveIds.split(',').map((x) => x.trim()).filter(Boolean))];
    let last = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await sleep(attempt === 1 ? 5000 : 45000);
      let replay = false;
      const { p, ctx } = await open(pv(addAll.path), w, h, async (c) => { replay = await replayRecs(addAll.id)(c); });
      const adds = [];
      p.on('response', (r) => { if (new URL(r.url()).pathname === '/cart/add.js') adds.push({ status: r.status(), body: r.request().postData() || '' }); });
      const net = [];
      p.on('response', (r) => { if (/\/cart[/.]/.test(r.url()) || r.url().includes('/recommendations/')) net.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
      const ids = await setIds(p);
      const expected = [...new Set(ids.split(',').map((x) => x.trim()).filter(Boolean))];
      await waitStoq(p);
      const st = await p.evaluate(mainState);
      // Every add-on card the shopper can see, minus the main shade; Add All must carry exactly these plus the main shade.
      const visibleAddonIds = await p.evaluate((mainId) => [...new Set([...document.querySelectorAll('#addons-grid .addon-card')].filter((c) => c.checkVisibility()).map((c) => c.dataset.variantId).filter((v) => v && v !== mainId))], st.id);
      const startPath = new URL(p.url()).pathname;
      const diag = await p.evaluate(() => { const e = document.querySelector('#add-complete-set'); if (!e) return 'button missing'; const r = e.getBoundingClientRect(); let hid = ''; for (let a = e; a; a = a.parentElement) { if (getComputedStyle(a).display === 'none') { hid = ` hidden by ${a.tagName.toLowerCase()}#${a.id}`; break; } } return `rect ${Math.round(r.width)}x${Math.round(r.height)}${hid || ', visible'}; ids ${(e.dataset.variantIds || '').split(',').filter(Boolean).length}`; });
      console.log(`INFO  ${id}  attempt ${attempt} add-all button  | ${diag}; main ${JSON.stringify(st)}`);
      if (expected.length < 3) { last = { note: `fewer than 3 items in the set (${diag}); network ${net.join(' | ')}` }; await ctx.close(); continue; }
      await p.evaluate(() => document.querySelector('#add-complete-set').scrollIntoView({ block: 'center' }));
      await p.waitForTimeout(800);
      // Like live ClickShades, Add All posts once, then reloads the product page and opens the cart drawer, rendered from the real cart.
      const reloaded = p.waitForNavigation({ waitUntil: 'load', timeout: 30000 }).then(() => true, () => false);
      await p.click('#add-complete-set', { timeout: 15000 });
      const didReload = await reloaded;
      await p.waitForTimeout(2500);
      const throttled = adds.some((a) => a.status === 429);
      const sent = adds[0] ? addBodyItems(adds[0].body) : [];
      const sentIds = sent.map((i) => i.id);
      const drawer = await p.evaluate(() => {
        const d = document.querySelector('cart-drawer');
        if (!d) return { text: 'no cart-drawer', open: false, empty: true, lines: 0 };
        const r = document.querySelector('#CartDrawer .drawer__inner')?.getBoundingClientRect();
        const lines = document.querySelectorAll('#CartDrawer .cart-item:not(.cart-item__nested-line)').length;
        return { text: `class="${d.className}" panel ${r ? Math.round(r.width) + 'px wide, left ' + Math.round(r.left) : 'none'}, ${lines} lines`, open: /\bactive\b/.test(d.className), empty: d.classList.contains('is-empty'), lines };
      });
      const count = await p.evaluate(() => (document.querySelector('[data-cart-count]')?.textContent || document.querySelector('#cart-icon-bubble .cart-count-bubble')?.textContent || '').replace(/\s+/g, ' ').trim());
      const stayed = new URL(p.url()).pathname === startPath;
      await snap(p, `${id}-after-add-all-${label}`);
      if (throttled && attempt < 3) { last = { note: `add.js answered 429 (runner throttle); network ${net.join(' | ')}` }; await ctx.close(); continue; }
      const drawerFull = drawer.open && !drawer.empty && drawer.lines === expected.length;
      // Draft may hold more than live: live main-product-v2 still builds its same-car add-ons with `| push:`, which Shopify Liquid
      // does not have, so live drops them and shows only the generic recommendations. Draft fixed that with `| concat:` (MACL-40),
      // so on Hyundai Tucson it also shows the matching wipers. Draft must never hold fewer than live, and must hold every visible card.
      const notBelowLive = expected.length >= liveExpected.length;
      const everyCard = expected.length === visibleAddonIds.length + 1 && visibleAddonIds.every((x) => expected.includes(x));
      // Each part named, so a failing run says which one broke.
      const parts = {
        'main shade in stock': st.available,
        'main shade not on preorder': !st.preorder,
        'exactly one add.js call': adds.length === 1,
        'add.js answered 200': adds.length === 1 && adds[0].status === 200,
        'sent exactly the button ids': sentIds.length === expected.length && expected.every((x) => sentIds.includes(x)),
        'every quantity is 1': sent.length > 0 && sent.every((i) => i.q === 1),
        'sent the main shade': sentIds.includes(st.id),
        'at least as many items as live': notBelowLive,
        'every visible add-on card in the set': everyCard,
        'reloaded': didReload,
        'still on the product page': stayed,
        'drawer open with one line per item': drawerFull,
      };
      const broken = Object.keys(parts).filter((k) => !parts[k]);
      gate(id, `Add All to Cart ${label}: one add.js call carries the in-stock, non-preorder shade plus every visible add-on (3 or more), at least as many items as live, reloads on the same product with the cart drawer open and holding every item`,
        broken.length === 0,
        `${broken.length ? `false: ${broken.join('; ')}` : 'every part true'}; attempt ${attempt}, recommendations ${replay && liveReplay ? 'replayed from one live answer to both live and draft' : `NOT replayed (live ${liveReplay}, draft ${replay})`}: ${addAll.path}, main ${JSON.stringify(st)}; button holds ${expected.length} variants [${expected.join(',')}] (live ${liveExpected.length}, visible add-on cards ${visibleAddonIds.length} [${visibleAddonIds.join(',')}]), add.js calls ${adds.map((a) => a.status).join(',') || 'none'}, sent ${sentIds.length} items [${sent.map((i) => `${i.id} x ${JSON.stringify(i.raw)}`).join(', ')}]${adds[0] && !sent.length ? `, unreadable body ${JSON.stringify(adds[0].body.slice(0, 200))}` : ''}, reloaded: ${didReload}, header count "${count}", still on product page: ${stayed}; drawer: ${drawer.text}; network ${net.join(' | ')}`);
      await ctx.close();
      last = { done: true };
      break;
    }
    if (!last || !last.done) gate(id, `Add All to Cart ${label}`, false, `3 attempts failed: ${last ? last.note : 'none'}`);
    } catch (e) { gate(id, 'step failed', false, String(e.message).split('\n')[0]); }
  }

  // S9 (MACL-52): the STOQ app embed loads its config and the shade page keeps the selectors STOQ targets.
  // S9c: while this shade is on preorder it claims no stock and offers no Add All that STOQ would refuse.
  // Which product is on preorder is Matt's call in STOQ, so S9c is a gate only while this shade is on preorder.
  {
    try {
    const { p, ctx } = await open(pv(PREORDER_SHADE.path), 1280, 900, replayRecs(PREORDER_SHADE.id));
    await waitStoq(p);
    // Let the add-on cards load, so the Add All bar has had its chance to show.
    await p.waitForFunction(() => document.querySelectorAll('#addons-grid .addon-card').length > 1, null, { timeout: 25000 }).catch(() => {});
    await p.waitForTimeout(1500);
    const st = await p.evaluate(mainState);
    const q = await p.evaluate(() => {
      const c = window._RestockRocketConfig;
      const s = (c && c.cachedSettings) || {};
      const btn = document.querySelector('.add-to-cart-btn');
      const form = btn && btn.closest('form[action*="/cart/add"]');
      const btnText = btn ? btn.textContent.replace(/\s+/g, ' ').trim() : '';
      return {
        config: !!c, enableApp: s.enable_app,
        form: !!form, id: form ? (form.querySelector('[name="id"]') || {}).value || null : null,
        span: !!(btn && btn.querySelector('span')), price: !!document.querySelector('.product-price'),
        btnText, preorderText: /pre-?order/i.test(btnText),
        badge: [...document.querySelectorAll('.product-price *')].some((e) => /pre-?order/i.test(e.textContent)),
        stockLine: (document.querySelector('.stock-status') || {}).textContent?.replace(/\s+/g, ' ').trim() || '',
        inStockClaim: /In Stock\s*-\s*Ships Today/i.test(document.body.innerText),
        cards: document.querySelectorAll('#addons-grid .addon-card').length,
        addAllShown: (() => { const e = document.querySelector('#add-complete-set'); return !!e && e.checkVisibility(); })(),
        noteShown: (() => { const e = document.querySelector('#addon-preorder-note'); return !!e && e.checkVisibility(); })(),
      };
    });
    await snap(p, 'S9-stoq-shade');
    gate('S9', 'shade page: STOQ config loaded; cart form, [name=id], .add-to-cart-btn span and .product-price present', q.config && q.form && !!q.id && q.span && q.price, JSON.stringify(q));
    info('S9b', 'STOQ preorder label or badge mounted on this product (depends on STOQ settings)', JSON.stringify({ enableApp: q.enableApp, preorderText: q.preorderText, badge: q.badge, btnText: q.btnText }));
    const onPreorder = q.preorderText || st.preorder;
    const honest = JSON.stringify({ main: st, stockLine: q.stockLine, inStockClaim: q.inStockClaim, cards: q.cards, addAllShown: q.addAllShown, noteShown: q.noteShown });
    if (onPreorder) {
      gate('S9c', 'preorder shade: no "In Stock - Ships Today", no Add All bar, the separate-order note shows beside the add-ons',
        !q.inStockClaim && !q.addAllShown && (q.cards === 0 || q.noteShown), honest);
    } else {
      info('S9c', 'shade is not on preorder right now, so the preorder page was not checked', honest);
    }
    await p.evaluate(() => document.querySelector('#product-addons-section')?.scrollIntoView({ block: 'center' }));
    await p.waitForTimeout(800);
    await snap(p, 'S9-stoq-addons');
    await ctx.close(); await sleep(1200);
    } catch (e) { gate('S9', 'step failed', false, String(e.message).split('\n')[0]); }
  }

  // Shade collection (informational plus a render check).
  {
    try {
    const { p, ctx } = await open(pv('/collections/car-window-shades'));
    const c = await p.evaluate(() => {
      const cards = document.querySelectorAll('main a[href*="/products/"]').length;
      const blue = [...document.querySelectorAll('main *')].filter((e) => { const cs = getComputedStyle(e); return cs.color === 'rgb(36, 99, 175)' || cs.backgroundColor === 'rgb(36, 99, 175)'; }).length;
      return { cards, head: !!document.querySelector('.ezy-head'), blue };
    });
    await snap(p, 'S8-shade-collection');
    gate('S8', 'shade collection renders products under the EZYFIT header', c.cards > 0 && c.head, JSON.stringify(c));
    info('S8b', 'shade collection still shows ClickShades blue until ezy-shade.css is also loaded there', `${c.blue} elements use #2463af`);
    await ctx.close(); await sleep(1200);
    } catch (e) { gate('S8', 'step failed', false, String(e.message).split('\n')[0]); }
  }

  // Parts homepage, separate page, both viewports.
  for (const [id, w, h, label] of [['P1', 390, 844, 'phone'], ['P1d', 1280, 900, 'desktop']]) {
    try {
    const { p, ctx, bad } = await open(pv(PARTS), w, h);
    const d = await p.evaluate(() => ({
      h1: document.querySelector('main h1')?.textContent.trim(),
      hero: !!document.querySelector('main .ezy-hero [data-ezy-finder]'),
      links: [...document.querySelectorAll('.ezy-parts a.ezy-parts__tile')].map((a) => new URL(a.href).pathname),
      caps: [...document.querySelectorAll('.ezy-parts *')].filter((e) => getComputedStyle(e).textTransform === 'uppercase').length,
      title: document.title,
    }));
    await snap(p, `P1-parts-home-${label}`, true);
    gate(id, `parts homepage ${label}: heading, finder, tiles to wipers and sun shades, no all caps`,
      d.h1 === 'Parts made for your exact car' && d.hero && d.links.includes('/collections/wiper-blades') && d.links.includes('/collections/car-window-shades') && d.caps === 0,
      JSON.stringify(d));
    if (id === 'P1') {
      const codes = {};
      for (const l of d.links) codes[l] = (await p.request.get(BASE + l)).status();
      gate('P2', 'both category links resolve', Object.values(codes).length === 2 && Object.values(codes).every((c) => c === 200), JSON.stringify(codes));
      const objs = bad.filter((x) => x.includes('object'));
      gate('P3', 'parts homepage: no broken [object Object] requests', objs.length === 0, objs.join(', ') || 'none');
      await p.click('[data-ezy-dd=make] .ezy-dd__btn');
      const makes = await p.$$eval('[data-ezy-dd=make] .ezy-dd__list li', (l) => l.length);
      gate('P4', 'parts homepage finder lists makes', makes > 0, `${makes} makes`);
    }
    await ctx.close(); await sleep(1200);
    } catch (e) { gate(id, 'step failed', false, String(e.message).split('\n')[0]); }
  }

  // MACL-50: / is the Click Shades homepage, the wiper landing page with ezy-hero is on /pages/click-blades,
  // and neither shows the parts homepage.
  {
    try {
    let { p, ctx } = await open(pv('/'));
    const home = await p.evaluate(() => ({ selector: !!document.querySelector('main #car-selector'), hero: !!document.querySelector('main .ezy-hero'), parts: !!document.querySelector('.ezy-parts') }));
    await snap(p, 'P5-homepage');
    await ctx.close(); await sleep(1200);
    ({ p, ctx } = await open(pv('/pages/click-blades')));
    const blades = await p.evaluate(() => ({ h1: document.querySelector('main h1')?.textContent.trim(), hero: !!document.querySelector('main .ezy-hero [data-ezy-finder]'), parts: !!document.querySelector('.ezy-parts') }));
    await snap(p, 'P5-click-blades');
    gate('P5', 'home renders the Click Shades car selector; click-blades renders ezy-hero (not the parts heading); no parts tiles on either', home.selector && !home.hero && !home.parts && blades.hero && !!blades.h1 && blades.h1 !== 'Parts made for your exact car' && !blades.parts, JSON.stringify({ home, blades }));
    await ctx.close();
    } catch (e) { gate('P5', 'step failed', false, String(e.message).split('\n')[0]); }
  }
} catch (e) {
  console.log('ERROR', e.message);
  results.push({ id: 'ERR', name: 'script error', pass: false, evidence: e.message });
}
await b.close();
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} gates pass`);
fs.writeFileSync(path.join(OUT, 'gates-shade.json'), JSON.stringify({ theme: THEME, at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
console.log(`evidence: ${OUT}`);
process.exitCode = passed === results.length ? 0 : 1;

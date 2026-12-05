// MACL-50 gates: the Click Shades homepage is back on / and the wiper landing page lives on /pages/click-blades.
// H1 to H5 check the restored shades homepage, H6 the wiper landing page, H7 the page width on both.
// H8 (MACL-51) checks the mid-page Click Blades cross-sell banner on the homepage.
// H9 (MACL-53) checks STOQ loads on the homepage and any card Preorder badge is readable and stays inside its card.
// H10 (MACL-55) checks /pages/shop-by-make renders its "Car make" blocks: 23+ makes, the four added brands,
// a link on every card, and no sideways scroll.
// H10 (MACL-62) also records a phone and a desktop walkthrough of Shop by Make as H10-shop-by-make-<width>.webm
// and gates it as H10-video-<width>, so a missing or empty recording fails the run. gates.yml turns both
// files into .mp4 and refuses the run when either MP4 is missing or empty, so every QA run hands Matt a video.
// The wiper finder journey on /pages/click-blades is G18 in gates.mjs.
// Runs only on GitHub Actions via gates.yml (house rule: no browser or CI on the VPS).
// Usage: PLAYWRIGHT_PATH=... node .claude/skills/verify-ezyfit/scripts/gates-home.mjs [themeId]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const THEME = process.argv[2] || '158148984988';
if (THEME === '149894070428') { console.error('Refusing the live theme.'); process.exit(2); }
const BASE = 'https://easy-fit-store1.myshopify.com';
const pv = (p) => `${BASE}${p}${p.includes('?') ? '&' : '?'}preview_theme_id=${THEME}`;
const BLADES = '/pages/click-blades';
const SHADES_LOGO = 'Horizontal_logo_black-blue.png';
const BLADES_LOGO = 'clickblades-logo.png';
const results = [];
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const OUT = path.join(ROOT, '_preview/evidence', 'home-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(OUT, { recursive: true });
const snap = async (p, name) => { try { await p.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true }); } catch (e) {} };
const info = (id, name, evidence) => console.log(`INFO  ${id}  ${name}  | ${evidence}`);
const gate = (id, name, pass, evidence) => { results.push({ id, name, pass, evidence }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  | ${evidence}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await chromium.launch(process.env.PW_EXEC ? { executablePath: process.env.PW_EXEC } : {});
async function open(p0, w = 390, h = 844, record = false) {
  const base = { viewport: { width: w, height: h } };
  const ctx = await b.newContext(record ? { ...base, recordVideo: { dir: OUT, size: { width: w, height: h } } } : base);
  const p = await ctx.newPage();
  await p.goto(pv(p0), { waitUntil: 'load', timeout: 90000 });
  await p.waitForTimeout(2500);
  return { p, ctx };
}
// MACL-62: the context has to close before Playwright flushes the .webm, so keep the handle and save it after.
// A missing or empty recording is a failed gate, not a note: the handover promises a video on every QA run.
const saveVideo = async (video, name) => {
  const dest = path.join(OUT, name);
  try {
    const src = video && (await video.path());
    if (!src || !fs.existsSync(src)) return { ok: false, evidence: 'no recording produced' };
    fs.renameSync(src, dest);
    if (!fs.existsSync(dest)) return { ok: false, evidence: `missing ${name}` };
    const size = fs.statSync(dest).size;
    if (size === 0) return { ok: false, evidence: `${name} is empty (0 bytes)` };
    return { ok: true, evidence: `${Math.round(size / 1024)} KB at ${dest}` };
  } catch (e) { return { ok: false, evidence: `not saved: ${String(e.message).split('\n')[0]}` }; }
};
// Widest element that pokes out of the page, so a FAIL names the culprit.
const overflow = (p) => p.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  let worst = null;
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.right <= vw + 1) continue;
    if (!worst || r.right > worst.right) worst = { right: Math.round(r.right), tag: el.tagName.toLowerCase(), cls: (el.getAttribute('class') || '').slice(0, 60) };
  }
  return { vw, scrollWidth: document.documentElement.scrollWidth, worst };
});

try {
  // H1 to H5: the restored Click Shades homepage on /.
  let { p, ctx } = await open('/');
  const themeId = await p.evaluate(() => window.Shopify && Shopify.theme && Shopify.theme.id);
  gate('H0', 'draft theme is served', String(themeId) === THEME, `Shopify.theme.id=${themeId}`);
  const home = await p.evaluate(() => ({
    title: document.title,
    hero: !!document.querySelector('main section.hero'),
    selector: !!document.querySelector('main #car-selector #ymm-form'),
    cards: document.querySelectorAll('main .product-carousel-section .product-card-link').length,
    why: !!document.querySelector('main .why-section'),
    faq: !!document.querySelector('main #faq.faq-section'),
    wiperLanding: !!document.querySelector('main .ezy-hero, main [data-ezy-finder]'),
    logo: document.querySelector('.ezy-head__logo img')?.getAttribute('src') || '',
  }));
  await snap(p, 'H1-home-phone');
  gate('H1', 'home is the Click Shades homepage: hero, car selector, why, FAQ, no wiper landing', home.hero && home.selector && home.why && home.faq && !home.wiperLanding && /Click Shades/.test(home.title), JSON.stringify(home));
  gate('H2', 'home header shows the Click Shades logo', home.logo.includes(SHADES_LOGO), home.logo);
  gate('H3', 'home product cards render', home.cards >= 1, `${home.cards} cards`);
  const loox = await p.locator('#looxReviews').first().evaluate((el) => { el.scrollIntoView(); return true; }).catch(() => false);
  const looxFilled = loox && await p.waitForFunction(() => { const el = document.querySelector('#looxReviews'); return !!el && el.children.length > 0; }, null, { timeout: 20000 }).then(() => true, () => false);
  gate('H4', 'home Loox reviews widget renders', looxFilled, JSON.stringify({ container: loox, filled: looxFilled }));

  // H5: Make > Model > Year > Find Your Car lands on a product or a search, with clean model names (PR #3 parser).
  const pick = async (field, want) => {
    const dd = p.locator(`#ymm-form [data-field="${field}"]`);
    if (!(await dd.locator('.ymm-dropdown-menu').isVisible())) await dd.locator('.ymm-dropdown-trigger').click();
    await dd.locator('.ymm-dropdown-option').first().waitFor({ state: 'attached', timeout: 20000 });
    const options = await dd.locator('.ymm-dropdown-option').allTextContents();
    const choice = want ? dd.locator('.ymm-dropdown-option', { hasText: want }).first() : dd.locator('.ymm-dropdown-option').first();
    await choice.click();
    await p.waitForTimeout(400);
    return options.map((t) => t.trim());
  };
  const sel = {};
  try {
    await p.locator('#car-selector').scrollIntoViewIfNeeded();
    sel.makes = (await pick('make', 'Toyota')).length;
    const models = await pick('model', 'Hilux');
    sel.models = models.length;
    sel.dirtyModels = models.filter((m) => /\bfor\b|wiper|shade/i.test(m));
    sel.years = (await pick('year')).length;
    await Promise.all([p.waitForNavigation({ timeout: 30000 }), p.click('#ymm-submit')]);
    sel.landed = new URL(p.url()).pathname;
  } catch (e) { sel.error = String(e.message).split('\n')[0]; }
  await snap(p, 'H5-car-selector');
  gate('H5', 'home car selector: Toyota > Hilux > year opens a product or search, model names are clean', !sel.error && sel.makes > 0 && sel.models > 0 && sel.dirtyModels.length === 0 && sel.years > 0 && /^\/(products\/|search)/.test(sel.landed), JSON.stringify(sel));
  await ctx.close(); await sleep(1200);

  // H6: the wiper landing page on /pages/click-blades.
  ({ p, ctx } = await open(BLADES));
  const blades = await p.evaluate(() => ({
    logo: document.querySelector('.ezy-head__logo img')?.getAttribute('src') || '',
    finder: !!document.querySelector('main #find [data-ezy-finder]'),
    sections: ['.ezy-hero', '.ezy-cars', '#ezy-lead', '#ezy-reviews', '#ezy-faq'].filter((s) => !document.querySelector('main ' + s)),
    rating: document.querySelector('.ezy-hero__rating')?.getAttribute('href') || null,
    title: document.title,
  }));
  await snap(p, 'H6-blades-phone');
  gate('H6', 'click-blades: Click Blades logo, wiper landing sections, rating jumps to reviews on the same page', blades.logo.includes(BLADES_LOGO) && blades.finder && blades.sections.length === 0 && blades.rating === '#ezy-reviews', JSON.stringify(blades));
  await ctx.close(); await sleep(1200);

  // H7: no sideways scroll on either page, phone and desktop.
  for (const [route, label] of [['/', 'home'], [BLADES, 'click-blades']]) {
    for (const [w, h] of [[390, 844], [1280, 900]]) {
      ({ p, ctx } = await open(route, w, h));
      await p.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); });
      await p.waitForTimeout(1000);
      const o = await overflow(p);
      gate(`H7-${label}-${w}`, `${label} at ${w}px has no horizontal overflow`, o.scrollWidth <= o.vw, JSON.stringify(o));
      await ctx.close(); await sleep(800);
    }
  }

  // H8: the Click Blades cross-sell banner sits below "Why Click Shades?", its photo loads and its button opens /pages/click-blades.
  ({ p, ctx } = await open('/'));
  const xs = p.locator('main .ezy-shades').first();
  await xs.evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {});
  const xsImg = await p.waitForFunction(() => { const i = document.querySelector('main .ezy-shades img'); return !!i && i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 }).then(() => true, () => false);
  const cross = await p.evaluate(() => {
    const top = (el) => (el ? Math.round(el.getBoundingClientRect().top + scrollY) : null);
    const sec = document.querySelector('main .ezy-shades');
    const img = sec?.querySelector('img');
    return {
      whyTop: top(document.querySelector('main .why-section')),
      crossSellTop: top(sec),
      naturalWidth: img ? img.naturalWidth : 0,
      imgSrc: (img?.getAttribute('src') || '').split('?')[0].split('/').pop(),
      cta: sec?.querySelector('a.ezy-btn')?.getAttribute('href') || null,
      heading: sec?.querySelector('h2')?.textContent.trim() || null,
    };
  });
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(OUT, 'H8-home-blades-crosssell.png') }).catch(() => {});
  gate('H8', 'home: Click Blades cross-sell sits below Why Click Shades, photo loads, button opens /pages/click-blades', xsImg && cross.whyTop !== null && cross.crossSellTop !== null && cross.crossSellTop > cross.whyTop && cross.naturalWidth > 0 && cross.cta === BLADES, JSON.stringify(cross));
  await ctx.close(); await sleep(1200);

  // H9 (MACL-53): STOQ config loads on /, and every card Preorder badge is readable and sits inside its card photo.
  // Which product is on preorder is Matt's call in Shopify stock, so a homepage with no preorder card is reported, not failed.
  for (const [w, h] of [[390, 844], [1280, 900]]) {
    ({ p, ctx } = await open('/', w, h));
    await p.waitForFunction(() => !!window._RestockRocketConfig, null, { timeout: 15000 }).catch(() => {});
    await p.locator('main .product-carousel-section').first().evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {});
    await p.waitForTimeout(500);
    const pre = await p.evaluate(() => {
      const rgb = (c) => (c.match(/[\d.]+/g) || []).slice(0, 4).map(Number);
      const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const badges = [...document.querySelectorAll('main .product-carousel-card .product-badge.preorder')].map((el) => {
        const cs = getComputedStyle(el);
        const bg = rgb(cs.backgroundColor);
        const r = el.getBoundingClientRect();
        const box = el.closest('.product-card-image')?.getBoundingClientRect();
        const inside = !!box && r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
        return {
          card: el.closest('.product-carousel-card')?.querySelector('.product-card-name')?.textContent.trim().slice(0, 60) || null,
          text: el.textContent.trim(), contrast: Math.round(ratio(rgb(cs.color), bg) * 10) / 10,
          opaque: bg.length < 4 || bg[3] === 1, w: Math.round(r.width), h: Math.round(r.height), inside,
          clipped: el.scrollWidth > el.clientWidth + 1,
        };
      });
      return {
        config: !!window._RestockRocketConfig,
        cards: document.querySelectorAll('main .product-carousel-card').length,
        badges,
        vw: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
      };
    });
    await snap(p, `H9-home-preorder-${w}`);
    const badgesOk = pre.badges.every((x) => /^pre-?order$/i.test(x.text) && x.opaque && x.contrast >= 4.5 && x.w > 0 && x.h > 0 && x.inside && !x.clipped);
    gate(`H9-${w}`, `home at ${w}px: STOQ config loaded, card Preorder badges readable (>= 4.5:1) inside the card photo, no horizontal overflow`, pre.config && pre.cards >= 1 && badgesOk && pre.scrollWidth <= pre.vw, JSON.stringify(pre));
    if (pre.badges.length === 0) info(`H9b-${w}`, 'no homepage card is on preorder right now (depends on Shopify stock), badge look not exercised', `${pre.cards} cards`);
    await ctx.close(); await sleep(800);
  }

  // H10 (MACL-55): /pages/shop-by-make is a section on "Car make" blocks, so it must show 23 makes
  // including the four added brands, link every card to a collection or a search, and never scroll sideways.
  const SHOP_BY_MAKE = '/pages/shop-by-make';
  const NEW_MAKES = ['Chery', 'GWM', 'Suzuki', 'Tesla'];
  const OLD_MAKES = ['Toyota', 'Ford'];
  for (const [w, h] of [[390, 844], [1280, 900]]) {
    ({ p, ctx } = await open(SHOP_BY_MAKE, w, h, true));
    const sbm = await p.evaluate(() => {
      const cards = [...document.querySelectorAll('.brand-card')];
      return {
        count: cards.length,
        names: cards.map((c) => (c.textContent || '').trim()),
        badLinks: cards
          .map((c) => ({ name: (c.textContent || '').trim(), href: (c.getAttribute('href') || '').trim() }))
          .filter((x) => {
            if (!x.href || x.href === '#') return true;
            try {
              const u = new URL(x.href, location.origin);
              if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
              if (/(^|\/)search\/?$/.test(u.pathname)) {
                return u.searchParams.get('type') !== 'product' || !(u.searchParams.get('q') || '').trim();
              }
              return u.pathname === '/';
            } catch (e) {
              return true;
            }
          }),
        heading: document.querySelector('.page-title')?.textContent.trim() || null,
        vw: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    await snap(p, `H10-shop-by-make-${w === 390 ? 'phone' : 'desktop'}`);
    const missing = [...NEW_MAKES, ...OLD_MAKES].filter((n) => !sbm.names.includes(n));
    gate(
      `H10-${w}`,
      `shop by make at ${w}px: 23+ make cards, Chery/GWM/Suzuki/Tesla present, every card links to a collection or search, no horizontal overflow`,
      sbm.count >= 23 && missing.length === 0 && sbm.badLinks.length === 0 && sbm.scrollWidth <= sbm.vw,
      JSON.stringify({ ...sbm, missing })
    );
    // MACL-62: one slow pass down the page so the recorded handover video shows every make block.
    await p.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 300) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
      scrollTo(0, 0);
    }).catch(() => {});
    await p.waitForTimeout(600);
    const video = p.video();
    await ctx.close();
    const saved = await saveVideo(video, `H10-shop-by-make-${w}.webm`);
    gate(`H10-video-${w}`, `shop by make walkthrough recorded at ${w}px as H10-shop-by-make-${w}.webm`, saved.ok, saved.evidence);
    await sleep(800);
  }
} catch (e) {
  console.log('ERROR', e.message);
  gate('HERR', 'gate script ran to the end', false, e.message);
}
await b.close();
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} gates pass`);
fs.writeFileSync(path.join(OUT, 'gates-home.json'), JSON.stringify({ theme: THEME, at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
console.log(`evidence: ${OUT}`);
process.exitCode = passed === results.length ? 0 : 1;

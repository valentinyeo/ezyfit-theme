#!/usr/bin/env node
// Exhaustive checks of four promises the EZYFIT theme makes to shoppers. See ../SKILL.md.
//   I1  stock, preorder and sold-out labels, and the Add All bar, over every variant state
//   I2  one cart-drawer quantity gesture sends at most one /cart/change POST, with no listener feedback loop
//   I3  the car selector's title parser never leaks product-type words or the make into a model name
//   I4  the homepage carousel shows in-stock top picks before preorders through native loops, never concat on a Shopify
//       ProductsDrop, and no script or workflow here targets a live theme
// Zero dependencies. Reads the real theme files from this checkout, never the network.
//   node .claude/skills/formal-cart-preorder/scripts/check-invariants.mjs              check the code (exit 1 on a finding, 2 on drift)
//   node .claude/skills/formal-cart-preorder/scripts/check-invariants.mjs --self-test  break the code in memory, prove each check catches it
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SCAN_DIRS = ['assets', 'sections', 'snippets', 'layout', 'blocks'];
const TITLE_CORPUS = '_preview/mock-products.json';

// The files that keep a script or a workflow off a live theme, plus CLAUDE.md's record of which theme is which.
const THEME_SCRIPTS = '.claude/skills/verify-ezyfit/scripts';
const LIVE_THEME = '158330912924';
const OLD_LIVE_THEME = '149894070428';
const DRAFT_THEME = '158148984988';
const GUARD_MODULE = `${THEME_SCRIPTS}/live-theme-guard.mjs`;
const PROMOTE = `${THEME_SCRIPTS}/promote-qa.sh`;
const PUSH_DRAFT = `${THEME_SCRIPTS}/push-draft.sh`;
const SHOT_SCRIPT = `${THEME_SCRIPTS}/shot.mjs`;
const GATES_WORKFLOW = '.github/workflows/gates.yml';
const SHOT_WORKFLOW = '.github/workflows/shot.yml';

function gateScripts() {
  return fs
    .readdirSync(path.join(ROOT, THEME_SCRIPTS))
    .filter((f) => /^gates.*\.mjs$/.test(f))
    .sort()
    .map((f) => `${THEME_SCRIPTS}/${f}`);
}

// The model no longer matches the code: an anchor moved, a construct is not modeled. Fix the checker, not the theme.
class Drift extends Error {}

function loadSources() {
  const sources = {};
  for (const dir of SCAN_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs).sort()) {
      if (/\.(js|liquid)$/.test(f)) sources[`${dir}/${f}`] = fs.readFileSync(path.join(abs, f), 'utf8');
    }
  }
  sources[TITLE_CORPUS] = fs.readFileSync(path.join(ROOT, TITLE_CORPUS), 'utf8');
  for (const file of [GATES_WORKFLOW, SHOT_WORKFLOW, PROMOTE, PUSH_DRAFT, GUARD_MODULE, SHOT_SCRIPT, 'CLAUDE.md', ...gateScripts()]) {
    sources[file] = fs.readFileSync(path.join(ROOT, file), 'utf8');
  }
  return sources;
}

function need(sources, file) {
  if (typeof sources[file] !== 'string') throw new Drift(`${file} is missing`);
  return sources[file];
}
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
function find(text, needle, where, from = 0) {
  const i = text.indexOf(needle, from);
  if (i < 0) throw new Drift(`${where}: cannot find ${JSON.stringify(needle.slice(0, 90))}`);
  return i;
}
function findOnce(text, needle, where) {
  const i = find(text, needle, where);
  if (text.indexOf(needle, i + 1) >= 0) throw new Drift(`${where}: ${JSON.stringify(needle.slice(0, 90))} appears more than once`);
  return i;
}
function countOf(text, re) {
  return [...text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))].length;
}

// ---------------------------------------------------------------------------------------------------------------
// JavaScript scanning: matching brackets while skipping strings, templates, comments and regex literals.

const OPEN = { '(': ')', '[': ']', '{': '}' };
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else', 'do', 'try', 'new', 'typeof', 'await', 'async', 'class', 'super', 'import', 'export', 'case', 'throw', 'delete', 'void', 'in', 'of', 'yield']);

function skipQuoted(src, i) {
  const q = src[i];
  let j = i + 1;
  while (j < src.length && src[j] !== q) {
    if (src[j] === '\\') j++;
    else if (src[j] === '\n') return j;
    j++;
  }
  return j + 1;
}
function skipTemplate(src, i) {
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '`') return j + 1;
    if (c === '$' && src[j + 1] === '{') { j = matchClose(src, j + 1) + 1; continue; }
    j++;
  }
  throw new Drift('unterminated template literal');
}
function regexAllowed(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  if (j < 0) return true;
  const p = src[j];
  if ('(,=:[!&|?{};+-*%<>~^'.includes(p)) return true;
  if (/[\w$]/.test(p)) {
    let k = j;
    while (k >= 0 && /[\w$]/.test(src[k])) k--;
    return /^(return|typeof|case|in|of|new|delete|void|throw|instanceof|else|do|yield|await)$/.test(src.slice(k + 1, j + 1));
  }
  return false;
}
function skipRegex(src, i) {
  let j = i + 1;
  let inClass = false;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '\n') return i + 1;
    if (inClass) { if (c === ']') inClass = false; }
    else if (c === '[') inClass = true;
    else if (c === '/') { j++; while (/[a-z]/i.test(src[j] || '')) j++; return j; }
    j++;
  }
  return i + 1;
}
function skip(src, i) {
  const c = src[i];
  if (c === '/' && src[i + 1] === '/') { const n = src.indexOf('\n', i); return n < 0 ? src.length : n; }
  if (c === '/' && src[i + 1] === '*') { const n = src.indexOf('*/', i + 2); return n < 0 ? src.length : n + 2; }
  if (c === '"' || c === "'") return skipQuoted(src, i);
  if (c === '`') return skipTemplate(src, i);
  if (c === '/' && regexAllowed(src, i)) return skipRegex(src, i);
  if (OPEN[c]) return matchClose(src, i) + 1;
  return i + 1;
}
function matchClose(src, open) {
  const close = OPEN[src[open]];
  if (!close) throw new Drift(`expected a bracket at ${open}`);
  let j = open + 1;
  while (j < src.length) {
    if (src[j] === close) return j;
    j = skip(src, j);
  }
  throw new Drift(`unbalanced ${src[open]}`);
}
function topComma(src, from, to) {
  let j = from;
  while (j < to) {
    if (src[j] === ',') return j;
    j = skip(src, j);
  }
  return -1;
}
function nextNonWs(src, i) {
  while (i < src.length && /\s/.test(src[i])) i++;
  return i;
}
function exprEnd(src, i) {
  let j = i;
  while (j < src.length && !',;)]}'.includes(src[j])) j = skip(src, j);
  return j;
}

// A function written inline at `at`: `function (...) {}`, `(...) => {}`, `x => expr`. Returns its body or null.
function resolveInline(text, at) {
  at = nextNonWs(text, at);
  const head = text.slice(at, at + 60);
  let afterParams;
  if (/^(async\s+)?function\b/.test(head)) {
    const p = text.indexOf('(', at);
    const b = nextNonWs(text, matchClose(text, p) + 1);
    if (text[b] !== '{') return null;
    return { body: text.slice(b, matchClose(text, b) + 1), start: b };
  }
  if (/^(async\s*)?\(/.test(head)) afterParams = matchClose(text, text.indexOf('(', at)) + 1;
  else if (/^(async\s+)?[\w$]+\s*=>/.test(head)) afterParams = text.indexOf('=>', at);
  else return null;
  const arrow = nextNonWs(text, afterParams);
  if (text.slice(arrow, arrow + 2) !== '=>') return null;
  const b = nextNonWs(text, arrow + 2);
  if (text[b] === '{') return { body: text.slice(b, matchClose(text, b) + 1), start: b };
  return { body: text.slice(b, exprEnd(text, b)), start: b };
}

const DEF_CACHE = new Map();
function defs(text) {
  if (DEF_CACHE.has(text)) return DEF_CACHE.get(text);
  const fns = new Map();
  const methods = new Map();
  const add = (map, name, def) => { if (!map.has(name)) map.set(name, []); map.get(name).push(def); };
  for (const m of text.matchAll(/\bfunction\s*\*?\s*([\w$]+)\s*\(/g)) {
    try { const r = resolveInline(text, m.index); if (r) add(fns, m[1], r); } catch { /* not a function we can read */ }
  }
  for (const m of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*/g)) {
    try { const r = resolveInline(text, m.index + m[0].length); if (r) add(fns, m[1], r); } catch { /* plain value */ }
  }
  for (const m of text.matchAll(/^[ \t]*(?:static\s+)?(?:async\s+)?([\w$]+)\s*\(/gm)) {
    if (KEYWORDS.has(m[1])) continue;
    try {
      const p = m.index + m[0].length - 1;
      const b = nextNonWs(text, matchClose(text, p) + 1);
      if (text[b] !== '{') continue;
      add(methods, m[1], { body: text.slice(b, matchClose(text, b) + 1), start: b });
    } catch { /* a call, not a definition */ }
  }
  const out = { fns, methods };
  DEF_CACHE.set(text, out);
  return out;
}

// The body of `class Name ... { }` and of one method inside it.
function classBody(text, name, where) {
  const i = findOnce(text, `class ${name} `, where);
  const b = text.indexOf('{', i);
  return { text: text.slice(b, matchClose(text, b) + 1), offset: b };
}
function methodIn(cls, name) {
  const m = new RegExp(`\\n[ \\t]*(?:async\\s+)?${name}\\s*\\(`).exec(cls.text);
  if (!m) return null;
  const p = m.index + m[0].length - 1;
  const b = nextNonWs(cls.text, matchClose(cls.text, p) + 1);
  if (cls.text[b] !== '{') return null;
  return { body: cls.text.slice(b, matchClose(cls.text, b) + 1), start: cls.offset + b };
}
function functionSource(text, name, where) {
  const i = findOnce(text, `function ${name}(`, where);
  const b = nextNonWs(text, matchClose(text, text.indexOf('(', i)) + 1);
  return text.slice(i, matchClose(text, b) + 1);
}

// ---------------------------------------------------------------------------------------------------------------
// A small Liquid evaluator: if/elsif/else/unless/assign/comment/liquid. Anything else inside a modeled segment is drift.

function lineTokens(src) {
  return src.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((v) => ({ t: 'tag', v }));
}
function liquidTokens(src) {
  const toks = [];
  let last = 0;
  for (const m of src.matchAll(/\{%-?([\s\S]*?)-?%\}|\{\{-?([\s\S]*?)-?\}\}/g)) {
    if (m.index > last) toks.push({ t: 'text', v: src.slice(last, m.index) });
    if (m[1] !== undefined) {
      const body = m[1].trim();
      if (/^liquid\s/.test(body)) toks.push(...lineTokens(body.slice(6)));
      else toks.push({ t: 'tag', v: body });
    } else toks.push({ t: 'out', v: m[2].trim() });
    last = m.index + m[0].length;
  }
  if (last < src.length) toks.push({ t: 'text', v: src.slice(last) });
  return toks;
}
const truthy = (v) => v !== false && v !== null && v !== undefined;
function val(s, env) {
  s = s.trim();
  if (/^'[^']*'$|^"[^"]*"$/.test(s)) return s.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'nil' || s === 'null') return null;
  if (s === 'blank' || s === 'empty') return '';
  if (!/^[\w.-]+$/.test(s)) throw new Drift(`cannot evaluate the Liquid value ${JSON.stringify(s)}`);
  let cur = env;
  for (const part of s.split('.')) {
    if (cur === null || cur === undefined) return null;
    if (part === 'size' && (typeof cur === 'string' || Array.isArray(cur))) cur = cur.length;
    else cur = cur[part];
  }
  return cur === undefined ? null : cur;
}
function cmp(s, env) {
  let m = s.match(/^(.+?)\s*(==|!=|<>|<=|>=|<|>)\s*(.+)$/);
  if (m) {
    const a = val(m[1], env);
    const b = val(m[3], env);
    if (m[2] === '==') return a === b;
    if (m[2] === '!=' || m[2] === '<>') return a !== b;
    if (typeof a !== 'number' || typeof b !== 'number') return false;
    return { '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[m[2]];
  }
  m = s.match(/^(.+?)\s+contains\s+(.+)$/);
  if (m) {
    const a = val(m[1], env);
    const b = val(m[2], env);
    return (typeof a === 'string' || Array.isArray(a)) && b !== null && a.includes(b);
  }
  return val(s, env);
}
// Liquid has no precedence: `a and b or c` is `a and (b or c)`.
function cond(expr, env) {
  const parts = expr.split(/\s+(and|or)\s+/);
  let v = truthy(cmp(parts[parts.length - 1], env));
  for (let i = parts.length - 2; i > 0; i -= 2) {
    const l = truthy(cmp(parts[i - 1], env));
    v = parts[i] === 'and' ? l && v : l || v;
  }
  return v;
}
function output(expr, env) {
  if (expr.includes('|')) return '▢';
  try { const v = val(expr, env); return v === null ? '' : String(v); } catch { return '▢'; }
}
function renderTokens(toks, env, where) {
  let out = '';
  const stack = [];
  const on = (upto = stack.length) => stack.slice(0, upto).every((f) => f.on);
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    if (tk.t === 'text') { if (on()) out += tk.v; continue; }
    if (tk.t === 'out') { if (on()) out += output(tk.v, env); continue; }
    const name = tk.v.split(/\s+/)[0];
    const arg = tk.v.slice(name.length).trim();
    if (name.startsWith('#')) continue;
    if (name === 'comment') {
      while (k < toks.length && !(toks[k].t === 'tag' && toks[k].v === 'endcomment')) k++;
      continue;
    }
    if (name === 'if' || name === 'unless') {
      let c = false;
      if (on()) { c = cond(arg, env); if (name === 'unless') c = !c; }
      stack.push({ on: c, done: c });
      continue;
    }
    if (name === 'elsif' || name === 'else') {
      const f = stack[stack.length - 1];
      if (!f) throw new Drift(`${where}: ${name} without if`);
      const parent = on(stack.length - 1);
      f.on = parent && !f.done && (name === 'else' || cond(arg, env));
      f.done = f.done || f.on || name === 'else';
      continue;
    }
    if (name === 'endif' || name === 'endunless') { stack.pop(); continue; }
    if (name === 'assign') {
      if (on()) {
        const m = arg.match(/^([\w.]+)\s*=\s*([\s\S]+)$/);
        if (!m) throw new Drift(`${where}: cannot read {% assign ${arg} %}`);
        env[m[1]] = m[2].includes('|') ? '▢' : val(m[2], env);
      }
      continue;
    }
    throw new Drift(`${where}: the model does not understand {% ${tk.v.slice(0, 50)} %}; extend the checker before trusting it`);
  }
  if (stack.length) throw new Drift(`${where}: an if/unless is not closed inside the modeled segment`);
  return out;
}

// What a shopper can read: text outside hidden elements, scripts and styles.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
function attrsOf(s) {
  const a = {};
  for (const m of s.matchAll(/([^\s=/]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|[^\s"'>]+))?/g)) a[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[2] ?? '';
  return a;
}
function isHidden(name, attrs) {
  if (name === 'script' || name === 'style' || name === 'template') return true;
  const a = attrsOf(attrs);
  return 'hidden' in a || /display\s*:\s*none/i.test(a.style || '');
}
function visibleText(html) {
  const stack = [];
  let out = '';
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g)) {
    if (m[1]) {
      const k = stack.map((f) => f.name).lastIndexOf(m[1].toLowerCase());
      if (k >= 0) stack.length = k;
    } else if (m[2]) {
      const name = m[2].toLowerCase();
      const attrs = m[3] || '';
      if (!VOID.has(name) && !/\/\s*$/.test(attrs)) stack.push({ name, hidden: isHidden(name, attrs) });
    } else if (!m[0].startsWith('<!--') && !stack.some((f) => f.hidden)) out += m[4] ?? m[0];
  }
  return out.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------------------------------------------
// I1: every variant state, every surface that labels stock, preorder or sold out, and both Add All bars.

const MPV2 = 'sections/main-product-v2.liquid';
const EZY = 'sections/ezy-product.liquid';
const CARDS = 'sections/product-cards.liquid';
const CARD_SNIPPET = 'snippets/product-carousel-card.liquid';
const GRID = 'sections/collection-product-grid-v7.liquid';
const EZY_CARD = 'snippets/ezy-product-card.liquid';

function segment(sources, file, start, end, { inclusive = false, mode = 'tags' } = {}) {
  const text = need(sources, file);
  const i = findOnce(text, start, file);
  const j = find(text, end, file, i + start.length);
  const stop = inclusive ? j + end.length : j;
  return { file, from: i, to: stop, line: lineOf(text, i), mode, text: text.slice(i, stop) };
}
function wholeSegment(sources, file) {
  const text = need(sources, file);
  return { file, from: 0, to: text.length, line: 1, mode: 'tags', text };
}
function render(seg, env) {
  return renderTokens(seg.mode === 'lines' ? lineTokens(seg.text) : liquidTokens(seg.text), env, `${seg.file}:${seg.line}`);
}

const VARIANT_ID = 45406875549852;
const STATES = [];
for (const available of [true, false])
  for (const management of ['shopify', null])
    for (const quantity of [-1, 0, 1, 5])
      for (const policy of ['deny', 'continue'])
        for (const stoq of [false, true]) STATES.push({ available, management, quantity, policy, stoq });

// Shopify's own rule: a variant is available when it is untracked, has stock, or keeps selling at zero.
const shopifyReachable = (s) => s.available === (s.management === null || s.quantity > 0 || s.policy === 'continue');
// The preorder the theme means (its own comment): still available, tracked, nothing on hand, selling continues.
const themePreorder = (s) => s.available && s.management === 'shopify' && s.quantity <= 0 && s.policy === 'continue';

function envFor(s, productAvailable) {
  const variant = { id: VARIANT_ID, available: s.available, inventory_management: s.management, inventory_quantity: s.quantity, inventory_policy: s.policy, price: 4900, compare_at_price: 0 };
  const product = { id: 8568803131548, title: 'Rear Side Windows Click Shades for Hyundai Tucson 2021', handle: 'rear-side-windows-click-shades-for-hyundai-tucson-2021', url: '/products/x', available: productAvailable, selected_or_first_available_variant: variant, price: 4900, compare_at_price: 0, price_varies: false, featured_image: null, metafields: {} };
  return { product, p: product, routes: { cart_add_url: '/cart/add' }, section: { id: 'main', settings: {} }, upsell_products: [], eager: false, show_kind: false };
}

function describeState(s, addons) {
  return [
    s.available ? 'variant available' : 'variant not available',
    s.management === 'shopify' ? `tracked by Shopify with ${s.quantity} on hand` : `not tracked (quantity field ${s.quantity})`,
    s.policy === 'continue' ? 'keeps selling at zero (continue)' : 'stops at zero (deny)',
    s.stoq ? "on STOQ's preorder list" : "not on STOQ's preorder list",
    ...(addons === null ? [] : [`${addons} add-on card${addons === 1 ? '' : 's'}`]),
  ].join(', ');
}

function buildSurfaces(sources) {
  const mpv2Text = need(sources, MPV2);
  const ezyText = need(sources, EZY);

  // main-product-v2: stock line and buttons, the add-on note and Add All bar, the sticky button, and the bar's script.
  const m1 = segment(sources, MPV2, '<!-- Stock Status -->', '<div class="loading__spinner hidden">');
  const m2 = segment(sources, MPV2, '<p class="addon-preorder-note"', '<button type="button" class="addon-set-btn" id="add-complete-set">');
  const m3 = segment(sources, MPV2, '<div class="sticky-atc-mobile">', '</section>');
  const attr = (name) => {
    const all = [...mpv2Text.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))];
    if (all.length !== 1) throw new Drift(`${MPV2}: expected one ${name} attribute, found ${all.length}`);
    return all[0][1];
  };
  const mAttrs = { mainAvailable: attr('data-main-available'), mainPreorder: attr('data-main-preorder'), mainVariantId: attr('data-main-variant-id') };
  const syncSrc = functionSource(mpv2Text, 'syncStockStatus', MPV2);
  const mJs = `${functionSource(mpv2Text, 'mainIsPreorder', MPV2)}\n${syncSrc}\n${functionSource(mpv2Text, 'updateSetTotal', MPV2)}\nupdateSetTotal();`;
  // The runtime stock sync writes the label the model reads, in place of the Liquid line.
  if (!/getElementById\('stock-status-label'\)/.test(syncSrc)) throw new Drift(`${MPV2}: syncStockStatus no longer writes the visible stock line; the model reads it`);
  for (const id of ['stock-status', 'stock-status-label']) {
    const n = countOf(mpv2Text, new RegExp(`id="${id}"`));
    if (n !== 3) throw new Drift(`${MPV2}: expected the stock line's ${id} in the preorder, in-stock and sold-out branches, found ${n}`);
  }
  if (countOf(mpv2Text, /setCta\.style\.display\s*=\s*'flex'/) !== 1) throw new Drift(`${MPV2}: the Add All bar is shown from more than one place; model every place`);
  if (!/setCta\.style\.display\s*=\s*'flex'/.test(functionSource(mpv2Text, 'updateSetTotal', MPV2))) throw new Drift(`${MPV2}: the Add All bar is no longer shown by updateSetTotal`);
  if (countOf(mpv2Text, /preorderNote\.hidden\s*=/) !== 1) throw new Drift(`${MPV2}: the preorder note is toggled from more than one place`);

  // ezy-product: the is_preorder assign, stock line, form buttons, add-on note and bar, sticky bar, and renderAddons.
  const e1 = segment(sources, EZY, 'assign variant = product.selected_or_first_available_variant', '\n  endif', { inclusive: true, mode: 'lines' });
  const e2 = segment(sources, EZY, '<p class="ezy-pdp__stock', '<div class="ezy-pdp__opt">');
  const e3 = segment(sources, EZY, '{%- comment -%}STOQ preorder targets this form', '{%- for block in section.blocks -%}');
  const e4 = segment(sources, EZY, '<p class="ezy-sub" data-ezy-preorder-note hidden>', '<p class="ezy-pdp__msg"');
  const e5 = segment(sources, EZY, '<div class="ezy ezy-pdp__sticky" data-ezy-sticky>', '\n</div>', { inclusive: true });
  const renderAddons = (defs(ezyText).fns.get('renderAddons') || [])[0];
  if (!renderAddons || defs(ezyText).fns.get('renderAddons').length !== 1) throw new Drift(`${EZY}: expected one renderAddons()`);
  const guard = /if\s*\(([^;{}]*)\)\s*return;/.exec(renderAddons.body);
  if (!guard) throw new Drift(`${EZY}: renderAddons() no longer starts with its early return`);
  const bStart = find(renderAddons.body, 'wrap.hidden = false;', EZY);
  const bEnd = find(renderAddons.body, 'syncPreorderUi();', EZY, bStart) + 'syncPreorderUi();'.length;
  // Seeded add-ons render at load, before STOQ's config exists, so their Add All bar starts stale. STOQ then
  // publishes the list and the DOMContentLoaded listener resyncs the stock line and the Add All bar.
  const ready = /document\.addEventListener\(\s*'DOMContentLoaded'\s*,\s*([\w$]+)\s*\)/.exec(ezyText);
  if (!ready) throw new Drift(`${EZY}: the DOMContentLoaded listener is gone; model the page's real init order`);
  const eJs = `(function () {
${functionSource(ezyText, 'isMainPreorder', EZY)}
${functionSource(ezyText, 'syncStock', EZY)}
${functionSource(ezyText, 'syncPreorderUi', EZY)}
(function () { ${guard[0]}
${renderAddons.body.slice(bStart, bEnd)}
return true; })();
window._RestockRocketConfig = { cachedPreorderVariantIds: { preorder_variant_ids: preorderIds } };
${ready[1]}();
return true; })()`;
  if (countOf(ezyText, /\bbar\.hidden\s*=/) !== 1) throw new Drift(`${EZY}: the Add All bar is toggled from more than one place`);
  const clickAt = find(ezyText, "if (allBtn) allBtn.addEventListener('click'", EZY);
  const clickBody = ezyText.slice(clickAt, find(ezyText, '\n    });', EZY, clickAt));
  if (!/if\s*\(isMainPreorder\(\)\)\s*\{\s*syncPreorderUi\(\);\s*return;/.test(clickBody)) throw new Drift(`${EZY}: the Add All click no longer rechecks isMainPreorder(); a stale bar would post a mixed cart`);
  const addAllBar = /<div class="ezy-addons__all"[^>]*>/.exec(ezyText);
  if (!addAllBar) throw new Drift(`${EZY}: the Add All bar markup is gone`);
  for (const a of ['data-available', 'data-variant-id']) {
    if (!addAllBar[0].includes(`${a}=`)) throw new Drift(`${EZY}: the Add All bar must carry ${a}; isMainPreorder() reads it`);
  }

  const c1 = wholeSegment(sources, CARD_SNIPPET);
  const c2 = segment(sources, GRID, '{%- assign card_variant = product.selected_or_first_available_variant -%}', '<div class="product-card-body">');
  const c3 = segment(sources, EZY_CARD, '{%- assign card_variant = p.selected_or_first_available_variant -%}', '</li>', { inclusive: true });

  const segs = [m1, m2, m3, e1, e2, e3, e4, e5, c1, c2, c3];
  coverageGuard(sources, segs.concat(orderSegments(sources)));

  const claims = (text) => ({
    shipsToday: /ships today/i.test(text),
    preorderLabel: /pre-?order/i.test(text),
    soldOutLabel: /sold out|out of stock/i.test(text),
    text,
  });

  return [
    {
      name: 'main-product-v2', kind: 'pdp', addons: [0, 1, 2, 3], hasAddAll: true, segs: [m1, m2, m3],
      observe(s, productAvailable, addons) {
        const env = envFor(s, productAvailable);
        const t1 = render(m1, env);
        const t2 = render(m2, env);
        const t3 = render(m3, env);
        const noteTag = /<p class="addon-preorder-note"([^>]*)>/.exec(t2);
        const ctaTag = /<div class="addon-set-cta" id="addon-set-cta"([^>]*)>/.exec(t2);
        if (!noteTag || !ctaTag) throw new Drift(`${MPV2}: the add-on note or the Add All bar markup changed`);
        const dataset = { mainPrice: '4900' };
        for (const [k, tmpl] of Object.entries(mAttrs)) dataset[k] = renderTokens(liquidTokens(tmpl), env, MPV2);
        const elements = {};
        const ctx = {
          section: { dataset },
          window: { _RestockRocketConfig: { cachedPreorderVariantIds: { preorder_variant_ids: s.stoq ? [VARIANT_ID] : [] } } },
          grid: { querySelectorAll: () => Array.from({ length: addons }, (_, i) => ({ dataset: { price: '1500', variantId: String(900 + i) } })) },
          setCta: { style: { display: /display\s*:\s*none/i.test(attrsOf(ctaTag[1]).style || '') ? 'none' : '' } },
          preorderNote: { hidden: 'hidden' in attrsOf(noteTag[1]) },
          document: { getElementById: (id) => (elements[id] ||= { textContent: '', dataset: {}, style: {} }) },
          console: { log() {} },
        };
        vm.runInNewContext(mJs, ctx, { timeout: 1000 });
        // syncStockStatus() replaces the label the Liquid line rendered, exactly as it does in the browser.
        const label = elements['stock-status-label'];
        const stockLine = label && typeof label.textContent === 'string' ? label.textContent : '';
        const t1Text = stockLine ? t1.replace(/<span id="stock-status-label">[\s\S]*?<\/span>/, () => `<span>${stockLine}</span>`) : t1;
        const text = `${visibleText(t1Text)} ${visibleText(t3)}`;
        const c = claims(text);
        const noteShown = !ctx.preorderNote.hidden;
        return { ...c, preorderLabel: c.preorderLabel || noteShown, addAll: ctx.setCta.style.display !== 'none', note: noteShown };
      },
    },
    {
      name: 'ezy-product', kind: 'pdp', addons: [0, 1, 2, 3], hasAddAll: true, segs: [e1, e2, e3, e4, e5],
      observe(s, productAvailable, addons) {
        const env = envFor(s, productAvailable);
        render(e1, env);
        const t2 = render(e2, env);
        const t3 = render(e3, env);
        const t4 = render(e4, env);
        const t5 = render(e5, env);
        const barTag = /<div class="ezy-addons__all" data-ezy-addall-bar([^>]*)>/.exec(t4);
        const noteTag = /<p class="ezy-sub" data-ezy-preorder-note([^>]*)>/.exec(t4);
        if (!barTag || !noteTag) throw new Drift(`${EZY}: the Add All bar or note markup changed`);
        const barAttrs = attrsOf(barTag[1]);
        const note = { hidden: 'hidden' in attrsOf(noteTag[1]) };
        const stock = { className: '', textContent: '' };
        const ctx = {
          wrap: { hidden: true },
          addons: Array.from({ length: addons }, () => ({})),
          add: /<[^>]*\sdata-ezy-add(?=[\s>=])/.test(t3) ? {} : null,
          bar: { dataset: { preorder: barAttrs['data-preorder'], available: barAttrs['data-available'], variantId: barAttrs['data-variant-id'] }, hidden: 'hidden' in barAttrs },
          window: {},
          preorderIds: s.stoq ? [VARIANT_ID] : [],
          document: { querySelector: (sel) => (sel === '[data-ezy-preorder-note]' ? note : sel === '[data-ezy-stock]' ? stock : null) },
        };
        const ran = vm.runInNewContext(eJs, ctx, { timeout: 1000 }) === true;
        const c = claims(`${visibleText(stock.textContent ? t2.replace(/(<p class="ezy-pdp__stock[^>]*>)[\s\S]*?(<\/p>)/, (m, open, close) => `${open}${stock.textContent}${close}`) : t2)} ${visibleText(t3)} ${visibleText(t5)}`);
        const noteShown = ran && !note.hidden;
        return { ...c, preorderLabel: c.preorderLabel || noteShown, addAll: ran && !ctx.bar.hidden, note: noteShown };
      },
    },
    ...[['product-cards', c1], ['collection-product-grid-v7', c2], ['ezy-product-card', c3]].map(([name, seg]) => ({
      name, kind: 'card', addons: [null], hasAddAll: false, segs: [seg],
      observe(s, productAvailable) {
        return { ...claims(visibleText(render(seg, { ...envFor(s, productAvailable), preorder: themePreorder(s) }))), addAll: false };
      },
    })),
  ];
}

// Every stock claim and every preorder predicate in the theme must sit inside a modeled segment.
function coverageGuard(sources, segs) {
  for (const [file, text] of Object.entries(sources)) {
    if (!/\.(liquid|js)$/.test(file)) continue;
    const inside = (i) => segs.some((s) => s.file === file && i >= s.from && i < s.to);
    // The preorder predicate's signature; Dawn's "can still sell" checks (inventory_management != 'shopify' or ...) are not preorder labels.
    for (const [re, what] of [[/ships today/gi, 'a "ships today" claim'], [/inventory_quantity\s*<=\s*0\s+and\s+[\w.]+\.inventory_policy\s*==\s*'continue'/g, 'a preorder predicate']]) {
      for (const m of text.matchAll(re)) {
        if (!inside(m.index)) throw new Drift(`${file}:${lineOf(text, m.index)} has ${what} the model does not cover; add it as a surface`);
      }
    }
  }
}

function snippetAround(text, re) {
  const m = re.exec(text);
  if (!m) return '';
  return text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 40).trim();
}

function checkI1(sources, record, note) {
  const surfaces = buildSurfaces(sources);
  for (const surface of surfaces) {
    const scopes = [{ label: 'main', pick: (s) => s.available }];
    // Out of scope: a product that is available through another variant while the selected one is sold out (only a ?variant= URL reaches it).
    if (surface.kind === 'pdp') scopes.push({ label: 'other-variant', pick: () => true });
    for (const scope of scopes) {
      for (const s of STATES) {
        if (scope.label === 'other-variant' && s.available) continue;
        const productAvailable = scope.pick(s);
        const reachable = shopifyReachable(s);
        for (const addons of surface.addons) {
          const o = surface.observe(s, productAvailable, addons);
          const soldOut = !s.available;
          const sources_ = { 'sold out': soldOut, 'theme preorder': themePreorder(s), 'STOQ list': s.stoq };
          const where = `${describeState(s, addons)}${scope.label === 'other-variant' ? ', product still available through another variant' : ''}`;
          const put = (cell, ok, why) => {
            if (scope.label === 'other-variant') { if (!ok && reachable) note(cell, `${where}: ${why}`); return; }
            record(cell, ok, `${where}: ${why}`, reachable);
          };
          for (const [src, on] of Object.entries(sources_)) {
            if (on) put(`I1 ships-today | ${surface.name} | ${src}`, !o.shipsToday, `shows "${snippetAround(o.text, /ships today/i)}"`);
          }
          if (soldOut) {
            put(`I1 sold-out-wins | ${surface.name} | ${s.stoq ? 'STOQ list' : 'theme'}`, o.soldOutLabel && !o.preorderLabel,
              !o.soldOutLabel ? `no sold-out label; shows "${o.text.slice(0, 120)}"` : `labeled preorder too${o.note ? ' (the "Preorder items must be ordered separately" note is visible)' : `: "${snippetAround(o.text, /pre-?order/i)}"`}`);
          }
          if (surface.hasAddAll) {
            for (const src of ['theme preorder', 'STOQ list']) {
              // A sold-out main is left out of the set (`mainAvailable ? [mainVariantId] : []` in updateSetTotal, `if (!add) return`
              // in refreshAll), so it never shares one cart call with in-stock add-ons and STOQ has nothing to refuse.
              if (!sources_[src] || !s.available) continue;
              put(`I1 no-add-all | ${surface.name} | ${src}`, !o.addAll, 'the Add All bar is visible and would put the preorder item in one cart call with in-stock items');
            }
          }
          // Non-vacuity: an in-stock, non-preorder product page does claim stock and does offer Add All.
          if (scope.label === 'main' && surface.kind === 'pdp' && reachable && s.available && !themePreorder(s) && !s.stoq) {
            record(`I1 sanity-claims-stock | ${surface.name} | in stock`, o.shipsToday, `${where}: no "ships today" claim; the model lost the stock line`, true);
            if (addons >= 2) record(`I1 sanity-add-all-shows | ${surface.name} | in stock`, o.addAll, `${where}: Add All hidden; the model lost the bar`, true);
          }
        }
      }
    }
  }
  return surfaces;
}

// ---------------------------------------------------------------------------------------------------------------
// I2: the cart drawer quantity controls.

const CART_MUTATION_URL = /\/cart\/(add|change|update|clear)|cart_(add|change|update|clear)_url/;
const MUTATING_CALL = /\.updateQuantity\s*\(|(?<![\w$])(addToCart|addMultipleToCart)\s*\(|\.requestSubmit\s*\(|\.submit\s*\(\s*\)/g;
const USER_EVENTS = 'click|submit|keyup|keydown|keypress|mouseenter|mouseleave|mouseover|mouseout|focusout|focusin|focus|blur|input|change|transitionend|resize|scroll|pageshow|touchstart|touchend';

// Code that waits for a shopper's later click is not run by the reaction itself.
function stripUserListeners(text) {
  let out = text.replace(/\son(click|change|input|submit)\s*=\s*"[^"]*"/g, ' ');
  for (;;) {
    const m = new RegExp(`addEventListener\\(\\s*['"](${USER_EVENTS})['"]`).exec(out);
    if (!m) break;
    const open = m.index + 'addEventListener'.length;
    let close;
    try { close = matchClose(out, open); } catch { break; }
    out = out.slice(0, m.index) + ' '.repeat(close + 1 - m.index) + out.slice(close + 1);
  }
  return out;
}
function paramBodies(text, name) {
  const bodies = [];
  for (const m of text.matchAll(/\bfunction\s+([\w$]+)\s*\(([^)]*)\)/g)) {
    if (!m[2].split(',').map((p) => p.split('=')[0].trim()).includes(name)) continue;
    for (const c of text.matchAll(new RegExp(`(?<![\\w$.])${m[1]}\\s*\\(`, 'g'))) {
      if (/function\s+$/.test(text.slice(Math.max(0, c.index - 20), c.index))) continue;
      try {
        const open = c.index + c[0].length - 1;
        const r = resolveInline(text, open + 1);
        if (r) bodies.push(r);
        else {
          const close = matchClose(text, open);
          const comma = topComma(text, open + 1, close);
          const id = text.slice(open + 1, comma < 0 ? close : comma).trim();
          if (/^[\w$]+$/.test(id)) bodies.push(...(defs(text).fns.get(id) || []));
        }
      } catch { /* unreadable call site */ }
    }
  }
  return bodies;
}
function closure(sources, file, def, seen = new Set(), depth = 0) {
  const out = { mut: [], emits: new Set() };
  const key = `${file}@${def.start}`;
  if (seen.has(key) || depth > 10) return out;
  seen.add(key);
  const merge = (o) => { out.mut.push(...o.mut); o.emits.forEach((e) => out.emits.add(e)); };
  const text = stripUserListeners(def.body);
  for (const m of text.matchAll(/(?<![\w$])fetch\s*\(/g)) {
    try {
      const open = m.index + m[0].length - 1;
      const close = matchClose(text, open);
      const comma = topComma(text, open + 1, close);
      const url = text.slice(open + 1, comma < 0 ? close : comma).trim();
      if (CART_MUTATION_URL.test(url)) out.mut.push(`${file}: fetch(${url})`);
    } catch { /* unreadable fetch */ }
  }
  for (const m of text.matchAll(MUTATING_CALL)) out.mut.push(`${file}: ${m[0]}`);
  for (const m of text.matchAll(/new\s+CustomEvent\(\s*['"](cart:updated|cart:refresh)['"]/g)) out.emits.add(m[1]);
  for (const m of text.matchAll(/publish\(\s*PUB_SUB_EVENTS\.cartUpdate\s*,\s*(\{\s*source:\s*['"]([^'"]+)['"])?/g)) out.emits.add(`cartUpdate:${m[2] || '?'}`);
  if (/dispatchEvent\(\s*(new\s+Event\(\s*['"]change['"]|this\.changeEvent)/.test(text)) out.emits.add('change');

  const own = need(sources, file);
  const d = defs(own);
  // Follow a function only where it runs now: called, or handed to a timer, a promise or an array walk.
  // `debounce(this.onChange.bind(this))` only stores a handler for a later shopper event, so it is not followed.
  const runs = (start, end) =>
    /^\s*\(/.test(text.slice(end, end + 8)) ||
    /(setTimeout|setInterval|requestAnimationFrame|queueMicrotask|\.then|\.catch|\.finally|\.forEach|\.map|\.filter|\.some|\.every|\.reduce)\(\s*$/.test(text.slice(Math.max(0, start - 40), start));
  for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)/g)) {
    const name = m[1];
    if (KEYWORDS.has(name) || !runs(m.index, m.index + name.length)) continue;
    const bodies = d.fns.has(name) ? d.fns.get(name) : paramBodies(own, name);
    for (const b of bodies) merge(closure(sources, file, b, seen, depth + 1));
  }
  for (const m of text.matchAll(/this\.([\w$]+)/g)) {
    if (!runs(m.index, m.index + m[0].length)) continue;
    for (const b of d.methods.get(m[1]) || d.fns.get(m[1]) || []) merge(closure(sources, file, b, seen, depth + 1));
  }
  for (const m of text.matchAll(/ClickShadesUpsell\.([\w$]+)/g)) {
    const up = 'assets/upsell-config.js';
    for (const b of defs(need(sources, up)).fns.get(m[1]) || []) merge(closure(sources, up, b, seen, depth + 1));
  }
  return out;
}

// Every listener that runs because the cart changed: pub/sub cartUpdate, cart:updated, cart:refresh, and fetch wrappers.
function scanReactors(sources) {
  const reactors = [];
  for (const [file, text] of Object.entries(sources)) {
    if (!/\.(js|liquid)$/.test(file)) continue;
    const pats = [
      [/(?<![\w$.])subscribe\(\s*PUB_SUB_EVENTS\.cartUpdate\s*,/g, () => 'cartUpdate'],
      [/addEventListener\(\s*['"](cart:updated|cart:refresh)['"]\s*,/g, (m) => m[1]],
      [/window\.fetch\s*=\s*/g, () => 'fetch'],
    ];
    for (const [re, triggerOf] of pats) {
      for (const m of text.matchAll(re)) {
        const trigger = triggerOf(m);
        const at = m.index + m[0].length;
        const line = lineOf(text, m.index);
        let bodies = [];
        let handler = '';
        let r = null;
        try { r = resolveInline(text, at); } catch { r = null; }
        if (r) { bodies = [r]; handler = 'inline function'; }
        else {
          handler = text.slice(at, exprEnd(text, at)).trim();
          const ref = /^(this\.)?([\w$]+)(\.bind\([^)]*\))?$/.exec(handler);
          if (ref) {
            const d = defs(text);
            bodies = ref[1] ? d.methods.get(ref[2]) || d.fns.get(ref[2]) || [] : d.fns.get(ref[2]) || paramBodies(text, ref[2]);
          }
        }
        if (trigger === 'fetch' && !bodies.length) continue; // window.fetch = orig, a restore, not a wrapper
        let guard = [];
        if (bodies.length === 1) {
          const g = /^\{\s*(?:\/\/[^\n]*\n\s*)*if\s*\(/.exec(bodies[0].body);
          if (g) {
            try {
              const open = g[0].length - 1;
              const close = matchClose(bodies[0].body, open);
              const c = bodies[0].body.slice(open + 1, close);
              const next = bodies[0].body.slice(nextNonWs(bodies[0].body, close + 1));
              if (!c.includes('&&') && /^(\{\s*)?return\b/.test(next)) guard = [...c.matchAll(/\.source\s*===\s*['"]([^'"]+)['"]/g)].map((x) => x[1]);
            } catch { /* no guard */ }
          }
        }
        const facts = { mut: [], emits: new Set() };
        if (!bodies.length) facts.mut.push(`${file}:${line}: cannot resolve the handler ${JSON.stringify(handler.slice(0, 60))}; treated as unsafe`);
        for (const b of bodies) {
          const c = closure(sources, file, b);
          facts.mut.push(...c.mut);
          c.emits.forEach((e) => facts.emits.add(e));
        }
        reactors.push({ file, line, trigger, handler, guard, mut: [...new Set(facts.mut)], emits: [...facts.emits] });
      }
    }
  }
  return reactors;
}

function i2Facts(sources) {
  const cartJs = need(sources, 'assets/cart.js');
  const globalJs = need(sources, 'assets/global.js');
  const ci = classBody(cartJs, 'CartItems', 'assets/cart.js');
  const ctor = methodIn(ci, 'constructor');
  const conn = methodIn(ci, 'connectedCallback');
  const disc = methodIn(ci, 'disconnectedCallback');
  const onChange = methodIn(ci, 'onChange');
  const validate = methodIn(ci, 'validateQuantity');
  const update = methodIn(ci, 'updateQuantity');
  for (const [n, m] of Object.entries({ constructor: ctor, connectedCallback: conn, onChange, validateQuantity: validate, updateQuantity: update })) {
    if (!m) throw new Drift(`assets/cart.js: CartItems.${n} is gone`);
  }
  const listeners = [];
  for (const [where, m] of [['constructor', ctor], ['connectedCallback', conn]]) {
    for (const x of m.body.matchAll(/this\.addEventListener\(\s*['"]change['"]\s*,/g)) {
      const open = x.index + 'this.addEventListener'.length;
      const handler = m.body.slice(x.index + x[0].length, matchClose(m.body, open)).trim();
      const id = /^([\w$]+)/.exec(handler)?.[1];
      const debounced = /^debounce\(/.test(handler) || (!!id && new RegExp(`(?:const|let|var)\\s+${id}\\s*=\\s*debounce\\(`).test(m.body));
      listeners.push({ where, debounced, handler });
    }
  }
  const others = countOf(ci.text, /addEventListener\(\s*['"]change['"]/) - listeners.length;
  if (others) throw new Drift('assets/cart.js: CartItems adds a change listener outside constructor/connectedCallback; model it');
  const debounceSrc = functionSource(globalJs, 'debounce', 'assets/global.js');
  const ct = debounceSrc.indexOf('clearTimeout(');
  const debounceClears = ct >= 0 && ct < debounceSrc.indexOf('setTimeout(');
  const timer = /ON_CHANGE_DEBOUNCE_TIMER\s*=\s*(\d+)/.exec(need(sources, 'assets/constants.js'))?.[1];
  const updatesPerChange = countOf(onChange.body, /this\.validateQuantity\(/) * countOf(validate.body, /this\.updateQuantity\(/) + countOf(onChange.body, /this\.updateQuantity\(/);
  const postsPerUpdate = [...update.body.matchAll(/(?<![\w$])fetch\s*\(([^,)]*)/g)].filter((m) => CART_MUTATION_URL.test(m[1])).length;
  const rb = classBody(cartJs, 'CartRemoveButton', 'assets/cart.js');
  const removeUpdates = countOf(rb.text, /\.updateQuantity\(/);
  const qi = classBody(globalJs, 'QuantityInput', 'assets/global.js');
  const click = methodIn(qi, 'onButtonClick');
  if (!click) throw new Drift('assets/global.js: QuantityInput.onButtonClick is gone');
  const dispatchPerClick = countOf(click.body, /dispatchEvent\(/);
  const drawerItems = classBody(need(sources, 'assets/cart-drawer.js'), 'CartDrawerItems', 'assets/cart-drawer.js');
  for (const m of ['constructor', 'connectedCallback', 'onChange', 'validateQuantity', 'updateQuantity']) {
    if (methodIn(drawerItems, m)) throw new Drift(`assets/cart-drawer.js: CartDrawerItems overrides ${m}; the model only covers CartItems' version`);
  }
  const drawer = need(sources, 'snippets/cart-drawer.liquid');
  const a = drawer.indexOf('<cart-drawer-items');
  const z = drawer.indexOf('</cart-drawer-items>');
  for (const ctl of ['class="cart-quantity-select"', '<quantity-input', '<cart-remove-button']) {
    const i = drawer.indexOf(ctl);
    if (i < 0 || i < a || i > z) throw new Drift(`snippets/cart-drawer.liquid: ${ctl} is no longer inside <cart-drawer-items>`);
  }
  const emits = closure(sources, 'assets/cart.js', update).emits;
  return {
    listeners, debounceClears, timer: Number(timer), updatesPerChange, postsPerUpdate, removeUpdates, dispatchPerClick,
    subscribes: /subscribe\(\s*PUB_SUB_EVENTS\.cartUpdate/.test(conn.body), unsubscribes: !!disc && /this\.cartUpdateUnsubscriber\(\)/.test(disc.body),
    emits: [...emits],
  };
}

// Follow every event a finished POST raises through every listener. A listener that mutates the cart closes a loop.
function feedbackLoop(facts, reactors) {
  const queue = [...facts.emits, 'fetch'].map((e) => ({ e, chain: [`updateQuantity's POST /cart/change answers and raises ${e === 'fetch' ? 'the fetch wrappers' : e}`] }));
  const seen = new Set(queue.map((q) => q.e));
  while (queue.length) {
    const { e, chain } = queue.shift();
    if (e === 'change') return [...chain, "a 'change' event reaches CartItems and sends another POST"];
    for (const r of reactors) {
      const hit = e === 'fetch' ? r.trigger === 'fetch'
        : e.startsWith('cartUpdate:') ? r.trigger === 'cartUpdate' && !r.guard.includes(e.slice(11))
        : r.trigger === e;
      if (!hit) continue;
      const step = `${r.file}:${r.line} (${r.trigger} listener) runs`;
      if (r.mut.length) return [...chain, step, `and mutates the cart: ${r.mut[0]}`];
      for (const e2 of r.emits) {
        if (seen.has(e2)) continue;
        seen.add(e2);
        queue.push({ e: e2, chain: [...chain, `${step} and raises ${e2}`] });
      }
    }
  }
  return null;
}

// Every interleaving of one gesture with timers, answers, and detach/re-attach of <cart-drawer-items>.
// Bounds: a burst of up to 3 quantity changes inside one debounce window, or one remove click; up to 2 re-attaches.
function gestureSearch(f, loop) {
  const per = f.updatesPerChange * f.postsPerUpdate;
  const ctorL = f.listeners.filter((l) => l.where === 'constructor');
  const connL = f.listeners.filter((l) => l.where === 'connectedCallback');
  const starts = [];
  for (const burst of [1, 2, 3]) starts.push({ kind: 'quantity', left: burst, ls: [...ctorL, ...connL].map((l) => ({ d: l.debounced, p: 0 })), posts: 0, inflight: 0, connected: true, re: 0 });
  starts.push({ kind: 'remove', left: 1, ls: [...ctorL, ...connL].map((l) => ({ d: l.debounced, p: 0 })), posts: 0, inflight: 0, connected: true, re: 0 });
  let maxPosts = 0;
  let explored = 0;
  for (const s0 of starts) {
    const parent = new Map([[JSON.stringify(s0), null]]);
    const queue = [s0];
    while (queue.length) {
      const s = queue.shift();
      explored++;
      maxPosts = Math.max(maxPosts, s.posts);
      if (s.posts > 1) {
        const steps = [];
        for (let k = JSON.stringify(s); parent.get(k); k = parent.get(k).from) steps.unshift(parent.get(k).step);
        return { ok: false, explored, maxPosts, why: `${s0.kind === 'remove' ? 'one remove click' : `a burst of ${s0.left} quantity change${s0.left > 1 ? 's' : ''}`} sends ${s.posts} POSTs: ${steps.join('; ')}` };
      }
      const next = [];
      const clone = () => ({ ...s, ls: s.ls.map((l) => ({ ...l })) });
      if (s.left > 0 && s.connected && s.kind === 'quantity') {
        const n = clone();
        n.left--;
        for (const l of n.ls) for (let k = 0; k < f.dispatchPerClick; k++) {
          if (l.d) l.p = f.debounceClears ? 1 : l.p + 1;
          else { n.posts += per; n.inflight += per; }
        }
        next.push([n, `shopper taps +/- (QuantityInput.onButtonClick dispatches 'change'; ${n.ls.some((l) => !l.d) ? 'an undebounced CartItems listener posts at once' : 'CartItems debounces it'})`]);
      }
      if (s.left > 0 && s.connected && s.kind === 'remove') {
        const n = clone();
        n.left = 0;
        n.posts += f.removeUpdates * f.postsPerUpdate;
        n.inflight += f.removeUpdates * f.postsPerUpdate;
        next.push([n, 'shopper taps remove (CartRemoveButton calls updateQuantity(line, 0))']);
      }
      if (s.left > 0) { const n = clone(); n.left = 0; next.push([n, 'shopper stops']); }
      if (s.left === 0) {
        s.ls.forEach((l, i) => {
          if (!l.p) return;
          const n = clone();
          n.ls[i].p--;
          n.posts += per;
          n.inflight += per;
          next.push([n, `the ${f.timer} ms debounce timer fires: onChange -> validateQuantity -> updateQuantity -> POST /cart/change`]);
        });
      }
      if (s.connected && s.re < 2) { const n = clone(); n.connected = false; next.push([n, '<cart-drawer-items> is detached (disconnectedCallback)']); }
      if (!s.connected) {
        const n = clone();
        n.connected = true;
        n.re++;
        for (const l of connL) n.ls.push({ d: l.debounced, p: 0 });
        next.push([n, `<cart-drawer-items> is re-attached (connectedCallback${connL.length ? ' adds another change listener' : ''})`]);
      }
      if (s.inflight > 0) {
        const n = clone();
        n.inflight--;
        if (loop) { n.posts++; n.inflight++; }
        next.push([n, loop ? 'the POST answers and a cart listener sends another POST' : 'the POST answers (cart:updated, cartUpdate from cart-items)']);
      }
      for (const [n, step] of next) {
        const k = JSON.stringify(n);
        if (parent.has(k)) continue;
        parent.set(k, { from: JSON.stringify(s), step });
        queue.push(n);
      }
    }
  }
  return { ok: true, explored, maxPosts };
}

function checkI2(sources, record) {
  const facts = i2Facts(sources);
  const reactors = scanReactors(sources);
  const loop = feedbackLoop(facts, reactors);
  record('I2 no-feedback-loop | cart-drawer | every cart listener', !loop, loop ? loop.join(' -> ') : '', true);
  const g = gestureSearch(facts, !!loop);
  record('I2 one-post-per-gesture | cart-drawer | bursts, remove, re-attach', g.ok, g.why || '', true);
  record('I2 sanity-a-gesture-posts | cart-drawer | quantity change', g.maxPosts >= 1 && facts.postsPerUpdate >= 1, `no explored gesture reaches POST /cart/change (updateQuantity posts ${facts.postsPerUpdate}); the model lost the POST`, true);
  return { facts, reactors, explored: g.explored };
}

// ---------------------------------------------------------------------------------------------------------------
// I3: the car selector's title parser, run as written, on titles built from the store's real title shapes.

// Prefix sources: mock-products.json (Front Windscreen Wipers), the parser's own comment (Front Windscreen Wiper Blades),
// gates-shade product handles (Rear Side Windows Click Shades, Car Side Windows Sun Shades), cart-drawer.liquid (Front Windscreen Shade).
const PREFIXES = ['Front Windscreen Wipers', 'Front Windscreen Wiper Blades', 'Front Windscreen Wiper Blade', 'Rear Side Windows Click Shades', 'Rear Side Window Click Shades', 'Car Side Windows Sun Shades', 'Front Windscreen Shade', 'Front Windscreen Shades', 'Front Windscreen Sun Shade'];
const CHASSIS = ['', 'Mk8', 'W206', 'AN130'];
const LEAK = /\b(for|wipers?|blades?|shades?)\b/i;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function checkI3(sources, record) {
  const file = 'sections/car-selector.liquid';
  const text = need(sources, file);
  const fnSrc = functionSource(text, 'parseProductTitle', file);
  const ctx = {};
  vm.runInNewContext(`${fnSrc}\nthis.parse = parseProductTitle;`, ctx, { timeout: 1000 });
  const mapAt = findOnce(text, 'const brandCollections = {', file);
  const mapOpen = text.indexOf('{', mapAt);
  const brands = [...new Set([...text.slice(mapOpen, matchClose(text, mapOpen)).matchAll(/'[^']*'\s*:\s*'([^']+)'/g)].map((m) => m[1]))];
  if (!brands.includes('Volkswagen') || !brands.includes('Mercedes-Benz')) throw new Drift(`${file}: brandCollections no longer lists Volkswagen and Mercedes-Benz`);
  const spellings = (b) => (b === 'Volkswagen' ? ['Volkswagen', 'VW'] : b === 'Mercedes-Benz' ? ['Mercedes-Benz', 'Mercedes', 'Mercedes Benz'] : [b]);
  const canonical = (w) => (w === 'VW' ? 'Volkswagen' : /^Mercedes/.test(w) ? 'Mercedes-Benz' : w);
  const known = brands.flatMap(spellings).sort((a, b) => b.length - a.length);

  const corpus = new Map();
  for (const p of JSON.parse(need(sources, TITLE_CORPUS))) {
    const rest = String(p.title || '').replace(/^.*?\bfor\s+/, '');
    const spelled = known.find((k) => rest.toLowerCase().startsWith(k.toLowerCase() + ' ')) || rest.split(' ')[0];
    const tail = rest.slice(spelled.length).trim();
    const y = /(?:19[89]\d|20[0-3]\d)/.exec(tail);
    const model = (y ? tail.slice(0, y.index) : tail).replace(/\s+/g, ' ').replace(/[\s,;&/–-]+$/, '').trim();
    if (model) corpus.set(`${canonical(spelled)}|${model}`, { brand: canonical(spelled), model });
  }
  if (corpus.size < 20) throw new Drift(`${TITLE_CORPUS}: only ${corpus.size} usable titles`);
  corpus.set('Volkswagen|Golf', { brand: 'Volkswagen', model: 'Golf' });
  corpus.set('Mercedes-Benz|C-Class', { brand: 'Mercedes-Benz', model: 'C-Class' });

  const now = new Date().getFullYear();
  const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
  const YEARS = [['', []], ['2018 - 2026', span(2018, 2026)], ['2018-2026', span(2018, 2026)], ['2014 – 2024', span(2014, 2024)], ['2011 2012', span(2011, 2012)], ['2019', ['2019']], ['2019 ->', span(2019, now)], ['2019->', span(2019, now)]];

  let n = 0;
  const first = {};
  const fail = (cell, why) => { if (!first[cell]) first[cell] = why; };
  for (const { brand, model } of corpus.values()) {
    for (const spelled of spellings(brand)) for (const prefix of PREFIXES) for (const chassis of CHASSIS) for (const [years, expectYears] of YEARS) {
      const expectModel = chassis ? `${model} ${chassis}` : model;
      const title = [`${prefix} for ${spelled}`, expectModel, years].filter(Boolean).join(' ');
      const r = ctx.parse(title, brand);
      n++;
      const say = `parseProductTitle(${JSON.stringify(title)}, ${JSON.stringify(brand)}) gives model ${JSON.stringify(r.model)}, years [${r.years.join(',')}]`;
      if (!r.model || LEAK.test(r.model)) fail('I3 no-type-words', `${say}; it leaks "${(LEAK.exec(r.model) || [''])[0] || 'an empty model'}"`);
      if (new RegExp(`^(${spellings(brand).map(escapeRe).join('|')})\\b`, 'i').test(r.model)) fail('I3 no-make', `${say}; the make stays in the model`);
      if (r.model !== expectModel) fail('I3 model-exact', `${say}; expected ${JSON.stringify(expectModel)}`);
      if (JSON.stringify([...r.years]) !== JSON.stringify(expectYears)) fail('I3 years', `${say}; expected [${expectYears.join(',')}]`);
    }
  }
  for (const cell of ['I3 no-type-words', 'I3 no-make', 'I3 model-exact', 'I3 years']) {
    record(`${cell} | car-selector | generated titles`, !first[cell], first[cell] || '', true, n);
  }
  return { titles: n, models: corpus.size, brands: brands.length };
}

// ---------------------------------------------------------------------------------------------------------------
// I4: the homepage carousel puts in-stock top picks before preorders (MACL-66), and no script or workflow here
// can target a live Click Shades theme. No browser: the carousel's Liquid is run against product lists in memory.

// A Liquid subset wide enough for the carousel: for, if/elsif/else/unless, assign, break, continue, render and
// evaluated filters, so the handle de-dupe string behaves as it does in Shopify.
const RENDER_MARK = '\u0001';
const BLOCK_OPEN = new Set(['if', 'unless', 'for', 'capture', 'comment']);
const BLOCK_CLOSE = new Set(['endif', 'endunless', 'endfor', 'endcapture', 'endcomment']);
const tagName = (t) => (t.t === 'tag' ? t.v.split(/\s+/)[0] : '');

function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === sep && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

const FILTERS = {
  append: (v, a) => `${v ?? ''}${a ?? ''}`,
  prepend: (v, a) => `${a ?? ''}${v ?? ''}`,
  plus: (v, a) => Number(v || 0) + Number(a || 0),
  default: (v, a) => (v === null || v === undefined || v === '' || v === false ? a : v),
  size: (v) => (v && typeof v.length === 'number' ? v.length : 0),
  // A Shopify ProductsDrop iterates like a list but is not one: piping it into concat gives nothing back on the live
  // store (draft 158148984988, 2026-12-05), so the model drops it here too.
  concat: (v, a) => [...(isList(v) && !v.shopifyDrop ? v : []), ...(isList(a) && !a.shopifyDrop ? a : [])],
  downcase: (v) => String(v ?? '').toLowerCase(),
};

const isList = (v) => Array.isArray(v);
// A test fixture's product list, marked the way a Shopify drop behaves under a filter.
const drop = (list) => Object.assign([...list], { shopifyDrop: true });

function walk(path, from) {
  let cur = from;
  for (const part of path.split('.').filter(Boolean)) {
    if (cur === null || cur === undefined) return null;
    cur = cur[part];
  }
  return cur === undefined ? null : cur;
}

function liquidValue(expr, env) {
  const parts = splitTop(expr, '|');
  let v = liquidAtom(parts[0], env);
  for (const part of parts.slice(1)) {
    const m = /^\s*([\w-]+)\s*(?::\s*([\s\S]+?))?\s*$/.exec(part);
    if (!m) throw new Drift(`cannot read the Liquid filter ${JSON.stringify(part.trim())}`);
    if (!FILTERS[m[1]]) throw new Drift(`the model does not know the Liquid filter ${JSON.stringify(m[1])}; extend the checker`);
    v = FILTERS[m[1]](v, m[2] === undefined ? undefined : liquidValue(m[2], env));
  }
  return v;
}

function liquidAtom(expr, env) {
  const s = expr.trim();
  const m = /^([\w.]+)\[([^\]]+)\](\.[\w.]+)?$/.exec(s);
  if (m) {
    const base = walk(m[1], env);
    if (base === null || base === undefined) return null;
    return walk(m[3] || '', base[liquidValue(m[2], env)]);
  }
  return val(s, env);
}

function blockEnd(toks, openIdx, where) {
  let depth = 1;
  for (let k = openIdx + 1; k < toks.length; k++) {
    const n = tagName(toks[k]);
    if (BLOCK_OPEN.has(n)) depth++;
    else if (BLOCK_CLOSE.has(n) && --depth === 0) return k;
  }
  throw new Drift(`${where}: an if/unless/for block is not closed`);
}

function runLiquid(toks, env, where, sinks) {
  let out = '';
  let k = 0;
  while (k < toks.length) {
    const tk = toks[k];
    if (tk.t === 'text') { out += tk.v; k++; continue; }
    if (tk.t === 'out') { out += output(tk.v, env); k++; continue; }
    const name = tagName(tk);
    const arg = tk.v.slice(name.length).trim();
    if (name === 'assign') {
      const m = /^([\w-]+)\s*=\s*([\s\S]+)$/.exec(arg);
      if (!m) throw new Drift(`${where}: cannot read {% assign ${arg} %}`);
      env[m[1]] = liquidValue(m[2], env);
      k++;
      continue;
    }
    if (name === 'comment') { k = blockEnd(toks, k, where) + 1; continue; }
    if (name === 'break') return { out, signal: 'break' };
    if (name === 'continue') return { out, signal: 'continue' };
    if (name === 'if' || name === 'unless') {
      const end = blockEnd(toks, k, where);
      const branches = [];
      let depth = 0;
      let from = k + 1;
      let test = arg;
      let negate = name === 'unless';
      for (let j = k + 1; j < end; j++) {
        const n = tagName(toks[j]);
        if (BLOCK_OPEN.has(n)) depth++;
        else if (BLOCK_CLOSE.has(n)) depth--;
        else if (depth === 0 && (n === 'elsif' || n === 'else')) {
          branches.push({ test, negate, from, to: j });
          from = j + 1;
          negate = false;
          test = n === 'else' ? null : toks[j].v.slice(5).trim();
        }
      }
      branches.push({ test, negate, from, to: end });
      const hit = branches.find((b) => b.test === null || (b.negate ? !cond(b.test, env) : cond(b.test, env)));
      if (hit) {
        const r = runLiquid(toks.slice(hit.from, hit.to), env, where, sinks);
        out += r.out;
        if (r.signal) return { out, signal: r.signal };
      }
      k = end + 1;
      continue;
    }
    if (name === 'for') {
      const end = blockEnd(toks, k, where);
      const m = /^([\w-]+)\s+in\s+([\s\S]+)$/.exec(arg);
      if (!m) throw new Drift(`${where}: cannot read {% for ${arg} %}`);
      const list = liquidValue(m[2], env);
      if (!isList(list)) throw new Drift(`${where}: {% for ${arg} %} walks something that is not a list`);
      const previous = env[m[1]];
      for (let i = 0; i < list.length; i++) {
        env[m[1]] = list[i];
        env.forloop = { index: i + 1, index0: i, first: i === 0, last: i === list.length - 1, length: list.length };
        const r = runLiquid(toks.slice(k + 1, end), env, where, sinks);
        out += r.out;
        if (r.signal === 'break') break;
      }
      env[m[1]] = previous;
      delete env.forloop;
      k = end + 1;
      continue;
    }
    if (name === 'render') {
      const m = /^'([^']+)'\s*(?:,\s*([\s\S]+))?$/.exec(arg);
      if (!m) throw new Drift(`${where}: cannot read {% render ${arg} %}`);
      const args = {};
      for (const pair of splitTop(m[2] || '', ',').map((p) => p.trim()).filter(Boolean)) {
        const kv = /^([\w-]+)\s*:\s*([\s\S]+)$/.exec(pair);
        if (!kv) throw new Drift(`${where}: cannot read the render argument ${JSON.stringify(pair)}`);
        args[kv[1]] = liquidValue(kv[2], env);
      }
      sinks.renders.push({ snippet: m[1], args });
      out += `${RENDER_MARK}${m[1]}|${(args.product && args.product.handle) || ''}${RENDER_MARK}`;
      k++;
      continue;
    }
    throw new Drift(`${where}: the model does not understand {% ${tk.v.slice(0, 60)} %}; extend the checker`);
  }
  return { out, signal: null };
}

// The carousel's setup and its three passes, as one program the model can run.
function orderSegments(sources) {
  return [
    segment(sources, CARDS, '{%- assign max_cards = 8 -%}', '{%- comment -%} Pass 1:'),
    segment(sources, CARDS, '{%- comment -%} Pass 1:', '{%- endfor -%}', { inclusive: true }),
    segment(sources, CARDS, '{%- comment -%} Pass 2a:', '{%- comment -%} Pass 3:'),
    segment(sources, CARDS, '{%- if card_count < max_cards -%}', '    </div>'),
  ];
}

const CAROUSEL_WIPER = 'front-windscreen-wipers-for-vw-golf-mk7-200-2013-2022';

function cardProduct(handle, kind = 'in-stock') {
  const preorder = kind === 'preorder';
  const available = kind !== 'sold-out';
  return {
    handle,
    id: 100,
    url: `/products/${handle}`,
    title: handle,
    available,
    featured_image: null,
    price: 4900,
    compare_at_price: 0,
    metafields: {},
    selected_or_first_available_variant: {
      available,
      inventory_management: 'shopify',
      inventory_quantity: preorder ? 0 : 5,
      inventory_policy: preorder ? 'continue' : 'deny',
      price: 4900,
      compare_at_price: 0,
    },
  };
}

const products = (...specs) => specs.map((spec) => (typeof spec === 'string' ? cardProduct(spec) : cardProduct(spec.handle, spec.kind)));

// Each case is a store state; the assertion reads the rendered card handles in order.
const ORDER_CASES = [
  {
    cell: 'I4 in-stock-first | product-cards | six preorders, two in stock',
    primary: products(
      { handle: 'pre-1', kind: 'preorder' },
      { handle: 'pre-2', kind: 'preorder' },
      { handle: 'pre-3', kind: 'preorder' },
      { handle: 'pre-4', kind: 'preorder' },
      { handle: 'pre-5', kind: 'preorder' },
      { handle: 'pre-6', kind: 'preorder' },
      'pick-1',
      'pick-2',
    ),
    assert(h) {
      if (h.length !== 8) return `rendered ${h.length} cards, expected 8`;
      const firstPreorder = h.findIndex((x) => x.startsWith('pre-'));
      return firstPreorder === 2 ? '' : `the first preorder is card ${firstPreorder + 1}; in-stock cards come first`;
    },
  },
  {
    cell: 'I4 no-duplicate | product-cards | handles in both collections',
    primary: products('pick-1', 'pick-2', 'pick-3'),
    all: products('pick-1', 'pick-2', 'pick-3', 'pick-4'),
    assert(h) {
      if (h.length !== 4) return `rendered ${h.length} cards, expected 4`;
      return new Set(h).size === h.length ? '' : `a handle renders twice: ${h.join(', ')}`;
    },
  },
  {
    cell: 'I4 backfill-before-preorders | product-cards | in-stock catalogue products',
    primary: products('pick-1', { handle: 'pre-1', kind: 'preorder' }),
    all: products('pick-1', { handle: 'pre-1', kind: 'preorder' }, 'pick-2', 'pick-3'),
    assert(h) {
      if (h.join(',') !== 'pick-1,pick-2,pick-3,pre-1') return `backfilled as ${h.join(', ')}, expected the in-stock three, then the preorder`;
      return '';
    },
  },
  {
    cell: 'I4 never-empty | product-cards | preorders only',
    primary: products({ handle: 'pre-1', kind: 'preorder' }, { handle: 'pre-2', kind: 'preorder' }, { handle: 'pre-3', kind: 'preorder' }),
    assert(h) {
      return h.length === 3 ? '' : `rendered ${h.length} cards from a preorder-only collection, expected all 3 rather than an empty row`;
    },
  },
  {
    cell: 'I4 cap | product-cards | twelve in stock',
    primary: products(...Array.from({ length: 12 }, (_, i) => `pick-${i + 1}`)),
    assert(h) {
      if (h.length !== 8) return `rendered ${h.length} cards, expected the cap of 8`;
      return new Set(h).size === 8 ? '' : `a handle renders twice: ${h.join(', ')}`;
    },
  },
  {
    cell: 'I4 excluded-handle | product-cards | the Golf Mk7 wiper',
    primary: products(CAROUSEL_WIPER, 'pick-1'),
    assert(h) {
      if (h.includes(CAROUSEL_WIPER)) return `rendered the excluded ${CAROUSEL_WIPER}`;
      return h.length === 1 ? '' : `rendered ${h.join(', ')}, expected only pick-1`;
    },
  },
  {
    cell: 'I4 blank-collection | product-cards | no collection set',
    collection: '',
    all: products('pick-1', { handle: 'pre-1', kind: 'preorder' }, 'pick-2'),
    assert(h) {
      return h.join(',') === 'pick-1,pick-2,pre-1' ? '' : `rendered ${h.join(', ')}, expected the in-stock two, then the preorder`;
    },
  },
  {
    cell: 'I4 shade-backfill | product-cards | wipers stay out of the Shades homepage',
    primary: products('pick-1'),
    all: products('pick-1', 'front-windscreen-wipers-for-toyota-hilux-2018', 'pick-2'),
    assert(h) {
      if (h.some((x) => x.includes('wiper'))) return `backfilled with a wiper: ${h.join(', ')}`;
      return h.join(',') === 'pick-1,pick-2' ? '' : `rendered ${h.join(', ')}, expected pick-1, pick-2`;
    },
  },
  {
    // The live store on 2026-12-05: collections.all.products is 50 preorders and the configured collection brings
    // preorders, so only car-window-shades holds shades on the shelf. Pass 2 must reach for it first.
    cell: 'I4 shades-first-backfill | product-cards | the whole catalogue is preorders',
    primary: products({ handle: 'pre-1', kind: 'preorder' }, { handle: 'pre-2', kind: 'preorder' }, { handle: 'pre-3', kind: 'preorder' }, { handle: 'pre-4', kind: 'preorder' }, { handle: 'pre-5', kind: 'preorder' }),
    all: products(...Array.from({ length: 50 }, (_, i) => ({ handle: `pre-${i + 1}`, kind: 'preorder' }))),
    shades: products(...Array.from({ length: 11 }, (_, i) => `shade-${i + 1}`)),
    assert(h) {
      if (h.length !== 8) return `rendered ${h.length} cards, expected 8`;
      const stale = h.filter((x) => x.startsWith('pre-'));
      if (stale.length) return `${stale.length} preorder cards reached the homepage: ${h.join(', ')}`;
      return h.every((x) => x.startsWith('shade-')) ? '' : `rendered ${h.join(', ')}, expected 8 shade cards`;
    },
  },
];

function renderCarousel(segments, testCase) {
  const collection = testCase.collection === undefined ? 'top-picks' : testCase.collection;
  const collections = { all: { products: drop(testCase.all || testCase.primary) } };
  if (collection) collections[collection] = { products: drop(testCase.primary) };
  collections['car-window-shades'] = { products: drop(testCase.shades || []) };
  const env = { section: { settings: { collection } }, collections };
  const sinks = { renders: [] };
  const result = runLiquid(liquidTokens(segments.map((s) => s.text).join('\n')), env, CARDS, sinks);
  if (result.signal) throw new Drift(`${CARDS}: the carousel model ran into a stray {% ${result.signal} %}`);
  const handles = [...result.out.matchAll(/\u0001([^\u0001]*)\u0001/g)].map((m) => m[1].split('|')[1]);
  return { handles, renders: sinks.renders };
}

// The one step of a workflow that refuses a live theme, isolated from its neighbours.
function workflowStep(text, name) {
  const start = text.indexOf(`- name: ${name}`);
  if (start < 0) throw new Drift(`cannot find the "${name}" step`);
  const next = text.indexOf('- name: ', start + 1);
  return { at: start, body: text.slice(start, next < 0 ? text.length : next) };
}

const WORKFLOWS = [
  { file: GATES_WORKFLOW, after: 'Run every gates*.mjs', what: 'the gate run' },
  { file: SHOT_WORKFLOW, after: 'Take the picture', what: 'the screenshot' },
];

function checkI4(sources, record) {
  const section = need(sources, CARDS);
  const snippet = need(sources, CARD_SNIPPET);
  const segments = orderSegments(sources);

  for (const testCase of ORDER_CASES) {
    const { handles } = renderCarousel(segments, testCase);
    const why = testCase.assert(handles);
    record(testCase.cell, !why, why ? `${why}; rendered ${handles.join(', ') || 'nothing'}` : '', true, handles.length || 1);
  }

  // One copy of the card markup, in the snippet, rendered by every pass.
  const markup = ['class="product-carousel-card"', 'class="product-card-image"', 'class="product-card-body"', 'class="product-card-btn'];
  const keptInSection = markup.filter((m) => section.includes(m));
  const missingInSnippet = markup.filter((m) => !snippet.includes(m));
  record('I4 one-card-markup | product-cards | card markup', keptInSection.length + missingInSnippet.length === 0,
    [...keptInSection.map((m) => `the section still holds ${m}`), ...missingInSnippet.map((m) => `${CARD_SNIPPET} is missing ${m}`)].join('; '));

  const renderCalls = countOf(section, /render 'product-carousel-card'/);
  const preorderArgs = countOf(section, /preorder: is_card_preorder/);
  const predicates = countOf(section, /inventory_quantity\s*<=\s*0\s+and\s+card_variant\.inventory_policy\s*==\s*'continue'/);
  record('I4 card-renders | product-cards | one card snippet, one stock rule per pass',
    renderCalls === 4 && preorderArgs === 4 && predicates === 4,
    `the section holds ${renderCalls} card renders, ${preorderArgs} preorder arguments and ${predicates} stock rules; expected 4 of each`);

  // Pass 2 reaches for two collections through native loops. `| concat:` never comes near them: collection.products is
  // a Shopify ProductsDrop, and the live draft held 11 in-stock shades while the concat rendered none of them.
  const shadeAt = section.search(/{%-\s*for product in collections\['car-window-shades'\]\.products\s*-%}/);
  const allAt = section.search(/{%-\s*for product in collections\.all\.products\s*-%}/);
  const loopProblems = [];
  if (shadeAt < 0) loopProblems.push("no {% for product in collections['car-window-shades'].products %} loop");
  if (allAt < 0) loopProblems.push('no {% for product in collections.all.products %} loop');
  if (shadeAt >= 0 && allAt >= 0 && allAt < shadeAt) loopProblems.push('the catalogue loop sits before the car-window-shades loop');
  record('I4 native-backfill | product-cards | car-window-shades loop, then catalogue loop', loopProblems.length === 0, loopProblems.join('; '));

  const concatProblems = [...section.matchAll(/\|\s*concat\s*:/g)].flatMap((m) => {
    const assignAt = section.lastIndexOf('{%- assign', m.index);
    const statement = assignAt < 0 ? '' : section.slice(assignAt + '{%- assign'.length, m.index);
    if (!/\.products\b/.test(statement)) return [];
    return [`${CARDS}:${lineOf(section, m.index)} pipes${statement.replace(/\s+/g, ' ')} into concat; a Shopify ProductsDrop gives nothing back`];
  });
  record('I4 no-concat | product-cards | a ProductsDrop never meets concat', concatProblems.length === 0, concatProblems.join('; '));

  // No live theme is ever a target: both ids are refused before any page is opened.
  for (const { file, after, what } of WORKFLOWS) {
    const text = need(sources, file);
    const refuse = workflowStep(text, 'Refuse the live themes');
    const later = workflowStep(text, after);
    const missing = [LIVE_THEME, OLD_LIVE_THEME].filter((id) => !refuse.body.includes(id));
    const problems = missing.map((id) => `the refusal does not name ${id}`);
    if (!/exit 2/.test(refuse.body)) problems.push('the refusal does not exit 2');
    if (refuse.at > later.at) problems.push(`the refusal sits after ${what}`);
    record(`I4 live-guard | ${path.basename(file)} | live themes`, problems.length === 0, problems.join('; '));
  }

  const guard = need(sources, GUARD_MODULE);
  const listed = (/export const LIVE_THEMES = \[([^\]]*)\]/.exec(guard) || ['', ''])[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
  const guardProblems = [LIVE_THEME, OLD_LIVE_THEME].filter((id) => !listed.includes(id)).map((id) => `${GUARD_MODULE} does not refuse ${id}`);
  if (!/process\.exit\(2\)/.test(guard)) guardProblems.push(`${GUARD_MODULE} does not exit 2`);
  record('I4 live-guard | live-theme-guard.mjs | live themes', guardProblems.length === 0, guardProblems.join('; '));

  const scriptProblems = [];
  for (const file of gateScripts()) {
    const text = need(sources, file);
    if (!/refuseLiveTheme\(THEME\)/.test(text)) scriptProblems.push(`${file} never calls refuseLiveTheme(THEME)`);
    if (text.includes(LIVE_THEME) || text.includes(OLD_LIVE_THEME)) scriptProblems.push(`${file} hardcodes a live theme id instead of the guard`);
  }
  const shotText = need(sources, SHOT_SCRIPT);
  if (!/refuseLiveTheme\(theme\)/.test(shotText)) scriptProblems.push(`${SHOT_SCRIPT} never calls refuseLiveTheme(theme)`);
  record('I4 live-guard | gates scripts | every gates*.mjs and shot.mjs', scriptProblems.length === 0, scriptProblems.join('; '), true, gateScripts().length + 1);

  const promote = need(sources, PROMOTE);
  const promoteProblems = [];
  if (!/^LIVE=158330912924$/m.test(promote)) promoteProblems.push(`LIVE is not ${LIVE_THEME}`);
  if (!/^BACKUP=149894070428$/m.test(promote)) promoteProblems.push(`BACKUP is not ${OLD_LIVE_THEME}`);
  if (!/^QA="\$\{EZY_QA_THEME:-\}"$/m.test(promote)) promoteProblems.push('QA does not come from EZY_QA_THEME');
  if (/^QA=\d+$/m.test(promote)) promoteProblems.push('QA is a fixed id, so a promotion can target a live theme');
  const caseBlock = (/case "\$QA" in([\s\S]*?)esac/.exec(promote) || ['', ''])[1].split('\n').map((l) => l.trim());
  for (const name of ['$LIVE', '$BACKUP']) {
    if (!caseBlock.some((l) => l.startsWith(`"${name}")`) && l.includes('exit 2'))) promoteProblems.push(`no exit 2 refusal for ${name}`);
  }
  record('I4 live-guard | promote-qa.sh | live themes', promoteProblems.length === 0, promoteProblems.join('; '));

  const push = need(sources, PUSH_DRAFT);
  const pushProblems = [];
  if (!/^LIVE=158330912924$/m.test(push)) pushProblems.push(`LIVE is not ${LIVE_THEME}`);
  if (!/^BACKUP=149894070428$/m.test(push)) pushProblems.push(`BACKUP is not ${OLD_LIVE_THEME}`);
  const guardLine = push.split('\n').find((l) => l.startsWith('if ') && l.includes('exit 2'));
  if (!guardLine || !guardLine.includes('"$LIVE"') || !guardLine.includes('"$BACKUP"')) pushProblems.push('the refusal does not test both live ids before exit 2');
  record('I4 live-guard | push-draft.sh | live themes', pushProblems.length === 0, pushProblems.join('; '));

  const notes = need(sources, 'CLAUDE.md');
  const line = (needle) => notes.split('\n').find((l) => l.includes(needle)) || '';
  const noteProblems = [];
  if (!/live/i.test(line(LIVE_THEME))) noteProblems.push(`CLAUDE.md does not call ${LIVE_THEME} live`);
  if (!/archiv|backup|previous/i.test(line(OLD_LIVE_THEME))) noteProblems.push(`CLAUDE.md does not call ${OLD_LIVE_THEME} the archived backup`);
  if (!/draft/i.test(line(DRAFT_THEME))) noteProblems.push(`CLAUDE.md does not call ${DRAFT_THEME} the draft`);
  record('I4 live-guard | CLAUDE.md | theme roles', noteProblems.length === 0, noteProblems.join('; '));

  return { cases: ORDER_CASES.length, guards: WORKFLOWS.length + 5 };
}

// ---------------------------------------------------------------------------------------------------------------

function runAll(sources) {
  const cells = new Map();
  const notes = new Map();
  const record = (id, ok, why, reachable = true, count = 1) => {
    if (!cells.has(id)) cells.set(id, { id, ok: true, checked: 0, failures: 0, why: '', unreachable: 0 });
    const c = cells.get(id);
    if (!reachable) { if (!ok) c.unreachable++; return; }
    c.checked += count;
    if (!ok) { c.failures++; if (c.ok) { c.ok = false; c.why = why; } }
  };
  const note = (id, why) => { if (!notes.has(id)) notes.set(id, { count: 0, why }); notes.get(id).count++; };
  const surfaces = checkI1(sources, record, note);
  const i2 = checkI2(sources, record);
  const i3 = checkI3(sources, record);
  const i4 = checkI4(sources, record);
  return { cells, notes, surfaces, i2, i3, i4 };
}

function printReport(res) {
  const reachable = STATES.filter(shopifyReachable).length;
  console.log(`I1  ${STATES.length} variant states (${reachable} reachable under Shopify's availability rule) x add-on counts 0-3, on ${res.surfaces.map((s) => s.name).join(', ')}`);
  for (const s of res.surfaces) for (const seg of s.segs) console.log(`    modeled ${seg.file}:${seg.line} (${seg.text.split('\n').length} lines)`);
  const f = res.i2.facts;
  console.log(`I2  CartItems change listeners: ${f.listeners.map((l) => `${l.where} ${l.debounced ? 'debounced' : 'NOT debounced'}`).join(', ')}; debounce clears the pending timer: ${f.debounceClears}; ON_CHANGE_DEBOUNCE_TIMER ${f.timer} ms`);
  console.log(`    updateQuantity per change: ${f.updatesPerChange}; POSTs per updateQuantity: ${f.postsPerUpdate}; remove click updates: ${f.removeUpdates}; change events per +/- tap: ${f.dispatchPerClick}; on answer raises: ${f.emits.join(', ')}`);
  console.log(`    ${res.i2.reactors.length} cart listeners, ${res.i2.explored} gesture states explored`);
  for (const r of res.i2.reactors) console.log(`    listener ${r.file}:${r.line} ${r.trigger}${r.guard.length ? ` (ignores source ${r.guard.join(', ')})` : ''}: ${r.mut.length ? `MUTATES ${r.mut[0]}` : 'reads only'}${r.emits.length ? `, raises ${r.emits.join(', ')}` : ''}`);
  console.log(`I3  ${res.i3.titles} generated titles from ${res.i3.models} make/model pairs, ${PREFIXES.length} prefixes, ${res.i3.brands} brand collections`);
  console.log(`I4  ${res.i4.cases} carousel product sets run through ${CARDS}, ${res.i4.guards} live-theme refusals checked`);
  console.log('');
  let bad = 0;
  for (const c of res.cells.values()) {
    if (c.ok) console.log(`PASS  ${c.id}  (${c.checked} checked${c.unreachable ? `; ${c.unreachable} break only in states Shopify cannot produce` : ''})`);
    else { bad++; console.log(`FAIL  ${c.id}  (${c.failures} of ${c.checked} break)\n      counterexample: ${c.why}`); }
  }
  for (const [id, n] of res.notes) console.log(`NOTE  ${id}  outside the verified scope (${n.count} states): ${n.why}`);
  console.log(`\n${res.cells.size - bad}/${res.cells.size} checks pass`);
  return bad;
}

// Each mutant breaks the real source text in memory; the named check must then fail.
const MUTANTS = [
  { id: 'M1', cell: 'I1 ships-today | main-product-v2 | theme preorder', what: 'the shade page preorder predicate stops flagging a preorder variant',
    edits: [[MPV2, "if main_variant.available and main_variant.inventory_management == 'shopify' and main_variant.inventory_quantity <= 0 and main_variant.inventory_policy == 'continue'", 'if false']] },
  { id: 'M2', cell: 'I1 ships-today | ezy-product | theme preorder', what: 'the wiper page preorder predicate stops flagging a preorder variant',
    edits: [[EZY, "if variant.available and variant.inventory_management == 'shopify' and variant.inventory_quantity <= 0 and variant.inventory_policy == 'continue'", 'if false']] },
  { id: 'M3', cell: 'I1 sold-out-wins | ezy-product-card | theme', what: 'the card preorder predicate drops "available" and "continue" (preorder = nothing on hand)',
    edits: [[EZY_CARD, "card_variant.available and card_variant.inventory_management == 'shopify' and card_variant.inventory_quantity <= 0 and card_variant.inventory_policy == 'continue'", "card_variant.inventory_management == 'shopify' and card_variant.inventory_quantity <= 0"]] },
  { id: 'M4', cell: 'I1 no-add-all | main-product-v2 | theme preorder', what: 'updateSetTotal stops checking mainIsPreorder()',
    edits: [[MPV2, 'if (mainIsPreorder()) {', 'if (false) {']] },
  { id: 'M5', cell: 'I1 no-add-all | main-product-v2 | STOQ list', what: "mainIsPreorder stops reading STOQ's preorder list",
    edits: [[MPV2, 'return ids.map(String).includes(String(section.dataset.mainVariantId));', 'return false;']] },
  { id: 'M6', cell: 'I1 no-add-all | ezy-product | theme preorder', what: 'renderAddons always shows the Add All bar',
    edits: [[EZY, 'bar.hidden = preorder;', 'bar.hidden = false;']] },
  { id: 'M7', cell: 'I2 one-post-per-gesture | cart-drawer | bursts, remove, re-attach', what: 'CartItems drops the debounce around onChange',
    edits: [['assets/cart.js', 'const debouncedOnChange = debounce((event) => {\n      this.onChange(event);\n    }, ON_CHANGE_DEBOUNCE_TIMER);', 'const debouncedOnChange = (event) => {\n      this.onChange(event);\n    };']] },
  { id: 'M8', cell: 'I2 one-post-per-gesture | cart-drawer | bursts, remove, re-attach', what: 'debounce() stops clearing the pending timer',
    edits: [['assets/global.js', 'clearTimeout(t);', '']] },
  { id: 'M9', cell: 'I2 one-post-per-gesture | cart-drawer | bursts, remove, re-attach', what: 'the change listener moves into connectedCallback, so every re-attach adds one',
    edits: [
      ['assets/cart.js', "    this.addEventListener('change', debouncedOnChange.bind(this));\n", ''],
      ['assets/cart.js', '  connectedCallback() {\n    this.cartUpdateUnsubscriber = subscribe(', "  connectedCallback() {\n    this.addEventListener('change', debounce((event) => { this.onChange(event); }, ON_CHANGE_DEBOUNCE_TIMER));\n    this.cartUpdateUnsubscriber = subscribe("],
    ] },
  { id: 'M10', cell: 'I2 no-feedback-loop | cart-drawer | every cart listener', what: "the header's cart:updated listener posts to /cart/change",
    edits: [['sections/ezy-header.liquid', 'function refreshCount(event) {', "function refreshCount(event) {\n      fetch('/cart/change.js', { method: 'POST', body: '{}' });"]] },
  { id: 'M11', cell: 'I3 no-type-words | car-selector | generated titles', what: 'the title prefix pattern forgets "Wiper Blades"',
    edits: [['sections/car-selector.liquid', '(?:Shades?|Wipers?|Wiper Blades?)', '(?:Shades?|Wipers?)']] },
  { id: 'M12', cell: 'I3 no-make | car-selector | generated titles', what: 'the parser forgets that VW means Volkswagen',
    edits: [['sections/car-selector.liquid', "if (brandKey === 'volkswagen') brandNames.push('VW');", '']] },
  { id: 'M13', cell: 'I3 years | car-selector | generated titles', what: 'the year range pattern forgets the en dash',
    edits: [['sections/car-selector.liquid', '/^(\\d{4})\\s*[-–]\\s*(\\d{4})/', '/^(\\d{4})\\s*[-]\\s*(\\d{4})/']] },
  { id: 'M14', cell: 'I1 sold-out-wins | main-product-v2 | STOQ list', what: "mainIsPreorder trusts STOQ's list for a sold-out shade",
    edits: [[MPV2, "if (section.dataset.mainAvailable !== 'true') return false;", 'if (false) return false;']] },
  { id: 'M15', cell: 'I1 ships-today | main-product-v2 | STOQ list', what: 'the runtime stock sync stops rewriting the visible line',
    edits: [[MPV2, "label.textContent = 'Available for preorder. Ships when restocked.';", '/* the stock line keeps whatever Liquid rendered */']] },
  { id: 'M16', cell: 'I1 sold-out-wins | ezy-product | STOQ list', what: "isMainPreorder trusts STOQ's list for a sold-out wiper",
    edits: [[EZY, "if (!bar || bar.dataset.available !== 'true') return false;", 'if (!bar) return false;']] },
  { id: 'M17', cell: 'I1 no-add-all | ezy-product | STOQ list', what: "the wiper page preorder predicate stops reading STOQ's list",
    edits: [[EZY, 'return ids.map(String).indexOf(String(bar.dataset.variantId)) > -1;', 'return false;']] },
  { id: 'M18', cell: 'I1 no-add-all | ezy-product | STOQ list', what: 'the DOMContentLoaded listener resyncs only the stock line, not the Add All bar',
    edits: [[EZY, "document.addEventListener('DOMContentLoaded', syncPreorderUi);", "document.addEventListener('DOMContentLoaded', syncStock);"]] },
  { id: 'M19', cell: 'I4 in-stock-first | product-cards | six preorders, two in stock', what: 'pass 1 stops skipping preorders, so they render first again',
    edits: [[CARDS, "        {%- unless product.available -%}{%- continue -%}{%- endunless -%}\n        {%- if is_card_preorder -%}{%- continue -%}{%- endif -%}", '        {%- unless product.available -%}{%- continue -%}{%- endunless -%}']] },
  { id: 'M20', cell: 'I4 no-duplicate | product-cards | handles in both collections', what: 'the catalogue backfill stops skipping handles the first pass already rendered',
    edits: [[CARDS, "        {%- for product in collections.all.products -%}\n          {%- if card_count >= max_cards -%}{%- break -%}{%- endif -%}\n          {%- if product.handle == excluded_handle -%}{%- continue -%}{%- endif -%}\n          {%- if product.handle contains 'wiper' -%}{%- continue -%}{%- endif -%}\n          {%- assign handle_key = ',' | append: product.handle | append: ',' -%}\n          {%- if rendered_handles contains handle_key -%}{%- continue -%}{%- endif -%}", "        {%- for product in collections.all.products -%}\n          {%- if card_count >= max_cards -%}{%- break -%}{%- endif -%}\n          {%- if product.handle == excluded_handle -%}{%- continue -%}{%- endif -%}\n          {%- if product.handle contains 'wiper' -%}{%- continue -%}{%- endif -%}"]] },
  { id: 'M21', cell: 'I4 cap | product-cards | twelve in stock', what: 'pass 1 stops stopping at the card cap',
    edits: [[CARDS, '{%- for product in primary_products -%}\n        {%- if card_count >= max_cards -%}{%- break -%}{%- endif -%}', '{%- for product in primary_products -%}']] },
  { id: 'M22', cell: 'I4 excluded-handle | product-cards | the Golf Mk7 wiper', what: 'the card exclusion no longer names the Golf Mk7 wiper',
    edits: [[CARDS, "{%- assign excluded_handle = 'front-windscreen-wipers-for-vw-golf-mk7-200-2013-2022' -%}", "{%- assign excluded_handle = 'none' -%}"]] },
  { id: 'M23', cell: 'I4 live-guard | gates.yml | live themes', what: 'the gate workflow forgets the live theme and refuses only the archived one',
    edits: [[GATES_WORKFLOW, 'for id in 158330912924 149894070428; do', 'for id in 149894070428; do']] },
  { id: 'M24', cell: 'I4 live-guard | promote-qa.sh | live themes', what: 'QA promotion stops refusing the live theme',
    edits: [[PROMOTE, '  "$LIVE") echo "Refusing: $LIVE is the live ClickShades theme. Set EZY_QA_THEME to a fresh unpublished theme id." >&2; exit 2 ;;\n', '']] },
  { id: 'M25', cell: 'I4 live-guard | live-theme-guard.mjs | live themes', what: 'the shared guard drops the live theme and keeps only the archived one',
    edits: [[GUARD_MODULE, "export const LIVE_THEMES = ['158330912924', '149894070428'];", "export const LIVE_THEMES = ['149894070428'];"]] },
  { id: 'M26', cell: 'I4 shade-backfill | product-cards | wipers stay out of the Shades homepage', what: 'the catalogue backfill stops skipping wiper products',
    edits: [[CARDS, "        {%- for product in collections.all.products -%}\n          {%- if card_count >= max_cards -%}{%- break -%}{%- endif -%}\n          {%- if product.handle == excluded_handle -%}{%- continue -%}{%- endif -%}\n          {%- if product.handle contains 'wiper' -%}{%- continue -%}{%- endif -%}", "        {%- for product in collections.all.products -%}\n          {%- if card_count >= max_cards -%}{%- break -%}{%- endif -%}\n          {%- if product.handle == excluded_handle -%}{%- continue -%}{%- endif -%}"]] },
  { id: 'M27', cell: 'I4 shades-first-backfill | product-cards | the whole catalogue is preorders', what: 'pass 2a stops reaching for car-window-shades and backfills from the all-preorder catalogue',
    edits: [[CARDS, "{%- for product in collections['car-window-shades'].products -%}", '{%- for product in collections.all.products -%}']] },
  { id: 'M28', cell: 'I4 no-concat | product-cards | a ProductsDrop never meets concat', what: 'pass 2a pipes the car-window-shades drop into concat again',
    edits: [[CARDS, "        {%- for product in collections['car-window-shades'].products -%}", "        {%- assign backfill_products = collections['car-window-shades'].products | concat: collections.all.products -%}\n        {%- for product in backfill_products -%}"]] },
];

function selfTest() {
  const base = loadSources();
  const baseline = runAll(base);
  let bad = 0;
  for (const m of MUTANTS) {
    const label = `${m.id} ${m.what}`;
    const target = baseline.cells.get(m.cell);
    if (!target) { bad++; console.log(`ERROR    ${label}: no check named "${m.cell}"`); continue; }
    if (!target.ok) { bad++; console.log(`ERROR    ${label}: "${m.cell}" already fails on the real code, so this mutant proves nothing`); continue; }
    const mutated = { ...base };
    let err = '';
    for (const [file, from, to] of m.edits) {
      // Some theme files use CRLF; match either line ending and write the file's own.
      const text = mutated[file] || '';
      const re = new RegExp(from.split('\n').map(escapeRe).join('\\r?\\n'), 'g');
      const n = (text.match(re) || []).length;
      if (n !== 1) { err = `${file} holds ${JSON.stringify(from.slice(0, 60))} ${n} times, expected once`; break; }
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      mutated[file] = text.replace(re, () => to.split('\n').join(eol));
    }
    if (err) { bad++; console.log(`ERROR    ${label}: ${err}`); continue; }
    let res;
    try { res = runAll(mutated); } catch (e) { bad++; console.log(`ERROR    ${label}: the mutant made the checker stop: ${e.message}`); continue; }
    const cell = res.cells.get(m.cell);
    if (cell && !cell.ok) console.log(`KILLED   ${label}\n         ${m.cell}: ${cell.why}`);
    else { bad++; console.log(`SURVIVED ${label}: "${m.cell}" still passes, so this check cannot see that break`); }
  }
  console.log(`\n${MUTANTS.length - bad}/${MUTANTS.length} mutants caught`);
  return bad ? 1 : 0;
}

function main() {
  try {
    if (process.argv.includes('--self-test')) { process.exitCode = selfTest(); return; }
    process.exitCode = printReport(runAll(loadSources())) ? 1 : 0;
  } catch (e) {
    if (e instanceof Drift) {
      console.log(`DRIFT  ${e.message}\nThe verification no longer describes the code. Run /maintain-formal-verification-skill.`);
      process.exitCode = 2;
      return;
    }
    throw e;
  }
}
main();

---
name: formal-cart-preorder
description: Exhaustive checks of three EZYFIT theme promises - no sold-out or preorder product claims "ships today" or offers the mixed Add All bar, one cart drawer quantity gesture sends at most one /cart/change POST with no listener loop, and the car selector's title parser never leaks "for", "wiper", "blade", "shade" or the make into a model name. Use before and after any change to the preorder predicate, stock lines, product cards, Add All bars, assets/cart.js, assets/global.js debounce or QuantityInput, cart:updated or cartUpdate listeners, fetch wrappers, or parseProductTitle in sections/car-selector.liquid.
---

# Formal checks: preorder labels, cart drawer, car titles

One script, `scripts/check-invariants.mjs`, reads the real theme files and checks every case inside stated bounds. Plain Node 22, no install, no browser, no network. It runs on GitHub Actions only (`.github/workflows/formal-verify.yml`, every pull request and every push to `main`). Never run browsers or test suites on the VPS.

## When to use

Run it, through CI, when a change touches any file in the coverage table. A pull request runs it on its own. To rerun on a branch that already has the workflow on `main`:

```bash
gh workflow run formal-verify.yml --ref <branch>
gh run list --workflow formal-verify.yml --limit 3
gh run view <run id> --log | grep -E "PASS|FAIL|NOTE|DRIFT|KILLED|SURVIVED|ERROR|checks pass|mutants caught"
```

Check once after a few minutes; do not poll in a loop.

Two steps run:

1. `node .claude/skills/formal-cart-preorder/scripts/check-invariants.mjs` checks the code. Exit 0 means every check passes, 1 means a finding, 2 means drift.
2. `node .claude/skills/formal-cart-preorder/scripts/check-invariants.mjs --self-test` breaks the code in memory 17 ways, one per check it guards, and proves the named check fails each time. Exit 1 if any break slips through. It runs even when step 1 fails.

## The three promises

**I1. Stock, preorder and sold-out labels.** Harm: a shopper is told "ships today" for an item that is sold out or on preorder, sees a sold-out item labeled Preorder, or gets an Add All bar that STOQ refuses, because STOQ rejects one cart call that mixes a preorder with in-stock items.

- States: every combination of `available` (true, false) x `inventory_management` ('shopify', null) x `inventory_quantity` (-1, 0, 1, 5) x `inventory_policy` ('deny', 'continue') x on STOQ's preorder list (yes, no). That is 64 states, 32 of them possible under Shopify's availability rule. Each is checked with 0 to 3 add-on cards on product pages. A violation counts only in a state Shopify can produce; the others are counted in the log.
- "Theme preorder" is the theme's own definition: available, tracked, nothing on hand, keeps selling. "STOQ list" means the variant id is in `window._RestockRocketConfig.cachedPreorderVariantIds.preorder_variant_ids`.
- Checks, each per surface and per reason:
  - `ships-today`: a sold-out, theme-preorder or STOQ-listed state shows no "ships today" text.
  - `sold-out-wins`: a sold-out state shows a sold-out label and no preorder label.
  - `no-add-all`: a theme-preorder or STOQ-listed variant that is still available, and so enters the set, never shows the Add All bar. A sold-out main is left out of the set, so it cannot share a cart call with in-stock add-ons.
  - `sanity-*`: an in-stock product page does claim stock and does show Add All. These prove the model can see the things it checks.
- How: a small Liquid evaluator renders the real segments listed below for each state, then reads only the visible text (it drops `hidden` and `display: none` elements). The real `mainIsPreorder`, `syncStockStatus` and `updateSetTotal` (main-product-v2), and `isMainPreorder`, `syncStock` and the Add All lines of `renderAddons` (ezy-product), run in a Node `vm` with the rendered data attributes. The stock line a shopper ends up reading is the one the runtime sync writes (`#stock-status-label` on the shade page, `[data-ezy-stock]` on the wiper page), so a STOQ-listed variant the Liquid predicate misses is judged on the label the page shows after `DOMContentLoaded`.

**I2. One quantity gesture, one POST.** Harm: duplicate `/cart/change` calls set the wrong quantity or loop forever.

- `one-post-per-gesture`: a breadth-first search over every interleaving of one gesture with debounce timers firing, POST answers, and `<cart-drawer-items>` being detached and re-attached. A gesture is a burst of 1 to 3 quantity changes inside one debounce window, from the +/- buttons, the select or typing, or one remove click. There are up to 2 re-attaches. Every reachable state must have sent at most 1 POST.
- `no-feedback-loop`: every listener that runs because the cart changed is found by scanning every file in `assets/`, `sections/`, `snippets/`, `layout/` and `blocks/`. That covers `subscribe(PUB_SUB_EVENTS.cartUpdate, ...)`, `addEventListener('cart:updated' | 'cart:refresh', ...)` and `window.fetch = ...` wrappers. Each handler is followed through the functions it calls in its file, plus `ClickShadesUpsell.*` in `assets/upsell-config.js`, skipping code that only waits for a later shopper click. Starting from the events a finished POST raises, no listener may mutate the cart (POST to `/cart/add|change|update|clear`, `updateQuantity`, `addToCart`) or dispatch `change`. A listener whose first statement returns on `event.source === '<x>'` is skipped for publishes from `<x>`.
- The model takes its facts from the code. It reads where `CartItems` adds its `change` listener and whether that listener is debounced, whether `debounce` clears the pending timer, and the `ON_CHANGE_DEBOUNCE_TIMER` value. It also counts the `updateQuantity` calls per change, POSTs per `updateQuantity`, `updateQuantity` calls per remove click, `change` events per +/- tap, and the events the answer raises. The log prints all of them.

**I3. Car-title parser.** Harm: the car selector lists "Wiper Blades for Toyota Hilux" or "VW Golf" as a model, so shoppers cannot find their car.

- `parseProductTitle` is cut from `sections/car-selector.liquid` and run as written. It runs on titles built from these parts:
  - Every make/model pair in `_preview/mock-products.json`, plus Golf and C-Class.
  - Each make's spellings: Volkswagen or VW; Mercedes-Benz, Mercedes or Mercedes Benz.
  - 9 prefixes: Front Windscreen Wipers, Wiper Blades and Wiper Blade; Rear Side Windows and Rear Side Window Click Shades; Car Side Windows Sun Shades; Front Windscreen Shade, Shades and Sun Shade. Their sources are the mock titles, the parser's own comment, the gates-shade product handles, and cart-drawer.liquid.
  - Chassis codes: none, Mk8, W206 or AN130.
  - 8 year forms: none, `2018 - 2026`, `2018-2026`, `2014 – 2024`, `2011 2012`, `2019`, `2019 ->` and `2019->`.
- Checks:
  - `no-type-words`: the model is non-empty and has no `for`, `wiper(s)`, `blade(s)` or `shade(s)` as a whole word, so Forester is fine.
  - `no-make`: no spelling of the make starts the model.
  - `model-exact`: the model equals model plus chassis.
  - `years`: the years equal the written range.

## Reading a result

- `PASS <check>  (N checked)` means every state in scope holds.
- `FAIL <check>` then `counterexample:` is a finding. The line reads as plain steps or a plain state, for example: `variant available, tracked by Shopify with 1 on hand, stops at zero (deny), on STOQ's preorder list, 0 add-on cards: shows "In Stock - Ships Today (Order before 2pm AWST)"`. For I2 it lists the steps in order, for example: shopper taps +/-; the 300 ms debounce timer fires; and so on.
- `NOTE` is outside the verified scope (see below) and does not fail the run.
- `DRIFT <reason>` means an anchor moved or the code now uses something the model does not understand. Examples: a new `{% for %}` inside a modeled segment, a second place that shows the Add All bar, a new "ships today" claim or preorder predicate outside the modeled segments, or `CartDrawerItems` overriding `updateQuantity`. Fix the checker, not the theme, then run `/maintain-formal-verification-skill`.

Real bug or modeling error: open the counterexample's file and line, render the state by hand, and see what a shopper would read. If the code does show it, it is a real finding. Report it and do not weaken the check. If the checker read the code wrong, fix the checker and prove the fix with `--self-test`. Never edit theme code to make a check pass unless that is the task.

## Findings at the sync commit

Run on the branch that added this skill, all four were real code paths. Whether STOQ ever lists such a variant is a store-settings question for Matt. All four are fixed on this branch, and each fix is guarded by a mutant: M14 and M16 for the availability guards, M15 and M17 for STOQ's list.

- `I1 ships-today | main-product-v2 | STOQ list` and `I1 ships-today | ezy-product | STOQ list`. A variant on STOQ's preorder list that the theme did not call preorder still said "In Stock - Ships Today" or "In stock. Ships today", because both stock lines read only the Liquid predicate. Fixed by `syncStockStatus()` on the shade page and `syncStock()` on the wiper page, which rewrite the visible line to the preorder state when the runtime predicate says preorder.
- `I1 no-add-all | ezy-product | STOQ list`. The wiper page's Add All bar read only `data-preorder`, so a STOQ-listed wiper the theme did not call preorder still got Add All. Fixed by `isMainPreorder()`, which reads `data-available`, `data-preorder` and STOQ's list, and is what `renderAddons()` uses.
- `I1 sold-out-wins | main-product-v2 | STOQ list`. A sold-out shade on STOQ's list, with add-ons, showed "Out of Stock" and also the note "Preorder items must be ordered separately from in-stock add-ons", because `mainIsPreorder()` trusted STOQ's list without checking availability. Fixed by checking `data-main-available` first, and by the same first check in the wiper page's `isMainPreorder()`.

## Coverage and sync

Sync commit: `fdf1d19d2a1c1f6e428ef652c9c109005ba191e7` (origin/main when this skill was written). Move it forward only after you confirm the checks still describe the code at the new commit. `git log fdf1d19d2a1c1f6e428ef652c9c109005ba191e7..HEAD -- <files below>` lists the changes to re-read.

| Check | Files and code it reads |
|---|---|
| I1 | `sections/main-product-v2.liquid`: `<!-- Stock Status -->` through the add-to-cart button, `#addon-preorder-note` and `#addon-set-cta`, `.sticky-atc-mobile`, `data-main-available` / `data-main-preorder` / `data-main-variant-id`, `mainIsPreorder()`, `syncStockStatus()`, `#stock-status` and `#stock-status-label`, `updateSetTotal()` |
| I1 | `sections/ezy-product.liquid`: the `is_preorder` assign, `.ezy-pdp__stock` (`[data-ezy-stock]`), the `data-ezy-form` buttons, `data-ezy-preorder-note` and `data-ezy-addall-bar` with `data-preorder` / `data-available` / `data-variant-id`, `data-ezy-sticky`, `isMainPreorder()`, `syncStock()`, `renderAddons()` |
| I1 | `sections/product-cards.liquid`, `sections/collection-product-grid-v7.liquid`, `snippets/ezy-product-card.liquid`: `card_variant` through the badges |
| I2 | `assets/cart.js` (`CartItems` constructor, connectedCallback, disconnectedCallback, onChange, validateQuantity, updateQuantity, onCartUpdate; `CartRemoveButton`; the upsell subscriber), `assets/global.js` (`debounce`, `QuantityInput.onButtonClick`), `assets/constants.js`, `assets/cart-drawer.js` (`CartDrawerItems`), `snippets/cart-drawer.liquid` (controls inside `<cart-drawer-items>`), `sections/ezy-header.liquid` (`refreshCount`, fetch wrapper), `assets/upsell-config.js` (`onCartUpdate`, fetch wrapper), every other cartUpdate subscriber in `assets/` |
| I3 | `sections/car-selector.liquid` (`parseProductTitle`, `brandCollections`), `_preview/mock-products.json` |

## Out of scope

- One variant per product. Neither product template renders a variant picker. A product that is available through another variant while a `?variant=` URL selects a sold-out one is checked, but only reported as `NOTE`. main-product-v2 then claims "In Stock - Ships Today" for the sold-out variant, because its stock line reads `product.available`.
- STOQ's own script. STOQ rewrites buttons and the `/cart/add.js` body at runtime, and that code is not in this repo. The checks cover what the theme renders and runs.
- An add-on that is itself on preorder inside the Add All set. Only the main product's preorder state is modeled.
- `sections/main-product.liquid` (Dawn's, no template uses it), and the page templates' marketing line "ships today if you order by 2pm AWST".
- The transient moment before STOQ's config script loads. The Add All result is the one after `DOMContentLoaded`.
- I2 counts POSTs from one gesture on one `<cart-drawer-items>` element. A different element that replaces it mid-burst (an outside cart update re-renders the drawer) starts a new gesture. Programmatic `.click()` calls inside listeners are not counted as mutations.
- I3 proves the bounded generated set above, not every possible title.

## Changing the checks

Each check has a named mutant in `MUTANTS` at the bottom of the script. When you add a check, add a mutant that breaks the real source text for it, and confirm `--self-test` reports it `KILLED`. When code moves, update the anchors in `buildSurfaces`, `i2Facts` or `checkI3`, never the property. For drift between the code and these checks after merges, use `/maintain-formal-verification-skill`.

Prior art: checked pstack, rat-stack (model-a-protocol), company-skills, slack and impeccable; none fits because they model protocols or drive apps in general, while this checks this theme's own Liquid, cart scripts and title parser.

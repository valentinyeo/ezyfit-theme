# Live parity: Click Shades live theme vs the EZYFIT draft

The live shop runs theme `158330912924` at https://clickshades.com.au. The new theme is
theme `158148984988`, served through the store's myshopify domain with
`?preview_theme_id=158148984988`. This file answers one question before the switch is
allowed: does the draft offer everything the live shop offers today?

One row per live item. Status values:

- **KEPT**: the same thing is on the draft, with the same job.
- **REPLACED-BY x**: a different section or snippet does the same job on the draft.
- **MISSING**: the live shop has it, the draft does not. Every MISSING row is also listed
  with a severity in [Missing items](#missing-items).
- **NOT-NEEDED**: the live thing cannot matter after the switch, with the reason in the row.

`scripts/parity.mjs` checks every row over plain HTTP, no browser: it fetches the live URL
and the draft URL, asserts the status, and looks for the marker strings named in the row.
It also sweeps a list of URLs Google and ads hit and requires the same status on both.

```bash
node .claude/skills/verify-ezyfit/scripts/parity.mjs               # every row and URL
node .claude/skills/verify-ezyfit/scripts/parity.mjs --rows        # rows only, no URL sweep
node .claude/skills/verify-ezyfit/scripts/parity.mjs --id P54      # one row
node .claude/skills/verify-ezyfit/scripts/parity.mjs --verbose     # show the statuses too
node .claude/skills/verify-ezyfit/scripts/parity.mjs --md          # regenerate this table
```

Read a row's result like this:

- A **MISSING** row passes while the draft still lacks the item. If it starts failing, the
  gap closed: move the row to KEPT or REPLACED-BY here and in the script.
- A **KEPT** or **REPLACED-BY** row fails when the draft loses the marker, or when live
  loses it (that means the live inventory moved on and the row needs rewriting).
- A row that wants a status other than 200 says so: `expectedStatus` in the script. Only
  the 404 page uses it now.

A full run took about six minutes at two requests in flight. Shopify answers 429 when it
decides it is being crawled; the script backs off and retries, so a 429 never shows up as
a theme failure.

MACL-50 (2026-12-02) put the live Click Shades homepage back on `/` and moved the wiper
landing page to `/pages/click-blades`. Rows P01 to P12, P18, P24, P25, P28, P90 and P96
were rewritten for that; the map now counts KEPT 80, REPLACED-BY 15, MISSING 1,
NOT-NEEDED 1. No full run has been saved since: the counts below are the run before it.

The last full run is saved in `features/parity-evidence-2026-11-25.txt`:
97 rows, 97 PASS, 38 URLs, 38 PASS. Map counts: KEPT 71, REPLACED-BY 23, MISSING 1,
NOT-NEEDED 2. The runs before it are `features/parity-evidence-2026-11-24c.txt`
(MISSING 11), `features/parity-evidence-2026-11-24.txt` (MISSING 20) and
`features/parity-evidence-2026-11-24b.txt`, from before the blade carousel fix.

## Table

| ID | Area | Live item | Where on live | Status | Evidence in this check |
|---|---|---|---|---|---|
| P01 | Homepage | Make, Model, Year finder | `/` `car-selector` | KEPT | live has `car-selector`; draft has `car-selector`. MACL-50 put the live Click Shades homepage back on /, with the live car-selector and its PR #3 model-title parser. The wiper finder with a Wipers / Sun shades choice is on /pages/click-blades (P28) |
| P02 | Homepage | Featured shade product cards (4 products with price and add to cart) | `/` `product-cards` | KEPT | live has `product-cards`; draft has `product-cards`. MACL-50 put the live Click Shades homepage back on /, same product-cards section and top-picks collection as live |
| P03 | Homepage | Customer video carousel (5 videos, lightbox) | `/` `video-carousel` | KEPT | live has `video-carousel`; draft has `video-carousel`. MACL-50 put the live Click Shades homepage back on /, same five videos; the carousel uses a native dialog lightbox and keyboard focus rings |
| P04 | Homepage | Shop by Popular Cars grid (7 cars plus View All) | `/` `popular-models-grid` | KEPT | live has `popular-models-grid`; draft has `popular-models-grid`. MACL-50 put the live Click Shades homepage back on /, same 7 cars and View All link |
| P05 | Homepage | Five 'Why Click Shades' shade benefit cards | `/` `Triple Laminate Technology` | KEPT | live has `Triple Laminate Technology`; draft has `Triple Laminate Technology`. MACL-50 put the live Click Shades homepage back on /, with the live six-point why-clickshades section and side shade photo |
| P06 | Homepage | Loox customer reviews | `/` `looxReviews` | KEPT | live has `looxReviews`; draft has `looxReviews`. MACL-50 put the live Click Shades homepage back on /, same reviews section; the Loox script must fill the empty div at runtime, not provable over HTTP (gates-home H4) |
| P07 | Homepage | Comparison table | `/` `comparison-table` | KEPT | live has `comparison-table`; draft has `comparison-table`. MACL-50 put the live Click Shades homepage back on /, same comparison table |
| P08 | Homepage | Trust badges row (Perfect Fit, UV Protection, Easy Install, 30-Day Returns) | `/` `trust-grid` | KEPT | live has `trust-grid`; draft has `trust-grid`. MACL-50 put the live Click Shades homepage back on /, same trust badges section |
| P09 | Homepage | FAQ accordion (15 questions) | `/` `faq-section` | KEPT | live has `faq-section`; draft has `faq-section`. MACL-50 put the live Click Shades homepage back on /, same 15-question accordion, now with id="faq" so the footer FAQs link can jump to it |
| P10 | Homepage | Instagram feed app section | `/` `__instagram-feed` | KEPT | live has `__instagram-feed`; draft has `__instagram-feed`. the live section carries no app blocks, it renders an empty div; the draft homepage has the same section again (MACL-50) |
| P11 | Every page | Rotating benefits bar (Perfect Fit, Same-Day Dispatch, Free Shipping, 30-Day Returns, 87% UV) | `/` `benefits-bar` | REPLACED-BY ezy-announcement | live has `benefits-bar`; draft has `ezy-bar`. 3 rotating messages instead of 5, no icons |
| P12 | Homepage | Homepage title and description written for car window shades | `/` `Click Shades Australia \| Official Store` | KEPT | live has `Click Shades Australia \| Official Store`; draft has `Click Shades Australia \| Official Store`. the homepage keeps the shop's own shade title and description; the wiper headline moved with the wiper landing page to /pages/click-blades (MACL-50) |
| P13 | Header | Nav item "Shop by Make" opens /pages/shop-by-make | `/` `href="/pages/shop-by-make"` | KEPT | live has `href="/pages/shop-by-make"`; draft has `href="/pages/shop-by-make"`. the header remaps the main-menu title Shop by Make to the page; the linklist itself is store data and is untouched |
| P14 | Header | Nav item "Shop Blades" opens the Click Blades landing page | `/` `href="/pages/click-blades"` | KEPT | live has `href="/pages/click-blades"`; draft has `href="/pages/click-blades"`. same remap as P13, desktop nav and phone drawer |
| P15 | Header | Reviews page linked from the site | `/` `/pages/happy-customers` | KEPT | live has `/pages/happy-customers`; draft has `/pages/happy-customers`. dropped from the header nav, kept in the footer |
| P16 | Header | Search, account, cart count, phone drawer | `/` `action="/search"` | KEPT | live has `action="/search"`; draft has `data-ezy-search` + `data-ezy-drawer` + `data-cart-count`. draft search is a plain GET form, live has no live predictive panel either |
| P17 | Header | Click Blades logo on wiper products and Click Blades pages | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `clickblades-logo` | KEPT | live has `clickblades-logo`; draft has `clickblades-logo` |
| P18 | Footer | Newsletter signup form (footer on every page) | `/` `Subscribe to Our Newsletter` | REPLACED-BY ezy-lead-capture on /pages/click-blades | live has `Subscribe to Our Newsletter`; draft has `ezy-lead-email` + `Sign me up`. the draft captures email with a Shopify customer form tagged newsletter, but only on the wiper landing page (MACL-50), not in the footer on every page like live |
| P19 | Footer | Email address and phone (mailto and tel links) | `/` `mailto:sales@clickshades.com.au` | KEPT | live has `mailto:sales@clickshades.com.au`; draft has `mailto:sales@clickshades.com.au` + `tel:1300399348`. the email is the live footer address; live prints no phone in the footer, so the number is the one live shows in its header, 1300 399 348 |
| P20 | Footer | Policy links (privacy, terms, shipping, refund, payment, cancellation, legal, accessibility, cookie) | `/` `/policies/privacy-policy` + `/policies/refund-policy` | KEPT | live has `/policies/privacy-policy` + `/policies/refund-policy`; draft has `/policies/privacy-policy` + `/policies/refund-policy` |
| P21 | Footer | Payment icons | `/` `payment-icon` | KEPT | live has `payment-icon`; draft has `payment-icon`. same nine icons, Afterpay included |
| P22 | Footer | Afterpay block (Buy now, pay later, 4 interest-free payments) | `/` `Buy now, pay later` | KEPT | live has `Buy now, pay later`; draft has `Buy now, pay later`. same live wording under the payment icons |
| P23 | Footer | Link to the Windscreen Sun Shade collection | `/` `/collections/windscreen-sun-shade` | KEPT | live has `/collections/windscreen-sun-shade`; draft has `/collections/windscreen-sun-shade`. the collection answers too, see P51 |
| P24 | Footer | FAQs link opens /pages/faqs | `/` `href="/pages/faqs"` | REPLACED-BY /#faq | live has `href="/pages/faqs"`; draft must not have `href="/pages/faqs"`. the FAQ page still answers (P34); the link now jumps to the homepage accordion, or to the wiper FAQ on Click Blades pages and wiper products |
| P25 | Footer | Find my car link opens /pages/find-my-car | `/` `href="/pages/find-my-car"` | REPLACED-BY /#car-selector | live has `href="/pages/find-my-car"`; draft must not have `href="/pages/find-my-car"`. the page still answers (P33); the link now jumps to the homepage car selector, or to the wiper finder on Click Blades pages and wiper products |
| P26 | Footer | Business name, ABN, address, hours | `/` `24 127 742 441` | KEPT | live has `24 127 742 441`; draft has `24 127 742 441` |
| P27 | Footer | Social links (Facebook, Instagram) | `/` `instagram.com/clickshades` | KEPT | live has `instagram.com/clickshades`; draft has `instagram.com/clickshades`. the "Follow Us" heading and blurb are gone, the icons stay |
| P28 | Page | /pages/click-blades (Click Blades ad landing) | `/pages/click-blades` `cb-hero` + `cb-trust-bar` + `cb-gallery` + `video-carousel` | REPLACED-BY the wiper landing page | live has `cb-hero` + `cb-trust-bar` + `cb-gallery` + `video-carousel`; draft has `data-ezy-finder` + `ezy-cars` + `ezy-lead-email` + `id="ezy-reviews"` + `id="ezy-faq"` + `clickblades-logo`. MACL-50 moved the wiper landing page that was on the draft homepage here: hero finder, popular cars, lead form, blade types, a car shades cross-sell, reviews, comparison, fitting, guarantee, trust, FAQ and final call to action. The old cb-* sections, the 14-section layout and the 5-video carousel are gone from this page |
| P29 | Page | /pages/contact (contact form) | `/pages/contact` `contact-form` | KEPT | live has `contact-form`; draft has `contact-form` |
| P30 | Page | /pages/about-us | `/pages/about-us` `title:About Us` | KEPT | live has `title:About Us`; draft has `title:About Us` |
| P31 | Page | /pages/become-a-stockist | `/pages/become-a-stockist` `title:Become a Stockist` + `contact-form` | KEPT | live has `title:Become a Stockist` + `contact-form`; draft has `title:Become a Stockist` + `contact-form` |
| P32 | Page | /pages/request-your-car | `/pages/request-your-car` `title:Request Your Car Shade` + `contact-form` | KEPT | live has `title:Request Your Car Shade` + `contact-form`; draft has `title:Request Your Car Shade` + `contact-form` |
| P33 | Page | /pages/find-my-car | `/pages/find-my-car` `title:Find my car` | KEPT | live has `title:Find my car`; draft has `title:Find my car`. no longer linked from the footer, see P25 |
| P34 | Page | /pages/faqs | `/pages/faqs` `title:FAQs` | KEPT | live has `title:FAQs`; draft has `title:FAQs`. the live page body is empty apart from its title and the Loox widget; the draft keeps the same URL. No longer linked from the footer, see P24 |
| P35 | Page | /pages/happy-customers (Loox aggregated reviews) | `/pages/happy-customers` `title:Happy Customers` + `loox` | KEPT | live has `title:Happy Customers` + `loox`; draft has `title:Happy Customers` + `loox`. Loox aggregated app block is still in the template |
| P36 | Page | /pages/shop-by-make (shop by make grid, 23 makes) | `/pages/shop-by-make` `title:Shop By Make` + `Mercedes-Benz` | KEPT | live has `title:Shop By Make` + `Mercedes-Benz`; draft has `title:Shop By Make` + `Mercedes-Benz` + `Chery`. MACL-55 made the grid "Car make" blocks and added Chery, GWM, Suzuki and Tesla |
| P37 | Page | /pages/return-policy | `/pages/return-policy` `title:Check Refund &amp; Returns Policy` | KEPT | live has `title:Check Refund &amp; Returns Policy`; draft has `title:Check Refund &amp; Returns Policy` |
| P38 | Page | /pages/order-cancellation-policy | `/pages/order-cancellation-policy` `title:Order Cancellation Policy` | KEPT | live has `title:Order Cancellation Policy`; draft has `title:Order Cancellation Policy` |
| P39 | Page | /pages/payment-policy | `/pages/payment-policy` `title:Payment Policy` | KEPT | live has `title:Payment Policy`; draft has `title:Payment Policy` |
| P40 | Page | /pages/legal-disclaimer | `/pages/legal-disclaimer` `title:Legal Disclaimer` | KEPT | live has `title:Legal Disclaimer`; draft has `title:Legal Disclaimer` |
| P41 | Page | /pages/accessibility-statement | `/pages/accessibility-statement` `title:Accessibility Statement` | KEPT | live has `title:Accessibility Statement`; draft has `title:Accessibility Statement` |
| P42 | Page | /pages/cookie-policy | `/pages/cookie-policy` `title:Cookie Policy` | KEPT | live has `title:Cookie Policy`; draft has `title:Cookie Policy` |
| P43 | Policy | /policies/privacy-policy | `/policies/privacy-policy` `title:Privacy policy` | KEPT | live has `title:Privacy policy`; draft has `title:Privacy policy`. Shopify policy page, theme independent |
| P44 | Policy | /policies/refund-policy | `/policies/refund-policy` `title:Refund policy` | KEPT | live has `title:Refund policy`; draft has `title:Refund policy` |
| P45 | Policy | /policies/shipping-policy | `/policies/shipping-policy` `title:Shipping policy` | KEPT | live has `title:Shipping policy`; draft has `title:Shipping policy` |
| P46 | Policy | /policies/terms-of-service | `/policies/terms-of-service` `title:Terms of service` | KEPT | live has `title:Terms of service`; draft has `title:Terms of service` |
| P47 | Page | 404 page | `/this-page-does-not-exist-xyz` | KEPT | live must answer 404. both answer 404 with the same Shopify sample content; the marker check is the status itself |
| P48 | Page | /blogs/news listing and its articles | `/blogs/news` `title:News` + `/blogs/news/how-do-you-install-car-window-shades` | KEPT | live has `title:News` + `/blogs/news/how-do-you-install-car-window-shades`; draft has `title:News` + `/blogs/news/how-do-you-install-car-window-shades`. the article URL itself is in the URL sweep |
| P49 | Collection | /collections/all toolbar (car picker, In Stock, sort) | `/collections/all` `car-picker` + `In Stock` | KEPT | live has `car-picker` + `In Stock`; draft has `car-picker` + `In Stock` |
| P50 | Collection | /collections/car-window-shades toolbar | `/collections/car-window-shades` `car-picker` + `In Stock` | KEPT | live has `car-picker` + `In Stock`; draft has `car-picker` + `In Stock`. non-wiper collections keep collection-product-grid-v7 untouched |
| P51 | Collection | /collections/windscreen-sun-shade | `/collections/windscreen-sun-shade` `car-picker` | KEPT | live has `car-picker`; draft has `car-picker`. non-wiper collections keep collection-product-grid-v7 untouched |
| P52 | Collection | /collections/wiper-blades car picker and sort control | `/collections/wiper-blades` `car-picker` + `Filter & Sort` | KEPT | live has `car-picker` + `Filter & Sort`; draft has `car-picker` + `sort_by` + `Filter & Sort`. the live collection-car-picker snippet inside the ezy-collection toolbar, with a sort_by select over the collection sort options and the Filter and Sort sheet on phones; In Stock keeps its own control, see P97 |
| P53 | Collection | Brand collections, for example the Toyota shade and blade collection | `/collections/sun-shade-for-car-wiper-bladess-for-toyota` `car-picker` | KEPT | live has `car-picker`; draft has `car-picker`. same toolbar as P52 on the 24 wiper collections: the live picker snippet with the make preselected from the handle, plus sort and In Stock |
| P54 | Search | /search toolbar (car picker, In Stock toggle, sort) | `/search?q=Toyota` `car-picker` + `Filter & Sort` | KEPT | live has `car-picker` + `Filter & Sort`; draft has `car-picker` + `Filter & Sort`. the live search-car-picker snippet plus a sort_by select and the Filter and Sort sheet on /search, In Stock beside them |
| P55 | Search | /search product results | `/search?q=Toyota` `href="/products/` | KEPT | live has `href="/products/`; draft has `href="/products/`. same products, ranked blades first on the draft |
| P56 | Shade product | Add-ons and Add All to Cart | `/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025` `add-complete-set` | KEPT | live has `add-complete-set`; draft has `add-complete-set`. shade products still render main-product-v2 unchanged |
| P57 | Shade product | Loox product reviews | `/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025` `looxReviews` | KEPT | live has `looxReviews`; draft has `looxReviews` |
| P58 | Shade product | FAQ accordion on the product page | `/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025` `faq-section` | KEPT | live has `faq-section`; draft has `faq-section`. 14 questions, same as live |
| P59 | Shade product | Video carousel under the product | `/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025` `video-carousel` | KEPT | live has `video-carousel`; draft has `video-carousel` |
| P60 | Shade product | Afterpay message | `/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025` `Afterpay` | KEPT | live has `Afterpay`; draft has `Afterpay` |
| P61 | Shade product | Cart drawer | `/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025` `cart-drawer` | KEPT | live has `cart-drawer`; draft has `cart-drawer` |
| P62 | Wiper product | Add-ons and Add All to Cart | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `add-complete-set` | KEPT | live has `add-complete-set`; draft has `add-complete-set` + `data-ezy-pdp`. ezy-product rebuilds it; the section now adds a spray and rear blade when the metafields exist |
| P63 | Wiper product | Loox product reviews | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `looxReviews` | KEPT | live has `looxReviews`; draft has `looxReviews` |
| P64 | Wiper product | Afterpay message | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `Afterpay` | KEPT | live has `Afterpay`; draft has `Afterpay` |
| P65 | Wiper product | 12-month warranty promise | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `12-month warranty` | KEPT | live has `12-month warranty`; draft has `12-month warranty`. kept in the ezy-product tick list |
| P66 | Wiper product | Trust badges and "Secure checkout with" payment row | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `Secure checkout` | KEPT | live has `Secure checkout`; draft has `Secure checkout` + `Aussie Quality` + `ezy-pdp__secure` + `ezy-pdp__trust`. Free Shipping, 30-Day Returns and Aussie Quality with the live wording, then Secure checkout with the store payment icons, under the add to cart button |
| P67 | Wiper product | Customer photo gallery (cb-gallery) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `cb-gallery` | REPLACED-BY ezy-pdp-photos | live has `cb-gallery`; draft has `ezy-pdp-photos`. the new page keeps a customer photo section instead: six customer photos under a fitted-by-drivers heading, and W9 covers it, so cb-gallery is not needed |
| P68 | Wiper product | Video carousel (3 videos) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `video-carousel` | KEPT | live has `video-carousel`; draft has `video-carousel`. the live three-video carousel in product.wiper-v2 and v3; the ezy-product fitting video stays above it |
| P69 | Wiper product | Perfect Fit Guarantee section (cb-guarantee) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `cb-guarantee` | REPLACED-BY ezy-pdp-guarantee | live has `cb-guarantee`; draft has `Perfect Fit Guarantee` + `30-day money-back guarantee`. the three live guarantee points and the Perfect Fit Guarantee line fold into the new guarantee block, which still names the car |
| P70 | Wiper product | "What You'll Notice" benefits (cb-benefits) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `cb-benefits` | KEPT | live has `cb-benefits`; draft has `cb-benefits`. the live cb-benefits section, same four benefit cards, in the wiper templates after the product page |
| P71 | Wiper product | Comparison table (cb-comparison) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `cb-comparison` | REPLACED-BY ezy-pdp-compare | live has `cb-comparison`; draft has `ezy-pdp-compare` + `Vehicle-specific connector`. the new page carries a two-column product-detail table, the PR 7 table, instead of the us vs cheap vs dealer table |
| P72 | Wiper product | FAQ accordion (8 questions) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `faq-section` | REPLACED-BY ezy-faq | live has `faq-section`; draft has `ezy-faq`. 5 questions instead of 8 |
| P73 | Wiper product | "Trusted by 5,000+ customers Australia-wide" social proof | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `Trusted by 5,000` | KEPT | live has `Trusted by 5,000`; draft has `Trusted by 5,000`. the live line is now the reviews heading on the wiper page, above the same Loox reviews |
| P74 | Wiper product | "What's Included" list | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `What's Included` | REPLACED-BY ezy-product "What you get" | live has `What's Included`; draft must not have `What's Included` |
| P75 | Cart | Cart page upsell carousel and trust rating | `/cart` `upsell` | KEPT | live has `upsell`; draft has `upsell` + `cart-v7` |
| P76 | Cart | Green success banner ("Great choice!") | `/cart` `cart-v7__banner` | MISSING | live has `cart-v7__banner`; draft must not have `cart-v7__banner`. the cart drawer still says "Added to your cart" |
| P77 | Cart | Shipping and tax note | `/cart` `disclaimer` | REPLACED-BY ezy-cart-note | live has `disclaimer`; draft has `Free standard shipping`. now "Free standard shipping. Taxes shown at checkout." |
| P78 | SEO | Product structured data (Product, Offer, Brand, AggregateRating) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `"@type": "Product"` + `"@type": "AggregateRating"` | KEPT | live has `"@type": "Product"` + `"@type": "AggregateRating"`; draft has `"@type": "Product"` + `"@type": "AggregateRating"` |
| P79 | SEO | FAQPage structured data | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `"@type": "FAQPage"` | KEPT | live has `"@type": "FAQPage"`; draft has `"@type": "FAQPage"`. 5 questions instead of 8, so fewer rich results |
| P80 | SEO | Organization and ContactPoint structured data | `/` `"@type": "Organization"` + `"@type": "ContactPoint"` | KEPT | live has `"@type": "Organization"` + `"@type": "ContactPoint"`; draft has `"@type": "Organization"` + `"@type": "ContactPoint"` |
| P81 | SEO | Canonical, Open Graph, Twitter tags | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `rel="canonical"` + `property="og:type"` + `name="twitter:card"` | KEPT | live has `rel="canonical"` + `property="og:type"` + `name="twitter:card"`; draft has `rel="canonical"` + `property="og:type"` + `name="twitter:card"`. rewritten in snippets/ezy-seo.liquid instead of snippets/meta-tags.liquid |
| P82 | Tracking | Google Ads, GA4 and Google tags (gtag, AW-) | `/` `AW-` | KEPT | live has `AW-`; draft has `AW-`. layout/theme.liquid is unchanged for scripts; the tag ids come from Shopify |
| P83 | Tracking | Klaviyo onsite embed | `/` `klaviyo` | KEPT | live has `klaviyo`; draft has `klaviyo`. app embed block in config/settings_data.json, identical in both |
| P84 | Tracking | Microsoft Clarity | `/` `clarity` | KEPT | live has `clarity`; draft has `clarity` |
| P85 | Tracking | Shopify web pixels (trekkie, web-pixels) | `/` `web-pixels` + `trekkie` | KEPT | live has `web-pixels` + `trekkie`; draft has `web-pixels` + `trekkie` |
| P86 | App embed | Avada SEO suite embed | `/` `avada` | KEPT | live has `avada`; draft has `avada`. app block in config/settings_data.json, identical in both |
| P87 | App embed | Loox widget script | `/` `loox.io` | KEPT | live has `loox.io`; draft has `loox.io` |
| P88 | URL | robots.txt | `/robots.txt` `Sitemap` | KEPT | live has `Sitemap`; draft has `Sitemap` |
| P89 | URL | sitemap.xml | `/sitemap.xml` `sitemapindex` | KEPT | live has `sitemapindex`; draft has `sitemapindex`. Shopify generates it per store, theme independent |
| P90 | Template | page.clickblades-v2 / v3 alternate templates | `/pages/click-blades` `cb-hero` | NOT-NEEDED | live must answer 200. all three files hold the same wiper landing page (MACL-50), so whichever suffix the page uses renders it |
| P91 | Collection | /collections (all collections list) | `/collections` `title:Collections` + `/collections/car-window-shades` | KEPT | live has `title:Collections` + `/collections/car-window-shades`; draft has `title:Collections` + `/collections/car-window-shades`. list-collections template, same collection set from the store |
| P93 | Wiper product | Sticky mobile add-to-cart bar | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `sticky-atc` | REPLACED-BY ezy-product sticky bar | live has `sticky-atc`; draft has `data-ezy-sticky`. same job, new markup: ezy-pdp__sticky carries the live price and the add button |
| P94 | Wiper product | Quantity stepper | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `quantity-input` | REPLACED-BY ezy-qty minus and plus stepper | live has `quantity-input`; draft has `data-ezy-qty`. 1 to 10, same range as live |
| P95 | Wiper product | Pickup availability (21 Discovery Drive, Bibra Lake) | `/products/front-windscreen-wipers-for-toyota-rav4-2018` `pickup-availability` | REPLACED-BY ezy-pdp__pickup details block | live has `pickup-availability`; draft has `data-ezy-pickup`. same address and opening hours, collapsed instead of expanded |
| P96 | Homepage | Make, Model, Year finder that finds car window shades | `/` `ymm-form` + `ymm-dropdown` | KEPT | live has `ymm-form` + `ymm-dropdown`; draft has `ymm-form` + `ymm-dropdown`. MACL-50 put the live Click Shades homepage back on /, and its car-selector searches every brand collection like live. The ezy-hero finder with a Wipers / Sun shades choice moved to /pages/click-blades |
| P97 | Collection | In Stock toggle on the wiper collections | `/collections/wiper-blades` `In Stock` | KEPT | live has `In Stock`; draft has `In Stock`. rebuild inside ezy-collection, same shopper control as P49 and P50 |
| P98 | Shade product | "87% UV block" claim in the Why Choose Click Shades list | `/products/rear-side-windows-click-shades-for-toyota-rav4-2019-2025` `87%` | REPLACED-BY "UV protection" with no number | live has `87%`; draft must not have `87%`. the draft tells shoppers to see product details for the UV information; the live number and the 87% UV Block badge are gone from the shade page and from the benefits bar |

## Missing items

One row is MISSING. Severity is from the shopper's side, not the code's:

- **blocks switch**: a shopper loses a way to see or buy the shop's main product, or a
  promise the business is built on disappears. Fix before the live switch. No row carries
  this severity any more: P02 and P96, the two blockers, closed in MACL-37.
- **nice to have**: the shopper can still reach the same outcome another way; the loss is
  convenience, reassurance or content depth. Can ship after the switch, in priority order.

| ID | What live offers | Severity | Why it matters | Smallest fix |
|---|---|---|---|---|
| P76 | Green "Great choice!" banner on the cart page | nice to have | Confirmation moment on the cart page is gone; the drawer still confirms | Re-add the banner in `main-cart-v7` |

The two switch blockers are closed. P02 came back as a shade products row built from the
same `top-picks` collection live uses, right after the blade type cards. P96 came back as a
Wipers / Sun shades choice in the homepage finder, Wipers by default so the blade flow did
not change. Since MACL-42, Sun shades lists only the cars in the `car-window-shades`
collection, so every make it offers has at least one shade.

Seven cheap items closed with them: P08, P13, P14, P19, P22, P23 and P66.

Ten more closed in the same ticket, all against the live markup:

- P52, P53, P54: live's car picker snippet and a `sort_by` select in the new toolbar on the
  wiper collections and on `/search`, with the Filter & Sort sheet on phones.
- P68, P70: live's `video-carousel` and `cb-benefits` sections in the wiper templates.
- P67, P71: the new product page already did the job, so the rows moved to REPLACED-BY
  `ezy-pdp-photos` and `ezy-pdp-compare` (the PR 7 two-column table).
- P69: live's three guarantee points and its Perfect Fit Guarantee line went into the new
  guarantee block.
- P73: live's trusted-by line is now the heading of the wiper page reviews block.
- P05: live's `why-clickshades` section renders on the homepage again, right after the
  shade block.

One regression this check caught and fixed: live's `product-cards` section also renders the
eight blade cards on `/pages/click-blades`. Rebuilding it in place for the homepage shade
row took those cards off that page, so the shade row now lives in its own section and
`product-cards.liquid` is the live carousel again. P28 asserts the carousel markers.

P96 used to read live's 20 brand collections, so eight makes with no shades yet (BMW,
Mercedes-Benz, Volkswagen, Lexus, Chevrolet, Geely, Infiniti, Chery) showed no models and
Tesla was missing. MACL-42 seeds Sun shades from `car-window-shades` instead: a make shows
up exactly when the shop sells a shade for it.

## Checked by file diff, not by HTTP

Some theme files cannot be proven through the storefront, so they were compared in the
repo instead. Both repos are on this server:

- `config/settings_data.json` is byte identical, so the three app blocks in it are the same
  on both themes: Avada SEO suite, Microsoft Clarity, Klaviyo onsite embed (P83, P86, P87).
- `layout/theme.liquid` differs only in the `<head>`: the title, description and meta tags
  moved into `snippets/ezy-seo.liquid`, and `ezy.css` is added. Every tracking script, web
  pixel and app embed line is untouched (P82, P85).
- `locales/en.default.json` and the other 40 locale files are identical, so no shopper
  string was dropped.
- `templates/customers/*.json`, `templates/gift_card.liquid`, `templates/password.liquid`
  and `layout/password.liquid` are identical. `/account/login` answers 200 or 406 depending
  on Shopify's bot protection, so it is not in the HTTP sweep.
- Redirects live in Shopify admin, not in a theme, so a theme switch cannot change them.
  The URLs Google and ads hit are in the script's URL sweep and every one answers 200 on
  both (38 of 38 in the last run).
- Menus come from Shopify linklists and are shared by both themes. What differs is which
  links the header and footer render, and that is the P13 to P27 block.

## How to update this file

1. Change the row in `scripts/parity.mjs` (its `ROWS` array is the source of truth).
2. Run `node .claude/skills/verify-ezyfit/scripts/parity.mjs --md` and paste the table
   above, or copy the changed rows by hand.
3. Run the full check and save the output next to this file:
   `node .claude/skills/verify-ezyfit/scripts/parity.mjs > features/parity-evidence-<date>.txt`
4. Move any MISSING item that got fixed to KEPT or REPLACED-BY, and take it out of the
   severity table.

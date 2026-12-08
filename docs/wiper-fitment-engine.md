# Click Blades fitment engine

One Australian car maps to the physical blades Matt stocks: a driver blade, often a passenger blade, sometimes
a rear blade. The store adds those blade variants in one click, so Shopify deducts real warehouse stock and the
packing slip prints the real SKUs.

No npm install. Node 22 only.

## Files

| File | Role |
| --- | --- |
| `data/clickblades-skus.csv` | Source of truth. One row per physical blade: SKU, front or rear, size in inches, AUD price, Shopify variant ID |
| `data/clickblades-adaptors.csv` | Source of truth. One row per connector: position, code, adaptor SKU, label, arm code, cars covered, Matt's photo and video, the competitor reference links |
| `data/clickblades-vehicles-au.csv` | Source of truth. One row per car generation, 2,506 rows, copied from the master list |
| `scripts/build-wiper-fitment.mjs` | Compiles the three tables into the storefront index and the three `docs/` tables |
| `assets/wiper-fitment-index.json` | Built. The only file the storefront downloads |
| `docs/clickblades-shopify-skus.csv` | Built. Shopify product import, one product per blade SKU |
| `docs/clickblades-matt-adaptor-map.csv` | Built. One row per adaptor with the cars it covers, for Matt to paste his own photo and video links |
| `docs/clickblades-staff-review-sheet.csv` | Built. One row per car with the resolved blades and adaptors, for the staff check |
| `sections/wiper-sku-finder.liquid` | Storefront section: Make, Model, Year, then the matched set |
| `assets/wiper-sku-finder.js` | Section behaviour: renders the match and posts the variant IDs |
| `scripts/wiper-finder-harness.mjs` | Runs the shipped asset against a stub page, so the storefront path is proven without a browser |

## Build

```
node scripts/build-wiper-fitment.mjs --build
node scripts/build-wiper-fitment.mjs --self-test
```

`--build` stops on the first table with a problem and names the file, the row and the offending value. Nothing
is written when the tables do not add up, and the build stops if the index would pass 600 KB. `--self-test`
compiles the real tables, proves the failure paths, and drives the storefront asset through a stub page.

## What the data holds

| Count | Value |
| --- | --- |
| Cars | 2,506 across 82 makes and 2,426 model labels |
| Model labels | A make and model that appears more than once carries its series and body, so `Impreza WRX (GH, Hatch / Wagon)` cannot be mistaken for `Impreza WRX (GE, Sedan)` |
| Blade SKUs | 174: 29 front, 145 rear. Rear blades are per-arm variants, so several SKUs share one size |
| Adaptors | 72: 33 front, 37 rear, and `tbc` in each position |
| Kits | 1,005 distinct blade and adaptor combinations |
| Rear blade sold | 1,221 cars |
| Single-wiper cars | 28. The front kit is the driver blade only |
| Staff check | 25 cars: 5 with no front connector code, 20 with a rear blade and no rear connector code |

Three gaps in the source data are expected, not errors:

- 31 cars have a rear wiper with no recorded size. They get no rear blade and the review sheet marks
  `rear_size_missing=Yes`.
- An empty connector code becomes the `tbc` adaptor, SKU `EF-ADP-TBC`, label `Needs staff check`.
- One label, `Nissan Pulsar (N14, Hatch)` 1990-1995, holds two rows with different kits, because the 2-door
  and 4-door difference lives in the car's full name and not in its series or body. The finder shows one kit.
  The build prints this as a `label-collision` warning on every run.

## Prices

Prices live in `data/clickblades-skus.csv` and reach the storefront through the index. The ladder:

| Blade | Size | Price (AUD) |
| --- | --- | --- |
| Front plain, `EF-BLADE-` | 12 to 15 in | 16.95 |
| Front plain | 16 to 19 in | 19.95 |
| Front plain | 20 to 23 in | 22.95 |
| Front plain | 24 to 27 in | 26.95 |
| Front plain | 28 to 32 in | 29.95 |
| Front spray, `EF-SPRAY-` | same bands | 4.00 more than the plain blade |
| Rear | 7 to 11 in | 14.95 |
| Rear | 12 to 15 in | 16.95 |
| Rear | 16 to 19 in | 19.95 |
| Rear | 20 to 24 in | 22.95 |

A size is a token, never a number. The one 9.5 in rear blade, `EF-REAR-9.5IN-10Q-HAVAL`, keeps the string
`9.5` from the CSV to the cart line.

## What Matt fills in

1. `variant_id` in `data/clickblades-skus.csv`. Import `docs/clickblades-shopify-skus.csv` into Shopify first,
   then paste each product's variant ID. `0000000000000` means not bound yet.
2. `matt_adaptor_sku`, `matt_kit_image_url` and `matt_fitting_video_url` in `data/clickblades-adaptors.csv`,
   using `docs/clickblades-matt-adaptor-map.csv` as the work sheet. The map shows what each connector looks
   like and how many cars it covers, biggest first.
3. The connector codes and sizes flagged on `docs/clickblades-staff-review-sheet.csv`.
4. The shop price in `data/clickblades-skus.csv`, if a blade should sell for more than the ladder.

Then rebuild, commit the four built files, and the section picks the data up.

## Copyright rule

The competitor reference image and the competitor reference video belong to another shop. They stay in
`docs/clickblades-matt-adaptor-map.csv`, which is internal, so Matt can see what a connector looks like when he
photographs his own. They never reach `assets/wiper-fitment-index.json`, and the self-test fails if the words
`http`, `uniwiper`, `youtube` or `youtu.be` appear anywhere in that index.

## What the shopper gets

Make, model and year, then one card: the blades for that car, their SKUs, the adaptor, the kit photo and the
fitting video. The card offers a front pair, and a front and rear set only when the car has a rear blade.
Prices come from the SKU table, never from a hard-coded number in the script.

An unbound blade is a preview, never a dead cart line. The card names the matched SKUs and adds nothing until
the variant IDs are bound. A missing kit photo or fitting video shows a "coming soon" note naming the adaptor.

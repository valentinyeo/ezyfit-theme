# Wiper SKU fitment engine

One car maps to the 2 or 3 physical blades Matt stocks. The store adds those blade variants in one click,
so Shopify deducts real warehouse stock and the packing slip prints the real SKUs.

No npm install. Node 22 only.

## Files

| File | Role |
| --- | --- |
| `data/wiper-skus.example.csv` | One row per blade in the warehouse: SKU, front or rear, size in inches, AUD price, Shopify variant ID |
| `data/wiper-adaptors.example.csv` | One row per connector type: code, adaptor SKU, label, kit photo, fitting video |
| `data/wiper-vehicles.example.csv` | One row per car generation: driver, passenger and optional rear size, connector code |
| `scripts/build-wiper-fitment.mjs` | Compiles the three tables into the storefront index and the two review tables |
| `assets/wiper-fitment-index.json` | Built. The only thing the storefront downloads |
| `docs/wiper-shopify-skus.csv` | Built. Product import file, one product per blade SKU |
| `docs/wiper-staff-review-sheet.csv` | Built. One row per car with the resolved SKUs, for the VA to sign off |
| `sections/wiper-sku-finder.liquid` | Storefront section, Make -> Model -> Year, then the matched set |
| `assets/wiper-sku-finder.js` | Section behaviour: renders the match and posts the variant IDs |

## Build

```
node scripts/build-wiper-fitment.mjs --build
node scripts/build-wiper-fitment.mjs --self-test
```

`--build` stops on the first table with a problem and names the file, the row and the missing size. Nothing
is written when the tables do not add up.

## Going live with Matt's real codes

1. Put the real warehouse SKUs and AUD prices in `data/wiper-skus.example.csv`. Keep one row per physical blade.
2. Import `docs/wiper-shopify-skus.csv` into Shopify, then paste each product's variant ID into the `variant_id`
   column of the SKU table. `0000000000000` means not bound yet.
3. Replace `data/wiper-adaptors.example.csv` kit photo and video URLs with the real ones. `PLACEHOLDER` in a URL
   means "coming soon" on the storefront.
4. Check every row of `docs/wiper-staff-review-sheet.csv`. Sizes in the example file are public fitment lists,
   not Matt's measurement of his own stock.
5. Rebuild, commit the three generated files, and add the "Wiper SKU Finder" section to a page in the theme editor.

## What the storefront does with an unbound variant ID

An unbound blade is a preview, never a dead cart line. The section shows the matched SKUs and adds nothing.

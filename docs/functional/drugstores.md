# Drugstores

The drugstores DA, Etos, Kruidvat and Trekpleister, next to the supermarkets: the full assortment and offers of all four from their own product pages. Part of the [functional design](../FUNCTIONAL_DESIGN.md).

## Source

All four drugstores are scraped from the product pages in their own product sitemaps (below): one run
fetches the assortment and the offers. Etos, Kruidvat and Trekpleister have no separate offers source:
when their assortment step fails, the run has no offers and is retried a few hours later. (Until December
2026 their offers came from reclamefolder.nl's folder offers; that source was removed.)

Holland & Barrett is not scraped: its product pages and the products on
its offer pages sit behind an AWS WAF challenge (HTTP 202 `x-amzn-waf-action: challenge`), which the scraper
does not solve.

## Behaviour

| ID | Requirement | Status |
|---|---|---|
| FR-010.9 | System SHALL schedule the drugstores like the supermarkets (one `scheduled_runs` row each, first 03:00 after the run's expiry: the most common end date of its offers) | ✅ Implemented |
| FR-010.10 | The public API SHALL mark each shop with `kind`: `supermarket` or `drugstore` | ✅ Implemented |


## Etos assortment

etos.nl lists every product in its product sitemap (`sitemap_index.xml` -> `sitemap_0-product.xml`, about
11,300 pages), which robots.txt allows; its search, filter and paging URLs are disallowed and not used. Each
product page carries the analytics event of the product details (`data-gtm-event`: regular price, brand,
category path, promotion name) and schema.org JSON-LD (EAN, image, current price, `priceValidUntil`).

| ID | Requirement | Status |
|---|---|---|
| FR-010.11 | System SHALL fetch Etos' full assortment from the product pages in the product sitemap, two at a time with a pause (about an hour per run), with regular price, brand, EAN, image, pack quantity from the name and the category as the two top levels of Etos' path | ✅ Implemented |
| FR-010.12 | System SHALL take Etos' offers from the same pages (one run): the promotion name ("1+1 GRATIS", "1 VOOR € 37"), of several names ("2e HALVE PRIJS \| 10% KORTING") the lowest price per item, or a lower current price; the end date is `priceValidUntil` when it is within 60 days, else the end of the week. | ✅ Implemented |
| FR-010.13 | System SHALL fail the Etos assortment step when fewer than half of the product pages can be read, rather than mark most products as gone | ✅ Implemented |

## Kruidvat and Trekpleister assortment and offers

kruidvat.nl and trekpleister.nl (A.S. Watson, SAP Commerce with a Spartacus front end) answer a request
with only a User-Agent with HTTP 403 (Akamai), also on `robots.txt`, but serve the same pages to a
request with the full set of headers a browser sends; the scraper sends those (`utils/BrowserHeaders.ts`)
and needs no browser. robots.txt allows the product pages and the sitemaps (`/sitemap.xml`, gzipped
product sitemaps under `/api/v2/kvn-spa/sitemaps` and `/api/v2/kvtp-spa/sitemaps`); search (`*/search?*`),
`/ajax*` and the shop API are disallowed and not used. Kruidvat's sitemaps list about 57,000 products, of
which about 44,700 are marketplace products of other sellers (`/p/mp-...`, not in the stores) and left
out; Trekpleister lists about 9,300. Each product page embeds the product in its app state
(`spartacus-app-state`).

| ID | Requirement | Status |
|---|---|---|
| FR-010.17 | System SHALL fetch the own assortment of Kruidvat and Trekpleister from the product pages in their product sitemaps, two at a time with a pause, with the regular price (the struck-through price during a markdown), brand, EAN, image, category as the two top levels of the shop's path and the pack quantity from the pack size under the name ("Geneesmiddel - 20stuks"; a weight in brackets such as a diaper's "(9-14 kg)" is ignored), else from the name | ✅ Implemented |
| FR-010.18 | System SHALL take the offers from the same pages: the lowest price per item of a markdown and the running promotions whose name gives a price ("1+1 gratis", "2e halve prijs", "15% korting", also on top of a markdown). Promotions without a price (free delivery, a free gift) are no offer. The end date is the promotion's when within 60 days, else the end of the week. The special discount is the deal without the product group ("Kruidvat Pure & Soft 1+1 gratis" -> "1+1 gratis") | ✅ Implemented |
| FR-010.19 | System SHALL fail the assortment step when fewer than half of the product pages can be read | ✅ Implemented |

## DA assortment and offers

da.nl (Next.js on Magento 2) allows crawling except search, account, cart, checkout and wishlist. Its
product sitemap (`/sitemap/products.xml`) lists about 41,000 product pages; each embeds the Magento product
in `__NEXT_DATA__`. The offers page renders only its first 24 offers on the server (further pages load in the
browser through DA's API), so the offers come from the product pages too.

| ID | Requirement | Status |
|---|---|---|
| FR-010.14 | System SHALL fetch DA's full assortment from the product pages in the product sitemap, three at a time with a pause (a little over two hours per run), with regular price, pack quantity from `qty_pieces`/`qty_unit` (milliliter and gram to l and kg, counted units such as tablets to pieces), the brand after "Merken" in the category path and the category as the first two levels before it. DA publishes no barcode | ✅ Implemented |
| FR-010.15 | System SHALL take DA's offers from the same pages: a multi-buy with its price per item (`label_qty`, `label_price`; "3 voor de prijs van 1") or a final price below the regular price. DA publishes no end date: an offer runs to the end of the week and the next run sees it again while it lasts | ✅ Implemented |
| FR-010.16 | When the assortment step is off (`CATALOG_ENABLED=false`) or failed, DA's offers client reads the same product pages for the offers only | ✅ Implemented |

The crawl of Etos, DA, Kruidvat and Trekpleister is shared (`utils/PageCrawl.crawlPages`): a page that fails after the retries is
skipped, and fewer than half readable pages fail the step (FR-010.13).

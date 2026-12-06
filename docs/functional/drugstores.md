# Drugstores

The weekly folder offers of the drugstores Etos, Kruidvat and Trekpleister, next to the supermarkets. Part of the [functional design](../FUNCTIONAL_DESIGN.md).

## Source

Kruidvat and Trekpleister refuse every automated request to their own sites (HTTP 403, also on
`robots.txt`), and the scraper does not work around that. Their offers, and those of Etos, come from
**reclamefolder.nl** (DPG Media), which publishes the folder offers of Dutch shops and allows crawling
(`robots.txt`: `Allow: /`). The site reads them from its GraphQL API `https://graphql.reclamefolder.nl/`
(`offersSearch` with a filter on the shop name, 100 per page); the scraper uses the same query.

Holland & Barrett and DA are not on reclamefolder.nl and are not scraped yet.

## Behaviour

| ID | Requirement | Status |
|---|---|---|
| FR-010.1 | System SHALL fetch every folder offer of Etos, Kruidvat and Trekpleister from reclamefolder.nl, page by page, in one run per shop | ✅ Implemented |
| FR-010.2 | System SHALL keep only price promotions: an offer price (`offerPrice`) below the folder price (`normalPrice`). Folder items without a lower price (gift sets, photo products) are not offers | ✅ Implemented |
| FR-010.3 | System SHALL skip offers that ended or have not started yet (the next folder is often published a few days early) | ✅ Implemented |
| FR-010.4 | System SHALL keep the shop's promotion wording as the special discount ("2+2 gratis", "2e halve prijs", "40% korting"), else the discount as a percentage | ✅ Implemented |
| FR-010.5 | System SHALL read the pack quantity from the name, else from a short description or a price example ("Prijsvoorbeeld: 2 x 250 ml"). Prices are for the pack the folder shows | ✅ Implemented |
| FR-010.6 | System SHALL take the brand from reclamefolder's brand list (the longest one the name starts with) and the category from its most specific product category, else "Folderaanbieding". Neither names a single Baskit category (FR-009), so the name classifier gives the Baskit category: drugstore folders also carry food, toys and household goods | ✅ Implemented |
| FR-010.7 | System SHALL keep one offer per name (the cheapest): offers are matched to products by name, as the source has no product id | ✅ Implemented |
| FR-010.8 | System SHALL end a drugstore run at the earliest end date of its offers, so a new weekly folder is fetched although a two-week folder is still running | ✅ Implemented |
| FR-010.9 | System SHALL schedule the drugstores like the supermarkets (one `scheduled_runs` row each, first 03:00 after the run's expiry) | ✅ Implemented |
| FR-010.10 | The public API SHALL mark each shop with `kind`: `supermarket` or `drugstore` | ✅ Implemented |

The drugstores have no assortment scraper: a run only fetches the offers (`getCatalogClient` returns null).

**Example (Kruidvat, 4 December 2026):** 1083 folder offers; 543 with an offer price, of which 170 belong to
the folder starting 7 December; 363 discounts after one per name.

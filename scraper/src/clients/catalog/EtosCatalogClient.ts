import { AxiosInstance } from "axios";
import moment from "moment";
import CatalogClient, { CatalogOffers } from "./CatalogClient";
import { ICatalogProduct } from "../../interfaces/ICatalogProduct";
import { scraperLogger } from "../../utils/Logger";
import { crawlPages } from "../../utils/PageCrawl";
import { folderExpireDate, promotionPrice } from "../../utils/Promotion";
import { parseQuantity, unitPriceText } from "../../utils/Quantity";
import EtosSite, { EtosProduct } from "../etos/EtosSite";

// Two pages at a time with a pause after each: about three pages a second,
// so the whole assortment (about 11,000 pages) takes about an hour.
const PARALLEL = 2;
const PAUSE_MS = 500;
// A promotion's end date is weeks away at most; a regular price is valid
// for a year.
const MAX_PROMOTION_DAYS = 60;

const round2 = (value: number) => Math.round(value * 100) / 100;

/** The category as the two top levels of Etos' path ("Verzorging, Lichaamsverzorging"). */
export function etosCategory(product: EtosProduct): string {
  return product.categories.slice(0, 2).join(", ") || "Overig";
}

/** Maps one Etos product to the catalog shape, at its regular price. */
export function mapEtosProduct(product: EtosProduct): ICatalogProduct {
  const quantity = parseQuantity(product.name);
  return {
    externalId: product.id,
    name: product.name,
    brand: product.brand,
    category: etosCategory(product),
    unitSize: null,
    quantity,
    price: product.regularPrice,
    priceSource: "supermarket",
    unitPrice: unitPriceText(product.regularPrice, quantity),
    imageUrl: product.imageUrl,
    productUrl: product.url,
    ean: product.ean,
  };
}

/**
 * The best of the product's promotions, as Etos lists them ("2e HALVE PRIJS |
 * 10% KORTING"): the lowest price per item, with its name. A lower current
 * price ("1 VOOR € 37" shows as the JSON-LD price) counts for every name that
 * is no multi-buy itself.
 */
export function bestPromotion(
  names: string,
  regular: number,
  lower: number | null
): { price: number; label: string } | null {
  const parts = names.split("|").map((part) => part.trim()).filter(Boolean);
  let best: { price: number; label: string } | null = null;
  for (const label of parts.length > 0 ? parts : [""]) {
    const price = promotionPrice(label, regular, null) ?? lower;
    if (price !== null && price < regular - 0.001 && (!best || price < best.price)) best = { price, label };
  }
  if (lower !== null && (!best || lower < best.price)) best = { price: lower, label: best?.label ?? parts[0] ?? "" };
  return best;
}

/**
 * The product's current promotion as a discount; null without a price
 * promotion. The price per item comes from the promotion name ("1+1 GRATIS",
 * "2e HALVE PRIJS") or from the lower current price ("1 VOOR € 37"). The end
 * date is the current price's end date when that is near, else the end of
 * the week (Etos' folder runs Monday to Sunday).
 */
export function mapEtosOffer(product: EtosProduct, now: Date = new Date()): IProductDiscountDetails | null {
  const regular = product.regularPrice;
  const lower = product.price !== null && product.price < regular - 0.001 ? product.price : null;
  if (!product.discountName && lower === null) return null;
  const best = bestPromotion(product.discountName, regular, lower);
  if (!best) return null;
  const discountPrice = best.price;

  // priceValidUntil is a date ("2026-12-13"): the promotion runs through that day.
  const until = product.priceValidUntil ? moment(product.priceValidUntil).endOf("day") : null;
  const near = until?.isValid() && until.diff(moment(now), "days") <= MAX_PROMOTION_DAYS;
  const expire = near ? until! : moment(now).endOf("isoWeek");
  if (expire.toDate() <= now) return null;

  const quantity = parseQuantity(product.name);
  return {
    name: product.name,
    originalPrice: regular,
    discountPrice: round2(discountPrice),
    unitPrice: unitPriceText(discountPrice, quantity),
    quantity,
    specialDiscount: best.label.toLowerCase() || `${Math.round((1 - discountPrice / regular) * 100)}% korting`,
    category: etosCategory(product),
    supermarket: "Etos",
    expireDate: expire.toISOString(true),
    productUrl: product.url,
    externalId: product.id,
    imageUrl: product.imageUrl,
    brand: product.brand,
    ean: product.ean,
  };
}

/**
 * Etos' full assortment from its product pages (via the product sitemap), and
 * the promotions those pages show, so one run fetches both.
 */
class EtosCatalogClient extends CatalogClient {
  readonly supermarket = "Etos";

  private site: EtosSite;
  private offers: IProductDiscountDetails[] = [];

  constructor(http?: AxiosInstance, private pauseMs: number = PAUSE_MS) {
    super();
    this.site = new EtosSite(http);
  }

  async fetchCatalog(onPage: (products: ICatalogProduct[]) => Promise<void>): Promise<void> {
    this.offers = [];
    const urls = await this.site.productUrls();
    scraperLogger.info(`Etos: ${urls.length} product pages in the sitemap`);

    const now = new Date();
    const { readable, failed } = await crawlPages(
      "Etos",
      urls,
      (url) => this.site.product(url),
      async (products) => {
        for (const product of products) {
          const offer = mapEtosOffer(product, now);
          if (offer) this.offers.push(offer);
        }
        await onPage(products.map(mapEtosProduct));
      },
      { parallel: PARALLEL, pauseMs: this.pauseMs }
    );
    scraperLogger.info(`Etos: ${readable} products, ${this.offers.length} offers, ${failed} pages failed`);
  }

  catalogOffers(): CatalogOffers | null {
    if (this.offers.length === 0) return null;
    return { discounts: this.offers, expireDate: folderExpireDate(this.offers) };
  }
}

export default EtosCatalogClient;

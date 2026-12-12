import { AxiosInstance } from "axios";
import moment from "moment";
import CatalogClient, { CatalogOffers } from "./CatalogClient";
import { ICatalogProduct } from "../../interfaces/ICatalogProduct";
import { scraperLogger } from "../../utils/Logger";
import { crawlPages } from "../../utils/PageCrawl";
import { folderExpireDate, promotionPrice } from "../../utils/Promotion";
import { parseQuantity, unitPriceText } from "../../utils/Quantity";
import KruidvatSite, { KruidvatProduct, KruidvatShop } from "../kruidvat/KruidvatSite";

// Two pages at a time with a pause after each. The pages are large (over a
// megabyte), so the own assortment (about 12,300 pages at Kruidvat, 9,300 at
// Trekpleister) takes two to three hours.
const PARALLEL = 2;
const PAUSE_MS = 500;
// A promotion's end date is weeks away at most; "Gratis thuisbezorgd" runs for years.
const MAX_PROMOTION_DAYS = 60;

const round2 = (value: number) => Math.round(value * 100) / 100;

/** The category as the two top levels of the shop's path ("Gezondheid, Zelfzorg"). */
export function kruidvatCategory(product: KruidvatProduct): string {
  return product.categories.slice(0, 2).join(", ") || "Overig";
}

/**
 * The pack quantity: from the pack size under the name ("Geneesmiddel - 20stuks"), else from the name.
 * Text in brackets is no pack size: diapers show the baby's weight ("mt 4+ (9-14 kg), 70 stuks").
 */
export function kruidvatQuantity(product: KruidvatProduct) {
  return parseQuantity(product.packSize?.replace(/\([^)]*\)/g, " ")) ?? parseQuantity(product.name);
}

/** Maps one product to the catalog shape, at its regular price (the struck-through price during a markdown). */
export function mapKruidvatProduct(product: KruidvatProduct): ICatalogProduct {
  const quantity = kruidvatQuantity(product);
  const price = product.oldPrice ?? product.price;
  return {
    externalId: product.id,
    name: product.name,
    brand: product.brand,
    category: kruidvatCategory(product),
    unitSize: null,
    quantity,
    price,
    priceSource: "supermarket",
    unitPrice: unitPriceText(price, quantity),
    imageUrl: product.imageUrl,
    productUrl: product.url,
    ean: product.ean,
  };
}

/**
 * The product's current offer as a discount; null without one. The offer is
 * the lowest price per item of a markdown (a struck-through price) and the
 * running promotions whose name gives a price ("1+1 gratis", "2e halve
 * prijs", "15% korting", on top of a markdown). Promotions without a price,
 * such as free delivery or a free gift, are no offer. The end date is the
 * promotion's when near, else the end of the week (the folder runs Monday to
 * Sunday).
 */
export function mapKruidvatOffer(product: KruidvatProduct, shop: string, now: Date = new Date()): IProductDiscountDetails | null {
  const regular = product.oldPrice ?? product.price;
  let best: { price: number; label: string; end: moment.Moment | null } | null =
    product.oldPrice !== null ? { price: product.price, label: "", end: null } : null;

  for (const promotion of product.promotions) {
    const start = promotion.startDate ? moment(promotion.startDate) : null;
    const end = promotion.endDate ? moment(promotion.endDate) : null;
    if ((start?.isValid() && start.toDate() > now) || (end?.isValid() && end.toDate() <= now)) continue;
    const price = promotionPrice(promotion.name, product.price, null);
    if (price === null || price >= regular - 0.001) continue;
    if (!best || price < best.price) best = { price, label: promotion.name, end: end?.isValid() ? end : null };
  }
  if (!best) return null;

  const near = best.end && best.end.diff(moment(now), "days") <= MAX_PROMOTION_DAYS;
  const expire = near ? best.end! : moment(now).endOf("isoWeek");
  const quantity = kruidvatQuantity(product);
  return {
    name: product.name,
    originalPrice: regular,
    discountPrice: round2(best.price),
    unitPrice: unitPriceText(best.price, quantity),
    quantity,
    specialDiscount: promotionLabel(best.label) || `${Math.round((1 - best.price / regular) * 100)}% korting`,
    category: kruidvatCategory(product),
    supermarket: shop,
    expireDate: expire.toISOString(true),
    productUrl: product.url,
    externalId: product.id,
    imageUrl: product.imageUrl,
    brand: product.brand,
    ean: product.ean,
  };
}

/** The deal of a promotion name without the product group before it: "Kruidvat Pure & Soft 1+1 gratis" -> "1+1 gratis". */
export function promotionLabel(name: string): string {
  const deal = name.match(/(\d+\s*\+\s*\d+\s*gratis|\d+e\s*halve\s*prijs|\d+(?:[.,]\d+)?\s*%\s*korting|\d+\s*voor\s*€?\s*\d+(?:[.,]\d+)?)/i);
  return (deal ? deal[1] : name).toLowerCase();
}

/**
 * The own assortment of Kruidvat or Trekpleister from their product pages
 * (via the product sitemaps), and the offers those pages show, so one run
 * fetches both.
 */
class KruidvatCatalogClient extends CatalogClient {
  readonly supermarket: string;

  private site: KruidvatSite;
  private offers: IProductDiscountDetails[] = [];

  constructor(shop: KruidvatShop, http?: AxiosInstance, private pauseMs: number = PAUSE_MS) {
    super();
    this.supermarket = shop.name;
    this.site = new KruidvatSite(shop, http);
  }

  async fetchCatalog(onPage: (products: ICatalogProduct[]) => Promise<void>): Promise<void> {
    this.offers = [];
    const urls = await this.site.productUrls();
    scraperLogger.info(`${this.supermarket}: ${urls.length} product pages in the sitemap`);

    const now = new Date();
    const { readable, failed } = await crawlPages(
      this.supermarket,
      urls,
      (url) => this.site.product(url),
      async (products) => {
        for (const product of products) {
          const offer = mapKruidvatOffer(product, this.supermarket, now);
          if (offer) this.offers.push(offer);
        }
        await onPage(products.map(mapKruidvatProduct));
      },
      { parallel: PARALLEL, pauseMs: this.pauseMs }
    );
    scraperLogger.info(`${this.supermarket}: ${readable} products, ${this.offers.length} offers, ${failed} pages failed`);
  }

  catalogOffers(): CatalogOffers | null {
    if (this.offers.length === 0) return null;
    return { discounts: this.offers, expireDate: folderExpireDate(this.offers) };
  }
}

export default KruidvatCatalogClient;

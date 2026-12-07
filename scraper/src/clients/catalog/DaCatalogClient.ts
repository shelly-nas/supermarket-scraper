import { AxiosInstance } from "axios";
import moment from "moment";
import CatalogClient, { CatalogOffers } from "./CatalogClient";
import { ICatalogProduct } from "../../interfaces/ICatalogProduct";
import { scraperLogger } from "../../utils/Logger";
import { crawlPages } from "../../utils/PageCrawl";
import { folderExpireDate } from "../../utils/Promotion";
import { parseQuantity, unitPriceText } from "../../utils/Quantity";
import { decodeHtml } from "../etos/EtosSite";
import DaSite, { DaProductNode, daBrand, daCategory, daProductUrl, daQuantity } from "../da/DaSite";

// Three pages at a time with a pause after each: about five pages a second,
// so the whole assortment (about 41,000 pages) takes a little over two hours.
const PARALLEL = 3;
const PAUSE_MS = 300;

const round2 = (value: number) => Math.round(value * 100) / 100;

const priceOf = (product: DaProductNode, which: "regular_price" | "final_price") => {
  const value = product.price_range?.minimum_price?.[which]?.value;
  return typeof value === "number" && value > 0 ? value : null;
};

const quantityOf = (product: DaProductNode) => daQuantity(product) ?? parseQuantity(product.name);

/** Maps one DA product to the catalog shape, at its regular price; null without a price. */
export function mapDaProduct(product: DaProductNode): ICatalogProduct | null {
  const price = priceOf(product, "regular_price");
  if (price === null) return null;
  const quantity = quantityOf(product);
  const pieces = parseFloat(product.qty_pieces ?? "");
  return {
    externalId: product.sku,
    name: decodeHtml(product.name).trim(),
    brand: daBrand(product),
    category: daCategory(product),
    unitSize: Number.isFinite(pieces) && product.qty_unit ? `${pieces} ${product.qty_unit.toLowerCase()}` : null,
    quantity,
    price,
    priceSource: "supermarket",
    unitPrice: unitPriceText(price, quantity),
    imageUrl: product.small_image?.url ?? product.image?.url ?? null,
    productUrl: daProductUrl(product),
  };
}

/**
 * A multi-buy as DA advertises it: "3 voor de prijs van 1" when the items
 * together cost a whole number of regular prices (label_price is rounded to
 * cents), else "3 voor 9,99".
 */
export function multiBuyLabel(count: number, perItem: number, regular: number): string {
  const total = perItem * count;
  const paid = Math.round(total / regular);
  if (paid >= 1 && paid < count && Math.abs(total - paid * regular) <= 0.01 * count) {
    return `${count} voor de prijs van ${paid}`;
  }
  return `${count} voor ${total.toFixed(2).replace(".", ",")}`;
}

/**
 * The product's current promotion as a discount; null without one. A
 * multi-buy ("3 voor 9,99") has its price per item in label_price, a price
 * promotion a final price below the regular price. DA publishes no end date:
 * the offer runs to the end of the week, and the next run sees it again
 * while it lasts.
 */
export function mapDaOffer(product: DaProductNode, now: Date = new Date()): IProductDiscountDetails | null {
  const regular = priceOf(product, "regular_price");
  if (regular === null) return null;
  const final = priceOf(product, "final_price");
  const perItem = typeof product.label_price === "number" && product.label_price > 0 ? product.label_price : null;
  const count = typeof product.label_qty === "number" && product.label_qty > 1 ? product.label_qty : null;

  let price: number;
  let label: string;
  if (perItem !== null && count !== null && perItem < regular - 0.001) {
    price = perItem;
    label = multiBuyLabel(count, perItem, regular);
  } else if (final !== null && final < regular - 0.001) {
    price = final;
    label = `${Math.round((1 - final / regular) * 100)}% korting`;
  } else {
    return null;
  }

  const quantity = quantityOf(product);
  return {
    name: decodeHtml(product.name).trim(),
    originalPrice: regular,
    discountPrice: round2(price),
    unitPrice: unitPriceText(price, quantity),
    quantity,
    specialDiscount: label,
    category: daCategory(product),
    supermarket: "DA",
    expireDate: moment(now).endOf("isoWeek").toISOString(true),
    productUrl: daProductUrl(product),
    externalId: product.sku,
    imageUrl: product.small_image?.url ?? product.image?.url ?? null,
    brand: daBrand(product),
  };
}

/** Reads every DA product page once; shared by the catalog and the offers client. */
export async function crawlDa(
  site: DaSite,
  pauseMs: number,
  onProducts: (products: DaProductNode[]) => Promise<void>
): Promise<{ readable: number; failed: number }> {
  const urls = await site.productUrls();
  scraperLogger.info(`DA: ${urls.length} product pages in the sitemap`);
  return crawlPages("DA", urls, (url) => site.product(url), onProducts, { parallel: PARALLEL, pauseMs });
}

/**
 * DA's full assortment from its product pages (via the product sitemap), and
 * the promotions those pages show, so one run fetches both.
 */
class DaCatalogClient extends CatalogClient {
  readonly supermarket = "DA";

  private site: DaSite;
  private offers: IProductDiscountDetails[] = [];

  constructor(http?: AxiosInstance, private pauseMs: number = PAUSE_MS) {
    super();
    this.site = new DaSite(http);
  }

  async fetchCatalog(onPage: (products: ICatalogProduct[]) => Promise<void>): Promise<void> {
    this.offers = [];
    const now = new Date();
    const { readable, failed } = await crawlDa(this.site, this.pauseMs, async (products) => {
      for (const product of products) {
        const offer = mapDaOffer(product, now);
        if (offer) this.offers.push(offer);
      }
      const mapped = products.map(mapDaProduct).filter((p): p is ICatalogProduct => p !== null);
      if (mapped.length > 0) await onPage(mapped);
    });
    scraperLogger.info(`DA: ${readable} products, ${this.offers.length} offers, ${failed} pages failed`);
  }

  catalogOffers(): CatalogOffers | null {
    if (this.offers.length === 0) return null;
    return { discounts: this.offers, expireDate: folderExpireDate(this.offers) };
  }
}

export default DaCatalogClient;

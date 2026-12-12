import axios, { AxiosInstance } from "axios";
import { gunzipSync } from "zlib";
import { scraperLogger } from "../../utils/Logger";
import { BROWSER_HEADERS } from "../../utils/BrowserHeaders";
import { decodeHtml, sitemapLocations } from "../etos/EtosSite";

// kruidvat.nl and trekpleister.nl (A.S. Watson, SAP Commerce with a Spartacus
// front end) list every product in their product sitemaps, which robots.txt
// allows; search, ajax and the shop API are disallowed and not used. Each
// product page carries the product as the server rendered it in the app
// state (`spartacus-app-state`): price with the struck-through price, the
// promotions with their dates, brand, category path, pack size and EAN. The
// sites answer 403 to a request with only a User-Agent, so the requests carry
// the full set of browser headers (utils/BrowserHeaders).
const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 2000;

export interface KruidvatShop {
  name: "Kruidvat" | "Trekpleister";
  base: string;
}

export const KRUIDVAT: KruidvatShop = { name: "Kruidvat", base: "https://www.kruidvat.nl" };
export const TREKPLEISTER: KruidvatShop = { name: "Trekpleister", base: "https://www.trekpleister.nl" };

export interface KruidvatPromotion {
  /** The promotion as the shop names it, e.g. "Kruidvat Pure & Soft 1+1 gratis", "Wasmiddelen 15% korting". */
  name: string;
  startDate: string | null;
  endDate: string | null;
}

export interface KruidvatProduct {
  id: string;
  name: string;
  brand: string | null;
  /** Price now, a markdown included. */
  price: number;
  /** The struck-through price during a markdown ("van € 9,49"); null without one. */
  oldPrice: number | null;
  promotions: KruidvatPromotion[];
  /** Category path from the top, e.g. ["Gezondheid", "Zelfzorg", "Pijn", "Paracetamol"]. */
  categories: string[];
  /** Pack size as the shop shows it under the name, e.g. "Geneesmiddel - 20stuks", "75ml - Gevoelige huid". */
  packSize: string | null;
  ean: string | null;
  imageUrl: string | null;
  url: string;
}

const toNumber = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : parseFloat(String(value ?? ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? decodeHtml(value).replace(/\s+/g, " ").trim() : null;

/** The product as the page's app state holds it, its entries (details, list, variants) merged. */
function stateProduct(html: string): any | null {
  const match = html.match(/<script id="spartacus-app-state" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) return null;
  let state: any;
  try {
    state = JSON.parse(match[1]);
  } catch {
    return null;
  }
  const entities = state?.["cx-state"]?.product?.details?.entities;
  const entry = entities && Object.values(entities)[0];
  if (!entry || typeof entry !== "object") return null;
  return Object.assign({}, ...Object.values(entry as Record<string, any>).map((scope) => scope?.value ?? {}));
}

/** The image of the page's schema.org Product, an absolute URL. */
function jsonLdImage(html: string): string | null {
  const match = html.match(/<script id="json-ld" type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (!match) return null;
  try {
    const data = JSON.parse(match[1]);
    const nodes = Array.isArray(data?.["@graph"]) ? data["@graph"] : [data];
    const image = nodes.find((node: any) => node?.["@type"] === "Product")?.image;
    const url = Array.isArray(image) ? image[0] : image;
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

/** Reads a product page; null when it shows no product with a price (e.g. sold out for good). */
export function parseKruidvatProduct(html: string, url: string): KruidvatProduct | null {
  const product = stateProduct(html);
  const price = toNumber(product?.price?.value);
  const name = text(product?.name);
  if (!product?.code || !name || price === null) return null;

  const oldPrice = toNumber(product.price.oldValue);
  const promotions: KruidvatPromotion[] = (Array.isArray(product.promotions) ? product.promotions : [])
    .map((promotion: any) => ({
      name: text(promotion?.name) ?? "",
      startDate: typeof promotion?.startDate === "string" ? promotion.startDate : null,
      endDate: typeof promotion?.endDate === "string" ? promotion.endDate : null,
    }))
    .filter((promotion: KruidvatPromotion) => promotion.name);
  const categories = (product.categoriesHierarchy?.[0]?.categories ?? [])
    .map((category: any) => text(category?.name))
    .filter((name: string | null): name is string => name !== null);

  return {
    id: String(product.code),
    name,
    brand: text(product.masterBrand?.name),
    price,
    oldPrice: oldPrice !== null && oldPrice > price + 0.001 ? oldPrice : null,
    promotions,
    categories,
    packSize: text(product.shortDescription),
    ean: text(product.ean),
    imageUrl: jsonLdImage(html),
    url,
  };
}

/** The shop's own products in a product sitemap: marketplace products (".../p/mp-00003504") are left out. */
export function ownProductUrls(xml: string): string[] {
  return sitemapLocations(xml).filter((loc) => /\/p\/\d+$/.test(loc));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class KruidvatSite {
  private http: AxiosInstance;

  constructor(readonly shop: KruidvatShop, http?: AxiosInstance) {
    this.http =
      http ??
      axios.create({
        timeout: 60000,
        headers: BROWSER_HEADERS,
        // The product sitemaps come gzipped as a file (application/gzip).
        responseType: "arraybuffer",
      });
  }

  /** GET with retries on 429/5xx and network errors; null on 404/410 (product gone). */
  private async get(step: string, url: string): Promise<string | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await this.http.get(url);
        const body = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);
        return (body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : body).toString("utf8");
      } catch (error: any) {
        const status = error?.response?.status;
        if (status === 404 || status === 410) return null;
        const retryable = !status || status === 429 || status >= 500;
        if (!retryable || attempt >= MAX_ATTEMPTS) {
          throw new Error(`${this.shop.name} ${step}: ${status ? `HTTP ${status}` : error?.message ?? "request failed"}`);
        }
        scraperLogger.warn(`${this.shop.name}: ${step} ${status ?? error?.message}, retry ${attempt}/${MAX_ATTEMPTS - 1}`);
        await sleep(RETRY_DELAY_MS * 2 ** attempt);
      }
    }
  }

  /** Every own product page URL in the product sitemaps. */
  async productUrls(): Promise<string[]> {
    const index = await this.get("sitemap index", `${this.shop.base}/sitemap.xml`);
    const sitemaps = sitemapLocations(index ?? "").filter((loc) => /\/sitemaps\/Product-/.test(loc));
    if (sitemaps.length === 0) throw new Error(`${this.shop.name} sitemap index: no product sitemap`);
    const urls = new Set<string>();
    for (const sitemap of sitemaps) {
      for (const loc of ownProductUrls((await this.get("product sitemap", sitemap)) ?? "")) urls.add(loc);
    }
    return [...urls];
  }

  /** One product page; null when the page is gone or shows no product. */
  async product(url: string): Promise<KruidvatProduct | null> {
    const html = await this.get("product page", url);
    return html === null ? null : parseKruidvatProduct(html, url);
  }
}

export default KruidvatSite;

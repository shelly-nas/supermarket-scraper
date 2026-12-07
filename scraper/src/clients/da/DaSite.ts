import axios, { AxiosInstance } from "axios";
import { scraperLogger } from "../../utils/Logger";
import { Quantity } from "../../utils/Quantity";
import { decodeHtml, sitemapLocations } from "../etos/EtosSite";

// da.nl (Next.js on Magento 2) lists every product in its product sitemap,
// which robots.txt allows (only search, account, cart, checkout and wishlist
// are disallowed). Each product page embeds the Magento product in
// __NEXT_DATA__ (props.pageProps.products.items[0]): regular and final price,
// the multi-buy promotion (label_qty, label_price), the pack quantity
// (qty_pieces, qty_unit) and the category path, with the brand after "Merken".
// DA publishes no barcode and no promotion end date.
export const DA_BASE = "https://www.da.nl";
const PRODUCT_SITEMAP = `${DA_BASE}/sitemap/products.xml`;
const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 2000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";

export interface DaMoney {
  value: number | null;
}

export interface DaProductNode {
  sku: string;
  name: string;
  url_key: string | null;
  price_range?: { minimum_price?: { regular_price?: DaMoney; final_price?: DaMoney } };
  promotion_type?: string | null;
  label_qty?: number | null;
  label_price?: number | null;
  qty_pieces?: string | null;
  qty_unit?: string | null;
  categories?: { name: string }[] | null;
  small_image?: { url: string | null } | null;
  image?: { url: string | null } | null;
}

/** The Magento product embedded in a product page; null when the page has none. */
export function parseDaProduct(html: string): DaProductNode | null {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  try {
    const product = JSON.parse(match[1])?.props?.pageProps?.products?.items?.[0];
    return product?.sku && product?.name ? product : null;
  } catch {
    return null;
  }
}

const VOLUME_UNITS: Record<string, { unit: "l" | "kg"; factor: number }> = {
  milliliter: { unit: "l", factor: 0.001 },
  ml: { unit: "l", factor: 0.001 },
  liter: { unit: "l", factor: 1 },
  gram: { unit: "kg", factor: 0.001 },
  g: { unit: "kg", factor: 0.001 },
  kilogram: { unit: "kg", factor: 1 },
  kg: { unit: "kg", factor: 1 },
};

/**
 * The pack quantity from DA's own fields: "100.00 Milliliter" -> 0.1 l,
 * "133.00 Gram" -> 0.133 kg; counted units ("Tabletten", "Capsules",
 * "Stuks", "Ampullen") are pieces.
 */
export function daQuantity(product: DaProductNode): Quantity | null {
  const amount = parseFloat(product.qty_pieces ?? "");
  const unit = (product.qty_unit ?? "").trim().toLowerCase();
  if (!Number.isFinite(amount) || amount <= 0 || !unit) return null;
  const volume = VOLUME_UNITS[unit];
  if (volume) return { value: Math.round(amount * volume.factor * 1e6) / 1e6, unit: volume.unit };
  return { value: amount, unit: "stuk" };
}

/** The brand: DA files every product under "Merken" > brand. */
export function daBrand(product: DaProductNode): string | null {
  const names = (product.categories ?? []).map((c) => decodeHtml(c.name).trim());
  const at = names.indexOf("Merken");
  return at >= 0 && names[at + 1] ? names[at + 1] : null;
}

/** The category: the first two levels of the path before "Merken" and "Aanbiedingen". */
export function daCategory(product: DaProductNode): string {
  const names: string[] = [];
  for (const category of product.categories ?? []) {
    const name = decodeHtml(category.name).trim();
    if (name === "Merken" || name === "Aanbiedingen") break;
    names.push(name);
  }
  return names.slice(0, 2).join(", ") || "Overig";
}

export function daProductUrl(product: DaProductNode): string | null {
  return product.url_key ? `${DA_BASE}/product/${product.url_key}` : null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class DaSite {
  private http: AxiosInstance;

  constructor(http?: AxiosInstance) {
    this.http =
      http ??
      axios.create({
        timeout: 60000,
        headers: { "User-Agent": USER_AGENT, "Accept-Language": "nl-NL,nl;q=0.9" },
        responseType: "text",
        transformResponse: (data) => data,
      });
  }

  /** GET with retries on 429/5xx and network errors; null on 404/410 (product gone). */
  private async get(step: string, url: string): Promise<string | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await this.http.get(url);
        return String(response.data);
      } catch (error: any) {
        const status = error?.response?.status;
        if (status === 404 || status === 410) return null;
        const retryable = !status || status === 429 || status >= 500;
        if (!retryable || attempt >= MAX_ATTEMPTS) {
          throw new Error(`DA ${step}: ${status ? `HTTP ${status}` : error?.message ?? "request failed"}`);
        }
        scraperLogger.warn(`DA: ${step} ${status ?? error?.message}, retry ${attempt}/${MAX_ATTEMPTS - 1}`);
        await sleep(RETRY_DELAY_MS * 2 ** attempt);
      }
    }
  }

  /** Every product page URL in the product sitemap. */
  async productUrls(): Promise<string[]> {
    const xml = await this.get("product sitemap", PRODUCT_SITEMAP);
    const urls = sitemapLocations(xml ?? "").filter((loc) => loc.includes("/product/"));
    if (urls.length === 0) throw new Error("DA product sitemap: no products");
    return [...new Set(urls)];
  }

  /** One product page; null when the page is gone or shows no product. */
  async product(url: string): Promise<DaProductNode | null> {
    const html = await this.get("product page", url);
    return html === null ? null : parseDaProduct(html);
  }
}

export default DaSite;

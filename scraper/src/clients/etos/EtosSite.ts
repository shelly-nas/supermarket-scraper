import axios, { AxiosInstance } from "axios";
import { scraperLogger } from "../../utils/Logger";

// etos.nl (Salesforce Commerce Cloud) lists every product in its product
// sitemap, which robots.txt allows. Each product page carries two data
// blocks: the analytics event on the product details (`data-gtm-event`:
// regular price, brand, category path, promotion name) and schema.org JSON-LD
// (EAN, image, the current price and, during a promotion, its end date in
// priceValidUntil). Search, filter and paging URLs are disallowed by
// robots.txt and not used.
export const ETOS_BASE = "https://www.etos.nl";
const SITEMAP_INDEX = `${ETOS_BASE}/sitemap_index.xml`;
const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 2000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";

export interface EtosProduct {
  id: string;
  name: string;
  brand: string | null;
  /** Price without promotion (the analytics price). */
  regularPrice: number;
  /** Price now: the promotion price during a single-item promotion (JSON-LD). */
  price: number | null;
  /** End of the current price; during a promotion the promotion's last day. */
  priceValidUntil: string | null;
  /** Etos' promotion name, e.g. "1 VOOR € 37", "1+1 GRATIS"; empty without one. */
  discountName: string;
  /** Category path from the top, e.g. ["Verzorging", "Lichaamsverzorging", ...]. */
  categories: string[];
  ean: string | null;
  imageUrl: string | null;
  url: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", euro: "€",
  eacute: "é", egrave: "è", euml: "ë", ecirc: "ê", aacute: "á", agrave: "à", auml: "ä", acirc: "â",
  iacute: "í", iuml: "ï", oacute: "ó", ouml: "ö", ocirc: "ô", uacute: "ú", uuml: "ü", ucirc: "û",
  ccedil: "ç", ntilde: "ñ", Eacute: "É", Ouml: "Ö", Uuml: "Ü", reg: "®", trade: "™", copy: "©",
};

/** Decodes HTML entities, named and numeric ("L&#39;Or&eacute;al" -> "L'Oréal"). */
export function decodeHtml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : entity;
    }
    return NAMED_ENTITIES[code] ?? entity;
  });
}

/** Text from the page: entities decoded (the analytics data is encoded twice), spaces collapsed. */
const cleanText = (text: string) => decodeHtml(decodeHtml(text)).replace(/\s+/g, " ").trim();

const toNumber = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : parseFloat(String(value ?? ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** The product URLs in a sitemap. */
export function sitemapLocations(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decodeHtml(m[1]));
}

/** The schema.org Product node of a page's JSON-LD, if any. */
function jsonLdProduct(html: string): any | null {
  for (const match of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    let data: any;
    try {
      data = JSON.parse(match[1]);
    } catch {
      continue;
    }
    const nodes = Array.isArray(data?.["@graph"]) ? data["@graph"] : [data];
    const product = nodes.find((node: any) => node?.["@type"] === "Product");
    if (product) return product;
  }
  return null;
}

/** Reads a product page; null when it shows no product with a price. */
export function parseEtosProduct(html: string, url: string): EtosProduct | null {
  const gtm = html.match(/class="js-product-details[^"]*"[^>]*data-gtm-event="([^"]*)"/);
  if (!gtm) return null;
  let item: any;
  try {
    item = JSON.parse(decodeHtml(gtm[1]))?.items?.[0];
  } catch {
    return null;
  }
  const regularPrice = toNumber(item?.price);
  if (!item?.item_id || !item.item_name || regularPrice === null) return null;

  const ld = jsonLdProduct(html);
  const offer = Array.isArray(ld?.offers) ? ld.offers[0] : ld?.offers;
  const image = Array.isArray(ld?.image) ? ld.image[0] : ld?.image;
  const categories = [1, 2, 3, 4, 5, 6]
    .map((level) => item[level === 1 ? "item_category" : `item_category${level}`])
    .filter((name): name is string => typeof name === "string")
    .map(cleanText)
    .filter(Boolean);

  return {
    id: String(item.item_id),
    name: cleanText(String(item.item_name)),
    brand: (typeof item.item_brand === "string" && cleanText(item.item_brand)) || null,
    regularPrice,
    price: toNumber(offer?.price),
    priceValidUntil: typeof offer?.priceValidUntil === "string" ? offer.priceValidUntil : null,
    discountName: typeof item.item_discount_name === "string" ? cleanText(item.item_discount_name) : "",
    categories,
    ean: ld?.gtin13 ?? ld?.gtin ?? null,
    imageUrl: typeof image === "string" ? image : null,
    url,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class EtosSite {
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
          throw new Error(`Etos ${step}: ${status ? `HTTP ${status}` : error?.message ?? "request failed"}`);
        }
        scraperLogger.warn(`Etos: ${step} ${status ?? error?.message}, retry ${attempt}/${MAX_ATTEMPTS - 1}`);
        await sleep(RETRY_DELAY_MS * 2 ** attempt);
      }
    }
  }

  /** Every product page URL in the product sitemaps. */
  async productUrls(): Promise<string[]> {
    const index = await this.get("sitemap index", SITEMAP_INDEX);
    const sitemaps = sitemapLocations(index ?? "").filter((loc) => /-product\.xml$/.test(loc));
    if (sitemaps.length === 0) throw new Error("Etos sitemap index: no product sitemap");
    const urls = new Set<string>();
    for (const sitemap of sitemaps) {
      for (const loc of sitemapLocations((await this.get("product sitemap", sitemap)) ?? "")) {
        if (loc.includes("/producten/")) urls.add(loc);
      }
    }
    return [...urls];
  }

  /** One product page; null when the page is gone or shows no product. */
  async product(url: string): Promise<EtosProduct | null> {
    const html = await this.get("product page", url);
    return html === null ? null : parseEtosProduct(html, url);
  }
}

export default EtosSite;

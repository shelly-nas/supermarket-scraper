import { describe, it, expect, vi } from "vitest";
import { gzipSync } from "zlib";
import KruidvatSite, {
  KRUIDVAT,
  KruidvatProduct,
  TREKPLEISTER,
  ownProductUrls,
  parseKruidvatProduct,
} from "../clients/kruidvat/KruidvatSite";
import KruidvatCatalogClient, {
  kruidvatQuantity,
  mapKruidvatOffer,
  mapKruidvatProduct,
  promotionLabel,
} from "../clients/catalog/KruidvatCatalogClient";
import { ICatalogProduct } from "../interfaces/ICatalogProduct";
import { getCatalogClient, getSupermarketClient } from "../utils/ConfigHelper";
import { BROWSER_HEADERS } from "../utils/BrowserHeaders";

vi.mock("../utils/Logger", () => ({
  scraperLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// No real waiting between requests in tests.
vi.spyOn(global, "setTimeout").mockImplementation(((fn: () => void) => {
  fn();
  return 0 as any;
}) as any);

const NOW = new Date("2026-12-12T12:00:00+01:00");
const URL = "https://www.kruidvat.nl/kruidvat-pure-soft-maat-1-luiers-midpack/p/5480182";

/** A product page as Kruidvat serves it, reduced to the app state and the JSON-LD. */
function page(product: Record<string, unknown>) {
  const value = {
    code: "5480182",
    name: "Kruidvat Pure &amp; Soft Maat 1 Luiers Midpack",
    shortDescription: "26 stuks",
    ean: "8710000000001",
    masterBrand: { name: "Kruidvat", brandType: "Eigen merk" },
    price: { currencyIso: "EUR", formattedValue: "€ 8,49", value: 8.49 },
    categoriesHierarchy: [
      { categories: [{ name: "Baby" }, { name: "Luiers" }, { name: "Babyluiers" }] },
    ],
    promotions: [],
    ...product,
  };
  const state = {
    "e2-breadcrumb-pageBreadCrumbs$": { breadcrumbs: [] },
    "cx-state": {
      product: {
        details: {
          entities: { [String(value.code)]: { details: { value }, list: { value: { code: value.code } } } },
        },
      },
    },
  };
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "BreadcrumbList", itemListElement: [] },
      { "@type": "Product", name: value.name, image: "https://media.kruidvat.nl/medias/5480182.jpg" },
    ],
  };
  return `<html><script id="json-ld" type="application/ld+json">${JSON.stringify(ld)}</script>
    <script id="spartacus-app-state" type="application/json">${JSON.stringify(state)}</script></html>`;
}

const product = (extra: Partial<KruidvatProduct> = {}): KruidvatProduct => ({
  id: "5480182",
  name: "Kruidvat Pure & Soft Maat 1 Luiers Midpack",
  brand: "Kruidvat",
  price: 8.49,
  oldPrice: null,
  promotions: [],
  categories: ["Baby", "Luiers", "Babyluiers"],
  packSize: "26 stuks",
  ean: "8710000000001",
  imageUrl: "https://media.kruidvat.nl/medias/5480182.jpg",
  url: URL,
  ...extra,
});

const promotion = (name: string, endDate = "2026-12-13T23:59:59+0100", startDate = "2026-12-07T00:00:00+0100") => ({
  name,
  startDate,
  endDate,
});

describe("Kruidvat pages", () => {
  it("reads a product page", () => {
    expect(parseKruidvatProduct(page({}), URL)).toEqual(product());
  });

  it("reads a markdown and the promotions", () => {
    const parsed = parseKruidvatProduct(
      page({
        price: { value: 3.99, oldValue: 7.99, formattedOldValue: "€ 7,99" },
        promotions: [{ name: "Gratis Nivea Kerstornament", startDate: "2026-11-30T00:00:00+0100", endDate: "2026-12-13T23:59:59+0100" }],
      }),
      URL
    );
    expect(parsed?.price).toBe(3.99);
    expect(parsed?.oldPrice).toBe(7.99);
    expect(parsed?.promotions).toEqual([promotion("Gratis Nivea Kerstornament", "2026-12-13T23:59:59+0100", "2026-11-30T00:00:00+0100")]);
  });

  it("skips pages without a product or price", () => {
    expect(parseKruidvatProduct("<html></html>", URL)).toBeNull();
    expect(parseKruidvatProduct(page({ price: undefined }), URL)).toBeNull();
  });

  it("keeps only the shop's own products from a sitemap", () => {
    const xml = `<urlset><url><loc>https://www.kruidvat.nl/a/p/19865</loc></url>
      <url><loc>https://www.kruidvat.nl/chicco-co-sleeper/p/mp-00003504</loc></url></urlset>`;
    expect(ownProductUrls(xml)).toEqual(["https://www.kruidvat.nl/a/p/19865"]);
  });

  it("reads the gzipped product sitemaps from the index with browser headers and skips 404 pages", async () => {
    const pages: Record<string, string | Buffer> = {
      "https://www.trekpleister.nl/sitemap.xml": `<sitemapindex>
        <sitemap><loc>https://www.trekpleister.nl/api/v2/kvtp-spa/sitemaps/Homepage-nl-EUR</loc></sitemap>
        <sitemap><loc>https://www.trekpleister.nl/api/v2/kvtp-spa/sitemaps/Product-nl-EUR</loc></sitemap>
      </sitemapindex>`,
      "https://www.trekpleister.nl/api/v2/kvtp-spa/sitemaps/Product-nl-EUR": gzipSync(
        `<urlset><url><loc>https://www.trekpleister.nl/a/p/1</loc></url><url><loc>https://www.trekpleister.nl/b/p/2</loc></url></urlset>`
      ),
    };
    const get = vi.fn(async (url: string) => {
      if (url in pages) return { data: Buffer.from(pages[url]) };
      throw { response: { status: 404 } };
    });
    const site = new KruidvatSite(TREKPLEISTER, { get } as any);
    expect(await site.productUrls()).toEqual(["https://www.trekpleister.nl/a/p/1", "https://www.trekpleister.nl/b/p/2"]);
    expect(await site.product("https://www.trekpleister.nl/a/p/1")).toBeNull();
    expect(BROWSER_HEADERS["Sec-Fetch-Mode"]).toBe("navigate");
  });

  it("names the HTTP status after the retries", async () => {
    const get = vi.fn(async () => {
      throw { response: { status: 403 } };
    });
    await expect(new KruidvatSite(KRUIDVAT, { get } as any).productUrls()).rejects.toThrow("Kruidvat sitemap index: HTTP 403");
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("Kruidvat catalog and offers", () => {
  it("maps a product at its regular price", () => {
    expect(mapKruidvatProduct(product({ price: 3.99, oldPrice: 7.99 }))).toEqual<ICatalogProduct>({
      externalId: "5480182",
      name: "Kruidvat Pure & Soft Maat 1 Luiers Midpack",
      brand: "Kruidvat",
      category: "Baby, Luiers",
      unitSize: null,
      quantity: { value: 26, unit: "stuk" },
      price: 7.99,
      priceSource: "supermarket",
      unitPrice: expect.any(String),
      imageUrl: "https://media.kruidvat.nl/medias/5480182.jpg",
      productUrl: URL,
      ean: "8710000000001",
    });
  });

  it("reads the quantity from the pack size before the name", () => {
    expect(kruidvatQuantity(product({ name: "Kruidvat Paracetamol 500mg Liquid Caps", packSize: "Geneesmiddel - 20stuks" }))).toEqual({
      value: 20,
      unit: "stuk",
    });
    expect(kruidvatQuantity(product({ name: "Sensodyne Tandpasta", packSize: "75ml - Glazuurbescherming" }))).toEqual({
      value: 0.075,
      unit: "l",
    });
    expect(kruidvatQuantity(product({ packSize: "mt 4+ (9-14 kg), 70 stuks" }))).toEqual({ value: 70, unit: "stuk" });
  });

  it("works out a multi-buy promotion per item", () => {
    const offer = mapKruidvatOffer(product({ promotions: [promotion("Kruidvat Pure & Soft 1+1 gratis")] }), "Kruidvat", NOW)!;
    expect(offer.originalPrice).toBe(8.49);
    expect(offer.discountPrice).toBe(4.25);
    expect(offer.specialDiscount).toBe("1+1 gratis");
    expect(offer.supermarket).toBe("Kruidvat");
    expect(offer.expireDate).toBe("2026-12-13T23:59:59.000+01:00");
  });

  it("takes a markdown as an offer until the end of the week", () => {
    const offer = mapKruidvatOffer(product({ price: 7.59, oldPrice: 9.49 }), "Kruidvat", NOW)!;
    expect(offer.originalPrice).toBe(9.49);
    expect(offer.discountPrice).toBe(7.59);
    expect(offer.specialDiscount).toBe("20% korting");
    expect(new Date(offer.expireDate).getTime()).toBe(new Date("2026-12-13T23:59:59.999+01:00").getTime());
  });

  it("applies a percentage promotion on top of a markdown", () => {
    const offer = mapKruidvatOffer(
      product({ price: 11.99, oldPrice: 42.99, promotions: [promotion("Wasmiddelen 15% korting")] }),
      "Kruidvat",
      NOW
    )!;
    expect(offer.originalPrice).toBe(42.99);
    expect(offer.discountPrice).toBe(10.19);
    expect(offer.specialDiscount).toBe("15% korting");
  });

  it("has no offer for promotions without a price or outside their dates", () => {
    const none = (promotions: KruidvatProduct["promotions"]) => mapKruidvatOffer(product({ promotions }), "Kruidvat", NOW);
    expect(none([])).toBeNull();
    expect(none([promotion("Gratis thuisbezorgd", "2026-12-31T23:59:00+0100", "2020-03-02T00:00:00+0100")])).toBeNull();
    expect(none([promotion("Gratis verzending bij 4 Kneipp")])).toBeNull();
    expect(none([promotion("Gratis Nivea Kerstornament")])).toBeNull();
    expect(none([promotion("2e halve prijs", "2026-12-20T23:59:59+0100", "2026-12-14T00:00:00+0100")])).toBeNull();
    expect(none([promotion("2e halve prijs", "2026-12-06T23:59:59+0100", "2026-11-30T00:00:00+0100")])).toBeNull();
  });

  it("names the deal without the product group", () => {
    expect(promotionLabel("Kruidvat Pure & Soft 1+1 gratis")).toBe("1+1 gratis");
    expect(promotionLabel("Andrélon 2e halve prijs")).toBe("2e halve prijs");
    expect(promotionLabel("Sinterklaas actie")).toBe("sinterklaas actie");
  });
});

describe("KruidvatCatalogClient", () => {
  const sitemapIndex = `<sitemapindex><sitemap><loc>https://www.kruidvat.nl/api/v2/kvn-spa/sitemaps/Product-nl-EUR?index=0</loc></sitemap></sitemapindex>`;
  const urls = ["https://www.kruidvat.nl/a/p/1", "https://www.kruidvat.nl/b/p/2", "https://www.kruidvat.nl/c/p/3"];
  const http = (productPage: (url: string) => string | null) => ({
    get: vi.fn(async (url: string) => {
      if (url.endsWith("/sitemap.xml")) return { data: Buffer.from(sitemapIndex) };
      if (url.includes("Product-nl-EUR")) {
        return { data: gzipSync(`<urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`) };
      }
      const html = productPage(url);
      if (html === null) throw { response: { status: 403 } };
      return { data: Buffer.from(html) };
    }),
  });

  it("delivers the assortment page by page and keeps the offers", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const client = new KruidvatCatalogClient(
      KRUIDVAT,
      http((url) =>
        page({
          code: url.slice(-1),
          promotions: url.endsWith("2") ? [promotion("Kruidvat Pure & Soft 1+1 gratis")] : [],
        })
      ) as any,
      0
    );
    const delivered: ICatalogProduct[] = [];
    await client.fetchCatalog(async (products) => {
      delivered.push(...products);
    });
    vi.useRealTimers();
    expect(delivered.map((p) => p.externalId)).toEqual(["1", "2", "3"]);
    const offers = client.catalogOffers()!;
    expect(offers.discounts.map((d) => d.externalId)).toEqual(["2"]);
    expect(offers.discounts[0].supermarket).toBe("Kruidvat");
  });

  it("fails when most pages cannot be read", async () => {
    const client = new KruidvatCatalogClient(KRUIDVAT, http(() => null) as any, 0);
    await expect(client.fetchCatalog(async () => {})).rejects.toThrow("only 0 of 3 product pages readable");
    expect(client.catalogOffers()).toBeNull();
  });

  it("is the catalog client of Kruidvat and Trekpleister", () => {
    expect(getCatalogClient("Kruidvat")?.supermarket).toBe("Kruidvat");
    expect(getCatalogClient("Trekpleister")?.supermarket).toBe("Trekpleister");
  });

  it("leaves Etos, Kruidvat and Trekpleister without an offers client: their offers come from the assortment", () => {
    for (const name of ["Etos", "Kruidvat", "Trekpleister"]) expect(getSupermarketClient(name)).toBeNull();
  });
});

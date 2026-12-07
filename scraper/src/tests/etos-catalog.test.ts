import { describe, it, expect, vi } from "vitest";
import EtosSite, { EtosProduct, decodeHtml, parseEtosProduct, sitemapLocations } from "../clients/etos/EtosSite";
import EtosCatalogClient, {
  bestPromotion,
  etosCategory,
  mapEtosOffer,
  mapEtosProduct,
} from "../clients/catalog/EtosCatalogClient";
import { ICatalogProduct } from "../interfaces/ICatalogProduct";
import { getCatalogClient } from "../utils/ConfigHelper";

vi.mock("../utils/Logger", () => ({
  scraperLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// No real waiting between requests in tests.
vi.spyOn(global, "setTimeout").mockImplementation(((fn: () => void) => {
  fn();
  return 0 as any;
}) as any);

const NOW = new Date("2026-12-04T12:00:00+01:00");
const URL = "https://www.etos.nl/producten/braun-all-in-one-series-5-7-in-1-trimmer-120946028.html";

/** A product page as Etos serves it, reduced to the two data blocks. */
function page(item: Record<string, unknown>, offer: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const gtm = JSON.stringify({ event: "view_item", currency: "EUR", items: [item] })
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
  const ld = JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", name: "Etos" },
      {
        "@type": "Product",
        name: item.item_name,
        sku: item.item_id,
        image: ["https://www.etos.nl/images/120946028.png"],
        offers: { "@type": "Offer", priceCurrency: "EUR", price: "59.99", priceValidUntil: "2027-12-06", ...offer },
        ...extra,
      },
    ],
  });
  return `<html><script type="application/ld+json">${ld}</script>
    <div class="js-product-details o-container" data-pid="${item.item_id}" data-gtm-event="${gtm}"></div></html>`;
}

const braun = {
  item_name: "Braun All-in-One Series 5 7-in-1 Trimmer",
  item_id: "120946028",
  price: 59.99,
  item_brand: "Braun",
  item_discount_name: "",
  item_category: "Verzorging",
  item_category2: "Lichaamsverzorging",
  item_category3: "Scheren & ontharing",
};

const product = (extra: Partial<EtosProduct> = {}): EtosProduct => ({
  id: "120946028",
  name: "Syoss Uitgroeispray Zwart 120 ML",
  brand: "Syoss",
  regularPrice: 12.49,
  price: 12.49,
  priceValidUntil: "2027-12-06",
  discountName: "",
  categories: ["Verzorging", "Haarverzorging", "Haarkleuring"],
  ean: "4015100338355",
  imageUrl: "https://img/1.png",
  url: "https://www.etos.nl/producten/syoss-1.html",
  ...extra,
});

describe("Etos pages", () => {
  it("decodes named and numeric entities", () => {
    expect(decodeHtml("L&#39;Or&eacute;al Mondhygi&euml;ne&nbsp;&amp; meer")).toBe("L'Oréal Mondhygiëne & meer");
    expect(decodeHtml("&#x20AC; 5 &unknown;")).toBe("€ 5 &unknown;");
  });

  it("lists the locations of a sitemap", () => {
    const xml = `<urlset><url><loc>https://www.etos.nl/producten/a-1.html</loc></url>
      <url><loc> https://www.etos.nl/producten/b-%2B-2.html </loc></url></urlset>`;
    expect(sitemapLocations(xml)).toEqual([
      "https://www.etos.nl/producten/a-1.html",
      "https://www.etos.nl/producten/b-%2B-2.html",
    ]);
  });

  it("reads a product page", () => {
    const html = page(
      { ...braun, item_discount_name: "1 VOOR € 37", item_name: "L&#39;Or&eacute;al Trimmer" },
      { price: "37.00", priceValidUntil: "2026-12-13" },
      { gtin13: "4210201447647" }
    );
    expect(parseEtosProduct(html, URL)).toEqual<EtosProduct>({
      id: "120946028",
      name: "L'Oréal Trimmer",
      brand: "Braun",
      regularPrice: 59.99,
      price: 37,
      priceValidUntil: "2026-12-13",
      discountName: "1 VOOR € 37",
      categories: ["Verzorging", "Lichaamsverzorging", "Scheren & ontharing"],
      ean: "4210201447647",
      imageUrl: "https://www.etos.nl/images/120946028.png",
      url: URL,
    });
  });

  it("skips pages without a product or price", () => {
    expect(parseEtosProduct("<html>Niet gevonden</html>", URL)).toBeNull();
    expect(parseEtosProduct(page({ ...braun, price: 0 }), URL)).toBeNull();
    expect(parseEtosProduct(page({ ...braun, item_id: "" }), URL)).toBeNull();
  });

  it("reads the product sitemaps from the index and skips 404 pages", async () => {
    const get = vi.fn(async (url: string) => {
      if (url.endsWith("sitemap_index.xml")) {
        return { data: "<loc>https://www.etos.nl/sitemap_0-product.xml</loc><loc>https://www.etos.nl/sitemap_4-category.xml</loc>" };
      }
      if (url.endsWith("sitemap_0-product.xml")) {
        return { data: "<loc>https://www.etos.nl/producten/a-1.html</loc><loc>https://www.etos.nl/acties/</loc>" };
      }
      throw { response: { status: 404 } };
    });
    const site = new EtosSite({ get } as any);
    expect(await site.productUrls()).toEqual(["https://www.etos.nl/producten/a-1.html"]);
    expect(await site.product("https://www.etos.nl/producten/gone-2.html")).toBeNull();
    expect(get).not.toHaveBeenCalledWith("https://www.etos.nl/sitemap_4-category.xml");
  });
});

describe("Etos catalog and offers", () => {
  it("maps a product at its regular price", () => {
    expect(mapEtosProduct(product())).toEqual<ICatalogProduct>({
      externalId: "120946028",
      name: "Syoss Uitgroeispray Zwart 120 ML",
      brand: "Syoss",
      category: "Verzorging, Haarverzorging",
      unitSize: null,
      quantity: { value: 0.12, unit: "l" },
      price: 12.49,
      priceSource: "supermarket",
      unitPrice: "€104.08 per liter",
      imageUrl: "https://img/1.png",
      productUrl: "https://www.etos.nl/producten/syoss-1.html",
      ean: "4015100338355",
    });
    expect(etosCategory(product({ categories: [] }))).toBe("Overig");
  });

  it("works out a multi-buy promotion per item", () => {
    const offer = mapEtosOffer(product({ discountName: "1+1 GRATIS", priceValidUntil: "2026-12-08" }), NOW);
    expect(offer).toMatchObject({
      originalPrice: 12.49,
      discountPrice: 6.25,
      specialDiscount: "1+1 gratis",
      supermarket: "Etos",
      externalId: "120946028",
      ean: "4015100338355",
    });
    expect(offer?.expireDate).toContain("2026-12-08T23:59:59");
  });

  it("uses a lower current price and its end date", () => {
    const offer = mapEtosOffer(
      product({ regularPrice: 59.99, price: 37, discountName: "1 VOOR € 37", priceValidUntil: "2026-12-13" }),
      NOW
    );
    expect(offer).toMatchObject({ originalPrice: 59.99, discountPrice: 37, specialDiscount: "1 voor € 37" });
    expect(offer?.expireDate).toContain("2026-12-13");
  });

  it("picks the best of several promotions", () => {
    expect(bestPromotion("2e HALVE PRIJS | 10% KORTING", 1.85, null)).toEqual({ price: 1.39, label: "2e HALVE PRIJS" });
    expect(bestPromotion("50% KORTING | 10% KORTING", 33.96, 16.98)).toEqual({ price: 16.98, label: "50% KORTING" });
    expect(bestPromotion("GRATIS VERZENDING", 10, null)).toBeNull();
    expect(bestPromotion("", 10, 8)).toEqual({ price: 8, label: "" });
  });

  it("ends a promotion without a near end date with the week", () => {
    const offer = mapEtosOffer(product({ discountName: "2e HALVE PRIJS", priceValidUntil: "2027-12-06" }), NOW);
    expect(offer?.expireDate).toContain("2026-12-06T23:59:59");
  });

  it("has no offer without a promotion or after it ended", () => {
    expect(mapEtosOffer(product(), NOW)).toBeNull();
    expect(mapEtosOffer(product({ discountName: "GRATIS VERZENDING" }), NOW)).toBeNull();
    expect(mapEtosOffer(product({ price: 9.99, priceValidUntil: "2026-12-01" }), NOW)).toBeNull();
  });

  it("names the discount percentage for a lower price without a name", () => {
    expect(mapEtosOffer(product({ price: 9.99, priceValidUntil: "2026-12-13" }), NOW)?.specialDiscount).toBe(
      "20% korting"
    );
  });
});

describe("EtosCatalogClient", () => {
  const sitemap = (count: number) =>
    Array.from({ length: count }, (_, i) => `<loc>https://www.etos.nl/producten/p-${i}.html</loc>`).join("");

  const http = (pages: (url: string) => string | null, count: number) => ({
    get: vi.fn(async (url: string) => {
      if (url.endsWith("sitemap_index.xml")) return { data: "<loc>https://www.etos.nl/sitemap_0-product.xml</loc>" };
      if (url.endsWith("-product.xml")) return { data: sitemap(count) };
      const html = pages(url);
      if (html === null) throw { response: { status: 404 } };
      return { data: html };
    }),
  });

  it("delivers the assortment page by page and keeps the offers", async () => {
    const pages = (url: string) => {
      const id = url.match(/p-(\d+)/)![1];
      const discount = id === "3" ? "1+1 GRATIS" : "";
      return page({ ...braun, item_id: id, item_name: `Product ${id}`, item_discount_name: discount }, {
        priceValidUntil: "2099-01-01",
      });
    };
    const client = new EtosCatalogClient(http(pages, 150) as any, 0);
    const delivered: ICatalogProduct[][] = [];
    await client.fetchCatalog(async (products) => {
      delivered.push(products);
    });

    expect(delivered.map((p) => p.length)).toEqual([100, 50]);
    const offers = client.catalogOffers();
    expect(offers?.discounts.map((d) => [d.externalId, d.discountPrice])).toEqual([["3", 30]]);
  });

  it("fails when most pages cannot be read", async () => {
    const client = new EtosCatalogClient(http(() => null, 10) as any, 0);
    await expect(client.fetchCatalog(async () => {})).rejects.toThrow("only 0 of 10 product pages readable");
    expect(client.catalogOffers()).toBeNull();
  });

  it("is the catalog client of Etos", () => {
    expect(getCatalogClient("Etos")).toBeInstanceOf(EtosCatalogClient);
  });
});

import { describe, it, expect, vi } from "vitest";
import DaSite, { DaProductNode, daBrand, daCategory, daQuantity, parseDaProduct } from "../clients/da/DaSite";
import DaCatalogClient, { mapDaOffer, mapDaProduct, multiBuyLabel } from "../clients/catalog/DaCatalogClient";
import DaApiClient from "../clients/DaApiClient";
import { ICatalogProduct } from "../interfaces/ICatalogProduct";
import { getCatalogClient, getSupermarketClient } from "../utils/ConfigHelper";
import { crawlPages } from "../utils/PageCrawl";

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

const node = (extra: Partial<DaProductNode> = {}): DaProductNode => ({
  sku: "280768",
  name: "Lucovitaal Vitamine D3 25mcg",
  url_key: "lucovitaal-vitamine-d3-25mcg-280768",
  price_range: { minimum_price: { regular_price: { value: 9.99 }, final_price: { value: 9.99 } } },
  promotion_type: null,
  label_qty: null,
  label_price: null,
  qty_pieces: "90.00",
  qty_unit: "Kauwtabletten",
  categories: [{ name: "Gezondheid" }, { name: "Zelfzorg" }, { name: "Aanbiedingen" }, { name: "Merken" }, { name: "Lucovitaal" }],
  small_image: { url: "https://msxlive.da.nl/media/280768.jpg" },
  ...extra,
});

const page = (product: unknown) =>
  `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { products: { items: product ? [product] : [] } } },
  })}</script></html>`;

describe("DA product pages", () => {
  it("reads the product embedded in a page", () => {
    expect(parseDaProduct(page(node()))?.sku).toBe("280768");
    expect(parseDaProduct(page(null))).toBeNull();
    expect(parseDaProduct("<html></html>")).toBeNull();
  });

  it("reads the pack quantity from DA's own fields", () => {
    expect(daQuantity(node({ qty_pieces: "100.00", qty_unit: "Milliliter" }))).toEqual({ value: 0.1, unit: "l" });
    expect(daQuantity(node({ qty_pieces: "133.00", qty_unit: "Gram" }))).toEqual({ value: 0.133, unit: "kg" });
    expect(daQuantity(node())).toEqual({ value: 90, unit: "stuk" });
    expect(daQuantity(node({ qty_pieces: null }))).toBeNull();
  });

  it("takes the brand after Merken and the category before it", () => {
    expect(daBrand(node())).toBe("Lucovitaal");
    expect(daCategory(node())).toBe("Gezondheid, Zelfzorg");
    expect(daBrand(node({ categories: [{ name: "Voeding" }] }))).toBeNull();
    expect(daCategory(node({ categories: [{ name: "Merken" }, { name: "Taft" }] }))).toBe("Overig");
  });
});

describe("DA catalog and offers", () => {
  it("maps a product at its regular price", () => {
    expect(mapDaProduct(node())).toEqual<ICatalogProduct>({
      externalId: "280768",
      name: "Lucovitaal Vitamine D3 25mcg",
      brand: "Lucovitaal",
      category: "Gezondheid, Zelfzorg",
      unitSize: "90 kauwtabletten",
      quantity: { value: 90, unit: "stuk" },
      price: 9.99,
      priceSource: "supermarket",
      unitPrice: "€0.11 per stuk",
      imageUrl: "https://msxlive.da.nl/media/280768.jpg",
      productUrl: "https://www.da.nl/product/lucovitaal-vitamine-d3-25mcg-280768",
    });
    expect(mapDaProduct(node({ price_range: {} }))).toBeNull();
  });

  it("maps a multi-buy with its price per item", () => {
    const offer = mapDaOffer(
      node({ promotion_type: "PERCENTAGE_DISCOUNT", label_qty: 3, label_price: 3.33 }),
      NOW
    );
    expect(offer).toMatchObject({
      originalPrice: 9.99,
      discountPrice: 3.33,
      specialDiscount: "3 voor de prijs van 1",
      supermarket: "DA",
      externalId: "280768",
      brand: "Lucovitaal",
    });
    expect(offer?.expireDate).toContain("2026-12-06T23:59:59");
  });

  it("names a multi-buy as DA does", () => {
    expect(multiBuyLabel(3, 10, 29.99)).toBe("3 voor de prijs van 1");
    expect(multiBuyLabel(3, 6.66, 9.99)).toBe("3 voor de prijs van 2");
    expect(multiBuyLabel(2, 4, 5)).toBe("2 voor 8,00");
  });

  it("maps a lower final price", () => {
    const offer = mapDaOffer(
      node({ price_range: { minimum_price: { regular_price: { value: 52 }, final_price: { value: 26.99 } } } }),
      NOW
    );
    expect(offer).toMatchObject({ originalPrice: 52, discountPrice: 26.99, specialDiscount: "48% korting" });
  });

  it("has no offer at the regular price", () => {
    expect(mapDaOffer(node(), NOW)).toBeNull();
    expect(mapDaOffer(node({ label_qty: 1, label_price: 5 }), NOW)).toBeNull();
  });
});

describe("crawlPages", () => {
  it("skips failing pages and fails when too few are readable", async () => {
    const urls = ["a", "b", "c", "d"];
    const batches: string[][] = [];
    const result = await crawlPages(
      "Test",
      urls,
      async (url) => {
        if (url === "b") throw new Error("HTTP 500");
        return url === "c" ? null : url;
      },
      async (items) => {
        batches.push(items);
      },
      { parallel: 2, pauseMs: 0, batchSize: 2 }
    );
    expect(result).toEqual({ readable: 2, failed: 1 });
    expect(batches).toEqual([["a"], ["d"]]);

    await expect(
      crawlPages("Test", urls, async () => null, async () => {}, { parallel: 2, pauseMs: 0 })
    ).rejects.toThrow("Test catalog: only 0 of 4 product pages readable");
  });
});

describe("DA clients", () => {
  const http = (count: number) => ({
    get: vi.fn(async (url: string) => {
      if (url.endsWith("/sitemap/products.xml")) {
        return {
          data: Array.from({ length: count }, (_, i) => `<loc>https://www.da.nl/product/p-${i}</loc>`).join(""),
        };
      }
      const i = Number(url.split("-").pop());
      return { data: page(node({ sku: String(i), name: `Product ${i}`, ...(i === 1 ? { label_qty: 3, label_price: 3.33 } : {}) })) };
    }),
  });

  it("fetches the assortment and the offers in one crawl", async () => {
    const client = new DaCatalogClient(http(120) as any, 0);
    const delivered: ICatalogProduct[][] = [];
    await client.fetchCatalog(async (products) => {
      delivered.push(products);
    });
    expect(delivered.map((p) => p.length)).toEqual([100, 20]);
    expect(client.catalogOffers()?.discounts.map((d) => d.externalId)).toEqual(["1"]);
  });

  it("fetches only the offers when the assortment step is off", async () => {
    const result = await new DaApiClient(http(5) as any, 0).fetchDiscounts();
    expect(result.discounts.map((d) => [d.externalId, d.discountPrice])).toEqual([["1", 3.33]]);
  });

  it("reads the product URLs from the sitemap", async () => {
    expect(await new DaSite(http(2) as any).productUrls()).toEqual([
      "https://www.da.nl/product/p-0",
      "https://www.da.nl/product/p-1",
    ]);
  });

  it("is registered for DA", () => {
    expect(getCatalogClient("DA")).toBeInstanceOf(DaCatalogClient);
    expect(getSupermarketClient("DA")).toBeInstanceOf(DaApiClient);
  });
});

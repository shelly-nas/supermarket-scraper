import { describe, it, expect, vi } from "vitest";
import ReclamefolderGraphql, { ReclamefolderOffer } from "../clients/reclamefolder/ReclamefolderGraphql";
import ReclamefolderApiClient, {
  decodeEntities,
  earliestExpireDate,
  mapReclamefolderOffer,
  offerBrand,
  offerCategory,
  promotionLabel,
  reclamefolderDiscounts,
} from "../clients/ReclamefolderApiClient";
import { getSupermarketClient } from "../utils/ConfigHelper";
import { SUPERMARKETS } from "../api/ProductSearch";

vi.mock("../utils/Logger", () => ({
  scraperLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// No real waiting between requests in tests.
vi.spyOn(global, "setTimeout").mockImplementation(((fn: () => void) => {
  fn();
  return 0 as any;
}) as any);

const NOW = new Date("2026-12-04T12:00:00Z");

const offer = (id: string, extra: Partial<ReclamefolderOffer> = {}): ReclamefolderOffer => ({
  id,
  heading: `Offer ${id}`,
  description: "-",
  normalPrice: 9.99,
  offerPrice: 5,
  validFrom: "2026-11-30T23:00:00.000Z",
  validThru: "2026-12-13T22:59:59.999Z",
  deeplinkUrl: `https://rest.reclamefolder.nl/stats/redirect/?folder_deeplink_id=${id}`,
  brands: [],
  image: { imageUrl: `https://img/${id}` },
  googleProductCategories: [],
  ...extra,
});

describe("Reclamefolder offer fields", () => {
  it("decodes HTML entities and spacing", () => {
    expect(decodeEntities("Body &amp; Mind  Balance")).toBe("Body & Mind Balance");
    expect(decodeEntities("L&#39;Or&eacute;al")).toBe("L'Or&eacute;al");
  });

  it("reads the promotion label from the heading or description", () => {
    const deo = offer("1", {
      heading: "Dove Men + Care Clean Comfort anti-transpirant 4 x 150 ml",
      description: "Prijsvoorbeeld voor de 2+2 gratis actie",
    });
    expect(promotionLabel(deo, 26.76, 13.38)).toBe("2+2 gratis");
    expect(promotionLabel(offer("2", { description: "2e halve prijs op alle tandpasta" }), 4, 3)).toBe(
      "2e halve prijs"
    );
    expect(promotionLabel(offer("3", { heading: "Haarverf 40% korting" }), 10, 6)).toBe("40% korting");
  });

  it("falls back to the discount percentage", () => {
    expect(promotionLabel(offer("1"), 7.99, 4.99)).toBe("38% korting");
  });

  it("picks the longest brand the name starts with", () => {
    const elvive = offer("1", { brands: ["L'Oréal", "L'Oréal Elvive", "Elvive"] });
    expect(offerBrand(elvive, "L'Oréal Elvive Refills XL")).toBe("L'Oréal Elvive");
    expect(offerBrand(offer("2", { brands: ["Kneipp"] }), "kneipp Giftset")).toBe("Kneipp");
    expect(offerBrand(offer("3"), "Kruidvat pralines")).toBeNull();
  });

  it("does not trust a brand the name does not start with", () => {
    expect(offerBrand(offer("1", { brands: ["Sun"] }), "Jil Sander Sun")).toBeNull();
    expect(offerBrand(offer("2", { brands: ["Garnier"] }), "Fructis Hair Food")).toBeNull();
    expect(offerBrand(offer("3", { brands: ["Dove"] }), "Dovetail zeep")).toBeNull();
  });

  it("uses the most specific product category", () => {
    const perfume = offer("1", {
      googleProductCategories: [{ name: "gezondheid" }, { name: "cosmetica" }, { name: "parfum" }],
    });
    expect(offerCategory(perfume)).toBe("Parfum");
    expect(offerCategory(offer("2"))).toBe("Folderaanbieding");
    expect(offerCategory(offer("3", { googleProductCategories: null }))).toBe("Folderaanbieding");
  });
});

describe("mapReclamefolderOffer", () => {
  it("maps a folder offer with an offer price", () => {
    const garnier = offer("79471300", {
      heading: "Garnier Fructis Hair Food",
      description: "2 x 400 ml",
      normalPrice: 19.98,
      offerPrice: 11,
      brands: ["Garnier"],
    });
    expect(mapReclamefolderOffer(garnier, "Kruidvat", NOW)).toEqual<IProductDiscountDetails>({
      name: "Garnier Fructis Hair Food",
      originalPrice: 19.98,
      discountPrice: 11,
      unitPrice: null,
      quantity: { value: 0.8, unit: "l" },
      specialDiscount: "45% korting",
      category: "Folderaanbieding",
      supermarket: "Kruidvat",
      expireDate: expect.stringContaining("2026-12-13"),
      productUrl: "https://rest.reclamefolder.nl/stats/redirect/?folder_deeplink_id=79471300",
      imageUrl: "https://img/79471300",
      brand: "Garnier",
    });
  });

  it("reads the quantity from a price example, not from a long description", () => {
    const example = offer("1", { heading: "Head & Shoulders shampoo", description: "Prijsvoorbeeld: 2 x 250 ml" });
    expect(mapReclamefolderOffer(example, "Kruidvat", NOW)?.quantity).toEqual({ value: 0.5, unit: "l" });
    const long = offer("2", {
      heading: "L'Oréal Elvive Refills XL",
      description: "Refill pouch, choice of various Elvive variants, 60% less plastic than 2x 250ml bottles",
    });
    expect(mapReclamefolderOffer(long, "Kruidvat", NOW)?.quantity).toBeNull();
  });

  it("skips folder offers without a lower offer price", () => {
    expect(mapReclamefolderOffer(offer("1", { offerPrice: null }), "Kruidvat", NOW)).toBeNull();
    expect(mapReclamefolderOffer(offer("2", { normalPrice: null }), "Kruidvat", NOW)).toBeNull();
    expect(mapReclamefolderOffer(offer("3", { offerPrice: 9.99 }), "Kruidvat", NOW)).toBeNull();
    expect(mapReclamefolderOffer(offer("4", { offerPrice: 0 }), "Kruidvat", NOW)).toBeNull();
  });

  it("skips offers that ended or have not started", () => {
    expect(mapReclamefolderOffer(offer("1", { validThru: "2026-12-01T22:59:59Z" }), "Etos", NOW)).toBeNull();
    expect(mapReclamefolderOffer(offer("2", { validThru: null }), "Etos", NOW)).toBeNull();
    expect(mapReclamefolderOffer(offer("3", { validFrom: "2026-12-07T23:00:00Z" }), "Etos", NOW)).toBeNull();
  });
});

describe("reclamefolderDiscounts", () => {
  it("keeps the cheapest offer per name", () => {
    const discounts = reclamefolderDiscounts(
      [
        offer("1", { heading: "Kruidvat tandpasta", offerPrice: 3 }),
        offer("2", { heading: "Kruidvat Tandpasta", offerPrice: 2.5 }),
        offer("3", { heading: "Andrélon shampoo", offerPrice: null }),
        offer("4", { heading: "Etos zeep" }),
      ],
      "Kruidvat",
      NOW
    );
    expect(discounts.map((d) => [d.name, d.discountPrice])).toEqual([
      ["Kruidvat Tandpasta", 2.5],
      ["Etos zeep", 5],
    ]);
  });

  it("expires with the first folder that ends", () => {
    const discounts = reclamefolderDiscounts(
      [
        offer("1", { heading: "A", validThru: "2026-12-13T22:59:59.999Z" }),
        offer("2", { heading: "B", validThru: "2026-12-06T22:59:59.999Z" }),
        offer("3", { heading: "C", validThru: "2026-12-13T22:59:59.999Z" }),
      ],
      "Kruidvat",
      NOW
    );
    expect(earliestExpireDate(discounts)).toContain("2026-12-06");
  });
});

describe("ReclamefolderGraphql", () => {
  const page = (nodes: ReclamefolderOffer[], hasNextPage: boolean) => ({
    data: { data: { offersSearch: { totalCount: 3, pageInfo: { hasNextPage }, edges: nodes.map((node) => ({ node })) } } },
  });

  it("reads every page of a shop's offers", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce(page([offer("1"), offer("2")], true))
      .mockResolvedValueOnce(page([offer("3")], false));
    const offers = await new ReclamefolderGraphql({ post } as any).offers("Kruidvat");

    expect(offers.map((o) => o.id)).toEqual(["1", "2", "3"]);
    expect(post).toHaveBeenCalledTimes(2);
    const variables = post.mock.calls[1][1].variables;
    expect(variables.optionFilters).toEqual([{ entity: "Offer", property: "retailerName", value: "Kruidvat" }]);
    expect(variables.after).toBe("100");
  });

  it("retries a server error and fails on a GraphQL error", async () => {
    const post = vi
      .fn()
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce(page([offer("1")], false));
    expect(await new ReclamefolderGraphql({ post } as any).offers("Etos")).toHaveLength(1);

    const failing = vi.fn().mockResolvedValue({ data: { errors: [{ message: "Bad filter" }] } });
    await expect(new ReclamefolderGraphql({ post: failing } as any).offers("Etos")).rejects.toThrow(
      "Reclamefolder offers Etos page 1: Bad filter"
    );
  });
});

describe("ReclamefolderApiClient", () => {
  it("fetches a shop's discounts with the earliest end date", async () => {
    const post = vi.fn().mockResolvedValue({
      data: {
        data: {
          offersSearch: {
            totalCount: 2,
            pageInfo: { hasNextPage: false },
            edges: [
              { node: offer("1", { heading: "A", validThru: "2099-01-08T22:59:59.999Z" }) },
              { node: offer("2", { heading: "B", validThru: "2099-01-01T22:59:59.999Z" }) },
            ],
          },
        },
      },
    });
    const result = await new ReclamefolderApiClient("Trekpleister", "Trekpleister", { post } as any).fetchDiscounts();

    expect(result.discounts.map((d) => d.supermarket)).toEqual(["Trekpleister", "Trekpleister"]);
    expect(result.expireDate).toContain("2099-01-01");
  });

  it("is registered for every drugstore", () => {
    const drugstores = ["Etos", "Kruidvat", "Trekpleister"];
    expect(SUPERMARKETS.filter((s) => s.kind === "drugstore").map((s) => s.name)).toEqual([
      "DA",
      "Etos",
      "Kruidvat",
      "Trekpleister",
    ]);
    for (const name of drugstores) {
      const client = getSupermarketClient(name);
      expect(client).toBeInstanceOf(ReclamefolderApiClient);
      expect(client.name).toBe(name);
    }
  });
});

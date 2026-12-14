import { describe, it, expect, vi } from "vitest";
import { lookupNames, parseLookup, MAX_LOOKUP_NAMES } from "../api/NameLookup";

const row = (id: number, name: string) => ({
  id,
  name,
  supermarket: "Dirk",
  regular_price: "2.00",
  discount_price: "1.50",
  original_price: "2.00",
  discount_percentage: 25,
  expire_date: "2026-12-20",
});

describe("lookup request", () => {
  it("needs a non-empty list of names", () => {
    expect(parseLookup({})).toEqual({ error: "names must be a non-empty array" });
    expect(parseLookup({ names: [] })).toEqual({ error: "names must be a non-empty array" });
    expect(parseLookup({ names: ["melk", " "] })).toEqual({ error: "Every name must be text" });
    expect(parseLookup({ names: ["melk", 3] })).toEqual({ error: "Every name must be text" });
    expect(parseLookup({ names: Array(MAX_LOOKUP_NAMES + 1).fill("melk") })).toEqual({
      error: `At most ${MAX_LOOKUP_NAMES} names`,
    });
  });

  it("defaults to the cheapest per unit, 10 per name, with the check", () => {
    expect(parseLookup({ names: [" melk ", "melk", "kaas"], supermarkets: "dirk,nope" })).toEqual({
      names: ["melk", "kaas"],
      supermarkets: ["Dirk"],
      sort: "unitPrice",
      limit: 10,
      check: true,
    });
  });

  it("takes the biggest discount first, a smaller page and no check when asked", () => {
    expect(
      parseLookup({ names: ["melk"], supermarkets: ["dirk", "aldi"], sort: "discount", limit: 5, check: false })
    ).toMatchObject({ supermarkets: ["Dirk", "Aldi"], sort: "discount", limit: 5, check: false });
    expect(parseLookup({ names: ["melk"], sort: "relevance; DROP", limit: 99 })).toMatchObject({
      sort: "unitPrice",
      limit: 10,
    });
    expect(parseLookup({ names: ["melk"], limit: "x" })).toMatchObject({ limit: 10 });
  });
});

describe("lookup", () => {
  const db = {} as any;

  it("searches every name as /search does and only checks names without offers", async () => {
    const search = vi.fn(async (_db: any, options: any) => ({
      total: 0,
      rows: options.q === "melk" ? [row(1, "Halfvolle melk")] : [],
    }));
    const check = vi.fn(async (_db: any, name: string) =>
      name === "chocomle"
        ? { found: false, suggestion: "chocomel", category: null }
        : { found: true, suggestion: null, category: "produce" }
    );
    const category = vi.fn(async () => "dairy");

    const results = await lookupNames(
      db,
      { names: ["melk", "chocomle", "krieltjes"], supermarkets: ["Dirk"], sort: "unitPrice", limit: 10, check: true },
      { search, check, category }
    );

    expect(results.map(({ name, found, suggestion, category }) => ({ name, found, suggestion, category }))).toEqual([
      { name: "melk", found: true, suggestion: null, category: "dairy" },
      { name: "chocomle", found: false, suggestion: "chocomel", category: null },
      { name: "krieltjes", found: true, suggestion: null, category: "produce" },
    ]);
    expect(category).toHaveBeenCalledWith(db, ["melk"]);
    expect(results[0].items).toEqual([
      expect.objectContaining({ id: 1, name: "Halfvolle melk", supermarket: { key: "dirk", name: "Dirk" } }),
    ]);
    expect(results[1].items).toEqual([]);
    expect(search).toHaveBeenCalledWith(db, {
      q: "melk",
      supermarkets: ["Dirk"],
      sort: "unitPrice",
      scope: "offers",
      limit: 10,
      offset: 0,
      withTotal: false,
    });
    expect(check.mock.calls.map(([, name]) => name)).toEqual(["chocomle", "krieltjes"]);
  });

  it("does not check when not asked", async () => {
    const check = vi.fn();
    const results = await lookupNames(
      db,
      { names: ["xyz"], supermarkets: [], sort: "discount", limit: 5, check: false },
      { search: async () => ({ total: 0, rows: [] }), check }
    );
    expect(results).toEqual([{ name: "xyz", items: [], found: null, suggestion: null, category: null }]);
    expect(check).not.toHaveBeenCalled();
  });

  it("fails as a whole when a query fails", async () => {
    await expect(
      lookupNames(
        db,
        { names: ["melk"], supermarkets: [], sort: "unitPrice", limit: 10, check: true },
        { search: async () => Promise.reject(new Error("db down")), check: vi.fn() }
      )
    ).rejects.toThrow("db down");
  });
});

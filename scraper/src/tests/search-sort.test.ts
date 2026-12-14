import { describe, it, expect } from "vitest";
import { orderBy, searchProducts } from "../api/ProductSearch";

describe("search sort", () => {
  it("sorts by price per unit, products without a quantity last", () => {
    expect(orderBy("unitPrice")).toMatch(/^COALESCE\(d\.discount_price, p\.regular_price\) \/ NULLIF\(p\.quantity_value, 0\) ASC NULLS LAST/);
  });

  it("falls back to relevance for an unknown sort", () => {
    expect(orderBy("nonsense")).toBe(orderBy("relevance"));
  });

  it("counts all matches unless told not to", async () => {
    const queries: string[] = [];
    const db = {
      query: async (sql: string) => {
        queries.push(sql);
        return sql.includes("COUNT(*)") ? { rows: [{ total: "7" }] } : { rows: [{ id: 1 }, { id: 2 }] };
      },
    } as any;
    const options = { q: "melk", supermarkets: [], sort: "unitPrice", scope: "offers" as const, limit: 2, offset: 0 };

    expect((await searchProducts(db, options)).total).toBe(7);
    expect(queries).toHaveLength(2);

    queries.length = 0;
    expect(await searchProducts(db, { ...options, withTotal: false })).toEqual({ total: 2, rows: [{ id: 1 }, { id: 2 }] });
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toContain("COUNT(*)");
  });
});

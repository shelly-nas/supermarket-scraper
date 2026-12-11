import { describe, it, expect } from "vitest";
import { orderBy } from "../api/ProductSearch";

describe("search sort", () => {
  it("sorts by price per unit, products without a quantity last", () => {
    expect(orderBy("unitPrice")).toMatch(/^COALESCE\(d\.discount_price, p\.regular_price\) \/ NULLIF\(p\.quantity_value, 0\) ASC NULLS LAST/);
  });

  it("falls back to relevance for an unknown sort", () => {
    expect(orderBy("nonsense")).toBe(orderBy("relevance"));
  });
});

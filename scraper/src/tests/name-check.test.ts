import { describe, it, expect } from "vitest";
import { checkName, closestWord, similarity, wordsOf } from "../api/NameCheck";

/** A database with these product names, all sold; answers the two queries of checkName. */
function fakeDb(names: string[], trgm = true) {
  return {
    query: async (sql: string, params: string[]) => {
      if (sql.includes("<%")) {
        if (!trgm) throw new Error("operator does not exist");
        return { rows: names.filter((n) => similarity(params[0], n.toLowerCase().split(" ")[0]) > 0.3).map((name) => ({ name })) };
      }
      const words = params.map((p) => p.slice(1, -1).toLowerCase());
      const matching = names.filter((n) => words.every((w) => n.toLowerCase().includes(w)));
      if (sql.includes("GROUP BY")) {
        // The most common category of the matching products.
        const counts = new Map<string, number>();
        for (const n of matching) {
          const c = CATEGORIES[n];
          if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
        }
        const best = [...counts].sort((a, b) => b[1] - a[1])[0];
        return { rows: best ? [{ category: best[0] }] : [] };
      }
      return { rows: matching.length ? [{}] : [] };
    },
  } as any;
}

const NAMES = ["Chocomel Vol 1L", "Chocomel Light 1L", "Campina Halfvolle Melk", "Krieltjes 450g", "Halloumi 225g", "Halloumi grillkaas"];
const CATEGORIES: Record<string, string> = {
  "Chocomel Vol 1L": "drinks",
  "Chocomel Light 1L": "drinks",
  "Campina Halfvolle Melk": "dairy",
  "Halloumi 225g": "cheeseAndCuts",
  "Halloumi grillkaas": "cheeseAndCuts",
};

describe("name check", () => {
  it("splits a name into words as search does", () => {
    expect(wordsOf("Feta (blok) 200g")).toEqual(["feta", "blok", "200g"]);
  });

  it("scores like pg_trgm similarity", () => {
    expect(similarity("chocomel", "chocomel")).toBe(1);
    expect(similarity("chocomle", "chocomel")).toBeGreaterThan(0.4);
    expect(similarity("chocomle", "melk")).toBeLessThan(0.2);
  });

  it("finds the closest word", () => {
    expect(closestWord("chocomle", NAMES)).toBe("chocomel");
    expect(closestWord("xyzzy", NAMES)).toBeNull();
  });

  it("finds a sold name", async () => {
    expect(await checkName(fakeDb(NAMES), "chocomel")).toEqual({ found: true, suggestion: null, category: "drinks" });
  });

  it("gives the category most products with the name have", async () => {
    expect((await checkName(fakeDb(NAMES), "halloumi")).category).toBe("cheeseAndCuts");
    // Found, but no product has a Baskit category yet.
    expect(await checkName(fakeDb(NAMES), "krieltjes")).toEqual({ found: true, suggestion: null, category: null });
  });

  it("suggests a fix for a typo, in the same case", async () => {
    expect(await checkName(fakeDb(NAMES), "Chocomle light")).toEqual({ found: false, suggestion: "Chocomel light", category: null });
  });

  it("has no suggestion for words nothing is like", async () => {
    expect(await checkName(fakeDb(NAMES), "something for sunday")).toEqual({ found: false, suggestion: null, category: null });
  });

  it("still checks without pg_trgm", async () => {
    expect(await checkName(fakeDb(NAMES, false), "chocomle")).toEqual({ found: false, suggestion: null, category: null });
  });

  it("does not look up an empty name", async () => {
    expect(await checkName(fakeDb(NAMES), "  ")).toEqual({ found: false, suggestion: null, category: null });
  });
});

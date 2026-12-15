import { describe, it, expect } from "vitest";
import { checkName, closestWord, similarity, splitWord, wordsOf } from "../api/NameCheck";

/** A database with these product names, all sold; answers the two queries of checkName. */
function fakeDb(names: string[], trgm = true) {
  return {
    query: async (sql: string, params: string[]) => {
      if (sql.includes("<%")) {
        if (!trgm) throw new Error("operator does not exist");
        // Like word_similarity: the closest word of the name, or two words written as one.
        const like = (n: string) => {
          const ws = n.toLowerCase().split(" ");
          return Math.max(...ws.map((w, i) => Math.max(similarity(params[0], w), similarity(params[0], w + (ws[i + 1] ?? "")))));
        };
        return { rows: names.filter((n) => like(n) > 0.3).map((name) => ({ name })) };
      }
      if (sql.includes("~*")) {
        // A word of its own: \mword\M.
        const word = params[0].slice(2, -2).toLowerCase();
        return { rows: names.some((n) => n.toLowerCase().split(" ").includes(word)) ? [{}] : [] };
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

const NAMES = [
  "Chocomel Vol 1L",
  "Chocomel Light 1L",
  "Campina Halfvolle Melk",
  "Krieltjes 450g",
  "Halloumi 225g",
  "Halloumi grillkaas",
  "AH Blauwe bessen 300g",
  "Fruity King Blauwe bessen",
  "Diepvries spinazie",
  "AH Vriezerzakjes 3 liter",
  "AH Kipfilet 500g",
];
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

  it("splits a word the shops write as two", async () => {
    expect(splitWord("blauwebessen", NAMES)).toEqual(["blauwe", "bessen"]);
    expect(splitWord("blauwe-bessen", NAMES)).toEqual(["blauwe", "bessen"]);
    expect(splitWord("chocomel", NAMES)).toBeNull();
    expect((await checkName(fakeDb(NAMES), "Blauwebessen")).suggestion).toBe("Blauwe bessen");
  });

  it("leaves out a word nothing is like, when that is what is sold", async () => {
    expect(await checkName(fakeDb(NAMES), "Blauwebessen vriezer")).toEqual({
      found: false,
      suggestion: "Blauwe bessen",
      category: null,
    });
    // Fixed where it can be, left out where not.
    expect((await checkName(fakeDb(NAMES), "Chocomle xyzzy")).suggestion).toBe("Chocomel");
    // "vriezer" is sold, but only inside "Vriezerzakjes": it goes before a split or a word of its own.
    expect((await checkName(fakeDb(NAMES), "Spinazie vriezer")).suggestion).toBe("Spinazie");
  });

  it("joins a word the shops write without a hyphen", async () => {
    expect((await checkName(fakeDb(NAMES), "Kip-filet")).suggestion).toBe("Kipfilet");
  });

  it("never leaves out more than half the words", async () => {
    expect((await checkName(fakeDb(NAMES), "halloumi xyzzy qwerty")).suggestion).toBeNull();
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

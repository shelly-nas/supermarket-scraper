import { describe, expect, it } from "vitest";
import { BASKIT_CATEGORIES, candidates, categorize } from "../utils/BaskitCategory";

describe("Baskit categories", () => {
  it("are one set in shop order, ending with Other", () => {
    const keys = BASKIT_CATEGORIES.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[0]).toBe("produce");
    expect(keys.at(-1)).toBe("other");
  });

  it.each([
    ["Albert Heijn", "Groente, aardappelen", ["produce"]],
    ["Aldi", "Aardappels, groente en fruit", ["produce"]],
    ["Lidl", "Groenten & fruit", ["produce"]],
    ["Albert Heijn", "Vleeswaren", ["cheeseAndCuts"]],
    ["Hoogvliet", "Kaas, vleeswaren, tapas", ["cheeseAndCuts"]],
    ["PLUS", "Vleesvervangers vegetarisch, vegan, plantaardig", ["meatAndFish"]],
    ["Jumbo", "Zuivel, boter en eieren", ["dairy"]],
    ["Albert Heijn", "Fruit, verse sappen", ["produce"]],
    ["Albert Heijn", "Bier, wijn, aperitieven", ["alcohol"]],
    ["Dirk", "DekaWijnmarkt", ["alcohol"]],
    ["Hoogvliet", "Huishouden, non food", ["household", "other"]],
    ["PLUS", "Koken, non-food, service", ["other"]],
    ["Dirk", "Zuivel & kaas", ["cheeseAndCuts", "dairy"]],
    ["Dirk", "Brood, beleg & koek", ["bakery", "breakfast", "sweets"]],
    ["Dirk", "Dranken, sap, koffie & thee", ["drinks", "coffeeAndTea", "alcohol"]],
    ["Lidl", "Voorraadkast", ["breakfast", "pastaAndWorld", "pantry"]],
    ["Lidl", "Snoep & snacks", ["sweets", "snacks"]],
    ["Albert Heijn", "AH Voordeelshop", ["other"]],
  ])("%s %s -> %j", (_supermarket, category, expected) => {
    expect(candidates(category)).toEqual(expected);
  });

  it("leaves seasonal shelves and catch-alls to the product name", () => {
    for (const category of ["Kerst", "Feestweken", "Speciaal assortiment", "Overig", "Glutenvrij"]) {
      expect(candidates(category)).toHaveLength(BASKIT_CATEGORIES.length);
    }
  });

  const shelf = (category: string, names: string[]) => names.map((name) => ({ name, category }));
  const known = [
    ...shelf("Kaas", ["Jong belegen kaas plakken", "Oude kaas stuk", "Geitenkaas naturel"]),
    ...shelf("Zuivel, eieren", ["Halfvolle melk", "Volle yoghurt", "Scharreleieren"]),
    ...shelf("Koek, snoep, chocolade", ["Melkchocolade reep", "Kerstkransjes", "Stroopwafels"]),
    ...shelf("Bier, wijn, aperitieven", ["Pilsener bier", "Rode wijn merlot", "Champagne brut"]),
    ...shelf("Diepvries", ["Vanille roomijs", "Diepvries spinazie", "Frites"]),
    ...shelf("Vis", ["Zalmfilet", "Hollandse garnalen", "Kabeljauwfilet"]),
  ];

  it("gives a clear category its one candidate", () => {
    const result = categorize(known);
    expect(result.get(known[0])).toBe("cheeseAndCuts");
    expect(result.get(known[3])).toBe("dairy");
  });

  it("decides combined and seasonal categories by the name, among the candidates", () => {
    const mixed = shelf("Zuivel & kaas", ["Belegen kaas", "Magere yoghurt"]);
    const seasonal = shelf("Kerst", ["Chocolade kerstkransjes", "Champagne rosé", "Hanger"]);
    const result = categorize([...known, ...mixed, ...seasonal]);
    expect(mixed.map((p) => result.get(p))).toEqual(["cheeseAndCuts", "dairy"]);
    expect(result.get(seasonal[0])).toBe("sweets");
    expect(result.get(seasonal[1])).toBe("alcohol");
    // Nothing known in the name: Other.
    expect(result.get(seasonal[2])).toBe("other");
  });

  it("only calls a product frozen when its name says so or the name model is sure", () => {
    const seasonal = shelf("Feestweken", ["Verse garnalen", "Aardbeien roomijs"]);
    const result = categorize([...known, ...seasonal]);
    expect(result.get(seasonal[0])).toBe("meatAndFish");
    expect(result.get(seasonal[1])).toBe("frozen");
  });
});

/**
 * Baskit's own product categories: one set for every supermarket, in the
 * order of a walk through a Dutch supermarket. The keys are a contract with
 * Baskit (its shop sections, FR-006 there); the names are what the app shows.
 *
 * A supermarket's category gives the candidates by its words ("Koek, snoep,
 * chocolade en chips" -> sweets or snacks). A product whose category has one
 * candidate gets it. The others - categories that combine several (Dirk's
 * "Zuivel & kaas"), seasonal shelves ("Kerst", "Feestweken") and catch-alls
 * ("Overig") - are decided by their name, with a NameClassifier learned from
 * the products that had one candidate, at every supermarket.
 */
import { NameClassifier } from "./NameClassifier";

export const BASKIT_CATEGORIES = [
  { key: "produce", name: "Vegetables and fruit" },
  { key: "bakery", name: "Bread and bakery" },
  { key: "meatAndFish", name: "Meat, fish and vegetarian" },
  { key: "cheeseAndCuts", name: "Cheese and cold cuts" },
  { key: "dairy", name: "Dairy and eggs" },
  { key: "meals", name: "Meals and salads" },
  { key: "breakfast", name: "Breakfast and spreads" },
  { key: "pastaAndWorld", name: "Pasta, rice and world food" },
  { key: "pantry", name: "Soups, sauces and tins" },
  { key: "sweets", name: "Biscuits, sweets and chocolate" },
  { key: "snacks", name: "Crisps, nuts and nibbles" },
  { key: "coffeeAndTea", name: "Coffee and tea" },
  { key: "drinks", name: "Soft drinks, juice and water" },
  { key: "alcohol", name: "Beer, wine and spirits" },
  { key: "frozen", name: "Frozen" },
  { key: "household", name: "Household and pets" },
  { key: "personalCare", name: "Personal care and baby" },
  { key: "other", name: "Other" },
] as const;

export type BaskitCategoryKey = (typeof BASKIT_CATEGORIES)[number]["key"];

const ALL_KEYS: BaskitCategoryKey[] = BASKIT_CATEGORIES.map((c) => c.key);

/** Words in supermarket category names (lower case, without accents), and the categories they point to. */
const WORDS: Record<string, BaskitCategoryKey[]> = {
  groente: ["produce"],
  groenten: ["produce"],
  fruit: ["produce"],
  aardappel: ["produce"],
  aardappels: ["produce"],
  aardappelen: ["produce"],
  agf: ["produce"],
  brood: ["bakery"],
  bakkerij: ["bakery"],
  gebak: ["bakery"],
  bakproducten: ["bakery"],
  dekagebak: ["bakery"],
  vlees: ["meatAndFish"],
  vis: ["meatAndFish"],
  kip: ["meatAndFish"],
  gevogelte: ["meatAndFish"],
  zeevruchten: ["meatAndFish"],
  vega: ["meatAndFish"],
  vegetarisch: ["meatAndFish"],
  vegan: ["meatAndFish"],
  plantaardig: ["meatAndFish"],
  kaas: ["cheeseAndCuts"],
  vleeswaren: ["cheeseAndCuts"],
  tapas: ["cheeseAndCuts"],
  broodsalades: ["cheeseAndCuts"],
  zuivel: ["dairy"],
  zuivelproducten: ["dairy"],
  eieren: ["dairy"],
  boter: ["dairy"],
  maaltijden: ["meals"],
  klaarmaaltijden: ["meals"],
  salades: ["meals"],
  gemak: ["meals"],
  ontbijt: ["breakfast"],
  ontbijtgranen: ["breakfast"],
  beleg: ["breakfast"],
  broodbeleg: ["breakfast"],
  pasta: ["pastaAndWorld"],
  rijst: ["pastaAndWorld"],
  wereldkeuken: ["pastaAndWorld"],
  wereldkeukens: ["pastaAndWorld"],
  soepen: ["pantry"],
  sauzen: ["pantry"],
  conserven: ["pantry"],
  kruiden: ["pantry"],
  olie: ["pantry"],
  olien: ["pantry"],
  smaakmakers: ["pantry"],
  voorraadkast: ["pantry", "pastaAndWorld", "breakfast"],
  koek: ["sweets"],
  snoep: ["sweets"],
  chocolade: ["sweets"],
  tussendoortjes: ["sweets"],
  chips: ["snacks"],
  noten: ["snacks"],
  zoutjes: ["snacks"],
  borrel: ["snacks"],
  borrelhapjes: ["snacks"],
  snacks: ["snacks"],
  koffie: ["coffeeAndTea"],
  thee: ["coffeeAndTea"],
  cacao: ["coffeeAndTea"],
  frisdrank: ["drinks"],
  sap: ["drinks"],
  sappen: ["drinks"],
  water: ["drinks"],
  siropen: ["drinks"],
  dranken: ["drinks"],
  bier: ["alcohol"],
  wijn: ["alcohol"],
  aperitieven: ["alcohol"],
  likeuren: ["alcohol"],
  cider: ["alcohol"],
  drank: ["alcohol"],
  slijterij: ["alcohol"],
  dekawijnmarkt: ["alcohol"],
  diepvries: ["frozen"],
  huishouden: ["household"],
  huishoud: ["household"],
  huishouding: ["household"],
  huisdier: ["household"],
  huisdieren: ["household"],
  dieren: ["household"],
  dierbenodigdheden: ["household"],
  drogisterij: ["personalCare"],
  verzorging: ["personalCare"],
  gezondheid: ["personalCare"],
  baby: ["personalCare"],
  kind: ["personalCare"],
  nonfood: ["other"],
  bloemen: ["other"],
  bloemenshop: ["other"],
  planten: ["other"],
  koken: ["other"],
  tafelen: ["other"],
};

/** Categories whose words mislead or tell too little. */
const OVERRIDES: Record<string, BaskitCategoryKey[]> = {
  // Dirk's drinks department also holds beer and wine.
  "dranken, sap, koffie & thee": ["drinks", "coffeeAndTea", "alcohol"],
  // AH's fresh juices stand with the fruit.
  "fruit, verse sappen": ["produce"],
  // Lidl: sweet and savoury snacks in one category.
  "snoep & snacks": ["sweets", "snacks"],
  // AH's appliances and gadgets.
  "ah voordeelshop": ["other"],
};

const normalize = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/**
 * The Baskit categories a supermarket category can hold: one when it is
 * clear, several when the product name decides, all for seasonal shelves and
 * catch-alls.
 */
export function candidates(category: string): BaskitCategoryKey[] {
  const text = normalize(category).replace(/\bnon[\s-]?food\b/g, "nonfood").trim();
  const override = OVERRIDES[text];
  if (override) return override;
  const found = new Set<BaskitCategoryKey>();
  for (const word of text.match(/[a-z]+/g) ?? []) for (const key of WORDS[word] ?? []) found.add(key);
  return found.size > 0 ? ALL_KEYS.filter((key) => found.has(key)) : ALL_KEYS;
}

export interface CategorizedProduct {
  name: string;
  category: string;
}

/**
 * Gives each product its Baskit category. Learns from the products whose
 * category has one candidate, so pass all of them together.
 */
export function categorize<P extends CategorizedProduct>(products: P[]): Map<P, BaskitCategoryKey> {
  const result = new Map<P, BaskitCategoryKey>();
  const undecided: { product: P; options: BaskitCategoryKey[] }[] = [];
  const labelled: { name: string; label: BaskitCategoryKey }[] = [];
  const options = new Map<string, BaskitCategoryKey[]>();

  for (const product of products) {
    let found = options.get(product.category);
    if (!found) options.set(product.category, (found = candidates(product.category)));
    if (found.length === 1) {
      result.set(product, found[0]);
      labelled.push({ name: product.name, label: found[0] });
    } else {
      undecided.push({ product, options: found });
    }
  }

  const model = new NameClassifier(labelled);
  for (const { product, options: keys } of undecided) {
    result.set(product, bestOf(model, product.name, keys));
  }
  return result;
}

/** Words that say a product is frozen; without them frozen needs a clear lead. */
const FROZEN = /(^|[^a-z])(ijs|ijsje|ijsjes|roomijs|sorbet|diepvries|bevroren|frozen)|ijs($|[^a-z])/;
const FROZEN_LEAD = 0.8;

/**
 * The most likely of the candidates; "other" (or the first) when the name
 * tells nothing. A frozen product's name rarely says so: a fresh fish on a
 * seasonal shelf reads like the frozen fish, so frozen needs a word or a lead.
 */
function bestOf(model: NameClassifier<BaskitCategoryKey>, name: string, keys: BaskitCategoryKey[]): BaskitCategoryKey {
  const probabilities = model.probabilities(name, true);
  if (probabilities && keys.length > 1 && keys.includes("frozen") && !FROZEN.test(normalize(name))) {
    if ((probabilities.get("frozen") ?? 0) < FROZEN_LEAD) keys = keys.filter((key) => key !== "frozen");
  }
  const fallback = keys.includes("other") ? "other" : keys[0];
  if (!probabilities) return fallback;
  let best: BaskitCategoryKey = fallback;
  let max = -1;
  for (const key of keys) {
    const p = probabilities.get(key) ?? 0;
    if (p > max) [best, max] = [key, p];
  }
  return best;
}

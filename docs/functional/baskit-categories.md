# Baskit categories

One set of product categories for every supermarket, so Baskit can filter offers and group a shopping
list the same way whichever supermarket a product comes from. Part of the [functional design](../FUNCTIONAL_DESIGN.md).

## FR-009: Baskit Categories

| ID       | Requirement | Priority | Status |
| -------- | ----------- | -------- | ------ |
| FR-009.1 | System SHALL give every product one Baskit category, next to the supermarket's own `category` | HIGH | ✅ Implemented |
| FR-009.2 | System SHALL decide a product whose supermarket category combines several Baskit categories, or is a seasonal shelf or catch-all, by its name | HIGH | ✅ Implemented |
| FR-009.3 | Public API SHALL list the Baskit categories with counts (`GET /baskit-categories`), filter search on one (`baskitCategory`) and return it per product | HIGH | ✅ Implemented |

**Why.** Every supermarket has its own categories: AH 30, Hoogvliet 23, Aldi 22, PLUS 28, Dirk 15
departments, Lidl a mix of two naming schemes, with seasonal shelves ("Kerst", "Feestweken",
"Sintassortiment") and catch-alls ("Overig", "Speciaal assortiment") in between. Together that was a
list of well over a hundred names for the same few shelves.

## The categories

The themes every supermarket shares, in the order of a walk through a Dutch supermarket. The keys are a
contract with Baskit (its shop sections); the names are what the app shows.

| Key | Name | Holds, for example |
|---|---|---|
| `produce` | Vegetables and fruit | Potatoes, vegetables, fruit, fresh juices |
| `bakery` | Bread and bakery | Bread, pastries, baking products |
| `meatAndFish` | Meat, fish and vegetarian | Meat, poultry, fish, meat substitutes |
| `cheeseAndCuts` | Cheese and cold cuts | Cheese, cold cuts, tapas, sandwich salads |
| `dairy` | Dairy and eggs | Milk, yoghurt, butter, eggs |
| `meals` | Meals and salads | Ready meals, meal salads |
| `breakfast` | Breakfast and spreads | Cereals, spreads, peanut butter |
| `pastaAndWorld` | Pasta, rice and world food | Pasta, rice, world cuisine |
| `pantry` | Soups, sauces and tins | Soups, sauces, herbs, oil, tins |
| `sweets` | Biscuits, sweets and chocolate | Biscuits, sweets, chocolate, snack bars |
| `snacks` | Crisps, nuts and nibbles | Crisps, nuts, savoury snacks |
| `coffeeAndTea` | Coffee and tea | Coffee, tea, cocoa |
| `drinks` | Soft drinks, juice and water | Soft drinks, juice, syrup, water |
| `alcohol` | Beer, wine and spirits | Beer, wine, aperitifs, spirits |
| `frozen` | Frozen | Frozen food, ice cream |
| `household` | Household and pets | Cleaning, paper, pets |
| `personalCare` | Personal care and baby | Personal care, health, baby |
| `other` | Other | Non-food, flowers, kitchenware, what the name does not tell |

How the set was chosen, from the live assortments of AH, Aldi, Dirk, Hoogvliet, Lidl and PLUS
(December 2026):

- **Kept apart** where (nearly) every supermarket keeps them apart: crisps and nuts from sweets (AH,
  Aldi, Hoogvliet, PLUS), alcohol from soft drinks (all), coffee and tea (all), pasta and world food
  from soups and sauces (AH, Aldi, Hoogvliet, PLUS, Jumbo).
- **Combined** where most supermarkets combine them: meat, fish and vegetarian (Aldi, Hoogvliet, Dirk,
  Jumbo); cheese and cold cuts (Aldi, Hoogvliet, Jumbo); household and pets (Dirk, Jumbo); personal
  care and baby (Dirk). Fewer, larger categories read faster on a phone than 25 small ones.
- **No seasonal categories.** Christmas, Sinterklaas, Easter and barbecue shelves hold products that
  belong in a regular category (a kerststol is bakery); they are sorted there by name.
- **Other** for non-food that is not household or personal care, and for a name that tells nothing.

## How a product gets its category

`utils/BaskitCategory.ts`:

1. **Candidates from the supermarket category.** Its words point to Baskit categories ("Koek, snoep,
   chocolade en chips" -> sweets, snacks); a few names have a fixed answer where the words mislead
   (AH "Fruit, verse sappen" -> produce, "AH Voordeelshop" -> other). A category without a known word
   (seasonal shelves, "Overig", "Glutenvrij") has all categories as candidates. A new category name at
   a supermarket therefore never breaks anything: its words or the product names decide.
2. **One candidate** (most products): that is the category.
3. **Several candidates**: the product name decides, with a `utils/NameClassifier` model learned from
   the products with one candidate, at all supermarkets together. Frozen needs a word in the name (ijs,
   diepvries, ...) or a clear lead (80%): a fresh fish on a Christmas shelf reads like a frozen one.
   A name with no known word gets "other".

Measured on the live assortments (about 59,000 products): with the category hidden, the name alone gets
89% right; most misses are borderline (a cheese snack as cold cuts or crisps, fish as fresh or frozen).

`PostgresProductController.updateBaskitCategories` categorizes all products at once and writes the rows
that change (`products.baskit_category`), after every run and on startup (in the background, so new
rules apply right after a deploy). About 17 s for 59,000 products when everything changes, 2 s
otherwise. A failure is logged and does not fail the run.

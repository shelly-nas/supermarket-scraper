import { Request, Response, Router } from "express";
import { serverLogger } from "../utils/Logger";
import PostgresDataManager from "../data/PostgresDataManager";
import {
  SUPERMARKETS,
  CURRENT_DISCOUNT_JOIN,
  imageProxyPath,
  mapSearchRow,
  parseScope,
  parseSupermarkets,
  rowQuantity,
  scopeFilter,
  searchProducts,
  supermarketKey,
} from "./ProductSearch";
import { formatQuantity, pricePerUnit } from "../utils/Quantity";
import { compareList, CompareItem, MAX_COMPARE_ITEMS } from "./PriceComparison";
import { publicCache } from "../utils/ResponseCache";
import { BASKIT_CATEGORIES } from "../utils/BaskitCategory";
import { findSameProducts } from "./SameProducts";
import ImageProxy from "./ImageProxy";
import { checkName } from "./NameCheck";
import { lookupNames, parseLookup } from "./NameLookup";

/**
 * Public, read-only API for consumer apps (e.g. Baskit).
 *
 * Mounted under /api/public/v1. Only exposes data that is safe for end users:
 * no scraper triggers, run logs or scheduler management. The response shape
 * is camelCase and versioned so the admin API can change independently.
 */
const router = Router();

const dataManager = new PostgresDataManager();
const imageProxy = new ImageProxy(dataManager.db);

export { SUPERMARKETS };

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

function parseIntParam(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = parseInt(String(value ?? ""), 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function toKey(name: string): string {
  return supermarketKey(name);
}

router.use((req: Request, res: Response, next) => {
  // Discount data only changes when a scraper run completes; a short cache is safe.
  res.set("Cache-Control", "public, max-age=60");
  next();
});

router.get("/health", (req: Request, res: Response) => {
  res.status(200).json({ status: "healthy", timestamp: new Date().toISOString() });
});

// List supermarkets with the number of active discounts per supermarket
router.get("/supermarkets", async (req: Request, res: Response) => {
  try {
    res.status(200).json(await publicCache.get("supermarkets", loadSupermarkets));
  } catch (error: any) {
    serverLogger.error(`Public API: error fetching supermarkets: ${error.message}`);
    res.status(500).json({ error: "Failed to fetch supermarkets" });
  }
});

async function loadSupermarkets() {
    const result = await dataManager.db.query(
      `SELECT p.supermarket,
              COUNT(d.id) AS active_discounts,
              MAX(d.created_at) AS last_updated,
              MIN(d.expire_date) AS expire_date
       FROM products p
       INNER JOIN discounts d ON p.id = d.product_id
       WHERE d.active = true AND d.expire_date > NOW()
       GROUP BY p.supermarket`
    );

    const catalog = await dataManager.db.query(
      `SELECT supermarket, COUNT(*) AS products, MAX(catalog_updated_at) AS updated
       FROM products WHERE in_catalog = true GROUP BY supermarket`
    );

    return SUPERMARKETS.map((sm) => {
      const row = result.rows.find((r: any) => r.supermarket === sm.name);
      const catalogRow = catalog.rows.find((r: any) => r.supermarket === sm.name);
      return {
        key: sm.key,
        name: sm.name,
        kind: sm.kind,
        activeDiscounts: row ? parseInt(row.active_discounts, 10) : 0,
        lastUpdated: row?.last_updated ?? null,
        expireDate: row?.expire_date ?? null,
        catalogProducts: catalogRow ? parseInt(catalogRow.products, 10) : 0,
        catalogUpdated: catalogRow?.updated ?? null,
      };
    });
}

// List categories of active discounts, optionally filtered by supermarket
router.get("/categories", async (req: Request, res: Response) => {
  try {
    const supermarkets = parseSupermarkets(req.query.supermarket);
    const scope = parseScope(req.query.scope);
    const params: any[] = [];
    let filter = "";
    if (supermarkets.length > 0) {
      params.push(supermarkets);
      filter = `AND p.supermarket = ANY($${params.length})`;
    }

    const key = `categories:${scope}:${supermarkets.join(",")}`;
    const categories = await publicCache.get(key, async () => {
      const result = await dataManager.db.query(
        `SELECT p.category, COUNT(*) AS count
         FROM products p
         ${CURRENT_DISCOUNT_JOIN}
         WHERE ${scopeFilter(scope)} ${filter}
         GROUP BY p.category
         ORDER BY p.category ASC`,
        params
      );
      return result.rows.map((r: any) => ({ name: r.category, count: parseInt(r.count, 10) }));
    });
    res.status(200).json(categories);
  } catch (error: any) {
    serverLogger.error(`Public API: error fetching categories: ${error.message}`);
    res.status(500).json({ error: "Failed to fetch categories" });
  }
});

/**
 * Baskit's own categories, in shop order, with the number of products in
 * each (only categories that have products). Same filters as /categories.
 */
router.get("/baskit-categories", async (req: Request, res: Response) => {
  try {
    const supermarkets = parseSupermarkets(req.query.supermarket);
    const scope = parseScope(req.query.scope);
    const params: any[] = [];
    let filter = "";
    if (supermarkets.length > 0) {
      params.push(supermarkets);
      filter = `AND p.supermarket = ANY($${params.length})`;
    }

    const key = `baskit-categories:${scope}:${supermarkets.join(",")}`;
    const categories = await publicCache.get(key, async () => {
      const result = await dataManager.db.query(
        `SELECT p.baskit_category, COUNT(*) AS count
         FROM products p
         ${CURRENT_DISCOUNT_JOIN}
         WHERE ${scopeFilter(scope)} AND p.baskit_category IS NOT NULL ${filter}
         GROUP BY p.baskit_category`,
        params
      );
      const counts = new Map(result.rows.map((r: any) => [r.baskit_category, parseInt(r.count, 10)]));
      return BASKIT_CATEGORIES.filter((c) => counts.has(c.key)).map((c) => ({
        key: c.key,
        name: c.name,
        count: counts.get(c.key),
      }));
    });
    res.status(200).json(categories);
  } catch (error: any) {
    serverLogger.error(`Public API: error fetching Baskit categories: ${error.message}`);
    res.status(500).json({ error: "Failed to fetch categories" });
  }
});

/**
 * Search products.
 *
 * Query params:
 *   q            free text; every word must appear in the product name (case-insensitive)
 *   supermarket  comma separated supermarket keys (see /supermarkets)
 *   category     exact category name
 *   baskitCategory  a key from /baskit-categories
 *   scope        offers (default): only products on offer; all: also catalog products
 *   sort         relevance (default) | price | discount | expiry | name
 *   limit        page size, 1..100 (default 25)
 *   offset       page offset (default 0)
 */
router.get("/search", async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const limit = parseIntParam(req.query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = parseIntParam(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const category = String(req.query.category ?? "").trim();

    const { total, rows } = await searchProducts(dataManager.db, {
      q,
      supermarkets: parseSupermarkets(req.query.supermarket),
      category: category || undefined,
      baskitCategory: String(req.query.baskitCategory ?? "").trim() || undefined,
      sort: String(req.query.sort ?? "relevance"),
      scope: parseScope(req.query.scope),
      limit,
      offset,
    });

    res.status(200).json({ query: q, total, limit, offset, items: rows.map(mapSearchRow) });
  } catch (error: any) {
    serverLogger.error(`Public API: error searching products: ${error.message}`);
    res.status(500).json({ error: "Failed to search products" });
  }
});

/**
 * Whether any shop sells something by this name, and when not, the name it
 * probably meant (a typo in a Baskit list item or favorite).
 *
 * Query: q (required). Returns { query, found, suggestion }.
 */
router.get("/check-name", async (req: Request, res: Response) => {
  const q = String(req.query.q ?? "").trim().slice(0, 200);
  if (!q) {
    res.status(400).json({ error: "q is required" });
    return;
  }
  try {
    res.status(200).json({ query: q, ...(await checkName(dataManager.db, q)) });
  } catch (error: any) {
    serverLogger.error(`Public API: error checking name: ${error.message}`);
    res.status(500).json({ error: "Failed to check name" });
  }
});

/**
 * The offers of many names at once, with their name check (NameLookup.ts):
 * Baskit opens a list or its favorites with one request.
 *
 * Body: { names: string[] (1..50), supermarkets?: ["dirk", ...], sort?: "unitPrice" | "discount",
 * limit?: 1..10, check?: boolean (default true) }.
 * Returns { results: [{ name, items, found, suggestion }] } in the order of the (distinct) names.
 */
router.post("/lookup", async (req: Request, res: Response) => {
  const request = parseLookup(req.body);
  if ("error" in request) {
    res.status(400).json({ error: request.error });
    return;
  }
  try {
    res.status(200).json({ results: await lookupNames(dataManager.db, request) });
  } catch (error: any) {
    serverLogger.error(`Public API: error looking up names: ${error.message}`);
    res.status(500).json({ error: "Failed to look up names" });
  }
});

/**
 * Prices a shopping list at every supermarket.
 *
 * Body: { items: [{ id, query, count?, productId? }], supermarkets?: ["dirk", ...] }
 * Returns per supermarket the chosen product and price per item, the total
 * and the items that could not be found, best supermarket first.
 */
router.post("/compare", async (req: Request, res: Response) => {
  const body = req.body ?? {};
  if (!Array.isArray(body.items) || body.items.length === 0) {
    res.status(400).json({ error: "items must be a non-empty array" });
    return;
  }
  if (body.items.length > MAX_COMPARE_ITEMS) {
    res.status(400).json({ error: `At most ${MAX_COMPARE_ITEMS} items` });
    return;
  }

  const items: CompareItem[] = [];
  for (const raw of body.items) {
    const query = typeof raw?.query === "string" ? raw.query.trim() : "";
    if (!query) {
      res.status(400).json({ error: "Every item needs a query" });
      return;
    }
    const count = Number(raw.count ?? 1);
    const productId = raw.productId === undefined || raw.productId === null ? undefined : Number(raw.productId);
    items.push({
      id: String(raw.id ?? items.length),
      query: query.slice(0, 200),
      count: Number.isFinite(count) && count > 0 ? Math.min(count, 99) : 1,
      productId: productId !== undefined && Number.isInteger(productId) ? productId : undefined,
    });
  }

  try {
    const result = await compareList(
      dataManager.db,
      items,
      parseSupermarkets(body.supermarkets)
    );
    res.set("Cache-Control", "no-store");
    res.status(200).json(result);
  } catch (error: any) {
    serverLogger.error(`Public API: error comparing list: ${error.message}`);
    res.status(500).json({ error: "Failed to compare prices" });
  }
});

/**
 * A product's image, fetched from the supermarket once and then served from
 * this API's cache. 404 when the product has no (reachable) image.
 */
router.get("/images/:id", async (req: Request, res: Response) => {
  const id = parseInt(String(req.params.id), 10);
  if (Number.isNaN(id)) {
    res.status(400).json({ error: "Invalid product id" });
    return;
  }
  try {
    const image = await imageProxy.get(id);
    if (!image) {
      res.set("Cache-Control", "public, max-age=3600");
      res.status(404).json({ error: "Image not found" });
      return;
    }
    res.set("Cache-Control", "public, max-age=604800");
    res.set("ETag", image.etag);
    if (req.headers["if-none-match"] === image.etag) {
      res.status(304).end();
      return;
    }
    res.type(image.contentType).send(image.body);
  } catch (error: any) {
    serverLogger.error(`Public API: error serving image ${id}: ${error.message}`);
    res.status(500).json({ error: "Failed to fetch image" });
  }
});

// Single product with its current discount and discount history
router.get("/products/:id", async (req: Request, res: Response) => {
  const id = parseInt(String(req.params.id), 10);
  if (Number.isNaN(id)) {
    res.status(400).json({ error: "Invalid product id" });
    return;
  }

  try {
    const productResult = await dataManager.db.query(
      `SELECT id, name, category, baskit_category, supermarket, product_url, updated_at,
              brand, unit_size, image_url, regular_price, price_source, unit_price, in_catalog,
              quantity_value, quantity_unit, ean, match_brand, match_tokens
       FROM products WHERE id = $1`,
      [id]
    );
    if (productResult.rows.length === 0) {
      res.status(404).json({ error: "Product not found" });
      return;
    }
    const product = productResult.rows[0];

    const discountsResult = await dataManager.db.query(
      `SELECT id, original_price, discount_price, unit_price, special_discount,
              expire_date, active, created_at
       FROM discounts WHERE product_id = $1
       ORDER BY expire_date DESC, created_at DESC
       LIMIT 50`,
      [id]
    );

    const history = discountsResult.rows.map((d: any) => ({
      id: d.id,
      originalPrice: parseFloat(d.original_price) > 0 ? parseFloat(d.original_price) : null,
      discountPrice: parseFloat(d.discount_price),
      unitPrice: d.unit_price ?? null,
      specialDiscount: d.special_discount || null,
      expireDate: d.expire_date,
      active: d.active && new Date(d.expire_date) > new Date(),
      createdAt: d.created_at,
    }));

    const pricesResult = await dataManager.db.query(
      `SELECT price, recorded_at FROM price_history
       WHERE product_id = $1 ORDER BY recorded_at DESC LIMIT 100`,
      [id]
    );

    const currentDiscount = history.find((d) => d.active) ?? null;
    const regularPrice =
      product.regular_price === null ? null : parseFloat(product.regular_price);
    const quantity = rowQuantity(product);
    const sameProduct = (await findSameProducts(dataManager.db, product)).map(mapSearchRow);

    res.status(200).json({
      id: product.id,
      name: product.name,
      brand: product.brand ?? null,
      category: product.category,
      baskitCategory: product.baskit_category ?? null,
      supermarket: { key: toKey(product.supermarket), name: product.supermarket },
      productUrl: product.product_url ?? null,
      imageUrl: product.image_url ?? null,
      imageProxyUrl: product.image_url ? imageProxyPath(product.id) : null,
      ean: product.ean ?? null,
      quantity,
      packSize: product.unit_size ?? formatQuantity(quantity),
      updatedAt: product.updated_at,
      price: currentDiscount?.discountPrice ?? regularPrice,
      pricePerUnit: pricePerUnit(currentDiscount?.discountPrice ?? regularPrice, rowQuantity(product)),
      catalog: product.in_catalog
        ? {
            regularPrice,
            quantity: rowQuantity(product),
            priceSource: product.price_source ?? null,
            unitPrice: product.unit_price ?? null,
            unitSize: product.unit_size ?? null,
            brand: product.brand ?? null,
            imageUrl: product.image_url ?? null,
          }
        : null,
      currentDiscount,
      history,
      priceHistory: pricesResult.rows.map((r: any) => ({
        price: parseFloat(r.price),
        recordedAt: r.recorded_at,
      })),
      /** The same product at other supermarkets (search item shape), cheapest first. */
      sameProduct,
    });
  } catch (error: any) {
    serverLogger.error(`Public API: error fetching product ${id}: ${error.message}`);
    res.status(500).json({ error: "Failed to fetch product" });
  }
});

export default router;

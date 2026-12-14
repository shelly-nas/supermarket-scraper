import PostgresDataContext from "../data/PostgresDataContext";
import { formatQuantity, pricePerUnit, Quantity, QuantityUnit } from "../utils/Quantity";

/**
 * Product search shared by the public API endpoints.
 *
 * Every product gets at most one current discount (the cheapest active,
 * non-expired one). scope "offers" only returns products with such a discount;
 * scope "all" also returns catalog products at their regular price.
 */

export type ShopKind = "supermarket" | "drugstore";

/** Every shop the scraper covers; the scheduler gives each one a scheduled run. */
export const SUPERMARKETS: { key: string; name: string; kind: ShopKind }[] = [
  { key: "albert-heijn", name: "Albert Heijn", kind: "supermarket" },
  { key: "aldi", name: "Aldi", kind: "supermarket" },
  { key: "dirk", name: "Dirk", kind: "supermarket" },
  { key: "hoogvliet", name: "Hoogvliet", kind: "supermarket" },
  { key: "jumbo", name: "Jumbo", kind: "supermarket" },
  { key: "lidl", name: "Lidl", kind: "supermarket" },
  { key: "plus", name: "PLUS", kind: "supermarket" },
  { key: "da", name: "DA", kind: "drugstore" },
  { key: "etos", name: "Etos", kind: "drugstore" },
  { key: "kruidvat", name: "Kruidvat", kind: "drugstore" },
  { key: "trekpleister", name: "Trekpleister", kind: "drugstore" },
];

export type SearchScope = "offers" | "all";

export interface SearchOptions {
  q: string;
  /** Supermarket display names (not keys). */
  supermarkets: string[];
  category?: string;
  /** A Baskit category key (utils/BaskitCategory.ts). */
  baskitCategory?: string;
  sort: string;
  scope: SearchScope;
  limit: number;
  offset: number;
  /** false: skip counting all matches (total is then the number of rows). */
  withTotal?: boolean;
}

const MAX_QUERY_TOKENS = 8;

// Effective price: the offer price when on offer, otherwise the regular price.
const EFFECTIVE_PRICE = "COALESCE(d.discount_price, p.regular_price)";

const SORTS: { [key: string]: string } = {
  relevance: `relevance DESC, ${EFFECTIVE_PRICE} ASC NULLS LAST, p.name ASC`,
  price: `${EFFECTIVE_PRICE} ASC NULLS LAST, p.name ASC`,
  discount: "discount_percentage DESC NULLS LAST, p.name ASC",
  expiry: "d.expire_date ASC NULLS LAST, p.name ASC",
  name: "p.name ASC",
  // Price per kg, l or piece (as pricePerUnit in mapSearchRow); products without a quantity last.
  unitPrice: `${EFFECTIVE_PRICE} / NULLIF(p.quantity_value, 0) ASC NULLS LAST, ${EFFECTIVE_PRICE} ASC NULLS LAST, p.name ASC`,
};

/** The ORDER BY for a sort key; unknown keys sort by relevance. */
export const orderBy = (sort: string) => SORTS[sort] ?? SORTS.relevance;

export function supermarketKey(name: string): string {
  return SUPERMARKETS.find((s) => s.name === name)?.key ?? name;
}

/** Accepts `dirk,aldi` or repeated values; returns display names of known keys. */
export function parseSupermarkets(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.join(",") : String(value ?? "");
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0)
    .map((key) => SUPERMARKETS.find((s) => s.key === key)?.name)
    .filter((name): name is string => !!name);
}

export function parseScope(value: unknown): SearchScope {
  return String(value ?? "") === "all" ? "all" : "offers";
}

/** Escapes LIKE wildcards so user input is matched literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Escapes regex metacharacters so user input is matched literally. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The cheapest current discount per product, joined as `d`. */
export const CURRENT_DISCOUNT_JOIN = `
  LEFT JOIN LATERAL (
    SELECT id, original_price, discount_price, unit_price, special_discount, expire_date
    FROM discounts
    WHERE product_id = p.id AND active = true AND expire_date > NOW()
    ORDER BY discount_price ASC
    LIMIT 1
  ) d ON true`;

/** Product and current discount columns that mapSearchRow reads (products `p`, discount `d`). */
export const PRODUCT_COLUMNS = `
  p.id, p.name, p.category, p.baskit_category, p.supermarket, p.product_url, p.updated_at,
  p.brand, p.unit_size, p.image_url, p.regular_price, p.price_source,
  p.quantity_value, p.quantity_unit, p.ean, p.match_brand, p.match_tokens,
  p.unit_price AS catalog_unit_price, p.in_catalog,
  d.id AS discount_id, d.original_price, d.discount_price, d.unit_price,
  d.special_discount, d.expire_date,
  CASE WHEN d.original_price > 0 AND d.original_price > d.discount_price
       THEN ROUND((1 - d.discount_price / d.original_price) * 100)
       ELSE NULL END AS discount_percentage`;

/** Path of a product's image through this API's image proxy (relative to the host). */
export function imageProxyPath(productId: number): string {
  return `/api/public/v1/images/${productId}`;
}

export function scopeFilter(scope: SearchScope): string {
  return scope === "all" ? "(p.in_catalog = true OR d.id IS NOT NULL)" : "d.id IS NOT NULL";
}

export async function searchProducts(
  db: PostgresDataContext,
  options: SearchOptions
): Promise<{ total: number; rows: any[] }> {
  const params: any[] = [];
  const where: string[] = [scopeFilter(options.scope)];
  const q = options.q.trim();

  const tokens = q
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, MAX_QUERY_TOKENS);
  for (const token of tokens) {
    params.push(`%${escapeLike(token)}%`);
    where.push(`p.name ILIKE $${params.length}`);
  }

  if (options.supermarkets.length > 0) {
    params.push(options.supermarkets);
    where.push(`p.supermarket = ANY($${params.length})`);
  }

  if (options.category) {
    params.push(options.category);
    where.push(`p.category = $${params.length}`);
  }

  if (options.baskitCategory) {
    params.push(options.baskitCategory);
    where.push(`p.baskit_category = $${params.length}`);
  }

  const whereSql = where.join(" AND ");
  const filterParams = [...params];

  // Relevance: exact name > whole word > name starts with query > word starts with query > contains
  let relevance = "0";
  if (q) {
    const lower = q.toLowerCase();
    params.push(lower);
    const exact = `$${params.length}`;
    params.push(`\\m${escapeRegex(lower)}\\M`);
    const wholeWord = `$${params.length}`;
    params.push(`${escapeLike(lower)}%`);
    const prefix = `$${params.length}`;
    params.push(`% ${escapeLike(lower)}%`);
    const wordPrefix = `$${params.length}`;
    relevance = `(CASE
        WHEN LOWER(p.name) = ${exact} THEN 4
        WHEN p.name ~* ${wholeWord} THEN 3
        WHEN LOWER(p.name) LIKE ${prefix} THEN 2
        WHEN LOWER(p.name) LIKE ${wordPrefix} THEN 1
        ELSE 0 END)`;
  }

  const countResult =
    options.withTotal === false
      ? null
      : await db.query(
          `SELECT COUNT(*) AS total FROM products p ${CURRENT_DISCOUNT_JOIN} WHERE ${whereSql}`,
          filterParams
        );

  params.push(options.limit);
  const limitParam = `$${params.length}`;
  params.push(options.offset);
  const offsetParam = `$${params.length}`;

  const result = await db.query(
    `SELECT ${PRODUCT_COLUMNS},
            ${relevance} AS relevance
     FROM products p
     ${CURRENT_DISCOUNT_JOIN}
     WHERE ${whereSql}
     ORDER BY ${orderBy(options.sort)}
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    params
  );

  const total = countResult ? parseInt(countResult.rows[0].total, 10) : result.rows.length;
  return { total, rows: result.rows };
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = parseFloat(String(value));
  return Number.isNaN(parsed) ? null : parsed;
}

/** The stored pack quantity of a row (quantity_value / quantity_unit), if any. */
export function rowQuantity(row: any): Quantity | null {
  const value = toNumber(row.quantity_value);
  if (value === null || value <= 0 || !row.quantity_unit) return null;
  return { value, unit: row.quantity_unit as QuantityUnit };
}

/** Maps a search row to the public API item shape. */
export function mapSearchRow(row: any) {
  const originalPrice = toNumber(row.original_price);
  const discountPrice = toNumber(row.discount_price);
  const regularPrice = toNumber(row.regular_price);

  const discount =
    row.discount_id === null || row.discount_id === undefined
      ? null
      : {
          id: row.discount_id,
          originalPrice: originalPrice !== null && originalPrice > 0 ? originalPrice : regularPrice,
          discountPrice,
          unitPrice: row.unit_price ?? null,
          specialDiscount: row.special_discount || null,
          discountPercentage: toNumber(row.discount_percentage),
          expireDate: row.expire_date,
        };

  const quantity = rowQuantity(row);
  const price = discount?.discountPrice ?? regularPrice;

  const catalog = row.in_catalog
    ? {
        regularPrice,
        /** "supermarket", or an outside dataset such as "checkjebon" (Lidl). */
        priceSource: row.price_source ?? null,
        quantity,
        unitPrice: row.catalog_unit_price ?? null,
        unitSize: row.unit_size ?? null,
        brand: row.brand ?? null,
        imageUrl: row.image_url ?? null,
      }
    : null;

  return {
    id: row.id,
    name: row.name,
    brand: row.brand ?? null,
    category: row.category,
    /** Baskit's own category key, the same at every supermarket; null until it is set. */
    baskitCategory: row.baskit_category ?? null,
    supermarket: { key: supermarketKey(row.supermarket), name: row.supermarket },
    productUrl: row.product_url ?? null,
    /** The image at the supermarket; imageProxyUrl serves the same image cached by this API. */
    imageUrl: row.image_url ?? null,
    imageProxyUrl: row.image_url ? imageProxyPath(row.id) : null,
    ean: row.ean ?? null,
    /** Pack quantity in kg, l or stuk, and the pack size to show ("6 x 200 ml", "1,5 liter"). */
    quantity,
    packSize: row.unit_size ?? formatQuantity(quantity),
    /** What the product costs right now: the offer price, else the regular price. */
    price,
    /** The current price per kg, l or stuk, for comparing pack sizes; null without a quantity. */
    pricePerUnit: pricePerUnit(price, quantity),
    discount,
    catalog,
    updatedAt: row.updated_at,
  };
}

import PostgresDataContext from "../data/PostgresDataContext";
import { mapWithLimit } from "../utils/Concurrency";
import { categoryOf, checkName, NameCheck, wordsOf } from "./NameCheck";
import { mapSearchRow, parseSupermarkets, searchProducts } from "./ProductSearch";

/**
 * The offers for many names at once, with the name check of each (POST /lookup).
 * Baskit opens a list or its favorites with one request instead of one search
 * and one check-name per item. Per name the answer is the same as
 * `GET /search?q=<name>&sort=<sort>&limit=<limit>` (offers only) and, when
 * asked, `GET /check-name?q=<name>`; a name with offers at the given
 * supermarkets is sold, so it is not checked again.
 */

export const MAX_LOOKUP_NAMES = 50;
export const MAX_LOOKUP_LIMIT = 10;
const SORTS = ["unitPrice", "discount"];
/** Names looked up at the same time (each is one or two queries). */
const PARALLEL = 4;

export interface LookupRequest {
  names: string[];
  /** Display names (see parseSupermarkets); empty for all. */
  supermarkets: string[];
  sort: string;
  limit: number;
  check: boolean;
}

export interface LookupResult {
  name: string;
  items: ReturnType<typeof mapSearchRow>[];
  /** null when the check was not asked. */
  found: boolean | null;
  suggestion: string | null;
  /** With the check: the Baskit category of a found name (see NameCheck), else null. */
  category: string | null;
}

/** The request from a POST body, or the error to answer with (400). */
export function parseLookup(body: any): LookupRequest | { error: string } {
  if (!Array.isArray(body?.names) || body.names.length === 0) return { error: "names must be a non-empty array" };
  if (body.names.length > MAX_LOOKUP_NAMES) return { error: `At most ${MAX_LOOKUP_NAMES} names` };
  if (body.names.some((n: unknown) => typeof n !== "string" || !n.trim())) return { error: "Every name must be text" };
  const limit = Number(body.limit ?? MAX_LOOKUP_LIMIT);
  return {
    names: [...new Set<string>(body.names.map((n: string) => n.trim().slice(0, 200)))],
    supermarkets: parseSupermarkets(body.supermarkets),
    sort: SORTS.includes(body.sort) ? body.sort : "unitPrice",
    limit: Number.isInteger(limit) ? Math.min(Math.max(limit, 1), MAX_LOOKUP_LIMIT) : MAX_LOOKUP_LIMIT,
    check: body.check !== false,
  };
}

type Deps = {
  search: typeof searchProducts;
  check: (db: PostgresDataContext, name: string) => Promise<NameCheck>;
  category?: (db: PostgresDataContext, words: string[]) => Promise<string | null>;
};

export async function lookupNames(
  db: PostgresDataContext,
  request: LookupRequest,
  deps: Deps = { search: searchProducts, check: checkName }
): Promise<LookupResult[]> {
  return mapWithLimit(request.names, PARALLEL, async (name) => {
    const { rows } = await deps.search(db, {
      q: name,
      supermarkets: request.supermarkets,
      sort: request.sort,
      scope: "offers",
      limit: request.limit,
      offset: 0,
      withTotal: false,
    });
    const items = rows.map(mapSearchRow);
    if (!request.check) return { name, items, found: null, suggestion: null, category: null };
    if (items.length > 0) {
      return { name, items, found: true, suggestion: null, category: await (deps.category ?? categoryOf)(db, wordsOf(name)) };
    }
    const { found, suggestion, category = null } = await deps.check(db, name);
    return { name, items, found, suggestion, category };
  });
}

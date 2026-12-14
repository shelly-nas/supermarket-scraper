import PostgresDataContext from "../data/PostgresDataContext";

/**
 * Whether any shop sells something by a name, and when not, the name it
 * probably meant ("chocomle" -> "chocomel"). Baskit uses it to mark a list item
 * or favorite that can never match an offer, usually a typo.
 *
 * A name is found when every word of it appears in a product name, at any
 * shop, on offer or in the catalog (as search with scope "all"). A word that
 * appears nowhere is replaced by the most similar word of similar product
 * names (pg_trgm word similarity); without pg_trgm there is no suggestion.
 */

export interface NameCheck {
  found: boolean;
  suggestion: string | null;
  /**
   * For a found name: the Baskit category most of the sold products with all
   * its words have ("halloumi" is cheeseAndCuts), so Baskit can put a typed
   * item in its shop section; null when none has one.
   */
  category?: string | null;
}

const MAX_WORDS = 8;
/** Product names looked at per unknown word. */
const CANDIDATES = 30;

/** The words of a name as search splits them, lower case. */
export function wordsOf(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}%'-]+/u)
    .filter((w) => w.length > 0)
    .slice(0, MAX_WORDS);
}

/** pg_trgm's trigrams of one word: padded with two spaces in front and one behind. */
function trigrams(word: string): Set<string> {
  const padded = `  ${word} `;
  const result = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) result.add(padded.slice(i, i + 3));
  return result;
}

/** Trigram similarity of two words, 0 to 1, as pg_trgm's similarity(). */
export function similarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  let shared = 0;
  ta.forEach((t) => tb.has(t) && shared++);
  return shared / (ta.size + tb.size - shared);
}

/**
 * The word in [names] most like [word]; the most frequent one on a tie.
 * Null when none is at least a little alike.
 */
export function closestWord(word: string, names: string[]): string | null {
  const counts = new Map<string, number>();
  for (const name of names) {
    for (const w of wordsOf(name)) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestScore = 0.3;
  let bestCount = 0;
  counts.forEach((count, candidate) => {
    if (candidate === word) return;
    const score = similarity(word, candidate);
    if (score > bestScore || (score === bestScore && count > bestCount)) {
      best = candidate;
      bestScore = score;
      bestCount = count;
    }
  });
  return best;
}

/** [word] with the case of [like]: "Chocomle" -> "Chocomel". */
function withCase(word: string, like: string): string {
  if (like === like.toUpperCase() && like !== like.toLowerCase()) return word.toUpperCase();
  if (like[0] === like[0].toUpperCase()) return word[0].toUpperCase() + word.slice(1);
  return word;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
const SOLD = "(p.in_catalog = true OR EXISTS (SELECT 1 FROM discounts d WHERE d.product_id = p.id AND d.active AND d.expire_date > NOW()))";

async function sold(db: PostgresDataContext, words: string[]): Promise<boolean> {
  const where = words.map((_, i) => `p.name ILIKE $${i + 1}`);
  const result = await db.query(
    `SELECT 1 FROM products p WHERE ${where.join(" AND ")} AND ${SOLD} LIMIT 1`,
    words.map((w) => `%${escapeLike(w)}%`)
  );
  return result.rows.length > 0;
}

/** The Baskit category most sold products with all [words] in their name have; null without one. */
export async function categoryOf(db: PostgresDataContext, words: string[]): Promise<string | null> {
  if (words.length === 0) return null;
  const where = words.map((_, i) => `p.name ILIKE $${i + 1}`);
  const result = await db.query(
    `SELECT p.baskit_category AS category, COUNT(*) AS products FROM products p
     WHERE ${where.join(" AND ")} AND p.baskit_category IS NOT NULL AND ${SOLD}
     GROUP BY p.baskit_category ORDER BY COUNT(*) DESC, p.baskit_category LIMIT 1`,
    words.map((w) => `%${escapeLike(w)}%`)
  );
  return result.rows[0]?.category ?? null;
}

async function similarNames(db: PostgresDataContext, word: string): Promise<string[]> {
  try {
    const result = await db.query(
      `SELECT p.name FROM products p WHERE $1 <% p.name AND ${SOLD}
       ORDER BY word_similarity($1, p.name) DESC LIMIT ${CANDIDATES}`,
      [word]
    );
    return result.rows.map((r: any) => r.name);
  } catch {
    // No pg_trgm: no suggestion, the check itself still works.
    return [];
  }
}

export async function checkName(db: PostgresDataContext, name: string): Promise<NameCheck> {
  const words = wordsOf(name);
  if (words.length === 0) return { found: false, suggestion: null, category: null };
  if (await sold(db, words)) return { found: true, suggestion: null, category: await categoryOf(db, words) };

  // Replace each word that is sold nowhere by its closest match.
  const original = name.split(/[^\p{L}\p{N}%'-]+/u).filter((w) => w.length > 0);
  const fixed: string[] = [];
  let changed = false;
  for (let i = 0; i < words.length; i++) {
    if (await sold(db, [words[i]])) {
      fixed.push(original[i] ?? words[i]);
      continue;
    }
    const closest = closestWord(words[i], await similarNames(db, words[i]));
    if (!closest) return { found: false, suggestion: null, category: null };
    fixed.push(withCase(closest, original[i] ?? words[i]));
    changed = true;
  }
  const suggestion = fixed.join(" ");
  // Only a suggestion that is itself sold, as a whole.
  if (!changed || !(await sold(db, wordsOf(suggestion)))) return { found: false, suggestion: null, category: null };
  return { found: false, suggestion, category: null };
}

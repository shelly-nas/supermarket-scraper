import PostgresDataContext from "../data/PostgresDataContext";

/**
 * Whether any shop sells something by a name, and when not, the name it
 * probably meant ("chocomle" -> "chocomel"). Baskit uses it to mark a list item
 * or favorite that can never match an offer, usually a typo.
 *
 * A name is found when every word of it appears in a product name, at any
 * shop, on offer or in the catalog (as search with scope "all"). When not,
 * the suggestion is the likeliest name that is sold as a whole: a word that appears nowhere is
 * split into the two words that similar product names have ("blauwebessen" ->
 * "blauwe bessen") or replaced by the most similar word of those names (pg_trgm
 * word similarity), and when that is not sold either, a word nothing is like
 * is left out ("Blauwebessen vriezer" -> "Blauwe bessen"). Without pg_trgm
 * there is no suggestion.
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

/**
 * [word] as two words that follow each other in [names] ("blauwebessen" ->
 * ["blauwe", "bessen"], also "kip-filet"); the most frequent split, or null.
 */
export function splitWord(word: string, names: string[]): [string, string] | null {
  const plain = word.replace(/-/g, "");
  const counts = new Map<string, number>();
  for (const name of names) {
    const words = wordsOf(name);
    for (let i = 0; i + 1 < words.length; i++) {
      if (words[i].length >= 2 && words[i + 1].length >= 2 && words[i] + words[i + 1] === plain) {
        const key = `${words[i]} ${words[i + 1]}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  return best ? (best[0].split(" ") as [string, string]) : null;
}

/** [word] with the case of [like]: "Chocomle" -> "Chocomel". */
function withCase(word: string, like: string): string {
  if (like === like.toUpperCase() && like !== like.toLowerCase()) return word.toUpperCase();
  if (like[0] === like[0].toUpperCase()) return word[0].toUpperCase() + word.slice(1);
  return word;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SOLD = "(p.in_catalog = true OR EXISTS (SELECT 1 FROM discounts d WHERE d.product_id = p.id AND d.active AND d.expire_date > NOW()))";

async function sold(db: PostgresDataContext, words: string[]): Promise<boolean> {
  const where = words.map((_, i) => `p.name ILIKE $${i + 1}`);
  const result = await db.query(
    `SELECT 1 FROM products p WHERE ${where.join(" AND ")} AND ${SOLD} LIMIT 1`,
    words.map((w) => `%${escapeLike(w)}%`)
  );
  return result.rows.length > 0;
}

/** Whether a sold product has [word] as a word of its own ("vriezer" is only part of "Vriezerzakjes"). */
async function soldAsWord(db: PostgresDataContext, word: string): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM products p WHERE p.name ~* $1 AND ${SOLD} LIMIT 1`, [
    `\\m${escapeRegex(word)}\\M`,
  ]);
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

const notFound = (suggestion: string | null = null): NameCheck => ({ found: false, suggestion, category: null });

export async function checkName(db: PostgresDataContext, name: string): Promise<NameCheck> {
  const words = wordsOf(name);
  if (words.length === 0) return notFound();
  if (await sold(db, words)) return { found: true, suggestion: null, category: await categoryOf(db, words) };

  // Per word what it can become: itself when sold, else its split or its closest word (none: nothing is like it).
  const original = name.split(/[^\p{L}\p{N}%'-]+/u).filter((w) => w.length > 0);
  const choices: (string | null)[] = [];
  const fuzzy: number[] = [];
  const alone: number[] = [];
  const split: number[] = [];
  for (let i = 0; i < words.length; i++) {
    const like = original[i] ?? words[i];
    if (await sold(db, [words[i]])) {
      choices.push(like);
      alone.push(i);
      continue;
    }
    // "kip-filet" where the shops write "kipfilet".
    const joined = words[i].replace(/-/g, "");
    if (joined !== words[i] && (await sold(db, [joined]))) {
      choices.push(withCase(joined, like));
      split.push(i);
      continue;
    }
    const similar = await similarNames(db, words[i]);
    // A split has exactly the letters typed, so it goes before any similar word.
    const parts = splitWord(words[i], similar);
    const closest = closestWord(words[i], similar);
    choices.push(parts ? withCase(parts.join(" "), like) : closest ? withCase(closest, like) : null);
    if (parts) split.push(i);
    else if (closest) fuzzy.push(i);
  }

  // Leaves out the words in [left] and those nothing is like: at most half the words, never all but short ones.
  // Best first: every word (fixed), then without the words nothing is like.
  const without = (left: number[]): string | null => {
    const kept = choices.filter((c, i): c is string => c !== null && !left.includes(i));
    const dropped = words.length - kept.length;
    if (kept.length === 0 || dropped > Math.floor(words.length / 2) || !kept.some((c) => c.length >= 4)) return null;
    return kept.join(" ");
  };
  const asked = name.trim().toLowerCase();
  /** The first candidate that is sold as a whole (and not the name itself). */
  const firstSold = async (candidates: (string | null)[]) => {
    for (const candidate of candidates) {
      if (candidate && candidate.toLowerCase() !== asked && (await sold(db, wordsOf(candidate)))) return candidate;
    }
    return null;
  };

  const kept = await firstSold([choices.every((c) => c !== null) ? choices.join(" ") : null, without([])]);
  if (kept) return notFound(kept);
  // Then also without one word, the least certain first: a similar word, a word sold only inside
  // another ("vriezer" in "Vriezerzakjes"), a word sold on its own, a split last (exact letters).
  const inside: number[] = [];
  const own: number[] = [];
  for (const i of alone) ((await soldAsWord(db, words[i])) ? own : inside).push(i);
  return notFound(await firstSold([...fuzzy, ...inside, ...own, ...split].map((i) => without([i]))));
}

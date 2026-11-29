/**
 * Keeps answers that only change with a run (counts of products and offers
 * per supermarket or category) for a few minutes, so the public API does not
 * count ~100,000 products on every request. Requests that arrive while a value
 * is loading share that load; a failed load is not kept. RunService clears the
 * cache after every run, the expiry covers offers that end in between.
 */
export class ResponseCache {
  private entries = new Map<string, { expires: number; value: Promise<unknown> }>();

  constructor(private ttlMs: number, private now: () => number = Date.now) {}

  get<T>(key: string, load: () => Promise<T>): Promise<T> {
    const entry = this.entries.get(key);
    if (entry && entry.expires > this.now()) return entry.value as Promise<T>;

    const value = load();
    this.entries.set(key, { expires: this.now() + this.ttlMs, value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    return value;
  }

  clear(): void {
    this.entries.clear();
  }
}

/** The public API's cache (routes/supermarkets and categories). */
export const publicCache = new ResponseCache(10 * 60 * 1000);

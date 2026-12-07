import { scraperLogger } from "./Logger";
import { mapWithLimit } from "./Concurrency";

export interface CrawlOptions {
  /** Pages fetched at the same time. */
  parallel: number;
  /** Pause after each page, per worker, to keep the load on the shop low. */
  pauseMs: number;
  /** Pages per onBatch call. */
  batchSize?: number;
  /**
   * Fewer readable pages than this share means the shop changed its pages or
   * blocks the scraper: the crawl fails rather than mark most products gone.
   */
  minReadableShare?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetches the product pages of a shop's sitemap, politely, and hands the
 * readable ones over batch by batch. A page that fails after the fetcher's
 * retries is skipped; too few readable pages fail the whole crawl.
 */
export async function crawlPages<T>(
  shop: string,
  urls: string[],
  fetchPage: (url: string) => Promise<T | null>,
  onBatch: (items: T[]) => Promise<void>,
  { parallel, pauseMs, batchSize = 100, minReadableShare = 0.5 }: CrawlOptions
): Promise<{ readable: number; failed: number }> {
  let readable = 0;
  let failed = 0;
  for (let start = 0; start < urls.length; start += batchSize) {
    const pages = await mapWithLimit(urls.slice(start, start + batchSize), parallel, async (url) => {
      try {
        return await fetchPage(url);
      } catch (error: any) {
        failed++;
        scraperLogger.warn(`${shop}: ${url} skipped: ${error?.message ?? error}`);
        return null;
      } finally {
        await sleep(pauseMs);
      }
    });
    const items = pages.filter((item): item is Awaited<T> & T => item !== null);
    readable += items.length;
    if (items.length > 0) await onBatch(items);
    const done = Math.min(start + batchSize, urls.length);
    if (done % 1000 === 0) scraperLogger.info(`${shop}: ${done}/${urls.length} pages, ${readable} readable`);
  }
  if (readable < urls.length * minReadableShare) {
    throw new Error(`${shop} catalog: only ${readable} of ${urls.length} product pages readable (${failed} failed)`);
  }
  return { readable, failed };
}

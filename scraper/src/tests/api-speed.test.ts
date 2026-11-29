import { describe, it, expect, vi } from "vitest";
import { ResponseCache } from "../utils/ResponseCache";
import { mapWithLimit } from "../utils/Concurrency";

describe("response cache", () => {
  it("loads once per key until it expires or is cleared", async () => {
    let now = 0;
    const cache = new ResponseCache(1000, () => now);
    const load = vi.fn(async () => "value");

    expect(await cache.get("a", load)).toBe("value");
    expect(await cache.get("a", load)).toBe("value");
    expect(load).toHaveBeenCalledTimes(1);

    now = 1001;
    await cache.get("a", load);
    expect(load).toHaveBeenCalledTimes(2);

    cache.clear();
    await cache.get("a", load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("shares one load between requests that arrive at the same time", async () => {
    const cache = new ResponseCache(1000);
    let finish!: (v: string) => void;
    const load = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));

    const first = cache.get("a", load);
    const second = cache.get("a", load);
    finish("value");
    expect(await Promise.all([first, second])).toEqual(["value", "value"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not keep a failed load", async () => {
    const cache = new ResponseCache(1000);
    await expect(cache.get("a", async () => Promise.reject(new Error("db down")))).rejects.toThrow("db down");
    expect(await cache.get("a", async () => "value")).toBe("value");
  });
});

describe("mapWithLimit", () => {
  it("keeps the order and runs at most `limit` at a time", async () => {
    let running = 0;
    let peak = 0;
    const result = await mapWithLimit([30, 10, 20, 5, 15], 2, async (ms, index) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, ms));
      running--;
      return index;
    });
    expect(result).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
  });

  it("fails when one item fails", async () => {
    await expect(
      mapWithLimit([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("query failed");
        return n;
      })
    ).rejects.toThrow("query failed");
  });
});

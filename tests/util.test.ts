import assert from "node:assert/strict";
import test, { describe, type TestContext } from "node:test";
import { RateLimiter, TtlCache, mapLimit } from "../server/util.ts";

/** Controllable clock: Date.now() returns clock.now until the test ends */
function fakeClock(t: TestContext, start = 1_800_000_000_000) {
  const clock = { now: start };
  t.mock.method(Date, "now", () => clock.now);
  return clock;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- TtlCache

describe("TtlCache", () => {
  test("returns what was set; unknown keys are undefined", () => {
    const c = new TtlCache<number>(1000, 10);
    c.set("a", 1);
    assert.equal(c.get("a"), 1);
    assert.equal(c.get("b"), undefined);
  });

  test("falsy values are cached too", () => {
    const c = new TtlCache<unknown>(1000, 10);
    c.set("zero", 0);
    c.set("empty", "");
    c.set("null", null);
    assert.equal(c.get("zero"), 0);
    assert.equal(c.get("empty"), "");
    assert.equal(c.get("null"), null);
  });

  test("entries expire after ttl (still valid exactly at the deadline)", (t) => {
    const clock = fakeClock(t);
    const c = new TtlCache<string>(1000, 10);
    c.set("a", "x");
    clock.now += 999;
    assert.equal(c.get("a"), "x");
    clock.now += 1;
    assert.equal(c.get("a"), "x", "at exactly ttl");
    clock.now += 1;
    assert.equal(c.get("a"), undefined, "after ttl");
    clock.now -= 500;
    assert.equal(c.get("a"), undefined, "expired entry was deleted, not just hidden");
  });

  test("re-setting a key restarts its ttl and replaces the value", (t) => {
    const clock = fakeClock(t);
    const c = new TtlCache<string>(1000, 10);
    c.set("a", "old");
    clock.now += 800;
    c.set("a", "new");
    clock.now += 800;
    assert.equal(c.get("a"), "new");
  });

  test("at max size the oldest entry is evicted", () => {
    const c = new TtlCache<number>(60_000, 3);
    c.set("a", 1);
    c.set("b", 2);
    c.set("c", 3);
    c.set("d", 4);
    assert.equal(c.get("a"), undefined, "oldest evicted");
    assert.equal(c.get("b"), 2);
    assert.equal(c.get("c"), 3);
    assert.equal(c.get("d"), 4);
    c.set("e", 5);
    assert.equal(c.get("b"), undefined);
    assert.equal(c.get("e"), 5);
  });

  test("size never grows past max", () => {
    const c = new TtlCache<number>(60_000, 50);
    for (let i = 0; i < 1000; i++) c.set(`k${i}`, i);
    assert.equal((c as any).map.size, 50);
    assert.equal(c.get("k999"), 999);
    assert.equal(c.get("k949"), undefined);
    assert.equal(c.get("k950"), 950);
  });

  test("updating an existing key at max size does not evict another key", () => {
    const c = new TtlCache<number>(60_000, 2);
    c.set("a", 1);
    c.set("b", 2);
    c.set("b", 3);
    assert.equal(c.get("a"), 1);
    assert.equal(c.get("b"), 3);
  });
});

// ---------------------------------------------------------------- mapLimit

describe("mapLimit", () => {
  test("results keep input order even when later items finish first", async () => {
    const items = [50, 10, 30, 0, 20, 5];
    const out = await mapLimit(items, 3, async (ms) => {
      await sleep(ms);
      return `done-${ms}`;
    });
    assert.deepEqual(
      out,
      items.map((ms) => `done-${ms}`),
    );
  });

  test("concurrency never exceeds the limit, and the limit is actually used", async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    const out = await mapLimit(
      Array.from({ length: 20 }, (_, i) => i),
      4,
      async (i) => {
        active++;
        peak = Math.max(peak, active);
        seen.push(i);
        await sleep(1 + (i % 3) * 3);
        active--;
        return i * 2;
      },
    );
    assert.ok(peak <= 4, `peak ${peak} > limit 4`);
    assert.equal(peak, 4, "runs in parallel up to the limit");
    assert.deepEqual(
      seen.sort((a, b) => a - b),
      Array.from({ length: 20 }, (_, i) => i),
      "each item processed exactly once",
    );
    assert.deepEqual(
      out,
      Array.from({ length: 20 }, (_, i) => i * 2),
    );
  });

  test("limit 1 is strictly sequential", async () => {
    const log: string[] = [];
    await mapLimit([1, 2, 3], 1, async (i) => {
      log.push(`start ${i}`);
      await sleep(1);
      log.push(`end ${i}`);
    });
    assert.deepEqual(log, ["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
  });

  test("limit larger than the input works", async () => {
    assert.deepEqual(await mapLimit([1, 2], 10, async (x) => x + 1), [2, 3]);
  });

  test("empty input -> [] and fn is never called", async () => {
    let calls = 0;
    const out = await mapLimit([], 4, async () => {
      calls++;
    });
    assert.deepEqual(out, []);
    assert.equal(calls, 0);
  });

  test("a rejection from fn rejects the whole call", async () => {
    await assert.rejects(
      mapLimit([1, 2, 3], 2, async (x) => {
        if (x === 2) throw new Error("boom");
        return x;
      }),
      /boom/,
    );
  });
});

// ---------------------------------------------------------------- RateLimiter

describe("RateLimiter", () => {
  test("allows `limit` hits per key per window, then blocks", (t) => {
    fakeClock(t);
    const rl = new RateLimiter(3, 60_000);
    assert.deepEqual([rl.allow("ip1"), rl.allow("ip1"), rl.allow("ip1"), rl.allow("ip1"), rl.allow("ip1")], [true, true, true, false, false]);
  });

  test("keys are independent", (t) => {
    fakeClock(t);
    const rl = new RateLimiter(1, 60_000);
    assert.equal(rl.allow("a"), true);
    assert.equal(rl.allow("a"), false);
    assert.equal(rl.allow("b"), true);
    assert.equal(rl.allow(""), true, "empty key is just another key");
  });

  test("a new window starts after windowMs (fake clock)", (t) => {
    const clock = fakeClock(t);
    const rl = new RateLimiter(2, 1000);
    rl.allow("a");
    rl.allow("a");
    assert.equal(rl.allow("a"), false);
    clock.now += 1000;
    assert.equal(rl.allow("a"), false, "window still open exactly at its end");
    clock.now += 1;
    assert.equal(rl.allow("a"), true, "new window");
    assert.equal(rl.allow("a"), true);
    assert.equal(rl.allow("a"), false);
  });

  test("blocked hits don't extend the window", (t) => {
    const clock = fakeClock(t);
    const rl = new RateLimiter(1, 1000);
    rl.allow("a");
    for (let i = 0; i < 10; i++) {
      clock.now += 90;
      assert.equal(rl.allow("a"), false);
    }
    clock.now += 200; // 1100 ms after the first hit
    assert.equal(rl.allow("a"), true);
  });

  test("window reset with real time (tiny window)", async () => {
    const rl = new RateLimiter(1, 20);
    assert.equal(rl.allow("x"), true);
    assert.equal(rl.allow("x"), false);
    await sleep(40);
    assert.equal(rl.allow("x"), true);
  });

  test("no sweep while there are at most 10k keys", (t) => {
    const clock = fakeClock(t);
    const rl = new RateLimiter(1, 1000);
    for (let i = 0; i < 10_000; i++) rl.allow(`old${i}`);
    clock.now += 5000;
    rl.allow("old0"); // re-opens an existing key: size stays 10 000
    assert.equal((rl as any).hits.size, 10_000);
  });

  test("past 10k keys, only expired windows are dropped; active (blocked) keys stay blocked", (t) => {
    const clock = fakeClock(t);
    const rl = new RateLimiter(1, 1000);
    for (let i = 0; i < 10_001; i++) rl.allow(`old${i}`);
    assert.equal((rl as any).hits.size, 10_001, "nothing expired yet, nothing dropped");

    clock.now += 500;
    assert.equal(rl.allow("active"), true);
    assert.equal(rl.allow("active"), false);

    clock.now += 600; // old windows expired, "active" still has 400 ms left
    assert.equal(rl.allow("newcomer"), true); // triggers the sweep
    const hits: Map<string, unknown> = (rl as any).hits;
    assert.deepEqual([...hits.keys()].sort(), ["active", "newcomer"]);
    assert.equal(rl.allow("active"), false, "sweep must not reset an active window");
    assert.equal(rl.allow("newcomer"), false);
  });

  test("sweeps are throttled to once per windowMs/10", (t) => {
    const clock = fakeClock(t);
    const start = clock.now;
    const rl = new RateLimiter(1, 1000);
    const size = () => (rl as any).hits.size;
    for (let i = 0; i < 10_001; i++) rl.allow(`a${i}`); // sweep at start: nothing expired
    clock.now = start + 999;
    rl.allow("b"); // sweep again (999 ms later): a* still alive
    assert.equal(size(), 10_002);
    clock.now = start + 1050; // a* expired now, but the last sweep was only 51 ms ago
    rl.allow("c");
    assert.equal(size(), 10_003, "throttled: no sweep within windowMs/10");
    clock.now = start + 1100; // 101 ms after the last sweep
    rl.allow("d");
    assert.equal(size(), 3, "expired a* dropped, b/c/d kept");
  });
});

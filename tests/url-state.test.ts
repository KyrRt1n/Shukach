/**
 * URL <-> state (shareable links) and the localStorage store.
 * storage.ts reads `location` / `localStorage` at call time, so they are stubbed on globalThis here.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { DEFAULT_FILTERS, type Filters } from "../web/src/lib/filters.ts";
import { DEFAULT_SCOPE, fromUrl, store, toUrl, type Scope } from "../web/src/lib/storage.ts";

// ---- global stubs ----

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function setLocation(search: string, pathname = "/") {
  setGlobal("location", { search, pathname });
}

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, String(v));
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

/** Safari private mode / disabled cookies: every access throws */
const throwingStorage = {
  getItem(): string | null {
    throw new Error("SecurityError: storage disabled");
  },
  setItem(): void {
    throw new Error("QuotaExceededError");
  },
  removeItem(): void {
    throw new Error("SecurityError: storage disabled");
  },
};

let mem: MemoryStorage;
beforeEach(() => {
  mem = new MemoryStorage();
  setGlobal("localStorage", mem);
  setLocation("");
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
  Reflect.deleteProperty(globalThis, "location");
});

const decodeF = (url: string) => {
  const f = new URLSearchParams(url.replace(/^\?/, "")).get("f");
  assert.ok(f, `no f param in ${url}`);
  return JSON.parse(Buffer.from(f, "base64url").toString("utf8")) as unknown;
};
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");

/** put a URL into location and read it back */
const roundTrip = (scope: Scope, filters: Filters) => {
  setLocation(toUrl(scope, filters));
  return fromUrl();
};

// ---- toUrl / fromUrl ----

describe("toUrl", () => {
  test("default scope and filters give a clean URL (just the path)", () => {
    setLocation("?q=old", "/app/");
    assert.equal(toUrl(DEFAULT_SCOPE, DEFAULT_FILTERS), "/app/");
    assert.equal(
      toUrl({ ...DEFAULT_SCOPE, sources: ["olx"] }, { ...DEFAULT_FILTERS, presets: [...DEFAULT_FILTERS.presets] }),
      "/app/",
      "equal values, new objects",
    );
  });

  test("only the query: no f / src / pages params", () => {
    assert.equal(toUrl({ ...DEFAULT_SCOPE, q: "iphone 13" }, DEFAULT_FILTERS), "?q=iphone+13");
  });

  test("only changed filters are encoded in f", () => {
    const url = toUrl(DEFAULT_SCOPE, { ...DEFAULT_FILTERS, sort: "newest", exclude: ["розбитий"], priceMax: 20000 });
    const p = new URLSearchParams(url.slice(1));
    assert.deepEqual([...p.keys()], ["f"]);
    assert.deepEqual(decodeF(url), { exclude: ["розбитий"], priceMax: 20000, sort: "newest" });
  });

  test("a filter switched to its default is not encoded", () => {
    const url = toUrl({ ...DEFAULT_SCOPE, q: "x" }, { ...DEFAULT_FILTERS, dedupe: true, strictTitle: true });
    assert.equal(url, "?q=x");
  });

  test("scope params: src only when not just olx, pages only when not default", () => {
    const url = toUrl({ q: "", sources: ["olx", "monomarket"], pages: 3, region: "kiev", category: "elektronika/telefony" }, DEFAULT_FILTERS);
    const p = new URLSearchParams(url.slice(1));
    assert.equal(p.get("src"), "olx,monomarket");
    assert.equal(p.get("pages"), "3");
    assert.equal(p.get("region"), "kiev");
    assert.equal(p.get("cat"), "elektronika/telefony");
    assert.equal(p.has("q"), false);
    assert.equal(new URLSearchParams(toUrl({ ...DEFAULT_SCOPE, pages: 5 }, DEFAULT_FILTERS).slice(1)).has("pages"), false);
  });

  test("the URL is plain ASCII (Cyrillic percent-encoded, f is base64url without + / =)", () => {
    const url = toUrl({ ...DEFAULT_SCOPE, q: "Памʼять 2х16" }, { ...DEFAULT_FILTERS, cities: ["Київ"], exclude: ["???", "a+b/c="] });
    assert.match(url, /^\?[\x21-\x7e]+$/);
    const f = new URLSearchParams(url.slice(1)).get("f")!;
    assert.match(f, /^[A-Za-z0-9_-]+$/);
  });
});

describe("fromUrl", () => {
  test("empty search gives the defaults (fresh copies)", () => {
    setLocation("");
    const { scope, filters } = fromUrl();
    assert.deepEqual(scope, DEFAULT_SCOPE);
    assert.deepEqual(filters, DEFAULT_FILTERS);
    assert.notEqual(filters, DEFAULT_FILTERS);
    assert.notEqual(scope.sources, DEFAULT_SCOPE.sources);
  });

  test("round trip: Cyrillic query, every scope field and many filters", () => {
    const scope: Scope = {
      q: "Памʼять 2х16 3600 — Київ",
      sources: ["olx", "monomarket"],
      pages: 3,
      region: "kiev",
      category: "elektronika/kompyutery",
    };
    const filters: Filters = {
      ...DEFAULT_FILTERS,
      strictTitle: false,
      include: ["гарантія"],
      exclude: ["розбитий", "icloud", "блок живлення"],
      presets: ["parts", "exchange"],
      excludeInDescription: true,
      priceMin: 1000,
      priceMax: 25000.5,
      seller: "private",
      condition: "used",
      categories: ["c1", "c2"],
      cities: ["Київ", "Львів", "Івано-Франківськ"],
      maxAgeDays: 7,
      deliveryOnly: true,
      dedupe: false,
      sort: "price_asc",
    };
    assert.deepEqual(roundTrip(scope, filters), { scope, filters });
  });

  test("round trip: defaults and a query only", () => {
    const scope = { ...DEFAULT_SCOPE, q: "iphone 13 128" };
    assert.deepEqual(roundTrip(scope, DEFAULT_FILTERS), { scope, filters: DEFAULT_FILTERS });
    assert.deepEqual(roundTrip(DEFAULT_SCOPE, DEFAULT_FILTERS), { scope: DEFAULT_SCOPE, filters: DEFAULT_FILTERS });
  });

  test("round trip: an emptied preset list survives (differs from the default)", () => {
    const filters = { ...DEFAULT_FILTERS, presets: [] };
    assert.deepEqual(roundTrip(DEFAULT_SCOPE, filters).filters, filters);
  });

  test("src: unknown sources are dropped, nothing valid falls back to olx", () => {
    const src = (s: string) => {
      setLocation(s);
      return fromUrl().scope.sources;
    };
    assert.deepEqual(src("?src=monomarket"), ["monomarket"]);
    assert.deepEqual(src("?src=ebay,monomarket"), ["monomarket"]);
    assert.deepEqual(src("?src=olx,monomarket"), ["olx", "monomarket"]);
    assert.deepEqual(src("?src=ebay"), ["olx"]);
    assert.deepEqual(src("?src="), ["olx"]);
    assert.deepEqual(src("?src=,,"), ["olx"]);
    assert.deepEqual(src("?src=OLX"), ["olx"], "case-sensitive: OLX is unknown, falls back to olx");
  });

  test("pages: clamped to 1..10, junk gives the default", () => {
    const cases: [string, number][] = [
      ["?pages=3", 3],
      ["?pages=1", 1],
      ["?pages=10", 10],
      ["?pages=11", 10],
      ["?pages=999999", 10],
      ["?pages=3.7", 3],
      ["?pages=0", 5],
      ["?pages=-3", 5],
      ["?pages=abc", 5],
      ["?pages=", 5],
      ["?pages=Infinity", 5],
      ["", 5],
    ];
    for (const [search, want] of cases) {
      setLocation(search);
      assert.equal(fromUrl().scope.pages, want, `pages from ${JSON.stringify(search)}`);
    }
  });

  test("q is capped at 120 characters; region / cat are read as-is", () => {
    setLocation(`?q=${"я".repeat(300)}&region=ko&cat=elektronika%2Ftelefony`);
    const { scope } = fromUrl();
    assert.equal(scope.q.length, 120);
    assert.equal(scope.region, "ko");
    assert.equal(scope.category, "elektronika/telefony");
  });

  test("broken f is ignored, the rest of the link still works", () => {
    const broken = ["%%%", "!!!!", "a", b64url("not json"), b64url("[1,2,3]"), b64url("null"), b64url('"str"'), b64url("{")];
    for (const f of broken) {
      setLocation(`?q=iphone&f=${encodeURIComponent(f)}&pages=2`);
      let res!: ReturnType<typeof fromUrl>;
      assert.doesNotThrow(() => (res = fromUrl()), `f=${f} threw`);
      assert.deepEqual(res.filters, DEFAULT_FILTERS, `f=${f}`);
      assert.equal(res.scope.q, "iphone");
      assert.equal(res.scope.pages, 2);
    }
  });

  test("f with wrong field types is sanitized field by field", () => {
    setLocation(`?f=${b64url(JSON.stringify({ include: "x", sort: "newest", priceMin: "100", cities: ["Київ", 5], evil: 1 }))}`);
    const { filters } = fromUrl();
    assert.deepEqual(filters, { ...DEFAULT_FILTERS, sort: "newest", cities: ["Київ"] });
  });

  test("f also decodes standard base64 (+ / and padding)", () => {
    const json = JSON.stringify({ exclude: ["???>>>"] });
    const std = Buffer.from(json, "utf8").toString("base64");
    setLocation(`?f=${encodeURIComponent(std)}`);
    assert.deepEqual(fromUrl().filters.exclude, ["???>>>"]);
  });
});

// ---- store ----

describe("store: recent searches", () => {
  test("empty storage: no recent searches", () => {
    assert.deepEqual(store.recent(), []);
  });

  test("addRecent: newest first, trimmed, persisted", () => {
    store.addRecent("iphone 13", "?q=iphone+13");
    const list = store.addRecent("  samsung s21 ", "?q=samsung");
    assert.deepEqual(
      list.map((r) => r.q),
      ["samsung s21", "iphone 13"],
    );
    assert.deepEqual(store.recent(), list, "what is returned is what is stored");
    assert.equal(list[0].url, "?q=samsung");
    assert.equal(typeof list[0].at, "number");
    assert.ok(Math.abs(list[0].at - Date.now()) < 5000);
  });

  test("addRecent: dedupes case-insensitively, keeping the newest spelling and url", () => {
    store.addRecent("iPhone 13", "u1");
    store.addRecent("Samsung", "u2");
    const list = store.addRecent(" IPHONE 13 ", "u3");
    assert.deepEqual(
      list.map((r) => [r.q, r.url]),
      [
        ["IPHONE 13", "u3"],
        ["Samsung", "u2"],
      ],
    );
  });

  test("addRecent: capped at 12, oldest dropped", () => {
    for (let i = 0; i < 15; i++) store.addRecent(`q${i}`, `u${i}`);
    const list = store.recent();
    assert.equal(list.length, 12);
    assert.deepEqual(
      list.map((r) => r.q),
      Array.from({ length: 12 }, (_, i) => `q${14 - i}`),
    );
  });

  test("removeRecent: removes the exact entry and persists", () => {
    store.addRecent("a", "u1");
    store.addRecent("b", "u2");
    assert.deepEqual(
      store.removeRecent("a").map((r) => r.q),
      ["b"],
    );
    assert.deepEqual(
      store.recent().map((r) => r.q),
      ["b"],
    );
    assert.deepEqual(
      store.removeRecent("missing").map((r) => r.q),
      ["b"],
    );
  });

  test("recent: corrupted JSON or wrong shapes fall back to [] / drop bad entries", () => {
    for (const raw of ["{", "null", '"x"', "42", '{"q":"x","url":"u","at":1}']) {
      mem.data.set("shukach.recent", raw);
      assert.deepEqual(store.recent(), [], `raw ${raw}`);
    }
    const good = { q: "ok", url: "?q=ok", at: 1 };
    mem.data.set(
      "shukach.recent",
      JSON.stringify([
        good,
        null,
        "x",
        { q: 1, url: "u", at: 1 },
        { q: "a", url: "u" },
        { q: "a", url: 5, at: 1 },
        { q: "a", url: "u", at: "1" },
        good,
      ]),
    );
    assert.deepEqual(store.recent(), [good, good]);
    // JSON can't hold Infinity, but a non-finite number must still be rejected if it gets there
    mem.data.set("shukach.recent", '[{"q":"a","url":"u","at":1e999}]');
    assert.deepEqual(store.recent(), []);
  });

  test("addRecent on top of corrupted storage starts a clean list", () => {
    mem.data.set("shukach.recent", "{oops");
    assert.deepEqual(
      store.addRecent("x", "u").map((r) => r.q),
      ["x"],
    );
    assert.ok(Array.isArray(JSON.parse(mem.data.get("shukach.recent")!)));
  });
});

describe("store: hidden ids, blocked sellers", () => {
  test("hiddenIds round trip", () => {
    store.setHiddenIds(new Set(["a", "b"]));
    assert.deepEqual([...store.hiddenIds()], ["a", "b"]);
  });

  test("setHiddenIds keeps only the last 3000 ids", () => {
    store.setHiddenIds(new Set(Array.from({ length: 3500 }, (_, i) => `id${i}`)));
    const ids = store.hiddenIds();
    assert.equal(ids.size, 3000);
    assert.ok(!ids.has("id0") && !ids.has("id499"), "the oldest ids are dropped");
    assert.ok(ids.has("id500") && ids.has("id3499"), "the newest ids are kept");
  });

  test("hiddenIds: corrupted / wrong shapes give an empty set, non-strings dropped", () => {
    for (const raw of ["{", "null", '{"a":1}', '"abc"', "7"]) {
      mem.data.set("shukach.hidden", raw);
      assert.deepEqual([...store.hiddenIds()], [], `raw ${raw}`);
    }
    mem.data.set("shukach.hidden", JSON.stringify(["a", 1, null, "b", { x: 1 }]));
    assert.deepEqual([...store.hiddenIds()], ["a", "b"]);
  });

  test("blocked sellers round trip", () => {
    store.setBlocked({ s1: "Магазин Техно", s2: "Петро" });
    assert.deepEqual(store.blocked(), { s1: "Магазин Техно", s2: "Петро" });
  });

  test("blocked: corrupted / wrong shapes give {}, non-string values dropped", () => {
    for (const raw of ["{", "null", '["a","b"]', '"x"', "1"]) {
      mem.data.set("shukach.blocked", raw);
      assert.deepEqual(store.blocked(), {}, `raw ${raw}`);
    }
    mem.data.set("shukach.blocked", JSON.stringify({ a: "Anna", b: 1, c: null, d: { x: 1 } }));
    assert.deepEqual(store.blocked(), { a: "Anna" });
  });
});

describe("store: blocked / missing storage never throws", () => {
  const exercise = () => {
    assert.deepEqual(store.recent(), []);
    const added = store.addRecent(" x ", "u");
    assert.deepEqual(
      added.map((r) => r.q),
      ["x"],
      "addRecent still returns the new list",
    );
    assert.deepEqual(store.removeRecent("x"), []);
    assert.deepEqual([...store.hiddenIds()], []);
    store.setHiddenIds(new Set(["a"]));
    assert.deepEqual(store.blocked(), {});
    store.setBlocked({ a: "b" });
  };

  test("storage whose every method throws (private mode)", () => {
    setGlobal("localStorage", throwingStorage);
    assert.doesNotThrow(exercise);
  });

  test("no localStorage global at all", () => {
    Reflect.deleteProperty(globalThis, "localStorage");
    assert.equal("localStorage" in globalThis, false);
    assert.doesNotThrow(exercise);
  });

  test("quota exceeded on write: reads keep working, writes are dropped silently", () => {
    store.addRecent("kept", "u");
    mem.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    let list: ReturnType<typeof store.addRecent> = [];
    assert.doesNotThrow(() => (list = store.addRecent("lost", "u")));
    assert.deepEqual(
      list.map((r) => r.q),
      ["lost", "kept"],
    );
    assert.deepEqual(
      store.recent().map((r) => r.q),
      ["kept"],
    );
  });
});

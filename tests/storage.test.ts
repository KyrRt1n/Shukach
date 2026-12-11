import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_FILTERS, applyFilters } from "../web/src/lib/filters.ts";
import { sanitizeFilters } from "../web/src/lib/storage.ts";

const lists = { hiddenIds: new Set<string>(), blockedSellers: new Set<string>() };

test("sanitizeFilters: non-objects give the defaults", () => {
  for (const raw of [null, undefined, 42, "x", [1, 2], true]) {
    assert.deepEqual(sanitizeFilters(raw), DEFAULT_FILTERS);
  }
});

test("sanitizeFilters: wrong types are dropped", () => {
  const f = sanitizeFilters({
    include: "x",
    exclude: { a: 1 },
    presets: null,
    categories: 5,
    cities: "Київ",
    strictTitle: "false",
    dedupe: 0,
    priceMin: "100",
    priceMax: -5,
    maxAgeDays: Infinity,
    seller: 1,
  });
  assert.deepEqual(f, DEFAULT_FILTERS);
});

test("sanitizeFilters: the reported crash link no longer breaks applyFilters", () => {
  const f = sanitizeFilters({ include: "x" });
  assert.deepEqual(f.include, []);
  assert.doesNotThrow(() => applyFilters([], f, "iphone", lists));
});

test("sanitizeFilters: good values are kept", () => {
  const good = {
    strictTitle: false,
    include: ["128"],
    exclude: ["розбитий", "icloud"],
    presets: ["parts"],
    excludeInDescription: true,
    priceMin: 1000,
    priceMax: 25000.5,
    seller: "private",
    condition: "used",
    categories: ["c1"],
    cities: ["Київ", "Львів"],
    maxAgeDays: 7,
    deliveryOnly: true,
    dedupe: false,
    sort: "price_asc",
  } as const;
  assert.deepEqual(sanitizeFilters(good), good);
  assert.equal(sanitizeFilters({ priceMin: 500, priceMax: null }).priceMax, null);
  assert.equal(sanitizeFilters({ priceMin: 0 }).priceMin, 0);
});

test("sanitizeFilters: bad enum values are ignored", () => {
  const f = sanitizeFilters({ seller: "everyone", condition: "broken", sort: "random" });
  assert.equal(f.seller, DEFAULT_FILTERS.seller);
  assert.equal(f.condition, DEFAULT_FILTERS.condition);
  assert.equal(f.sort, DEFAULT_FILTERS.sort);
});

test("sanitizeFilters: unknown keys are dropped", () => {
  const f = sanitizeFilters({ evil: true, __proto__: { include: "x" }, sort: "newest" }) as unknown as Record<string, unknown>;
  assert.equal("evil" in f, false);
  assert.deepEqual(Object.keys(f).sort(), Object.keys(DEFAULT_FILTERS).sort());
  assert.equal(f.sort, "newest");
  assert.deepEqual(f.include, []);
});

test("sanitizeFilters: non-string items are filtered and lists are capped", () => {
  const f = sanitizeFilters({
    exclude: ["ok", 1, null, { a: 1 }, "так"],
    include: Array.from({ length: 500 }, (_, i) => `w${i}`),
    cities: ["x".repeat(1000)],
  });
  assert.deepEqual(f.exclude, ["ok", "так"]);
  assert.equal(f.include.length, 100);
  assert.equal(f.cities[0].length, 100);
});

test("sanitizeFilters: empty object gives a fresh copy of the defaults", () => {
  const f = sanitizeFilters({});
  assert.deepEqual(f, DEFAULT_FILTERS);
  assert.notEqual(f, DEFAULT_FILTERS);
});

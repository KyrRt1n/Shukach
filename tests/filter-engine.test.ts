/**
 * applyFilters on small hand-built listings: one test per rule of the sieve,
 * plus facets, price stats and sorting. The real-data checks live in filters.test.ts.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Category, Listing } from "../shared/types.ts";
import { DEFAULT_FILTERS, REASON_LABEL, applyFilters, reasonLabel, type FilterResult, type Filters, type UserLists } from "../web/src/lib/filters.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-15T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * DAY).toISOString();

let seq = 0;
function mk(overrides: Partial<Listing> = {}): Listing {
  seq++;
  return {
    id: `l${seq}`,
    source: "olx",
    title: "iPhone 13 128GB",
    description: "",
    price: 10000,
    currency: "UAH",
    negotiable: false,
    exchange: false,
    free: false,
    url: "",
    image: null,
    city: null,
    region: null,
    isBusiness: false,
    isPromoted: false,
    condition: null,
    createdAt: null,
    refreshedAt: null,
    sellerId: null,
    sellerName: null,
    delivery: false,
    params: [],
    category: null,
    ...overrides,
  };
}

const noLists = (): UserLists => ({ hiddenIds: new Set(), blockedSellers: new Set() });

function run(items: Listing[], f: Partial<Filters> = {}, query = "iphone 13", lists: UserLists = noLists(), now = NOW): FilterResult {
  const res = applyFilters(items, { ...DEFAULT_FILTERS, ...f }, query, lists, now);
  // invariant: every listing ends up exactly once, either visible or hidden with ONE reason
  assert.equal(res.visible.length + res.hidden.length, items.length, "each listing must be either visible or hidden exactly once");
  for (const it of items) {
    const times = res.visible.filter((v) => v === it).length + res.hidden.filter((h) => h.item === it).length;
    assert.equal(times, 1, `"${it.title}" (${it.id}) appears ${times} times in the result`);
  }
  return res;
}

/** "visible" or the recorded reason of a listing */
function why(res: FilterResult, it: Listing): string {
  if (res.visible.includes(it)) return "visible";
  const h = res.hidden.find((x) => x.item === it);
  assert.ok(h, `"${it.title}" is neither visible nor hidden`);
  return h.reason;
}
const termOf = (res: FilterResult, it: Listing) => res.hidden.find((x) => x.item === it)?.term;

/** run one listing, return its reason */
const one = (it: Listing, f: Partial<Filters> = {}, query = "iphone 13", lists: UserLists = noLists()) => {
  const res = run([it], f, query, lists);
  return { reason: why(res, it), term: termOf(res, it), res };
};

const cat = (id: string, name = `Cat ${id}`, parent: string | null = null, path: string | null = null): Category => ({ id, name, parent, path });

describe("applyFilters: basics", () => {
  test("empty input gives an empty, well-formed result", () => {
    const res = run([]);
    assert.deepEqual(res.visible, []);
    assert.deepEqual(res.hidden, []);
    assert.deepEqual(res.reasons, []);
    assert.deepEqual(res.categories, []);
    assert.deepEqual(res.cities, []);
    assert.deepEqual(res.price, { median: null, min: null, max: null, bins: [], lo: 0, hi: 0 });
  });

  test("a clean listing that matches the query is visible", () => {
    assert.equal(one(mk()).reason, "visible");
  });

  test("the input array is not reordered or mutated", () => {
    const items = [mk({ price: 300 }), mk({ price: 100, title: "iPhone 13 Pro" }), mk({ price: 200, title: "iPhone 13 mini" })];
    const copy = [...items];
    const res = run(items, { sort: "price_asc" });
    assert.deepEqual(items, copy);
    assert.notEqual(res.visible, items);
  });

  test("unknown preset ids are ignored, not a crash", () => {
    assert.equal(one(mk(), { presets: ["nope", "accessories"] }).reason, "visible");
  });
});

describe("applyFilters: every reason", () => {
  test("hidden: manually hidden ids", () => {
    const it = mk();
    const lists = noLists();
    lists.hiddenIds.add(it.id);
    assert.equal(one(it, {}, "iphone 13", lists).reason, "hidden");
  });

  test("blocked: blocked sellers; listings without sellerId are never blocked", () => {
    const lists = noLists();
    lists.blockedSellers.add("bad");
    lists.blockedSellers.add("");
    const bad = mk({ sellerId: "bad" });
    const good = mk({ sellerId: "good", title: "iPhone 13 Pro" });
    const anon = mk({ sellerId: null, title: "iPhone 13 mini" });
    const res = run([bad, good, anon], {}, "iphone 13", lists);
    assert.equal(why(res, bad), "blocked");
    assert.equal(why(res, good), "visible");
    assert.equal(why(res, anon), "visible");
  });

  test("title: a query word missing from the title, with the missing term recorded", () => {
    const r = one(mk({ title: "iPhone 12 128GB" }));
    assert.equal(r.reason, "title");
    assert.equal(r.term, "13");
    const r2 = one(mk({ title: "Samsung 13" }));
    assert.equal(r2.reason, "title");
    assert.equal(r2.term, "iphone", "the first missing query term is recorded");
  });

  test('title: numbers do not continue ("13" is not "130")', () => {
    assert.equal(one(mk({ title: "iPhone 130" })).reason, "title");
    assert.equal(one(mk({ title: "iPhone 13pro" })).reason, "visible");
  });

  test("title: structured params count as title", () => {
    const params = [{ name: "Вбудована памʼять", value: "128 ГБ" }];
    assert.equal(one(mk({ title: "iPhone 13 neverlock", params }), {}, "iphone 13 128").reason, "visible");
    const r = one(mk({ title: "iPhone 13 neverlock" }), {}, "iphone 13 128");
    assert.equal(r.reason, "title");
    assert.equal(r.term, "128");
  });

  test("title: the description does NOT count as title", () => {
    assert.equal(one(mk({ title: "Телефон Apple", description: "iPhone 13" })).reason, "title");
  });

  test("title: an empty / 1-letter query does not require anything", () => {
    assert.equal(one(mk({ title: "Samsung" }), {}, "").reason, "visible");
    assert.equal(one(mk({ title: "Samsung" }), {}, "a").reason, "visible");
  });

  test("strictTitle off lets non-matching titles through", () => {
    assert.equal(one(mk({ title: "Samsung Galaxy S21" }), { strictTitle: false }).reason, "visible");
  });

  test("spec: the query kit is mentioned but the listing's main (first) kit differs", () => {
    const q = "32gb 2x16 3600";
    const r = one(mk({ title: "DDR5 1x32 3600 обмін на 2x16" }), {}, q);
    assert.equal(r.reason, "spec");
    assert.equal(r.term, "1x32");
    assert.equal(one(mk({ title: "Kingston Fury 2x16 3600" }), {}, q).reason, "visible");
    assert.equal(one(mk({ title: "Kingston Fury 16gb*2шт 3600" }), {}, q).reason, "visible", "kit spellings are unified before the spec check");
  });

  test("spec: not checked when the query has no kit, or strictTitle is off", () => {
    assert.equal(one(mk({ title: "DDR5 1x32 3600 обмін на 2x16" }), {}, "ddr5 3600").reason, "visible");
    assert.equal(one(mk({ title: "DDR5 1x32 3600 обмін на 2x16" }), { strictTitle: false }, "32gb 2x16 3600").reason, "visible");
  });

  test("include: required words are searched in title AND description", () => {
    assert.equal(one(mk({ title: "iPhone 13 neverlock" }), { include: ["neverlock"] }).reason, "visible");
    assert.equal(one(mk({ description: "Neverlock, батарея 90%" }), { include: ["neverlock"] }).reason, "visible");
    const r = one(mk({ description: "батарея 90%" }), { include: ["батарея", "neverlock", "гарантія"] });
    assert.equal(r.reason, "include");
    assert.equal(r.term, "neverlock", "the first missing include term is recorded");
  });

  test("preset: each junk preset catches its own words", () => {
    const all: Partial<Filters> = { presets: ["accessories", "parts", "buying", "exchange", "services", "copies"] };
    const cases: [string, string, string][] = [
      ["Чохол для iPhone 13", "preset:accessories", "чохол"],
      ["iPhone 13 на запчастини", "preset:parts", "запчаст"],
      ["Куплю iPhone 13", "preset:buying", "куплю"],
      ["iPhone 13 обмін на Samsung", "preset:exchange", "обмін"],
      ["Ремонт iPhone 13", "preset:services", "ремонт"],
      ["iPhone 13 копія", "preset:copies", "копія"],
    ];
    for (const [title, reason, term] of cases) {
      const r = one(mk({ title }), all);
      assert.equal(r.reason, reason, `"${title}" should be ${reason}`);
      assert.equal(r.term, term, `"${title}" should record term ${term}`);
    }
  });

  test("preset: a preset that is switched off catches nothing", () => {
    assert.equal(one(mk({ title: "Куплю iPhone 13" }), { presets: ["parts"] }).reason, "visible");
    assert.equal(one(mk({ title: "iPhone 13 обмін" })).reason, "visible", "exchange is not a default preset");
  });

  test("preset: the order of f.presets decides which preset is reported", () => {
    const it = () => mk({ title: "Куплю розбитий iPhone 13" });
    assert.equal(one(it(), { presets: ["parts", "buying"] }).reason, "preset:parts");
    assert.equal(one(it(), { presets: ["buying", "parts"] }).reason, "preset:buying");
  });

  test("preset:exchange also fires on the OLX exchange flag (without the word in the title)", () => {
    const r = one(mk({ exchange: true }), { presets: ["exchange"] });
    assert.equal(r.reason, "preset:exchange");
    assert.equal(r.term, "обмін");
    assert.equal(one(mk({ exchange: true })).reason, "visible", "flag ignored when the preset is off");
  });

  test("preset: non-subject presets read the description only with excludeInDescription", () => {
    const it = () => mk({ description: "Екран розбитий, на запчастини" });
    assert.equal(one(it()).reason, "visible");
    assert.equal(one(it(), { excludeInDescription: true }).reason, "preset:parts");
  });

  test("preset: accessories (subject) only ever look at the title", () => {
    const it = mk({ description: "Чохол і скло в комплекті" });
    assert.equal(one(it, { excludeInDescription: true }).reason, "visible");
  });

  test("preset: a preset word that is in the query is not junk", () => {
    assert.equal(one(mk({ title: "Чохол iPhone 13" }), {}, "чохол iphone").reason, "visible");
    assert.equal(one(mk({ title: "Ремонт iPhone 13" }), {}, "ремонт iphone").reason, "visible");
    assert.equal(one(mk({ title: "Скло iPhone 13" }), {}, "скло iphone").reason, "visible");
    // but other presets still apply
    assert.equal(one(mk({ title: "Куплю чохол iPhone 13" }), {}, "чохол iphone").reason, "preset:buying");
  });

  test("exclude: own stop words, title only by default", () => {
    const r = one(mk({ title: "iPhone 13 Neverlock" }), { exclude: ["xxx", "neverlock"] });
    assert.equal(r.reason, "exclude");
    assert.equal(r.term, "neverlock");
    assert.equal(one(mk({ description: "neverlock" }), { exclude: ["neverlock"] }).reason, "visible");
    assert.equal(one(mk({ description: "neverlock" }), { exclude: ["neverlock"], excludeInDescription: true }).reason, "exclude");
  });

  test("seller: private / business", () => {
    assert.equal(one(mk({ isBusiness: true }), { seller: "private" }).reason, "seller");
    assert.equal(one(mk({ isBusiness: false }), { seller: "private" }).reason, "visible");
    assert.equal(one(mk({ isBusiness: false }), { seller: "business" }).reason, "seller");
    assert.equal(one(mk({ isBusiness: true }), { seller: "business" }).reason, "visible");
    assert.equal(one(mk({ isBusiness: true }), { seller: "all" }).reason, "visible");
  });

  test("condition: mismatch hides, unknown (null) condition passes", () => {
    assert.equal(one(mk({ condition: "used" }), { condition: "new" }).reason, "condition");
    assert.equal(one(mk({ condition: "new" }), { condition: "used" }).reason, "condition");
    assert.equal(one(mk({ condition: "new" }), { condition: "new" }).reason, "visible");
    assert.equal(one(mk({ condition: null }), { condition: "new" }).reason, "visible");
    assert.equal(one(mk({ condition: "used" }), { condition: "any" }).reason, "visible");
  });

  test("age: older than maxAgeDays hides; missing createdAt passes; 0 = any age", () => {
    assert.equal(one(mk({ createdAt: daysAgo(10) }), { maxAgeDays: 7 }).reason, "age");
    assert.equal(one(mk({ createdAt: daysAgo(6.9) }), { maxAgeDays: 7 }).reason, "visible");
    assert.equal(one(mk({ createdAt: null }), { maxAgeDays: 7 }).reason, "visible");
    assert.equal(one(mk({ createdAt: "not a date" }), { maxAgeDays: 7 }).reason, "visible");
    assert.equal(one(mk({ createdAt: daysAgo(400) }), { maxAgeDays: 0 }).reason, "visible");
  });

  test("delivery: deliveryOnly hides listings without delivery", () => {
    assert.equal(one(mk({ delivery: false }), { deliveryOnly: true }).reason, "delivery");
    assert.equal(one(mk({ delivery: true }), { deliveryOnly: true }).reason, "visible");
    assert.equal(one(mk({ delivery: false }), { deliveryOnly: false }).reason, "visible");
  });

  test("duplicate: same title (ignoring case/punctuation) + same price", () => {
    const a = mk({ title: "iPhone 13, 128GB!", sellerId: "s1" });
    const b = mk({ title: "iphone 13 128 gb", sellerId: "s2" });
    const c = mk({ title: "iphone 13 128 gb", sellerId: "s3", price: 9000 });
    const res = run([a, b, c]);
    assert.equal(why(res, a), "visible", "the first copy stays");
    assert.equal(why(res, b), "duplicate");
    assert.equal(why(res, c), "visible", "different seller and price is a different listing");
  });

  test("duplicate: same seller + same title, even with a different price", () => {
    const a = mk({ sellerId: "s1", price: 10000 });
    const b = mk({ sellerId: "s1", price: 9500 });
    const c = mk({ sellerId: "s1", price: 9000, title: "iPhone 13 Pro" });
    const res = run([a, b, c]);
    assert.deepEqual([why(res, a), why(res, b), why(res, c)], ["visible", "duplicate", "visible"]);
  });

  test("duplicate: dedupe off keeps every copy", () => {
    const res = run([mk(), mk(), mk()], { dedupe: false });
    assert.equal(res.visible.length, 3);
  });

  test("duplicate: a copy hidden for another reason does not make the next one a duplicate", () => {
    const a = mk({ isBusiness: true });
    const b = mk();
    const res = run([a, b], { seller: "private" });
    assert.equal(why(res, a), "seller");
    assert.equal(why(res, b), "visible");
  });

  test("category: only selected categories; listings without category are hidden", () => {
    const a = mk({ category: cat("c1") });
    const b = mk({ category: cat("c2"), title: "iPhone 13 Pro" });
    const c = mk({ category: null, title: "iPhone 13 mini" });
    const res = run([a, b, c], { categories: ["c1"] });
    assert.deepEqual([why(res, a), why(res, b), why(res, c)], ["visible", "category", "category"]);
  });

  test("city: only selected cities; listings without city are hidden", () => {
    const a = mk({ city: "Київ" });
    const b = mk({ city: "Львів", title: "iPhone 13 Pro" });
    const c = mk({ city: null, title: "iPhone 13 mini" });
    const res = run([a, b, c], { cities: ["Київ", "Одеса"] });
    assert.deepEqual([why(res, a), why(res, b), why(res, c)], ["visible", "city", "city"]);
  });

  test("price: min/max are inclusive; unknown price fails any bound", () => {
    const f: Partial<Filters> = { priceMin: 1000, priceMax: 2000, dedupe: false };
    const at = (price: number | null) => one(mk({ price }), f).reason;
    assert.equal(at(999), "price");
    assert.equal(at(1000), "visible");
    assert.equal(at(2000), "visible");
    assert.equal(at(2001), "price");
    assert.equal(at(null), "price");
    assert.equal(one(mk({ price: null }), { priceMin: 1 }).reason, "price", "null price is below any min");
    assert.equal(one(mk({ price: null }), { priceMax: 1e9 }).reason, "price", "null price is above any max");
    assert.equal(one(mk({ price: null })).reason, "visible", "no bounds: null price is fine");
    assert.equal(one(mk({ price: 0 }), { priceMin: 0 }).reason, "visible");
  });

  test("price: foreign currency compares in UAH", () => {
    assert.equal(one(mk({ price: 300, currency: "USD", priceUah: 12450 }), { priceMax: 12000 }).reason, "price");
    assert.equal(one(mk({ price: 300, currency: "USD", priceUah: 12450 }), { priceMin: 12000 }).reason, "visible");
  });
});

describe("applyFilters: only the FIRST reason is recorded", () => {
  test("a listing failing everything is reported once, as hidden", () => {
    const it = mk({ title: "Куплю Samsung", sellerId: "bad", isBusiness: true, price: 1 });
    const lists = noLists();
    lists.hiddenIds.add(it.id);
    lists.blockedSellers.add("bad");
    const res = run([it], { seller: "private", priceMin: 100 }, "iphone 13", lists);
    assert.equal(res.hidden.length, 1);
    assert.equal(res.hidden[0].reason, "hidden");
    assert.deepEqual(res.reasons, [{ reason: "hidden", count: 1 }]);
  });

  test("the chain order: relaxing one rule at a time reveals the next reason", () => {
    const it = mk({
      title: "Куплю iPhone 13 2x8 / 2x16 стоп",
      sellerId: "bad",
      isBusiness: true,
      condition: "used",
      createdAt: daysAgo(30),
      delivery: false,
      exchange: true,
      category: cat("c2"),
      city: "Львів",
      price: 100,
    });
    const lists = noLists();
    lists.hiddenIds.add(it.id);
    lists.blockedSellers.add("bad");
    let query = "iphone 13 2x16 pro";
    const f: Filters = {
      ...DEFAULT_FILTERS,
      include: ["neverlock"],
      presets: ["buying"],
      exclude: ["стоп"],
      seller: "private",
      condition: "new",
      maxAgeDays: 7,
      deliveryOnly: true,
      categories: ["c1"],
      cities: ["Київ"],
      priceMin: 1000,
    };
    const steps: [string, () => void][] = [
      ["hidden", () => lists.hiddenIds.clear()],
      ["blocked", () => lists.blockedSellers.clear()],
      ["title", () => (query = "iphone 13 2x16")],
      ["spec", () => (f.strictTitle = false)],
      ["include", () => (f.include = [])],
      ["preset:buying", () => (f.presets = ["exchange"])],
      ["preset:exchange", () => (f.presets = [])],
      ["exclude", () => (f.exclude = [])],
      ["seller", () => (f.seller = "all")],
      ["condition", () => (f.condition = "any")],
      ["age", () => (f.maxAgeDays = 0)],
      ["delivery", () => (f.deliveryOnly = false)],
      ["category", () => (f.categories = [])],
      ["city", () => (f.cities = [])],
      ["price", () => (f.priceMin = null)],
    ];
    for (const [expected, relax] of steps) {
      const res = run([it], { ...f }, query, lists);
      assert.equal(why(res, it), expected, `expected "${expected}" at this step of the chain`);
      relax();
    }
    assert.equal(why(run([it], { ...f }, query, lists), it), "visible");
  });
});

describe("applyFilters: accessory as the subject vs a bonus", () => {
  const acc: Partial<Filters> = { presets: ["accessories"] };

  test('"Чохол для AirPods Pro 2" is an accessory', () => {
    assert.equal(one(mk({ title: "Чохол для AirPods Pro 2" }), acc, "airpods pro 2").reason, "preset:accessories");
  });

  test('"AirPods Pro 2 + чохол у подарунок" is the product', () => {
    assert.equal(one(mk({ title: "AirPods Pro 2 + чохол у подарунок" }), acc, "airpods pro 2").reason, "visible");
  });

  test('"iPhone 13 128 чохол" (accessory right after the model) is an accessory', () => {
    assert.equal(one(mk({ title: "iPhone 13 128 чохол" }), acc, "iphone 13 128").reason, "preset:accessories");
  });

  test('"AirPods Pro 2 з чохлом" / "… зі склом" / "… скло в подарунок" are the product', () => {
    assert.equal(one(mk({ title: "AirPods Pro 2 з чохлом" }), acc, "airpods pro 2").reason, "visible");
    assert.equal(one(mk({ title: "iPhone 13 128 зі склом" }), acc, "iphone 13 128").reason, "visible");
    assert.equal(one(mk({ title: "iPhone 13 128 скло в подарунок" }), acc, "iphone 13 128").reason, "visible");
  });

  test("accessory word far after the model (> 2 words) is a detail, not the subject", () => {
    assert.equal(one(mk({ title: "AirPods Pro 2 оригінал, гарний стан, кейс" }), acc, "airpods pro 2").reason, "visible");
  });

  test("no query words in the title: only a leading accessory word counts", () => {
    assert.equal(one(mk({ title: "Чохол силіконовий" }), { ...acc, strictTitle: false }, "airpods").reason, "preset:accessories");
    assert.equal(one(mk({ title: "Навушники бездротові Apple з кейсом" }), { ...acc, strictTitle: false }, "airpods").reason, "visible");
  });

  test('"AirPods Pro 2 (кейс не заряджає)" is the product', () => {
    assert.equal(one(mk({ title: "AirPods Pro 2 (кейс не заряджає)" }), acc, "airpods pro 2").reason, "visible");
  });

  test('"iPhone 13 128 блок живлення в комплекті" is the product', () => {
    assert.equal(one(mk({ title: "iPhone 13 128 блок живлення в комплекті" }), acc, "iphone 13 128").reason, "visible");
  });
});

describe("applyFilters: known false positives (to be fixed)", () => {
  test('parts preset: negation "не залочений" is not junk', () => {
    assert.equal(one(mk({ title: "iPhone 13 128 не залочений" }), {}, "iphone 13 128").reason, "visible");
  });

  test('parts preset: negation "екран не розбитий" is not junk', () => {
    assert.equal(one(mk({ title: "iPhone 13 128 екран не розбитий" }), {}, "iphone 13 128").reason, "visible");
  });

  test("dedupe: different sellers with the same title and no price are different listings", () => {
    const a = mk({ sellerId: "s1", price: null });
    const b = mk({ sellerId: "s2", price: null });
    const res = run([a, b]);
    assert.deepEqual([why(res, a), why(res, b)], ["visible", "visible"]);
  });
});

describe("applyFilters: facets", () => {
  test("category facet: counted before its own selection, sorted by count, with name/parent/path", () => {
    const c1 = cat("c1", "Телефони", "Електроніка", "elektronika/telefony");
    const c2 = cat("c2", "Аксесуари", "Електроніка", "elektronika/aksesuary");
    const items = [
      mk({ category: c2 }),
      mk({ category: c1, title: "iPhone 13 Pro" }),
      mk({ category: c1, title: "iPhone 13 mini" }),
      mk({ title: "iPhone 13 X" }),
    ];
    const res = run(items, { categories: ["c2"] });
    assert.deepEqual(res.categories, [
      { id: "c1", label: "Телефони", sub: "Електроніка", path: "elektronika/telefony", count: 2 },
      { id: "c2", label: "Аксесуари", sub: "Електроніка", path: "elektronika/aksesuary", count: 1 },
    ]);
    assert.equal(res.visible.length, 1);
  });

  test("city facet: sub is the region, sorted by count, unaffected by city/category/price selection", () => {
    const items = [
      mk({ city: "Львів", region: "Львівська область" }),
      mk({ city: "Київ", region: "Київська область", title: "iPhone 13 Pro", category: cat("c1") }),
      mk({ city: "Київ", region: "Київська область", title: "iPhone 13 mini", price: 1 }),
    ];
    const expected = [
      { id: "Київ", label: "Київ", sub: "Київська область", count: 2 },
      { id: "Львів", label: "Львів", sub: "Львівська область", count: 1 },
    ];
    assert.deepEqual(run(items).cities, expected);
    assert.deepEqual(run(items, { cities: ["Львів"], categories: ["c1"], priceMin: 5000 }).cities, expected);
  });

  test("facets ignore listings dropped by content filters", () => {
    const items = [mk({ city: "Київ", category: cat("c1") }), mk({ title: "Куплю iPhone 13", city: "Одеса", category: cat("c9") })];
    const res = run(items);
    assert.deepEqual(
      res.cities.map((c) => c.id),
      ["Київ"],
    );
    assert.deepEqual(
      res.categories.map((c) => c.id),
      ["c1"],
    );
  });
});

describe("applyFilters: price stats", () => {
  const priced = (prices: (number | null)[], extra: Partial<Listing> = {}) =>
    prices.map((price, i) => mk({ price, title: `iPhone 13 v${i}`, ...extra }));

  test("median over content-filter survivors with price > 0 (odd and even counts)", () => {
    assert.equal(run(priced([300, 100, 200, null, 0])).price.median, 200);
    assert.equal(run(priced([100, 200, 300, 400])).price.median, 250);
  });

  test("median ignores junk and the price range, but follows the category / city selection", () => {
    const items = [
      ...priced([100, 200, 300], { category: cat("c1") }),
      ...priced([1000, 2000, 3000], { category: cat("c2") }).map((it, i) => ({ ...it, id: `c2-${i}`, title: `iPhone 13 pro ${i}` })),
      mk({ title: "Куплю iPhone 13", price: 100000 }),
    ];
    assert.equal(run(items).price.median, (300 + 1000) / 2, "everything that passed the content filters");
    const res = run(items, { priceMin: 2500, categories: ["c2"] });
    assert.equal(res.price.median, 2000, "market price of the chosen category, not narrowed by the price range");
    assert.equal(res.visible.length, 1);
    // a selection that matches nothing falls back to all content-filter survivors
    assert.equal(run(items, { categories: ["nope"] }).price.median, (300 + 1000) / 2);
  });

  test("median uses UAH prices", () => {
    const res = run([
      mk({ price: 100, currency: "USD", priceUah: 4150 }),
      mk({ price: 4000, title: "iPhone 13 Pro" }),
      mk({ price: 5, currency: "USD", priceUah: null, title: "iPhone 13 mini" }),
    ]);
    assert.equal(res.price.median, (4000 + 4150) / 2);
  });

  test("no prices: median null and an empty histogram", () => {
    assert.deepEqual(run(priced([null, null])).price, { median: null, min: null, max: null, bins: [], lo: 0, hi: 0 });
  });

  test("histogram: 28 bins whose sum is the number of prices in [lo, hi]; min/max are the real extremes", () => {
    const prices = [1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900];
    const st = run(priced(prices)).price;
    assert.equal(st.bins.length, 28);
    assert.ok(st.bins.every((n) => Number.isInteger(n) && n >= 0));
    assert.equal(
      st.bins.reduce((a, b) => a + b, 0),
      prices.filter((p) => p >= st.lo && p <= st.hi).length,
    );
    assert.equal(st.min, 1000);
    assert.equal(st.max, 1900);
    assert.equal(st.lo, 1000);
    assert.ok(st.lo < st.hi);
  });

  test("histogram: without outliers every price is in the chart", () => {
    const st = run(priced([1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900])).price;
    assert.equal(st.hi, 1900);
    assert.equal(
      st.bins.reduce((a, b) => a + b, 0),
      10,
    );
  });

  test("histogram: lo/hi are clamped around the median so outliers don't squash the chart", () => {
    // 40 normal prices, 10 far too expensive, 3 near-free (so both 2% and 98% quantiles are outliers)
    const prices = [1, 1, 1, ...Array<number>(40).fill(1000), ...Array<number>(10).fill(100000)];
    const st = run(priced(prices)).price;
    assert.equal(st.median, 1000);
    assert.equal(st.lo, 200, "lo = median * 0.2 when the 2% quantile is lower");
    assert.equal(st.hi, 2500, "hi = median * 2.5 when the 98% quantile is higher");
    assert.equal(st.min, 1);
    assert.equal(st.max, 100000);
    assert.equal(
      st.bins.reduce((a, b) => a + b, 0),
      40,
      "outliers are outside the bins",
    );
  });

  test("histogram: a single price (or all equal) still gives a non-empty range", () => {
    const st = run(priced([500])).price;
    assert.equal(st.median, 500);
    assert.equal(st.lo, 500);
    assert.equal(st.hi, 501);
    assert.equal(st.bins[0], 1);
    assert.equal(
      st.bins.reduce((a, b) => a + b, 0),
      1,
    );
    const eq = run(priced([700, 700, 700])).price;
    assert.equal(eq.bins[0], 3);
    assert.equal(eq.hi, eq.lo + 1);
  });

  test("histogram: a price equal to hi lands in the last bin, not out of range", () => {
    // hi = 98% quantile rounded up = s[ceil(0.98 * 3)] = 300, within median * 2.5
    const st = run(priced([100, 150, 200, 300])).price;
    assert.equal(st.lo, 100);
    assert.equal(st.hi, 300);
    assert.equal(st.bins[0], 1);
    assert.equal(st.bins[27], 1, "the 300 itself");
    assert.equal(
      st.bins.reduce((a, b) => a + b, 0),
      4,
    );
  });

  test("histogram includes listings outside the price range (so the chart shows them) but not deselected categories", () => {
    const items = [...priced([100, 200, 300, 300], { category: cat("c1") }), mk({ title: "iPhone 13 other", price: 250, category: cat("c2") })];
    const st = run(items, { priceMax: 150, categories: ["c1"] }).price;
    assert.equal(
      st.bins.reduce((a, b) => a + b, 0),
      4,
    );
    assert.equal(st.max, 300);
    assert.equal(st.hi, 300);
  });
});

describe("applyFilters: reasons summary", () => {
  test("reasons are counted and sorted by count, descending", () => {
    const lists = noLists();
    const hid = [mk({ title: "iPhone 13 a" }), mk({ title: "iPhone 13 b" }), mk({ title: "iPhone 13 c" })];
    hid.forEach((h) => lists.hiddenIds.add(h.id));
    const items = [
      mk({ title: "iPhone 13 d", price: 1 }),
      ...hid,
      mk({ title: "Куплю iPhone 13" }),
      mk({ title: "Куплю iPhone 13 Pro" }),
      mk({ title: "iPhone 13 ok" }),
    ];
    const res = run(items, { priceMin: 100 }, "iphone 13", lists);
    assert.deepEqual(res.reasons, [
      { reason: "hidden", count: 3 },
      { reason: "preset:buying", count: 2 },
      { reason: "price", count: 1 },
    ]);
  });

  test("reasonLabel: labels for plain reasons, preset labels for preset reasons, raw fallback", () => {
    assert.equal(reasonLabel("duplicate"), "Дублікати");
    assert.equal(reasonLabel("preset:parts"), "Запчастини / неробочі");
    assert.equal(reasonLabel("preset:nope"), "preset:nope");
    assert.equal(reasonLabel("whatever"), "whatever");
    for (const r of [
      "hidden",
      "blocked",
      "title",
      "spec",
      "include",
      "exclude",
      "category",
      "city",
      "price",
      "seller",
      "condition",
      "age",
      "delivery",
      "duplicate",
    ]) {
      assert.ok(REASON_LABEL[r], `reason "${r}" has no label`);
    }
  });
});

describe("applyFilters: sorting", () => {
  const titles = (res: FilterResult) => res.visible.map((v) => v.title);

  test("price_asc: cheapest first, unknown prices last, compared in UAH", () => {
    const items = [
      mk({ title: "iPhone 13 a", price: 300 }),
      mk({ title: "iPhone 13 null", price: null }),
      mk({ title: "iPhone 13 usd", price: 10, currency: "USD", priceUah: 415 }),
      mk({ title: "iPhone 13 b", price: 100 }),
      mk({ title: "iPhone 13 usd-norate", price: 1, currency: "USD", priceUah: null }),
    ];
    const t = titles(run(items, { sort: "price_asc" }));
    assert.deepEqual(t.slice(0, 3), ["iPhone 13 b", "iPhone 13 a", "iPhone 13 usd"]);
    assert.deepEqual(t.slice(3).sort(), ["iPhone 13 null", "iPhone 13 usd-norate"]);
  });

  test("price_desc: most expensive first, unknown prices last (after 0)", () => {
    const items = [
      mk({ title: "iPhone 13 a", price: 100 }),
      mk({ title: "iPhone 13 null", price: null }),
      mk({ title: "iPhone 13 b", price: 300 }),
      mk({ title: "iPhone 13 free", price: 0 }),
    ];
    assert.deepEqual(titles(run(items, { sort: "price_desc" })), ["iPhone 13 b", "iPhone 13 a", "iPhone 13 free", "iPhone 13 null"]);
  });

  test("newest: by createdAt, missing/invalid dates last", () => {
    const items = [
      mk({ title: "iPhone 13 old", createdAt: daysAgo(10) }),
      mk({ title: "iPhone 13 none", createdAt: null }),
      mk({ title: "iPhone 13 new", createdAt: daysAgo(1) }),
      mk({ title: "iPhone 13 mid", createdAt: daysAgo(5) }),
    ];
    assert.deepEqual(titles(run(items, { sort: "newest" })), ["iPhone 13 new", "iPhone 13 mid", "iPhone 13 old", "iPhone 13 none"]);
  });

  test("smart: titles that are mostly the query come first", () => {
    const long = mk({ title: "iPhone 13 128GB Blue neverlock гарантія", createdAt: daysAgo(0) });
    const short = mk({ title: "iPhone 13", createdAt: daysAgo(0) });
    assert.deepEqual(titles(run([long, short])), ["iPhone 13", long.title]);
  });

  test("smart: with equal focus, fresher first; no date counts as old", () => {
    const items = [
      mk({ title: "iPhone 13", createdAt: daysAgo(20), sellerId: "a" }),
      mk({ title: "iPhone 13", createdAt: null, sellerId: "b", price: 1 }),
      mk({ title: "iPhone 13", createdAt: daysAgo(1), sellerId: "c", price: 2 }),
    ];
    const res = run(items);
    assert.deepEqual(
      res.visible.map((v) => v.sellerId),
      ["c", "a", "b"],
    );
  });

  test("smart: focus outweighs freshness", () => {
    const focusedOld = mk({ title: "iPhone 13", createdAt: daysAgo(60) });
    const noisyFresh = mk({ title: "iPhone 13 128GB Blue neverlock гарантія", createdAt: daysAgo(0) });
    assert.deepEqual(titles(run([noisyFresh, focusedOld])), ["iPhone 13", noisyFresh.title]);
  });

  test("smart with an empty query: freshness only", () => {
    const items = [mk({ title: "A", createdAt: daysAgo(10) }), mk({ title: "B", createdAt: daysAgo(2) })];
    assert.deepEqual(titles(run(items, {}, "")), ["B", "A"]);
  });

  test("smart: promoted ads rank below an equal organic listing", () => {
    const ad = mk({ title: "iPhone 13", createdAt: daysAgo(1), isPromoted: true, sellerId: "ad" });
    const organic = mk({ title: "iPhone 13", createdAt: daysAgo(1), sellerId: "org", price: 1 });
    assert.deepEqual(
      run([ad, organic]).visible.map((v) => v.sellerId),
      ["org", "ad"],
    );
  });
});

describe("applyFilters: negation in junk presets", () => {
  const lists = { hiddenIds: new Set<string>(), blockedSellers: new Set<string>() };
  const one = (title: string, f: Partial<typeof DEFAULT_FILTERS> = {}, description = "") =>
    applyFilters([mk({ title, description })], { ...DEFAULT_FILTERS, ...f }, "iphone 13", lists);
  const kept = (title: string, f?: Partial<typeof DEFAULT_FILTERS>, d?: string) => assert.equal(one(title, f, d).visible.length, 1, title);
  const caught = (title: string, reason: string, f?: Partial<typeof DEFAULT_FILTERS>, d?: string) =>
    assert.equal(one(title, f, d).hidden[0]?.reason, reason, title);

  test("a negated junk word keeps the listing", () => {
    kept("iPhone 13 не залочений");
    kept("iPhone 13, не розбитий");
    kept("iPhone 13 оригінал, не копія");
    kept("iPhone 13 без ремонтів");
    kept("iPhone 13 без чохла");
  });

  test("the same words without negation are still caught", () => {
    caught("iPhone 13 залочений", "preset:parts");
    caught("iPhone 13 розбитий екран", "preset:parts");
    caught("iPhone 13 копія", "preset:copies");
    caught("Ремонт iPhone 13", "preset:services");
  });

  test("exchange words: negated or refused exchange is not an exchange offer", () => {
    const f = { presets: [...DEFAULT_FILTERS.presets, "exchange"] };
    kept("iPhone 13 без обміну", f);
    kept("iPhone 13, обмін не цікавить", f);
    caught("iPhone 13 обмін на Android", "preset:exchange", f);
  });

  test("an affirmed mention later in the text still counts even if an earlier one is negated", () => {
    caught("iPhone 13 не залочений... хоча ні, залочений", "preset:parts");
  });

  test("negation applies to presets only: the person's own stop-words stay literal", () => {
    caught("iPhone 13 не залочений", "exclude", { presets: [], exclude: ["залочен"] });
  });
});

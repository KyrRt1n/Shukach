import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Listing } from "../shared/types.ts";
import { DEFAULT_FILTERS, applyFilters } from "../web/src/lib/filters.ts";
import { kitsOf, norm } from "../web/src/lib/text.ts";

const lists = { hiddenIds: new Set<string>(), blockedSellers: new Set<string>() };

// Real OLX result for "32gb 2x16 3600" (2026-12-01), sellers/urls stripped
const ram = JSON.parse(readFileSync(new URL("./fixtures/ram-32gb-2x16-3600.json", import.meta.url), "utf8")) as {
  query: string;
  items: Listing[];
};

test("RAM: every visible listing is a 2x16 kit at 3600", () => {
  const res = applyFilters(ram.items, DEFAULT_FILTERS, ram.query, lists);
  assert.ok(res.visible.length >= 30, `expected a healthy result, got ${res.visible.length}`);
  for (const it of res.visible) {
    const t = norm(it.title);
    assert.equal(kitsOf(t)[0], "2x16", `not a 2x16 kit: ${it.title}`);
    assert.match(t, /(?<!\d)3600(?!\d)/, `no 3600: ${it.title}`);
  }
});

test("RAM: wrong configurations are explained, not silently dropped", () => {
  const res = applyFilters(ram.items, DEFAULT_FILTERS, ram.query, lists);
  const why = (s: string) => res.hidden.find((h) => h.item.title.includes(s))?.reason;
  assert.equal(why("DDR5 1x32Gb 6000"), "spec");
  assert.equal(why("4000 DDR4 4х16 (64)"), "spec");
});

test("RAM: picking the components category drops ready-made PCs", () => {
  const all = applyFilters(ram.items, DEFAULT_FILTERS, ram.query, lists);
  const parts = all.categories.find((c) => c.label === "Комплектуючі та запчастини")!;
  const res = applyFilters(ram.items, { ...DEFAULT_FILTERS, categories: [parts.id] }, ram.query, lists);
  assert.ok(res.visible.every((i) => i.category?.id === parts.id));
  assert.ok(!res.visible.some((i) => /Продам компютер/.test(i.title)));
});

const item = (title: string, extra: Partial<Listing> = {}): Listing => ({
  id: title,
  source: "olx",
  title,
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
  ...extra,
});

test("headphones are the product, ear pads are the accessory", () => {
  const items = [
    item("Навушники Sony WH-1000XM5 Black (WH1000XM5B.CE7)", { source: "monomarket" }),
    item("Sony WH-1000XM5 Black"),
    item("Амбушури Sony WH-1000XM2, 1000XM3, 1000XM4, 1000XM5", { price: 420 }),
    item("Навушники Sony WH-1000XM6 Black"),
  ];
  const res = applyFilters(items, DEFAULT_FILTERS, "Sony WH-1000XM5", lists);
  assert.deepEqual(res.visible.map((i) => i.title).sort(), [items[0].title, items[1].title].sort());
  assert.equal(res.hidden.find((h) => h.item === items[2])?.reason, "preset:accessories");
  assert.equal(res.hidden.find((h) => h.item === items[3])?.reason, "title");
});

test("cheap listings stay visible (no outlier hiding)", () => {
  const items = [item("Steam Deck 64gb", { price: 9999 }), ...[20000, 21000, 22000].map((p) => item(`Steam Deck 256gb ${p}`, { price: p }))];
  const res = applyFilters(items, { ...DEFAULT_FILTERS, dedupe: false }, "Steam Deck", lists);
  assert.equal(res.visible.length, 4);
});

test("accessories: only when the accessory is what's sold, not a bonus", () => {
  const sold = [
    "Чохол для навушників AirPods Pro 2. Новий!",
    "продам кейс від airpods pro 2",
    "Чехол chrome hearts на airpods pro/pro 2 с фирменным брелком",
    "AirPods Pro 2 чохол силіконовий",
  ];
  const product = [
    "Навушники AirPods Pro 2 lux version + ЧЕХОЛ В ПОДАРУНОК",
    "Наушники Airpods pro 2 с режимом прозрачности — полный комплект и чехол в подарок",
    "Apple AirPods Pro 2 Lightning оригінал (робочі навушники, кейс не заряджає)",
    "Original Apple AirPods Pro 2nd generation 2025 MagSafe USB-C pro 2",
    "AirPods Pro 2 з чохлом і кабелем",
  ];
  const res = applyFilters(
    [...sold, ...product].map((t) => item(t)),
    { ...DEFAULT_FILTERS, presets: ["accessories"] },
    "airpods pro 2",
    lists,
  );
  assert.deepEqual(res.visible.map((i) => i.title).sort(), [...product].sort());
});

test("promoted ads are treated like any other", () => {
  const res = applyFilters([item("Sony WH-1000XM5", { isPromoted: true })], DEFAULT_FILTERS, "Sony WH-1000XM5", lists);
  assert.equal(res.visible.length, 1);
});

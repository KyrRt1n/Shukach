import assert from "node:assert/strict";
import { test } from "node:test";
import type { Listing } from "../shared/types.ts";
import { withUah } from "../server/rates.ts";
import { DEFAULT_FILTERS, applyFilters, uah } from "../web/src/lib/filters.ts";

const lists = { hiddenIds: new Set<string>(), blockedSellers: new Set<string>() };
const rates = { UAH: 1, USD: 41.5, EUR: 45 };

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

test("withUah: UAH unchanged, USD converted, unknown currency and no price -> null", () => {
  const [hrn, usd, eur, odd, none] = withUah(
    [
      item("a", { price: 16000 }),
      item("b", { price: 400, currency: "USD" }),
      item("c", { price: 99.99, currency: "EUR" }),
      item("d", { price: 100, currency: "XYZ" }),
      item("e", { price: null, currency: "USD" }),
    ],
    rates,
  );
  assert.equal(hrn.priceUah, 16000);
  assert.equal(usd.priceUah, 16600);
  assert.equal(eur.priceUah, 4500); // rounded to whole hryvnias
  assert.equal(odd.priceUah, null);
  assert.equal(none.priceUah, null);
  assert.equal(usd.price, 400, "original price is kept");
});

test("uah(): falls back to price for UAH listings without priceUah (old fixtures)", () => {
  assert.equal(uah(item("a", { price: 500 })), 500);
  assert.equal(uah(item("b", { price: 400, currency: "USD" })), null);
});

test("median and price filter work in UAH, not in mixed currencies", () => {
  const items = withUah([item("iPhone 13 128", { price: 400, currency: "USD" }), item("iPhone 13 128gb", { price: 16000 })], rates);
  const f = { ...DEFAULT_FILTERS, dedupe: false };
  const res = applyFilters(items, f, "iphone 13", lists);
  assert.equal(res.price.median, (16600 + 16000) / 2);
  assert.equal(res.visible.length, 2);

  // 400 USD ≈ 16 600 грн is above a 16 300 грн cap, 16 000 грн is not
  const capped = applyFilters(items, { ...f, priceMax: 16300 }, "iphone 13", lists);
  assert.deepEqual(
    capped.visible.map((i) => i.currency),
    ["UAH"],
  );
  assert.equal(capped.hidden.find((h) => h.item.currency === "USD")?.reason, "price");

  const asc = applyFilters(items, { ...f, sort: "price_asc" }, "iphone 13", lists);
  assert.deepEqual(
    asc.visible.map((i) => i.currency),
    ["UAH", "USD"],
  );
});

test("a foreign-currency listing with unknown rate behaves like a price-less one", () => {
  const items = [item("iPhone 13 128", { price: 400, currency: "USD" }), item("iPhone 13 128gb", { price: 16000 })];
  const res = applyFilters(items, { ...DEFAULT_FILTERS, dedupe: false }, "iphone 13", lists);
  assert.equal(res.price.median, 16000);
  const floored = applyFilters(items, { ...DEFAULT_FILTERS, dedupe: false, priceMin: 1000 }, "iphone 13", lists);
  assert.deepEqual(
    floored.visible.map((i) => i.currency),
    ["UAH"],
  );
});

/**
 * Live smoke test against the real OLX: catches changes in OLX's page layout / state shape
 * that the fake-HTML tests can't. Skipped unless LIVE=1:
 *   LIVE=1 node --test tests/live-olx.test.ts        (PowerShell: $env:LIVE=1; node --test …)
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buildOlxUrl, extractState, normalizeAd, searchOlx } from "../server/olx.ts";

const skip = !process.env.LIVE && "set LIVE=1 to hit the real OLX";
const HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "uk-UA,uk;q=0.9",
  accept: "text/html,application/xhtml+xml",
};

test("live: OLX search page still carries __PRERENDERED_STATE__ in the expected shape", { skip, timeout: 30_000 }, async () => {
  const url = buildOlxUrl({ q: "iphone 13", pages: 1, sources: ["olx"] }, 1);
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  assert.equal(res.status, 200, `GET ${url} -> ${res.status}`);
  const state = extractState(await res.text());

  const l = state?.listing?.listing;
  assert.ok(l, "state.listing.listing exists");
  assert.ok(Array.isArray(l.ads) && l.ads.length > 0, "ads is a non-empty array");
  assert.equal(typeof l.totalElements, "number", "totalElements is a number");
  assert.equal(typeof l.totalPages, "number", "totalPages is a number");
  assert.ok(Array.isArray(l.metaData?.facets?.region), "metaData.facets.region is an array");
  const cats = state.categories?.list;
  assert.ok(cats && Object.keys(cats).length > 0, "categories.list is present");
  const someCat: any = Object.values(cats)[0];
  for (const k of ["id", "name", "parentId", "path"]) assert.ok(k in someCat, `category has ${k}`);

  const a = l.ads[0];
  for (const k of ["id", "title", "url", "price", "params", "location", "category"]) assert.ok(k in a, `ad has ${k}`);
  assert.ok(a.price?.regularPrice == null || typeof a.price.regularPrice.value === "number", "price.regularPrice.value is a number");

  // every raw ad normalizes without throwing
  const items = l.ads.map(normalizeAd);
  assert.ok(
    items.every((i: any) => /^olx:\d+$/.test(i.id) && i.title),
    "normalized ids and titles",
  );
});

test("live: searchOlx returns sane listings", { skip, timeout: 60_000 }, async () => {
  const res = await searchOlx({ q: "iphone 13", pages: 2, sources: ["olx"] });
  assert.ok(res.total > 0, `total ${res.total}`);
  assert.ok(res.items.length >= 20, `only ${res.items.length} items for 2 pages`);
  assert.ok(res.regions.length > 0, "region facet present");
  for (const r of res.regions) assert.match(r.slug, /^[a-z0-9-]+$/);

  const ids = new Set(res.items.map((i) => i.id));
  assert.equal(ids.size, res.items.length, "no duplicate ids");

  for (const it of res.items) {
    const ctx = `${it.id} ${it.title}`;
    assert.match(it.id, /^olx:\d+$/, ctx);
    assert.equal(it.source, "olx");
    assert.ok(it.title.length > 0, ctx);
    assert.match(it.url, /^https:\/\/www\.olx\.ua\//, ctx);
    assert.ok(it.price === null || (typeof it.price === "number" && it.price >= 0), ctx);
    assert.match(it.currency, /^[A-Z]{3}$/, ctx);
    assert.ok(!/<[a-z][^>]*>/i.test(it.description), `description has HTML: ${ctx}`);
    if (it.image) assert.match(it.image, /^https:\/\//, ctx);
    assert.ok(["new", "used", null].includes(it.condition), ctx);
    for (const p of it.params) assert.ok(typeof p.name === "string" && p.value.length > 0, ctx);
  }

  const priced = res.items.filter((i) => i.price != null);
  assert.ok(priced.length > res.items.length / 2, "most listings have a price");
  const withPhoto = res.items.filter((i) => i.image);
  assert.ok(withPhoto.length > res.items.length / 2, "most listings have a photo");
  assert.ok(
    withPhoto.some((i) => i.image!.includes(";s=480x360")),
    "photos are resized to 480x360",
  );
  const named = res.items.filter((i) => i.category && !i.category.name.startsWith("Категорія "));
  assert.ok(named.length > res.items.length / 2, "category tree resolves names for most listings");
  assert.ok(
    res.items.some((i) => i.city),
    "listings have cities",
  );
});

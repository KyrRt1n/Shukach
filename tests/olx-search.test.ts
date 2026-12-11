/**
 * searchOlx against a fake OLX: globalThis.fetch is replaced per test (t.mock restores it),
 * and every test imports a fresh olx.ts so the page cache and category tree start empty.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ServerSearchParams } from "../shared/types.ts";

type Olx = typeof import("../server/olx.ts");
let n = 0;
const fresh = (): Promise<Olx> => import(`../server/olx.ts?t=${Date.now()}-${n++}`);

const P = (q: string, extra: Partial<ServerSearchParams> = {}): ServerSearchParams => ({ q, pages: 1, sources: ["olx"], ...extra });

interface FakePage {
  ads: any[];
  totalElements?: number;
  totalPages?: number;
  regions?: any[];
  categories?: Record<string, any>;
}

const ad = (id: number | string, extra: object = {}) => ({
  id,
  title: `ad ${id}`,
  url: `https://www.olx.ua/d/${id}`,
  price: {},
  params: [],
  ...extra,
});

function html(p: FakePage) {
  const state = {
    listing: {
      listing: {
        ads: p.ads,
        totalElements: p.totalElements ?? p.ads.length,
        totalPages: p.totalPages ?? 1,
        metaData: { facets: { region: p.regions ?? [] } },
      },
    },
    categories: { list: p.categories ?? {} },
  };
  return `<!doctype html><html><body><script>window.__PRERENDERED_STATE__ = ${JSON.stringify(JSON.stringify(state))};</script></body></html>`;
}

type Reply = FakePage | { status: number; body?: string } | Error;

/**
 * Fake OLX: `route(url)` decides the reply for each URL. Records every requested URL,
 * the init passed to fetch, and the peak number of requests in flight.
 */
function fakeOlx(t: TestContext, route: (u: URL) => Reply | Promise<Reply>, delayMs = 0) {
  const calls: URL[] = [];
  const inits: (RequestInit | undefined)[] = [];
  let inFlight = 0;
  const stats = { calls, inits, peak: 0 };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    calls.push(u);
    inits.push(init);
    inFlight++;
    stats.peak = Math.max(stats.peak, inFlight);
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const r = await route(u);
      if (r instanceof Error) throw r;
      if ("status" in r) return new Response(r.body ?? "error", { status: r.status });
      return new Response(html(r), { status: 200, headers: { "content-type": "text/html" } });
    } finally {
      inFlight--;
    }
  });
  return stats;
}

const pageOf = (u: URL) => Number(u.searchParams.get("page") ?? 1);
const qOf = (u: URL) => decodeURIComponent(u.pathname.match(/\/q-([^/]*)\//)?.[1] ?? "");

test("single page: items normalized, total and regions from the first page", async (t) => {
  const { searchOlx } = await fresh();
  const f = fakeOlx(t, () => ({
    ads: [ad(1, { price: { regularPrice: { value: 100, currencyCode: "UAH" } } }), ad(2)],
    totalElements: 2,
    totalPages: 1,
    regions: [{ url: "kiev/", label: "Київ", count: 2 }],
  }));
  const res = await searchOlx(P("single page test"));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]!.href, "https://www.olx.ua/uk/list/q-single-page-test/");
  assert.deepEqual(
    res.items.map((i) => i.id),
    ["olx:1", "olx:2"],
  );
  assert.equal(res.items[0]!.price, 100);
  assert.equal(res.total, 2);
  assert.deepEqual(res.regions, [{ slug: "kiev", label: "Київ", count: 2 }]);
  assert.deepEqual(res.extraQueries, []);
});

test("sends browser-like headers and passes the abort signal through", async (t) => {
  const { searchOlx } = await fresh();
  const f = fakeOlx(t, () => ({ ads: [] }));
  const ac = new AbortController();
  await searchOlx(P("headers test"), ac.signal);
  const init = f.inits[0]!;
  const h = new Headers(init.headers);
  assert.match(h.get("user-agent") ?? "", /Mozilla\/5\.0/);
  assert.match(h.get("accept-language") ?? "", /^uk/);
  assert.equal(init.signal, ac.signal);
});

test("fetches further pages up to the requested number, in page order", async (t) => {
  const { searchOlx } = await fresh();
  // later pages answer first: the result must still be in page order
  const f = fakeOlx(t, async (u) => {
    await new Promise((r) => setTimeout(r, (5 - pageOf(u)) * 10));
    return { ads: [ad(pageOf(u) * 10), ad(pageOf(u) * 10 + 1)], totalElements: 200, totalPages: 10 };
  });
  const res = await searchOlx(P("pages test", { pages: 3 }));
  assert.deepEqual(f.calls.map(pageOf).sort(), [1, 2, 3]);
  assert.deepEqual(
    res.items.map((i) => i.id),
    ["olx:10", "olx:11", "olx:20", "olx:21", "olx:30", "olx:31"],
  );
  assert.equal(res.total, 200);
});

test("never asks for more pages than OLX has", async (t) => {
  const { searchOlx } = await fresh();
  const f = fakeOlx(t, (u) => ({ ads: [ad(pageOf(u))], totalPages: 2 }));
  const res = await searchOlx(P("total pages cap", { pages: 10 }));
  assert.deepEqual(f.calls.map(pageOf).sort(), [1, 2]);
  assert.equal(res.items.length, 2);
});

test("missing totalPages means a single page", async (t) => {
  const { searchOlx } = await fresh();
  const body = `<script>window.__PRERENDERED_STATE__ = ${JSON.stringify(JSON.stringify({ listing: { listing: { ads: [ad(1)] } } }))};</script>`;
  const f = fakeOlx(t, () => ({ status: 200, body }) as any);
  const res = await searchOlx(P("no total pages", { pages: 5 }));
  assert.equal(f.calls.length, 1);
  assert.equal(res.items.length, 1);
});

test("never asks for more than MAX_PAGES, with at most 4 requests in flight", async (t) => {
  const { searchOlx, MAX_PAGES } = await fresh();
  assert.equal(MAX_PAGES, 25);
  const f = fakeOlx(t, (u) => ({ ads: [ad(pageOf(u))], totalPages: 100 }), 3);
  const res = await searchOlx(P("max pages cap", { pages: 40 }));
  assert.equal(f.calls.length, MAX_PAGES);
  assert.deepEqual(
    f.calls.map(pageOf).sort((a, b) => a - b),
    Array.from({ length: MAX_PAGES }, (_, i) => i + 1),
  );
  assert.ok(f.peak <= 4, `peak concurrency ${f.peak}`);
  assert.equal(res.items.length, MAX_PAGES);
});

test("promoted ads repeated on every page appear once", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, (u) => ({ ads: [ad("top", { isPromoted: true }), ad(pageOf(u))], totalPages: 3 }));
  const res = await searchOlx(P("dedupe test", { pages: 3 }));
  assert.deepEqual(
    res.items.map((i) => i.id),
    ["olx:top", "olx:1", "olx:2", "olx:3"],
  );
  assert.equal(res.items[0]!.isPromoted, true);
});

test("numeric and string ids of the same ad are deduped", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, (u) => ({ ads: [pageOf(u) === 1 ? ad(42) : ad("42")], totalPages: 2 }));
  const res = await searchOlx(P("dedupe id types", { pages: 2 }));
  assert.deepEqual(
    res.items.map((i) => i.id),
    ["olx:42"],
  );
});

test("a failed later page is skipped, not fatal", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, (u) => {
    const p = pageOf(u);
    if (p === 2) return { status: 500 };
    if (p === 3) return new TypeError("fetch failed");
    if (p === 4) return { status: 200, body: "<html>captcha</html>" } as any;
    return { ads: [ad(p)], totalPages: 5 };
  });
  const res = await searchOlx(P("partial failure", { pages: 5 }));
  assert.deepEqual(
    res.items.map((i) => i.id),
    ["olx:1", "olx:5"],
  );
});

test("403 on the first page -> 'OLX заблокував запит' error", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, () => ({ status: 403 }));
  await assert.rejects(searchOlx(P("blocked")), { message: "OLX заблокував запит (403). Спробуйте пізніше." });
});

test("other non-200 on the first page -> 'OLX відповів N'", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, () => ({ status: 503 }));
  await assert.rejects(searchOlx(P("server error")), { message: "OLX відповів 503" });
});

test("network error on the first page propagates", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, () => new TypeError("fetch failed"));
  await assert.rejects(searchOlx(P("network down")), TypeError);
});

test("page without the state marker -> readable error", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, () => ({ status: 200, body: "<html>Перевірка браузера</html>" }) as any);
  await assert.rejects(searchOlx(P("no marker")), /на сторінці немає __PRERENDERED_STATE__/);
});

test("state without listing.listing -> 'неочікувана структура даних'", async (t) => {
  const { searchOlx } = await fresh();
  const body = `<script>window.__PRERENDERED_STATE__ = ${JSON.stringify(JSON.stringify({ listing: {} }))};</script>`;
  fakeOlx(t, () => ({ status: 200, body }) as any);
  await assert.rejects(searchOlx(P("bad shape")), { message: "OLX: неочікувана структура даних" });
});

test("kit queries also fetch a looser query, reported in extraQueries and merged without duplicates", async (t) => {
  const { searchOlx } = await fresh();
  const f = fakeOlx(t, (u) =>
    qOf(u) === "32gb-2x16-3600" ? { ads: [ad(1), ad(2)], totalPages: 1 } : { ads: [ad(2), ad(3 + pageOf(u) * 10)], totalPages: 5 },
  );
  const res = await searchOlx(P("32gb 2x16 3600", { pages: 1 }));
  assert.deepEqual(res.extraQueries, ["32gb 3600"]);
  // loose query gets max(2, ceil(pages/2)) pages
  const loose = f.calls
    .filter((u) => qOf(u) === "32gb-3600")
    .map(pageOf)
    .sort();
  assert.deepEqual(loose, [1, 2]);
  assert.deepEqual(
    res.items.map((i) => i.id),
    ["olx:1", "olx:2", "olx:13", "olx:23"],
  );
  assert.equal(res.total, 2, "total comes from the user's own query");
});

test("loose query page budget is ceil(pages/2) when that is more than 2", async (t) => {
  const { searchOlx } = await fresh();
  const f = fakeOlx(t, (u) => ({ ads: [ad(`${qOf(u)}-${pageOf(u)}`)], totalPages: 20 }));
  await searchOlx(P("ddr4 2x8 kit", { pages: 7 }));
  assert.equal(f.calls.filter((u) => qOf(u) === "ddr4-2x8-kit").length, 7);
  assert.equal(f.calls.filter((u) => qOf(u) === "ddr4-kit").length, 4);
});

test("a failing loose query does not break the search", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, (u) => (qOf(u) === "ddr5-6000" ? { status: 403 } : { ads: [ad(1)] }));
  const res = await searchOlx(P("ddr5 2x16 6000"));
  assert.deepEqual(
    res.items.map((i) => i.id),
    ["olx:1"],
  );
  assert.deepEqual(res.extraQueries, ["ddr5 6000"]);
});

test("filters (category, region, price, order) are applied to the loose query too", async (t) => {
  const { searchOlx } = await fresh();
  const f = fakeOlx(t, () => ({ ads: [] }));
  await searchOlx(P("ram 2x16", { category: "elektronika", region: "kiev", priceTo: 3000, order: "newest" }));
  assert.equal(f.calls.length, 2);
  for (const u of f.calls) {
    assert.match(u.pathname, /^\/uk\/elektronika\/kiev\/q-/);
    assert.equal(u.searchParams.get("search[filter_float_price:to]"), "3000");
    assert.equal(u.searchParams.get("search[order]"), "created_at:desc");
  }
});

test("region facet: slug from the first url segment, non-slug entries dropped", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, () => ({
    ads: [],
    regions: [
      { url: "kiev/", label: "Київ", count: 10 },
      { url: "/lvov/", label: "Львів", count: 5 },
      { url: "ko/q-iphone/", label: "Київська обл.", count: 7 },
      { url: "", label: "Порожній", count: 1 },
      { label: "Без url", count: 1 },
      { url: "Київ/", label: "Кирилиця", count: 1 },
      { url: "../evil", label: "Evil", count: 1 },
      { url: "a_b/", label: "Underscore", count: 1 },
    ],
  }));
  const res = await searchOlx(P("regions facet"));
  assert.deepEqual(res.regions, [
    { slug: "kiev", label: "Київ", count: 10 },
    { slug: "lvov", label: "Львів", count: 5 },
    { slug: "ko", label: "Київська обл.", count: 7 },
  ]);
});

test("no region facet -> empty regions", async (t) => {
  const { searchOlx } = await fresh();
  const body = `<script>window.__PRERENDERED_STATE__ = ${JSON.stringify(JSON.stringify({ listing: { listing: { ads: [ad(1)] } } }))};</script>`;
  fakeOlx(t, () => ({ status: 200, body }) as any);
  const res = await searchOlx(P("no facets"));
  assert.deepEqual(res.regions, []);
  assert.equal(res.total, 0, "missing totalElements -> 0");
  assert.equal(res.items.length, 1);
});

test("pages are cached for 5 minutes: a repeated search does not hit OLX", async (t) => {
  const { searchOlx } = await fresh();
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const f = fakeOlx(t, (u) => ({ ads: [ad(pageOf(u))], totalPages: 2 }));
  const a = await searchOlx(P("cache test", { pages: 2 }));
  assert.equal(f.calls.length, 2);

  now += 4 * 60_000;
  const b = await searchOlx(P("cache test", { pages: 2 }));
  assert.equal(f.calls.length, 2, "second call is served from cache");
  assert.equal(a.cached, false, "the first search went to OLX");
  assert.equal(b.cached, true, "the repeat is reported as cached");
  assert.deepEqual({ ...b, cached: false }, a);

  // a different query/page is a different cache key
  await searchOlx(P("cache test", { pages: 2, priceFrom: 1 }));
  assert.equal(f.calls.length, 4);

  now += 5 * 60_000 + 1;
  await searchOlx(P("cache test", { pages: 2 }));
  assert.equal(f.calls.length, 6, "after 5 minutes OLX is asked again");
});

test("errors are not cached: the next search retries", async (t) => {
  const { searchOlx } = await fresh();
  let blocked = true;
  const f = fakeOlx(t, () => (blocked ? { status: 403 } : { ads: [ad(1)] }));
  await assert.rejects(searchOlx(P("retry after error")));
  blocked = false;
  const res = await searchOlx(P("retry after error"));
  assert.equal(f.calls.length, 2);
  assert.equal(res.items.length, 1);
});

test("category tree from the page names listing categories (with parent)", async (t) => {
  const { searchOlx, normalizeAd } = await fresh();
  const categories = {
    "1": { id: 1, name: "Електроніка", parentId: 0, path: "elektronika" },
    "2": { id: 2, name: "Телефони", parentId: 1, path: "elektronika/telefony" },
  };
  fakeOlx(t, () => ({ ads: [ad(1, { category: { id: 2 } }), ad(2, { category: { id: 1 } }), ad(3, { category: { id: 9 } })], categories }));
  const res = await searchOlx(P("categories test"));
  assert.deepEqual(res.items[0]!.category, { id: "olx:2", name: "Телефони", parent: "Електроніка", path: "elektronika/telefony" });
  assert.deepEqual(res.items[1]!.category, { id: "olx:1", name: "Електроніка", parent: null, path: "elektronika" });
  assert.deepEqual(res.items[2]!.category, { id: "olx:9", name: "Категорія 9", parent: null, path: null });
  // the tree stays loaded for later normalizeAd calls of the same module
  assert.equal(normalizeAd(ad(5, { category: { id: 2 } })).category?.name, "Телефони");
});

test("query with Cyrillic and odd characters reaches OLX as a safe slug", async (t) => {
  const { searchOlx } = await fresh();
  const f = fakeOlx(t, () => ({ ads: [] }));
  await searchOlx(P('Велосипед дитячий / 20" ?'));
  assert.equal(f.calls.length, 1);
  assert.equal(qOf(f.calls[0]!), 'велосипед-дитячий-20"');
  assert.equal(f.calls[0]!.search, "");
});

test("failed pages are counted so the UI can say the result is partial", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, (u) => (pageOf(u) === 3 ? { status: 500 } : { ads: [ad(`fp${pageOf(u)}`)], totalPages: 4 }));
  const r = await searchOlx(P("failed pages count", { pages: 4 }));
  assert.equal(r.failedPages, 1);
  assert.equal(r.items.length, 3);
});

test("no failed pages -> failedPages is 0", async (t) => {
  const { searchOlx } = await fresh();
  fakeOlx(t, () => ({ ads: [ad("ok1")] }));
  assert.equal((await searchOlx(P("all pages fine"))).failedPages, 0);
});

test("two searches for the same thing at the same time share one request to OLX", async (t) => {
  const { searchOlx } = await fresh();
  const stats = fakeOlx(t, () => ({ ads: [ad("shared")] }), 30);
  const [a, b] = await Promise.all([searchOlx(P("same time")), searchOlx(P("same time"))]);
  assert.equal(stats.calls.length, 1, "one fetch for both");
  assert.deepEqual(a.items, b.items);
});

test("a failed shared request is not remembered: the next search asks OLX again", async (t) => {
  const { searchOlx } = await fresh();
  let fail = true;
  const stats = fakeOlx(t, () => (fail ? { status: 502 } : { ads: [ad("retry")] }));
  await assert.rejects(searchOlx(P("retry after fail")), /502/);
  fail = false;
  assert.equal((await searchOlx(P("retry after fail"))).items.length, 1);
  assert.equal(stats.calls.length, 2);
});

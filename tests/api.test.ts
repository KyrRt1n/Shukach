/**
 * The HTTP API (server/app.ts) through app.request(), with global fetch mocked:
 * OLX pages, NBU rates and mono (OAuth + MCP) never leave the process.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import type { SearchResponse } from "../shared/types.ts";

// ---- env: read by app.ts / oauth.ts at import time, so it is set before any dynamic import ----
const dataDir = mkdtempSync(path.join(tmpdir(), "shukach-api-"));
const MONO = "http://mono.test";
process.env.DATA_DIR = dataDir;
process.env.MONO_ISSUER = MONO;
process.env.RATE_LIMIT = "1000";
for (const k of ["WEB_URL", "PUBLIC_URL", "TRUST_PROXY", "MAX_PAGES"]) delete process.env[k];

// ---- fetch mock ----
type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;
const calls: { url: URL; init?: RequestInit }[] = [];

function olxState(ads: any[], o: { total?: number; totalPages?: number } = {}) {
  return {
    listing: {
      listing: {
        ads,
        totalElements: o.total ?? 1234,
        totalPages: o.totalPages ?? 50,
        metaData: { facets: { region: [{ url: "ko/", label: "Київська область", count: 7 }] } },
      },
    },
  };
}
const olxHtml = (state: unknown) => `<html><script>window.__PRERENDERED_STATE__ = ${JSON.stringify(JSON.stringify(state))};</script></html>`;
const ad = (id: string, value: number | null, currencyCode = "UAH") => ({
  id,
  title: `Ad ${id}`,
  description: "",
  url: `https://www.olx.ua/d/${id}`,
  price: value == null ? {} : { regularPrice: { value, currencyCode } },
  params: [],
});
const qSlug = (url: URL) => decodeURIComponent(url.pathname.match(/\/q-([^/]*)\//)?.[1] ?? "");

/** default OLX: 50 pages, two ads per page (UAH and USD) */
const defaultOlx: Handler = (url) => {
  const p = url.searchParams.get("page") ?? "1";
  const slug = qSlug(url);
  return new Response(olxHtml(olxState([ad(`${slug}-${p}-a`, 1000), ad(`${slug}-${p}-b`, 100, "USD")])), {
    headers: { "content-type": "text/html" },
  });
};

/** mono: minimal OAuth revoke + MCP (JSON answers) */
const monoCalls: any[] = [];
let monoToolCall: (args: any) => unknown = () => ({ structuredContent: { products: [], hasMore: false } });
let monoMcpStatus = 200;
const MONO_TOOLS = [
  {
    name: "market__search_products",
    description: "Search products",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "number" }, offset: { type: "number" }, priceFromUah: { type: "number" } },
    },
  },
];
const defaultMono: Handler = (url, init) => {
  if (url.pathname === "/oauth/revoke") return new Response("");
  if (url.pathname === "/oauth/token") return Response.json({ error: "invalid_grant" }, { status: 400 });
  if (url.pathname !== "/mcp") return new Response("", { status: 404 });
  if (monoMcpStatus !== 200) return new Response("mono is down", { status: monoMcpStatus });
  const msg = JSON.parse(String(init?.body));
  if (msg.id === undefined) return new Response(null, { status: 202 });
  const ok = (result: unknown, headers: Record<string, string> = {}) => Response.json({ jsonrpc: "2.0", id: msg.id, result }, { headers });
  if (msg.method === "initialize") return ok({ protocolVersion: "2025-06-18", capabilities: {} }, { "mcp-session-id": "m1" });
  if (msg.method === "tools/list") return ok({ tools: MONO_TOOLS });
  monoCalls.push(msg.params);
  return ok(monoToolCall(msg.params.arguments));
};

let olx: Handler = defaultOlx;
let mono: Handler = defaultMono;
const nbu: Handler = () =>
  Response.json([
    { r030: 840, txt: "Долар США", rate: 40, cc: "USD" },
    { r030: 978, txt: "Євро", rate: 45, cc: "EUR" },
    { cc: "BAD", rate: "x" },
  ]);

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  calls.push({ url, init });
  if (url.hostname === "www.olx.ua") return olx(url, init);
  if (url.hostname === "bank.gov.ua") return nbu(url, init);
  if (url.origin === MONO) return mono(url, init);
  throw new Error(`unexpected network call in a test: ${url}`);
}) as typeof fetch;

const olxCalls = (q?: string) => calls.filter((c) => c.url.hostname === "www.olx.ua" && (q == null || qSlug(c.url) === q));

// ---- app instances: env is read at import time, so each env setup gets its own module instance ----
type App = typeof import("../server/app.ts").app;
let instance = 0;
async function loadApp(env: Record<string, string | undefined> = {}): Promise<App> {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const apply = (e: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(e)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  apply(env);
  try {
    return (await import(`../server/app.ts?instance=${++instance}`)).app as App;
  } finally {
    apply(saved);
  }
}

let app: App;
let oauth: typeof import("../server/mono/oauth.ts");

before(async () => {
  app = await loadApp();
  // same module instance app.ts uses (no query string)
  oauth = await import("../server/mono/oauth.ts");
  assert.equal(oauth.MONO_ISSUER, MONO);
});

after(() => {
  globalThis.fetch = realFetch;
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  calls.length = 0;
  monoCalls.length = 0;
  olx = defaultOlx;
  mono = defaultMono;
  monoMcpStatus = 200;
  monoToolCall = () => ({ structuredContent: { products: [], hasMore: false } });
});

const BASE = "http://localhost";
function search(params: Record<string, string>, headers: Record<string, string> = {}, a: App = app) {
  return a.request(`${BASE}/api/search?${new URLSearchParams(params)}`, { headers });
}
async function searchJson(params: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await search(params, headers);
  assert.equal(res.status, 200, `expected 200, got ${res.status}: ${await res.clone().text()}`);
  return { res, body: (await res.json()) as SearchResponse };
}

let sidN = 0;
/** a browser that has logged in to mono: returns its cookie header */
function loggedIn(): { cookie: string; sid: string } {
  const sid = `api-test-sid-${++sidN}-xxxxxxxxxxxxxxxx`;
  const s = oauth.getSession(sid);
  s.tokens = { access_token: "at", refresh_token: "rt", expires_at: Date.now() + 3600_000, client_id: "c" };
  return { cookie: `sid=${sid}`, sid };
}

// ======================================================================================

test("GET /api/health", async () => {
  const res = await app.request(`${BASE}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

describe("/api/search validation", () => {
  test("missing, empty, 1-char and whitespace-only q -> 400 with a Ukrainian error, no OLX request", async () => {
    for (const q of [undefined, "", "a", "   ", "  я  "]) {
      const res = await search(q == null ? {} : { q });
      assert.equal(res.status, 400, `q=${JSON.stringify(q)}`);
      assert.deepEqual(await res.json(), { error: "Запит занадто короткий" });
    }
    assert.equal(olxCalls().length, 0);
  });

  test("q is trimmed", async () => {
    const { body } = await searchJson({ q: "   trim me  " });
    assert.equal(body.query, "trim me");
    assert.ok(olxCalls("trim-me").length > 0, "OLX is asked for the trimmed query");
  });

  test("q is cut to 120 chars", async () => {
    const { body } = await searchJson({ q: "  " + "a".repeat(200) });
    assert.equal(body.query, "a".repeat(120));
    assert.ok(olxCalls("a".repeat(120)).length > 0);
  });

  test("cutting q to 120 chars doesn't break the OLX search when an emoji sits on the boundary", async () => {
    const { body } = await searchJson({ q: "b".repeat(119) + "😀 tail" });
    assert.equal(body.sources[0].ok, true, `olx error: ${body.sources[0].error}`);
  });

  test("pages: default 5, clamped to 1..MAX_PAGES (10 by default), bad values -> default", async () => {
    const cases: [string | undefined, number][] = [
      [undefined, 5],
      ["3", 3],
      ["100", 10],
      ["0", 1],
      ["-2", 5],
      ["abc", 5],
      ["", 5],
      ["Infinity", 5],
    ];
    for (const [pages, expected] of cases) {
      const q = `pages case ${pages ?? "none"}`.replace(/[^a-z0-9 ]/g, "x");
      calls.length = 0;
      await searchJson(pages == null ? { q } : { q, pages });
      assert.equal(olxCalls().length, expected, `pages=${pages}`);
    }
  });

  test("pages: MAX_PAGES env lowers the cap; OLX's own cap (25) can't be raised", async () => {
    try {
      process.env.MAX_PAGES = "3";
      await searchJson({ q: "max pages three", pages: "20" });
      assert.equal(olxCalls().length, 3);
      calls.length = 0;
      process.env.MAX_PAGES = "100";
      await searchJson({ q: "max pages hundred", pages: "100" });
      assert.equal(olxCalls().length, 25);
    } finally {
      delete process.env.MAX_PAGES;
    }
  });

  test("pages: a broken MAX_PAGES env falls back to the default instead of NaN", async () => {
    try {
      process.env.MAX_PAGES = "abc";
      await searchJson({ q: "max pages broken", pages: "5" });
      assert.equal(olxCalls().length, 5);
    } finally {
      delete process.env.MAX_PAGES;
    }
  });

  test("price filters: non-negative numbers are passed to OLX, bad ones ignored", async () => {
    await searchJson({ q: "price ok", priceFrom: "100", priceTo: "5000.5" });
    const u = olxCalls("price-ok")[0].url;
    assert.equal(u.searchParams.get("search[filter_float_price:from]"), "100");
    assert.equal(u.searchParams.get("search[filter_float_price:to]"), "5000.5");

    // distinct queries: olx.ts caches pages by URL
    let i = 0;
    for (const [from, to] of [
      ["abc", "-5"],
      ["", "NaN"],
      ["Infinity", "1e999"],
    ]) {
      calls.length = 0;
      await searchJson({ q: `price bad ${++i}`, priceFrom: from, priceTo: to });
      const bad = olxCalls()[0].url;
      assert.equal(bad.searchParams.get("search[filter_float_price:from]"), null, `priceFrom=${from}`);
      assert.equal(bad.searchParams.get("search[filter_float_price:to]"), null, `priceTo=${to}`);
    }
  });

  test("price 0 is a real filter", async () => {
    await searchJson({ q: "price zero", priceFrom: "0" });
    assert.equal(olxCalls()[0].url.searchParams.get("search[filter_float_price:from]"), "0");
  });

  test("owner whitelist: private/business pass, anything else is dropped", async () => {
    for (const [owner, expected] of [
      ["private", "private"],
      ["business", "business"],
      ["admin", null],
      ["PRIVATE", null],
    ] as const) {
      calls.length = 0;
      await searchJson({ q: `owner ${owner}`.toLowerCase(), owner });
      assert.equal(olxCalls()[0].url.searchParams.get("search[private_business]"), expected, owner);
    }
  });

  test("order whitelist: known orders map to OLX sort, unknown ones are dropped", async () => {
    for (const [order, expected] of [
      ["newest", "created_at:desc"],
      ["price_asc", "filter_float_price:asc"],
      ["price_desc", "filter_float_price:desc"],
      ["relevance", null],
      ["drop table", null],
      ["__proto__", null],
    ] as const) {
      calls.length = 0;
      await searchJson({ q: `order ${order}`.replace(/_/g, " "), order });
      assert.equal(olxCalls()[0].url.searchParams.get("search[order]"), expected, order);
    }
  });

  test("category and region reach OLX as path segments", async () => {
    await searchJson({ q: "path segs", category: "elektronika/telefony", region: "kiev" });
    assert.match(olxCalls()[0].url.pathname, /^\/uk\/elektronika\/telefony\/kiev\/q-path-segs\/$/);
  });

  test("unknown sources are dropped; default source is olx", async () => {
    const { body } = await searchJson({ q: "src filter", sources: "ebay,olx,,OLX,rozetka" });
    assert.deepEqual(
      body.sources.map((s) => s.source),
      ["olx"],
    );
    const { body: def } = await searchJson({ q: "src default" });
    assert.deepEqual(
      def.sources.map((s) => s.source),
      ["olx"],
    );
  });

  test("only unknown sources -> nothing is searched, still a valid answer", async () => {
    const { body } = await searchJson({ q: "src none", sources: "ebay" });
    assert.deepEqual(body.sources, []);
    assert.deepEqual(body.items, []);
    assert.equal(olxCalls().length, 0);
  });

  test("a source listed twice is searched once", async () => {
    const { body } = await searchJson({ q: "src twice", sources: "olx,olx" });
    assert.equal(body.sources.length, 1);
    assert.equal(new Set(body.items.map((i) => i.id)).size, body.items.length, "no duplicate items");
  });
});

describe("/api/search response", () => {
  test("shape: query, items, sources[], regions, tookMs", async () => {
    const { body } = await searchJson({ q: "shape phone", pages: "2" });
    assert.equal(body.query, "shape phone");
    assert.equal(body.items.length, 4, "2 pages x 2 ads");
    assert.deepEqual(body.sources, [{ source: "olx", ok: true, total: 1234, fetched: 4, extraQueries: [] }]);
    assert.deepEqual(body.regions, [{ slug: "ko", label: "Київська область", count: 7 }]);
    assert.equal(typeof body.tookMs, "number");
    assert.ok(body.tookMs >= 0);
    const it = body.items[0];
    assert.equal(it.source, "olx");
    assert.match(it.id, /^olx:/);
    assert.ok("priceUah" in it, "every item gets priceUah");
  });

  test("extraQueries lists the looser query sent for kit tokens like 2x16", async () => {
    const { body } = await searchJson({ q: "ram 2x16", pages: "1" });
    assert.deepEqual(body.sources[0].extraQueries, ["ram"]);
    assert.ok(olxCalls("ram").length > 0, "the loose query is fetched too");
  });

  test("priceUah: UAH as is, USD/EUR at the NBU rate (rounded), unknown currency or no price -> null", async () => {
    olx = () =>
      new Response(olxHtml(olxState([ad("1", 500), ad("2", 10.5, "USD"), ad("3", 2, "EUR"), ad("4", 5, "GBP"), ad("5", null)], { totalPages: 1 })));
    const { body } = await searchJson({ q: "rates check", pages: "1" });
    assert.deepEqual(
      body.items.map((i) => [i.id, i.price, i.currency, i.priceUah]),
      [
        ["olx:1", 500, "UAH", 500],
        ["olx:2", 10.5, "USD", 420],
        ["olx:3", 2, "EUR", 90],
        ["olx:4", 5, "GBP", null],
        ["olx:5", null, "UAH", null],
      ],
    );
  });

  test("OLX blocked (403): source ok:false with the error, request still 200", async () => {
    olx = () => new Response("blocked", { status: 403 });
    const { body } = await searchJson({ q: "olx blocked" });
    assert.deepEqual(body.sources, [{ source: "olx", ok: false, fetched: 0, error: "OLX заблокував запит (403). Спробуйте пізніше." }]);
    assert.deepEqual(body.items, []);
    assert.deepEqual(body.regions, []);
  });

  test("OLX 5xx, network error and a changed page layout are all source errors", async () => {
    const cases: [Handler, RegExp][] = [
      [() => new Response("", { status: 502 }), /^OLX відповів 502$/],
      [
        () => {
          throw new TypeError("fetch failed");
        },
        /^Не вдалося зʼєднатися з OLX$/,
      ],
      [
        () => {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        },
        /^OLX не відповів вчасно/,
      ],
      [() => new Response("<html>captcha</html>"), /__PRERENDERED_STATE__/],
      [() => new Response(olxHtml({ nothing: true })), /неочікувана структура/],
    ];
    let i = 0;
    for (const [handler, error] of cases) {
      olx = handler;
      const { body } = await searchJson({ q: `olx broken ${++i}` });
      assert.equal(body.sources[0].ok, false);
      assert.match(body.sources[0].error!, error);
      assert.equal(body.sources[0].fetched, 0);
    }
  });

  test("a failing later OLX page doesn't fail the search", async () => {
    olx = (url) => (url.searchParams.get("page") === "2" ? new Response("", { status: 500 }) : defaultOlx(url));
    const { body } = await searchJson({ q: "olx partial", pages: "3" });
    assert.equal(body.sources[0].ok, true);
    assert.equal(body.items.length, 4, "pages 1 and 3");
  });
});

describe("/api/search with mono sources", () => {
  test("monomarket without login -> not_connected, OLX still answers", async () => {
    const { res, body } = await searchJson({ q: "mono anon", sources: "olx,monomarket", pages: "1" });
    assert.deepEqual(
      body.sources.map((s) => s.source),
      ["olx", "monomarket"],
    );
    assert.equal(body.sources[0].ok, true);
    assert.deepEqual(body.sources[1], { source: "monomarket", ok: false, fetched: 0, error: "not_connected" });
    assert.ok(res.headers.get("set-cookie")?.startsWith("sid="), "a mono search gets a sid so login can follow");
    assert.equal(calls.filter((c) => c.url.origin === MONO).length, 0, "no mono request without tokens");
  });

  test("a cookie without tokens -> not_connected as well; the removed monobazar source is ignored", async () => {
    const cookie = "sid=unknown-but-wellformed-sid-000";
    const { res, body } = await searchJson({ q: "mono cookie", sources: "monomarket,monobazar" }, { cookie });
    assert.deepEqual(
      body.sources.map((s) => [s.source, s.error]),
      [["monomarket", "not_connected"]],
    );
    assert.equal(res.headers.get("set-cookie"), null, "a well-formed sid is kept, not replaced");
  });

  test("an olx-only search creates no session: no cookie is set, with or without one sent", async () => {
    const r1 = await search({ q: "no session" });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("set-cookie"), null);
    const sid = "olx-only-visitor-sid-0000000";
    const r2 = await search({ q: "no session" }, { cookie: `sid=${sid}` });
    assert.equal(r2.headers.get("set-cookie"), null);
    assert.equal(oauth.findSession(sid), undefined, "no server-side session for an olx-only visitor");
  });

  test("monomarket for a logged-in visitor: items with priceUah, pages halved, price filter passed", async () => {
    const { cookie } = loggedIn();
    monoToolCall = (args) => {
      const off = args.offset ?? 0;
      return {
        structuredContent: { products: [{ productId: off + 1, title: `M${off}`, priceUah: 999 }], total: 40, hasMore: true, nextOffset: off + 24 },
      };
    };
    const { body } = await searchJson({ q: "mono logged", sources: "monomarket", pages: "5", priceFrom: "100" }, { cookie });
    assert.deepEqual(body.sources, [{ source: "monomarket", ok: true, total: 40, fetched: 3 }]);
    assert.equal(monoCalls.length, 3, "ceil(5 / 2) pages");
    assert.deepEqual(monoCalls[0].arguments, { query: "mono logged", limit: 24, priceFromUah: 100 });
    assert.deepEqual(
      body.items.map((i) => [i.id, i.priceUah]),
      [
        ["monomarket:1", 999],
        ["monomarket:25", 999],
        ["monomarket:49", 999],
      ],
    );
  });

  test("mono failing doesn't fail the search: OLX items stay, mono gets an error", async () => {
    const { cookie } = loggedIn();
    monoMcpStatus = 500;
    const { body } = await searchJson({ q: "mono down", sources: "olx,monomarket", pages: "1" }, { cookie });
    assert.equal(body.sources[0].ok, true);
    assert.equal(body.items.length, 2);
    assert.equal(body.sources[1].ok, false);
    assert.match(body.sources[1].error!, /^mono MCP 500/);
  });

  test("mono tool error (isError) -> ok:false with mono's text", async () => {
    const { cookie } = loggedIn();
    monoToolCall = () => ({ isError: true, content: [{ type: "text", text: "Too many requests" }] });
    const { body } = await searchJson({ q: "mono iserror", sources: "monomarket" }, { cookie });
    assert.deepEqual(body.sources, [{ source: "monomarket", ok: false, error: "mono: Too many requests", fetched: 0 }]);
  });

  test("a dead mono login (401 + refresh rejected) -> session_expired, not «never logged in»", async () => {
    const { cookie, sid } = loggedIn();
    monoMcpStatus = 401;
    const { body } = await searchJson({ q: "mono dead", sources: "monomarket" }, { cookie });
    assert.equal(body.sources[0].error, "session_expired");
    assert.equal(oauth.findSession(sid)?.tokens, undefined, "tokens are dropped");
  });

  test("OLX down and mono up: mono items still come back", async () => {
    const { cookie } = loggedIn();
    olx = () => new Response("", { status: 403 });
    monoToolCall = () => ({ structuredContent: { products: [{ productId: 7, title: "x", priceUah: 1 }], hasMore: false } });
    const { body } = await searchJson({ q: "olx down mono up", sources: "olx,monomarket" }, { cookie });
    assert.equal(body.sources[0].ok, false);
    assert.equal(body.sources[1].ok, true);
    assert.deepEqual(
      body.items.map((i) => i.id),
      ["monomarket:7"],
    );
  });
});

describe("rate limit and client IP", () => {
  const hit = (a: App, xff?: string) => search({ q: "" }, xff ? { "x-forwarded-for": xff } : {}, a);

  test("429 after RATE_LIMIT requests from one client; invalid requests count too", async () => {
    const a = await loadApp({ RATE_LIMIT: "3", TRUST_PROXY: undefined });
    for (let i = 0; i < 3; i++) assert.equal((await hit(a)).status, 400, `request ${i + 1}`);
    const res = await hit(a);
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { error: "Забагато запитів, зачекайте хвилину" });
    // a valid search is limited too, before any OLX request
    calls.length = 0;
    assert.equal((await search({ q: "limited" }, {}, a)).status, 429);
    assert.equal(olxCalls().length, 0);
    // other endpoints are not behind the search limiter
    assert.equal((await a.request(`${BASE}/api/health`)).status, 200);
  });

  test("RATE_LIMIT unset / 0 / garbage falls back to 30", async () => {
    for (const v of [undefined, "0", "abc"]) {
      const a = await loadApp({ RATE_LIMIT: v });
      for (let i = 0; i < 30; i++) assert.equal((await hit(a)).status, 400, `RATE_LIMIT=${v} request ${i + 1}`);
      assert.equal((await hit(a)).status, 429, `RATE_LIMIT=${v}`);
    }
  });

  test("without TRUST_PROXY a spoofed X-Forwarded-For doesn't buy a new bucket", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const a = await loadApp({ RATE_LIMIT: "3", TRUST_PROXY: undefined });
    for (let i = 0; i < 3; i++) assert.equal((await hit(a, `10.0.0.${i}`)).status, 400);
    assert.equal((await hit(a, "10.0.0.99")).status, 429, "a new XFF value must not reset the limit");
    assert.equal((await hit(a)).status, 429, "same bucket as requests without XFF");
    assert.equal(warn.mock.callCount(), 1, "the missing TRUST_PROXY is warned about once");
    assert.match(String(warn.mock.calls[0].arguments[0]), /TRUST_PROXY/);
  });

  test("TRUST_PROXY=1: the rightmost hop is the client; the left part is ignored", async () => {
    const a = await loadApp({ RATE_LIMIT: "3", TRUST_PROXY: "1" });
    for (let i = 0; i < 3; i++) assert.equal((await hit(a, `spoof-${i}, 203.0.113.7`)).status, 400);
    assert.equal((await hit(a, "anything, 203.0.113.7")).status, 429, "same rightmost hop = same client");
    assert.equal((await hit(a, "203.0.113.7")).status, 429, "single hop = same client");
    assert.equal((await hit(a, "203.0.113.7, 203.0.113.8")).status, 400, "another client gets its own bucket");
    assert.equal((await hit(a)).status, 400, "no XFF: the socket address bucket");
  });

  test("TRUST_PROXY=2: the second hop from the right is the client", async () => {
    const a = await loadApp({ RATE_LIMIT: "2", TRUST_PROXY: "2" });
    assert.equal((await hit(a, "spoof-a, 198.51.100.1, 10.0.0.1")).status, 400);
    assert.equal((await hit(a, "spoof-b, 198.51.100.1, 10.0.0.2")).status, 400);
    assert.equal((await hit(a, "198.51.100.1, 10.0.0.3")).status, 429);
    assert.equal((await hit(a, "198.51.100.2, 10.0.0.1")).status, 400);
  });

  test("TRUST_PROXY negative or garbage behaves as unset", async (t) => {
    t.mock.method(console, "warn", () => {});
    for (const v of ["-1", "abc"]) {
      const a = await loadApp({ RATE_LIMIT: "1", TRUST_PROXY: v });
      assert.equal((await hit(a, "1.1.1.1")).status, 400);
      assert.equal((await hit(a, "2.2.2.2")).status, 429, `TRUST_PROXY=${v}`);
    }
  });
});

describe("/api/mono/*", () => {
  test("status without a session -> {connected:false}", async () => {
    const res = await app.request(`${BASE}/api/mono/status`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { connected: false });
    assert.equal(calls.length, 0);
  });

  test("status when logged in -> tools with name and schema only", async () => {
    const { cookie } = loggedIn();
    const res = await app.request(`${BASE}/api/mono/status`, { headers: { cookie } });
    assert.deepEqual(await res.json(), { connected: true, tools: [{ name: MONO_TOOLS[0].name, inputSchema: MONO_TOOLS[0].inputSchema }] });
  });

  test("status when mono is down: still connected (tokens kept), with the error", async () => {
    const { cookie, sid } = loggedIn();
    monoMcpStatus = 503;
    const body = await (await app.request(`${BASE}/api/mono/status`, { headers: { cookie } })).json();
    assert.equal(body.connected, true);
    assert.match(body.error, /^mono MCP 503/);
    assert.ok(oauth.findSession(sid)?.tokens);
  });

  test("logout without a session -> ok", async () => {
    const res = await app.request(`${BASE}/api/mono/logout`, { method: "POST" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  test("logout when logged in: session dropped, refresh token revoked at mono", async () => {
    const { cookie, sid } = loggedIn();
    const res = await app.request(`${BASE}/api/mono/logout`, { method: "POST", headers: { cookie } });
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(oauth.findSession(sid), undefined);
    const revoke = calls.find((c) => c.url.pathname === "/oauth/revoke");
    assert.ok(revoke, "revoke is called");
    const form = new URLSearchParams(String(revoke.init?.body));
    assert.equal(form.get("token"), "rt");
    assert.equal(form.get("client_id"), "c");
    const status = await (await app.request(`${BASE}/api/mono/status`, { headers: { cookie } })).json();
    assert.deepEqual(status, { connected: false });
  });

  test("logout is POST only (a GET from an <img> can't log you out)", async () => {
    const { cookie, sid } = loggedIn();
    const res = await app.request(`${BASE}/api/mono/logout`, { headers: { cookie } });
    assert.equal(res.status, 404);
    assert.ok(oauth.findSession(sid)?.tokens, "still logged in");
  });

  test("the dev-only /api/mono/raw route doesn't exist without WEB_URL", async () => {
    const { cookie } = loggedIn();
    const res = await app.request(`${BASE}/api/mono/raw?q=x`, { headers: { cookie } });
    assert.equal(res.status, 404);
    assert.equal(monoCalls.length, 0);
  });
});

describe("sid cookie", () => {
  const cookieOf = async (url: string, headers: Record<string, string> = {}, a: App = app) =>
    (await a.request(url, { headers })).headers.get("set-cookie");

  test("HttpOnly, SameSite=Lax, Path=/, 30 days, no Secure on plain http", async () => {
    const c = await cookieOf(`${BASE}/api/mono/status`);
    assert.ok(c, "a cookie is set");
    const [pair, ...attrs] = c.split(";").map((s) => s.trim());
    assert.match(pair, /^sid=[\w-]{20,}$/, "the value passes the server's own format check");
    const lower = attrs.map((a) => a.toLowerCase());
    assert.ok(lower.includes("httponly"), c);
    assert.ok(lower.includes("samesite=lax"), c);
    assert.ok(lower.includes("path=/"), c);
    assert.ok(lower.includes(`max-age=${30 * 24 * 3600}`), c);
    assert.ok(!lower.includes("secure"), `no Secure over http: ${c}`);
  });

  test("Secure over https: https URL, x-forwarded-proto https, or an https PUBLIC_URL", async () => {
    assert.match((await cookieOf("https://localhost/api/mono/status"))!, /;\s*Secure/i);
    assert.match((await cookieOf(`${BASE}/api/mono/status`, { "x-forwarded-proto": "https" }))!, /;\s*Secure/i);
    try {
      process.env.PUBLIC_URL = "https://shukach.example";
      assert.match((await cookieOf(`${BASE}/api/mono/status`))!, /;\s*Secure/i);
      process.env.PUBLIC_URL = "http://localhost:8787";
      assert.doesNotMatch((await cookieOf(`${BASE}/api/mono/status`, { "x-forwarded-proto": "https" }))!, /Secure/i, "PUBLIC_URL decides");
    } finally {
      delete process.env.PUBLIC_URL;
    }
  });

  test("a well-formed cookie is kept; a malformed one is replaced", async () => {
    assert.equal(await cookieOf(`${BASE}/api/mono/status`, { cookie: "sid=abcdefghijklmnopqrstuvwxyz" }), null);
    for (const bad of ["short", "../../../../etc/passwd/xxxxxxxx", "has space in it and is long enough", ""]) {
      const c = await cookieOf(`${BASE}/api/mono/status`, { cookie: `sid=${bad}` });
      assert.ok(c, `sid=${bad} is replaced`);
      assert.notEqual(c.split(";")[0], `sid=${bad}`);
    }
  });

  test("every new visitor gets a different sid", async () => {
    const a = await cookieOf(`${BASE}/api/mono/status`);
    const b = await cookieOf(`${BASE}/api/mono/status`);
    assert.notEqual(a!.split(";")[0], b!.split(";")[0]);
  });
});

describe("HTTP hardening", () => {
  test("security headers: CSP without inline scripts, no framing, nosniff", async () => {
    const res = await app.request(`${BASE}/api/health`);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), "no inline scripts allowed");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  });

  test("large JSON answers are compressed when the browser accepts it", async () => {
    const res = await search({ q: "compress me", pages: "3" }, { "accept-encoding": "gzip" });
    assert.equal(res.headers.get("content-encoding"), "gzip");
    const body = JSON.parse(await new Response(res.body!.pipeThrough(new DecompressionStream("gzip"))).text());
    assert.equal(body.query, "compress me");
  });

  test("a reversed price range is swapped, not sent to OLX as nonsense", async () => {
    await searchJson({ q: "reversed price", priceFrom: "5000", priceTo: "1000" });
    const u = olxCalls("reversed-price")[0]!.url;
    assert.equal(u.searchParams.get("search[filter_float_price:from]"), "1000");
    assert.equal(u.searchParams.get("search[filter_float_price:to]"), "5000");
  });

  test("an OLX timeout is shown in Ukrainian, not as a runtime message", async () => {
    olx = () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    };
    const { body } = await searchJson({ q: "slow olx" });
    assert.match(body.sources[0]!.error!, /^OLX не відповів вчасно/);
  });

  test("failed later OLX pages are reported as failedPages", async () => {
    olx = (url) => {
      const page = Number(url.searchParams.get("page") ?? 1);
      if (page === 2) return new Response("", { status: 500 });
      return new Response(olxHtml(olxState([ad(`fp-${page}`, 1000)], { total: 120, totalPages: 3 })));
    };
    const { body } = await searchJson({ q: "partial olx", pages: "3" });
    assert.equal(body.sources[0]!.failedPages, 1);
    assert.equal(body.sources[0]!.ok, true);
  });
});

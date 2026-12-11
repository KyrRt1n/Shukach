/**
 * server/mono/search.ts: picking the search tool from an unknown connector, reading its answer into Listing,
 * and searchMono's paging against a fake mono MCP server.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { startFakeMono, type FakeMono } from "./fixtures/fake-mono-mcp.ts";

let fake: FakeMono;
let dataDir: string;
let search: typeof import("../server/mono/search.ts");
let oauth: typeof import("../server/mono/oauth.ts");

before(async () => {
  fake = await startFakeMono();
  dataDir = mkdtempSync(path.join(tmpdir(), "shukach-msearch-"));
  process.env.MONO_ISSUER = fake.issuer;
  process.env.DATA_DIR = dataDir;
  oauth = await import("../server/mono/oauth.ts");
  search = await import("../server/mono/search.ts");
  assert.equal(oauth.MONO_ISSUER, fake.issuer, "must talk to the fake server, never to the real mono");
});

after(async () => {
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const str = { type: "string" };
const tool = (name: string, properties: Record<string, unknown> = { query: str }, description = "", extra: Record<string, unknown> = {}) => ({
  name,
  description,
  inputSchema: { type: "object", properties, ...extra },
});

describe("pickSearchTool", () => {
  const market = tool("market__search_products", { query: str }, "Search products in monomarket");

  test("prefers the product search tool over cart / order / own-ads tools", () => {
    const tools = [
      tool("cart__add_item", { productId: str }, "Add product to cart"),
      tool("orders__list", { status: str }, "List my orders"),
      market,
      tool("my_ads_search", { query: str }, "Search my bazar ads"),
    ];
    assert.equal(search.pickSearchTool(tools, "monomarket")?.name, "market__search_products");
  });

  test("cart/order/create/update/delete/my_ tools are penalised even if they mention search", () => {
    for (const name of ["cart__search", "orders__find", "create_search", "update_search", "delete_search", "my_search", "own_search"])
      assert.equal(search.pickSearchTool([tool(name, { query: str })], "monomarket"), null, name);
    // the penalty is strong enough to lose to a plain catalog search
    const cart = tool("cart__search_products", { query: str }, "search products in cart");
    const catalog = tool("catalog__search_products", { query: str }, "search products");
    assert.equal(search.pickSearchTool([cart, catalog], "monomarket")?.name, "catalog__search_products");
  });

  test("a tool without a string query param is never picked", () => {
    assert.equal(search.pickSearchTool([tool("search_products", { limit: { type: "number" } }, "Search products")], "monomarket"), null);
    assert.equal(search.pickSearchTool([{ name: "search_products", description: "Search products" }], "monomarket"), null, "no schema");
  });

  test("search + product words beat search alone; Ukrainian descriptions count", () => {
    const plain = tool("lookup", { query: str }, "search");
    const products = tool("find_offers", { query: str });
    assert.equal(search.pickSearchTool([plain, products], "monomarket")?.name, "find_offers");
    assert.equal(search.pickSearchTool([tool("t1", { q: str }, "Пошук товарів у каталозі")], "monomarket")?.name, "t1");
  });

  test("monomarket avoids Bazar tools (they manage the user's own ads)", () => {
    const bazar = tool("bazaar__search_ads", { query: str }, "Search ads on Bazar");
    assert.equal(search.pickSearchTool([market, bazar], "monomarket")?.name, "market__search_products");
    assert.equal(search.pickSearchTool([bazar], "monomarket"), null, "a bazar-only connector has nothing for monomarket");
  });

  test("an empty list gives null", () => {
    assert.equal(search.pickSearchTool([], "monomarket"), null);
  });

  test("tools with nothing search-like are not picked (the user's query must never go to an arbitrary tool)", () => {
    assert.equal(search.pickSearchTool([tool("get_profile", { id: str }, "Profile")], "monomarket"), null);
    assert.equal(search.pickSearchTool([tool("send_feedback", { text: str }, "Send feedback to support")], "monomarket"), null);
  });
});

describe("queryKey", () => {
  test("known query names win, in QUERY_KEYS order (not schema order)", () => {
    assert.equal(search.queryKey(tool("t", { text: str, query: str })), "query");
    assert.equal(search.queryKey(tool("t", { keyword: str, q: str })), "q");
    assert.equal(search.queryKey(tool("t", { searchQuery: str })), "searchQuery");
    assert.equal(search.queryKey(tool("t", { search_query: str, limit: { type: "number" } })), "search_query");
  });

  test("otherwise a required string param, then any string param", () => {
    assert.equal(search.queryKey(tool("t", { foo: str, bar: str }, "", { required: ["bar"] })), "bar");
    assert.equal(search.queryKey(tool("t", { n: { type: "number" }, foo: str }, "", { required: ["n"] })), "foo", "required but not a string");
    assert.equal(search.queryKey(tool("t", { n: { type: "number" }, foo: str })), "foo");
  });

  test("null when there is no string param or no schema", () => {
    assert.equal(search.queryKey(tool("t", { n: { type: "number" } })), null);
    assert.equal(search.queryKey(tool("t", {})), null);
    assert.equal(search.queryKey({ name: "t" }), null);
    assert.equal(search.queryKey(undefined), null);
  });
});

describe("resultPayload", () => {
  test("structuredContent wins over content", () => {
    assert.deepEqual(search.resultPayload({ structuredContent: { a: 1 }, content: [{ type: "text", text: '{"b":2}' }] }), { a: 1 });
  });

  test("first JSON text block is parsed; non-text blocks are ignored", () => {
    const r = {
      content: [
        { type: "image", data: "...", text: '{"img":1}' },
        { type: "text", text: "Found 2 products:" },
        { type: "text", text: '{"products":[]}' },
        { type: "text", text: '{"later":true}' },
      ],
    };
    assert.deepEqual(search.resultPayload(r), { products: [] });
  });

  test("plain text comes back joined", () => {
    assert.equal(
      search.resultPayload({
        content: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      }),
      "a\nb",
    );
  });

  test("empty / missing results don't throw", () => {
    assert.equal(search.resultPayload(null), "");
    assert.equal(search.resultPayload(undefined), "");
    assert.equal(search.resultPayload({}), "");
    assert.equal(search.resultPayload({ content: [] }), "");
  });
});

describe("findItems", () => {
  test("picks the biggest array of titled objects, wherever it is", () => {
    const payload = {
      meta: { tags: [{ title: "tag" }] },
      data: { results: [{ name: "a" }, { productName: "b" }, { title: "c" }] },
      ids: [1, 2, 3, 4, 5],
    };
    assert.deepEqual(
      search.findItems(payload).map((x) => x.name ?? x.productName ?? x.title),
      ["a", "b", "c"],
    );
  });

  test("non-item entries are filtered out of the array", () => {
    const items = search.findItems([{ title: "a" }, 1, null, "s", { foo: 1 }, { title: "" }, [{ title: "nested" }], { name: "b" }]);
    assert.deepEqual(items, [{ title: "a" }, { name: "b" }]);
  });

  test("a title of '' or null doesn't make an item, but a later key can", () => {
    assert.deepEqual(search.findItems([{ title: "" }]), []);
    assert.deepEqual(search.findItems([{ title: null, name: "x" }]), [{ title: null, name: "x" }]);
  });

  test("on a tie the first array found wins", () => {
    assert.deepEqual(search.findItems({ a: [{ title: "first" }], b: [{ title: "second" }] }), [{ title: "first" }]);
  });

  test("depth limit: an array nested 6 levels down is found, 7 is not", () => {
    const wrap = (v: unknown, levels: number) => {
      for (let i = 0; i < levels; i++) v = { k: v };
      return v;
    };
    const arr = [{ title: "deep" }];
    assert.equal(search.findItems(wrap(arr, 6)).length, 1);
    assert.equal(search.findItems(wrap(arr, 7)).length, 0);
  });

  test("non-objects give no items", () => {
    for (const v of [null, undefined, "text", 42, true]) assert.deepEqual(search.findItems(v), []);
  });
});

describe("normalizeMono", () => {
  test("maps a typical product object", () => {
    const l = search.normalizeMono(
      {
        productId: 77,
        title: "iPhone 15",
        description: "128 GB",
        bestPriceUah: 39999,
        photoUrl: "https://img/1.jpg",
        productUrl: "https://monomarket.ua/p/77",
        city: "Київ",
        createdAt: "2026-12-01",
        seller: { id: 5, name: "Store" },
        category: { name: "Смартфони" },
      },
      "monomarket",
      0,
    );
    assert.equal(l.id, "monomarket:77");
    assert.equal(l.source, "monomarket");
    assert.equal(l.title, "iPhone 15");
    assert.equal(l.description, "128 GB");
    assert.equal(l.price, 39999);
    assert.equal(l.currency, "UAH");
    assert.equal(l.image, "https://img/1.jpg");
    assert.equal(l.url, "https://monomarket.ua/p/77");
    assert.equal(l.city, "Київ");
    assert.equal(l.createdAt, "2026-12-01");
    assert.equal(l.sellerId, "monomarket:5");
    assert.equal(l.sellerName, "Store");
    assert.deepEqual(l.category, { id: "monomarket:Смартфони", name: "Смартфони", parent: null, path: null });
    assert.equal(l.isBusiness, true);
    assert.equal(l.condition, "new");
    assert.equal(l.delivery, true);
    assert.deepEqual(l.params, []);
  });

  test("price from the various keys and shapes", () => {
    const price = (o: object) => search.normalizeMono({ title: "t", ...o }, "monomarket", 0).price;
    assert.equal(price({ price: 100 }), 100);
    assert.equal(price({ priceUah: "1 299 грн" }), 1299);
    assert.equal(price({ price: "1 299,50" }), 1299.5);
    assert.equal(price({ price: { value: 250 } }), 250);
    assert.equal(price({ price: { amount: "300" } }), 300);
    assert.equal(price({ finalPrice: 10, salePrice: 20 }), 10, "earlier key in the list wins");
    assert.equal(price({ minPrice: 5 }), 5);
    assert.equal(price({ costUah: 42 }), 42, "unknown *cost* key is a fallback");
    assert.equal(price({ bestPriceUah: 0 }), 0, "0 is a price, not missing");
    assert.equal(price({}), null);
  });

  test("kopecks / cents / minor units are divided by 100", () => {
    const price = (o: object) => search.normalizeMono({ title: "t", ...o }, "monomarket", 0).price;
    assert.equal(price({ priceKopecks: 129900 }), 1299);
    assert.equal(price({ amountCents: 1050 }), 10.5);
    assert.equal(price({ priceMinor: 500 }), 5);
  });

  test("a kopecks field next to a plain price doesn't divide the plain price", () => {
    const l = search.normalizeMono({ title: "t", priceKopecks: 50000, price: 500 }, "monomarket", 0);
    assert.equal(l.price, 500);
  });

  test("a non-numeric price string is no price, not 0", () => {
    assert.equal(search.normalizeMono({ title: "t", price: "договірна" }, "monomarket", 0).price, null);
  });

  test("image: string, object with url, first of an array", () => {
    const img = (o: object) => search.normalizeMono({ title: "t", ...o }, "monomarket", 0).image;
    assert.equal(img({ image: "a.jpg" }), "a.jpg");
    assert.equal(img({ photo: { url: "b.jpg" } }), "b.jpg");
    assert.equal(img({ images: ["c.jpg", "d.jpg"] }), "c.jpg");
    assert.equal(img({ images: [{ url: "e.jpg" }] }), "e.jpg");
    assert.equal(img({ photoUrls: ["f.jpg"] }), "f.jpg");
    assert.equal(img({}), null);
  });

  test("url and id fallbacks; id falls back to the index", () => {
    const l = (o: object, i = 0) => search.normalizeMono({ title: "t", ...o }, "monomarket", i);
    assert.equal(l({ link: "https://l" }).url, "https://l");
    assert.equal(l({ deeplink: "https://d" }).url, "https://d");
    assert.equal(l({}).url, "");
    assert.equal(l({ sku: "S-1" }).id, "monomarket:S-1");
    assert.equal(l({ offerId: 9 }).id, "monomarket:9");
    assert.equal(l({ id: 0 }).id, "monomarket:0");
    assert.equal(l({}, 7).id, "monomarket:7");
  });

  test("seller and category fallbacks", () => {
    const l = (o: object) => search.normalizeMono({ title: "t", ...o }, "monomarket", 0);
    assert.equal(l({ merchantId: 3 }).sellerId, "monomarket:3");
    assert.equal(l({ merchant: { name: "M" } }).sellerName, "M");
    assert.equal(l({ shopName: "S" }).sellerName, "S");
    assert.equal(l({}).sellerId, null);
    assert.equal(l({}).sellerName, null);
    assert.equal(l({ categoryName: "Ноутбуки" }).category?.name, "Ноутбуки");
    assert.equal(l({ category: "TV" }).category?.id, "monomarket:TV");
    assert.equal(l({ category: { id: 5 } }).category, null, "a category object without a name");
    assert.equal(l({}).category, null);
  });

  test("currency from the item or the price object; UAH by default", () => {
    assert.equal(search.normalizeMono({ title: "t", currency: "USD" }, "monomarket", 0).currency, "USD");
    assert.equal(search.normalizeMono({ title: "t", price: { value: 1, currency: "EUR" } }, "monomarket", 0).currency, "EUR");
    assert.equal(search.normalizeMono({ title: "t" }, "monomarket", 0).currency, "UAH");
  });

  test("city from location", () => {
    assert.equal(search.normalizeMono({ title: "t", location: { city: "Львів" } }, "monomarket", 0).city, "Львів");
    assert.equal(search.normalizeMono({ title: "t", location: "Одеса" }, "monomarket", 0).city, "Одеса");
    assert.equal(search.normalizeMono({ title: "t" }, "monomarket", 0).city, null);
  });
});

describe("marketProduct", () => {
  const base = {
    productId: 123,
    title: "Навушники",
    priceUah: 1999,
    photoUrl: "https://img/p.jpg",
    productUrl: "https://monomarket.ua/product/123?utm_source=ai&utm_medium=mcp",
    availability: "available",
  };

  test("maps the market__search_products shape", () => {
    const l = search.marketProduct(base);
    assert.equal(l.id, "monomarket:123");
    assert.equal(l.source, "monomarket");
    assert.equal(l.title, "Навушники");
    assert.equal(l.price, 1999);
    assert.equal(l.currency, "UAH");
    assert.equal(l.image, "https://img/p.jpg");
    assert.equal(l.isBusiness, true);
    assert.equal(l.condition, "new");
    assert.equal(l.delivery, true);
    assert.deepEqual(l.category, { id: "monomarket", name: "monoмаркет", parent: null, path: null });
    assert.equal(l.priceIsFrom, false);
    assert.equal(l.discountPercent, undefined);
    assert.equal(l.rating, undefined);
  });

  test("utm tags are stripped from the product url", () => {
    assert.equal(search.marketProduct(base).url, "https://monomarket.ua/product/123");
    assert.equal(search.marketProduct({ ...base, productUrl: "https://m/p/1" }).url, "https://m/p/1", "no query: unchanged");
    assert.equal(search.marketProduct({ ...base, productUrl: "https://m/p/1?color=red" }).url, "https://m/p/1?color=red", "other params stay");
    assert.equal(search.marketProduct({ ...base, productUrl: undefined }).url, "");
  });

  test("utm tags after a real param are stripped and the real param kept", () => {
    assert.equal(search.marketProduct({ ...base, productUrl: "https://m/p/1?color=red&utm_source=ai" }).url, "https://m/p/1?color=red");
  });

  test("rating only with a count", () => {
    assert.deepEqual(search.marketProduct({ ...base, ratingOutOf5: 4.6, ratingCount: 31 }).rating, { value: 4.6, count: 31 });
    assert.equal(search.marketProduct({ ...base, ratingOutOf5: 5, ratingCount: 0 }).rating, undefined);
    assert.equal(search.marketProduct({ ...base, ratingOutOf5: 5 }).rating, undefined);
    assert.equal(search.marketProduct({ ...base, ratingCount: 3 }).rating, undefined, "no value");
    assert.equal(search.marketProduct({ ...base, ratingOutOf5: "4.5", ratingCount: 3 }).rating, undefined, "string value");
  });

  test("discount only when a positive number", () => {
    assert.equal(search.marketProduct({ ...base, discountPercent: 15 }).discountPercent, 15);
    assert.equal(search.marketProduct({ ...base, discountPercent: 0 }).discountPercent, undefined);
    assert.equal(search.marketProduct({ ...base, discountPercent: -5 }).discountPercent, undefined);
    assert.equal(search.marketProduct({ ...base, discountPercent: "15" }).discountPercent, undefined);
  });

  test("priceIsFrom is a boolean; non-number price is null; missing photo is null", () => {
    assert.equal(search.marketProduct({ ...base, priceIsFrom: true }).priceIsFrom, true);
    assert.equal(search.marketProduct({ ...base, priceIsFrom: 1 }).priceIsFrom, true);
    assert.equal(search.marketProduct({ ...base, priceUah: "1999" }).price, null);
    assert.equal(search.marketProduct({ ...base, priceUah: undefined }).price, null);
    assert.equal(search.marketProduct({ ...base, photoUrl: undefined }).image, null);
    assert.equal(search.marketProduct({ productId: 1 }).title, "");
  });
});

describe("searchMono", () => {
  let n = 0;
  /** logged-in visitor whose connector tools are already known (no tools/list) */
  function session(tools: any[]) {
    const s = oauth.getSession(`msearch-session-${++n}-xxxxxxxxxxxx`);
    s.tokens = { access_token: "at", refresh_token: "rt", expires_at: Date.now() + 3600_000, client_id: "c" };
    s.tools = tools;
    return s;
  }
  const fullSchema = {
    query: str,
    limit: { type: "number" },
    offset: { type: "number" },
    priceFromUah: { type: "number" },
    priceToUah: { type: "number" },
  };
  const market = (props: Record<string, unknown> = fullSchema) => tool("market__search_products", props, "Search products");
  const product = (id: number, extra: object = {}) => ({
    productId: id,
    title: `P${id}`,
    priceUah: id * 100,
    productUrl: `https://m/p/${id}`,
    ...extra,
  });
  const page = (products: object[], extra: object = {}) => ({ structuredContent: { products, total: 100, hasMore: true, ...extra } });
  const calls = () => fake.requests.filter((r) => r.method === "tools/call").map((r) => r.params);

  beforeEach(() => fake.reset());

  test("no usable search tool: an error, no tools/call", async () => {
    const tools = [tool("cart__add_item", { productId: str }, "Add to cart"), tool("orders__list", { status: str })];
    const r = await search.searchMono(session(tools), "monomarket", "x", { pages: 1 });
    assert.deepEqual(r.items, []);
    assert.equal(r.error, "Не знайдено інструмент пошуку в коннекторі mono");
    assert.equal(calls().length, 0);
  });

  test("the known market__search_products tool is used even if another one scores higher", async () => {
    const other = tool("catalog__search_products_offers", { query: str }, "search find products catalog offers");
    fake.onCall = () => page([product(1)], { hasMore: false });
    await search.searchMono(session([other, market()]), "monomarket", "x", { pages: 1 });
    assert.deepEqual(
      calls().map((c) => c.name),
      ["market__search_products"],
    );
  });

  test("args: query, limit 24 and UAH price range when the schema has them", async () => {
    fake.onCall = () => page([product(1)], { hasMore: false });
    await search.searchMono(session([market()]), "monomarket", "iphone 15", { pages: 1, priceFrom: 100, priceTo: 5000 });
    assert.deepEqual(calls()[0].arguments, { query: "iphone 15", limit: 24, priceFromUah: 100, priceToUah: 5000 });
  });

  test("args: priceFrom 0 is sent; missing prices are not", async () => {
    fake.onCall = () => page([], { hasMore: false });
    await search.searchMono(session([market()]), "monomarket", "x", { pages: 1, priceFrom: 0 });
    assert.deepEqual(calls()[0].arguments, { query: "x", limit: 24, priceFromUah: 0 });
  });

  test("args: nothing beyond the query when the schema doesn't have it", async () => {
    fake.onCall = () => page([], { hasMore: false });
    await search.searchMono(session([market({ q: str })]), "monomarket", "x", { pages: 1, priceFrom: 1, priceTo: 2 });
    assert.deepEqual(calls()[0].arguments, { q: "x" });
  });

  test("args: a schema-less known tool still gets `query`", async () => {
    fake.onCall = () => page([], { hasMore: false });
    await search.searchMono(session([{ name: "market__search_products" }]), "monomarket", "x", { pages: 1 });
    assert.deepEqual(calls()[0].arguments, { query: "x" });
  });

  test("pagination follows nextOffset, at most 4 pages however many are asked", async () => {
    fake.onCall = (p) => {
      const off = p.arguments.offset ?? 0;
      return page([product(off + 1), product(off + 2), product(off + 3)], { nextOffset: off + 24, total: off ? 999 : 100 });
    };
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 10 });
    assert.deepEqual(
      calls().map((c) => c.arguments.offset),
      [undefined, 24, 48, 72],
    );
    assert.equal(r.items.length, 12);
    assert.equal(r.total, 100, "total comes from the first page");
    assert.equal(r.error, undefined);
  });

  test("pagination stops at `pages`", async () => {
    fake.onCall = (p) => page([product((p.arguments.offset ?? 0) + 1)], { nextOffset: (p.arguments.offset ?? 0) + 24 });
    await search.searchMono(session([market()]), "monomarket", "x", { pages: 2 });
    assert.equal(calls().length, 2);
    fake.reset();
    fake.onCall = () => page([product(1)], { nextOffset: 24 });
    await search.searchMono(session([market()]), "monomarket", "x", { pages: 1 });
    assert.equal(calls().length, 1);
  });

  test("pagination stops on hasMore:false, a missing nextOffset, or a schema without offset", async () => {
    const cases: [string, object, Record<string, unknown>][] = [
      ["hasMore false", { hasMore: false, nextOffset: 24 }, fullSchema],
      ["nextOffset missing", { hasMore: true }, fullSchema],
      ["nextOffset null", { hasMore: true, nextOffset: null }, fullSchema],
      ["no offset in schema", { hasMore: true, nextOffset: 24 }, { query: str }],
    ];
    for (const [label, extra, props] of cases) {
      fake.reset();
      fake.onCall = () => page([product(1)], extra);
      await search.searchMono(session([market(props)]), "monomarket", "x", { pages: 4 });
      assert.equal(calls().length, 1, label);
    }
  });

  test("duplicates across pages are dropped by id", async () => {
    fake.onCall = (p) =>
      p.arguments.offset ? page([product(3), product(4)], { hasMore: false }) : page([product(1), product(2), product(3)], { nextOffset: 3 });
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 4 });
    assert.deepEqual(
      r.items.map((i) => i.id),
      ["monomarket:1", "monomarket:2", "monomarket:3", "monomarket:4"],
    );
  });

  test("unavailable products are dropped, other availability values kept", async () => {
    fake.onCall = () =>
      page(
        [product(1, { availability: "available" }), product(2, { availability: "unavailable" }), product(3), product(4, { availability: "limited" })],
        { hasMore: false },
      );
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 1 });
    assert.deepEqual(
      r.items.map((i) => i.id),
      ["monomarket:1", "monomarket:3", "monomarket:4"],
    );
  });

  test("products come out as market listings (utm stripped)", async () => {
    fake.onCall = () => page([product(5, { productUrl: "https://m/p/5?utm_source=ai", discountPercent: 10 })], { hasMore: false });
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 1 });
    assert.equal(r.items[0].url, "https://m/p/5");
    assert.equal(r.items[0].price, 500);
    assert.equal(r.items[0].discountPercent, 10);
  });

  test("JSON in a text block works as well as structuredContent", async () => {
    fake.onCall = () => ({ content: [{ type: "text", text: JSON.stringify({ products: [product(1)], total: 1, hasMore: false }) }] });
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 1 });
    assert.deepEqual(
      r.items.map((i) => i.id),
      ["monomarket:1"],
    );
    assert.equal(r.total, 1);
  });

  test("a non-numeric total is left undefined", async () => {
    fake.onCall = () => page([product(1)], { hasMore: false, total: "many" });
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 1 });
    assert.equal(r.total, undefined);
  });

  test("isError on the first page -> error with the tool's text (cut to 200)", async () => {
    fake.onCall = () => ({ isError: true, content: [{ type: "text", text: "Rate limit exceeded " + "!".repeat(300) }] });
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 4 });
    assert.deepEqual(r.items, []);
    assert.ok(r.error!.startsWith("mono: Rate limit exceeded"), r.error);
    assert.equal(r.error!.length, "mono: ".length + 200);
    assert.equal(calls().length, 1, "no more pages after an error");
  });

  test("isError without content still gives an error", async () => {
    fake.onCall = () => ({ isError: true });
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 1 });
    assert.equal(r.error, "mono: ");
  });

  test("isError on a later page keeps what we have, without an error", async () => {
    fake.onCall = (p) =>
      p.arguments.offset
        ? { isError: true, content: [{ type: "text", text: "too many requests" }] }
        : page([product(1), product(2)], { nextOffset: 24 });
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 4 });
    assert.deepEqual(
      r.items.map((i) => i.id),
      ["monomarket:1", "monomarket:2"],
    );
    assert.equal(r.error, undefined);
    assert.equal(r.total, 100);
    assert.equal(calls().length, 2, "stops after the failed page");
  });

  test("isError on a later page after an empty first page is still an error", async () => {
    fake.onCall = (p) => (p.arguments.offset ? { isError: true, content: [{ type: "text", text: "boom" }] } : page([], { nextOffset: 24 }));
    const r = await search.searchMono(session([market()]), "monomarket", "x", { pages: 4 });
    assert.equal(r.error, "mono: boom");
  });

  test("unknown answer shape from a heuristically picked tool: biggest titled array, normalized", async () => {
    const goods = tool("catalog__find_goods", { text: str, offset: { type: "number" } }, "Find products");
    fake.onCall = (p) =>
      p.arguments.offset
        ? { content: [{ type: "text", text: JSON.stringify({ data: { results: [{ name: "Third" }] } }) }] }
        : {
            content: [
              {
                type: "text",
                text: JSON.stringify({ data: { results: [{ id: "a", name: "Phone", price: 100 }, { name: "No id" }] }, nextOffset: 2 }),
              },
            ],
          };
    const r = await search.searchMono(session([goods]), "monomarket", "телефон", { pages: 4 });
    assert.deepEqual(calls()[0].arguments, { text: "телефон" });
    assert.deepEqual(
      r.items.map((i) => [i.id, i.title, i.price]),
      [
        ["monomarket:a", "Phone", 100],
        ["monomarket:1", "No id", null],
        ["monomarket:2", "Third", null],
      ],
      "items without an id get a running index, unique across pages",
    );
  });

  test("a JSON-RPC error from the tool call is thrown (the API turns it into a source error)", async () => {
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: r.id, error: { code: -32602, message: "bad args" } }));
      return true;
    };
    await assert.rejects(search.searchMono(session([market()]), "monomarket", "x", { pages: 1 }), { message: "mono MCP: bad args" });
  });

  test("tools are listed once from the connector when the session has none", async () => {
    const s = session([]);
    s.tools = undefined;
    fake.onCall = () => page([product(1)], { hasMore: false });
    await search.searchMono(s, "monomarket", "x", { pages: 1 });
    await search.searchMono(s, "monomarket", "y", { pages: 1 });
    assert.equal(fake.requests.filter((r) => r.method === "tools/list").length, 1);
    assert.equal(calls().length, 2);
  });
});

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { ServerSearchParams } from "../shared/types.ts";
import { PICKUP, buildOlxUrl, extractState, normalizeAd, querySlug, queryVariants } from "../server/olx.ts";

test("pickup is read from the seller's text", () => {
  for (const t of ["Тільки самовивіз", "есть самовывоз", "можлива особиста зустріч у Бучі", "можна забрати на Оболоні", "передам при встрече"])
    assert.ok(PICKUP.test(t.toLowerCase()), t);
  for (const t of ["Відправлю Новою поштою", "Доставка по Україні", "зустрічайте новинку"]) assert.ok(!PICKUP.test(t.toLowerCase()), t);
});

test("delivery is not set just because OLX sends empty delivery objects", () => {
  const base = { id: 1, title: "x", url: "", price: {}, params: [] };
  const off = normalizeAd({
    ...base,
    safedeal: { allowed_quantity: [] },
    payAndShip: { sellerPaidDeliveryEnabled: false },
    delivery: { rock: { active: false } },
  });
  const on = normalizeAd({ ...base, safedeal: { allowed_quantity: [1, 2] } });
  assert.equal(off.delivery, false);
  assert.equal(on.delivery, true);
});

// ---------------------------------------------------------------- querySlug

describe("querySlug", () => {
  test("lowercases and joins words with dashes", () => {
    assert.equal(querySlug("iPhone 13 Pro"), "iphone-13-pro");
  });

  test("trims, collapses whitespace runs and strips edge dashes", () => {
    assert.equal(querySlug("   iphone \t 13\n  "), "iphone-13");
    assert.equal(querySlug("-iphone-"), "iphone");
    assert.equal(querySlug("a - b"), "a-b", "dashes around spaces collapse into one");
    assert.equal(querySlug("a---b"), "a-b");
  });

  test("URL-special characters / \\ ? # & become separators, never reach the URL raw", () => {
    assert.equal(querySlug("a/b\\c?d#e&f"), "a-b-c-d-e-f");
    assert.equal(querySlug("rtx 3060 / 3070"), "rtx-3060-3070");
    assert.equal(querySlug("?#&/"), "", "only separators -> empty slug");
  });

  test("Cyrillic is lowercased and percent-encoded", () => {
    const s = querySlug("Нива 4x4");
    assert.equal(s, encodeURIComponent("нива-4x4"));
    assert.equal(decodeURIComponent(s), "нива-4x4");
    assert.equal(decodeURIComponent(querySlug("ВЕЛОСИПЕД Ґрант Їжак")), "велосипед-ґрант-їжак");
  });

  test("other odd characters are percent-encoded, not dropped", () => {
    assert.equal(querySlug("100%"), "100%25");
    assert.equal(querySlug("c++"), "c%2B%2B");
    assert.equal(querySlug('a"b'), "a%22b");
    assert.equal(querySlug("a=b;c"), "a%3Db%3Bc");
  });

  test("empty query gives an empty slug", () => {
    assert.equal(querySlug(""), "");
    assert.equal(querySlug("   "), "");
  });
});

// ---------------------------------------------------------------- buildOlxUrl

describe("buildOlxUrl", () => {
  const P = (extra: Partial<ServerSearchParams> = {}): ServerSearchParams => ({ q: "iphone 13", pages: 1, sources: ["olx"], ...extra });
  const parse = (u: string) => new URL(u);

  test("plain query goes to /uk/list/q-<slug>/ without params", () => {
    assert.equal(buildOlxUrl(P(), 1), "https://www.olx.ua/uk/list/q-iphone-13/");
  });

  test("page param only for pages after the first", () => {
    assert.equal(parse(buildOlxUrl(P(), 1)).searchParams.has("page"), false);
    assert.equal(parse(buildOlxUrl(P(), 0)).searchParams.has("page"), false);
    assert.equal(parse(buildOlxUrl(P(), 2)).searchParams.get("page"), "2");
    assert.equal(parse(buildOlxUrl(P(), 25)).searchParams.get("page"), "25");
  });

  test("valid category and region slugs become path segments in category/region order", () => {
    const cat = "elektronika/telefony-i-aksesuary/mobilnye-telefony-smartfony";
    assert.equal(parse(buildOlxUrl(P({ category: cat }), 1)).pathname, `/uk/${cat}/q-iphone-13/`);
    assert.equal(parse(buildOlxUrl(P({ region: "kiev" }), 1)).pathname, "/uk/kiev/q-iphone-13/");
    assert.equal(parse(buildOlxUrl(P({ category: cat, region: "ko" }), 1)).pathname, `/uk/${cat}/ko/q-iphone-13/`);
  });

  test("invalid category / region slugs are ignored (no path injection)", () => {
    const bad = ["../admin", "Elektronika", "a//b", "/kiev", "kiev/", "a b", "kiev?x=1", "kiev#x", "київ", "a_b", "a.b", ""];
    for (const s of bad) {
      assert.equal(parse(buildOlxUrl(P({ category: s }), 1)).pathname, "/uk/list/q-iphone-13/", `category ${JSON.stringify(s)}`);
      assert.equal(parse(buildOlxUrl(P({ region: s }), 1)).pathname, "/uk/list/q-iphone-13/", `region ${JSON.stringify(s)}`);
    }
    // a bad region does not drop a good category and vice versa
    assert.equal(parse(buildOlxUrl(P({ category: "elektronika", region: "../x" }), 1)).pathname, "/uk/elektronika/q-iphone-13/");
    assert.equal(parse(buildOlxUrl(P({ category: "../x", region: "kiev" }), 1)).pathname, "/uk/kiev/q-iphone-13/");
  });

  test("price range, owner and order become OLX search[] params", () => {
    const sp = parse(buildOlxUrl(P({ priceFrom: 1000, priceTo: 20000, owner: "private", order: "price_asc" }), 3)).searchParams;
    assert.equal(sp.get("search[filter_float_price:from]"), "1000");
    assert.equal(sp.get("search[filter_float_price:to]"), "20000");
    assert.equal(sp.get("search[private_business]"), "private");
    assert.equal(sp.get("search[order]"), "filter_float_price:asc");
    assert.equal(sp.get("page"), "3");
  });

  test("price 0 is a real bound, not 'unset'", () => {
    const sp = parse(buildOlxUrl(P({ priceFrom: 0, priceTo: 0 }), 1)).searchParams;
    assert.equal(sp.get("search[filter_float_price:from]"), "0");
    assert.equal(sp.get("search[filter_float_price:to]"), "0");
  });

  test("each order maps to OLX's sort key; relevance / missing order adds nothing", () => {
    const order = (o?: ServerSearchParams["order"]) => parse(buildOlxUrl(P({ order: o }), 1)).searchParams.get("search[order]");
    assert.equal(order("newest"), "created_at:desc");
    assert.equal(order("price_asc"), "filter_float_price:asc");
    assert.equal(order("price_desc"), "filter_float_price:desc");
    assert.equal(order("relevance"), null);
    assert.equal(order(undefined), null);
  });

  test("business owner filter", () => {
    assert.equal(parse(buildOlxUrl(P({ owner: "business" }), 1)).searchParams.get("search[private_business]"), "business");
  });

  test("Cyrillic query stays percent-encoded in the path and round-trips", () => {
    const u = parse(buildOlxUrl(P({ q: "Відеокарта RTX 3060" }), 1));
    assert.equal(u.host, "www.olx.ua");
    assert.match(u.pathname, /^\/uk\/list\/q-[A-Za-z0-9%-]+\/$/);
    assert.equal(decodeURIComponent(u.pathname), "/uk/list/q-відеокарта-rtx-3060/");
  });

  test("odd characters in the query can't add path segments, params or a fragment", () => {
    const u = parse(buildOlxUrl(P({ q: "a/../b?page=9#frag&x=1" }), 1));
    assert.equal(u.hash, "");
    assert.equal(u.search, "");
    assert.equal(u.pathname.split("/").length, 5, `pathname ${u.pathname}`); // "", uk, list, q-…, ""
    assert.ok(u.pathname.startsWith("/uk/list/q-"), u.pathname);
  });
});

// ---------------------------------------------------------------- extractState

describe("extractState", () => {
  const page = (state: unknown, before = "", after = "") =>
    `<html><head>${before}<script>window.__PRERENDERED_STATE__ = ${JSON.stringify(JSON.stringify(state))};</script>${after}</head></html>`;

  test("parses the double-encoded JSON state", () => {
    const state = { listing: { listing: { ads: [{ id: 1, title: "x" }], totalElements: 1 } } };
    assert.deepEqual(extractState(page(state)), state);
  });

  test("honours escapes inside the string literal: quotes, backslashes, newlines, unicode", () => {
    const state = {
      title: 'Продам "iPhone" 13',
      path: "C:\\temp\\x",
      tricky: '\\"',
      endsWithBackslash: "abc\\",
      text: "рядок 1\nрядок 2\t✓",
      html: "<b>bold</b></script>",
      emoji: "😀",
      ctrl: "\u0001",
    };
    assert.deepEqual(extractState(page(state)), state);
  });

  test("stops at the end of the literal, ignoring scripts and quotes after it", () => {
    const state = { a: 1 };
    const html = page(state, `<script>var x = "before";</script>`, `<script>window.other = "x\\"y";</script>`);
    assert.deepEqual(extractState(html), state);
  });

  test("works without spaces around '='", () => {
    const html = `<script>window.__PRERENDERED_STATE__=${JSON.stringify(JSON.stringify({ ok: true }))}</script>`;
    assert.deepEqual(extractState(html), { ok: true });
  });

  test("a page without the marker throws a readable Ukrainian error", () => {
    assert.throws(() => extractState("<html><body>Доступ заборонено</body></html>"), {
      message: /на сторінці немає __PRERENDERED_STATE__/,
    });
    assert.throws(() => extractState(""), /OLX: на сторінці немає __PRERENDERED_STATE__/);
  });

  test("a truncated literal throws instead of returning garbage", () => {
    const full = page({ listing: { listing: { ads: [{ id: 1, title: "довга назва оголошення" }] } } });
    const cut = full.slice(0, full.indexOf("__PRERENDERED_STATE__") + 60);
    assert.throws(() => extractState(cut), SyntaxError);
  });
});

// ---------------------------------------------------------------- normalizeAd

const AD = {
  id: 123456,
  title: "  iPhone 13 128GB  ",
  description: "Стан ідеальний.<br>Батарея 90%<br />Торг &amp; обмін<p>&quot;Оригінал&quot; &lt;100%&gt; it&#39;s</p>",
  url: "https://www.olx.ua/d/uk/obyavlenie/iphone-13-IDxyz.html",
  price: { regularPrice: { value: 16000, currencyCode: "UAH", negotiable: true }, exchange: true, free: false },
  photos: ["https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=1000x700", "https://x/second;s=1000x700"],
  location: { cityName: "Київ", regionName: "Київська область" },
  isBusiness: false,
  isPromoted: false,
  createdTime: "2026-11-01T10:00:00+02:00",
  pushupTime: "2026-11-05T10:00:00+02:00",
  lastRefreshTime: "2026-11-03T10:00:00+02:00",
  user: { id: 777, name: "Олег", company_name: "" },
  params: [
    { key: "state", name: "Стан", value: "Вживане", normalizedValue: "used" },
    { key: "memory", name: "Вбудована пам'ять", value: "128 ГБ", normalizedValue: "128" },
    { key: "empty", name: "Порожній", value: "" },
  ],
  category: { id: 99999991 },
};

describe("normalizeAd", () => {
  test("maps a full OLX ad to a Listing", () => {
    const l = normalizeAd(AD);
    assert.equal(l.id, "olx:123456");
    assert.equal(l.source, "olx");
    assert.equal(l.title, "iPhone 13 128GB", "title is trimmed");
    assert.equal(l.url, AD.url);
    assert.equal(l.price, 16000);
    assert.equal(l.currency, "UAH");
    assert.equal(l.negotiable, true);
    assert.equal(l.exchange, true);
    assert.equal(l.free, false);
    assert.equal(l.city, "Київ");
    assert.equal(l.region, "Київська область");
    assert.equal(l.isBusiness, false);
    assert.equal(l.isPromoted, false);
    assert.equal(l.condition, "used");
    assert.equal(l.createdAt, AD.createdTime);
    assert.equal(l.refreshedAt, AD.pushupTime, "pushupTime wins over lastRefreshTime");
    assert.equal(l.sellerId, "olx:777");
    assert.equal(l.sellerName, "Олег");
    assert.equal(l.delivery, false);
    assert.equal(l.pickup, false);
    assert.deepEqual(l.params, [{ name: "Вбудована пам'ять", value: "128 ГБ" }]);
  });

  test("minimal ad with nothing optional does not throw and gives neutral defaults", () => {
    const l = normalizeAd({ id: 5 });
    assert.equal(l.id, "olx:5");
    assert.equal(l.title, "");
    assert.equal(l.description, "");
    assert.equal(l.price, null);
    assert.equal(l.currency, "UAH");
    assert.equal(l.negotiable, false);
    assert.equal(l.exchange, false);
    assert.equal(l.free, false);
    assert.equal(l.image, null);
    assert.equal(l.city, null);
    assert.equal(l.region, null);
    assert.equal(l.isBusiness, false);
    assert.equal(l.isPromoted, false);
    assert.equal(l.condition, null);
    assert.equal(l.createdAt, null);
    assert.equal(l.refreshedAt, null);
    assert.equal(l.sellerId, null);
    assert.equal(l.sellerName, null);
    assert.equal(l.delivery, false);
    assert.equal(l.pickup, false);
    assert.deepEqual(l.params, []);
    assert.equal(l.category, null);
  });

  test("null title/description become empty strings, not 'null'", () => {
    const l = normalizeAd({ id: 1, title: null, description: null });
    assert.equal(l.title, "");
    assert.equal(l.description, "");
  });

  describe("price", () => {
    test("foreign currency is kept as is", () => {
      const l = normalizeAd({ id: 1, price: { regularPrice: { value: 400, currencyCode: "USD" } } });
      assert.equal(l.price, 400);
      assert.equal(l.currency, "USD");
    });

    test("missing currency code defaults to UAH", () => {
      assert.equal(normalizeAd({ id: 1, price: { regularPrice: { value: 5 } } }).currency, "UAH");
    });

    test("price 0 is a price, non-numeric value is no price", () => {
      assert.equal(normalizeAd({ id: 1, price: { regularPrice: { value: 0 } } }).price, 0);
      assert.equal(normalizeAd({ id: 1, price: { regularPrice: { value: "16000" } } }).price, null);
      assert.equal(normalizeAd({ id: 1, price: { regularPrice: { value: null } } }).price, null);
      assert.equal(normalizeAd({ id: 1, price: { regularPrice: null } }).price, null);
      assert.equal(normalizeAd({ id: 1, price: null }).price, null);
    });

    test("free ('Віддам безкоштовно') and exchange flags", () => {
      const free = normalizeAd({ id: 1, price: { free: true } });
      assert.equal(free.free, true);
      assert.equal(free.price, null);
      assert.equal(normalizeAd({ id: 1, price: { exchange: 1 } }).exchange, true, "truthy is coerced to boolean");
      assert.equal(normalizeAd({ id: 1, price: { regularPrice: { value: 1, negotiable: false } } }).negotiable, false);
    });
  });

  describe("photo", () => {
    test("first photo is rewritten to the 480x360 size", () => {
      assert.equal(normalizeAd(AD).image, "https://ireland.apollo.olxcdn.com/v1/files/abc/image;s=480x360");
      assert.equal(normalizeAd({ id: 1, photos: ["https://x/img;s=3000x2000;q=80"] }).image, "https://x/img;s=480x360;q=80");
    });

    test("URL without a size is kept as is", () => {
      assert.equal(normalizeAd({ id: 1, photos: ["https://x/img.jpg"] }).image, "https://x/img.jpg");
    });

    test("no photos -> null", () => {
      assert.equal(normalizeAd({ id: 1, photos: [] }).image, null);
      assert.equal(normalizeAd({ id: 1, photos: [""] }).image, null);
      assert.equal(normalizeAd({ id: 1 }).image, null);
    });
  });

  test("condition comes from the 'state' param's normalizedValue", () => {
    const cond = (v: unknown) => normalizeAd({ id: 1, params: [{ key: "state", name: "Стан", value: "x", normalizedValue: v }] }).condition;
    assert.equal(cond("new"), "new");
    assert.equal(cond("used"), "used");
    assert.equal(cond("damaged"), null);
    assert.equal(cond(undefined), null);
    // a different param with normalizedValue "new" is not the condition
    assert.equal(normalizeAd({ id: 1, params: [{ key: "type", name: "Тип", value: "Новий", normalizedValue: "new" }] }).condition, null);
  });

  test("isPromoted from isPromoted or promotion.top_ad", () => {
    assert.equal(normalizeAd({ id: 1, isPromoted: true }).isPromoted, true);
    assert.equal(normalizeAd({ id: 1, promotion: { top_ad: true } }).isPromoted, true);
    assert.equal(normalizeAd({ id: 1, isPromoted: false, promotion: { top_ad: false, highlighted: true } }).isPromoted, false);
    assert.equal(normalizeAd({ id: 1, promotion: {} }).isPromoted, false);
  });

  test("isBusiness is a boolean", () => {
    assert.equal(normalizeAd({ id: 1, isBusiness: true }).isBusiness, true);
    assert.equal(normalizeAd({ id: 1, isBusiness: undefined }).isBusiness, false);
  });

  test("refreshedAt falls back to lastRefreshTime", () => {
    assert.equal(normalizeAd({ id: 1, lastRefreshTime: "2026-01-01" }).refreshedAt, "2026-01-01");
  });

  describe("seller", () => {
    test("company name wins over person name", () => {
      const l = normalizeAd({ id: 1, user: { id: 5, name: "Іван", company_name: "ТОВ Ромашка" } });
      assert.equal(l.sellerName, "ТОВ Ромашка");
      assert.equal(l.sellerId, "olx:5");
    });

    test("empty names -> null; id 0 is still an id", () => {
      const l = normalizeAd({ id: 1, user: { id: 0, name: "", company_name: "" } });
      assert.equal(l.sellerName, null);
      assert.equal(l.sellerId, "olx:0");
    });

    test("no user -> no seller", () => {
      const l = normalizeAd({ id: 1, user: {} });
      assert.equal(l.sellerId, null);
      assert.equal(l.sellerName, null);
    });
  });

  test("delivery is on when any of OLX's delivery flags is set", () => {
    const d = (extra: object) => normalizeAd({ id: 1, ...extra }).delivery;
    assert.equal(d({ delivery: { rock: { active: true } } }), true);
    assert.equal(d({ safedeal: { allowed_quantity: [1] } }), true);
    assert.equal(d({ payAndShip: { sellerPaidDeliveryEnabled: true } }), true);
    assert.equal(d({ delivery: { rock: {} }, safedeal: {}, payAndShip: {} }), false);
    assert.equal(d({ delivery: null, safedeal: null, payAndShip: null }), false);
  });

  test("pickup is detected in title or description, any letter case", () => {
    assert.equal(normalizeAd({ id: 1, title: "Велосипед, САМОВИВІЗ" }).pickup, true);
    assert.equal(normalizeAd({ id: 1, title: "Велосипед", description: "Можна Забрати сьогодні" }).pickup, true);
    assert.equal(normalizeAd({ id: 1, title: "Pickup only" }).pickup, true);
    assert.equal(normalizeAd({ id: 1, title: "Велосипед", description: "Відправка НП" }).pickup, false);
  });

  test("params: 'state' and empty values are dropped, names/values are strings", () => {
    const l = normalizeAd({
      id: 1,
      params: [
        { key: "state", name: "Стан", value: "Нове", normalizedValue: "new" },
        { key: "size", name: "Розмір", value: 42 },
        { key: "x", name: "Порожнє", value: "" },
        { key: "y", name: "Нема", value: null },
        { key: "brand", name: "Бренд", value: "Apple" },
      ],
    });
    assert.deepEqual(l.params, [
      { name: "Розмір", value: "42" },
      { name: "Бренд", value: "Apple" },
    ]);
  });

  test("unknown category id becomes 'Категорія N' (tree not loaded yet)", () => {
    assert.deepEqual(normalizeAd({ id: 1, category: { id: 424242 } }).category, {
      id: "olx:424242",
      name: "Категорія 424242",
      parent: null,
      path: null,
    });
    assert.equal(normalizeAd({ id: 1, category: {} }).category, null);
    assert.equal(normalizeAd({ id: 1 }).category, null);
  });

  describe("description HTML is stripped to plain text", () => {
    test("br -> newline, tags removed, common entities decoded", () => {
      assert.equal(normalizeAd(AD).description, 'Стан ідеальний.\nБатарея 90%\nТорг & обмін"Оригінал" <100%> it\'s');
    });

    test("<BR>, <br/> variants and attributes in tags", () => {
      assert.equal(normalizeAd({ id: 1, description: 'a<BR>b<br/>c<span class="x">d</span>' }).description, "a\nb\ncd");
    });

    test("3+ newlines collapse to a blank line; result is trimmed", () => {
      assert.equal(normalizeAd({ id: 1, description: "<br>a<br><br><br><br>b<br>  " }).description, "a\n\nb");
    });

    test("escaped markup stays as visible text, not as tags", () => {
      assert.equal(normalizeAd({ id: 1, description: "&lt;script&gt;alert(1)&lt;/script&gt;" }).description, "<script>alert(1)</script>");
    });

    test("double-escaped entities are decoded only once", () => {
      assert.equal(normalizeAd({ id: 1, description: "&amp;lt;b&amp;gt; &amp;#39;" }).description, "&lt;b&gt; &#39;");
    });
  });
});

// ---------------------------------------------------------------- PICKUP

describe("PICKUP", () => {
  const yes = [
    "самовивіз",
    "самовивиз",
    "самовивоз",
    "самовивезення",
    "самовывоз",
    "самовывіз",
    "самовывезти",
    "можна забрати",
    "можливо забрати сьогодні",
    "можно забрать",
    "можете забрати в понеділок",
    "можна і забрати",
    "можно и забрать",
    "забрати самостійно",
    "забрати особисто",
    "забрать самостоятельно",
    "забрать лично",
    "особиста зустріч",
    "особисто зустрічаємось",
    "передам при зустрічі",
    "передача на зустрічі в центрі",
    "личная встреча",
    "лично встречаемся",
    "при встрече",
    "pickup",
    "self-pickup",
    "self pickup",
    "selfpickup",
  ];
  const no = [
    "відправлю новою поштою",
    "доставка по україні",
    "зустрічайте новинку",
    "навстречу",
    "забрати з пошти не можу",
    "укрпошта, meest",
    "вивіз сміття",
    "",
  ];

  test("positive phrases (Ukrainian, Russian, English)", () => {
    for (const t of yes) assert.ok(PICKUP.test(t), `should be pickup: ${t}`);
  });

  test("negative phrases", () => {
    for (const t of no) assert.ok(!PICKUP.test(t), `should not be pickup: ${t}`);
  });

  test("is stateless (no /g lastIndex surprises on repeated calls)", () => {
    for (let i = 0; i < 3; i++) assert.ok(PICKUP.test("самовивіз"));
  });

  test("'піду на зустріч' (price negotiation) is not pickup", () => {
    for (const t of ["піду на зустріч по ціні", "пойду на встречу покупателю", "торг, йду на зустріч"]) assert.ok(!PICKUP.test(t), t);
  });

  test("negated pickup is not pickup", () => {
    for (const t of ["без самовивозу, тільки нп", "самовивозу немає"]) assert.ok(!PICKUP.test(t), t);
  });
});

// ---------------------------------------------------------------- queryVariants

describe("queryVariants / KIT_TOKEN", () => {
  test("RAM kit spec adds a looser query without it", () => {
    assert.deepEqual(queryVariants("32gb 2x16 3600"), ["32gb 2x16 3600", "32gb 3600"]);
    assert.deepEqual(queryVariants("ddr4 2x8gb"), ["ddr4 2x8gb", "ddr4"]);
    assert.deepEqual(queryVariants("ddr4 16gb*2"), ["ddr4 16gb*2", "ddr4"]);
    assert.deepEqual(queryVariants("ddr5 2 x 16 6000"), ["ddr5 2 x 16 6000", "ddr5 6000"]);
  });

  test("Cyrillic х, × and гб are understood", () => {
    assert.deepEqual(queryVariants("пам'ять 2х16"), ["пам'ять 2х16", "пам'ять"]);
    assert.deepEqual(queryVariants("ram 2×16"), ["ram 2×16", "ram"]);
    assert.deepEqual(queryVariants("озу 2 х 16 гб 3200"), ["озу 2 х 16 гб 3200", "озу 3200"]);
    assert.deepEqual(queryVariants("DDR4 2X16GB"), ["DDR4 2X16GB", "DDR4"], "case-insensitive");
  });

  test("several kit tokens are all removed", () => {
    assert.deepEqual(queryVariants("ram 2x8 4x16gb kit"), ["ram 2x8 4x16gb kit", "ram kit"]);
  });

  test("queries without a kit token give only the query itself", () => {
    for (const q of ["iphone 13", "rtx 3060", "x2", "5x", "ddr4 3200", "1920x1080 монітор", "a2x16", "2x16b"])
      assert.deepEqual(queryVariants(q), [q], q);
  });

  test("no loose variant when nothing (or a single char) would be left", () => {
    assert.deepEqual(queryVariants("2x16"), ["2x16"]);
    assert.deepEqual(queryVariants("a 2x16"), ["a 2x16"]);
    assert.deepEqual(queryVariants("  2x16  "), ["  2x16  "]);
  });

  test("whitespace is normalised in the loose variant", () => {
    assert.deepEqual(queryVariants("  ddr4   2x16   3600 "), ["  ddr4   2x16   3600 ", "ddr4 3600"]);
  });

  test("repeated calls give the same result (global regex lastIndex is not leaking)", () => {
    for (let i = 0; i < 3; i++) assert.deepEqual(queryVariants("ddr4 2x16 3600"), ["ddr4 2x16 3600", "ddr4 3600"]);
  });

  test("'нива 4x4' keeps 4x4 (it is a car model, not a RAM kit)", () => {
    assert.deepEqual(queryVariants("нива 4x4"), ["нива 4x4"]);
  });
});

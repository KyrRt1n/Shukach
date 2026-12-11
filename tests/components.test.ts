// Rendering tests for the small presentational components (Lot, Sieve, MonoNotice, PriceChart,
// Welcome, ErrorBoundary). Plain .ts + createElement because Node's type stripping has no JSX;
// the .tsx components themselves are transpiled on the fly by ./helpers/tsx-loader.ts.
import "./helpers/tsx-loader.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement as h } from "react";
import type { Listing, SourceResult } from "../shared/types.ts";
import type { FilterResult, PriceStats, Reason } from "../web/src/lib/filters.ts";
import { count, listing, noop, plain, render, text } from "./helpers/render.ts";

const { Lot } = await import("../web/src/components/Lot.tsx");
const { Sieve } = await import("../web/src/components/Sieve.tsx");
const { MonoNotice } = await import("../web/src/components/MonoNotice.tsx");
const { PriceChart } = await import("../web/src/components/PriceChart.tsx");
const { Welcome } = await import("../web/src/components/Welcome.tsx");
const { ErrorBoundary } = await import("../web/src/components/ErrorBoundary.tsx");

/** visible text of a rendered Lot, nbsp normalised */
const lotText = (item: Listing, props: Partial<Parameters<typeof Lot>[0]> = {}) => plain(text(render(h(Lot, { item, median: null, ...props }))));
const lotHtml = (item: Listing, props: Partial<Parameters<typeof Lot>[0]> = {}) => render(h(Lot, { item, median: null, ...props }));

describe("Lot", () => {
  test("title links to the listing in a new tab without leaking the opener", () => {
    const html = lotHtml(listing({ title: "iPhone 13 128GB", url: "https://olx.ua/x" }));
    assert.match(html, /<h3 class="lot-title"><a href="https:\/\/olx\.ua\/x" target="_blank" rel="noopener noreferrer">iPhone 13 128GB<\/a><\/h3>/);
    // the photo link too
    assert.match(html, /<a class="lot-photo" href="https:\/\/olx\.ua\/x" target="_blank" rel="noopener noreferrer"/);
  });

  test("image vs «без фото»", () => {
    const withImg = lotHtml(listing({ image: "https://img/1.jpg" }));
    assert.match(withImg, /<img src="https:\/\/img\/1\.jpg"/);
    assert.match(withImg, /loading="lazy"/);
    assert.doesNotMatch(withImg, /без фото/);
    const noImg = lotHtml(listing({ image: null }));
    assert.doesNotMatch(noImg, /<img/);
    assert.match(noImg, /<span class="lot-nophoto">без фото<\/span>/);
  });

  test("price is grouped and carries the currency sign", () => {
    assert.match(lotText(listing({ price: 15000, currency: "UAH" })), /15 000 грн/);
    assert.match(lotText(listing({ price: 400, currency: "USD", priceUah: null })), /400 \$/);
    assert.match(lotText(listing({ price: 350, currency: "EUR", priceUah: null })), /350 €/);
    assert.match(lotText(listing({ price: 10, currency: "PLN" })), /10 PLN/, "unknown currency falls back to its code");
  });

  test("«від» only for priceIsFrom", () => {
    assert.match(lotHtml(listing({ priceIsFrom: true })), /<small class="tag-from">від<\/small>/);
    assert.doesNotMatch(lotHtml(listing()), /tag-from/);
  });

  test("free item says «Безкоштовно» instead of a price", () => {
    const t = lotText(listing({ free: true, price: 0 }));
    assert.match(t, /Безкоштовно/);
    assert.doesNotMatch(t, /грн/);
  });

  test("unknown price is a dash and marks the tag empty", () => {
    const html = lotHtml(listing({ price: null }));
    assert.match(html, /<div class="tag is-empty"><span class="tag-price">—<\/span>/);
    assert.doesNotMatch(lotHtml(listing({ price: 100 })), /is-empty/);
  });

  test("«торг» for negotiable", () => {
    assert.match(lotHtml(listing({ negotiable: true })), /<span class="tag-note">торг<\/span>/);
    assert.doesNotMatch(lotHtml(listing()), /торг/);
  });

  test("flags: discount, delivery, pickup, new, exchange", () => {
    const html = lotHtml(listing({ discountPercent: 15, delivery: true, pickup: true, condition: "new", exchange: true }));
    assert.match(html, /<span class="flag is-sale">знижка 15%<\/span>/);
    assert.match(html, />доставка</);
    assert.match(html, />самовивіз</);
    assert.match(html, />нове</);
    assert.match(html, />обмін</);

    const bare = lotHtml(listing({ condition: "used" }));
    for (const f of ["знижка", "доставка", "самовивіз", ">нове<", "обмін"]) assert.ok(!bare.includes(f), `unexpected flag ${f}`);
  });

  test("category flag only for OLX", () => {
    const category = { id: "c1", name: "Мобільні телефони", parent: null, path: "elektronika/telefony" };
    assert.match(lotHtml(listing({ source: "olx", category })), /<span class="flag is-cat">Мобільні телефони<\/span>/);
    assert.doesNotMatch(lotHtml(listing({ source: "monomarket", category })), /is-cat/);
  });

  test("only the first 3 params are shown, with the name as a tooltip", () => {
    const params = [
      { name: "Памʼять", value: "128 ГБ" },
      { name: "Колір", value: "Синій" },
      { name: "Стан", value: "Вживане" },
      { name: "Гарантія", value: "Ні" },
    ];
    const html = lotHtml(listing({ params }));
    assert.equal(count(html, 'class="flag is-param"'), 3);
    assert.match(html, /<span class="flag is-param" title="Памʼять">128 ГБ<\/span>/);
    assert.ok(html.includes(">Вживане<"));
    assert.ok(!html.includes("Гарантія"));
  });

  test("`why` adds a «через …» flag", () => {
    assert.match(lotHtml(listing(), { why: "«чохол»" }), /<span class="flag is-why">через «чохол»<\/span>/);
    assert.doesNotMatch(lotHtml(listing()), /is-why/);
  });

  describe("market delta", () => {
    const delta = (price: number, median: number | null) => lotHtml(listing({ price }), { median }).match(/<p class="(delta[^"]*)">([^<]*)<\/p>/);

    test("within ±8% is «≈ ринок» without a tone", () => {
      const m = delta(15500, 15000)!;
      assert.equal(m[2], "≈ ринок");
      assert.equal(m[1].trim(), "delta");
    });
    test("cheaper is «−N% від ринку» and is-deal", () => {
      const m = delta(12000, 15000)!;
      assert.equal(m[2], "−20% від ринку");
      assert.equal(m[1], "delta is-deal");
    });
    test("pricier by 8–25% has no tone", () => {
      const m = delta(16500, 15000)!;
      assert.equal(m[2], "+10% від ринку");
      assert.equal(m[1].trim(), "delta");
    });
    test("pricier by 25%+ is is-high", () => {
      const m = delta(20000, 15000)!;
      assert.equal(m[2], "+33% від ринку");
      assert.equal(m[1], "delta is-high");
    });
    test("no median (or median 0) means no delta", () => {
      assert.equal(delta(15000, null), null);
      assert.equal(delta(15000, 0), null);
    });
    test("no price means no delta", () => {
      assert.doesNotMatch(lotHtml(listing({ price: null }), { median: 15000 }), /class="delta/);
    });
    test("non-UAH lots compare by their UAH price", () => {
      const html = lotHtml(listing({ price: 300, currency: "USD", priceUah: 12000 }), { median: 15000 });
      assert.match(html, /<p class="delta is-deal">−20% від ринку<\/p>/);
    });
  });

  test("non-UAH price shows «≈ N грн» when converted", () => {
    const html = lotHtml(listing({ price: 400, currency: "USD", priceUah: 16500 }));
    assert.match(plain(html), /<span class="tag-uah" title="За курсом НБУ">≈ 16 500 грн<\/span>/);
    assert.doesNotMatch(lotHtml(listing({ price: 400, currency: "USD", priceUah: null })), /tag-uah/);
    assert.doesNotMatch(lotHtml(listing({ price: 15000, currency: "UAH", priceUah: 15000 })), /tag-uah/, "not for UAH");
    assert.doesNotMatch(lotHtml(listing({ free: true, price: 0, currency: "USD", priceUah: 0 })), /tag-uah/, "not for free");
  });

  test("OLX shows the seller type, mono shows the source", () => {
    assert.match(lotText(listing({ source: "olx", isBusiness: true })), /бізнес/);
    assert.match(lotText(listing({ source: "olx", isBusiness: false })), /приватна особа/);
    const mono = lotHtml(listing({ source: "monomarket", isBusiness: true }));
    assert.match(mono, /<span class="lot-source">monoмаркет<\/span>/);
    assert.doesNotMatch(mono, /бізнес|приватна особа/);
  });

  test("city and age in the meta line", () => {
    const html = lotHtml(listing({ city: "Київ", createdAt: new Date().toISOString() }));
    assert.match(html, /<span>Київ<\/span>/);
    assert.match(html, /<span title="Створено [^"]+">сьогодні<\/span>/);
  });

  test("rating with one decimal and count", () => {
    const html = lotHtml(listing({ source: "monomarket", rating: { value: 4.66, count: 12 } }));
    assert.match(html, /<span title="12 оцінок">★ 4\.7 \(12\)<\/span>/);
    assert.doesNotMatch(lotHtml(listing()), /★/);
  });

  describe("actions", () => {
    test("no handlers, no action buttons", () => {
      const html = lotHtml(listing({ sellerId: "s1" }));
      assert.doesNotMatch(html, /lot-actions|Сховати|Блок продавця/);
    });
    test("Hide only when onHide is given", () => {
      const html = lotHtml(listing({ sellerId: "s1" }), { onHide: noop });
      assert.match(html, />Сховати<\/button>/);
      assert.doesNotMatch(html, /Блок продавця/);
    });
    test("Block needs both onBlock and a sellerId", () => {
      const withSeller = lotHtml(listing({ sellerId: "s1", sellerName: "Петро" }), { onHide: noop, onBlock: noop });
      assert.match(withSeller, /title="Сховати всі оголошення продавця Петро">Блок продавця<\/button>/);
      assert.match(withSeller, />Сховати<\/button>/);
      const noSeller = lotHtml(listing({ sellerId: null }), { onHide: noop, onBlock: noop });
      assert.doesNotMatch(noSeller, /Блок продавця/);
      assert.match(noSeller, />Сховати<\/button>/);
    });
  });
});

// ---------------------------------------------------------------------------

const stats = (p: Partial<PriceStats> = {}): PriceStats => ({ median: null, min: null, max: null, bins: [], lo: 0, hi: 0, ...p });

function filterResult(visibleN: number, reasons: { reason: Reason; count: number }[], median: number | null = null): FilterResult {
  return {
    visible: Array.from({ length: visibleN }, (_, i) => listing({ id: String(i) })),
    hidden: [],
    reasons,
    categories: [],
    cities: [],
    price: stats({ median }),
  };
}

const okOlx: SourceResult = { source: "olx", ok: true, fetched: 200, total: 1500 };

describe("Sieve", () => {
  const reasons: { reason: Reason; count: number }[] = [
    { reason: "title", count: 30 },
    { reason: "preset:accessories", count: 20 },
    { reason: "duplicate", count: 10 },
  ];
  const sieve = (p: Partial<Parameters<typeof Sieve>[0]> = {}) =>
    render(h(Sieve, { total: 100, result: filterResult(40, reasons, 15000), peek: null, onPeek: noop, tookMs: 2300, sources: [okOlx], ...p }));

  test("passed count out of the total found", () => {
    const html = sieve();
    assert.match(html, /<p class="sieve-count" aria-live="polite"><strong>40<\/strong>/);
    assert.match(plain(text(html)), /40 з 100 знайдених пройшли сито/);
    assert.match(
      plain(text(render(h(Sieve, { total: 1, result: filterResult(1, []), peek: null, onPeek: noop, tookMs: 0, sources: [] })))),
      /з 1 знайденого/,
    );
    assert.match(
      plain(text(render(h(Sieve, { total: 1234, result: filterResult(5, []), peek: null, onPeek: noop, tookMs: 0, sources: [] })))),
      /з 1 234 знайдених/,
    );
  });

  test("median line only when the median is known", () => {
    assert.match(plain(sieve()), /<p class="sieve-median"><span>Ринкова ціна<\/span><strong>15 000 грн<\/strong><\/p>/);
    assert.doesNotMatch(sieve({ result: filterResult(40, reasons, null) }), /sieve-median|Ринкова ціна/);
  });

  test("one bar segment per reason plus the passed part; widths add up to 100%", () => {
    const html = sieve();
    const bar = html.slice(html.indexOf('<div class="sieve-bar"'), html.indexOf("</div>", html.indexOf('<div class="sieve-bar"')));
    assert.equal(count(bar, "seg is-passed"), 1);
    assert.equal(count(bar, "seg is-caught"), reasons.length);
    const widths = [...bar.matchAll(/width:([\d.]+)%/g)].map((m) => Number(m[1]));
    assert.deepEqual(widths, [40, 30, 20, 10]);
    assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < 0.01);
    assert.match(bar, /aria-label="Аксесуари: 20"/);
  });

  test("segments are 0% wide when nothing was found (no division by zero)", () => {
    const html = render(h(Sieve, { total: 0, result: filterResult(0, []), peek: null, onPeek: noop, tookMs: 0, sources: [] }));
    assert.match(html, /<span class="seg is-passed" style="width:0%"><\/span>/);
    assert.doesNotMatch(html, /NaN|Infinity/);
  });

  test("reasons list uses human labels and counts", () => {
    const html = sieve();
    const labels = [...html.matchAll(/<button class="reason[^"]*" aria-pressed="(?:true|false)">([^<]+?) <span>(\d+)<\/span><\/button>/g)].map(
      (m) => [m[1], m[2]],
    );
    assert.deepEqual(labels, [
      ["Інша модель / без слів запиту", "30"],
      ["Аксесуари", "20"],
      ["Дублікати", "10"],
    ]);
  });

  test("no reasons, no list", () => {
    assert.doesNotMatch(sieve({ result: filterResult(100, []) }), /sieve-reasons/);
  });

  test("the peeked reason is pressed and highlighted", () => {
    const html = sieve({ peek: "preset:accessories" });
    assert.match(html, /<button class="reason is-active" aria-pressed="true">Аксесуари /);
    assert.equal(count(html, 'aria-pressed="true"'), 1);
    assert.equal(count(html, 'aria-pressed="false"'), 2);
    assert.match(html, /class="seg is-caught is-active"[^>]*aria-label="Аксесуари: 20"/);
    assert.equal(count(sieve(), 'aria-pressed="true"'), 0);
  });

  test("footer lists OK sources, with «з total» when more exist", () => {
    const foot = (sources: SourceResult[], tookMs = 2300, extraQueries?: string[]) => {
      const html = render(h(Sieve, { total: 10, result: filterResult(1, []), peek: null, onPeek: noop, tookMs, sources, extraQueries }));
      return plain(text(html.slice(html.indexOf('<p class="sieve-foot">'))));
    };
    assert.equal(foot([okOlx, { source: "monomarket", ok: true, fetched: 40, total: 40 }]), "OLX: 200 з 1 500+ · monoмаркет: 40, 2.3 с");
    assert.equal(
      foot([okOlx, { source: "monomarket", ok: false, fetched: 0, error: "x" }]),
      "OLX: 200 з 1 500+, 2.3 с",
      "failed sources are not listed",
    );
    assert.equal(foot([{ source: "olx", ok: true, fetched: 120, total: 300 }]), "OLX: 120 з 300, 2.3 с", "no «+» under 1000");
    assert.equal(foot([{ source: "olx", ok: true, fetched: 120 }]), "OLX: 120, 2.3 с", "no total");
    assert.equal(foot([{ ...okOlx, cached: true }], 100), "OLX: 200 з 1 500+, з кешу", "the server says it came from cache");
    assert.equal(foot([okOlx], 100), "OLX: 200 з 1 500+, 0.1 с", "fast is not the same as cached");
    assert.equal(
      foot(
        [
          { ...okOlx, cached: true },
          { source: "monomarket", ok: true, fetched: 40 },
        ],
        900,
      ),
      "OLX: 200 з 1 500+ · monoмаркет: 40, 0.9 с",
      "only cached when every source was",
    );
    assert.equal(
      foot([okOlx], 2300, ["32gb 2x16", "2x16 3600"]),
      "OLX: 200 з 1 500+. На OLX також шукали ширше «32gb 2x16», «2x16 3600», бо він не знаходить інші написання, 2.3 с",
    );
  });
});

// ---------------------------------------------------------------------------

describe("MonoNotice", () => {
  test("nothing when every source is fine (or failed without an error)", () => {
    assert.equal(render(h(MonoNotice, { sources: [okOlx, { source: "monomarket", ok: true, fetched: 3 }] })), "");
    assert.equal(render(h(MonoNotice, { sources: [{ source: "monomarket", ok: false, fetched: 0 }] })), "");
    assert.equal(render(h(MonoNotice, { sources: [] })), "");
  });

  test("not_connected asks to log in; session_expired says the login ended", () => {
    const one = (error: string) => text(render(h(MonoNotice, { sources: [okOlx, { source: "monomarket", ok: false, fetched: 0, error }] })));
    assert.equal(one("not_connected"), "monoмаркет: увійдіть у mono (кнопка вгорі), щоб шукати й там");
    assert.equal(one("session_expired"), "monoмаркет: сесія mono завершилась, увійдіть знову");
  });

  test("other errors are shown as-is with the source name, one line each", () => {
    const html = render(
      h(MonoNotice, {
        sources: [
          { source: "olx", ok: false, fetched: 0, error: "OLX відповів 503" },
          { source: "monomarket", ok: false, fetched: 0, error: "timeout" },
        ],
      }),
    );
    assert.equal(count(html, '<p class="notice">'), 2);
    assert.match(html, />OLX: OLX відповів 503</);
    assert.match(html, />monoмаркет: timeout</);
  });
});

// ---------------------------------------------------------------------------

describe("PriceChart", () => {
  const chart = (s: Partial<PriceStats>, min: number | null = null, max: number | null = null) =>
    render(h(PriceChart, { stats: stats(s), min, max }));

  test("nothing with fewer than 2 bins", () => {
    assert.equal(chart({ bins: [] }), "");
    assert.equal(chart({ bins: [5], lo: 0, hi: 100 }), "");
  });

  test("one bar per bin", () => {
    const html = chart({ bins: [1, 0, 3, 4, 2], lo: 0, hi: 500 });
    assert.equal(count(html, "<rect "), 5);
    assert.equal(count(html, "is-out"), 0, "no range, nothing faded");
    assert.match(html, /aria-label="Розподіл цін від 0 до 500 грн"/);
    // empty bin is drawn with zero height, the peak bin is full height
    const heights = [...html.matchAll(/<rect [^>]*height="([\d.]+)"/g)].map((m) => Number(m[1]));
    assert.equal(heights[1], 0);
    assert.equal(heights[3], 38);
  });

  test("bars outside min/max fade out", () => {
    // bins: [0,100) [100,200) [200,300) [300,400]
    const html = chart({ bins: [1, 2, 3, 4], lo: 0, hi: 400 }, 150, 250);
    const classes = [...html.matchAll(/<rect [^>]*class="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(classes, ["bar is-out", "bar", "bar", "bar is-out"]);
    assert.deepEqual(
      [...chart({ bins: [1, 2, 3, 4], lo: 0, hi: 400 }, 250, null).matchAll(/<rect [^>]*class="([^"]+)"/g)].map((m) => m[1]),
      ["bar is-out", "bar is-out", "bar", "bar"],
      "only min",
    );
  });

  test("median line only when the median lies within lo..hi", () => {
    const inside = plain(chart({ bins: [1, 2], lo: 1000, hi: 3000, median: 2000 }));
    assert.match(inside, /<line x1="50" x2="50" y1="0" y2="40" class="median"><\/line>/);
    assert.match(inside, /медіана 2 000/);
    const outside = plain(chart({ bins: [1, 2], lo: 1000, hi: 3000, median: 5000 }));
    assert.doesNotMatch(outside, /<line/);
    assert.match(outside, /медіана 5 000/, "the caption still names it");
    const none = chart({ bins: [1, 2], lo: 1000, hi: 3000, median: null });
    assert.doesNotMatch(none, /<line|медіана/);
  });

  test("caption shows lo and hi", () => {
    assert.match(plain(chart({ bins: [1, 2], lo: 1000, hi: 30000 })), /<figcaption><span>1 000<\/span><span>30 000<\/span><\/figcaption>/);
  });
});

// ---------------------------------------------------------------------------

describe("Welcome", () => {
  test("example searches when there is no history", () => {
    const html = render(h(Welcome, { recent: [], onPick: noop, onPickRecent: noop, onRemoveRecent: noop }));
    assert.match(html, /<p>Спробуйте<\/p>/);
    assert.equal(count(html, '<button class="btn-secondary">'), 6);
    assert.ok(html.includes(">iPhone 13 128</button>"));
    assert.doesNotMatch(html, /Нещодавні|recent-chip/);
  });

  test("recent chips (max 8) with remove buttons when there is history", () => {
    const recent = Array.from({ length: 10 }, (_, i) => ({ q: `запит ${i}`, url: `?q=${i}`, at: i }));
    const html = render(h(Welcome, { recent, onPick: noop, onPickRecent: noop, onRemoveRecent: noop }));
    assert.match(html, /<p>Нещодавні пошуки<\/p>/);
    assert.doesNotMatch(html, /Спробуйте|iPhone 13 128/);
    assert.equal(count(html, 'class="recent-chip"'), 8);
    assert.ok(html.includes('<button class="btn-secondary">запит 0</button>'));
    assert.ok(html.includes('aria-label="Видалити «запит 7» з історії"'));
    assert.ok(!html.includes("запит 8"));
  });
});

// ---------------------------------------------------------------------------

describe("ErrorBoundary", () => {
  test("renders children when nothing throws", () => {
    assert.equal(render(h(ErrorBoundary, null, h("p", null, "ok"))), "<p>ok</p>");
  });

  test("server rendering does not run error boundaries, so the error propagates", () => {
    // React only uses getDerivedStateFromError on the client; documented here so the fallback is tested below
    const Boom = (): never => {
      throw new Error("boom");
    };
    assert.throws(() => render(h(ErrorBoundary, null, h(Boom))), /boom/);
  });

  test("getDerivedStateFromError wraps non-Error values", () => {
    const err = new Error("boom");
    assert.equal(ErrorBoundary.getDerivedStateFromError(err).error, err);
    const wrapped = ErrorBoundary.getDerivedStateFromError("oops").error;
    assert.ok(wrapped instanceof Error);
    assert.equal(wrapped.message, "oops");
  });

  test("fallback shows the message and a way out", () => {
    const eb = new ErrorBoundary({ children: h("p", null, "ok") });
    eb.state = ErrorBoundary.getDerivedStateFromError(new Error("Невірне посилання"));
    const html = render(eb.render());
    assert.match(html, /<div class="state-box" role="alert"><h2>Щось пішло не так<\/h2><p>Невірне посилання<\/p>/);
    assert.match(html, />Почати заново<\/button>/);
    assert.doesNotMatch(html, /<p>ok<\/p>/);
  });
});

describe("Lot: links from listing data are checked", () => {
  test("a javascript: or empty url renders the title without a link", () => {
    for (const url of ["javascript:alert(1)", "", "not a url", "data:text/html,x"]) {
      const html = lotHtml(listing({ url, title: "Безпечний лот" }));
      assert.ok(!html.includes("javascript:"), url);
      assert.ok(!/<h3[^>]*><a /.test(html), `no title link for «${url}»`);
      assert.ok(html.includes("Безпечний лот"), "title still shown");
    }
  });

  test("an http(s) url stays a link", () => {
    assert.match(lotHtml(listing({ url: "https://www.olx.ua/d/1" })), /<a href="https:\/\/www\.olx\.ua\/d\/1" target="_blank"/);
  });

  test("a non-http image is not used", () => {
    assert.ok(!lotHtml(listing({ image: "javascript:x" })).includes("<img"));
  });
});

describe("Sieve: partial results", () => {
  const foot = (sources: SourceResult[]) => {
    const html = render(h(Sieve, { total: 10, result: filterResult(1, []), peek: null, onPeek: noop, tookMs: 2300, sources }));
    return plain(text(html.slice(html.indexOf('<p class="sieve-foot">'))));
  };

  test("failed pages are reported with the right plural", () => {
    assert.match(foot([{ ...okOlx, failedPages: 1 }]), /OLX: не вдалося завантажити 1 сторінку, результат неповний/);
    assert.match(foot([{ ...okOlx, failedPages: 3 }]), /3 сторінки/);
    assert.match(foot([{ ...okOlx, failedPages: 5 }]), /5 сторінок/);
  });

  test("nothing is said when every page loaded", () => {
    assert.ok(!foot([okOlx]).includes("неповний"));
    assert.ok(!foot([{ ...okOlx, failedPages: 0 }]).includes("неповний"));
  });
});

describe("UndoToast", async () => {
  const { UndoToast } = await import("../web/src/components/UndoToast.tsx");
  test("nothing without an undo", () => {
    assert.equal(render(h(UndoToast, { undo: null, onClose: noop })), "");
  });
  test("shows what happened and a «Повернути» button", () => {
    const html = render(h(UndoToast, { undo: { label: "Оголошення сховано", restore: noop }, onClose: noop }));
    assert.match(html, /role="status"/);
    assert.match(html, /Оголошення сховано/);
    assert.match(html, /<button class="btn-ghost">Повернути<\/button>/);
  });
});

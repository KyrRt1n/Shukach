// Rendering tests for the stateful panels: FilterPanel and SearchBar (initial render only;
// renderToStaticMarkup runs no effects or event handlers).
import "./helpers/tsx-loader.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement as h } from "react";
import type { RegionFacet } from "../shared/types.ts";
import { DEFAULT_FILTERS, type Facet, type FilterResult, type Filters } from "../web/src/lib/filters.ts";
import { PRESETS } from "../web/src/lib/presets.ts";
import { DEFAULT_SCOPE, type RecentSearch, type Scope } from "../web/src/lib/storage.ts";
import { count, noop, plain, render, text } from "./helpers/render.ts";

const { FilterPanel } = await import("../web/src/components/FilterPanel.tsx");
const { SearchBar } = await import("../web/src/components/SearchBar.tsx");

/** the part of `html` from `start` up to the next `end` */
function slice(html: string, start: string, end: string): string {
  const i = html.indexOf(start);
  assert.ok(i >= 0, `no ${start}`);
  return html.slice(i, html.indexOf(end, i + start.length) + end.length);
}

/** the <section class="group"> with the given title */
const group = (html: string, title: string) => {
  const i = html.indexOf(`<h3>${title}</h3>`);
  assert.ok(i >= 0, `no group ${title}`);
  return html.slice(i, html.indexOf("</section>", i));
};

/** [label, checked] for every facet checkbox in a chunk of html */
const facets = (html: string) =>
  [
    ...html.matchAll(
      /<input type="checkbox"( checked="")?\/><span class="facet-name">([^<]+)(?:<small>[^<]*<\/small>)?<\/span><span class="facet-count">([^<]+)<\/span>/g,
    ),
  ].map((m) => ({ label: m[2], checked: !!m[1], count: plain(m[3]) }));

const cats: Facet[] = Array.from({ length: 10 }, (_, i) => ({
  id: `c${i}`,
  label: `Категорія ${i}`,
  sub: i === 0 ? "Електроніка" : null,
  path: i === 0 ? "elektronika/telefony" : null,
  count: 1000 - i * 50,
}));
const cities: Facet[] = Array.from({ length: 8 }, (_, i) => ({ id: `Місто ${i}`, label: `Місто ${i}`, sub: "Київська область", count: 20 - i }));

const result = (p: Partial<FilterResult> = {}): FilterResult => ({
  visible: [],
  hidden: [],
  reasons: [],
  categories: cats,
  cities,
  price: { median: 2000, min: 500, max: 9000, bins: [1, 3, 5, 2], lo: 1000, hi: 3000 },
  ...p,
});

const regions: RegionFacet[] = [
  { slug: "ko", label: "Київська", count: 1234 },
  { slug: "lv", label: "Львівська", count: 56 },
];

function panel(
  p: {
    filters?: Partial<Filters>;
    result?: FilterResult | null;
    regions?: RegionFacet[];
    scope?: Partial<Scope>;
    blockedCount?: number;
    blocked?: Record<string, string>;
    onUnblock?: (id: string) => void;
  } = {},
) {
  return render(
    h(FilterPanel, {
      filters: { ...DEFAULT_FILTERS, ...p.filters },
      patch: noop,
      result: p.result === undefined ? result() : p.result,
      regions: p.regions ?? regions,
      scope: { ...DEFAULT_SCOPE, q: "iphone", ...p.scope },
      onScope: noop,
      onNarrow: noop,
      blockedCount: p.blockedCount ?? 0,
      onUnblockAll: noop,
      blocked: p.blocked,
      onUnblock: p.onUnblock,
    }),
  );
}

describe("FilterPanel", () => {
  test("renders every group", () => {
    const titles = [...panel().matchAll(/<section class="group"><h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
    assert.deepEqual(titles, ["Категорія", "Ціна, грн", "Відсіювати", "Точність", "Продавець", "Стан і свіжість", "Де"]);
  });

  test("before a search: placeholders instead of facets, no chart", () => {
    const html = panel({ result: null });
    assert.match(html, /<p class="muted">Категорії зʼявляться після пошуку<\/p>/);
    assert.match(html, /<p class="muted">Міста зʼявляться після пошуку<\/p>/);
    assert.doesNotMatch(html, /price-chart|facet-name/);
  });

  test("category facets with counts, collapsed to 7 with a «Ще K» button", () => {
    const g = group(panel(), "Категорія");
    const shown = facets(g);
    assert.equal(shown.length, 7);
    assert.deepEqual(shown[0], { label: "Категорія 0", checked: false, count: "1 000" });
    assert.match(g, /<span class="facet-name">Категорія 0<small>Електроніка<\/small><\/span>/);
    assert.match(g, /<button class="btn-ghost">Ще 3<\/button>/);
    // bar width is relative to the biggest facet
    assert.match(g, /<span class="facet-fill" style="width:100%"/);
    assert.match(g, /<span class="facet-fill" style="width:95%"/);
  });

  test("a selected facet stays visible when collapsed", () => {
    const g = group(panel({ filters: { categories: ["c9"] } }), "Категорія");
    const shown = facets(g);
    assert.equal(shown.length, 8);
    assert.deepEqual(shown.at(-1), { label: "Категорія 9", checked: true, count: "550" });
    assert.equal(shown.filter((f) => f.checked).length, 1);
    assert.match(g, /<label class="facet is-on">/);
    assert.match(g, />Ще 2<\/button>/);
  });

  test("no «Ще» button when everything fits", () => {
    const g = group(panel({ result: result({ categories: cats.slice(0, 7) }) }), "Категорія");
    assert.equal(facets(g).length, 7);
    assert.doesNotMatch(g, />Ще /);
  });

  test("cities collapse to 6", () => {
    const g = group(panel(), "Де");
    assert.equal(facets(g).length, 6);
    assert.match(g, />Ще 2<\/button>/);
  });

  describe("«Завантажити більше з …»", () => {
    const narrow = /<button class="btn-secondary narrow">Завантажити більше з «([^»]+)»<\/button>/;
    test("shown for exactly one selected category that has an OLX path", () => {
      assert.equal(panel({ filters: { categories: ["c0"] } }).match(narrow)?.[1], "Категорія 0");
    });
    test("hidden with no / several selected categories", () => {
      assert.doesNotMatch(panel(), narrow);
      assert.doesNotMatch(panel({ filters: { categories: ["c0", "c1"] } }), narrow);
    });
    test("hidden when the category has no path", () => {
      assert.doesNotMatch(panel({ filters: { categories: ["c1"] } }), narrow);
    });
    test("hidden when the search is already narrowed to a category", () => {
      assert.doesNotMatch(panel({ filters: { categories: ["c0"] }, scope: { category: "elektronika/telefony" } }), narrow);
    });
    test("hidden when the selected category is not in the result", () => {
      assert.doesNotMatch(panel({ filters: { categories: ["gone"] } }), narrow);
    });
  });

  test("price chart and the range inputs", () => {
    const g = group(panel({ filters: { priceMin: 1500, priceMax: null } }), "Ціна, грн");
    assert.match(g, /<figure class="price-chart">/);
    assert.match(g, /<input name="price-від"[^>]*value="1500"/);
    assert.match(g, /<input name="price-до"[^>]*value=""/);
  });

  test("preset checkboxes follow filters.presets", () => {
    const presets = (f: Partial<Filters>) =>
      [
        ...slice(panel({ filters: f }), '<ul class="presets">', "</ul>").matchAll(
          /<input type="checkbox"( checked="")?\/><span>([^<]+)<small>([^<]+)<\/small>/g,
        ),
      ].map((m) => [m[2], !!m[1]] as const);
    assert.deepEqual(
      presets({}),
      PRESETS.map((p) => [p.label, DEFAULT_FILTERS.presets.includes(p.id)]),
    );
    assert.deepEqual(
      presets({ presets: ["exchange"] }),
      PRESETS.map((p) => [p.label, p.id === "exchange"]),
    );
  });

  test("custom stop-words and required words are listed with remove buttons", () => {
    const html = panel({ filters: { exclude: ["mini", "64gb"], include: ["neverlock"] } });
    const tags = (g: string) => [...g.matchAll(/<li>([^<]+)<button aria-label="Прибрати «([^»]+)»">/g)].map((m) => m[1]);
    assert.deepEqual(tags(group(html, "Відсіювати")), ["mini", "64gb"]);
    assert.deepEqual(tags(group(html, "Точність")), ["neverlock"]);
    assert.doesNotMatch(panel(), /tag-list/);
  });

  test("boolean switches reflect the filters", () => {
    const checked = (html: string, label: string) => new RegExp(`<input type="checkbox" checked=""/><span>${label}`).test(html);
    const on = panel({ filters: { strictTitle: true, dedupe: true, excludeInDescription: true, deliveryOnly: true } });
    for (const l of ["Усі слова запиту в заголовку", "Прибирати дублікати", "Шукати стоп-слова і в описі", "Тільки з OLX-доставкою"])
      assert.ok(checked(on, l), l);
    const off = panel({ filters: { strictTitle: false, dedupe: false, excludeInDescription: false, deliveryOnly: false } });
    for (const l of ["Усі слова запиту в заголовку", "Прибирати дублікати", "Шукати стоп-слова і в описі", "Тільки з OLX-доставкою"])
      assert.ok(!checked(off, l), l);
  });

  test("segmented controls mark the current value", () => {
    const html = panel({ filters: { seller: "private", condition: "new" } });
    const on = [...html.matchAll(/<button role="radio" data-value="[^"]+" aria-checked="true" tabindex="0" class="is-on">([^<]+)<\/button>/g)].map(
      (m) => m[1],
    );
    assert.deepEqual(on, ["Приватні", "Нове"]);
    assert.equal(count(html, 'aria-checked="false"'), 4);
  });

  test("segmented controls are one Tab stop each (radio pattern): only the chosen option is focusable", () => {
    const html = panel({ filters: { seller: "private", condition: "new" } });
    assert.equal(count(html, 'aria-checked="true" tabindex="0"'), 2);
    assert.equal(count(html, 'aria-checked="false" tabindex="-1"'), 4);
  });

  test("age select marks the chosen option", () => {
    assert.match(panel({ filters: { maxAgeDays: 7 } }), /<option value="7" selected="">за тиждень<\/option>/);
  });

  test("«Повернути все сховане» only when something is hidden or blocked", () => {
    assert.match(group(panel({ blockedCount: 3 }), "Продавець"), /<button class="btn-ghost">Повернути все сховане \(3\)<\/button>/);
    assert.doesNotMatch(panel({ blockedCount: 0 }), /Повернути все/);
  });

  test("blocked sellers are listed by name, each with its own unblock button", () => {
    const html = group(panel({ blockedCount: 2, blocked: { "olx:1": "Іван", "olx:2": "Магазин <Техно>" }, onUnblock: () => {} }), "Продавець");
    assert.match(html, /Заблоковані продавці/);
    assert.match(html, /Іван<button aria-label="Розблокувати «Іван»">✕<\/button>/);
    assert.match(html, /Магазин &lt;Техно&gt;/, "names are escaped");
    assert.doesNotMatch(group(panel({ blockedCount: 0 }), "Продавець"), /Заблоковані продавці/);
  });

  describe("region select", () => {
    const options = (html: string) =>
      [...slice(html, "<select>", "</select>").matchAll(/<option value="([^"]*)"( selected="")?>([^<]+)<\/option>/g)].map((m) => ({
        value: m[1],
        selected: !!m[2],
        label: plain(m[3]),
      }));
    const regionSelect = (scope: Partial<Scope>, r = regions) => options(group(panel({ scope, regions: r }), "Де"));

    test("whole country first, then regions with counts", () => {
      assert.deepEqual(regionSelect({ region: "" }), [
        { value: "", selected: true, label: "Уся Україна" },
        { value: "ko", selected: false, label: "Київська · 1 234" },
        { value: "lv", selected: false, label: "Львівська · 56" },
      ]);
    });
    test("current region is selected", () => {
      assert.deepEqual(
        regionSelect({ region: "lv" })
          .filter((o) => o.selected)
          .map((o) => o.value),
        ["lv"],
      );
    });
    test("a region from the URL that is not in the facets still gets an option", () => {
      const opts = regionSelect({ region: "kiev" });
      assert.deepEqual(opts.at(-1), { value: "kiev", selected: true, label: "kiev" });
      assert.equal(opts.length, 4);
      // no facets (before a search, or OLX dropped them): every known region + the unknown one from the URL
      assert.equal(regionSelect({ region: "kiev" }, []).length, 1 + 23 + 1, "works before any search too");
    });

    test("with a region chosen OLX sends no facets: the region keeps its name and the others stay pickable", () => {
      const opts = regionSelect({ region: "ko" }, []);
      assert.deepEqual(
        opts.find((o) => o.value === "ko"),
        { value: "ko", selected: true, label: "Київська область" },
      );
      assert.ok(opts.some((o) => o.value === "lv" && o.label === "Львівська область"));
      assert.ok(!opts.some((o) => o.label === "ko"), "never the bare slug");
    });
  });
});

// ---------------------------------------------------------------------------

function bar(p: { scope?: Partial<Scope>; loading?: boolean; connected?: boolean; checked?: boolean; recent?: RecentSearch[] } = {}) {
  return render(
    h(SearchBar, {
      scope: { ...DEFAULT_SCOPE, q: "iphone 13", ...p.scope },
      loading: p.loading ?? false,
      mono: { connected: p.connected ?? false, checked: p.checked ?? true },
      recent: p.recent ?? [],
      onSubmit: noop,
      onPickRecent: noop,
      onRemoveRecent: noop,
      onMonoLogout: noop,
    }),
  );
}

describe("SearchBar", () => {
  test("input shows the query from scope", () => {
    assert.match(bar(), /<input class="search-input" type="search" name="q"[^>]* value="iphone 13"\/>/);
    assert.match(bar({ scope: { q: 'a "b" <c>' } }), /value="a &quot;b&quot; &lt;c&gt;"/, "escaped");
  });

  test("recent suggestions are closed on first render", () => {
    const html = bar({ recent: [{ q: "iphone 13 pro", url: "?q=x", at: 1 }] });
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /recent-pop|iphone 13 pro/);
  });

  test("OLX checkbox follows scope.sources", () => {
    assert.match(bar(), /<input type="checkbox" checked=""\/><span>OLX<\/span>/);
    assert.match(bar({ scope: { sources: ["monomarket"] }, connected: true }), /<input type="checkbox"\/><span>OLX<\/span>/);
  });

  test("monoмаркет is disabled with a hint when mono is not connected", () => {
    const html = bar({ connected: false, scope: { sources: ["olx", "monomarket"] } });
    assert.match(html, /<label class="source is-off" title="Спершу увійдіть у mono"><input type="checkbox" disabled=""\/><span>monoмаркет<\/span>/);
  });

  test("monoмаркет is enabled (and checked per scope) when connected", () => {
    assert.match(
      bar({ connected: true, scope: { sources: ["olx", "monomarket"] } }),
      /<label class="source "><input type="checkbox" checked=""\/><span>monoмаркет<\/span>/,
    );
    assert.match(bar({ connected: true, scope: { sources: ["olx"] } }), /<label class="source "><input type="checkbox"\/><span>monoмаркет<\/span>/);
  });

  test("account: login link when not connected", () => {
    const html = bar({ connected: false });
    assert.match(html, /<a class="btn-secondary" href="\/api\/mono\/login">Увійти в mono<\/a>/);
    assert.doesNotMatch(html, /mono підключено|Вийти/);
  });

  test("account: status and logout when connected", () => {
    const html = bar({ connected: true });
    assert.match(html, /<span class="account-on">mono підключено<\/span><button class="btn-ghost">Вийти<\/button>/);
    assert.doesNotMatch(html, /Увійти в mono/);
  });

  test("account: nothing until the mono status is checked", () => {
    assert.match(bar({ checked: false }), /<div class="account"><\/div>/);
  });

  test("submit button says «Шукаю…» and is disabled while loading", () => {
    assert.match(bar({ loading: true }), /<button class="btn-primary search-go" disabled="">Шукаю…<\/button>/);
    assert.match(bar({ loading: false }), /<button class="btn-primary search-go">Шукати<\/button>/);
  });

  test("depth select marks scope.pages", () => {
    assert.match(plain(text(bar())), /Глибина/);
    assert.match(bar({ scope: { pages: 10 } }), /<option value="10" selected="">~400 оголошень<\/option>/);
    assert.equal(count(bar({ scope: { pages: 5 } }), 'selected=""'), 1);
  });
});

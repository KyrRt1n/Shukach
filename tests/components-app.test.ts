// Smoke render of the whole App with stubbed browser globals. renderToStaticMarkup runs no effects,
// so this is the first paint: the idle (Welcome) screen, built from the URL and localStorage.
import "./helpers/tsx-loader.ts";
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { createElement as h } from "react";
import { count, plain, render, text } from "./helpers/render.ts";

const { App } = await import("../web/src/App.tsx");

const GLOBALS = ["location", "history", "localStorage", "fetch"] as const;
const saved = new Map(GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

function stub(name: (typeof GLOBALS)[number], value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

let fetchCalls: string[] = [];

/** browser-ish globals; fetch never resolves so nothing could ever leave the idle state */
function browser({ search = "", storage = {} as Record<string, string>, brokenStorage = false } = {}) {
  fetchCalls = [];
  const data = new Map(Object.entries(storage));
  stub("location", { search, pathname: "/", href: `http://localhost/${search}` });
  stub("history", { replaceState: () => {} });
  stub("localStorage", {
    getItem: (k: string) => {
      if (brokenStorage) throw new Error("SecurityError");
      return data.get(k) ?? null;
    },
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  });
  stub("fetch", (url: string) => {
    fetchCalls.push(String(url));
    return new Promise(() => {});
  });
}

afterEach(() => {
  for (const [k, d] of saved) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete (globalThis as Record<string, unknown>)[k];
  }
});

const app = () => render(h(App));

describe("App (first render)", () => {
  test("fresh visit shows the search bar and the Welcome screen", () => {
    browser();
    const html = app();
    assert.match(html, /<header class="top">/);
    assert.match(html, /<input class="search-input"[^>]* value=""\/>/);
    assert.match(html, /<section class="welcome"><h1>OLX без чохлів, скупщиків/);
    assert.match(html, /<p>Спробуйте<\/p>/);
    assert.equal(count(html, 'class="recent-chip"'), 0);
    // nothing of the results workspace yet
    assert.doesNotMatch(html, /class="workspace"|class="sieve|Фільтри|Шукаю…/);
    // mono status is unknown until the effect runs, so no login/logout yet
    assert.match(html, /<div class="account"><\/div>/);
    assert.doesNotMatch(html, /Вхід у mono не вдався/);
    assert.match(html, /<footer class="foot">/);
    assert.deepEqual(fetchCalls, [], "server rendering runs no effects, so no requests");
  });

  test("recent searches from localStorage replace the examples", () => {
    const recent = [
      { q: "steam deck", url: "?q=steam+deck", at: 2 },
      { q: "iphone 13", url: "?q=iphone+13", at: 1 },
      { q: 42, url: "?", at: 0 }, // junk entries are dropped
    ];
    browser({ storage: { "shukach.recent": JSON.stringify(recent) } });
    const html = app();
    assert.match(html, /<p>Нещодавні пошуки<\/p>/);
    assert.equal(count(html, 'class="recent-chip"'), 2);
    assert.ok(html.includes('<button class="btn-secondary">steam deck</button>'));
    assert.doesNotMatch(html, /Спробуйте/);
  });

  test("a shared link fills the search box; mono_error shows an alert", () => {
    browser({ search: "?q=iphone%2013&pages=10&mono_error=%D0%B2%D1%96%D0%B4%D0%BC%D0%BE%D0%B2%D0%B0" });
    const html = app();
    assert.match(html, /<input class="search-input"[^>]* value="iphone 13"\/>/);
    assert.match(html, /<option value="10" selected="">/);
    assert.match(html, /<div class="notices is-page" role="alert"><p class="notice">Вхід у mono не вдався: відмова<button /);
    assert.match(plain(text(html)), /Вхід у mono не вдався: відмова/);
    // still idle until the effect starts the search
    assert.match(html, /class="welcome"/);
  });

  test("blocked localStorage does not break the first render", () => {
    browser({ brokenStorage: true });
    const html = app();
    assert.match(html, /class="welcome"/);
    assert.match(html, /<p>Спробуйте<\/p>/);
  });
});

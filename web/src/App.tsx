import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SearchResponse, Source } from "../../shared/types.ts";
import { FilterPanel } from "./components/FilterPanel.tsx";
import { Lot } from "./components/Lot.tsx";
import { MonoNotice, type MonoStatus } from "./components/MonoNotice.tsx";
import { SearchBar } from "./components/SearchBar.tsx";
import { Sieve } from "./components/Sieve.tsx";
import { UndoToast, type Undo } from "./components/UndoToast.tsx";
import { Welcome } from "./components/Welcome.tsx";
import { DEFAULT_FILTERS, applyFilters, reasonLabel, type Filters, type Reason } from "./lib/filters.ts";
import { fromUrl, store, toUrl, type RecentSearch, type Scope } from "./lib/storage.ts";

type Load = { state: "idle" } | { state: "loading" } | { state: "error"; message: string } | { state: "done"; data: SearchResponse };

const PAGE = 60;

export function App() {
  const initial = useMemo(fromUrl, []);
  // read once on mount: the URL sync effect below rewrites location.search right after
  const justConnected = useMemo(() => new URLSearchParams(location.search).get("mono") === "connected", []);
  const [scope, setScope] = useState<Scope>(initial.scope);
  const [filters, setFilters] = useState<Filters>(initial.filters);
  const [load, setLoad] = useState<Load>({ state: "idle" });
  const [hiddenIds, setHiddenIds] = useState(store.hiddenIds);
  const [blocked, setBlocked] = useState(store.blocked);
  const [peek, setPeek] = useState<Reason | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [mono, setMono] = useState<MonoStatus>({ connected: false, checked: false });
  const [monoError, setMonoError] = useState(() => new URLSearchParams(location.search).get("mono_error"));
  const [recent, setRecent] = useState(store.recent);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const closeUndo = useCallback(() => setUndo(null), []);
  const reqId = useRef(0);
  const inflight = useRef<AbortController | null>(null);
  /** null until /api/mono/status answers */
  const monoConnected = useRef<boolean | null>(null);

  // ---- data ----
  const runSearch = useCallback(async (s: Scope) => {
    if (s.q.trim().length < 2) return;
    const id = ++reqId.current;
    // the previous search is no longer wanted: stop it instead of letting the server finish it for nothing
    inflight.current?.abort();
    const ctrl = new AbortController();
    inflight.current = ctrl;
    setLoad({ state: "loading" });
    setPeek(null);
    setLimit(PAGE);
    // known to be logged out: don't ask the server for monoмаркет just to get "not connected" back
    const sources = monoConnected.current === false ? withoutMono(s.sources) : s.sources;
    const p = new URLSearchParams({ q: s.q, sources: sources.join(","), pages: String(s.pages) });
    if (s.region) p.set("region", s.region);
    if (s.category) p.set("category", s.category);
    try {
      const res = await fetch(`/api/search?${p}`, { signal: ctrl.signal });
      const body = await res.json().catch(() => ({ error: `Сервер Шукача недоступний (${res.status})` }));
      if (id !== reqId.current) return;
      if (!res.ok) throw new Error(body.error ?? `Сервер відповів ${res.status}`);
      setLoad({ state: "done", data: body });
    } catch (e) {
      if (id !== reqId.current || (e as Error).name === "AbortError") return;
      setLoad({ state: "error", message: (e as Error).message || "Не вдалося зʼєднатися з сервером" });
    }
  }, []);

  useEffect(() => {
    // back from the mono login: wait for the status, then run the search once, with monoмаркет if it's connected
    if (initial.scope.q && !justConnected) runSearch(initial.scope);
    fetch("/api/mono/status")
      .then((r) => r.json())
      .then((s) => {
        setMono({ connected: !!s.connected, checked: true });
        monoConnected.current = !!s.connected;
        // a shared link may ask for monoмаркет: without a login, quietly search OLX only from now on
        if (!s.connected) setScope((sc) => (sc.sources.includes("monomarket") ? { ...sc, sources: withoutMono(sc.sources) } : sc));
        if (!justConnected) return;
        // came back from mono, but the connector doesn't answer: say so instead of silently showing "Увійти"
        if (!s.connected) setMonoError(s.error ?? "сервер не зберіг вхід, спробуйте ще раз");
        const sc = initial.scope;
        const next = s.connected && !sc.sources.includes("monomarket") ? { ...sc, sources: [...sc.sources, "monomarket" as const] } : sc;
        setScope(next);
        if (next.q) runSearch(next);
      })
      .catch(() => {
        setMono({ connected: false, checked: true });
        monoConnected.current = false;
        if (justConnected && initial.scope.q) runSearch(initial.scope);
      });
  }, [initial, justConnected, runSearch]);

  const monoLogout = async () => {
    await fetch("/api/mono/logout", { method: "POST" }).catch(() => {});
    setMono({ connected: false, checked: true });
    monoConnected.current = false;
    setScope((sc) => ({ ...sc, sources: withoutMono(sc.sources) }));
  };

  const pickRecent = (r: RecentSearch) => {
    history.replaceState(null, "", r.url);
    const next = fromUrl();
    setScope(next.scope);
    setFilters(next.filters);
    runSearch(next.scope);
  };

  // the filter drawer (narrow screens) behaves like a dialog: page doesn't scroll under it,
  // focus moves in, Tab stays inside, Escape closes, focus returns to the button that opened it
  const drawerRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!filtersOpen) return;
    const drawer = drawerRef.current;
    const toggle = toggleRef.current;
    const focusables = () =>
      [...(drawer?.querySelectorAll<HTMLElement>("button, input, select, a[href], [tabindex]:not([tabindex='-1'])") ?? [])].filter(
        (el) => !el.hasAttribute("disabled") && el.offsetParent !== null,
      );
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return setFiltersOpen(false);
      if (e.key !== "Tab") return;
      const els = focusables();
      if (!els.length) return;
      const first = els[0]!;
      const last = els[els.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      toggle?.focus();
    };
  }, [filtersOpen]);

  // keep the URL shareable, and remember the search (with its filters) once it has run
  const searched = load.state === "done" ? load.data.query : null;
  useEffect(() => {
    const url = toUrl(scope, filters);
    history.replaceState(null, "", url);
    if (searched && searched === scope.q.trim()) setRecent(store.addRecent(scope.q, url));
  }, [scope, filters, searched]);

  const submit = (next: Scope) => {
    // a new query invalidates the category picked for the previous one
    const changedQuery = next.q.trim() !== scope.q.trim();
    const s = changedQuery ? { ...next, category: "" } : next;
    if (changedQuery) setFilters((f) => ({ ...f, categories: [], cities: [], priceMin: null, priceMax: null }));
    setScope(s);
    runSearch(s);
  };

  // ---- filtering ----
  const lists = useMemo(() => ({ hiddenIds, blockedSellers: new Set(Object.keys(blocked)) }), [hiddenIds, blocked]);
  const result = useMemo(
    () => (load.state === "done" ? applyFilters(load.data.items, filters, load.data.query, lists) : null),
    [load, filters, lists],
  );

  const patch = (p: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...p }));
    setLimit(PAGE);
  };

  // functional updates: an undo may run after other hides/blocks changed the lists
  const saveHidden = (fn: (s: Set<string>) => Set<string>) =>
    setHiddenIds((prev) => {
      const next = fn(prev);
      store.setHiddenIds(next);
      return next;
    });
  const saveBlocked = (fn: (m: Record<string, string>) => Record<string, string>) =>
    setBlocked((prev) => {
      const next = fn(prev);
      store.setBlocked(next);
      return next;
    });

  const hideItem = (id: string) => {
    saveHidden((s) => new Set(s).add(id));
    setUndo({ label: "Оголошення сховано", restore: () => saveHidden((s) => new Set([...s].filter((x) => x !== id))) });
  };
  const unblockSeller = (id: string) => saveBlocked(({ [id]: _, ...rest }) => rest);
  const blockSeller = (id: string, name: string) => {
    saveBlocked((m) => ({ ...m, [id]: name }));
    setUndo({ label: `Продавця «${name}» заблоковано`, restore: () => unblockSeller(id) });
  };
  const unblockAll = () => {
    setBlocked({});
    store.setBlocked({});
    const none = new Set<string>();
    setHiddenIds(none);
    store.setHiddenIds(none);
  };

  const narrowToCategory = (path: string) => {
    const s = { ...scope, category: path };
    setScope(s);
    patch({ categories: [] });
    runSearch(s);
  };

  const peeked = peek && result ? result.hidden.filter((h) => h.reason === peek) : [];
  const median = result?.price.median ?? null;
  const data = load.state === "done" ? load.data : null;
  const activeCount = countActive(filters);

  return (
    <div className="app">
      <SearchBar
        scope={scope}
        loading={load.state === "loading"}
        mono={mono}
        recent={recent}
        onSubmit={submit}
        onPickRecent={pickRecent}
        onRemoveRecent={(q) => setRecent(store.removeRecent(q))}
        onMonoLogout={monoLogout}
      />

      {monoError && (
        <div className="notices is-page" role="alert">
          <p className="notice">
            Вхід у mono не вдався: {monoError}
            <button className="btn-ghost" onClick={() => setMonoError(null)} aria-label="Закрити">
              ✕
            </button>
          </p>
        </div>
      )}

      {load.state === "idle" && (
        <Welcome
          recent={recent}
          onPick={(q) => submit({ ...scope, q })}
          onPickRecent={pickRecent}
          onRemoveRecent={(q) => setRecent(store.removeRecent(q))}
        />
      )}

      {load.state !== "idle" && (
        <div className="workspace">
          <aside
            ref={drawerRef}
            className={`filters ${filtersOpen ? "is-open" : ""}`}
            aria-label="Фільтри"
            role={filtersOpen ? "dialog" : undefined}
            aria-modal={filtersOpen || undefined}
          >
            <div className="filters-head">
              <h2>Фільтри</h2>
              <button className="btn-ghost" onClick={() => patch({ ...DEFAULT_FILTERS, sort: filters.sort })} disabled={!activeCount}>
                Скинути
              </button>
              <button className="btn-ghost filters-close" onClick={() => setFiltersOpen(false)}>
                Готово
              </button>
            </div>
            <FilterPanel
              filters={filters}
              patch={patch}
              result={result}
              regions={data?.regions ?? []}
              scope={scope}
              onScope={(s) => {
                setScope(s);
                runSearch(s);
              }}
              onNarrow={narrowToCategory}
              blockedCount={Object.keys(blocked).length + hiddenIds.size}
              onUnblockAll={unblockAll}
              blocked={blocked}
              onUnblock={unblockSeller}
            />
          </aside>

          <main className="results" id="results" tabIndex={-1}>
            {data && <MonoNotice sources={data.sources} />}

            {load.state === "loading" && <Skeleton />}

            {load.state === "error" && (
              <div className="state-box" role="alert">
                <h2>Пошук не вдався</h2>
                <p>{load.message}</p>
                <button className="btn-primary" onClick={() => runSearch(scope)}>
                  Повторити пошук
                </button>
              </div>
            )}

            {data && result && (
              <>
                <Sieve
                  total={data.items.length}
                  result={result}
                  peek={peek}
                  onPeek={setPeek}
                  tookMs={data.tookMs}
                  sources={data.sources}
                  extraQueries={data.sources.find((s) => s.source === "olx")?.extraQueries}
                />

                <div className="results-bar">
                  <button ref={toggleRef} className="btn-secondary filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(true)}>
                    Фільтри{activeCount ? ` · ${activeCount}` : ""}
                  </button>
                  {scope.category && (
                    <span className="scope-chip">
                      Лише категорія на OLX
                      <button aria-label="Шукати у всіх категоріях" onClick={() => narrowToCategory("")}>
                        ✕
                      </button>
                    </span>
                  )}
                  <label className="sort">
                    <span>Сортувати</span>
                    <select value={filters.sort} onChange={(e) => patch({ sort: e.target.value as Filters["sort"] })}>
                      <option value="smart">Найточніші збіги</option>
                      <option value="price_asc">Спочатку дешевші</option>
                      <option value="price_desc">Спочатку дорожчі</option>
                      <option value="newest">Спочатку нові</option>
                    </select>
                  </label>
                </div>

                {peek && (
                  <section className="peek" aria-label={`Сховані: ${reasonLabel(peek)}`}>
                    <div className="peek-head">
                      <p>
                        Застрягло в ситі: <strong>{reasonLabel(peek)}</strong>, {peeked.length}
                      </p>
                      <button className="btn-ghost" onClick={() => setPeek(null)}>
                        Закрити
                      </button>
                    </div>
                    <ul className="lots is-peek">
                      {peeked.slice(0, 40).map((h) => (
                        <Lot key={h.item.id} item={h.item} median={median} why={h.term ? `«${h.term}»` : undefined} />
                      ))}
                    </ul>
                  </section>
                )}

                {result.visible.length === 0 ? (
                  <div className="state-box">
                    <h2>Сито нічого не пропустило</h2>
                    <p>Усе знайдене сховали фільтри. Відкрийте найбільшу причину вище, щоб побачити, що застрягло, або послабте фільтри.</p>
                    <button className="btn-secondary" onClick={() => patch({ ...DEFAULT_FILTERS, sort: filters.sort })}>
                      Скинути фільтри
                    </button>
                  </div>
                ) : (
                  <ul className="lots">
                    {result.visible.slice(0, limit).map((it) => (
                      <Lot key={it.id} item={it} median={median} onHide={hideItem} onBlock={blockSeller} />
                    ))}
                  </ul>
                )}

                {result.visible.length > limit && (
                  <button className="btn-secondary more" onClick={() => setLimit((l) => l + PAGE)}>
                    Показати ще {Math.min(PAGE, result.visible.length - limit)}
                  </button>
                )}
              </>
            )}
          </main>
          {filtersOpen && <div className="scrim" onClick={() => setFiltersOpen(false)} />}
        </div>
      )}

      <UndoToast undo={undo} onClose={closeUndo} />

      <footer className="foot">
        <p>Pet-проєкт. Дані з публічних сторінок OLX та офіційного коннектора mono. Не повʼязаний з OLX чи monobank.</p>
      </footer>
    </div>
  );
}

/** sources without monoмаркет; never empty */
function withoutMono(sources: Source[]): Source[] {
  const rest = sources.filter((s) => s !== "monomarket");
  return rest.length ? rest : ["olx"];
}

function countActive(f: Filters) {
  return (Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]).filter(
    (k) => k !== "sort" && JSON.stringify(f[k]) !== JSON.stringify(DEFAULT_FILTERS[k]),
  ).length;
}

function Skeleton() {
  return (
    <div aria-busy="true" aria-label="Завантаження">
      <div className="sieve is-skeleton" />
      <ul className="lots">
        {Array.from({ length: 6 }, (_, i) => (
          <li key={i} className="lot is-skeleton">
            <div className="lot-photo" />
            <div className="lot-body">
              <div className="sk-line" style={{ width: "70%" }} />
              <div className="sk-line" style={{ width: "40%" }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

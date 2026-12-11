import { useEffect, useRef, useState } from "react";
import type { Source } from "../../../shared/types.ts";
import type { RecentSearch, Scope } from "../lib/storage.ts";
import type { MonoStatus } from "./MonoNotice.tsx";

export function SearchBar({
  scope,
  loading,
  mono,
  recent,
  onSubmit,
  onPickRecent,
  onRemoveRecent,
  onMonoLogout,
}: {
  scope: Scope;
  loading: boolean;
  mono: MonoStatus;
  recent: RecentSearch[];
  onSubmit: (s: Scope) => void;
  onPickRecent: (r: RecentSearch) => void;
  onRemoveRecent: (q: string) => void;
  onMonoLogout: () => void;
}) {
  const [draft, setDraft] = useState(scope);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const boxRef = useRef<HTMLDivElement>(null);
  // scope changes from outside (mono connected, region picked): take them, but keep a query being typed
  const lastQ = useRef(scope.q);
  useEffect(() => {
    setDraft((d) => ({ ...scope, q: scope.q !== lastQ.current ? scope.q : d.q }));
    lastQ.current = scope.q;
  }, [scope]);

  const q = draft.q.trim().toLowerCase();
  const suggestions = recent.filter((r) => !q || (r.q.toLowerCase().includes(q) && r.q.toLowerCase() !== q)).slice(0, 8);
  const showList = open && suggestions.length > 0;

  const toggle = (id: Source) => {
    const has = draft.sources.includes(id);
    const sources = has ? draft.sources.filter((s) => s !== id) : [...draft.sources, id];
    if (sources.length) setDraft({ ...draft, sources });
  };

  const pick = (r: RecentSearch) => {
    setOpen(false);
    setActive(-1);
    onPickRecent(r);
  };

  return (
    <header className="top">
      <a className="skip" href="#results">
        Перейти до результатів
      </a>
      <a className="logo" href="/" aria-label="Шукач, на головну" translate="no">
        <span className="logo-tag" aria-hidden />
        Шукач
      </a>
      <form
        className="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(false);
          onSubmit(draft);
        }}
      >
        <div
          className="search-box"
          ref={boxRef}
          onBlur={(e) => {
            if (!boxRef.current?.contains(e.relatedTarget as Node)) setOpen(false);
          }}
        >
          <input
            className="search-input"
            type="search"
            name="q"
            value={draft.q}
            onChange={(e) => {
              setDraft({ ...draft, q: e.target.value });
              setOpen(true);
              setActive(-1);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (!showList) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, suggestions.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, -1));
              } else if (e.key === "Enter" && active >= 0) {
                e.preventDefault();
                pick(suggestions[active]);
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
            placeholder="Наприклад, iPhone 13 128…"
            aria-label="Пошуковий запит"
            role="combobox"
            aria-expanded={showList}
            aria-controls="recent-list"
            aria-activedescendant={active >= 0 ? `recent-${active}` : undefined}
            autoComplete="off"
            enterKeyHint="search"
            minLength={2}
            maxLength={120}
            required
          />
          {showList && (
            <div className="recent-pop">
              <p className="recent-head">Нещодавні</p>
              <ul id="recent-list" role="listbox" aria-label="Нещодавні пошуки">
                {suggestions.map((r, i) => (
                  <li key={r.q} id={`recent-${i}`} role="option" aria-selected={i === active} className={i === active ? "is-active" : ""}>
                    <button type="button" className="recent-q" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(r)}>
                      {r.q}
                    </button>
                    <button
                      type="button"
                      className="recent-x"
                      tabIndex={-1}
                      aria-label={`Видалити «${r.q}» з історії`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => onRemoveRecent(r.q)}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <button className="btn-primary search-go" disabled={loading}>
          {loading ? "Шукаю…" : "Шукати"}
        </button>
        <div className="search-opts">
          <fieldset className="sources">
            <legend className="sr-only">Де шукати</legend>
            <label className="source">
              <input type="checkbox" checked={draft.sources.includes("olx")} onChange={() => toggle("olx")} />
              <span>OLX</span>
            </label>
            <label className={`source ${mono.connected ? "" : "is-off"}`} title={mono.connected ? undefined : "Спершу увійдіть у mono"}>
              <input
                type="checkbox"
                checked={mono.connected && draft.sources.includes("monomarket")}
                disabled={!mono.connected}
                onChange={() => toggle("monomarket")}
              />
              <span>monoмаркет</span>
            </label>
          </fieldset>
          <label className="depth">
            <span>Глибина</span>
            <select value={draft.pages} onChange={(e) => setDraft({ ...draft, pages: Number(e.target.value) })}>
              <option value={3}>~120 оголошень</option>
              <option value={5}>~200 оголошень</option>
              <option value={10}>~400 оголошень</option>
              {![3, 5, 10].includes(draft.pages) && <option value={draft.pages}>~{draft.pages * 40} оголошень</option>}
            </select>
          </label>
        </div>
      </form>
      <div className="account">
        {mono.checked &&
          (mono.connected ? (
            <>
              <span className="account-on">mono підключено</span>
              <button className="btn-ghost" onClick={onMonoLogout}>
                Вийти
              </button>
            </>
          ) : (
            <a
              className="btn-secondary"
              href="/api/mono/login"
              // come back to this exact search (the URL is kept in sync with history.replaceState)
              onClick={(e) => (e.currentTarget.href = `/api/mono/login?return=${encodeURIComponent(location.pathname + location.search)}`)}
            >
              Увійти в mono
            </a>
          ))}
      </div>
    </header>
  );
}

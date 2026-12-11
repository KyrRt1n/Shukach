import type { RecentSearch } from "../lib/storage.ts";

const EXAMPLES = ["iPhone 13 128", "32gb 2x16 3600", "Steam Deck", "велосипед Merida", "PlayStation 5", "MacBook Air M1"];

export function Welcome({
  recent,
  onPick,
  onPickRecent,
  onRemoveRecent,
}: {
  recent: RecentSearch[];
  onPick: (q: string) => void;
  onPickRecent: (r: RecentSearch) => void;
  onRemoveRecent: (q: string) => void;
}) {
  return (
    <section className="welcome">
      <h1>
        OLX без чохлів, скупщиків
        <br />і запчастин замість товару
      </h1>
      <p className="welcome-lead">
        Шукач завантажує сотні оголошень і просіює їх: лишає тільки те, що ви шукали, рахує ринкову ціну й показує, що саме відсіяно і чому.
      </p>
      <div className="welcome-try">
        {recent.length > 0 ? (
          <>
            <p>Нещодавні пошуки</p>
            <ul>
              {recent.slice(0, 8).map((r) => (
                <li key={r.q} className="recent-chip">
                  <button className="btn-secondary" onClick={() => onPickRecent(r)}>
                    {r.q}
                  </button>
                  <button className="recent-x" aria-label={`Видалити «${r.q}» з історії`} onClick={() => onRemoveRecent(r.q)}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p>Спробуйте</p>
            <ul>
              {EXAMPLES.map((q) => (
                <li key={q}>
                  <button className="btn-secondary" onClick={() => onPick(q)}>
                    {q}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <figure className="welcome-demo" aria-label="Приклад: що відсіює сито">
        <p className="welcome-demo-cap">Перша сторінка OLX за запитом «iphone 13»</p>
        <div className="demo-bar">
          <span className="seg is-passed" style={{ width: "31%" }} />
          <span className="seg is-caught" style={{ width: "54%" }} />
          <span className="seg is-caught" style={{ width: "15%" }} />
        </div>
        <dl className="demo-legend">
          <div>
            <dt>16</dt>
            <dd>смартфонів</dd>
          </div>
          <div>
            <dt>28</dt>
            <dd>чохлів</dd>
          </div>
          <div>
            <dt>8</dt>
            <dd>скло, плівки, запчастини</dd>
          </div>
        </dl>
      </figure>
    </section>
  );
}

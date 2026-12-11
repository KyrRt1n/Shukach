import type { SourceResult } from "../../../shared/types.ts";
import type { FilterResult, Reason } from "../lib/filters.ts";

const SOURCE_NAME = { olx: "OLX", monomarket: "monoмаркет" } as const;
import { reasonLabel } from "../lib/filters.ts";
import { money, plural } from "../lib/format.ts";

/**
 * Signature element: shows what the filters caught.
 * One bar = everything fetched; the solid part passed, each hatched segment is a reason.
 */
export function Sieve({
  total,
  result,
  peek,
  onPeek,
  tookMs,
  sources,
  extraQueries = [],
}: {
  sources: SourceResult[];
  extraQueries?: string[];
  total: number;
  result: FilterResult;
  peek: Reason | null;
  onPeek: (r: Reason | null) => void;
  tookMs: number;
}) {
  const passed = result.visible.length;
  const pct = (n: number) => `${total ? (n / total) * 100 : 0}%`;
  const median = result.price.median;

  return (
    <section className="sieve" aria-label="Що відсіяли фільтри">
      <div className="sieve-head">
        <p className="sieve-count" aria-live="polite">
          <strong>{money(passed)}</strong>
          <span>з {plural(total, "знайденого", "знайдених", "знайдених")} пройшли сито</span>
        </p>
        {median != null && (
          <p className="sieve-median">
            <span>Ринкова ціна</span>
            <strong>{money(median)} грн</strong>
          </p>
        )}
      </div>

      <div className="sieve-bar" aria-hidden="true">
        <span className="seg is-passed" style={{ width: pct(passed) }} />
        {result.reasons.map((r) => (
          <button
            key={r.reason}
            className={`seg is-caught ${peek === r.reason ? "is-active" : ""}`}
            style={{ width: pct(r.count) }}
            onClick={() => onPeek(peek === r.reason ? null : r.reason)}
            aria-label={`${reasonLabel(r.reason)}: ${r.count}`}
            tabIndex={-1}
          />
        ))}
      </div>

      {result.reasons.length > 0 && (
        <ul className="sieve-reasons">
          {result.reasons.map((r) => (
            <li key={r.reason}>
              <button
                className={`reason ${peek === r.reason ? "is-active" : ""}`}
                aria-pressed={peek === r.reason}
                onClick={() => onPeek(peek === r.reason ? null : r.reason)}
              >
                {reasonLabel(r.reason)} <span>{money(r.count)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="sieve-foot">
        {sources
          .filter((s) => s.ok)
          .map(
            (s) =>
              `${SOURCE_NAME[s.source]}: ${money(s.fetched)}${s.total && s.total > s.fetched ? ` з ${money(s.total)}${s.total >= 1000 ? "+" : ""}` : ""}`,
          )
          .join(" · ")}
        {extraQueries.length > 0 && <>. На OLX також шукали ширше «{extraQueries.join("», «")}», бо він не знаходить інші написання</>}
        {sources.some((s) => s.ok) && sources.filter((s) => s.ok).every((s) => s.cached) ? ", з кешу" : `, ${(tookMs / 1000).toFixed(1)} с`}
        {sources
          .filter((s) => s.ok && s.failedPages)
          .map((s) => (
            <span key={s.source} className="sieve-partial">
              . {SOURCE_NAME[s.source]}: не вдалося завантажити {plural(s.failedPages!, "сторінку", "сторінки", "сторінок")}, результат неповний
            </span>
          ))}
      </p>
    </section>
  );
}

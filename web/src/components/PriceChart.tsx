import type { PriceStats } from "../lib/filters.ts";
import { money } from "../lib/format.ts";

/** Price distribution of what passed the content filters; bars outside the chosen range fade out */
export function PriceChart({ stats, min, max }: { stats: PriceStats; min: number | null; max: number | null }) {
  const { bins, lo, hi, median } = stats;
  if (bins.length < 2) return null;
  const peak = Math.max(...bins, 1);
  const w = 100 / bins.length;
  const step = (hi - lo) / bins.length;
  const x = (v: number) => ((v - lo) / (hi - lo)) * 100;

  return (
    <figure className="price-chart">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={`Розподіл цін від ${money(lo)} до ${money(hi)} грн`}>
        {bins.map((n, i) => {
          const from = lo + i * step;
          const to = from + step;
          const inRange = (min == null || to >= min) && (max == null || from <= max);
          const h = n ? Math.max(2, (n / peak) * 38) : 0;
          return <rect key={i} x={i * w + 0.4} width={w - 0.8} y={40 - h} height={h} className={inRange ? "bar" : "bar is-out"} />;
        })}
        {median != null && median >= lo && median <= hi && <line x1={x(median)} x2={x(median)} y1={0} y2={40} className="median" />}
      </svg>
      <figcaption>
        <span>{money(lo)}</span>
        {median != null && <span className="price-chart-median">медіана {money(median)}</span>}
        <span>{money(hi)}</span>
      </figcaption>
    </figure>
  );
}

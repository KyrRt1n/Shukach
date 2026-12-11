import type { Listing } from "../shared/types.ts";

/** UAH per 1 unit of currency, keyed by ISO code ("USD": 41.2). Always has UAH: 1 */
export type Rates = Record<string, number>;

const NBU_URL = "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json";
const TTL = 12 * 3_600_000;
const RETRY_AFTER = 10 * 60_000;

let good: { rates: Rates; at: number } | null = null;
let failedAt = 0;
/** log only the first failure of a streak, not every retry */
let failing = false;
let inflight: Promise<Rates> | null = null;

async function load(): Promise<Rates> {
  try {
    const res = await fetch(NBU_URL, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!Array.isArray(data)) throw new Error("unexpected response shape");
    const rates: Rates = { UAH: 1 };
    for (const r of data) {
      if (typeof r?.cc === "string" && r.cc !== "UAH" && typeof r?.rate === "number" && Number.isFinite(r.rate) && r.rate > 0) rates[r.cc] = r.rate;
    }
    if (Object.keys(rates).length === 1) throw new Error("no rates in response");
    good = { rates, at: Date.now() };
    failing = false;
    return rates;
  } catch (e) {
    failedAt = Date.now();
    if (!failing) console.warn(`[rates] NBU exchange rates unavailable: ${e instanceof Error ? e.message : e}`);
    failing = true;
    return good?.rates ?? { UAH: 1 };
  }
}

/**
 * NBU official rates, cached for 12h. Never throws: on failure returns the last good
 * rates (or just UAH) and waits 10 minutes before asking NBU again.
 */
export async function getRates(): Promise<Rates> {
  const now = Date.now();
  if (good && now - good.at < TTL) return good.rates;
  if (now - failedAt < RETRY_AFTER) return good?.rates ?? { UAH: 1 };
  // concurrent searches share one request
  inflight ??= load().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Adds `priceUah` so the client can compare / sort listings priced in different currencies */
export function withUah(items: Listing[], rates: Rates): Listing[] {
  return items.map((it) => {
    const rate = it.currency === "UAH" ? 1 : rates[it.currency];
    const priceUah = it.price == null || rate == null ? null : it.currency === "UAH" ? it.price : Math.round(it.price * rate);
    return { ...it, priceUah };
  });
}

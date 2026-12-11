export class TtlCache<V> {
  private map = new Map<string, { v: V; exp: number }>();
  private ttl: number;
  private max: number;

  constructor(ttlMs: number, max: number) {
    this.ttl = ttlMs;
    this.max = max;
  }

  get(k: string): V | undefined {
    const e = this.map.get(k);
    if (!e) return undefined;
    if (e.exp < Date.now()) {
      this.map.delete(k);
      return undefined;
    }
    return e.v;
  }

  set(k: string, v: V) {
    // re-setting a key moves it to the end; only a new key may push the oldest one out
    if (this.map.has(k)) this.map.delete(k);
    else if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(k, { v, exp: Date.now() + this.ttl });
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Fixed-window per-key limiter, enough for a public demo */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private limit: number;
  private windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  private lastSweep = 0;

  allow(key: string): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.reset < now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      // drop only expired windows: clearing everything would reset the limit for everyone
      if (this.hits.size > 10_000 && now - this.lastSweep > this.windowMs / 10) {
        this.lastSweep = now;
        for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
      }
      return true;
    }
    h.n++;
    return h.n <= this.limit;
  }
}

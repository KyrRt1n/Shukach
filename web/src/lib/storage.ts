/** Per-browser state. Every access is guarded: private mode / blocked storage must not break the app. */
import { DEFAULT_FILTERS, type Filters } from "./filters.ts";
import type { Source } from "../../../shared/types.ts";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isRecent(v: unknown): v is RecentSearch {
  return isObject(v) && typeof v.q === "string" && typeof v.url === "string" && typeof v.at === "number" && Number.isFinite(v.at);
}

function stringArray(v: unknown, maxItems = Infinity, maxLen = Infinity): string[] | null {
  if (!Array.isArray(v)) return null;
  return v
    .filter((s): s is string => typeof s === "string")
    .slice(0, maxItems)
    .map((s) => s.slice(0, maxLen));
}

function stringRecord(v: unknown): Record<string, string> {
  if (!isObject(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === "string") out[k] = val;
  return out;
}

function write(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* quota / disabled */
  }
}

export interface Scope {
  q: string;
  sources: Source[];
  pages: number;
  region: string;
  category: string;
}

export const DEFAULT_SCOPE: Scope = { q: "", sources: ["olx"], pages: 5, region: "", category: "" };

export interface RecentSearch {
  q: string;
  /** full app URL (query + filters) to restore the search exactly */
  url: string;
  at: number;
}

const RECENT_MAX = 12;

export const store = {
  recent: (): RecentSearch[] => {
    const v = read<unknown>("shukach.recent", []);
    return Array.isArray(v) ? v.filter(isRecent) : [];
  },
  addRecent(q: string, url: string): RecentSearch[] {
    const key = q.trim().toLowerCase();
    const next = [{ q: q.trim(), url, at: Date.now() }, ...store.recent().filter((r) => r.q.toLowerCase() !== key)].slice(0, RECENT_MAX);
    write("shukach.recent", next);
    return next;
  },
  removeRecent(q: string): RecentSearch[] {
    const next = store.recent().filter((r) => r.q !== q);
    write("shukach.recent", next);
    return next;
  },
  hiddenIds: () => new Set(stringArray(read<unknown>("shukach.hidden", [])) ?? []),
  setHiddenIds: (s: Set<string>) => write("shukach.hidden", [...s].slice(-3000)),
  blocked: () => stringRecord(read<unknown>("shukach.blocked", {})),
  setBlocked: (m: Record<string, string>) => write("shukach.blocked", m),
};

// ---- URL <-> state (so a search can be shared by link) ----

function diff<T extends object>(v: T, base: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(v) as (keyof T)[]) {
    if (JSON.stringify(v[k]) !== JSON.stringify(base[k])) out[k] = v[k];
  }
  return out;
}

const b64 = {
  enc: (s: string) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(s)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, ""),
  dec: (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))),
};

export function toUrl(scope: Scope, filters: Filters): string {
  const p = new URLSearchParams();
  if (scope.q) p.set("q", scope.q);
  if (scope.sources.join() !== "olx") p.set("src", scope.sources.join(","));
  if (scope.pages !== DEFAULT_SCOPE.pages) p.set("pages", String(scope.pages));
  if (scope.region) p.set("region", scope.region);
  if (scope.category) p.set("cat", scope.category);
  const d = diff(filters, DEFAULT_FILTERS);
  if (Object.keys(d).length) p.set("f", b64.enc(JSON.stringify(d)));
  const s = p.toString();
  return s ? `?${s}` : location.pathname;
}

const LIST_MAX = 100;
const LIST_ITEM_MAX = 100;
const Q_MAX = 120;
const PAGES_MAX = 10;

const ENUMS: { [K in keyof Filters]?: readonly Filters[K][] } = {
  seller: ["all", "private", "business"],
  condition: ["any", "new", "used"],
  sort: ["smart", "price_asc", "price_desc", "newest"],
};

const isAmount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * Builds a valid Filters object from untrusted input (shared links, old storage).
 * Starts from DEFAULT_FILTERS and copies only fields whose type matches; everything else is dropped.
 */
export function sanitizeFilters(raw: unknown): Filters {
  const out: Filters = { ...DEFAULT_FILTERS };
  if (!isObject(raw)) return out;
  const o = out as unknown as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]) {
    if (!Object.hasOwn(raw, key)) continue;
    const v = raw[key];
    const def = DEFAULT_FILTERS[key];
    const allowed = ENUMS[key] as readonly unknown[] | undefined;
    if (allowed) {
      if (allowed.includes(v)) o[key] = v;
    } else if (key === "priceMin" || key === "priceMax") {
      if (v === null || isAmount(v)) o[key] = v;
    } else if (typeof def === "boolean") {
      if (typeof v === "boolean") o[key] = v;
    } else if (typeof def === "number") {
      if (isAmount(v)) o[key] = v;
    } else if (Array.isArray(def)) {
      const arr = stringArray(v, LIST_MAX, LIST_ITEM_MAX);
      if (arr) o[key] = arr;
    }
  }
  return out;
}

function clampPages(raw: string | null): number {
  const n = Math.trunc(Number(raw));
  if (!raw || !Number.isFinite(n) || n < 1) return DEFAULT_SCOPE.pages;
  return Math.min(n, PAGES_MAX);
}

export function fromUrl(): { scope: Scope; filters: Filters } {
  const p = new URLSearchParams(location.search);
  let f: unknown = {};
  try {
    if (p.get("f")) f = JSON.parse(b64.dec(p.get("f")!));
  } catch {
    /* broken link */
  }
  const sources = (p.get("src") ?? "olx").split(",").filter((s): s is Source => ["olx", "monomarket"].includes(s));
  return {
    scope: {
      q: (p.get("q") ?? "").slice(0, Q_MAX),
      sources: sources.length ? sources : ["olx"],
      pages: clampPages(p.get("pages")),
      region: p.get("region") ?? "",
      category: p.get("cat") ?? "",
    },
    filters: sanitizeFilters(f),
  };
}

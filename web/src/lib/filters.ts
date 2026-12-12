import type { Listing } from "../../../shared/types.ts";
import { PRESET_BY_ID } from "./presets.ts";
import { affirmedTermAt, hasAffirmedTerm, hasTerm, kitsOf, norm, queryTerms, termAt, words } from "./text.ts";

const WORD = /[\p{L}\p{N}]+/gu;
const wordCount = (s: string) => s.match(WORD)?.length ?? 0;
/** "… + чохол", "… з чохлом і склом", "… та кабель" */
const BONUS_BEFORE = /(?:^|[\s,(])(?:\+|з|із|зі|с|со|и|і|та|й|plus|and|&)\s*$/u;

/**
 * Is the accessory word the thing being sold, or an extra in a real listing?
 *   "Чохол для навушників AirPods Pro 2", "iPhone 13 128 чохол"  -> accessory
 *   "AirPods Pro 2 + чохол у подарунок", "AirPods Pro 2 (кейс не заряджає)",
 *   "iPhone 13 блок живлення в комплекті", "iPhone 13 без чохла" -> the product
 */
const BONUS_AFTER = /подар|комплект|в наборі|в наборе/u;

function accessoryIsSubject(title: string, term: string, qTerms: string[]): boolean {
  // "без чохла" is not a case for sale
  const hit = affirmedTermAt(title, term);
  if (!hit) return false;
  const anchors = qTerms.map((q) => termAt(title, q)).filter((a) => a != null);
  // no query words in the title: only a leading accessory word counts
  if (!anchors.length) return wordCount(title.slice(0, hit.index)) < 3;
  if (hit.index < Math.min(...anchors.map((a) => a.index))) return true;
  const last = Math.max(...anchors.map((a) => a.end));
  if (hit.index < last) return false;
  const gap = title.slice(last, hit.index);
  if (wordCount(gap) > 2 || BONUS_BEFORE.test(gap)) return false;
  // a note in brackets after the model describes the product: "(кейс не заряджає)"
  if (/\([^)]*$/.test(gap)) return false;
  return !BONUS_AFTER.test(title.slice(hit.end, hit.end + 24));
}

/** "батарея 100%", "акб: 89 %", "екран — 95%": a stat of the product, not a part for sale */
const STAT_AFTER = /^\s*[:\-–—]?\s*\d+([.,]\d+)?\s*%/u;

/** a leading part word: before every query word, or among the first words when there are none */
function partLeadsTitle(title: string, term: string, qTerms: string[]): boolean {
  const hit = affirmedTermAt(title, term);
  // terms are stems ("батаре"): look past the rest of the word for the percentage
  if (!hit || STAT_AFTER.test(title.slice(hit.end).replace(/^[\p{L}\p{N}]*/u, ""))) return false;
  const anchors = qTerms.map((q) => termAt(title, q)).filter((a) => a != null);
  // no query to anchor on: only the first word or two ("Оригінальний акумулятор …")
  if (!anchors.length) return wordCount(title.slice(0, hit.index)) < 2;
  return hit.index < Math.min(...anchors.map((a) => a.index));
}

type Mode = "body" | "subject" | "leading";
const MATCHERS: Record<Mode, (title: string, body: string, t: string, qTerms: string[]) => boolean> = {
  body: (_title, body, t) => hasAffirmedTerm(body, t),
  subject: (title, _body, t, qTerms) => accessoryIsSubject(title, t, qTerms),
  leading: (title, _body, t, qTerms) => partLeadsTitle(title, t, qTerms),
};

export type Sort = "smart" | "price_asc" | "price_desc" | "newest";

export interface Filters {
  /** every query word must be in the title (OLX also searches descriptions) */
  strictTitle: boolean;
  include: string[];
  exclude: string[];
  presets: string[];
  /** apply exclusions to description too */
  excludeInDescription: boolean;
  priceMin: number | null;
  priceMax: number | null;
  seller: "all" | "private" | "business";
  condition: "any" | "new" | "used";
  categories: string[];
  cities: string[];
  /** by creation date, 0 = any */
  maxAgeDays: number;
  deliveryOnly: boolean;
  dedupe: boolean;
  sort: Sort;
}

export const DEFAULT_FILTERS: Filters = {
  strictTitle: true,
  include: [],
  exclude: [],
  presets: ["accessories", "parts", "buying", "services", "copies"],
  excludeInDescription: false,
  priceMin: null,
  priceMax: null,
  seller: "all",
  condition: "any",
  categories: [],
  cities: [],
  maxAgeDays: 0,
  deliveryOnly: false,
  dedupe: true,
  sort: "smart",
};

export interface UserLists {
  hiddenIds: Set<string>;
  blockedSellers: Set<string>;
}

export type Reason =
  | "hidden"
  | "blocked"
  | "title"
  | "spec"
  | "include"
  | `preset:${string}`
  | "exclude"
  | "category"
  | "city"
  | "price"
  | "seller"
  | "condition"
  | "age"
  | "delivery"
  | "duplicate";

export const REASON_LABEL: Record<string, string> = {
  hidden: "Сховані вручну",
  blocked: "Заблоковані продавці",
  title: "Інша модель / без слів запиту",
  spec: "Інша конфігурація",
  include: "Без обовʼязкових слів",
  exclude: "Мої стоп-слова",
  category: "Інші категорії",
  city: "Інші міста",
  price: "Поза діапазоном ціни",
  seller: "Тип продавця",
  condition: "Стан",
  age: "Старі оголошення",
  delivery: "Без доставки",
  duplicate: "Дублікати",
};

export function reasonLabel(r: string) {
  if (r.startsWith("preset:")) return PRESET_BY_ID[r.slice(7)]?.label ?? r;
  return REASON_LABEL[r] ?? r;
}

export interface Facet {
  id: string;
  label: string;
  sub?: string | null;
  path?: string | null;
  count: number;
}

export interface PriceStats {
  median: number | null;
  min: number | null;
  max: number | null;
  /** histogram over [lo, hi] of items passing non-price filters */
  bins: number[];
  lo: number;
  hi: number;
}

export interface FilterResult {
  visible: Listing[];
  hidden: { item: Listing; reason: Reason; term?: string }[];
  reasons: { reason: Reason; count: number }[];
  categories: Facet[];
  cities: Facet[];
  price: PriceStats;
}

const DAY = 86_400_000;

/** price in UAH, so USD/EUR listings compare with the rest; null when unknown (no price or no rate) */
export function uah(l: Listing): number | null {
  return l.currency === "UAH" ? l.price : (l.priceUah ?? null);
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** `up`: round the index up, so an upper quantile of a small sample can still reach its largest value */
function quantile(sorted: number[], q: number, up = false) {
  if (!sorted.length) return 0;
  const i = q * (sorted.length - 1);
  return sorted[Math.min(sorted.length - 1, Math.max(0, up ? Math.ceil(i) : Math.floor(i)))];
}

/**
 * Runs every listing through the filter chain and records the FIRST reason it
 * was dropped, so the UI can explain "hidden 86: 40 accessories, 12 duplicates…".
 *
 * Order matters: cheap / user-intent checks first, facets & price last, so facet
 * counts and the median are computed on already-cleaned data.
 */
export function applyFilters(items: Listing[], f: Filters, query: string, lists: UserLists, now = Date.now()): FilterResult {
  const qTerms = queryTerms(query);
  const qKits = kitsOf(norm(query, false));
  const presetTerms = f.presets.flatMap((id) => {
    const p = PRESET_BY_ID[id];
    if (!p) return [];
    const mode: Mode = p.subject ? "subject" : "body";
    return [...p.terms.map((t) => [id, t, mode] as const), ...(p.leading ?? []).map((t) => [id, t, "leading" as Mode] as const)];
  });
  const hidden: FilterResult["hidden"] = [];

  // stage 1: content filters (independent of facets/price)
  const stage1: Listing[] = [];
  const seenKeys = new Set<string>();
  for (const it of items) {
    const title = norm(it.title);
    const body = f.excludeInDescription ? `${title} ${norm(it.description)}` : title;
    const drop = (reason: Reason, term?: string) => hidden.push({ item: it, reason, term });

    if (lists.hiddenIds.has(it.id)) {
      drop("hidden");
      continue;
    }
    if (it.sellerId && lists.blockedSellers.has(it.sellerId)) {
      drop("blocked");
      continue;
    }
    if (f.strictTitle && qTerms.length) {
      // structured params count as title: "iPhone 13 neverlock" + param "128 ГБ" matches "iphone 13 128"
      const titleish = it.params.length ? `${title} ${norm(it.params.map((p) => p.value).join(" "))}` : title;
      const miss = qTerms.find((t) => !hasTerm(titleish, t));
      if (miss) {
        drop("title", miss);
        continue;
      }
      // "DDR5 1x32 … обмін на 2x16": the query kit is mentioned, but the item itself is the first kit in the title
      const mainKit = qKits.length ? kitsOf(title)[0] : undefined;
      if (mainKit && !qKits.includes(mainKit)) {
        drop("spec", mainKit);
        continue;
      }
    }
    const missInc = f.include.find((t) => !hasTerm(`${title} ${norm(it.description)}`, t));
    if (missInc) {
      drop("include", missInc);
      continue;
    }

    // a preset word that is part of the query itself is not junk ("чохол iphone" search)
    const hitPreset = presetTerms.find(([, t, mode]) => MATCHERS[mode](title, body, t, qTerms) && !qTerms.some((q) => hasTerm(norm(t), q)));
    if (hitPreset) {
      drop(`preset:${hitPreset[0]}`, hitPreset[1]);
      continue;
    }
    if (f.presets.includes("exchange") && it.exchange) {
      drop("preset:exchange", "обмін");
      continue;
    }
    const hitEx = f.exclude.find((t) => hasTerm(body, t));
    if (hitEx) {
      drop("exclude", hitEx);
      continue;
    }

    if (f.seller === "private" && it.isBusiness) {
      drop("seller");
      continue;
    }
    if (f.seller === "business" && !it.isBusiness) {
      drop("seller");
      continue;
    }
    if (f.condition !== "any" && it.condition && it.condition !== f.condition) {
      drop("condition");
      continue;
    }
    if (f.maxAgeDays > 0 && it.createdAt && now - Date.parse(it.createdAt) > f.maxAgeDays * DAY) {
      drop("age");
      continue;
    }
    if (f.deliveryOnly && !it.delivery) {
      drop("delivery");
      continue;
    }

    if (f.dedupe) {
      const t = words(it.title).join(" ");
      // same title + same price; without a price only the same seller makes it a repost
      const keys = [it.price != null ? `p:${t}|${it.price}` : "", it.sellerId ? `s:${it.sellerId}|${t}` : ""].filter(Boolean);
      if (keys.some((k) => seenKeys.has(k))) {
        drop("duplicate");
        continue;
      }
      keys.forEach((k) => seenKeys.add(k));
    }
    stage1.push(it);
  }

  const stage2 = stage1;

  // facets are counted before applying their own selection (classic faceted search)
  const catMap = new Map<string, Facet>();
  const cityMap = new Map<string, Facet>();
  for (const it of stage2) {
    if (it.category) {
      const c = catMap.get(it.category.id) ?? {
        id: it.category.id,
        label: it.category.name,
        sub: it.category.parent,
        path: it.category.path,
        count: 0,
      };
      c.count++;
      catMap.set(c.id, c);
    }
    if (it.city) {
      const c = cityMap.get(it.city) ?? { id: it.city, label: it.city, sub: it.region, count: 0 };
      c.count++;
      cityMap.set(c.id, c);
    }
  }

  // stage 3: facets + explicit price range
  const visible: Listing[] = [];
  const forHistogram: number[] = [];
  for (const it of stage2) {
    if (f.categories.length && !(it.category && f.categories.includes(it.category.id))) {
      hidden.push({ item: it, reason: "category" });
      continue;
    }
    if (f.cities.length && !(it.city && f.cities.includes(it.city))) {
      hidden.push({ item: it, reason: "city" });
      continue;
    }
    const p = uah(it);
    if (p != null) forHistogram.push(p);
    if ((f.priceMin != null && (p ?? 0) < f.priceMin) || (f.priceMax != null && (p ?? Infinity) > f.priceMax)) {
      hidden.push({ item: it, reason: "price" });
      continue;
    }
    visible.push(it);
  }

  // market price = median of what passed the content filters and the category/city choice, before the price range
  // (narrowing the price must not move the "market"). Cheap listings are NOT hidden:
  // a "−50% від ринку" label lets the person judge (real deals exist).
  const positive = (xs: (number | null)[]) => xs.filter((p): p is number => p != null && p > 0);
  const med = median(positive(forHistogram)) ?? median(positive(stage1.map(uah)));

  sortListings(visible, f.sort, qTerms, now);

  const counts = new Map<Reason, number>();
  for (const h of hidden) counts.set(h.reason, (counts.get(h.reason) ?? 0) + 1);

  return {
    visible,
    hidden,
    reasons: [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    categories: [...catMap.values()].sort((a, b) => b.count - a.count),
    cities: [...cityMap.values()].sort((a, b) => b.count - a.count),
    price: histogram(forHistogram, med),
  };
}

function histogram(prices: number[], med: number | null, nBins = 28): PriceStats {
  const s = [...prices].sort((a, b) => a - b);
  if (!s.length) return { median: med, min: null, max: null, bins: [], lo: 0, hi: 0 };
  // clamp around the median so one ready-made PC in a RAM search doesn't squash the chart
  const lo = med != null ? Math.max(quantile(s, 0.02), med * 0.2) : quantile(s, 0.02);
  const hi = Math.max(med != null ? Math.min(quantile(s, 0.98, true), med * 2.5) : quantile(s, 0.98, true), lo + 1);
  const bins = new Array(nBins).fill(0);
  for (const p of s) {
    if (p < lo || p > hi) continue;
    bins[Math.min(nBins - 1, Math.floor(((p - lo) / (hi - lo)) * nBins))]++;
  }
  return { median: med, min: s[0], max: s[s.length - 1], bins, lo, hi };
}

function sortListings(xs: Listing[], sort: Sort, qTerms: string[], now: number) {
  const price = (l: Listing) => uah(l) ?? Infinity;
  const date = (l: Listing) => Date.parse(l.createdAt ?? "") || 0;
  if (sort === "price_asc") xs.sort((a, b) => price(a) - price(b));
  else if (sort === "price_desc") xs.sort((a, b) => (uah(b) ?? -1) - (uah(a) ?? -1));
  else if (sort === "newest") xs.sort((a, b) => date(b) - date(a));
  else {
    // "smart": titles that are mostly the query, fresh, not ads
    const score = (l: Listing) => {
      const w = words(l.title).length || 1;
      const hits = qTerms.filter((t) => hasTerm(norm(l.title), t)).length;
      const focus = qTerms.length ? hits / Math.max(w, qTerms.length) : 0;
      const ageDays = (now - date(l)) / DAY;
      // paid placement says nothing about relevance: a promoted ad loses to an equal organic one
      return focus * 2 + Math.max(0, 1 - ageDays / 30) - (l.isPromoted ? 0.5 : 0);
    };
    const sc = new Map(xs.map((l) => [l.id, score(l)]));
    xs.sort((a, b) => sc.get(b.id)! - sc.get(a.id)!);
  }
}

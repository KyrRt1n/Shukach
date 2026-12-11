import type { Category, Listing, RegionFacet, ServerSearchParams } from "../shared/types.ts";
import { kitFromPair } from "../shared/kits.ts";
import { TtlCache, mapLimit } from "./util.ts";

const BASE = "https://www.olx.ua";
const HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "uk-UA,uk;q=0.9,ru;q=0.6,en;q=0.4",
  accept: "text/html,application/xhtml+xml",
};

export const MAX_PAGES = 25;

const pageCache = new TtlCache<OlxPage>(5 * 60_000, 500);

interface OlxPage {
  ads: any[];
  total: number;
  totalPages: number;
  regions: RegionFacet[];
}

/** OLX category tree (id -> {name,parentId,path}); taken from the pages we fetch, refreshed hourly */
const categories = new Map<number, { name: string; parentId: number; path: string }>();
const CATEGORIES_TTL = 3600_000;
let categoriesAt = 0;

function rememberCategories(list: Record<string, any> | undefined) {
  if (!list || Date.now() - categoriesAt < CATEGORIES_TTL) return;
  categoriesAt = Date.now();
  for (const c of Object.values(list)) categories.set(c.id, { name: c.name, parentId: c.parentId, path: c.path });
}

function categoryOf(id: number | undefined): Category | null {
  if (id == null) return null;
  const c = categories.get(id);
  if (!c) return { id: `olx:${id}`, name: `Категорія ${id}`, parent: null, path: null };
  return { id: `olx:${id}`, name: c.name, parent: categories.get(c.parentId)?.name ?? null, path: c.path };
}

/** OLX path slug: "iPhone 13 Pro" -> "iphone-13-pro" */
export function querySlug(q: string): string {
  return encodeURIComponent(
    q
      .trim()
      .toLowerCase()
      .replace(/[\s/\\?#&]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, ""),
  );
}

const SLUG = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

export function buildOlxUrl(p: ServerSearchParams, page: number): string {
  const segs = [p.category && SLUG.test(p.category) ? p.category : null, p.region && SLUG.test(p.region) ? p.region : null].filter(Boolean);
  const url = new URL(`${BASE}/uk/${segs.length ? segs.join("/") : "list"}/q-${querySlug(p.q)}/`);
  const sp = url.searchParams;
  if (page > 1) sp.set("page", String(page));
  if (p.priceFrom != null) sp.set("search[filter_float_price:from]", String(p.priceFrom));
  if (p.priceTo != null) sp.set("search[filter_float_price:to]", String(p.priceTo));
  if (p.owner) sp.set("search[private_business]", p.owner);
  const order = {
    newest: "created_at:desc",
    price_asc: "filter_float_price:asc",
    price_desc: "filter_float_price:desc",
    relevance: null,
  }[p.order ?? "relevance"];
  if (order) sp.set("search[order]", order);
  return url.toString();
}

/** Pull window.__PRERENDERED_STATE__ = "<json string>"; out of the page */
export function extractState(html: string): any {
  const marker = "window.__PRERENDERED_STATE__";
  const at = html.indexOf(marker);
  if (at < 0) throw new Error("OLX: на сторінці немає __PRERENDERED_STATE__ (змінилась верстка або блок)");
  const start = html.indexOf('"', at);
  // walk the JS string literal honoring escapes
  let i = start + 1;
  while (i < html.length) {
    const c = html[i];
    if (c === "\\") i += 2;
    else if (c === '"') break;
    else i++;
  }
  const literal = html.slice(start, i + 1);
  return JSON.parse(JSON.parse(literal));
}

/** pages being fetched right now: two people searching the same thing share one request to OLX */
const inflight = new Map<string, Promise<OlxPage>>();

/** how many pages of one search had to go to OLX (0 = answered from cache) */
interface FetchStats {
  network: number;
}

function fetchPage(p: ServerSearchParams, page: number, signal?: AbortSignal, stats?: FetchStats): Promise<OlxPage> {
  const url = buildOlxUrl(p, page);
  const cached = pageCache.get(url);
  if (cached) return Promise.resolve(cached);
  if (stats) stats.network++;
  let job = inflight.get(url);
  if (!job) {
    job = loadPage(url, signal).finally(() => inflight.delete(url));
    inflight.set(url, job);
  }
  return job;
}

async function loadPage(url: string, signal?: AbortSignal): Promise<OlxPage> {
  const res = await fetch(url, { headers: HEADERS, signal, redirect: "follow" });
  if (res.status === 403) throw new Error("OLX заблокував запит (403). Спробуйте пізніше.");
  if (!res.ok) throw new Error(`OLX відповів ${res.status}`);
  const state = extractState(await res.text());
  const l = state?.listing?.listing;
  if (!l) throw new Error("OLX: неочікувана структура даних");
  rememberCategories(state.categories?.list);
  const regions: RegionFacet[] = (l.metaData?.facets?.region ?? [])
    .map((r: any) => ({
      slug:
        String(r.url ?? "")
          .split("/")
          .filter(Boolean)[0] ?? "",
      label: r.label,
      count: r.count,
    }))
    .filter((r: RegionFacet) => SLUG.test(r.slug));
  const out: OlxPage = { ads: l.ads ?? [], total: l.totalElements ?? 0, totalPages: l.totalPages ?? 1, regions };
  pageCache.set(url, out);
  return out;
}

const ENTITIES: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", amp: "&" };

const codePoint = (n: number) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");

const stripHtml = (s: string) =>
  s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    // one pass, so "&amp;lt;" becomes the text "&lt;", not "<"
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(quot|apos|lt|gt|nbsp|amp));/gi, (_, dec, hex, name) =>
      dec ? codePoint(Number(dec)) : hex ? codePoint(parseInt(hex, 16)) : ENTITIES[name.toLowerCase()],
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function photo(url: string | undefined): string | null {
  if (!url) return null;
  return url.replace(/;s=\d+x\d+/, ";s=480x360");
}

/**
 * OLX has no structured "pickup" field: sellers write it in the text.
 * "самовивіз", "можна забрати", "особиста зустріч", "при встрече"…
 */
const PICKUP_WORDS = [
  "самовив[іио]з\\p{L}*(?!\\p{L})",
  "самовыв[оі]з\\p{L}*(?!\\p{L})",
  "самовивез\\p{L}*(?!\\p{L})",
  "самовывез\\p{L}*(?!\\p{L})",
  "(?:можна|можливо|можно|можете)\\s+(?:і\\s+|и\\s+)?забра",
  "забрати\\s+(?:самостійно|особисто)",
  "забрать\\s+(?:самостоятельно|лично)",
  // "на зустрічі" (at a meeting) is pickup, "піду на зустріч" means "I'll meet you halfway on price"
  "(?:особист\\p{L}*|при)\\s+зустріч",
  "(?:личн\\p{L}*|при)\\s+встреч",
  "на\\s+(?:зустрічі|встрече)(?!\\p{L})",
  "pickup",
  "self[-\\s]?pick",
].join("|");
/** "без самовивозу", "не можна забрати" */
const NO_BEFORE = "(?<!(?:^|[^\\p{L}])(?:без|не|ні|нет|немає|нема)\\s+)";
/** "самовивозу немає", "самовывоза нет" */
const NO_AFTER = "(?!\\s+(?:немає|нема|нет|не\\s+(?:буде|будет|можлив|возможен|возможн)))";
export const PICKUP = new RegExp(`${NO_BEFORE}(?:${PICKUP_WORDS})${NO_AFTER}`, "u");

export function normalizeAd(ad: any): Listing {
  const price = ad.price ?? {};
  const reg = price.regularPrice ?? {};
  const stateParam = (ad.params ?? []).find((x: any) => x.key === "state");
  const cond = stateParam?.normalizedValue;
  return {
    id: `olx:${ad.id}`,
    source: "olx",
    title: String(ad.title ?? "").trim(),
    description: stripHtml(String(ad.description ?? "")),
    price: typeof reg.value === "number" ? reg.value : null,
    currency: reg.currencyCode ?? "UAH",
    negotiable: !!reg.negotiable,
    exchange: !!price.exchange,
    free: !!price.free,
    url: ad.url,
    image: photo(ad.photos?.[0]),
    city: ad.location?.cityName ?? null,
    region: ad.location?.regionName ?? null,
    isBusiness: !!ad.isBusiness,
    isPromoted: !!(ad.isPromoted || ad.promotion?.top_ad),
    condition: cond === "new" ? "new" : cond === "used" ? "used" : null,
    createdAt: ad.createdTime ?? null,
    refreshedAt: ad.pushupTime ?? ad.lastRefreshTime ?? null,
    sellerId: ad.user?.id != null ? `olx:${ad.user.id}` : null,
    sellerName: ad.user?.company_name || ad.user?.name || null,
    // payAndShip / safedeal are objects on every ad, so only their flags count
    delivery: !!(ad.delivery?.rock?.active || ad.safedeal?.allowed_quantity?.length || ad.payAndShip?.sellerPaidDeliveryEnabled),
    pickup: PICKUP.test(`${ad.title ?? ""} ${ad.description ?? ""}`.toLowerCase()),
    params: (ad.params ?? []).filter((x: any) => x.key !== "state" && x.value).map((x: any) => ({ name: String(x.name), value: String(x.value) })),
    category: categoryOf(ad.category?.id),
  };
}

/**
 * OLX matches words literally, so "32gb 2x16 3600" misses "2х16" (cyrillic), "16GB*2", "2 по 16".
 * For queries with such spec tokens we also fetch a looser variant without them;
 * the client-side sieve (web/src/lib/text.ts) then does the precise matching.
 */
const KIT_TOKEN = /(?<![\p{L}\p{N}])(\d{1,3})\s*(gb|гб)?\s*[xх×*]\s*(\d{1,3})\s*(gb|гб)?(?![\p{L}\p{N}])/giu;

export function queryVariants(q: string): string[] {
  // only real RAM kits are dropped: "нива 4x4" keeps its 4x4 (same rule as the client sieve, shared/kits.ts)
  const loose = q
    .replace(KIT_TOKEN, (whole, a, ga, b, gb) => (kitFromPair(Number(a), !!ga, Number(b), !!gb) ? " " : whole))
    .replace(/\s+/g, " ")
    .trim();
  return loose && loose !== q.trim() && loose.length >= 2 ? [q, loose] : [q];
}

async function fetchQuery(p: ServerSearchParams, pages: number, signal?: AbortSignal, stats?: FetchStats) {
  const first = await fetchPage(p, 1, signal, stats);
  const n = Math.min(pages, first.totalPages, MAX_PAGES);
  const rest = await mapLimit(
    Array.from({ length: Math.max(0, n - 1) }, (_, i) => i + 2),
    4,
    (k) => fetchPage(p, k, signal, stats).catch(() => null),
  );
  return [first, ...rest];
}

/** a later page that failed is skipped, but counted, so the UI can say the result is partial */
const failed = (pages: (OlxPage | null)[]) => pages.filter((x) => x == null).length;

export async function searchOlx(p: ServerSearchParams, signal?: AbortSignal) {
  const [main, ...loose] = queryVariants(p.q);
  const stats: FetchStats = { network: 0 };
  const pagesMain = await fetchQuery({ ...p, q: main }, p.pages, signal, stats);
  const looseResults = await Promise.all(
    loose.map((q) => fetchQuery({ ...p, q }, Math.max(2, Math.ceil(p.pages / 2)), signal, stats).catch(() => [null])),
  );
  const pagesLoose = looseResults.flat();
  const first = pagesMain[0]!;

  const seen = new Set<string>();
  const items: Listing[] = [];
  for (const page of [...pagesMain, ...pagesLoose]) {
    for (const ad of page?.ads ?? []) {
      const key = String(ad.id);
      // promoted ads repeat on every page
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(normalizeAd(ad));
    }
  }
  return {
    items,
    total: first.total,
    regions: first.regions,
    extraQueries: loose,
    failedPages: failed(pagesMain) + failed(pagesLoose),
    cached: stats.network === 0,
  };
}

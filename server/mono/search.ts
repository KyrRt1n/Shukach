/**
 * The mono MCP tool names/schemas are only visible after login, so this
 * adapter discovers the search tool heuristically and maps whatever JSON
 * comes back into Listing. Once real schemas are known, pin them here
 * (see TODO in docs/research/02-mono.md).
 */
import type { Listing, Source } from "../../shared/types.ts";
import { callTool, listTools } from "./mcp.ts";
import type { MonoSession } from "./oauth.ts";

const QUERY_KEYS = ["query", "q", "search", "searchQuery", "search_query", "text", "keyword", "keywords", "term"];

export function pickSearchTool(tools: any[], _source: Source): any | null {
  const scored = tools
    .map((t) => {
      const hay = `${t.name} ${t.title ?? ""} ${t.description ?? ""}`.toLowerCase();
      let score = 0;
      // the user's query must only ever go to a search tool
      if (!/search|find|пошук|поиск/.test(hay)) return { t, score: 0 };
      score += 5;
      if (/product|товар|catalog|каталог|offer/.test(hay)) score += 2;
      if (/cart|order|кошик|замовлен|create|update|delete|my_|own/.test(t.name.toLowerCase())) score -= 6;
      const isBazar = /bazaa?r|базар/.test(hay);
      // Bazar tools manage the user's own ads, never a public search
      score += isBazar ? -6 : 1;
      if (!queryKey(t)) score -= 10;
      return { t, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.t ?? null;
}

export function queryKey(tool: any): string | null {
  const props = tool?.inputSchema?.properties ?? {};
  for (const k of QUERY_KEYS) if (props[k]) return k;
  const req: string[] = tool?.inputSchema?.required ?? [];
  return req.find((k) => props[k]?.type === "string") ?? Object.keys(props).find((k) => props[k]?.type === "string") ?? null;
}

/** Pull JSON out of an MCP tool result */
export function resultPayload(result: any): unknown {
  if (result?.structuredContent) return result.structuredContent;
  const texts = (result?.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text);
  for (const t of texts) {
    try {
      return JSON.parse(t);
    } catch {
      /* not JSON */
    }
  }
  return texts.join("\n");
}

const first = (o: any, keys: string[]) => {
  for (const k of keys) {
    const v = k.split(".").reduce((a, p) => (a == null ? a : a[p]), o);
    if (v != null && v !== "") return v;
  }
  return undefined;
};

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const digits = v.replace(/[^\d.,]/g, "").replace(",", ".");
    // "договірна" has no digits: no price, not 0
    if (!/\d/.test(digits)) return null;
    const n = Number(digits);
    return Number.isFinite(n) ? n : null;
  }
  if (v && typeof v === "object") return toNumber(first(v, ["value", "amount", "current", "final", "uah"]));
  return null;
}

function looksLikeItem(o: any) {
  return o && typeof o === "object" && !Array.isArray(o) && first(o, ["title", "name", "productName"]) != null;
}

/** depth-first search for the biggest array of item-like objects */
export function findItems(payload: unknown): any[] {
  let best: any[] = [];
  const visit = (v: unknown, depth: number) => {
    if (depth > 6 || v == null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      const items = v.filter(looksLikeItem);
      if (items.length > best.length) best = items;
      v.forEach((x) => visit(x, depth + 1));
    } else Object.values(v).forEach((x) => visit(x, depth + 1));
  };
  visit(payload, 0);
  return best;
}

export function normalizeMono(o: any, source: Source, i: number): Listing {
  const PRICE_KEYS = ["bestPriceUah", "bestPrice", "priceUah", "price", "finalPrice", "salePrice", "currentPrice", "price.value", "minPrice"];
  const known = PRICE_KEYS.find((k) => first(o, [k]) !== undefined);
  // only when no known key exists, guess from any price-ish key; divide only the value that came from a kopecks key
  const priceKey = known ?? Object.keys(o).find((k) => /price|cost|amount|ціна/i.test(k));
  let price = toNumber(priceKey ? first(o, [priceKey]) : undefined);
  if (price != null && priceKey && /kop|cent|minor/i.test(priceKey)) price = price / 100;
  const img = first(o, [
    "photoUrl",
    "image",
    "imageUrl",
    "image_url",
    "photo",
    "picture",
    "thumbnail",
    "photoUrls.0",
    "images.0",
    "photos.0",
    "images.0.url",
  ]);
  const id = first(o, ["productId", "id", "sku", "product_id", "bestOfferId", "offerId", "uuid"]) ?? i;
  return {
    id: `${source}:${id}`,
    source,
    title: String(first(o, ["title", "name", "productName"]) ?? ""),
    description: String(first(o, ["description", "shortDescription", "summary"]) ?? ""),
    price,
    currency: String(first(o, ["currency", "price.currency", "currencyCode"]) ?? "UAH"),
    negotiable: false,
    exchange: false,
    free: false,
    url: String(first(o, ["productUrl", "url", "link", "product_url", "webUrl", "deeplink", "deepLink"]) ?? ""),
    image: typeof img === "string" ? img : (img?.url ?? null),
    city: first(o, ["city", "location.city", "location"]) ?? null,
    region: null,
    isBusiness: source === "monomarket",
    isPromoted: false,
    condition: source === "monomarket" ? "new" : null,
    createdAt: first(o, ["createdAt", "created_at", "publishedAt"]) ?? null,
    refreshedAt: null,
    sellerId: (() => {
      const v = first(o, ["sellerId", "seller.id", "merchantId", "merchant.id", "shopId"]);
      return v != null ? `${source}:${v}` : null;
    })(),
    sellerName: first(o, ["seller.name", "sellerName", "merchant.name", "merchantName", "shop.name", "shopName"]) ?? null,
    delivery: source === "monomarket",
    params: [],
    category: (() => {
      const c = first(o, ["category.name", "categoryName", "category"]);
      return typeof c === "string" ? { id: `${source}:${c}`, name: c, parent: null, path: null } : null;
    })(),
  };
}

/**
 * Exact shape of market__search_products (seen 2026-12-01):
 * { products: [{ productId, title, priceUah, priceIsFrom, discountPercent, bestOfferId, availability,
 *   ratingOutOf5, ratingCount, photoUrl, productUrl }], total, hasMore, nextOffset, filters, ... }
 * Note filters[].options also have "title", so never fall back to "biggest titled array" when products exists.
 */
export function marketProduct(p: any): Listing {
  return {
    id: `monomarket:${p.productId}`,
    source: "monomarket",
    title: String(p.title ?? ""),
    description: "",
    price: typeof p.priceUah === "number" ? p.priceUah : null,
    currency: "UAH",
    negotiable: false,
    exchange: false,
    free: false,
    // drop the utm tags the connector adds for AI assistants
    url: stripUtm(String(p.productUrl ?? "")),
    image: p.photoUrl ?? null,
    city: null,
    region: null,
    isBusiness: true,
    isPromoted: false,
    condition: "new",
    createdAt: null,
    refreshedAt: null,
    sellerId: null,
    sellerName: null,
    delivery: true,
    params: [],
    category: { id: "monomarket", name: "monoмаркет", parent: null, path: null },
    priceIsFrom: !!p.priceIsFrom,
    discountPercent: typeof p.discountPercent === "number" && p.discountPercent > 0 ? p.discountPercent : undefined,
    rating: typeof p.ratingOutOf5 === "number" && p.ratingCount ? { value: p.ratingOutOf5, count: p.ratingCount } : undefined,
  };
}

function stripUtm(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (k.startsWith("utm_")) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return url;
  }
}

/** Real tool names, see docs/research/05-mono-tools.md. The heuristic stays as a fallback for renames. */
const KNOWN_SEARCH: Partial<Record<Source, string>> = { monomarket: "market__search_products" };

export async function searchMono(s: MonoSession, source: Source, q: string, opts: { pages: number; priceFrom?: number; priceTo?: number }) {
  const tools = await listTools(s);
  const tool = tools.find((t) => t.name === KNOWN_SEARCH[source]) ?? pickSearchTool(tools, source);
  if (!tool) return { items: [] as Listing[], error: "Не знайдено інструмент пошуку в коннекторі mono" };

  const props = tool.inputSchema?.properties ?? {};
  const args: Record<string, unknown> = { [queryKey(tool) ?? "query"]: q };
  if (props.limit) args.limit = 24; // default page is only 10
  if (opts.priceFrom != null && props.priceFromUah) args.priceFromUah = opts.priceFrom;
  if (opts.priceTo != null && props.priceToUah) args.priceToUah = opts.priceTo;

  const items: Listing[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  // Market allows only a few calls per second per buyer: pages go one by one
  for (let page = 0; page < Math.min(opts.pages, 4); page++) {
    const result = await callTool(s, tool.name, args);
    if (result?.isError) {
      if (items.length) break;
      return { items, error: `mono: ${String(result.content?.[0]?.text ?? "").slice(0, 200)}` };
    }
    const payload = resultPayload(result) as any;
    const batch: Listing[] = Array.isArray(payload?.products)
      ? payload.products.filter((p: any) => p.availability !== "unavailable").map(marketProduct)
      : findItems(payload).map((o, i) => normalizeMono(o, source, items.length + i));
    if (total == null && typeof payload?.total === "number") total = payload.total;
    for (const it of batch) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      items.push(it);
    }
    const next = payload?.nextOffset;
    if (next == null || payload?.hasMore === false || !props.offset) break;
    args.offset = next;
  }
  return { items, total, error: undefined as string | undefined };
}

import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { compress } from "hono/compress";
import { secureHeaders } from "hono/secure-headers";
import { getCookie, setCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Listing, RegionFacet, SearchResponse, ServerSearchParams, Source, SourceResult } from "../shared/types.ts";
import { MAX_PAGES, searchOlx } from "./olx.ts";
import { NotConnectedError, callTool, listTools } from "./mono/mcp.ts";
import { dropSession, findSession, finishLogin, logout, pendingReturnTo, startLogin } from "./mono/oauth.ts";
import { searchMono } from "./mono/search.ts";
import { getRates, withUah } from "./rates.ts";
import { RateLimiter } from "./util.ts";

export const app = new Hono();

app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      // listing photos come from OLX / mono CDNs
      imgSrc: ["'self'", "data:", "https:"],
      // React sets style attributes (bar widths); fonts are Google Fonts
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      objectSrc: ["'none'"],
    },
    // the login goes to mono and back, so the referrer must not leak query strings
    referrerPolicy: "strict-origin-when-cross-origin",
  }),
);
app.use("*", compress());

/** "abc" or "" in env must not turn into NaN pages */
const maxPagesEnv = () => Math.max(1, Number(process.env.MAX_PAGES) || 10);
const limiter = new RateLimiter(Number(process.env.RATE_LIMIT) || 30, 60_000);
// each login registers state on the server and may hit mono: far fewer than searches
const loginLimiter = new RateLimiter(10, 60_000);

/**
 * How many reverse proxies in front of us append to X-Forwarded-For (Render/Fly/nginx: 1).
 * The left part of the header is whatever the client sent, so only the hops our proxies added count.
 */
const TRUST_PROXY = Math.max(0, Number(process.env.TRUST_PROXY) || 0);
let warnedXff = false;

function clientIp(c: Context): string {
  const xff = c.req.header("x-forwarded-for");
  if (TRUST_PROXY > 0 && xff) {
    const hops = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const ip = hops[Math.max(0, hops.length - TRUST_PROXY)];
    if (ip) return ip;
  }
  if (xff && !warnedXff && !process.env.WEB_URL) {
    warnedXff = true;
    console.warn("X-Forwarded-For is present but TRUST_PROXY is not set: behind a proxy every visitor shares one rate limit");
  }
  try {
    return getConnInfo(c).remote.address ?? "local";
  } catch {
    return "local"; // app.request() in tests has no socket
  }
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Base for the mono redirect URI. Without PUBLIC_URL the Host header decides it, and Host is client-controlled:
 * every new value would register a new OAuth client at mono. So without PUBLIC_URL only localhost is allowed.
 */
function publicOrigin(c: Context): string | null {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, "");
  const u = new URL(c.req.url);
  const proto = c.req.header("x-forwarded-proto") ?? u.protocol.replace(":", "");
  const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? u.host;
  return LOCAL_HOST.test(host) ? `${proto}://${host}` : null;
}

const isHttps = (c: Context) => (process.env.PUBLIC_URL ?? c.req.header("x-forwarded-proto") ?? c.req.url).startsWith("https");

/** Only same-site paths: never "//evil.com" or a full URL */
function safeReturnTo(v: string | undefined): string {
  if (!v || v.length > 2000 || !v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || v.startsWith("/api/")) return "/";
  return v;
}

/** returnTo + one flag param; mono's earlier flags are dropped so they don't pile up */
function withFlag(returnTo: string, key: "mono" | "mono_error", value: string) {
  const u = new URL(returnTo, "http://x");
  u.searchParams.delete("mono");
  u.searchParams.delete("mono_error");
  const qs = u.searchParams.toString();
  return `${u.pathname}?${qs ? `${qs}&` : ""}${key}=${encodeURIComponent(value)}`;
}

function sid(c: Context): string {
  let id = getCookie(c, "sid");
  if (!id || !/^[\w-]{20,}$/.test(id)) {
    id = randomBytes(18).toString("base64url");
    setCookie(c, "sid", id, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isHttps(c),
      path: "/",
      maxAge: 30 * 24 * 3600,
    });
  }
  return id;
}

const num = (v: string | undefined) => {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/api/search", async (c) => {
  if (!limiter.allow(clientIp(c))) return c.json({ error: "Забагато запитів, зачекайте хвилину" }, 429);
  // cut by code points: slicing UTF-16 could split an emoji and break the OLX URL
  const q = Array.from((c.req.query("q") ?? "").trim())
    .slice(0, 120)
    .join("")
    .trim();
  if (q.length < 2) return c.json({ error: "Запит занадто короткий" }, 400);

  const sources = [...new Set((c.req.query("sources") ?? "olx").split(",").filter((s): s is Source => ["olx", "monomarket"].includes(s)))];
  const owner = c.req.query("owner");
  const order = c.req.query("order");
  const p: ServerSearchParams = {
    q,
    pages: Math.min(Math.max(num(c.req.query("pages")) ?? 5, 1), maxPagesEnv(), MAX_PAGES),
    ...priceRange(num(c.req.query("priceFrom")), num(c.req.query("priceTo"))),
    owner: owner === "private" || owner === "business" ? owner : undefined,
    order: (["relevance", "newest", "price_asc", "price_desc"] as const).find((o) => o === order),
    category: c.req.query("category") || undefined,
    region: c.req.query("region") || undefined,
    sources,
  };
  let regions: RegionFacet[] = [];

  const started = Date.now();
  // NBU rates load alongside the search (cached for hours), so USD/EUR prices compare with UAH ones
  const rates = getRates();
  // no session is created for plain OLX searches: bots and curl would pile them up
  const session = sources.some((s) => s !== "olx") ? findSession(sid(c)) : undefined;
  const results = await Promise.all(
    sources.map(async (src): Promise<[SourceResult, Listing[]]> => {
      try {
        if (src === "olx") {
          const r = await searchOlx(p, AbortSignal.timeout(25_000));
          regions = r.regions;
          return [
            {
              source: src,
              ok: true,
              total: r.total,
              fetched: r.items.length,
              extraQueries: r.extraQueries,
              ...(r.failedPages ? { failedPages: r.failedPages } : {}),
              ...(r.cached ? { cached: true } : {}),
            },
            r.items,
          ];
        }
        // never logged in (or logged out): a different message than a login that just died
        if (!session?.tokens) return [{ source: src, ok: false, fetched: 0, error: "not_connected" }, []];
        const r = await searchMono(session, src, q, { pages: Math.ceil(p.pages / 2), priceFrom: p.priceFrom, priceTo: p.priceTo });
        return [{ source: src, ok: !r.error, error: r.error, total: "total" in r ? r.total : undefined, fetched: r.items.length }, r.items];
      } catch (e) {
        return [{ source: src, ok: false, fetched: 0, error: sourceError(src, e) }, []];
      }
    }),
  );

  const body: SearchResponse = {
    query: q,
    items: withUah(
      results.flatMap((r) => r[1]),
      await rates,
    ),
    sources: results.map((r) => r[0]),
    regions,
    tookMs: Date.now() - started,
  };
  return c.json(body);
});

/** a reversed range ("від 5000 до 1000") is what the person meant the other way round */
function priceRange(from: number | undefined, to: number | undefined) {
  return from != null && to != null && from > to ? { priceFrom: to, priceTo: from } : { priceFrom: from, priceTo: to };
}

/** What the UI shows for a failed source: Ukrainian, never a raw English runtime message */
function sourceError(src: Source, e: unknown): string {
  // the login existed but mono ended it during this search
  if (e instanceof NotConnectedError) return "session_expired";
  const err = e as Error;
  const name = src === "olx" ? "OLX" : "mono";
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return `${name} не відповів вчасно, спробуйте ще раз`;
  if (err instanceof TypeError && /fetch failed/i.test(err.message)) return `Не вдалося зʼєднатися з ${name}`;
  return String(err?.message || e || "невідома помилка");
}

// ---- mono connector ----
app.get("/api/mono/status", async (c) => {
  const s = findSession(sid(c));
  if (!s?.tokens) return c.json({ connected: false });
  try {
    const tools = await listTools(s);
    return c.json({ connected: true, tools: tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema })) });
  } catch (e) {
    // mono not answering is not a logout: the tokens stay
    return c.json({ connected: !!s.tokens, error: (e as Error).message });
  }
});

if (process.env.WEB_URL) {
  // dev only: raw market search answer, to map its fields (read-only tool)
  app.get("/api/mono/raw", async (c) => {
    const s = findSession(sid(c));
    if (!s) return c.json({ error: "not connected" }, 401);
    try {
      const r = await callTool(s, "market__search_products", { query: c.req.query("q") ?? "", limit: 3 });
      return c.json(r);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 500);
    }
  });
}

// every step of the login is logged (never codes or tokens), so a stuck login can be traced in the server output
const authLog = (msg: string) => console.log(`[mono-auth] ${new Date().toISOString()} ${msg}`);
const loginFailed = (c: Context, msg: string, returnTo = "/") => {
  authLog(`failed: ${msg}`);
  return c.redirect(withFlag(returnTo, "mono_error", msg));
};

app.get("/api/mono/login", async (c) => {
  const returnTo = safeReturnTo(c.req.query("return"));
  if (!loginLimiter.allow(clientIp(c))) return loginFailed(c, "забагато спроб входу, зачекайте хвилину", returnTo);
  const origin = publicOrigin(c);
  if (!origin) return loginFailed(c, "на сервері не задано PUBLIC_URL, вхід у mono вимкнено", returnTo);
  const id = sid(c);
  const redirectUri = `${origin}/api/mono/callback`;
  try {
    const url = await startLogin(redirectUri, id, returnTo);
    authLog(`start, redirect_uri=${redirectUri}`);
    return c.redirect(url);
  } catch (e) {
    return loginFailed(c, (e as Error).message, returnTo);
  }
});

app.get("/api/mono/callback", async (c) => {
  const id = sid(c);
  const err = c.req.query("error");
  const state = c.req.query("state") ?? "";
  const returnTo = safeReturnTo(pendingReturnTo(state));
  authLog(`callback: code=${c.req.query("code") ? "yes" : "no"} state=${state ? "yes" : "no"}${err ? ` error=${err}` : ""}`);
  if (err) return loginFailed(c, c.req.query("error_description") ?? err, returnTo);
  try {
    await finishLogin(id, c.req.query("code") ?? "", state);
    authLog("connected");
    return c.redirect(withFlag(returnTo, "mono", "connected"));
  } catch (e) {
    return loginFailed(c, (e as Error).message, returnTo);
  }
});

app.post("/api/mono/logout", async (c) => {
  const id = sid(c);
  const s = findSession(id);
  if (s) await logout(s);
  dropSession(id);
  return c.json({ ok: true });
});

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

// ---- static frontend (production) ----
if (process.env.WEB_URL) {
  // dev: the UI lives on the Vite server (a stale dist/ may exist); send stray browser visits there
  const web = process.env.WEB_URL;
  app.get("*", (c) => c.redirect(`${web}${new URL(c.req.url).search}`));
} else if (existsSync("dist/index.html")) {
  // Vite puts a content hash in every asset name: they never change, cache them for a year
  app.use("/assets/*", async (c, next) => {
    await next();
    if (c.res.ok) c.header("cache-control", "public, max-age=31536000, immutable");
  });
  // index.html with absolute preview links (read once: dist doesn't change while the server runs)
  const html = indexHtml(readFileSync("dist/index.html", "utf8"), process.env.PUBLIC_URL);
  const page = (c: Context) => {
    c.header("cache-control", "no-cache");
    return c.html(html);
  };
  app.get("/", page);
  app.get("/index.html", page);
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", page);
}

/** link previews need absolute URLs: og:image -> PUBLIC_URL/og.png, plus og:url; unchanged without PUBLIC_URL */
export function indexHtml(raw: string, publicUrl: string | undefined): string {
  if (!publicUrl || !/^https?:\/\//.test(publicUrl)) return raw;
  const base = publicUrl.replace(/\/$/, "");
  const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return raw
    .replace(/(<meta property="og:image" content=")\/([^"]*")/, `$1${attr(base)}/$2`)
    .replace(/(<meta property="og:type"[^>]*>)/, `<meta property="og:url" content="${attr(base)}/" />\n    $1`);
}

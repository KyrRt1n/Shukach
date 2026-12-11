/**
 * The whole "Увійти в mono" round trip against a fake mono OAuth + MCP server:
 *   /api/mono/login -> mono authorize -> (person confirms in the app) -> /api/mono/callback -> /?mono=connected
 * If any hop breaks (wrong redirect_uri, lost state, token exchange, status check), this fails.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const WEB = "http://localhost:5783";
const CODE = "code-from-mono";

// what the fake mono remembers from /oauth/authorize, like the real one does
const issued = new Map<string, { challenge: string; redirectUri: string }>();
let mono: Server;
let dataDir: string;
let app: typeof import("../server/app.ts").app;

// refresh tokens rotate like mono's: each one works once
const liveRefresh = new Set<string>();
const liveAccess = new Set(["at"]);
let refreshCalls = 0;
/** "drop": the token endpoint closes the connection (mono not answering) */
let tokenMode: "ok" | "drop" = "ok";

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((ok) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => ok(b));
  });
}

before(async () => {
  mono = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const body = await readBody(req);
    const json = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(data));
    };
    if (url.pathname === "/oauth/register") return json(201, { client_id: "mcp-client", ...JSON.parse(body) });
    if (url.pathname === "/oauth/token") {
      const f = new URLSearchParams(body);
      if (tokenMode === "drop") return void res.destroy();
      if (f.get("grant_type") === "refresh_token") {
        refreshCalls++;
        const rt = f.get("refresh_token") ?? "";
        if (!liveRefresh.delete(rt)) return json(400, { error: "invalid_grant" });
        await new Promise((r) => setTimeout(r, 30)); // let a parallel refresh overlap
        const next = `rt${refreshCalls}`;
        liveRefresh.add(next);
        liveAccess.add(`at${refreshCalls}`);
        return json(200, { access_token: `at${refreshCalls}`, refresh_token: next, expires_in: 3600 });
      }
      const grant = issued.get(f.get("code") ?? "");
      if (!grant) return json(400, { error: "invalid_grant" });
      const challenge = createHash("sha256")
        .update(f.get("code_verifier") ?? "")
        .digest("base64url");
      if (challenge !== grant.challenge) return json(400, { error: "invalid_grant", error_description: "PKCE" });
      if (f.get("redirect_uri") !== grant.redirectUri) return json(400, { error: "invalid_grant", error_description: "redirect_uri" });
      return json(200, { access_token: "at", refresh_token: "rt", expires_in: 3600 });
    }
    if (url.pathname === "/mcp") {
      if (!liveAccess.has(String(req.headers.authorization).replace("Bearer ", ""))) return json(401, {});
      const msg = JSON.parse(body);
      if (msg.id === undefined) return res.writeHead(202).end();
      const result =
        msg.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake-mono", version: "0" } }
          : { tools: [{ name: "market__search_products", inputSchema: {} }] };
      return json(200, { jsonrpc: "2.0", id: msg.id, result }, { "mcp-session-id": "mcp-1" });
    }
    json(404, {});
  });
  await new Promise<void>((ok) => mono.listen(0, "127.0.0.1", ok));
  process.env.MONO_ISSUER = `http://127.0.0.1:${(mono.address() as AddressInfo).port}`;
  dataDir = mkdtempSync(path.join(tmpdir(), "shukach-mono-"));
  process.env.DATA_DIR = dataDir;
  delete process.env.WEB_URL;
  ({ app } = await import("../server/app.ts"));
});

after(() => {
  mono.close();
  rmSync(dataDir, { recursive: true, force: true });
});

/** what the browser does: GET through the Vite proxy (Host kept, x-forwarded-* added) */
async function get(pathname: string, cookie?: string) {
  return app.request(`${WEB}${pathname}`, {
    headers: { "x-forwarded-host": "localhost:5783", "x-forwarded-proto": "http", ...(cookie ? { cookie } : {}) },
  });
}

/** Click "Увійти в mono" and let the fake mono "approve": returns the callback URL mono would redirect to */
async function startLogin() {
  const res = await get("/api/mono/login");
  assert.equal(res.status, 302);
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const authorize = new URL(res.headers.get("location")!);
  assert.equal(authorize.origin + authorize.pathname, `${process.env.MONO_ISSUER}/oauth/authorize`);
  const q = authorize.searchParams;
  // the redirect must come back to the page the person is on, not to the bare API port
  assert.equal(q.get("redirect_uri"), `${WEB}/api/mono/callback`);
  assert.equal(q.get("code_challenge_method"), "S256");
  issued.set(CODE, { challenge: q.get("code_challenge")!, redirectUri: q.get("redirect_uri")! });
  return { cookie, callback: `/api/mono/callback?code=${CODE}&state=${q.get("state")}` };
}

test("mono login: confirm in the app -> back on Шукач, connected", async () => {
  const { cookie, callback } = await startLogin();
  const back = await get(callback, cookie);
  assert.equal(back.status, 302);
  assert.equal(back.headers.get("location"), "/?mono=connected", `got ${decodeURIComponent(back.headers.get("location") ?? "")}`);

  const status = await (await get("/api/mono/status", cookie)).json();
  assert.equal(status.connected, true);
  assert.ok(status.tools.some((t: any) => t.name === "market__search_products"));
});

test("mono login survives a server restart while the person confirms the push", async () => {
  const { cookie, callback } = await startLogin();
  await new Promise((r) => setTimeout(r, 700)); // persist is debounced
  const saved = JSON.parse(readFileSync(path.join(dataDir, "mono-sessions.json"), "utf8"));
  assert.ok(Object.keys(saved.pending ?? {}).length > 0, "in-flight login is written to disk");

  // a fresh module instance = a restarted server reading the file
  const fresh = await import(`../server/mono/oauth.ts?restart=${Date.now()}`);
  const u = new URL(callback, WEB);
  await fresh.finishLogin(cookie.split("=")[1], u.searchParams.get("code"), u.searchParams.get("state"));
});

test("mono login failures come back as a readable error, never a dead end", async () => {
  const { callback } = await startLogin();
  // came back without the cookie that started it (other browser / private tab)
  const other = await get(callback);
  assert.match(decodeURIComponent(other.headers.get("location")!), /^\/\?mono_error=.*іншому браузері/);

  const denied = await get("/api/mono/callback?error=access_denied&error_description=Вхід відхилено");
  assert.equal(decodeURIComponent(denied.headers.get("location")!), "/?mono_error=Вхід відхилено");

  const stale = await get("/api/mono/callback?code=x&state=unknown");
  assert.match(decodeURIComponent(stale.headers.get("location")!), /^\/\?mono_error=вхід застарів/);
});

test("dev proxy keeps the browser's Host, so mono redirects back to the UI port", async () => {
  const { default: config } = await import("../web/vite.config.ts");
  const proxy = (config as any).server.proxy["/api"];
  assert.equal(proxy.changeOrigin, false);
  assert.equal(proxy.xfwd, true);
  assert.equal((config as any).server.strictPort, true);
});

test("parallel requests with an expired token refresh it once and stay logged in", async () => {
  const { getSession, accessToken } = await import("../server/mono/oauth.ts");
  liveRefresh.add("rt-a");
  const s = getSession("parallel-refresh-sid-0000");
  s.tokens = { access_token: "old", refresh_token: "rt-a", expires_at: 0, client_id: "mcp-client" };
  const before = refreshCalls;
  const [a, b, c] = await Promise.all([accessToken(s), accessToken(s), accessToken(s)]);
  assert.equal(refreshCalls - before, 1, "one refresh for all callers");
  assert.ok(a && a === b && b === c);
  assert.equal(s.tokens?.access_token, a, "the fresh tokens are kept");
});

test("mono not answering a refresh keeps the login; a rejected refresh ends it", async () => {
  const { getSession, accessToken, MonoUnavailable } = await import("../server/mono/oauth.ts");
  const s = getSession("refresh-outage-sid-000000");
  s.tokens = { access_token: "old", refresh_token: "rt-dead", expires_at: 0, client_id: "mcp-client" };
  tokenMode = "drop";
  try {
    await assert.rejects(accessToken(s), MonoUnavailable);
    assert.ok(s.tokens, "tokens survive an outage");
  } finally {
    tokenMode = "ok";
  }
  assert.equal(await accessToken(s), null);
  assert.equal(s.tokens, undefined, "invalid_grant logs out");
});

test("after login the person lands back on their search", async () => {
  const back = "/?q=iphone+13&src=olx%2Cmonomarket&mono_error=old";
  const res = await get(`/api/mono/login?return=${encodeURIComponent(back)}`);
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const q = new URL(res.headers.get("location")!).searchParams;
  issued.set("code-2", { challenge: q.get("code_challenge")!, redirectUri: q.get("redirect_uri")! });
  const done = await get(`/api/mono/callback?code=code-2&state=${q.get("state")}`, cookie);
  assert.equal(done.headers.get("location"), "/?q=iphone+13&src=olx%2Cmonomarket&mono=connected");

  for (const evil of ["//evil.example/x", "https://evil.example/", "/api/mono/logout"]) {
    const r = await get(`/api/mono/login?return=${encodeURIComponent(evil)}`);
    const st = new URL(r.headers.get("location")!).searchParams.get("state")!;
    const fail = await get(`/api/mono/callback?error=access_denied&state=${st}`);
    assert.match(fail.headers.get("location")!, /^\/\?mono_error=/, evil);
  }
});

test("without PUBLIC_URL a foreign Host can't start a login (no OAuth client per Host)", async () => {
  const res = await app.request("http://evil.example/api/mono/login", { headers: { host: "evil.example" } });
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.get("location")!), /^\/\?mono_error=.*PUBLIC_URL/);
});

test("unknown API routes are 404, not the SPA", async () => {
  assert.equal((await get("/api/nope")).status, 404);
});

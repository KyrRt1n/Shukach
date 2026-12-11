/**
 * OAuth 2.1 public client for the official mono-ecom MCP (ai.monoecom.tech).
 * Dynamic Client Registration + PKCE (S256), per-visitor tokens kept in memory and in DATA_DIR.
 * See docs/research/02-mono.md
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const MONO_ISSUER = (process.env.MONO_ISSUER ?? "https://ai.monoecom.tech").replace(/\/$/, "");
export const MONO_RESOURCE = `${MONO_ISSUER}/mcp`;

const DATA_DIR = process.env.DATA_DIR ?? path.resolve("data");
const CLIENTS_FILE = path.join(DATA_DIR, "mono-clients.json");

export interface Tokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  /** the DCR client the refresh token was issued to */
  client_id?: string;
}

/** A login that went to mono and hasn't come back yet. Keyed by OAuth `state`, bound to the browser's sid. */
interface PendingLogin {
  sid: string;
  verifier: string;
  redirectUri: string;
  clientId: string;
  createdAt: number;
  /** app page to come back to (relative path + query), so the search isn't lost */
  returnTo?: string;
}
const PENDING_TTL = 15 * 60_000;
const PENDING_MAX = 1000;
const pending = new Map<string, PendingLogin>();

/** mono can hang; a login must fail visibly instead of spinning forever */
const TIMEOUT = 20_000;

export interface MonoSession {
  tokens?: Tokens;
  mcpSessionId?: string;
  tools?: any[];
  lastUsed: number;
  /** in-flight refresh: mono rotates refresh tokens, so two parallel refreshes would burn the session */
  refreshing?: Promise<string | null>;
}

const sessions = new Map<string, MonoSession>();
const SESSIONS_FILE = path.join(DATA_DIR, "mono-sessions.json");

const log = (msg: string) => console.log(`[mono-auth] ${new Date().toISOString()} ${msg}`);

/**
 * Tokens and in-flight logins survive restarts: dev `--watch` restarts on every edit, deploys restart too,
 * and a restart while the person confirms the push in the mono app used to lose the login.
 * Written to DATA_DIR, which is gitignored / a private volume.
 */
type Saved = { sessions: Record<string, { tokens: Tokens; lastUsed: number }>; pending?: Record<string, PendingLogin> };

/** 32-byte AES key from any secret string (fixed app salt: the secret itself is the entropy) */
export function deriveSessionKey(secret: string): Buffer {
  return scryptSync(secret, "shukach-mono-sessions-v1", 32);
}

/** null = store plain JSON (dev convenience) */
const SESSION_KEY: Buffer | null = process.env.SESSION_SECRET ? deriveSessionKey(process.env.SESSION_SECRET) : null;

/** Encrypt the snapshot with AES-256-GCM (fresh IV per call); with no key, return it as is */
export function sealSessions(json: string, key: Buffer | null): string {
  if (!key) return json;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  return JSON.stringify({
    v: 1,
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  });
}

/**
 * The inverse of sealSessions. Plain JSON passes through (old files). Returns null when the file is
 * encrypted and can't be opened: no key, wrong key, or tampered data.
 */
export function openSessions(text: string, key: Buffer | null): string | null {
  let env: any;
  try {
    env = JSON.parse(text);
  } catch {
    return text; // not JSON at all: let the caller's parse report it
  }
  if (!env || typeof env !== "object" || env.alg !== "aes-256-gcm" || env.v !== 1) return text;
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
    decipher.setAuthTag(Buffer.from(env.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(env.data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

try {
  const text = readFileSync(SESSIONS_FILE, "utf8");
  const json = openSessions(text, SESSION_KEY);
  if (json === null) {
    log(`${SESSIONS_FILE} is encrypted and SESSION_SECRET is ${SESSION_KEY ? "wrong or the file is damaged" : "not set"}, starting without sessions`);
    throw Object.assign(new Error("encrypted"), { code: "ENOENT" });
  }
  const raw = JSON.parse(json);
  // old format: the file was just the sessions map
  const saved: Saved = raw.sessions ? raw : { sessions: raw };
  for (const [sid, v] of Object.entries(saved.sessions)) if (v.tokens) sessions.set(sid, { tokens: v.tokens, lastUsed: v.lastUsed });
  for (const [state, p] of Object.entries(saved.pending ?? {})) if (Date.now() - p.createdAt < PENDING_TTL) pending.set(state, p);
} catch (e) {
  // a missing file is a first run; a broken one must not pass silently (everyone would be logged out)
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`cannot read ${SESSIONS_FILE}, starting without sessions: ${(e as Error).message}`);
}

function snapshot(): string {
  const out: Saved = { sessions: {}, pending: Object.fromEntries(pending) };
  for (const [sid, s] of sessions) if (s.tokens) out.sessions[sid] = { tokens: s.tokens, lastUsed: s.lastUsed };
  return sealSessions(JSON.stringify(out), SESSION_KEY);
}

/** write-then-rename, so a crash mid-write never leaves a half file */
async function writeAtomic(file: string, data: string) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, file);
}

let saveTimer: NodeJS.Timeout | null = null;
let saving: Promise<void> = Promise.resolve();

async function saveNow() {
  // one write at a time, the last one wins
  saving = saving.then(async () => {
    try {
      await writeAtomic(SESSIONS_FILE, snapshot());
    } catch (e) {
      log(`cannot save sessions: ${(e as Error).message}`);
    }
  });
  return saving;
}

/**
 * Debounced save for bookkeeping. Pass `now` when tokens change: mono rotates refresh tokens,
 * so a refresh that isn't on disk before a restart is a lost session.
 */
export function persistSessions(now = false) {
  if (now) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    void saveNow();
    return;
  }
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveNow();
  }, 500);
}

/** Synchronous last save on shutdown */
export function flushSessions() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const tmp = `${SESSIONS_FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, snapshot(), { mode: 0o600 });
    renameSync(tmp, SESSIONS_FILE);
  } catch (e) {
    log(`cannot save sessions on shutdown: ${(e as Error).message}`);
  }
}

/** The session if this browser already has one. Use it for reads, so cookieless traffic doesn't pile up sessions. */
export function findSession(sid: string): MonoSession | undefined {
  const s = sessions.get(sid);
  if (s) s.lastUsed = Date.now();
  return s;
}

export function getSession(sid: string): MonoSession {
  let s = findSession(sid);
  if (!s) {
    s = { lastUsed: Date.now() };
    sessions.set(sid, s);
  }
  return s;
}

export function dropSession(sid: string) {
  sessions.delete(sid);
  persistSessions(true);
}

// forget idle sessions after 7 days, and sessions that never logged in after an hour
setInterval(() => {
  const now = Date.now();
  for (const [k, s] of sessions) {
    const idle = now - s.lastUsed;
    if (idle > 7 * 24 * 3600_000 || (!s.tokens && idle > 3600_000)) sessions.delete(k);
  }
  for (const [k, p] of pending) if (now - p.createdAt > PENDING_TTL) pending.delete(k);
  persistSessions();
}, 10 * 60_000).unref();

const b64url = (b: Buffer) => b.toString("base64url");

// ---- client registration (one per redirect URI, persisted so restarts don't re-register) ----
let clients: Record<string, string> | null = null;

async function loadClients() {
  if (clients) return clients;
  try {
    clients = JSON.parse(await readFile(CLIENTS_FILE, "utf8"));
  } catch {
    clients = {};
  }
  return clients!;
}

async function getClientId(redirectUri: string): Promise<string> {
  const all = await loadClients();
  if (all[redirectUri]) return all[redirectUri];
  const res = await fetch(`${MONO_ISSUER}/oauth/register`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT),
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Shukach",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "mcp",
    }),
  });
  if (!res.ok) throw new Error(`mono: реєстрація клієнта не вдалась (${res.status}) ${await res.text()}`);
  const body = (await res.json()) as { client_id: string };
  all[redirectUri] = body.client_id;
  await writeAtomic(CLIENTS_FILE, JSON.stringify(all, null, 2));
  return body.client_id;
}

export async function startLogin(redirectUri: string, sid: string, returnTo?: string): Promise<string> {
  const clientId = await getClientId(redirectUri);
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  // Map keeps insertion order: drop the oldest abandoned logins first
  while (pending.size >= PENDING_MAX) pending.delete(pending.keys().next().value!);
  pending.set(state, { sid, verifier, redirectUri, clientId, createdAt: Date.now(), returnTo });
  persistSessions();
  const u = new URL(`${MONO_ISSUER}/oauth/authorize`);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    scope: "mcp",
    resource: MONO_RESOURCE,
  }).toString();
  return u.toString();
}

/** mono answered the token request with an error (as opposed to not answering at all) */
class TokenRejected extends Error {
  status: number;
  constructor(status: number, body: string) {
    super(`mono: token ${status} ${body}`);
    this.status = status;
  }
}

async function tokenRequest(form: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${MONO_ISSUER}/oauth/token`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT),
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ ...form, resource: MONO_RESOURCE }),
  });
  if (!res.ok) throw new TokenRejected(res.status, await res.text());
  const t = (await res.json()) as any;
  return {
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000 - 30_000,
  };
}

/** Where to send the browser after the login, whatever the outcome */
export function pendingReturnTo(state: string): string | undefined {
  return pending.get(state)?.returnTo;
}

export async function finishLogin(sid: string, code: string, state: string) {
  const p = pending.get(state);
  if (!code || !state) throw new Error("mono повернув без коду входу. Спробуйте ще раз");
  if (!p || Date.now() - p.createdAt > PENDING_TTL) throw new Error("вхід застарів або почався на іншому сервері. Натисніть «Увійти в mono» ще раз");
  // login CSRF guard: the browser that comes back must be the one that started the login
  if (p.sid !== sid) throw new Error("вхід почався в іншому браузері або вкладці без cookie. Почніть його тут ще раз");
  pending.delete(state);
  persistSessions();
  let tokens: Tokens;
  try {
    tokens = await tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: p.redirectUri,
      client_id: p.clientId,
      code_verifier: p.verifier,
    });
  } catch (e) {
    const msg = (e as Error).name === "TimeoutError" ? "mono не відповів на обмін коду. Спробуйте ще раз" : (e as Error).message;
    throw new Error(msg);
  }
  const s = getSession(sid);
  s.tokens = { ...tokens, client_id: p.clientId };
  s.mcpSessionId = undefined;
  s.tools = undefined;
  s.refreshing = undefined;
  persistSessions(true);
}

/** mono didn't answer the refresh (timeout, network): the tokens are still good, try again later */
export class MonoUnavailable extends Error {}

async function refresh(s: MonoSession, t: Tokens): Promise<string | null> {
  try {
    const next = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: t.refresh_token!,
      client_id: t.client_id ?? "",
    });
    // logged out or logged in again while we were waiting: don't resurrect the old login
    if (s.tokens !== t) return s.tokens?.access_token ?? null;
    s.tokens = { ...next, refresh_token: next.refresh_token ?? t.refresh_token, client_id: t.client_id };
    persistSessions(true);
    return s.tokens.access_token;
  } catch (e) {
    if (!(e instanceof TokenRejected)) {
      log(`refresh: mono did not answer (${(e as Error).message})`);
      throw new MonoUnavailable("mono не відповідає, спробуйте трохи пізніше");
    }
    log(`refresh rejected: ${e.status}`);
    // only a definite "no" from mono ends the login
    if (s.tokens === t) {
      s.tokens = undefined;
      s.mcpSessionId = undefined;
      s.tools = undefined;
      persistSessions(true);
    }
    return null;
  }
}

export async function accessToken(s: MonoSession): Promise<string | null> {
  const t = s.tokens;
  if (!t) return null;
  if (t.expires_at > Date.now()) return t.access_token;
  if (!t.refresh_token) {
    s.tokens = undefined;
    persistSessions(true);
    return null;
  }
  // every caller during a refresh waits for the same one
  s.refreshing ??= refresh(s, t).finally(() => {
    s.refreshing = undefined;
  });
  return s.refreshing;
}

/** The access token stopped working before its expiry: forget it, the refresh token may still be good */
export function expireAccessToken(s: MonoSession) {
  if (s.tokens) s.tokens = { ...s.tokens, expires_at: 0 };
}

export async function logout(s: MonoSession) {
  const t = s.tokens;
  s.tokens = undefined;
  s.mcpSessionId = undefined;
  s.tools = undefined;
  s.refreshing = undefined;
  persistSessions(true);
  if (!t) return;
  // fire and forget: mono can hang, and "Вийти" must not
  void fetch(`${MONO_ISSUER}/oauth/revoke`, {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      token: t.refresh_token ?? t.access_token,
      client_id: t.client_id ?? "",
    }),
  }).catch(() => {});
}

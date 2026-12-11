/**
 * Minimal MCP client over Streamable HTTP: initialize, tools/list, tools/call.
 * Handles both application/json and text/event-stream responses.
 */
import { MONO_RESOURCE, accessToken, expireAccessToken, persistSessions, type MonoSession } from "./oauth.ts";

const PROTOCOL = "2025-06-18";
let rpcId = 1;

export class NotConnectedError extends Error {}

async function post(s: MonoSession, body: any): Promise<any> {
  const token = await accessToken(s);
  if (!token) throw new NotConnectedError("mono не підключено");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
    "mcp-protocol-version": PROTOCOL,
  };
  if (s.mcpSessionId) headers["mcp-session-id"] = s.mcpSessionId;

  const res = await fetch(MONO_RESOURCE, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  if (res.status === 401) {
    // the access token died before its expiry: the refresh token may still be good, so let rpc() retry once
    throw new Unauthorized();
  }
  if (res.status === 404 && s.mcpSessionId) {
    // server dropped our MCP session -> caller re-initializes
    s.mcpSessionId = undefined;
    throw new SessionExpired();
  }
  const sid = res.headers.get("mcp-session-id");
  if (sid) s.mcpSessionId = sid;
  if (res.status === 202 || body.id === undefined) return null;
  if (!res.ok) throw new Error(`mono MCP ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("text/event-stream")) return readSse(await res.text(), body.id);
  const json = await res.json();
  if (json.error) throw new Error(`mono MCP: ${json.error.message ?? JSON.stringify(json.error)}`);
  return json.result;
}

class SessionExpired extends Error {
  constructor() {
    super("mono: сесія коннектора постійно скидається, спробуйте пізніше");
  }
}
class Unauthorized extends Error {}

function readSse(text: string, id: number) {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const msg = JSON.parse(data);
      if (msg.id === id) {
        if (msg.error) throw new Error(`mono MCP: ${msg.error.message}`);
        return msg.result;
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("mono MCP")) throw e;
    }
  }
  throw new Error("mono MCP: у відповіді немає результату");
}

async function ensureInit(s: MonoSession) {
  if (s.mcpSessionId) return;
  await post(s, {
    jsonrpc: "2.0",
    id: rpcId++,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "shukach", version: "0.1.0" } },
  });
  await post(s, { jsonrpc: "2.0", method: "notifications/initialized" });
}

async function rpc(s: MonoSession, method: string, params: any): Promise<any> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await ensureInit(s);
      return await post(s, { jsonrpc: "2.0", id: rpcId++, method, params });
    } catch (e) {
      if (e instanceof SessionExpired && attempt === 0) continue;
      if (e instanceof Unauthorized) {
        if (attempt === 0) {
          expireAccessToken(s);
          s.mcpSessionId = undefined;
          continue;
        }
        s.tokens = undefined;
        s.mcpSessionId = undefined;
        s.tools = undefined;
        persistSessions(true);
        throw new NotConnectedError("mono: сесія завершилась, увійдіть знову");
      }
      throw e;
    }
  }
}

export async function listTools(s: MonoSession): Promise<any[]> {
  if (s.tools) return s.tools;
  const r = await rpc(s, "tools/list", {});
  s.tools = r?.tools ?? [];
  return s.tools!;
}

export async function callTool(s: MonoSession, name: string, args: Record<string, unknown>) {
  return rpc(s, "tools/call", { name, arguments: args });
}

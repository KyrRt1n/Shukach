/**
 * A fake mono: OAuth token endpoint + MCP Streamable HTTP endpoint on a random localhost port.
 * Used by mono-mcp.test.ts and mono-search.test.ts. Every knob is a plain mutable field, `reset()` restores defaults.
 *
 * /mcp behaves like the real server:
 *  - unknown bearer token -> 401
 *  - unknown mcp-session-id -> 404
 *  - notification (no id) -> 202
 *  - initialize -> new mcp-session-id header
 *  - answers in application/json or text/event-stream (`format`)
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface McpRequest {
  method?: string;
  id?: number;
  params?: any;
  sessionId?: string;
  token: string;
  headers: IncomingMessage["headers"];
}

export interface FakeMono {
  issuer: string;
  /** every /mcp request, in order (including rejected ones) */
  requests: McpRequest[];
  /** every /oauth/token form */
  tokenRequests: URLSearchParams[];
  revokes: URLSearchParams[];
  validTokens: Set<string>;
  /** live MCP sessions: clear it to simulate the server dropping them */
  sessions: Set<string>;
  tools: any[];
  format: "json" | "sse";
  /** result of tools/call */
  onCall: (params: any, req: McpRequest) => unknown;
  /** status 0 = drop the connection (mono not answering) */
  onToken: (form: URLSearchParams) => { status: number; body: unknown };
  /** runs first for every /mcp request; return true when it has answered */
  intercept: ((req: McpRequest, res: ServerResponse) => boolean) | null;
  reset(): void;
  close(): Promise<void>;
}

export const DEFAULT_TOOLS = [
  {
    name: "market__search_products",
    description: "Search products in monomarket",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "number" }, offset: { type: "number" } },
      required: ["query"],
    },
  },
];

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => ok(b));
  });
}

/** One SSE event per message */
export function sse(...messages: unknown[]): string {
  return messages.map((m) => `event: message\ndata: ${JSON.stringify(m)}\n\n`).join("");
}

export function reply(res: ServerResponse, status: number, body: string, contentType: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": contentType, ...headers });
  res.end(body);
}

export async function startFakeMono(): Promise<FakeMono> {
  let sessionN = 0;
  let refreshN = 0;

  const fake: FakeMono = {
    issuer: "",
    requests: [],
    tokenRequests: [],
    revokes: [],
    validTokens: new Set(),
    sessions: new Set(),
    tools: [],
    format: "json",
    onCall: () => ({}),
    onToken: () => ({ status: 500, body: {} }),
    intercept: null,
    reset() {
      fake.requests = [];
      fake.tokenRequests = [];
      fake.revokes = [];
      fake.validTokens = new Set(["at"]);
      fake.sessions = new Set();
      fake.tools = structuredClone(DEFAULT_TOOLS);
      fake.format = "json";
      fake.onCall = (params) => ({ content: [{ type: "text", text: JSON.stringify({ echo: params }) }] });
      fake.onToken = (form) => {
        if (form.get("grant_type") !== "refresh_token") return { status: 400, body: { error: "unsupported_grant_type" } };
        refreshN++;
        fake.validTokens.add(`at-r${refreshN}`);
        return { status: 200, body: { access_token: `at-r${refreshN}`, refresh_token: `rt-r${refreshN}`, expires_in: 3600 } };
      };
      fake.intercept = null;
    },
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
  fake.reset();

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const raw = await readBody(req);

    if (url.pathname === "/oauth/token") {
      const form = new URLSearchParams(raw);
      fake.tokenRequests.push(form);
      const r = fake.onToken(form);
      if (r.status === 0) return void res.destroy();
      return reply(res, r.status, JSON.stringify(r.body), "application/json");
    }
    if (url.pathname === "/oauth/revoke") {
      fake.revokes.push(new URLSearchParams(raw));
      return reply(res, 200, "", "text/plain");
    }
    if (url.pathname !== "/mcp") return reply(res, 404, "{}", "application/json");

    const msg = JSON.parse(raw);
    const header = req.headers["mcp-session-id"];
    const r: McpRequest = {
      method: msg.method,
      id: msg.id,
      params: msg.params,
      sessionId: typeof header === "string" ? header : undefined,
      token: String(req.headers.authorization ?? "").replace(/^Bearer /, ""),
      headers: req.headers,
    };
    fake.requests.push(r);

    if (fake.intercept?.(r, res)) return;
    if (!fake.validTokens.has(r.token)) return reply(res, 401, '{"error":"invalid_token"}', "application/json");
    if (r.sessionId && !fake.sessions.has(r.sessionId)) return reply(res, 404, "session not found", "text/plain");
    if (msg.id === undefined) return void res.writeHead(202).end();

    const headers: Record<string, string> = {};
    let result: unknown;
    if (msg.method === "initialize") {
      const sid = `mcp-${++sessionN}`;
      fake.sessions.add(sid);
      headers["mcp-session-id"] = sid;
      result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-mono", version: "0" } };
    } else if (msg.method === "tools/list") result = { tools: fake.tools };
    else if (msg.method === "tools/call") result = fake.onCall(msg.params, r);
    else {
      const err = { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } };
      return reply(res, 200, JSON.stringify(err), "application/json");
    }
    const out = { jsonrpc: "2.0", id: msg.id, result };
    if (fake.format === "sse") reply(res, 200, sse(out), "text/event-stream", headers);
    else reply(res, 200, JSON.stringify(out), "application/json", headers);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  fake.issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}

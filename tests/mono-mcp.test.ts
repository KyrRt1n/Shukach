/**
 * server/mono/mcp.ts (the MCP client) against a fake mono MCP server:
 * handshake, session reuse, JSON and SSE answers, errors, 404 re-init, 401 refresh, logout on a dead login.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { reply, sse, startFakeMono, type FakeMono } from "./fixtures/fake-mono-mcp.ts";

let fake: FakeMono;
let dataDir: string;
let mcp: typeof import("../server/mono/mcp.ts");
let oauth: typeof import("../server/mono/oauth.ts");

before(async () => {
  fake = await startFakeMono();
  dataDir = mkdtempSync(path.join(tmpdir(), "shukach-mcp-"));
  // oauth.ts reads both at import time
  process.env.MONO_ISSUER = fake.issuer;
  process.env.DATA_DIR = dataDir;
  oauth = await import("../server/mono/oauth.ts");
  mcp = await import("../server/mono/mcp.ts");
  assert.equal(oauth.MONO_RESOURCE, `${fake.issuer}/mcp`, "the module must talk to the fake server, never to the real mono");
});

after(async () => {
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => fake.reset());

let n = 0;
/** a logged-in visitor with a fresh MonoSession */
function session(tokens: Partial<import("../server/mono/oauth.ts").Tokens> = {}) {
  const s = oauth.getSession(`mcp-test-session-${++n}-xxxxxxxxxxxx`);
  s.tokens = { access_token: "at", refresh_token: "rt", expires_at: Date.now() + 3600_000, client_id: "client-1", ...tokens };
  return s;
}

const methods = () => fake.requests.map((r) => r.method);

describe("handshake and session", () => {
  test("first call does initialize + notifications/initialized, then the request, all on one MCP session", async () => {
    const s = session();
    const tools = await mcp.listTools(s);
    assert.deepEqual(
      tools.map((t) => t.name),
      ["market__search_products"],
    );
    assert.deepEqual(methods(), ["initialize", "notifications/initialized", "tools/list"]);

    const [init, notif, list] = fake.requests;
    assert.equal(init.sessionId, undefined, "initialize goes without a session id");
    assert.equal(init.params.protocolVersion, "2025-06-18");
    assert.equal(init.params.clientInfo.name, "shukach");
    assert.equal(typeof init.id, "number");
    assert.equal(notif.id, undefined, "notifications/initialized is a notification (no id)");
    assert.ok(s.mcpSessionId, "session id from the initialize answer is stored");
    assert.equal(notif.sessionId, s.mcpSessionId);
    assert.equal(list.sessionId, s.mcpSessionId);
  });

  test("every request carries bearer token, protocol version and accepts JSON and SSE", async () => {
    const s = session({ access_token: "at" });
    await mcp.listTools(s);
    for (const r of fake.requests) {
      assert.equal(r.headers.authorization, "Bearer at");
      assert.equal(r.headers["mcp-protocol-version"], "2025-06-18");
      assert.match(String(r.headers["content-type"]), /application\/json/);
      assert.match(String(r.headers.accept), /application\/json/);
      assert.match(String(r.headers.accept), /text\/event-stream/);
    }
  });

  test("the MCP session is reused: later calls don't re-initialize", async () => {
    const s = session();
    await mcp.listTools(s);
    const sid = s.mcpSessionId;
    fake.requests = [];
    const r = await mcp.callTool(s, "market__search_products", { query: "iphone" });
    assert.deepEqual(methods(), ["tools/call"]);
    assert.equal(fake.requests[0].sessionId, sid);
    assert.deepEqual(fake.requests[0].params, { name: "market__search_products", arguments: { query: "iphone" } });
    assert.deepEqual(JSON.parse(r.content[0].text), { echo: { name: "market__search_products", arguments: { query: "iphone" } } });
  });

  test("JSON-RPC ids are unique across requests", async () => {
    const s = session();
    await mcp.callTool(s, "a", {});
    await mcp.callTool(s, "b", {});
    const ids = fake.requests.filter((r) => r.id !== undefined).map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, `ids: ${ids}`);
  });

  test("a new mcp-session-id in a later answer replaces the stored one", async () => {
    const s = session();
    await mcp.listTools(s);
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call" || r.params.name !== "rotate") return false;
      fake.sessions.add("rotated");
      reply(res, 200, JSON.stringify({ jsonrpc: "2.0", id: r.id, result: {} }), "application/json", { "mcp-session-id": "rotated" });
      return true;
    };
    await mcp.callTool(s, "rotate", {});
    assert.equal(s.mcpSessionId, "rotated");
    await mcp.callTool(s, "other", {});
    assert.equal(fake.requests.at(-1)!.sessionId, "rotated");
  });
});

describe("listTools caching", () => {
  test("tools are fetched once per session", async () => {
    const s = session();
    const a = await mcp.listTools(s);
    fake.requests = [];
    const b = await mcp.listTools(s);
    assert.equal(fake.requests.length, 0, "second listTools must come from s.tools");
    assert.equal(a, b);
    assert.equal(s.tools, a);
  });

  test("clearing s.tools fetches again (without a new handshake)", async () => {
    const s = session();
    await mcp.listTools(s);
    s.tools = undefined;
    fake.tools = [{ name: "new_tool", inputSchema: {} }];
    fake.requests = [];
    const t = await mcp.listTools(s);
    assert.deepEqual(methods(), ["tools/list"]);
    assert.deepEqual(
      t.map((x) => x.name),
      ["new_tool"],
    );
  });

  test("an answer without tools gives an empty list, cached too", async () => {
    const s = session();
    fake.intercept = (r, res) => {
      if (r.method !== "tools/list") return false;
      reply(res, 200, JSON.stringify({ jsonrpc: "2.0", id: r.id, result: {} }), "application/json");
      return true;
    };
    assert.deepEqual(await mcp.listTools(s), []);
    assert.deepEqual(s.tools, []);
  });
});

describe("text/event-stream answers", () => {
  test("whole handshake and calls work over SSE", async () => {
    fake.format = "sse";
    const s = session();
    const tools = await mcp.listTools(s);
    assert.equal(tools[0].name, "market__search_products");
    const r = await mcp.callTool(s, "x", { a: 1 });
    assert.deepEqual(JSON.parse(r.content[0].text).echo.arguments, { a: 1 });
  });

  test("multi-event stream: notifications, other ids, comments and broken events are skipped until the matching id", async () => {
    const s = session();
    await mcp.listTools(s);
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      const body =
        ": keep-alive\r\n\r\n" +
        `event: message\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\r\n\r\n` +
        `data: ${JSON.stringify({ jsonrpc: "2.0", id: -1, result: { wrong: true } })}\n\n` +
        `data: ${JSON.stringify({ jsonrpc: "2.0", id: -2, error: { code: 1, message: "not ours" } })}\n\n` +
        "data: {not json\n\n" +
        // one JSON message split across two data: lines
        `event: message\ndata: {"jsonrpc":"2.0","id":${r.id},\ndata: "result":{"ok":1}}\n\n`;
      reply(res, 200, body, "text/event-stream; charset=utf-8");
      return true;
    };
    assert.deepEqual(await mcp.callTool(s, "x", {}), { ok: 1 });
  });

  test("an error event for our id is thrown as 'mono MCP: ...'", async () => {
    const s = session();
    await mcp.listTools(s);
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      reply(res, 200, sse({ jsonrpc: "2.0", id: r.id, error: { code: -32000, message: "boom" } }), "text/event-stream");
      return true;
    };
    await assert.rejects(mcp.callTool(s, "x", {}), { message: "mono MCP: boom" });
  });

  test("a stream without our id is an error, not undefined", async () => {
    const s = session();
    await mcp.listTools(s);
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      reply(res, 200, sse({ jsonrpc: "2.0", method: "notifications/message", params: {} }), "text/event-stream");
      return true;
    };
    await assert.rejects(mcp.callTool(s, "x", {}), { message: "mono MCP: у відповіді немає результату" });
  });

  test("an empty stream is an error", async () => {
    const s = session();
    await mcp.listTools(s);
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      reply(res, 200, "", "text/event-stream");
      return true;
    };
    await assert.rejects(mcp.callTool(s, "x", {}), /у відповіді немає результату/);
  });
});

describe("errors", () => {
  const answer = (status: number, body: string, contentType = "application/json") => {
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      reply(res, status, body.replace("$ID", String(r.id)), contentType);
      return true;
    };
  };

  test("JSON-RPC error in a JSON answer -> 'mono MCP: <message>'", async () => {
    const s = session();
    answer(200, '{"jsonrpc":"2.0","id":$ID,"error":{"code":-32602,"message":"Invalid params"}}');
    await assert.rejects(mcp.callTool(s, "x", {}), (e: Error) => {
      assert.equal(e.message, "mono MCP: Invalid params");
      assert.ok(!(e instanceof mcp.NotConnectedError), "a tool error is not a logout");
      return true;
    });
    assert.ok(s.tokens, "tokens stay after a tool error");
  });

  test("JSON-RPC error without a message is shown as JSON", async () => {
    const s = session();
    answer(200, '{"jsonrpc":"2.0","id":$ID,"error":{"code":-1}}');
    await assert.rejects(mcp.callTool(s, "x", {}), { message: 'mono MCP: {"code":-1}' });
  });

  test("HTTP 5xx -> 'mono MCP <status>: <body>' with the body cut to 300 chars", async () => {
    const s = session();
    answer(500, "x".repeat(1000), "text/plain");
    await assert.rejects(mcp.callTool(s, "x", {}), (e: Error) => {
      assert.ok(e.message.startsWith("mono MCP 500: xxx"), e.message);
      assert.equal(e.message.length, "mono MCP 500: ".length + 300);
      return true;
    });
    assert.ok(s.tokens, "a server error is not a logout");
  });

  test("network failure propagates (no silent empty result)", async () => {
    const s = session();
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      res.destroy();
      return true;
    };
    await assert.rejects(mcp.callTool(s, "x", {}));
    assert.ok(s.tokens, "a network failure is not a logout");
  });
});

describe("404: mono dropped our MCP session", () => {
  test("re-initializes and retries the request once", async () => {
    const s = session();
    await mcp.listTools(s);
    const old = s.mcpSessionId;
    fake.sessions.clear();
    fake.requests = [];
    const r = await mcp.callTool(s, "market__search_products", { query: "x" });
    assert.ok(r.content, "the retried call returns the result");
    assert.deepEqual(methods(), ["tools/call", "initialize", "notifications/initialized", "tools/call"]);
    assert.equal(fake.requests[0].sessionId, old);
    assert.ok(s.mcpSessionId && s.mcpSessionId !== old, "a new MCP session is stored");
    assert.equal(fake.requests[3].sessionId, s.mcpSessionId);
  });

  test("a 404 that keeps coming back is not retried forever", async () => {
    const s = session();
    await mcp.listTools(s);
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      reply(res, 404, "gone", "text/plain");
      return true;
    };
    fake.requests = [];
    await assert.rejects(mcp.callTool(s, "x", {}));
    assert.equal(fake.requests.filter((r) => r.method === "tools/call").length, 2, "one retry, no more");
    assert.ok(s.tokens, "a lost MCP session is not a logout");
  });

  test("a 404 that keeps coming back gives a readable error message", async () => {
    const s = session();
    await mcp.listTools(s);
    fake.intercept = (r, res) => {
      if (r.method !== "tools/call") return false;
      reply(res, 404, "gone", "text/plain");
      return true;
    };
    await assert.rejects(mcp.callTool(s, "x", {}), (e: Error) => {
      assert.match(e.message, /mono/);
      return true;
    });
  });

  test("404 without an MCP session (on initialize) is a plain HTTP error, no re-init loop", async () => {
    const s = session();
    fake.intercept = (r, res) => {
      if (r.method !== "initialize") return false;
      reply(res, 404, "no mcp here", "text/plain");
      return true;
    };
    await assert.rejects(mcp.listTools(s), { message: "mono MCP 404: no mcp here" });
    assert.deepEqual(methods(), ["initialize"]);
  });
});

describe("401: access token stopped working", () => {
  test("refreshes via the token endpoint and retries", async () => {
    const s = session({ access_token: "dead", refresh_token: "rt-1", client_id: "client-1" });
    const r = await mcp.callTool(s, "market__search_products", { query: "x" });
    assert.ok(r.content);

    assert.equal(fake.tokenRequests.length, 1, "exactly one refresh");
    const form = fake.tokenRequests[0];
    assert.equal(form.get("grant_type"), "refresh_token");
    assert.equal(form.get("refresh_token"), "rt-1");
    assert.equal(form.get("client_id"), "client-1");
    assert.equal(form.get("resource"), `${fake.issuer}/mcp`);

    assert.deepEqual(methods(), ["initialize", "initialize", "notifications/initialized", "tools/call"]);
    assert.equal(fake.requests[0].token, "dead");
    assert.ok(s.tokens);
    const fresh = s.tokens.access_token;
    assert.ok(
      fake.requests.slice(1).every((x) => x.token === fresh),
      "the retry uses the refreshed token",
    );
    assert.match(s.tokens.access_token, /^at-r\d+$/);
    assert.match(s.tokens.refresh_token!, /^rt-r\d+$/, "rotated refresh token is kept");
    assert.equal(s.tokens.client_id, "client-1", "client_id survives the refresh");
    assert.ok(s.tokens.expires_at > Date.now());
  });

  test("401 in the middle of an MCP session: refresh, re-initialize, retry", async () => {
    const s = session();
    await mcp.listTools(s);
    const old = s.mcpSessionId;
    fake.validTokens.delete("at");
    fake.requests = [];
    await mcp.callTool(s, "x", {});
    assert.deepEqual(methods(), ["tools/call", "initialize", "notifications/initialized", "tools/call"]);
    assert.notEqual(s.mcpSessionId, old, "the old MCP session (bound to the old token) is dropped");
    assert.equal(fake.tokenRequests.length, 1);
  });

  test("a second 401 after the refresh ends the login: NotConnectedError, tokens cleared", async () => {
    const s = session({ access_token: "dead" });
    s.tools = [{ name: "cached" }];
    fake.onToken = () => ({ status: 200, body: { access_token: "also-dead", refresh_token: "rt-x", expires_in: 3600 } });
    await assert.rejects(mcp.callTool(s, "x", {}), (e: Error) => {
      assert.ok(e instanceof mcp.NotConnectedError, `got ${e.constructor.name}: ${e.message}`);
      assert.equal(e.message, "mono: сесія завершилась, увійдіть знову");
      return true;
    });
    assert.equal(fake.tokenRequests.length, 1, "only one refresh attempt");
    assert.equal(s.tokens, undefined);
    assert.equal(s.mcpSessionId, undefined);
    assert.equal(s.tools, undefined);
  });

  test("refresh rejected by mono -> NotConnectedError, tokens cleared", async () => {
    const s = session({ access_token: "dead" });
    fake.onToken = () => ({ status: 400, body: { error: "invalid_grant" } });
    await assert.rejects(mcp.callTool(s, "x", {}), mcp.NotConnectedError);
    assert.equal(s.tokens, undefined);
  });

  test("mono not answering the refresh is not a logout", async () => {
    const s = session({ access_token: "dead", refresh_token: "rt-keep" });
    fake.onToken = () => ({ status: 0, body: null });
    await assert.rejects(mcp.callTool(s, "x", {}), oauth.MonoUnavailable);
    assert.equal(s.tokens?.refresh_token, "rt-keep", "the refresh token is kept for a later try");
  });
});

describe("without a usable token", () => {
  test("no tokens -> NotConnectedError and no request at all", async () => {
    const s = oauth.getSession(`mcp-no-tokens-${++n}-xxxxxxxxxxxxxxx`);
    await assert.rejects(mcp.listTools(s), mcp.NotConnectedError);
    await assert.rejects(mcp.callTool(s, "x", {}), mcp.NotConnectedError);
    assert.equal(fake.requests.length, 0);
    assert.equal(fake.tokenRequests.length, 0);
  });

  test("expired token without a refresh token -> NotConnectedError, tokens cleared, no request", async () => {
    const s = session({ expires_at: 0, refresh_token: undefined });
    await assert.rejects(mcp.callTool(s, "x", {}), mcp.NotConnectedError);
    assert.equal(s.tokens, undefined);
    assert.equal(fake.requests.length, 0);
  });

  test("expired token with a refresh token is refreshed before the first request", async () => {
    const s = session({ access_token: "old", expires_at: 0 });
    await mcp.callTool(s, "x", {});
    assert.equal(fake.tokenRequests.length, 1);
    assert.ok(
      fake.requests.every((r) => r.token !== "old"),
      "the expired token is never sent",
    );
    assert.deepEqual(methods(), ["initialize", "notifications/initialized", "tools/call"]);
  });
});

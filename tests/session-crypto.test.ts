import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deriveSessionKey, openSessions, sealSessions } from "../server/mono/oauth.ts";

const key = deriveSessionKey("secret-one");
const json = JSON.stringify({
  sessions: { sid1: { tokens: { access_token: "ACCESS-TOKEN-XYZ", refresh_token: "REFRESH-TOKEN-XYZ", expires_at: 1 }, lastUsed: 1 } },
});

test("round trip", () => {
  assert.equal(openSessions(sealSessions(json, key), key), json);
});

test("encrypted text hides tokens and uses a fresh IV", () => {
  const a = sealSessions(json, key);
  assert.ok(!a.includes("ACCESS-TOKEN-XYZ") && !a.includes("REFRESH-TOKEN-XYZ"));
  const env = JSON.parse(a);
  assert.equal(env.v, 1);
  assert.equal(env.alg, "aes-256-gcm");
  assert.notEqual(env.iv, JSON.parse(sealSessions(json, key)).iv);
});

test("wrong key or no key on an encrypted file gives null", () => {
  const sealed = sealSessions(json, key);
  assert.equal(openSessions(sealed, deriveSessionKey("other")), null);
  assert.equal(openSessions(sealed, null), null);
});

test("tampered ciphertext or tag gives null", () => {
  const env = JSON.parse(sealSessions(json, key));
  const data = Buffer.from(env.data, "base64");
  data[0] ^= 1;
  assert.equal(openSessions(JSON.stringify({ ...env, data: data.toString("base64") }), key), null);
  const tag = Buffer.from(env.tag, "base64");
  tag[0] ^= 1;
  assert.equal(openSessions(JSON.stringify({ ...env, tag: tag.toString("base64") }), key), null);
  assert.equal(openSessions(JSON.stringify({ ...env, iv: "!!" }), key), null);
});

test("plain JSON passes through, with or without a key", () => {
  assert.equal(sealSessions(json, null), json);
  assert.equal(openSessions(json, null), json);
  assert.equal(openSessions(json, key), json);
});

test("oauth.ts persists encrypted and restores with the same secret only", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "shukach-sess-"));
  const saved = { DATA_DIR: process.env.DATA_DIR, SESSION_SECRET: process.env.SESSION_SECRET };
  const tokens = { access_token: "INTEG-ACCESS-TOKEN", refresh_token: "INTEG-REFRESH-TOKEN", expires_at: Date.now() + 3600_000 };
  try {
    process.env.DATA_DIR = dir;
    process.env.SESSION_SECRET = "integration-secret";
    const a = await import(`../server/mono/oauth.ts?t=crypto-a-${Date.now()}`);
    a.getSession("sid-int").tokens = tokens;
    a.flushSessions();
    const file = readFileSync(path.join(dir, "mono-sessions.json"), "utf8");
    assert.equal(JSON.parse(file).alg, "aes-256-gcm");
    assert.ok(!file.includes("INTEG-ACCESS-TOKEN") && !file.includes("INTEG-REFRESH-TOKEN"));

    const b = await import(`../server/mono/oauth.ts?t=crypto-b-${Date.now()}`);
    assert.deepEqual(b.findSession("sid-int")?.tokens, tokens);

    process.env.SESSION_SECRET = "a-different-secret";
    const c = await import(`../server/mono/oauth.ts?t=crypto-c-${Date.now()}`);
    assert.equal(c.findSession("sid-int"), undefined);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

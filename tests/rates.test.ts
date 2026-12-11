/**
 * getRates() against a fake NBU. rates.ts keeps module state (last good rates, failure time,
 * in-flight request), so each scenario imports a fresh module instance.
 * withUah basics live in currency.test.ts.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

type RatesModule = typeof import("../server/rates.ts");
let n = 0;
const fresh = (): Promise<RatesModule> => import(`../server/rates.ts?t=${Date.now()}-${n++}`);

const NBU_URL = "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json";
const HOUR = 3_600_000;
const MIN = 60_000;

const NBU = [
  { r030: 840, txt: "Долар США", rate: 41.5, cc: "USD", exchangedate: "11.12.2026" },
  { r030: 978, txt: "Євро", rate: 45.25, cc: "EUR", exchangedate: "11.12.2026" },
  { r030: 985, txt: "Злотий", rate: 10.4, cc: "PLN", exchangedate: "11.12.2026" },
];

type Reply = unknown[] | object | { status: number } | Error | "invalid-json";

interface Env {
  clock: { now: number };
  calls: { url: string; init?: RequestInit }[];
  warnings: string[];
  /** what the next fetch returns; can be changed mid-test */
  reply: Reply;
  /** ms the fake NBU takes to answer */
  delay: number;
}

function setup(t: TestContext, reply: Reply = NBU): Env {
  const env: Env = { clock: { now: 1_800_000_000_000 }, calls: [], warnings: [], reply, delay: 0 };
  t.mock.method(Date, "now", () => env.clock.now);
  t.mock.method(console, "warn", (...args: unknown[]) => void env.warnings.push(args.join(" ")));
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    env.calls.push({ url: String(input), init });
    if (env.delay) await new Promise((r) => setTimeout(r, env.delay));
    const r = env.reply;
    if (r instanceof Error) throw r;
    if (r === "invalid-json") return new Response("<html>not json</html>", { status: 200 });
    if (!Array.isArray(r) && typeof (r as any).status === "number") return new Response("err", { status: (r as any).status });
    return Response.json(r);
  });
  return env;
}

test("parses the NBU array into {cc: rate} and always includes UAH: 1", async (t) => {
  const { getRates } = await fresh();
  const env = setup(t);
  const rates = await getRates();
  assert.deepEqual(rates, { UAH: 1, USD: 41.5, EUR: 45.25, PLN: 10.4 });
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0]!.url, NBU_URL);
  assert.ok(env.calls[0]!.init?.signal instanceof AbortSignal, "request has a timeout signal");
  assert.equal(env.warnings.length, 0);
});

test("bad entries are ignored, good ones kept", async (t) => {
  const { getRates } = await fresh();
  setup(t, [
    { cc: "USD", rate: 41.5 },
    { cc: "BAD1", rate: "41.5" },
    { cc: "BAD2", rate: 0 },
    { cc: "BAD3", rate: -1 },
    { cc: "BAD4", rate: null },
    { cc: 840, rate: 41.5 },
    { rate: 10 },
    { cc: "BAD5" },
    null,
    "USD",
    42,
    [],
    { cc: "EUR", rate: 45 },
  ]);
  assert.deepEqual(await getRates(), { UAH: 1, USD: 41.5, EUR: 45 });
});

test("an NBU entry for UAH cannot override UAH: 1", async (t) => {
  const { getRates } = await fresh();
  setup(t, [{ cc: "UAH", rate: 2 }, ...NBU]);
  assert.equal((await getRates()).UAH, 1);
});

test("rates are cached for 12 hours", async (t) => {
  const { getRates } = await fresh();
  const env = setup(t);
  const first = await getRates();
  env.reply = [{ cc: "USD", rate: 50 }];
  env.clock.now += 12 * HOUR - 1;
  assert.equal(await getRates(), first, "same object from cache");
  assert.equal(env.calls.length, 1);

  env.clock.now += 1;
  assert.deepEqual(await getRates(), { UAH: 1, USD: 50 }, "refreshed after 12h");
  assert.equal(env.calls.length, 2);
});

test("concurrent callers share one NBU request", async (t) => {
  const { getRates } = await fresh();
  const env = setup(t);
  env.delay = 20;
  const all = await Promise.all([getRates(), getRates(), getRates(), getRates()]);
  assert.equal(env.calls.length, 1);
  for (const r of all) assert.equal(r, all[0]);
  assert.equal(all[0]!.USD, 41.5);
});

test("concurrent callers during a failure share it too, and the next request is a new one", async (t) => {
  const { getRates } = await fresh();
  const env = setup(t, new TypeError("fetch failed"));
  env.delay = 10;
  const all = await Promise.all([getRates(), getRates(), getRates()]);
  assert.equal(env.calls.length, 1);
  for (const r of all) assert.deepEqual(r, { UAH: 1 });
  env.reply = NBU;
  env.clock.now += 10 * MIN;
  assert.equal((await getRates()).USD, 41.5, "in-flight promise was cleared after the failure");
  assert.equal(env.calls.length, 2);
});

for (const [name, reply, why] of [
  ["network error", new TypeError("fetch failed"), /fetch failed/],
  ["HTTP 500", { status: 500 }, /HTTP 500/],
  ["HTTP 404", { status: 404 }, /HTTP 404/],
  ["invalid JSON", "invalid-json", /.+/],
  ["non-array JSON", { error: "nope" }, /unexpected response shape/],
  ["array without usable rates", [{ cc: "USD", rate: "x" }], /no rates in response/],
  ["empty array", [], /no rates in response/],
] as const) {
  test(`first load fails (${name}) -> {UAH: 1}, never throws, one warning`, async (t) => {
    const { getRates } = await fresh();
    const env = setup(t, reply as Reply);
    assert.deepEqual(await getRates(), { UAH: 1 });
    assert.equal(env.warnings.length, 1);
    assert.match(env.warnings[0]!, /\[rates\] NBU exchange rates unavailable/);
    assert.match(env.warnings[0]!, why);
  });
}

test("after a failure NBU is not asked again for 10 minutes", async (t) => {
  const { getRates } = await fresh();
  const env = setup(t, { status: 503 });
  await getRates();
  env.reply = NBU;
  env.clock.now += 10 * MIN - 1;
  assert.deepEqual(await getRates(), { UAH: 1 });
  assert.equal(env.calls.length, 1, "no retry within 10 minutes");

  env.clock.now += 1;
  assert.equal((await getRates()).USD, 41.5, "retried after 10 minutes");
  assert.equal(env.calls.length, 2);
});

test("when a refresh fails, the last good rates are returned", async (t) => {
  const { getRates } = await fresh();
  const env = setup(t);
  const good = await getRates();
  env.reply = { status: 500 };
  env.clock.now += 13 * HOUR;
  assert.deepEqual(await getRates(), good);
  assert.equal(env.calls.length, 2);

  // still failing: the stale-but-good rates are served without asking NBU for 10 minutes
  env.clock.now += 5 * MIN;
  assert.deepEqual(await getRates(), good);
  assert.equal(env.calls.length, 2);

  env.reply = [{ cc: "USD", rate: 42 }];
  env.clock.now += 5 * MIN;
  assert.deepEqual(await getRates(), { UAH: 1, USD: 42 });
});

test("warns once per failure streak, again after a recovery", async (t) => {
  const { getRates } = await fresh();
  const env = setup(t, { status: 500 });
  await getRates();
  env.clock.now += 11 * MIN;
  await getRates();
  env.clock.now += 11 * MIN;
  await getRates();
  assert.equal(env.calls.length, 3);
  assert.equal(env.warnings.length, 1, "one warning for three failed attempts");

  env.reply = NBU;
  env.clock.now += 11 * MIN;
  await getRates();
  env.reply = new TypeError("down again");
  env.clock.now += 13 * HOUR;
  await getRates();
  assert.equal(env.warnings.length, 2);
  assert.match(env.warnings[1]!, /down again/);
});

test("getRates result works with withUah", async (t) => {
  const { getRates, withUah } = await fresh();
  setup(t);
  const rates = await getRates();
  const [l] = withUah([{ price: 100, currency: "EUR" } as any], rates);
  assert.equal(l!.priceUah, 4525);
});

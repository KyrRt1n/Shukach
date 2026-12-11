import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, currencySign, money, plural } from "../web/src/lib/format.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-15T12:00:00Z");
const before = (days: number) => new Date(NOW - days * DAY).toISOString();
/** group separators in uk-UA are non-breaking spaces; compare with plain spaces */
const plain = (s: string) => s.replace(/[  ]/g, " ");

test("money: uk-UA grouping with a non-breaking space", () => {
  assert.equal(plain(money(1234567)), "1 234 567");
  assert.equal(plain(money(10000)), "10 000");
  assert.equal(plain(money(1000)), "1 000", "4-digit numbers are grouped too");
  assert.equal(money(999), "999");
  assert.equal(money(0), "0");
  assert.ok(!money(1000).includes(" "), "separator must be non-breaking so prices don't wrap");
});

test("money: rounds to whole units, keeps the sign", () => {
  assert.equal(plain(money(1234.56)), "1 235");
  assert.equal(money(0.4), "0");
  assert.equal(plain(money(-5000)).replace("−", "-"), "-5 000");
});

test("currencySign: known codes get a sign, unknown codes pass through", () => {
  assert.equal(currencySign("UAH"), "грн");
  assert.equal(currencySign("USD"), "$");
  assert.equal(currencySign("EUR"), "€");
  assert.equal(currencySign("PLN"), "PLN");
  assert.equal(currencySign(""), "");
});

test("currencySign: Object prototype keys are not currencies", () => {
  assert.equal(currencySign("toString"), "toString");
  assert.equal(currencySign("constructor"), "constructor");
});

test("ago: today / yesterday / days / weeks", () => {
  const cases: [number, string][] = [
    [0, "сьогодні"],
    [0.9, "сьогодні"],
    [1, "вчора"],
    [1.9, "вчора"],
    [2, "2 дн. тому"],
    [6, "6 дн. тому"],
    [7, "1 тиж. тому"],
    [13, "1 тиж. тому"],
    [14, "2 тиж. тому"],
    [29, "4 тиж. тому"],
  ];
  for (const [d, want] of cases) assert.equal(ago(before(d), NOW), want, `${d} days ago`);
});

test("ago: a month or more shows the date, with the year only when it is long ago", () => {
  const month = ago(before(30), NOW);
  assert.match(month, /^16 \S+$/u, `30 days ago: ${month}`);
  assert.doesNotMatch(month, /\d{4}/);
  const old = ago(before(301), NOW);
  assert.match(old, /2025/, `301 days ago should include the year: ${old}`);
  assert.equal(month, new Date(NOW - 30 * DAY).toLocaleDateString("uk-UA", { day: "numeric", month: "short" }));
});

test("ago: future dates count as today", () => {
  assert.equal(ago(before(-2), NOW), "сьогодні");
});

test("ago: missing or invalid dates give an empty string", () => {
  assert.equal(ago(null, NOW), "");
  assert.equal(ago("", NOW), "");
  assert.equal(ago("not a date", NOW), "");
});

test("ago: uses Date.now() by default", () => {
  assert.equal(ago(new Date().toISOString()), "сьогодні");
});

test("plural: Ukrainian forms (one / few / many) with the number formatted", () => {
  const p = (n: number) => plural(n, "оголошення1", "оголошення2", "оголошень");
  const cases: [number, string][] = [
    [0, "оголошень"],
    [1, "оголошення1"],
    [2, "оголошення2"],
    [3, "оголошення2"],
    [4, "оголошення2"],
    [5, "оголошень"],
    [10, "оголошень"],
    [11, "оголошень"],
    [12, "оголошень"],
    [13, "оголошень"],
    [14, "оголошень"],
    [15, "оголошень"],
    [20, "оголошень"],
    [21, "оголошення1"],
    [22, "оголошення2"],
    [24, "оголошення2"],
    [25, "оголошень"],
    [101, "оголошення1"],
    [111, "оголошень"],
    [112, "оголошень"],
    [114, "оголошень"],
    [122, "оголошення2"],
    [1001, "оголошення1"],
  ];
  for (const [n, form] of cases) assert.equal(plain(p(n)), `${plain(money(n))} ${form}`, `plural(${n})`);
  assert.equal(plain(p(1001)), "1 001 оголошення1");
});

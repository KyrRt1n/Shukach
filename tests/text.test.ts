import assert from "node:assert/strict";
import { test } from "node:test";
import { hasTerm, kitsOf, norm, parseList, queryTerms, termAt, termRegex, words } from "../web/src/lib/text.ts";

const matches = (query: string, title: string) => {
  const t = norm(title);
  return queryTerms(query).every((q) => hasTerm(t, q));
};

test("RAM kit spellings all normalize to 2x16 + implied 32gb", () => {
  const q = "32gb 2x16 3600";
  const yes = [
    "Оперативна пам'ять Lexar THOR DDR4 DIMM Kit 32GB (2x16GB) 3600MHz CL18 XMP",
    "Kingston Fury 3600 2x16gb",
    "Оперативна памʼять JUHOR DDR4 2х16Gb, 3600Mhz", // cyrillic х
    "Corsair Vengeance LPX DDR4 32GB (2×16GB) 3600MHz CL18", // ×
    "Оперативная память Kingston SK Hynix fury renegade 3600 2*16 32 gb",
    "DDR4 3600 32Gb (2x 16Gb) TeamGroup T-Force Delta RGB",
    "G.SKILL Ripjaws V DDR4 3600 32Gb(2x16) / Kingston Fury DDR4 3200 32Gb(2x16)",
    "Goodram IRDM PRO DDR4 3600 Crimson White  32 (2x16) GB",
    "Оперативна пам'ять Kingston fury DDR4 32гб (2x16гб) 3600 Мгц",
    "кит DDR4 2x16GB/3600 G.Skill Trident с RGB",
    "DDR4 16gb*2шт 3600",
    "Kingston Fury 16гбх2 3600",
    "Пам'ять 2 планки по 16 гб 3600MHz",
    "DDR4 16 GB 2 шт 3600 мгц",
  ];
  for (const t of yes) assert.ok(matches(q, t), `should match: ${t}\n  norm: ${norm(t)}`);

  const no = [
    "Модуль пам'яті DDR4 16GB (2x8GB) 3600 MHz Fury Beast Black Kingston Fury",
    "Оперативна пам'ять ADATA XPG Spectrix D50 DDR4 32GB (4x8GB) 3600MHz White RGB",
    "DDR5 1x32Gb 6000 Kingston Fury",
    "ОЗУ ddr 4 2x32 64gb Corsair Vengeance LPX 3600Mhz",
    "Оперативна пам'ять DDR4 16GB 3600Mhz HyperX Predator",
    "Netac Shadow III 16Gb 3600mHz (8Gb*2шт)",
  ];
  for (const t of no) assert.ok(!matches(q, t), `should NOT match: ${t}\n  norm: ${norm(t)}`);
});

test("numbers do not bleed into bigger numbers", () => {
  assert.ok(matches("iphone 13", "iPhone 13 Pro"));
  assert.ok(matches("iphone 13", "iPhone 13pro"));
  assert.ok(!matches("iphone 13", "iPhone 130"));
  assert.ok(!matches("2x16", "2x160"));
});

test("screen resolutions are not kits", () => {
  assert.ok(!norm("Монітор 1920x1080").includes("gb"));
});

test("units are unified", () => {
  assert.ok(matches("128gb", "iPhone 13 128 ГБ"));
  assert.ok(matches("3600mhz", "DDR4-3600"));
  assert.ok(matches("1tb", "SSD 1 ТБ"));
});

// ---- norm: units, letters, whitespace ----

test("norm: storage / frequency units are glued to the number", () => {
  const cases: [string, string][] = [
    ["128 ГБ", "128gb"],
    ["128гб", "128gb"],
    ["128 GB", "128gb"],
    ["16гігабайт", "16gb"],
    ["5 гигабайт", "5gb"],
    ["1 ТБ", "1tb"],
    ["2TB", "2tb"],
    ["3600 МГц", "3600"],
    ["3600MHz", "3600"],
    ["3600 мгц", "3600"],
    ["6000 MT/s", "6000"],
  ];
  for (const [raw, want] of cases) assert.equal(norm(raw), want, `norm(${JSON.stringify(raw)})`);
});

test("norm: a unit followed by more letters is a different word and is left alone", () => {
  assert.equal(norm("32 Gbps"), "32 gbps");
  assert.equal(norm("500 гбит"), "500 гбит");
});

test("norm: lowercase, apostrophes dropped, ё -> е, whitespace collapsed", () => {
  for (const s of ["Пам'ять", "Памʼять", "Пам’ять", "Пам`ять"]) assert.equal(norm(s), "память", `apostrophe in ${s}`);
  assert.equal(norm("Ёлка ЁЖ"), "елка еж");
  assert.equal(norm("  iPhone \t 13\n Pro  "), "iphone 13 pro");
  assert.equal(norm(""), "");
});

// ---- norm: RAM kit spellings ----

test("norm: kit spellings become count x size + implied total", () => {
  const cases: [string, string, string][] = [
    // raw, kit, implied total
    ["2x16", "2x16", "32gb"],
    ["2х16", "2x16", "32gb"], // cyrillic х
    ["(2×16)", "2x16", "32gb"],
    ["2 X 16GB", "2x16", "32gb"],
    ["16GB x2", "2x16", "32gb"], // the side with "gb" is the size
    ["8gbx4", "4x8", "32gb"],
    ["4x8gb", "4x8", "32gb"],
    ["16гбх2", "2x16", "32gb"],
    ["16gb*2шт", "2x16", "32gb"],
    ["16GB*2шт", "2x16", "32gb"],
    ["2 по 16", "2x16", "32gb"],
    ["2 планки по 16gb", "2x16", "32gb"],
    ["2 модулі по 8", "2x8", "16gb"],
    ["2шт по 8", "2x8", "16gb"],
    ["8 штук по 16", "8x16", "128gb"],
    ["16gb 2шт", "2x16", "32gb"],
    ["16 гб 2 шт", "2x16", "32gb"],
    ["8gb - 2 планки", "2x8", "16gb"],
    ["16gb, 2 модулі", "2x16", "32gb"],
  ];
  for (const [raw, k, total] of cases) {
    const n = norm(raw);
    assert.deepEqual(kitsOf(n), [k], `kit of ${JSON.stringify(raw)} -> ${JSON.stringify(n)}`);
    assert.ok(n.endsWith(` ${total}`), `implied total ${total} missing in ${JSON.stringify(n)}`);
  }
});

test("norm: simple kits normalize to exact strings", () => {
  assert.equal(norm("2x16"), "2x16 32gb");
  assert.equal(norm("DDR4 2х16 3600МГц"), "ddr4 2x16 3600 32gb");
  assert.equal(norm("32ГБ (2х16ГБ)"), "32gb ( 2x16 ) 32gb");
});

test("norm: the implied total of several kits is appended once per distinct total", () => {
  assert.equal(norm("DDR4 2x16 + 2x8"), "ddr4 2x16 + 2x8 32gb 16gb");
  assert.equal(norm("2x16 2x16"), "2x16 2x16 32gb");
});

test("norm: withImplied=false keeps the kit but adds no total", () => {
  assert.equal(norm("2x16", false), "2x16");
  assert.equal(norm("16gb*2шт", false), "2x16 шт");
  assert.equal(norm("2 по 16", false), "2x16");
});

test("norm: things that look like kits but are not", () => {
  assert.equal(norm("1920x1080"), "1920x1080", "a resolution");
  assert.equal(norm("2 по 3"), "2 по 3", "3 is not a module size");
  assert.equal(norm("9 по 16"), "9 по 16", "more than 8 modules");
  assert.equal(norm("100gb"), "100gb");
  assert.deepEqual(kitsOf(norm("Монітор 2560x1440 144Hz")), []);
});

test('norm: "4x4" / "3x4" outside RAM are not kits', () => {
  assert.ok(!norm("Нива 4x4").includes("gb"), norm("Нива 4x4"));
  assert.ok(!norm("фото 3x4").includes("gb"), norm("фото 3x4"));
});

// ---- kitsOf / words ----

test("kitsOf: kits in order of appearance, nothing glued to other digits/letters", () => {
  assert.deepEqual(kitsOf(norm("DDR5 1x32 обмін на 2x16 або 4x8")), ["1x32", "2x16", "4x8"]);
  assert.deepEqual(kitsOf("12x16"), [], "count is 1-8 and must not continue another number");
  assert.deepEqual(kitsOf("ddr2x16"), [], "must start a word");
  assert.deepEqual(kitsOf("2x1600"), []);
  assert.deepEqual(kitsOf(""), []);
});

test("kitsOf: only plausible module sizes are kits", () => {
  assert.deepEqual(kitsOf(norm("Кулери 2x120 + RAM 2x16")), ["2x16"]);
});

test("words: normalized word list (punctuation splits, kits and implied totals included)", () => {
  assert.deepEqual(words("Пам'ять DDR4-3600, 2x16GB!"), ["память", "ddr4", "3600", "2x16", "32gb"]);
  assert.deepEqual(words(""), []);
  assert.deepEqual(words(" ,.!? "), []);
});

// ---- termRegex / termAt / hasTerm ----

test("termRegex: prefix match at a word start", () => {
  assert.ok(hasTerm("чохли для iphone", "чохл"));
  assert.ok(hasTerm("з чохлом", "чохл"));
  assert.ok(!hasTerm("старий бампер", "мпер"), "must start a word");
  assert.ok(!hasTerm("ремонтник", "монт"));
  assert.ok(hasTerm("iphone", "IPhone"), "the term is normalized too");
  assert.ok(hasTerm("iphone 128gb", "128 ГБ"), "units in the term are normalized");
});

test("termRegex: trailing ! means exact word", () => {
  assert.ok(hasTerm("плата", "плата!"));
  assert.ok(hasTerm("плата. шлейф", "плата!"));
  assert.ok(!hasTerm("платити", "плата!"));
  assert.ok(!hasTerm("оплата", "плата!"));
  assert.ok(hasTerm("case", "case!"));
  assert.ok(!hasTerm("casetify", "case!"));
});

test("termRegex: a number term must not continue with a digit", () => {
  assert.ok(hasTerm("iphone 13", "13"));
  assert.ok(hasTerm("iphone 13pro", "13"));
  assert.ok(!hasTerm("iphone 130", "13"));
  assert.ok(!hasTerm("x 213", "13"), "and must start a word");
  assert.ok(hasTerm("2x16 32gb", "2x16"));
  assert.ok(!hasTerm("2x160", "2x16"));
});

test("termRegex: multi-word terms match as a phrase with spaces or hyphens", () => {
  assert.ok(hasTerm("iphone trade in", "trade in"));
  assert.ok(hasTerm("iphone trade-in", "trade in"));
  assert.ok(hasTerm("iphone trade  -  in", "trade in"));
  assert.ok(hasTerm("блок живлення 20w", "блок живлен"));
  assert.ok(!hasTerm("блок для живлення", "блок живлен"));
});

test("termRegex: regex special characters are literal", () => {
  assert.ok(hasTerm("копія 1:1", "1:1"));
  assert.ok(!hasTerm("axb", "a.b"));
  assert.ok(hasTerm("a.b", "a.b"));
  for (const t of ["c++", "(x)", "[a]", "a|b", "^$", "\\d", "a{2}", "?*"]) {
    assert.doesNotThrow(() => termRegex(t), `termRegex(${JSON.stringify(t)}) threw`);
  }
  assert.ok(hasTerm("c++ book", "c++"));
  assert.ok(!hasTerm("b", "a|b"));
});

test("termRegex: cached per term and stateless (no g flag)", () => {
  assert.equal(termRegex("чохл"), termRegex("чохл"));
  assert.notEqual(termRegex("плата"), termRegex("плата!"));
  assert.equal(termRegex("чохл").global, false);
  assert.ok(hasTerm("чохол", "чох"));
  assert.ok(hasTerm("чохол", "чох"), "a second call gives the same answer");
});

test("termAt: index and end of the first match, null when missing", () => {
  assert.deepEqual(termAt("купити iphone 13", "iphone"), { index: 7, end: 13 });
  assert.deepEqual(termAt("силіконовий чохлом", "чохл"), { index: 12, end: 16 }, "end is the end of the stem, not the word");
  assert.deepEqual(termAt("iphone 13 і ще iphone", "iphone"), { index: 0, end: 6 }, "first match");
  assert.equal(termAt("samsung", "iphone"), null);
  assert.equal(termAt("", "iphone"), null);
});

// ---- queryTerms / parseList ----

test("queryTerms: normalized, deduped, 1-letter noise dropped but single digits kept", () => {
  assert.deepEqual(queryTerms("Iphone iPHONE і 5 a"), ["iphone", "5"]);
  assert.deepEqual(queryTerms("32gb 2x16"), ["32gb", "2x16"], "the implied 32gb is not duplicated");
  assert.deepEqual(queryTerms("2x16 3600"), ["2x16", "3600", "32gb"], "implied total becomes a term");
  assert.deepEqual(queryTerms("Пам'ять 3600 МГц"), ["память", "3600"]);
  assert.deepEqual(queryTerms(""), []);
  assert.deepEqual(queryTerms("  - , . "), []);
});

test("parseList: splits on , ; and newlines, trims, drops empties, keeps phrases", () => {
  assert.deepEqual(parseList("чохол, скло; плівка\nкабель"), ["чохол", "скло", "плівка", "кабель"]);
  assert.deepEqual(parseList("  блок живлення ,trade in;;"), ["блок живлення", "trade in"]);
  assert.deepEqual(parseList(""), []);
  assert.deepEqual(parseList(" , ;\n\n "), []);
  assert.deepEqual(parseList("плата!"), ["плата!"]);
});

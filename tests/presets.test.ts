import assert from "node:assert/strict";
import { test } from "node:test";
import type { Listing } from "../shared/types.ts";
import { DEFAULT_FILTERS, applyFilters, reasonLabel } from "../web/src/lib/filters.ts";
import { PRESETS, PRESET_BY_ID } from "../web/src/lib/presets.ts";
import { hasTerm, norm, termRegex } from "../web/src/lib/text.ts";

/** ids of presets with any term in the title (raw word matching, no "accessory is the subject" logic) */
const caughtBy = (title: string) => PRESETS.filter((p) => p.terms.some((t) => hasTerm(norm(title), t))).map((p) => p.id);

const lists = { hiddenIds: new Set<string>(), blockedSellers: new Set<string>() };
const item = (title: string): Listing => ({
  id: title,
  source: "olx",
  title,
  description: "",
  price: 1000,
  currency: "UAH",
  negotiable: false,
  exchange: false,
  free: false,
  url: "",
  image: null,
  city: null,
  region: null,
  isBusiness: false,
  isPromoted: false,
  condition: null,
  createdAt: null,
  refreshedAt: null,
  sellerId: null,
  sellerName: null,
  delivery: false,
  params: [],
  category: null,
});

// ---- structure ----

test("every preset has id, label, hint and terms", () => {
  assert.ok(PRESETS.length >= 6);
  for (const p of PRESETS) {
    assert.match(p.id, /^[a-z]+$/, `bad id ${JSON.stringify(p.id)}`);
    assert.ok(p.label.trim(), `${p.id}: empty label`);
    assert.ok(p.hint.trim(), `${p.id}: empty hint`);
    assert.ok(Array.isArray(p.terms) && p.terms.length > 0, `${p.id}: no terms`);
    for (const t of p.terms) assert.ok(typeof t === "string" && t.trim() === t && t.length > 0, `${p.id}: bad term ${JSON.stringify(t)}`);
  }
});

test("preset ids are unique and PRESET_BY_ID points at the same objects", () => {
  const ids = PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids}`);
  assert.deepEqual(Object.keys(PRESET_BY_ID).sort(), [...ids].sort());
  for (const p of PRESETS) assert.equal(PRESET_BY_ID[p.id], p);
});

test("terms are unique within a preset and already lowercase / normalized", () => {
  for (const p of PRESETS) {
    assert.equal(new Set(p.terms).size, p.terms.length, `${p.id}: duplicate terms`);
    for (const t of p.terms) {
      const bare = t.replace(/!$/, "");
      assert.equal(norm(bare, false), bare, `${p.id}: term ${JSON.stringify(t)} is not normalized (would be ${JSON.stringify(norm(bare, false))})`);
    }
  }
});

test("every term builds a valid regex that matches its own text", () => {
  for (const p of PRESETS) {
    for (const t of p.terms) {
      let re!: RegExp;
      assert.doesNotThrow(() => (re = termRegex(t)), `${p.id}: termRegex(${JSON.stringify(t)}) threw`);
      assert.ok(re instanceof RegExp);
      assert.ok(hasTerm(norm(t.replace(/!$/, "")), t), `${p.id}: term ${JSON.stringify(t)} does not match itself`);
    }
  }
});

test("default presets exist; exchange is opt-in; only accessories use the subject rule", () => {
  for (const id of DEFAULT_FILTERS.presets) assert.ok(PRESET_BY_ID[id], `default preset ${id} does not exist`);
  assert.ok(!DEFAULT_FILTERS.presets.includes("exchange"));
  assert.deepEqual(
    PRESETS.filter((p) => p.subject).map((p) => p.id),
    ["accessories"],
  );
});

test("reasonLabel shows the preset label", () => {
  for (const p of PRESETS) assert.equal(reasonLabel(`preset:${p.id}`), p.label);
});

// ---- what each preset catches ----

const CAUGHT: Record<string, string[]> = {
  accessories: [
    "Чохол для iPhone 13",
    "Чехол Silicone Case iPhone 14",
    "Захисне скло iPhone 15",
    "Стекло защитное Samsung A54",
    "Гідрогелева плівка на Samsung",
    "Кабель USB-C Lightning 1м",
    "Зарядний пристрій 20W",
    "Зарядка Samsung 25W",
    "Адаптер Lightning jack",
    "Блок живлення для ноутбука",
    "Павербанк Xiaomi 20000",
    "Power Bank Anker",
    "Тримач для телефону в авто",
    "Ремінець для Apple Watch",
    "Амбушури для Sony WH-1000XM4",
    "Popsocket з котиком",
    "Бампер для iPhone 12",
  ],
  parts: [
    "iPhone 11 на запчастини",
    "Samsung A52 розбитий",
    "iPhone 12 icloud",
    "Айфон 8 на зч",
    "Плата від iPhone X",
    "Шлейф кнопки iPhone 7",
    "Ноутбук не вмикається",
    "Телефон не працює",
    "Дисплейний модуль Samsung A50",
    "Донор Xiaomi Redmi 9",
    "Неробочий PS4",
    "iPhone XR заблокований",
    "Тріщина на екрані iPhone",
    "iPhone 13 lock",
  ],
  buying: ["Куплю iPhone", "Купую ноутбуки дорого", "Скупка телефонів", "Викуп техніки", "Выкуп айфонов", "Покупаю видеокарты"],
  exchange: ["iPhone 13 обмін", "Обмен на PS5", "Трейд ін iPhone", "Trade-in Samsung", "Обміняю ноутбук на ПК"],
  services: [
    "Ремонт телефонів",
    "Сервісний центр Apple",
    "Прошивка Android",
    "Розблокування iPhone",
    "Оренда PS5",
    "Аренда проектора",
    "Прокат велосипедів",
    "Послуги налаштування ПК",
    "Услуги по настройке",
  ],
  copies: ["Копія AirPods Pro", "AirPods Pro 2 1:1", "Реплика Rolex", "Replica iPhone 15", "AirPods Pro люкс копія", "Lux copy Dyson"],
};

for (const [id, titles] of Object.entries(CAUGHT)) {
  test(`preset ${id}: catches its sample titles (and only ${id})`, () => {
    assert.ok(PRESET_BY_ID[id], `no preset ${id}`);
    for (const title of titles) assert.deepEqual(caughtBy(title), [id], `"${title}"`);
  });

  test(`preset ${id}: applyFilters hides the sample titles as preset:${id}`, () => {
    const res = applyFilters(titles.map(item), { ...DEFAULT_FILTERS, presets: [id], dedupe: false }, "", lists);
    for (const h of res.hidden) assert.equal(h.reason, `preset:${id}`, `"${h.item.title}"`);
    assert.deepEqual(
      res.visible.map((v) => v.title),
      [],
      `not hidden by ${id}`,
    );
  });
}

test("normal product titles are not caught by any preset", () => {
  const normal = [
    "Apple iPhone 13 128GB Midnight",
    "iPhone 15 Pro Max 256 Neverlock",
    "iPhone 13 батарея 90%",
    "Samsung Galaxy S23 Ultra 12/256",
    "Sony WH-1000XM5 Black",
    "Навушники AirPods Pro 2",
    "Ноутбук Lenovo ThinkPad T14 Gen 2",
    "Оперативна пам'ять Kingston Fury 2x16 3600",
    "PlayStation 5 Slim + 2 геймпади",
    "Відеокарта RTX 3070 Ti",
    "iPad Air 5 64GB Wi-Fi",
    "MacBook Air M1 8/256 ідеальний стан",
    "Монітор Dell 27 2560x1440",
    "Apple Watch Series 8 45mm",
    "Steam Deck OLED 512",
    "Велосипед Trek Marlin 7",
    "Кросівки Nike Air Max 42",
    "Новий ноутбук, гарантія",
  ];
  for (const t of normal) assert.deepEqual(caughtBy(t), [], `"${t}" was caught`);
  const res = applyFilters(normal.map(item), { ...DEFAULT_FILTERS, presets: PRESETS.map((p) => p.id), dedupe: false }, "", lists);
  assert.equal(res.visible.length, normal.length, `hidden: ${res.hidden.map((h) => `${h.item.title} (${h.reason} ${h.term})`).join(", ")}`);
});

test("near misses: exact / number / word-start rules keep these out", () => {
  const cases: [string, string][] = [
    ["Xiaomi Redmi оплата частинами", '"плата!" is exact, not inside "оплата"'],
    ["Платформа для ПК", '"плата!" is exact'],
    ["iPhone 14 Unlock", '"lock!" is exact'],
    ["Шафа bookcase IKEA", '"case!" must start a word'],
    ["Масштабна модель 1:18", '"1:1" must not continue with a digit'],
    ["Копір Canon", "copier is not a copy"],
    ["Покупець оплачує доставку", '"покупаю" is not "покупець"'],
  ];
  for (const [title, why] of cases) assert.deepEqual(caughtBy(title), [], `"${title}": ${why}`);
});

// ---------------------------------------------------------------------------
// parts that lead the title ("Акумулятор iPhone 13") vs a phone that mentions them ("iPhone 13, батарея 90%")

const partsOnly = (titles: string[], q: string, description = "") =>
  applyFilters(
    titles.map((t) => ({ ...item(t), description })),
    { ...DEFAULT_FILTERS, presets: ["parts"], dedupe: false, strictTitle: false },
    q,
    lists,
  );

test("parts: a battery / screen / housing named before the model is a part for sale", () => {
  const parts = [
    "Оригінальний акумулятор Iphone 13",
    "Акумулятор iPhone 13 2406 mAh",
    "Аккумулятор для iPhone 13",
    "Батарея iPhone 13 нова",
    "АКБ iPhone 13",
    "Екран iPhone 13 з дефектами",
    "Дисплей iPhone 13 OLED",
    "Корпус iPhone 13 зелений",
    "Задня кришка iPhone 13",
    "Камера iPhone 13 основна",
  ];
  const res = partsOnly(parts, "iphone 13");
  assert.deepEqual(
    res.visible.map((l) => l.title),
    [],
  );
  assert.ok(res.hidden.every((h) => h.reason === "preset:parts"));
});

test("parts: the same words after the model, as a stat, negated, or in the description keep the phone", () => {
  const phones = [
    "iPhone 13 128GB, акумулятор 89%",
    "iPhone 13 батарея 90%",
    "Iphone 13 128 ідеальний екран",
    "iPhone 13 без дефектів екрану",
    "Батарея 100% iPhone 13 128",
    "Акб: 87 % iPhone 13",
    "iPhone 13 (камера працює ідеально)",
  ];
  const res = partsOnly(phones, "iphone 13", "Новий акумулятор, замінений екран, корпус без подряпин");
  assert.deepEqual(
    res.hidden.map((h) => `${h.item.title} (${h.term})`),
    [],
  );
});

test("parts: searching for the part itself shows it", () => {
  const res = partsOnly(["Акумулятор iPhone 13 2406 mAh", "Екран iPhone 13 з дефектами"], "акумулятор iphone 13");
  assert.deepEqual(
    res.visible.map((l) => l.title),
    ["Акумулятор iPhone 13 2406 mAh"],
  );
});

test("parts: without a query only the first word or two count", () => {
  const res = partsOnly(["Акумулятор Makita 18V", "Оригінальний акумулятор Makita", "Шуруповерт Makita 18V два акумулятори"], "");
  assert.deepEqual(
    res.visible.map((l) => l.title),
    ["Шуруповерт Makita 18V два акумулятори"],
  );
});

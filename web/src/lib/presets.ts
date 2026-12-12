/**
 * Junk presets: word stems (uk + ru) that mark listings people usually don't want.
 * Stem = prefix match at word start, "!" suffix = exact word (see text.ts).
 */
export interface Preset {
  id: string;
  label: string;
  hint: string;
  terms: string[];
  /**
   * Only the title counts, and only when the word names the thing being sold:
   * "Чохол для AirPods Pro 2" / "iPhone 13 чохол", not "AirPods Pro 2 + чохол у подарунок".
   */
  subject?: boolean;
  /**
   * Words that are a part for sale only when they lead the title, before the model:
   * "Оригінальний акумулятор iPhone 13" is a battery, "iPhone 13, акумулятор 89%" is a phone.
   * Title only; a percentage right after the word ("батарея 100%") is a stat, never the subject.
   */
  leading?: string[];
}

export const PRESETS: Preset[] = [
  {
    id: "accessories",
    label: "Аксесуари",
    hint: "чохли, скло, кабелі, зарядки",
    subject: true,
    terms: [
      "чохол",
      "чохл",
      "чехол",
      "чехл",
      "case!",
      "кейс",
      "бампер",
      "накладк",
      "книжк",
      "скло",
      "стекло",
      "glass!",
      "плівк",
      "пленк",
      "гідрогел",
      "гидрогел",
      "кабел",
      "кабель",
      "шнур",
      "зарядк",
      "зарядн",
      "зарядне",
      "зарядное",
      "адаптер",
      "блок живлен",
      "блок питан",
      "павербанк",
      "powerbank",
      "power bank",
      "тримач",
      "держател",
      "ремінец",
      "ремешок",
      // not headphones themselves (people search for them), not "MagSafe" (a product variant, "AirPods Pro 2 MagSafe")
      "попсокет",
      "popsocket",
      "амбушур",
      "амбушюр",
      "вушні подушк",
      "ear pads",
    ],
  },
  {
    id: "parts",
    label: "Запчастини / неробочі",
    hint: "на запчастини, розбиті, iCloud",
    terms: [
      "запчаст",
      "запчастин",
      "на зч",
      "донор",
      "розбит",
      "разбит",
      "тріщин",
      "трещин",
      "не працю",
      "не работа",
      "не вмика",
      "не включа",
      "неробоч",
      "нерабоч",
      "несправн",
      "неисправн",
      "icloud",
      "айклауд",
      "заблок",
      "залочен",
      "блокован",
      "lock!",
      // "батарея 90%" / "ідеальний екран" are normal in titles, so only part-specific words here
      "дисплейний модуль",
      "модуль дисплея",
      "плата!",
      "шлейф",
      "мікросхем",
      "микросхем",
    ],
    leading: ["акумулятор", "аккумулятор", "батаре", "акб!", "дисплей", "екран", "экран", "корпус", "кришк", "крышк", "камер"],
  },
  {
    id: "buying",
    label: "Куплю / скупка",
    hint: "куплю, викуп, скупка",
    terms: ["куплю", "купую", "покупаю", "скупка", "скупк", "скупов", "викуп", "выкуп", "викупов", "выкупа"],
  },
  {
    id: "exchange",
    label: "Обмін",
    hint: "обмін, trade-in",
    terms: ["обмін", "обмен", "обміня", "обменя", "trade in", "трейд ін", "трейд ин"],
  },
  {
    id: "services",
    label: "Ремонт / послуги / оренда",
    hint: "ремонт, прошивка, оренда",
    terms: ["ремонт", "сервіс", "сервис", "прошив", "розблок", "разблок", "налаштуван", "настройк", "оренд", "аренд", "прокат", "послуг", "услуг"],
  },
  {
    id: "copies",
    label: "Копії / репліки",
    hint: "копія, репліка, 1:1",
    terms: ["копія", "копия", "копії", "копии", "реплік", "реплик", "replica", "1:1", "люкс копі", "люкс копи", "lux copy"],
  },
];

export const PRESET_BY_ID = Object.fromEntries(PRESETS.map((p) => [p.id, p]));

/**
 * OLX region slugs (URL path segment) and their names, taken from OLX search facets (2026-12).
 * OLX stops sending the region facet once a region is chosen, so the picker falls back to this list.
 */
export const REGION_LABELS: Record<string, string> = {
  ko: "Київська область",
  dnp: "Дніпропетровська область",
  lv: "Львівська область",
  od: "Одеська область",
  kha: "Харківська область",
  pol: "Полтавська область",
  chk: "Черкаська область",
  khm: "Хмельницька область",
  if: "Івано-Франківська область",
  vin: "Вінницька область",
  vol: "Волинська область",
  zht: "Житомирська область",
  rov: "Рівненська область",
  zap: "Запорізька область",
  ter: "Тернопільська область",
  kir: "Кіровоградська область",
  chv: "Чернівецька область",
  zak: "Закарпатська область",
  sum: "Сумська область",
  nik: "Миколаївська область",
  chn: "Чернігівська область",
  don: "Донецька область",
  khe: "Херсонська область",
};

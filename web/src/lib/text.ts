/** Text normalization & matching shared by the filter engine */
import { KIT_SIZES, kit, kitFromPair } from "../../../shared/kits.ts";

/**
 * Lowercase + canonical specs, so different spellings meet:
 *   "2х16GB" / "(2×16)" / "16gb*2шт" / "2 по 16" / "16 гб 2 шт" -> "2x16 … 32gb"
 *   "128 ГБ" -> "128gb",  "3600 МГц" / "3600MHz" -> "3600"
 * Every kit also gets its implied total appended ("2x16" -> "+32gb"),
 * so a "32gb 2x16" query matches a title that only says "2x16".
 */
export function norm(s: string, withImplied = true): string {
  let t = s
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/['’ʼ`]/g, "")
    // units
    // a unit may be glued to a multiplication sign ("16гбх2"), any other letter means it's a different word
    .replace(/(\d)\s*(?:гб|gb|гігабайт\p{L}*|гигабайт\p{L}*)(?!(?![xх])\p{L})/gu, "$1gb")
    .replace(/(\d)\s*(?:тб|tb)(?!(?![xх])\p{L})/gu, "$1tb")
    .replace(/(\d)\s*(?:мгц|mhz|гц|mt\/s|мт\/с)(?!\p{L})/gu, "$1")
    // multiplication signs between numbers: cyrillic х, ×, *
    .replace(/(\d)(gb)?\s*[xх×*]\s*(\d)/gu, "$1$2x$3");

  const implied: string[] = [];
  const put = (k: string | null, whole: string) => {
    if (!k) return whole;
    const [c, z] = k.split("x").map(Number);
    implied.push(`${c * z}gb`);
    return ` ${k} `;
  };

  // "16gbx2", "2x16gb", "2x16" -> count x size; the side with "gb" is the size, otherwise the larger number is
  t = t.replace(/(?<![\p{L}\p{N}])(\d{1,3})(gb)?x(\d{1,3})(gb)?(?!\d)/gu, (whole, a, ga, b, gb) =>
    put(kitFromPair(Number(a), !!ga, Number(b), !!gb), whole),
  );
  // "2 по 16", "2 планки по 16gb", "2шт по 8"
  // (\w is ASCII-only in JS, hence \p{L} for cyrillic endings)
  t = t.replace(/(?<![\p{N}])([1-8])\s*(?:шт\.?|штук\p{L}*|планк\p{L}*|модул\p{L}*)?\s*по\s*(\d{1,3})(?:gb)?(?!\d)/gu, (whole, c, z) =>
    put(kit(Number(c), Number(z), true), whole),
  );
  // "16gb 2шт", "8gb - 2 планки"
  t = t.replace(/(?<![\p{N}])(\d{1,3})gb\s*[-–,]?\s*([1-8])\s*(?:шт|штук|планк|модул)\p{L}*/gu, (whole, z, c) =>
    put(kit(Number(c), Number(z), true), whole),
  );

  if (withImplied && implied.length) t += ` ${[...new Set(implied)].join(" ")}`;
  return t.replace(/\s+/g, " ").trim();
}

/** Kits ("2x16") in already-normalized text, in order of appearance */
export function kitsOf(normText: string): string[] {
  // only plausible module sizes: "2x120" (fans) is not a kit
  return [...normText.matchAll(/(?<![\p{L}\p{N}])([1-8])x(\d{1,3})(?!\d)/gu)]
    .filter((m) => KIT_SIZES.has(Number(m[2])))
    .map((m) => `${m[1]}x${m[2]}`);
}

export function words(s: string): string[] {
  return norm(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Does `text` contain `term`?
 * - term is matched at a word start (prefix / stem match): "чохл" hits "чохли", "чохлом"
 * - a trailing "!" means exact whole word: "плата!" hits "плата" but not "платити"
 * - numbers must not continue with another digit: "13" hits "13", "13pro", not "130"
 * - multi-word terms are matched as a phrase
 */
const cache = new Map<string, RegExp>();
export function termRegex(term: string): RegExp {
  let re = cache.get(term);
  if (re) return re;
  const exact = term.endsWith("!");
  const t = norm(exact ? term.slice(0, -1) : term, false);
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s\\-]*");
  const tail = exact ? "(?![\\p{L}\\p{N}])" : /\d$/.test(t) ? "(?!\\d)" : "";
  re = new RegExp(`(?<![\\p{L}\\p{N}])${esc}${tail}`, "u");
  cache.set(term, re);
  return re;
}

/** Where a term first matches in normalized text */
export function termAt(normText: string, term: string): { index: number; end: number } | null {
  const m = termRegex(term).exec(normText);
  return m ? { index: m.index, end: m.index + m[0].length } : null;
}

export function hasTerm(normText: string, term: string): boolean {
  return termRegex(term).test(normText);
}

/** "не залочений", "без обміну", "не копія" */
const NEG_BEFORE = /(?:^|[^\p{L}])(?:не|ні|без|нема|немає|нет)\s+$/u;
/** "обмін не цікавить", "самовивозу немає" */
const NEG_AFTER = /^\p{L}*\s*[,:-]?\s*(?:немає|нема|нет|не\s+(?:цікав|інтерес|пропон|предлаг|розгляд|рассматр|потріб|нужн|прошу))/u;

/**
 * Like termAt, but skips mentions the seller negates: "iPhone 13 не залочений" has no "залочен" in this sense.
 * For junk presets only: a person's own stop-word stays literal.
 */
export function affirmedTermAt(normText: string, term: string): { index: number; end: number } | null {
  const re = new RegExp(termRegex(term).source, "gu");
  for (const m of normText.matchAll(re)) {
    const index = m.index;
    const end = index + m[0].length;
    if (NEG_BEFORE.test(normText.slice(Math.max(0, index - 12), index))) continue;
    if (NEG_AFTER.test(normText.slice(end, end + 40))) continue;
    return { index, end };
  }
  return null;
}

export const hasAffirmedTerm = (normText: string, term: string) => affirmedTermAt(normText, term) != null;

/** Query words worth requiring in the title (drop 1-letter noise) */
export function queryTerms(q: string): string[] {
  return [...new Set(words(q).filter((w) => w.length > 1 || /\d/.test(w)))];
}

/** Split user input "чохол, скло; плівка" into terms */
export function parseList(s: string): string[] {
  return s
    .split(/[,;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

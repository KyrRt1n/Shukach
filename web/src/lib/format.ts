/** Only http(s) links from listing data: never "javascript:", never "" (a link to this very page) */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

const nf = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 0 });

export const money = (n: number) => nf.format(n);

const SIGNS = new Map([
  ["UAH", "грн"],
  ["USD", "$"],
  ["EUR", "€"],
]);

export function currencySign(c: string) {
  return SIGNS.get(c) ?? c;
}

export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!t) return "";
  const days = Math.floor((now - t) / 86_400_000);
  if (days <= 0) return "сьогодні";
  if (days === 1) return "вчора";
  if (days < 7) return `${days} дн. тому`;
  if (days < 30) return `${Math.floor(days / 7)} тиж. тому`;
  return new Date(t).toLocaleDateString("uk-UA", { day: "numeric", month: "short", year: days > 300 ? "numeric" : undefined });
}

/** "12 оголошень" with Ukrainian plural rules */
export function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10;
  const m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  return `${money(n)} ${w}`;
}

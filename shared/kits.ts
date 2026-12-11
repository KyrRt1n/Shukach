/**
 * RAM kit rules shared by the server (loose OLX query) and the client sieve (text.ts).
 * "2x16", "16gb*2", "2х16GB" are kits; "4x4" (a car), "3x4" (photo size), "2x120" (fans) are not.
 */

/** Plausible per-module sizes, so "1920x1080" is never read as a kit */
export const KIT_SIZES = new Set([1, 2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 256, 512]);

/**
 * `explicit`: the text itself says it's memory ("16gb", "2 по 16", "2 планки"), so small sizes count too.
 * Bare "AxB" is a kit only in the common RAM shapes: 1/2/4/8 modules of 8GB or more.
 */
export function kit(count: number, size: number, explicit: boolean): string | null {
  if (!Number.isInteger(count) || count < 1 || count > 8 || !KIT_SIZES.has(size)) return null;
  if (!explicit && (![1, 2, 4, 8].includes(count) || size < 8)) return null;
  return `${count}x${size}`;
}

/** "AxB" with optional gb on either side -> kit; the side with gb is the size, otherwise the larger number is */
export function kitFromPair(a: number, aGb: boolean, b: number, bGb: boolean): string | null {
  if (aGb && !bGb) return kit(b, a, true);
  if (bGb && !aGb) return kit(a, b, true);
  return kit(Math.min(a, b), Math.max(a, b), aGb || bGb);
}

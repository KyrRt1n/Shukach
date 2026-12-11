import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Listing } from "../../shared/types.ts";

export const render = (el: ReactNode) => renderToStaticMarkup(el);

/** Visible text: tags stripped, HTML entities for quotes/amp decoded, whitespace collapsed */
export function text(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Non-breaking/narrow spaces (Intl uk-UA groups with U+00A0) normalised to a plain space */
export const plain = (s: string) => s.replace(/[  ]/g, " ");

export function count(haystack: string, needle: string | RegExp): number {
  if (typeof needle === "string") return haystack.split(needle).length - 1;
  return [...haystack.matchAll(new RegExp(needle.source, needle.flags.includes("g") ? needle.flags : needle.flags + "g"))].length;
}

export const noop = () => {};

export const listing = (extra: Partial<Listing> = {}): Listing => ({
  id: "1",
  source: "olx",
  title: "iPhone 13 128GB",
  description: "",
  price: 15000,
  currency: "UAH",
  negotiable: false,
  exchange: false,
  free: false,
  url: "https://www.olx.ua/d/uk/obyavlenie/iphone-13-ID1.html",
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
  ...extra,
});

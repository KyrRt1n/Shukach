export type Source = "olx" | "monomarket";

export interface Listing {
  id: string;
  source: Source;
  title: string;
  /** plain text, no HTML */
  description: string;
  price: number | null;
  currency: string;
  /** price converted to UAH at the NBU rate (server-side); null when price or rate is unknown */
  priceUah?: number | null;
  negotiable: boolean;
  exchange: boolean;
  free: boolean;
  url: string;
  image: string | null;
  city: string | null;
  region: string | null;
  isBusiness: boolean;
  isPromoted: boolean;
  condition: "new" | "used" | null;
  createdAt: string | null;
  refreshedAt: string | null;
  sellerId: string | null;
  sellerName: string | null;
  delivery: boolean;
  /** seller mentions pickup / meeting in person (OLX: from the text) */
  pickup?: boolean;
  params: { name: string; value: string }[];
  category: Category | null;
  /** monoмаркет: "від 16 999" when several sellers offer it */
  priceIsFrom?: boolean;
  discountPercent?: number;
  rating?: { value: number; count: number };
}

export interface Category {
  id: string;
  name: string;
  parent: string | null;
  /** OLX path, usable as server-side filter */
  path: string | null;
}

export interface RegionFacet {
  slug: string;
  label: string;
  count: number;
}

export interface SourceResult {
  source: Source;
  ok: boolean;
  /** why the source returned nothing: not_connected, error text, etc */
  error?: string;
  total?: number;
  fetched: number;
  /** extra looser queries sent to the source besides the user's own */
  extraQueries?: string[];
  /** pages that failed to load: the result is partial */
  failedPages?: number;
  /** every page came from the server cache (no request to the source) */
  cached?: boolean;
}

export interface SearchResponse {
  query: string;
  items: Listing[];
  sources: SourceResult[];
  regions: RegionFacet[];
  tookMs: number;
}

export interface ServerSearchParams {
  q: string;
  pages: number;
  priceFrom?: number;
  priceTo?: number;
  owner?: "private" | "business";
  order?: "relevance" | "newest" | "price_asc" | "price_desc";
  /** OLX category path, e.g. elektronika/telefony-i-aksesuary/mobilnye-telefony-smartfony */
  category?: string;
  /** OLX region/city slug, e.g. ko, kiev */
  region?: string;
  sources: Source[];
}

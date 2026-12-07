import type { Express } from "express";
import { z } from "zod";
import { destinationCountryName } from "@shared/countries";
import {
  resolveCountryIsoCode,
  type AddressSuggestion,
} from "@shared/address-lookup";
import { rateLimit } from "./security/store";
import { SecurityError } from "./security/crypto";

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const UPSTREAM_TIMEOUT_MS = 5500;
const USER_AGENT = "VeritasWealthPortal/1.0 (+https://veritaswealth.org)";

type CacheEntry = {
  expiresAt: number;
  results: AddressSuggestion[];
  provider: string;
};

const searchCache = new Map<string, CacheEntry>();

function getCached(key: string): CacheEntry | null {
  const hit = searchCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  return hit;
}

function setCached(key: string, entry: CacheEntry) {
  if (searchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }
  searchCache.set(key, entry);
}

function formatLine1(houseNumber?: string, street?: string, fallbackName?: string): string {
  const num = (houseNumber || "").trim();
  const road = (street || "").trim();
  if (num && road) return `${num} ${road}`;
  if (road) return road;
  return (fallbackName || "").trim();
}

function normalizeSuggestion(s: AddressSuggestion): AddressSuggestion {
  return {
    ...s,
    line1: s.line1.trim(),
    line2: s.line2.trim(),
    city: s.city.trim(),
    region: s.region.trim(),
    postalCode: s.postalCode.trim().toUpperCase(),
    countryCode: s.countryCode.trim().toUpperCase(),
    countryName: s.countryName.trim() || destinationCountryName(s.countryCode) || s.countryCode,
  };
}

function deduplicateSuggestions(items: AddressSuggestion[]): AddressSuggestion[] {
  const seen = new Set<string>();
  const out: AddressSuggestion[] = [];
  for (const item of items) {
    if (!item.line1 && !item.city) continue;
    const key = [
      item.line1.toLowerCase(),
      item.city.toLowerCase(),
      item.region.toLowerCase(),
      item.postalCode.toLowerCase(),
      item.countryCode.toLowerCase(),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= 6) break;
  }
  return out;
}

export function mapPhotonFeatures(features: any[], requiredCountryIso: string | null): AddressSuggestion[] {
  if (!Array.isArray(features)) return [];
  const results: AddressSuggestion[] = [];

  for (let i = 0; i < features.length; i++) {
    const props = features[i]?.properties || {};
    const cc = String(props.countrycode || "").trim().toUpperCase();
    if (requiredCountryIso && cc !== requiredCountryIso) continue;

    const line1 = formatLine1(props.housenumber, props.street, props.name);
    const city = String(
      props.city || props.town || props.village || props.municipality || props.district || props.county || "",
    ).trim();
    const region = String(props.state || "").trim();
    const postalCode = String(props.postcode || "").trim();
    const countryName = String(props.country || destinationCountryName(cc || requiredCountryIso || "") || "").trim();

    if (!line1) continue;

    const labelParts = [line1, city, region, postalCode, countryName].filter(Boolean);
    results.push(
      normalizeSuggestion({
        id: `photon-${props.osm_id || i}-${cc}`,
        displayLabel: labelParts.join(", "),
        line1,
        line2: "",
        city,
        region,
        postalCode,
        countryCode: cc || requiredCountryIso || "",
        countryName,
        source: "photon",
      }),
    );
  }
  return deduplicateSuggestions(results);
}

export function mapNominatimResults(rows: any[], requiredCountryIso: string | null): AddressSuggestion[] {
  if (!Array.isArray(rows)) return [];
  const results: AddressSuggestion[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {};
    const addr = row.address || {};
    const cc = String(addr.country_code || requiredCountryIso || "").trim().toUpperCase();
    if (requiredCountryIso && cc && cc !== requiredCountryIso) continue;

    const road = addr.road || addr.pedestrian || addr.footway || addr.street || addr.residential || "";
    const fallbackName = row.name || (typeof row.display_name === "string" ? row.display_name.split(",")[0] : "");
    const line1 = formatLine1(addr.house_number, road, fallbackName);
    const city = String(
      addr.city ||
        addr.town ||
        addr.village ||
        addr.municipality ||
        addr.hamlet ||
        addr.suburb ||
        addr.city_district ||
        addr.county ||
        "",
    ).trim();
    const region = String(addr.state || addr.province || addr.region || "").trim();
    const postalCode = String(addr.postcode || "").trim();
    const countryName = String(addr.country || destinationCountryName(cc || requiredCountryIso || "") || "").trim();

    if (!line1) continue;

    const labelParts = [line1, city, region, postalCode, countryName].filter(Boolean);
    results.push(
      normalizeSuggestion({
        id: `nominatim-${row.place_id || i}-${cc}`,
        displayLabel: labelParts.join(", "),
        line1,
        line2: "",
        city,
        region,
        postalCode,
        countryCode: cc || requiredCountryIso || "",
        countryName,
        source: "nominatim",
      }),
    );
  }
  return deduplicateSuggestions(results);
}

let lastNominatimRequestAt = 0;

async function fetchPhoton(query: string, countryIso: string | null): Promise<AddressSuggestion[]> {
  const countryName = countryIso ? destinationCountryName(countryIso) : "";
  const queryHasCountry =
    countryName && query.toLowerCase().includes(countryName.toLowerCase());
  const effectiveQuery = countryName && !queryHasCountry ? `${query}, ${countryName}` : query;

  const url = new URL("https://photon.komoot.io/api/");
  url.searchParams.set("q", effectiveQuery);
  url.searchParams.set("limit", "12");
  url.searchParams.set("lang", "en");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { features?: any[] };
    return mapPhotonFeatures(data.features || [], countryIso);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchNominatim(query: string, countryIso: string | null): Promise<AddressSuggestion[]> {
  // Respect Nominatim 1 req/s guideline across server calls
  const now = Date.now();
  const waitMs = Math.max(0, 1050 - (now - lastNominatimRequestAt));
  if (waitMs > 0 && waitMs <= 1100) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  lastNominatimRequestAt = Date.now();

  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "6");
  url.searchParams.set("q", query);
  if (countryIso) {
    url.searchParams.set("countrycodes", countryIso.toLowerCase());
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      headers: {
        Accept: "application/json",
        "Accept-Language": "en",
        "User-Agent": USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as any[];
    return mapNominatimResults(rows, countryIso);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function searchOpenStreetMapAddresses(
  rawQuery: string,
  countryInput?: string | null,
): Promise<{ results: AddressSuggestion[]; countryCode: string | null; provider: string }> {
  const query = rawQuery.trim().replace(/\s+/g, " ");
  const countryCode = resolveCountryIsoCode(countryInput);
  if (query.length < 3) {
    return { results: [], countryCode, provider: "none" };
  }

  const cacheKey = `${countryCode || "ANY"}::${query.toLowerCase()}`;
  const cached = getCached(cacheKey);
  if (cached) {
    return { results: cached.results, countryCode, provider: `${cached.provider}-cache` };
  }

  let results = await fetchPhoton(query, countryCode);
  let provider = "photon";

  if (results.length === 0) {
    const nomResults = await fetchNominatim(query, countryCode);
    if (nomResults.length > 0) {
      results = nomResults;
      provider = "nominatim";
    }
  }

  if (results.length > 0) {
    setCached(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, results, provider });
  }

  return { results, countryCode, provider };
}

const searchQuerySchema = z.object({
  q: z.string().trim().min(3).max(200),
  country: z.string().trim().max(80).optional().default(""),
});

export function registerAddressLookupRoutes(app: Express) {
  app.get("/api/addresses/search", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      await rateLimit(`address-lookup:${req.ip || "unknown"}`, 60);
    } catch (err) {
      if (err instanceof SecurityError) {
        return res.status(err.status).json({ message: err.message, results: [] });
      }
      return res.status(429).json({ message: "Too many address lookup requests.", results: [] });
    }

    const parsed = searchQuerySchema.safeParse({
      q: typeof req.query.q === "string" ? req.query.q : "",
      country: typeof req.query.country === "string" ? req.query.country : "",
    });
    if (!parsed.success) {
      return res.json({ results: [], countryCode: null, provider: "none" });
    }

    const out = await searchOpenStreetMapAddresses(parsed.data.q, parsed.data.country);
    return res.json(out);
  });
}

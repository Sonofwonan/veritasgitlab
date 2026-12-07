import { resolveCountryIso } from "./banking-validation";
import { destinationCountryName } from "./countries";

export type AddressSuggestion = {
  id: string;
  displayLabel: string;
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  countryCode: string;
  countryName: string;
  source: "photon" | "nominatim" | "parsed";
};

export type ParsedAddressParts = {
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  countryCode: string | null;
};

const CURRENCY_TO_COUNTRY_ISO: Record<string, string> = {
  CAD: "CA",
  USD: "US",
  GBP: "GB",
  CHF: "CH",
  AUD: "AU",
  JPY: "JP",
  SGD: "SG",
  MXN: "MX",
  INR: "IN",
};

export function currencyToDefaultCountryIso(currency?: string | null): string {
  const code = (currency || "").trim().toUpperCase();
  return CURRENCY_TO_COUNTRY_ISO[code] || "CA";
}

export function resolveCountryIsoCode(countryInput?: string | null, fallbackCurrency?: string | null): string | null {
  const trimmed = (countryInput || "").trim();
  if (trimmed && trimmed.toLowerCase() !== "domestic") {
    const resolved = resolveCountryIso(trimmed);
    if (resolved) return resolved;
  }
  if (fallbackCurrency) {
    return currencyToDefaultCountryIso(fallbackCurrency);
  }
  return trimmed.toLowerCase() === "domestic" ? "CA" : null;
}

const POSTAL_PATTERNS: Array<{ iso?: string; regex: RegExp }> = [
  // Canadian postal code (e.g. M5J 2J2 or M5J2J2)
  { iso: "CA", regex: /\b([ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d)\b/i },
  // UK postcode (e.g. EC2N 2DB, E14 5AB, SW1A 1AA)
  { iso: "GB", regex: /\b([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/i },
  // US ZIP+4 or 5-digit ZIP (prefer trailing)
  { iso: "US", regex: /\b(\d{5}(?:-\d{4})?)\b/ },
  // Dutch postcode (e.g. 1012 AB)
  { iso: "NL", regex: /\b(\d{4}\s?[A-Z]{2})\b/i },
  // Brazilian CEP
  { iso: "BR", regex: /\b(\d{5}-\d{3})\b/ },
  // Japanese postal
  { iso: "JP", regex: /\b(\d{3}-\d{4})\b/ },
  // Generic 4-6 digit postal code (CH, AU, DE, FR, ES, IT, SG, IN, etc.)
  { regex: /\b(\d{4,6})\b/ },
];

const UNIT_FRAGMENT_REGEX =
  /\b(?:apt\.?|apartment|suite|ste\.?|unit|fl\.?|floor|rm\.?|room|bldg\.?|building)\s*[#-]?\s*[A-Za-z0-9-]+|\s+#\s*[A-Za-z0-9-]+$/i;

const TRAILING_COUNTRY_TOKENS: Array<{ pattern: RegExp; iso: string }> = [
  { pattern: /(?:^|,)\s*(?:united states(?: of america)?|u\.?s\.?a\.?|us)\s*$/i, iso: "US" },
  { pattern: /(?:^|,)\s*(?:canada|ca)\s*$/i, iso: "CA" },
  { pattern: /(?:^|,)\s*(?:united kingdom|great britain|u\.?k\.?|england|scotland|wales|gb)\s*$/i, iso: "GB" },
  { pattern: /(?:^|,)\s*(?:switzerland|schweiz|suisse|svizzera|ch)\s*$/i, iso: "CH" },
  { pattern: /(?:^|,)\s*(?:australia|au)\s*$/i, iso: "AU" },
  { pattern: /(?:^|,)\s*(?:germany|deutschland|de)\s*$/i, iso: "DE" },
  { pattern: /(?:^|,)\s*(?:france|fr)\s*$/i, iso: "FR" },
  { pattern: /(?:^|,)\s*(?:singapore|sg)\s*$/i, iso: "SG" },
  { pattern: /(?:^|,)\s*(?:japan|jp)\s*$/i, iso: "JP" },
];

export function looksLikeFullAddress(raw: string): boolean {
  const trimmed = (raw || "").trim();
  if (trimmed.length < 10) return false;
  if (trimmed.includes(",") || trimmed.includes("\n")) return true;
  if (POSTAL_PATTERNS.some((p) => p.regex.test(trimmed))) return true;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return /^\d+/.test(trimmed) && tokens.length >= 4;
}

function extractPostalFromText(text: string, preferredIso: string | null): { postalCode: string; rest: string } {
  const ordered = preferredIso
    ? [
        ...POSTAL_PATTERNS.filter((p) => p.iso === preferredIso),
        ...POSTAL_PATTERNS.filter((p) => p.iso && p.iso !== preferredIso),
        ...POSTAL_PATTERNS.filter((p) => !p.iso),
      ]
    : POSTAL_PATTERNS;

  // Match postal codes from the second half of the address when possible so street numbers aren't mistaken for 4-5 digit postal codes
  const minIndex = Math.min(Math.floor(text.length * 0.35), Math.max(0, text.indexOf(" ") + 1));
  for (const { regex } of ordered) {
    const globalRegex = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : `${regex.flags}g`);
    let lastMatch: RegExpExecArray | null = null;
    let m: RegExpExecArray | null;
    while ((m = globalRegex.exec(text)) !== null) {
      if (m.index >= minIndex) {
        lastMatch = m;
      }
    }
    if (lastMatch && lastMatch[1]) {
      const postal = lastMatch[1].trim().toUpperCase();
      const before = text.slice(0, lastMatch.index);
      const after = text.slice(lastMatch.index + lastMatch[0].length);
      const rest = `${before} ${after}`.replace(/\s+/g, " ").replace(/,\s*,/g, ",").replace(/[,\s]+$/, "").trim();
      return { postalCode: postal, rest };
    }
  }
  return { postalCode: "", rest: text };
}

function splitUnitFromLine(segment: string): { cleanLine: string; unit: string } {
  const trimmed = segment.trim();
  const match = UNIT_FRAGMENT_REGEX.exec(trimmed);
  if (!match) return { cleanLine: trimmed, unit: "" };
  const unit = match[0].replace(/^[,;\s]+/, "").trim();
  const cleanLine = `${trimmed.slice(0, match.index)} ${trimmed.slice(match.index + match[0].length)}`
    .replace(/[,;\s]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return { cleanLine: cleanLine || trimmed, unit };
}

export function parsePastedAddress(raw: string, countryInput?: string | null): ParsedAddressParts {
  let iso = resolveCountryIsoCode(countryInput);
  let normalized = (raw || "")
    .replace(/\r?\n+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    return { line1: "", line2: "", city: "", region: "", postalCode: "", countryCode: iso };
  }

  // Strip trailing country label if present
  for (const entry of TRAILING_COUNTRY_TOKENS) {
    if (entry.pattern.test(normalized)) {
      if (!iso) iso = entry.iso;
      normalized = normalized.replace(entry.pattern, "").trim();
      break;
    }
  }

  // Also strip explicit country name matching selected ISO
  if (iso) {
    const countryName = destinationCountryName(iso);
    if (countryName && countryName !== iso) {
      const escaped = countryName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      normalized = normalized.replace(new RegExp(`(?:^|,)\\s*${escaped}\\s*$`, "i"), "").trim();
    }
  }

  const { postalCode, rest: withoutPostal } = extractPostalFromText(normalized, iso);
  const segments = withoutPostal
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  let line1 = "";
  let line2 = "";
  let city = "";
  let region = "";

  if (segments.length >= 3) {
    // e.g. ["350 Fifth Avenue", "Suite 4000", "New York", "NY"] or ["350 Fifth Avenue", "New York", "NY"]
    const first = splitUnitFromLine(segments[0]);
    line1 = first.cleanLine;
    line2 = first.unit;

    // Check if segment[1] is purely a unit/suite (e.g. "Suite 1400" or "Apt 4B")
    let cursor = 1;
    if (
      segments.length >= 4 &&
      /^(?:apt\.?|apartment|suite|ste\.?|unit|fl\.?|floor|rm\.?|room|bldg\.?|building|#)\b/i.test(segments[1])
    ) {
      line2 = line2 ? `${line2}, ${segments[1]}` : segments[1];
      cursor = 2;
    }

    const tail = segments.slice(cursor);
    if (tail.length === 1) {
      city = tail[0];
    } else if (tail.length >= 2) {
      const last = tail[tail.length - 1];
      const prev = tail[tail.length - 2];
      // e.g. "... , Toronto, ON" or "... , New York, New York"
      if (last.length <= 28 && !/\d/.test(last)) {
        region = last;
        city = prev;
      } else {
        city = last;
      }
    }
  } else if (segments.length === 2) {
    const first = splitUnitFromLine(segments[0]);
    line1 = first.cleanLine;
    line2 = first.unit;
    const second = segments[1].trim();
    // Try splitting trailing 2-letter state/province token e.g. "New York NY" or "Toronto ON"
    const cityStateMatch = /^(.+?)\s+([A-Za-z]{2})$/.exec(second);
    if (cityStateMatch && !/\d/.test(cityStateMatch[1])) {
      city = cityStateMatch[1].trim();
      region = cityStateMatch[2].toUpperCase();
    } else if (/^[A-Za-z]{2}$/.test(second)) {
      region = second.toUpperCase();
    } else {
      city = second;
    }
  } else {
    const first = splitUnitFromLine(withoutPostal);
    line1 = first.cleanLine;
    line2 = first.unit;
  }

  return {
    line1: line1.trim(),
    line2: line2.trim(),
    city: city.trim(),
    region: region.trim(),
    postalCode: postalCode.trim(),
    countryCode: iso,
  };
}

export function pickBestAddressMatch(
  rawQuery: string,
  suggestions: AddressSuggestion[],
  parsedFallback?: ParsedAddressParts,
): AddressSuggestion | null {
  if (!suggestions.length) return null;
  if (suggestions.length === 1) return suggestions[0];

  const parsed = parsedFallback ?? parsePastedAddress(rawQuery);
  const pastedNumberMatch = /^(\d+[A-Za-z]?)\b/.exec(parsed.line1 || rawQuery.trim());
  const pastedNumber = pastedNumberMatch?.[1]?.toLowerCase() || "";
  const pastedPostal = parsed.postalCode.replace(/[\s-]/g, "").toLowerCase();
  const pastedCity = parsed.city.toLowerCase();

  let best: AddressSuggestion | null = null;
  let bestScore = -1;

  for (const s of suggestions) {
    let score = 0;
    const sNumMatch = /^(\d+[A-Za-z]?)\b/.exec(s.line1.trim());
    const sNum = sNumMatch?.[1]?.toLowerCase() || "";
    const sPostal = s.postalCode.replace(/[\s-]/g, "").toLowerCase();
    const sCity = s.city.toLowerCase();

    if (pastedNumber && sNum === pastedNumber) score += 5;
    if (pastedPostal && sPostal && (sPostal === pastedPostal || sPostal.startsWith(pastedPostal.slice(0, 3)))) {
      score += 4;
    }
    if (pastedCity && sCity && (sCity === pastedCity || sCity.includes(pastedCity) || pastedCity.includes(sCity))) {
      score += 3;
    }
    if (s.line1 && s.city) score += 1;

    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }

  return bestScore >= 5 ? best : null;
}

export function mergeSuggestionWithPastedUnit(
  suggestion: AddressSuggestion,
  pastedOrExistingLine2?: string,
): AddressSuggestion {
  const unit = (pastedOrExistingLine2 || "").trim();
  if (!unit || suggestion.line2.trim()) return suggestion;
  return {
    ...suggestion,
    line2: unit,
  };
}

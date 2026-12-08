import { DESTINATION_COUNTRIES, destinationCountryName } from "./countries";

export type PhoneFormatRule = {
  iso: string;
  country: string;
  dialCode: string; // digits only, e.g. "1", "44", "41"
  minDigits: number; // national significant digits min
  maxDigits: number; // national significant digits max
  example: string;
};

// Official ISO 13616 IBAN lengths by ISO 3166-1 alpha-2 country code
export const IBAN_COUNTRY_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27,
  BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28,
  EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23,
  GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27,
  JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25,
  MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, OM: 23,
  PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24, SC: 31,
  SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24,
  TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

// French / UK territories that share metropolitan IBAN prefixes
const IBAN_PREFIX_ALIASES: Record<string, string[]> = {
  GF: ["FR"], GP: ["FR"], MQ: ["FR"], RE: ["FR"], YT: ["FR"], MF: ["FR"], BL: ["FR"], PM: ["FR"], NC: ["FR"], PF: ["FR"], WF: ["FR"],
  GG: ["GB"], JE: ["GB"], IM: ["GB"],
  AX: ["FI"],
  SJ: ["NO"],
};

// Detailed E.164 rules by ISO alpha-2 country code: [dialCode, minNationalDigits, maxNationalDigits, exampleNational]
const E164_BY_ISO: Record<string, [string, number, number, string]> = {
  AD: ["376", 6, 9, "312 345"],
  AE: ["971", 8, 9, "50 123 4567"],
  AF: ["93", 9, 9, "70 123 4567"],
  AG: ["1", 10, 10, "268 464 1234"],
  AI: ["1", 10, 10, "264 235 1234"],
  AL: ["355", 8, 9, "67 212 3456"],
  AM: ["374", 8, 8, "77 123456"],
  AO: ["244", 9, 9, "923 123 456"],
  AR: ["54", 10, 11, "11 2345 6789"],
  AS: ["1", 10, 10, "684 733 1234"],
  AT: ["43", 7, 13, "664 1234567"],
  AU: ["61", 9, 9, "412 345 678"],
  AW: ["297", 7, 7, "560 1234"],
  AX: ["358", 7, 10, "457 123 4567"],
  AZ: ["994", 9, 9, "40 123 45 67"],
  BA: ["387", 8, 9, "61 123 456"],
  BB: ["1", 10, 10, "246 250 1234"],
  BD: ["880", 10, 10, "1712 345678"],
  BE: ["32", 8, 9, "470 12 34 56"],
  BF: ["226", 8, 8, "70 12 34 56"],
  BG: ["359", 8, 9, "88 123 4567"],
  BH: ["973", 8, 8, "3600 1234"],
  BI: ["257", 8, 8, "79 12 34 56"],
  BJ: ["229", 8, 10, "90 01 12 34"],
  BL: ["590", 9, 9, "690 00 12 34"],
  BM: ["1", 10, 10, "441 370 1234"],
  BN: ["673", 7, 7, "712 3456"],
  BO: ["591", 8, 8, "712 34567"],
  BQ: ["599", 7, 7, "318 1234"],
  BR: ["55", 10, 11, "11 91234 5678"],
  BS: ["1", 10, 10, "242 359 1234"],
  BT: ["975", 7, 8, "17 12 34 56"],
  BW: ["267", 7, 8, "71 123 456"],
  BY: ["375", 9, 9, "29 123 45 67"],
  BZ: ["501", 7, 7, "622 1234"],
  CA: ["1", 10, 10, "416 555 0199"],
  CC: ["61", 9, 9, "412 345 678"],
  CD: ["243", 9, 9, "991 234 567"],
  CF: ["236", 8, 8, "70 01 23 45"],
  CG: ["242", 9, 9, "06 123 4567"],
  CH: ["41", 9, 9, "79 123 45 67"],
  CI: ["225", 10, 10, "01 23 45 67 89"],
  CK: ["682", 5, 5, "71 234"],
  CL: ["56", 9, 9, "9 1234 5678"],
  CM: ["237", 9, 9, "6 71 23 45 67"],
  CN: ["86", 11, 11, "138 0013 8000"],
  CO: ["57", 10, 10, "321 123 4567"],
  CR: ["506", 8, 8, "8312 3456"],
  CU: ["53", 8, 8, "5 1234567"],
  CV: ["238", 7, 7, "991 12 34"],
  CW: ["599", 7, 8, "9 518 1234"],
  CX: ["61", 9, 9, "412 345 678"],
  CY: ["357", 8, 8, "96 123456"],
  CZ: ["420", 9, 9, "601 123 456"],
  DE: ["49", 10, 11, "151 23456789"],
  DJ: ["253", 8, 8, "77 83 10 01"],
  DK: ["45", 8, 8, "20 12 34 56"],
  DM: ["1", 10, 10, "767 225 1234"],
  DO: ["1", 10, 10, "809 234 5678"],
  DZ: ["213", 9, 9, "551 23 45 67"],
  EC: ["593", 9, 9, "99 123 4567"],
  EE: ["372", 7, 8, "5123 4567"],
  EG: ["20", 10, 10, "100 123 4567"],
  ER: ["291", 7, 7, "7 123 456"],
  ES: ["34", 9, 9, "612 34 56 78"],
  ET: ["251", 9, 9, "91 123 4567"],
  FI: ["358", 7, 10, "41 2345678"],
  FJ: ["679", 7, 7, "701 2345"],
  FK: ["500", 5, 5, "51234"],
  FM: ["691", 7, 7, "350 1234"],
  FO: ["298", 6, 6, "211234"],
  FR: ["33", 9, 9, "6 12 34 56 78"],
  GA: ["241", 7, 8, "06 03 12 34"],
  GB: ["44", 10, 10, "7400 123456"],
  GD: ["1", 10, 10, "473 403 1234"],
  GE: ["995", 9, 9, "555 12 34 56"],
  GF: ["594", 9, 9, "694 20 12 34"],
  GG: ["44", 10, 10, "7781 123456"],
  GH: ["233", 9, 9, "24 123 4567"],
  GI: ["350", 8, 8, "57123456"],
  GL: ["299", 6, 6, "22 12 34"],
  GM: ["220", 7, 7, "301 2345"],
  GN: ["224", 8, 9, "601 12 34 56"],
  GP: ["590", 9, 9, "690 00 12 34"],
  GQ: ["240", 9, 9, "222 123 456"],
  GR: ["30", 10, 10, "691 234 5678"],
  GT: ["502", 8, 8, "5123 4567"],
  GU: ["1", 10, 10, "671 300 1234"],
  GW: ["245", 7, 9, "955 012 345"],
  GY: ["592", 7, 7, "609 1234"],
  HK: ["852", 8, 8, "5123 4567"],
  HN: ["504", 8, 8, "9123 4567"],
  HR: ["385", 8, 9, "91 234 5678"],
  HT: ["509", 8, 8, "34 10 1234"],
  HU: ["36", 9, 9, "20 123 4567"],
  ID: ["62", 9, 12, "812 3456 7890"],
  IE: ["353", 9, 9, "85 123 4567"],
  IL: ["972", 9, 9, "50 234 5678"],
  IM: ["44", 10, 10, "7624 123456"],
  IN: ["91", 10, 10, "98101 23456"],
  IQ: ["964", 10, 10, "791 234 5678"],
  IR: ["98", 10, 10, "912 345 6789"],
  IS: ["354", 7, 7, "611 1234"],
  IT: ["39", 9, 10, "312 345 6789"],
  JE: ["44", 10, 10, "7797 123456"],
  JM: ["1", 10, 10, "876 210 1234"],
  JO: ["962", 8, 9, "7 9012 3456"],
  JP: ["81", 10, 10, "90 1234 5678"],
  KE: ["254", 9, 9, "712 123456"],
  KG: ["996", 9, 9, "700 123 456"],
  KH: ["855", 8, 9, "91 234 567"],
  KI: ["686", 5, 8, "7200 1234"],
  KM: ["269", 7, 7, "321 23 45"],
  KN: ["1", 10, 10, "869 765 2917"],
  KP: ["850", 8, 10, "192 123 4567"],
  KR: ["82", 9, 10, "10 2000 0000"],
  KW: ["965", 8, 8, "5001 2345"],
  KY: ["1", 10, 10, "345 323 1234"],
  KZ: ["7", 10, 10, "771 000 9998"],
  LA: ["856", 8, 10, "20 23 123 456"],
  LB: ["961", 7, 8, "71 123 456"],
  LC: ["1", 10, 10, "758 284 5678"],
  LI: ["423", 7, 9, "660 234 567"],
  LK: ["94", 9, 9, "71 234 5678"],
  LR: ["231", 7, 9, "77 012 3456"],
  LS: ["266", 8, 8, "5012 3456"],
  LT: ["370", 8, 8, "612 34567"],
  LU: ["352", 6, 9, "628 123 456"],
  LV: ["371", 8, 8, "21 234 567"],
  LY: ["218", 9, 9, "91 234 5678"],
  MA: ["212", 9, 9, "650 123456"],
  MC: ["377", 8, 8, "6 12 34 56 78"],
  MD: ["373", 8, 8, "621 12 345"],
  ME: ["382", 8, 8, "67 622 901"],
  MF: ["590", 9, 9, "690 00 12 34"],
  MG: ["261", 9, 9, "32 12 345 67"],
  MH: ["692", 7, 7, "235 1234"],
  MK: ["389", 8, 8, "72 345 678"],
  ML: ["223", 8, 8, "65 01 23 45"],
  MM: ["95", 8, 10, "9 212 3456"],
  MN: ["976", 8, 8, "8812 3456"],
  MO: ["853", 8, 8, "6612 3456"],
  MP: ["1", 10, 10, "670 234 5678"],
  MQ: ["596", 9, 9, "696 20 12 34"],
  MR: ["222", 8, 8, "22 12 34 56"],
  MS: ["1", 10, 10, "664 492 3456"],
  MT: ["356", 8, 8, "9696 1234"],
  MU: ["230", 8, 8, "5251 2345"],
  MV: ["960", 7, 7, "771 2345"],
  MW: ["265", 9, 9, "991 23 45 67"],
  MX: ["52", 10, 10, "55 1234 5678"],
  MY: ["60", 9, 10, "12 345 6789"],
  MZ: ["258", 9, 9, "82 123 4567"],
  NA: ["264", 8, 9, "81 123 4567"],
  NC: ["687", 6, 6, "75 12 34"],
  NE: ["227", 8, 8, "93 12 34 56"],
  NF: ["672", 6, 6, "381234"],
  NG: ["234", 10, 10, "802 123 4567"],
  NI: ["505", 8, 8, "8123 4567"],
  NL: ["31", 9, 9, "6 12345678"],
  NO: ["47", 8, 8, "406 12 345"],
  NP: ["977", 10, 10, "984 1234567"],
  NR: ["674", 7, 7, "555 1234"],
  NU: ["683", 4, 7, "888 4012"],
  NZ: ["64", 8, 10, "21 123 4567"],
  OM: ["968", 8, 8, "9212 3456"],
  PA: ["507", 7, 8, "6123 4567"],
  PE: ["51", 9, 9, "912 345 678"],
  PF: ["689", 8, 8, "87 12 34 56"],
  PG: ["675", 7, 8, "7012 3456"],
  PH: ["63", 10, 10, "905 123 4567"],
  PK: ["92", 10, 10, "301 2345678"],
  PL: ["48", 9, 9, "512 345 678"],
  PM: ["508", 6, 6, "55 12 34"],
  PR: ["1", 10, 10, "787 234 5678"],
  PS: ["970", 9, 9, "599 123 456"],
  PT: ["351", 9, 9, "912 345 678"],
  PW: ["680", 7, 7, "620 1234"],
  PY: ["595", 9, 9, "961 456789"],
  QA: ["974", 8, 8, "3312 3456"],
  RE: ["262", 9, 9, "692 12 34 56"],
  RO: ["40", 9, 9, "712 034 567"],
  RS: ["381", 8, 9, "60 1234567"],
  RU: ["7", 10, 10, "912 345 67 89"],
  RW: ["250", 9, 9, "720 123 456"],
  SA: ["966", 9, 9, "51 234 5678"],
  SB: ["677", 7, 7, "74 21234"],
  SC: ["248", 7, 7, "2 510 123"],
  SD: ["249", 9, 9, "91 123 1234"],
  SE: ["46", 9, 9, "70 123 45 67"],
  SG: ["65", 8, 8, "8123 4567"],
  SH: ["290", 4, 5, "51234"],
  SI: ["386", 8, 8, "31 234 567"],
  SJ: ["47", 8, 8, "412 34 567"],
  SK: ["421", 9, 9, "912 123 456"],
  SL: ["232", 8, 8, "25 123456"],
  SM: ["378", 8, 10, "66 66 12 12"],
  SN: ["221", 9, 9, "70 123 45 67"],
  SO: ["252", 8, 9, "7 1123456"],
  SR: ["597", 6, 7, "741 2345"],
  SS: ["211", 9, 9, "977 123 456"],
  ST: ["239", 7, 7, "981 2345"],
  SV: ["503", 8, 8, "7012 3456"],
  SX: ["1", 10, 10, "721 520 5678"],
  SY: ["963", 9, 9, "944 567 890"],
  SZ: ["268", 8, 8, "7612 3456"],
  TC: ["1", 10, 10, "649 231 1234"],
  TD: ["235", 8, 8, "63 01 23 45"],
  TG: ["228", 8, 8, "90 11 23 45"],
  TH: ["66", 9, 9, "81 234 5678"],
  TJ: ["992", 9, 9, "917 12 3456"],
  TK: ["690", 4, 7, "7290"],
  TL: ["670", 7, 8, "7721 2345"],
  TM: ["993", 8, 8, "66 123456"],
  TN: ["216", 8, 8, "20 123 456"],
  TO: ["676", 5, 7, "771 5123"],
  TR: ["90", 10, 10, "501 234 56 78"],
  TT: ["1", 10, 10, "868 291 1234"],
  TV: ["688", 5, 7, "901234"],
  TW: ["886", 9, 9, "912 345 678"],
  TZ: ["255", 9, 9, "621 234 567"],
  UA: ["380", 9, 9, "50 123 4567"],
  UG: ["256", 9, 9, "712 345678"],
  US: ["1", 10, 10, "212 555 0198"],
  UY: ["598", 8, 8, "94 231 234"],
  UZ: ["998", 9, 9, "91 234 56 78"],
  VA: ["39", 9, 10, "06 69812345"],
  VC: ["1", 10, 10, "784 430 1234"],
  VE: ["58", 10, 10, "412 1234567"],
  VG: ["1", 10, 10, "284 300 1234"],
  VI: ["1", 10, 10, "340 642 1234"],
  VN: ["84", 9, 10, "91 234 56 78"],
  VU: ["678", 5, 7, "591 2345"],
  WF: ["681", 6, 6, "82 12 34"],
  WS: ["685", 5, 7, "721 2345"],
  YE: ["967", 9, 9, "712 345 678"],
  YT: ["262", 9, 9, "639 01 23 45"],
  ZA: ["27", 9, 9, "71 123 4567"],
  ZM: ["260", 9, 9, "95 5123456"],
  ZW: ["263", 9, 9, "71 234 5678"],
};

// Countries whose domestic national format traditionally prepends a single '0' trunk digit
const TRUNK_ZERO_ISO = new Set([
  "AE", "AF", "AL", "AR", "AT", "AU", "AZ", "BA", "BD", "BE", "BG", "BO", "BR", "BY",
  "CH", "CL", "CN", "CR", "CY", "CZ", "DE", "DJ", "DO", "DZ", "EC", "EE", "EG", "ET",
  "FI", "FR", "GB", "GE", "GG", "GH", "GI", "GR", "HR", "HU", "ID", "IE", "IL", "IM",
  "IN", "IQ", "IR", "IT", "JE", "JO", "JP", "KE", "KG", "KH", "KR", "KZ", "LA", "LB",
  "LK", "LT", "LU", "LV", "LY", "MA", "MD", "ME", "MG", "MK", "MM", "MN", "MR", "MW",
  "MY", "MZ", "NA", "NG", "NL", "NO", "NP", "NZ", "PE", "PH", "PK", "PT", "PY", "RO",
  "RS", "RU", "RW", "SA", "SD", "SE", "SI", "SK", "SL", "SN", "SO", "SR", "SS", "SY",
  "TH", "TJ", "TN", "TR", "TW", "TZ", "UA", "UG", "UY", "UZ", "VE", "VN", "ZA", "ZM", "ZW",
]);

const ISO_TO_NAME = new Map<string, string>();
const NAME_TO_ISO = new Map<string, string>();
for (const iso of DESTINATION_COUNTRIES) {
  const name = destinationCountryName(iso);
  ISO_TO_NAME.set(iso.toUpperCase(), name);
  NAME_TO_ISO.set(name.toLowerCase(), iso.toUpperCase());
}
// Common aliases
NAME_TO_ISO.set("usa", "US");
NAME_TO_ISO.set("united states of america", "US");
NAME_TO_ISO.set("uk", "GB");
NAME_TO_ISO.set("great britain", "GB");
NAME_TO_ISO.set("uae", "AE");
NAME_TO_ISO.set("south korea", "KR");
NAME_TO_ISO.set("russia", "RU");
NAME_TO_ISO.set("domestic", "CA");

export function resolveCountryIso(country?: string | null): string | null {
  const raw = (country || "").trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper) && DESTINATION_COUNTRIES.includes(upper)) return upper;
  return NAME_TO_ISO.get(raw.toLowerCase()) ?? null;
}

export function getPhoneFormatRule(country?: string | null): PhoneFormatRule | null {
  const iso = resolveCountryIso(country);
  if (!iso) return null;
  const spec = E164_BY_ISO[iso];
  const name = ISO_TO_NAME.get(iso) || country || iso;
  if (!spec) {
    return {
      iso,
      country: name,
      dialCode: "",
      minDigits: 7,
      maxDigits: 12,
      example: "+XX 123 456 789",
    };
  }
  const [dialCode, minDigits, maxDigits, example] = spec;
  return {
    iso,
    country: name,
    dialCode,
    minDigits,
    maxDigits,
    example: `+${dialCode} ${example}`,
  };
}

export function formatPhoneHint(country?: string | null): string {
  const rule = getPhoneFormatRule(country);
  if (!rule) return "Select country first (e.g. +1 416 555 0199)";
  const lenText =
    rule.minDigits === rule.maxDigits
      ? `${rule.minDigits} digits`
      : `${rule.minDigits}–${rule.maxDigits} digits`;
  if (!rule.dialCode) return `${rule.country}: ${lenText} (${rule.example})`;
  return `${rule.country} (+${rule.dialCode}): exactly ${lenText} after +${rule.dialCode}, e.g. ${rule.example}`;
}

export function validatePhoneForCountry(
  rawPhone: string,
  country?: string | null,
): { valid: true; normalized: string } | { valid: false; message: string } {
  const trimmed = (rawPhone || "").trim();
  if (!trimmed) {
    return { valid: false, message: "Phone number is required." };
  }
  if (!/^[0-9+\s().-]+$/.test(trimmed)) {
    return { valid: false, message: "Phone number contains invalid characters." };
  }
  // '+' may only appear at the very start
  if (trimmed.indexOf("+", 1) !== -1) {
    return { valid: false, message: "Enter '+' only at the start of an international phone number." };
  }

  const rule = getPhoneFormatRule(country);
  const digitsOnly = trimmed.replace(/\D/g, "");
  if (digitsOnly.length < 4 || digitsOnly.length > 15) {
    return {
      valid: false,
      message: rule
        ? `Invalid phone length for ${rule.country}. Expected ${formatPhoneHint(rule.country)}.`
        : "Phone number must be between 7 and 15 digits.",
    };
  }

  if (!rule) {
    // Fallback strict E.164 check when no specific country matched
    if (digitsOnly.length < 7 || digitsOnly.length > 15) {
      return { valid: false, message: "Enter a valid phone number (7 to 15 digits)." };
    }
    return { valid: true, normalized: trimmed.startsWith("+") ? `+${digitsOnly}` : digitsOnly };
  }

  const lenDesc =
    rule.minDigits === rule.maxDigits
      ? `${rule.minDigits} digits`
      : `${rule.minDigits} to ${rule.maxDigits} digits`;

  // Detect international prefix (+ or 00)
  const hasPlus = trimmed.startsWith("+");
  const hasDoubleZero = trimmed.startsWith("00");
  let nationalDigits = digitsOnly;

  if (hasPlus || hasDoubleZero) {
    const intlDigits = hasDoubleZero ? digitsOnly.slice(2) : digitsOnly;
    if (rule.dialCode) {
      if (!intlDigits.startsWith(rule.dialCode)) {
        return {
          valid: false,
          message: `${rule.country} phone numbers must begin with +${rule.dialCode} (example: ${rule.example}).`,
        };
      }
      nationalDigits = intlDigits.slice(rule.dialCode.length);
    } else {
      nationalDigits = intlDigits;
    }
  } else if (rule.dialCode && digitsOnly.startsWith(rule.dialCode) && digitsOnly.length >= rule.dialCode.length + rule.minDigits) {
    // User typed country code without leading '+'
    nationalDigits = digitsOnly.slice(rule.dialCode.length);
  }

  // Handle single national trunk '0' when country uses trunk '0'
  if (
    TRUNK_ZERO_ISO.has(rule.iso) &&
    nationalDigits.startsWith("0") &&
    nationalDigits.length === rule.maxDigits + 1
  ) {
    nationalDigits = nationalDigits.slice(1);
  } else if (
    TRUNK_ZERO_ISO.has(rule.iso) &&
    !hasPlus &&
    !hasDoubleZero &&
    nationalDigits.startsWith("0") &&
    nationalDigits.length >= rule.minDigits + 1 &&
    nationalDigits.length <= rule.maxDigits + 1
  ) {
    nationalDigits = nationalDigits.slice(1);
  }

  // Guard against dummy repeated digits like 0000000000
  if (/^(\d)\1+$/.test(nationalDigits)) {
    return {
      valid: false,
      message: `Enter a real ${rule.country} phone number (example: ${rule.example}).`,
    };
  }

  if (nationalDigits.length < rule.minDigits) {
    return {
      valid: false,
      message: `Too short for ${rule.country}. Enter ${lenDesc} after +${rule.dialCode} (got ${nationalDigits.length}; example: ${rule.example}).`,
    };
  }
  if (nationalDigits.length > rule.maxDigits) {
    return {
      valid: false,
      message: `Too long for ${rule.country}. Enter ${lenDesc} after +${rule.dialCode} (got ${nationalDigits.length}; example: ${rule.example}).`,
    };
  }

  // Additional country-specific NANP checks (area code & exchange cannot start with 0 or 1)
  if (rule.dialCode === "1" && nationalDigits.length === 10) {
    if (nationalDigits[0] === "0" || nationalDigits[0] === "1") {
      return {
        valid: false,
        message: `${rule.country} area code cannot start with 0 or 1 (example: ${rule.example}).`,
      };
    }
  }

  const normalized = rule.dialCode ? `+${rule.dialCode}${nationalDigits}` : nationalDigits;
  return { valid: true, normalized };
}

/** Generate a realistic numeric-only 12-digit private bank account number (e.g. 4018XXXXXXXX). */
export function generateNumericAccountNumber(): string {
  const prefix = "4018";
  let suffix = "";
  const cryptoObj = typeof globalThis !== "undefined" ? (globalThis as any).crypto : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const buf = new Uint32Array(2);
    cryptoObj.getRandomValues(buf);
    const n = (BigInt(buf[0]) * BigInt(4294967296) + BigInt(buf[1])) % BigInt(100000000);
    suffix = n.toString().padStart(8, "0");
  } else {
    suffix = Math.floor(Math.random() * 100_000_000).toString().padStart(8, "0");
  }
  return `${prefix}${suffix}`;
}

export function isNumericAccountNumber(value: string | null | undefined): boolean {
  return typeof value === "string" && /^\d{10,16}$/.test(value.trim());
}

/** ISO 7064 Mod-97 checksum validation for IBANs */
export function validateIban(rawIban: string, expectedIso?: string | null): { valid: true; normalized: string } | { valid: false; message: string } {
  const cleaned = rawIban.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(cleaned)) {
    return { valid: false, message: "Enter a valid IBAN starting with a 2-letter country code and 2 check digits." };
  }
  const countryCode = cleaned.slice(0, 2);
  const expectedLength = IBAN_COUNTRY_LENGTHS[countryCode];
  if (!expectedLength) {
    return { valid: false, message: `Unsupported IBAN country prefix "${countryCode}".` };
  }
  if (expectedIso) {
    const normExpected = expectedIso.toUpperCase();
    const aliases = IBAN_PREFIX_ALIASES[normExpected] || [];
    if (countryCode !== normExpected && !aliases.includes(countryCode) && IBAN_COUNTRY_LENGTHS[normExpected]) {
      return {
        valid: false,
        message: `IBAN country prefix "${countryCode}" does not match selected country (${normExpected}).`,
      };
    }
  }
  if (cleaned.length !== expectedLength) {
    return {
      valid: false,
      message: `${countryCode} IBANs must be exactly ${expectedLength} characters (got ${cleaned.length}).`,
    };
  }

  // Move first 4 chars to end and compute mod 97 iteratively
  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    const expanded = code >= 65 && code <= 90 ? String(code - 55) : rearranged[i];
    for (let j = 0; j < expanded.length; j++) {
      remainder = (remainder * 10 + Number(expanded[j])) % 97;
    }
  }
  if (remainder !== 1) {
    return { valid: false, message: "IBAN check digits failed MOD-97 verification. Check for typos." };
  }
  return { valid: true, normalized: cleaned };
}

/** ISO 9362 SWIFT/BIC code validation */
export function validateSwiftBic(rawBic: string, expectedIso?: string | null): { valid: true; normalized: string } | { valid: false; message: string } {
  const cleaned = rawBic.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(cleaned)) {
    return {
      valid: false,
      message: "SWIFT/BIC must be 8 or 11 characters (4 bank letters + 2 country letters + 2 location chars + optional 3 branch chars, e.g. BARCGB22).",
    };
  }
  const bicCountry = cleaned.slice(4, 6);
  if (!DESTINATION_COUNTRIES.includes(bicCountry)) {
    return { valid: false, message: `SWIFT/BIC country code "${bicCountry}" is not a recognized ISO country.` };
  }
  if (expectedIso) {
    const normExpected = expectedIso.toUpperCase();
    const aliases = IBAN_PREFIX_ALIASES[normExpected] || [];
    if (bicCountry !== normExpected && !aliases.includes(bicCountry)) {
      return {
        valid: false,
        message: `SWIFT/BIC country code "${bicCountry}" does not match selected destination country (${normExpected}).`,
      };
    }
  }
  return { valid: true, normalized: cleaned };
}

/** US 9-digit ABA routing transit number with official Mod-10 checksum */
export function validateAbaRouting(raw: string): { valid: true; normalized: string } | { valid: false; message: string } {
  const digits = raw.replace(/[\s-]/g, "");
  if (!/^\d{9}$/.test(digits)) {
    return { valid: false, message: "US ABA routing numbers must be exactly 9 digits." };
  }
  const d = digits.split("").map(Number);
  const checksum = (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10;
  if (checksum !== 0) {
    return { valid: false, message: "US ABA routing number failed checksum verification." };
  }
  return { valid: true, normalized: digits };
}

const PLACEHOLDER_WORDS = new Set([
  "test",
  "testing",
  "asdf",
  "asdfg",
  "qwert",
  "qwerty",
  "zxcvb",
  "1234",
  "12345",
  "123456",
  "none",
  "n/a",
  "na",
  "null",
  "undefined",
  "unknown",
  "sample",
  "fake",
  "dummy",
  "placeholder",
  "user",
  "client",
  "person",
  "someone",
  "nobody",
  "xxx",
  "xxxx",
]);

export function isPlaceholderText(raw: string): boolean {
  const clean = (raw || "").trim().toLowerCase().replace(/[^a-z0-9/]/g, "");
  if (!clean) return true;
  if (PLACEHOLDER_WORDS.has(clean)) return true;
  if (/^(.)\1{2,}$/.test(clean)) return true;
  return false;
}

export function validatePersonName(
  raw: string,
  opts?: { requireFullName?: boolean; label?: string },
): { valid: true; normalized: string } | { valid: false; message: string } {
  const label = opts?.label || "Full legal name";
  const normalized = (raw || "").trim().replace(/\s+/g, " ");
  if (normalized.length < 2 || normalized.length > 120) {
    return { valid: false, message: `${label} must be between 2 and 120 characters.` };
  }
  if (/\d/.test(normalized)) {
    return { valid: false, message: `${label} cannot contain numbers.` };
  }
  if (!/^[\p{L}\s'.-]+$/u.test(normalized)) {
    return { valid: false, message: `${label} may only contain letters, spaces, hyphens (-), apostrophes ('), or periods (.).` };
  }
  const lettersOnly = normalized.replace(/[^\p{L}]/gu, "");
  if (lettersOnly.length < 2) {
    return { valid: false, message: `${label} must contain real alphabetical letters.` };
  }
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.some((t) => isPlaceholderText(t))) {
    return { valid: false, message: `Enter a real ${label.toLowerCase()} (placeholder words are not permitted).` };
  }
  if (opts?.requireFullName) {
    if (tokens.length < 2) {
      return { valid: false, message: `Enter both first and last name for ${label.toLowerCase()}.` };
    }
    if (tokens.every((t) => t.replace(/[^\p{L}]/gu, "").length < 2)) {
      return { valid: false, message: `Enter a complete first and last name for ${label.toLowerCase()}.` };
    }
  }
  return { valid: true, normalized };
}

export function validateEntityName(
  raw: string,
  label = "Business / Institution name",
): { valid: true; normalized: string } | { valid: false; message: string } {
  const normalized = (raw || "").trim().replace(/\s+/g, " ");
  if (normalized.length < 2 || normalized.length > 140) {
    return { valid: false, message: `${label} must be between 2 and 140 characters.` };
  }
  if (!/^[\p{L}0-9\s&.,'()\-/]+$/u.test(normalized)) {
    return { valid: false, message: `${label} contains unsupported symbols.` };
  }
  const lettersCount = (normalized.match(/\p{L}/gu) || []).length;
  if (lettersCount < 2) {
    return { valid: false, message: `${label} must contain real letters, not only numbers or punctuation.` };
  }
  if (isPlaceholderText(normalized)) {
    return { valid: false, message: `Enter a real ${label.toLowerCase()}.` };
  }
  return { valid: true, normalized };
}

export function validateStrictEmail(
  raw: string,
): { valid: true; normalized: string } | { valid: false; message: string } {
  const normalized = (raw || "").trim().toLowerCase();
  if (!normalized || normalized.length > 254) {
    return { valid: false, message: "Enter a valid email address." };
  }
  if (/\s/.test(normalized)) {
    return { valid: false, message: "Email address cannot contain spaces." };
  }
  const parts = normalized.split("@");
  if (parts.length !== 2) {
    return { valid: false, message: "Enter a valid email address (e.g. name@domain.com)." };
  }
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return { valid: false, message: "Email username portion is invalid." };
  }
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)) {
    return { valid: false, message: "Email username contains unsupported characters." };
  }
  if (!domain || !domain.includes(".") || domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return { valid: false, message: "Email domain must include a valid domain and extension (e.g. .com, .co.uk)." };
  }
  const labels = domain.split(".");
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) {
    return { valid: false, message: "Email domain must end with a valid extension (at least 2 letters)." };
  }
  if (labels.some((l) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) {
    return { valid: false, message: "Email domain format is invalid." };
  }
  return { valid: true, normalized };
}

export function validateCityName(
  raw: string,
  label = "City",
): { valid: true; normalized: string } | { valid: false; message: string } {
  const normalized = (raw || "").trim().replace(/\s+/g, " ");
  if (normalized.length < 2 || normalized.length > 80) {
    return { valid: false, message: `${label} must be between 2 and 80 characters.` };
  }
  if (/\d/.test(normalized)) {
    return { valid: false, message: `${label} name cannot contain numbers.` };
  }
  if (!/^[\p{L}\s'.-]+$/u.test(normalized)) {
    return { valid: false, message: `${label} contains invalid characters.` };
  }
  if ((normalized.match(/\p{L}/gu) || []).length < 2 || isPlaceholderText(normalized)) {
    return { valid: false, message: `Enter a real ${label.toLowerCase()} name.` };
  }
  return { valid: true, normalized };
}

export function validateStreetAddress(
  raw: string,
  opts?: { rejectPoBox?: boolean; label?: string },
): { valid: true; normalized: string } | { valid: false; message: string } {
  const label = opts?.label || "Street address";
  const normalized = (raw || "").trim().replace(/\s+/g, " ");
  if (normalized.length < 4 || normalized.length > 140) {
    return { valid: false, message: `${label} must be between 4 and 140 characters.` };
  }
  if ((normalized.match(/\p{L}/gu) || []).length < 2) {
    return { valid: false, message: `${label} must include street name letters, not just numbers.` };
  }
  if (isPlaceholderText(normalized)) {
    return { valid: false, message: `Enter a real physical ${label.toLowerCase()}.` };
  }
  if (opts?.rejectPoBox !== false) {
    if (/\b(p\.?\s*o\.?\s*box|post\s*office\s*box|postal\s*box|pmb\s*\d+)\b/i.test(normalized)) {
      return { valid: false, message: `${label} must be a physical residential or business street address (P.O. Boxes are not permitted for banking compliance).` };
    }
  }
  return { valid: true, normalized };
}

const POSTAL_RULES_BY_ISO: Record<string, { regex: RegExp; hint: string }> = {
  US: { regex: /^\d{5}(-\d{4})?$/, hint: "5-digit ZIP or ZIP+4 (e.g. 10001 or 10001-1234)" },
  CA: { regex: /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d$/i, hint: "Canadian postal code (e.g. M5V 2T6)" },
  GB: { regex: /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i, hint: "UK postcode (e.g. EC2N 2DB)" },
  CH: { regex: /^\d{4}$/, hint: "4-digit Swiss postal code (e.g. 8001)" },
  DE: { regex: /^\d{5}$/, hint: "5-digit German PLZ (e.g. 60311)" },
  FR: { regex: /^\d{5}$/, hint: "5-digit French postal code (e.g. 75008)" },
  ES: { regex: /^\d{5}$/, hint: "5-digit Spanish postal code (e.g. 28001)" },
  IT: { regex: /^\d{5}$/, hint: "5-digit Italian CAP (e.g. 20121)" },
  AU: { regex: /^\d{4}$/, hint: "4-digit Australian postcode (e.g. 2000)" },
  NL: { regex: /^\d{4}\s?[A-Z]{2}$/i, hint: "Dutch postcode (e.g. 1012 AB)" },
  SG: { regex: /^\d{6}$/, hint: "6-digit Singapore postal code (e.g. 018956)" },
  JP: { regex: /^\d{3}-?\d{4}$/, hint: "Japanese postal code (e.g. 100-0001)" },
  IN: { regex: /^\d{6}$/, hint: "6-digit PIN code (e.g. 400001)" },
  MX: { regex: /^\d{5}$/, hint: "5-digit Mexican postal code (e.g. 06600)" },
  BR: { regex: /^\d{5}-?\d{3}$/, hint: "Brazilian CEP (e.g. 01310-100)" },
};

export function getPostalHint(country?: string | null): string {
  const iso = resolveCountryIso(country);
  if (iso && POSTAL_RULES_BY_ISO[iso]) {
    return POSTAL_RULES_BY_ISO[iso].hint;
  }
  return "Postal / ZIP code (3–12 letters or digits)";
}

export function validatePostalCodeForCountry(
  raw: string,
  country?: string | null,
): { valid: true; normalized: string } | { valid: false; message: string } {
  const normalized = (raw || "").trim().replace(/\s+/g, " ").toUpperCase();
  if (!normalized) {
    return { valid: false, message: "Postal / ZIP code is required." };
  }
  if (isPlaceholderText(normalized)) {
    return { valid: false, message: "Enter a real postal or ZIP code." };
  }
  const iso = resolveCountryIso(country);
  if (iso && POSTAL_RULES_BY_ISO[iso]) {
    const rule = POSTAL_RULES_BY_ISO[iso];
    if (!rule.regex.test(normalized)) {
      return { valid: false, message: `Invalid postal code for ${iso}. Expected ${rule.hint}.` };
    }
    return { valid: true, normalized };
  }
  if (!/^[A-Z0-9][A-Z0-9\s-]{1,10}[A-Z0-9]$/i.test(normalized) || normalized.length > 12) {
    return { valid: false, message: "Enter a valid postal / ZIP code (3 to 12 alphanumeric characters)." };
  }
  return { valid: true, normalized };
}

export function validateDateOfBirthAdult(
  raw: string,
  opts?: { minAge?: number; maxAge?: number },
): { valid: true; normalized: string } | { valid: false; message: string } {
  const minAge = opts?.minAge ?? 18;
  const maxAge = opts?.maxAge ?? 110;
  const trimmed = (raw || "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    return { valid: false, message: "Enter date of birth in YYYY-MM-DD format." };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return { valid: false, message: "Date of birth is not a valid calendar date." };
  }
  const now = new Date();
  let age = now.getUTCFullYear() - year;
  const mDiff = now.getUTCMonth() + 1 - month;
  if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < day)) {
    age -= 1;
  }
  if (age < minAge) {
    return { valid: false, message: `Account holder must be at least ${minAge} years old.` };
  }
  if (age > maxAge) {
    return { valid: false, message: "Enter a realistic date of birth." };
  }
  return { valid: true, normalized: trimmed };
}

function stripBankingDecorations(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:(?:CA|US|AU|HK|NZ|SG)?\$|€|£|¥|(?:CAD|USD|EUR|GBP|CHF|AUD|JPY)\b)\s*/i, "")
    .replace(/[\s_\u00A0]/g, "");
}

function normalizeDecimalCandidate(raw: string | number, opts?: { allowTrailingDot?: boolean }): string | null {
  const initial = typeof raw === "number" ? (Number.isFinite(raw) ? String(raw) : "") : stripBankingDecorations(raw || "");
  if (!initial) return null;

  let candidate = initial;
  if (opts?.allowTrailingDot && candidate.endsWith(".") && candidate.indexOf(".") === candidate.length - 1) {
    candidate = candidate.slice(0, -1);
  }

  const dotCount = (candidate.match(/\./g) || []).length;
  if (dotCount > 1) return null;

  if (dotCount === 1) {
    const [intRaw, fracRaw] = candidate.split(".");
    if (fracRaw.includes(",")) return null;
    if (intRaw.includes(",")) {
      if (intRaw.startsWith(",") || intRaw.endsWith(",") || intRaw.includes(",,")) return null;
    }
    const cleanInt = intRaw.replace(/,/g, "");
    const combined = `${cleanInt}.${fracRaw}`;
    if (!/^(?:\d+\.\d{1,2}|\.\d{1,2})$/.test(combined)) return null;
    const normalizedInt = (cleanInt.replace(/^0+(?=\d)/, "") || "0");
    return `${normalizedInt}.${fracRaw.padEnd(2, "0")}`;
  }

  if (candidate.includes(",")) {
    if (!/^\d{1,3}(?:,\d{3})+$/.test(candidate)) return null;
  } else if (!/^\d+$/.test(candidate)) {
    return null;
  }

  const normalizedInt = candidate.replace(/,/g, "").replace(/^0+(?=\d)/, "") || "0";
  return `${normalizedInt}.00`;
}

export function formatBankingAmount(canonicalOrNumber: string | number): string {
  const canonical = normalizeDecimalCandidate(canonicalOrNumber);
  if (!canonical) return "";
  const [intPart, fracPart] = canonical.split(".");
  return `${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fracPart}`;
}

export function formatBankingAmountOnBlur(
  raw: string,
  opts?: { min?: number; max?: number },
): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const canonical = normalizeDecimalCandidate(trimmed, { allowTrailingDot: true });
  if (!canonical) return trimmed;
  const value = Number(canonical);
  const min = opts?.min ?? 0.01;
  const max = opts?.max ?? 1_000_000_000;
  if (!Number.isFinite(value) || value < min || value > max) {
    return trimmed;
  }
  return formatBankingAmount(canonical);
}

export function validatePositiveAmount(
  raw: string | number,
  opts?: { min?: number; max?: number; label?: string },
): { valid: true; value: number; canonical: string; formatted: string } | { valid: false; message: string } {
  const label = opts?.label || "Amount";
  const min = opts?.min ?? 0.01;
  const max = opts?.max ?? 1_000_000_000;
  const rawStr = typeof raw === "number" ? String(raw) : (raw || "").trim();
  if (!rawStr) return { valid: false, message: `${label} is required.` };
  const canonical = normalizeDecimalCandidate(rawStr);
  if (!canonical) {
    return { valid: false, message: `${label} must be a positive number with up to 2 decimal places (e.g. 1,200.00).` };
  }
  const value = Number(canonical);
  if (!Number.isFinite(value) || value < min) {
    return { valid: false, message: `${label} must be at least ${min.toFixed(2)}.` };
  }
  if (value > max) {
    return { valid: false, message: `${label} exceeds the maximum allowed limit.` };
  }
  return { valid: true, value, canonical, formatted: formatBankingAmount(canonical) };
}

export function validateLast4Digits(raw: string): { valid: true; normalized: string } | { valid: false; message: string } {
  const clean = (raw || "").replace(/\D/g, "");
  if (!/^\d{4}$/.test(clean)) {
    return { valid: false, message: "Card last 4 digits must be exactly 4 numeric digits." };
  }
  return { valid: true, normalized: clean };
}

export function validateCardExpiry(raw: string): { valid: true; normalized: string } | { valid: false; message: string } {
  const trimmed = (raw || "").trim();
  const match = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(trimmed);
  if (!match) {
    return { valid: false, message: "Expiry must use MM/YY format (e.g. 08/29)." };
  }
  const month = Number(match[1]);
  const year = 2000 + Number(match[2]);
  const now = new Date();
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  if (year < curYear || (year === curYear && month < curMonth)) {
    return { valid: false, message: "Card expiry date cannot be in the past." };
  }
  if (year > curYear + 15) {
    return { valid: false, message: "Card expiry year is too far in the future." };
  }
  return { valid: true, normalized: trimmed };
}

export type BeneficiaryValidationInput = {
  scope?: "domestic" | "international";
  type?: "individual" | "business" | string | null;
  name: string;
  bankName: string;
  accountNumber: string;
  routingNumber: string;
  country?: string | null;
  currency?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  stateProvince?: string | null;
  postalCode?: string | null;
  businessRegistrationId?: string | null;
  contactPerson?: string | null;
  requireAddress?: boolean;
};

export function getBeneficiaryFieldHints(
  scope: "domestic" | "international",
  country?: string | null,
  currency?: string | null,
): {
  accountLabel: string;
  accountPlaceholder: string;
  accountHint: string;
  routingLabel: string;
  routingPlaceholder: string;
  routingHint: string;
  postalHint: string;
} {
  const iso = scope === "international" ? resolveCountryIso(country) : null;
  const inferredDomesticIso =
    (currency || "CAD").toUpperCase() === "USD"
      ? "US"
      : (currency || "CAD").toUpperCase() === "GBP"
        ? "GB"
        : (currency || "CAD").toUpperCase() === "CHF"
          ? "CH"
          : (currency || "CAD").toUpperCase() === "AUD"
            ? "AU"
            : "CA";
  const postalHint = getPostalHint(scope === "international" ? iso : inferredDomesticIso);

  if (scope === "international") {
    const ibanLen = iso ? IBAN_COUNTRY_LENGTHS[iso] : undefined;
    const isGb = iso === "GB";
    return {
      accountLabel: ibanLen ? `IBAN (${iso} · ${ibanLen} chars)` : iso === "MX" ? "CLABE (18 digits)" : "Account Number / IBAN",
      accountPlaceholder: ibanLen
        ? `${iso}00... (${ibanLen} characters)`
        : iso === "US"
          ? "8–17 numeric digits"
          : iso === "CA"
            ? "7–12 numeric digits"
            : iso === "MX"
              ? "18-digit CLABE"
              : "Account digits (6–20 digits)",
      accountHint: ibanLen
        ? `Requires a valid ${iso} IBAN (${ibanLen} alphanumeric characters, MOD-97 verified).`
        : isGb
          ? "22-character GB IBAN required for international SWIFT."
          : iso === "US"
            ? "Numeric checking/savings account number (4–17 digits)."
            : iso === "CA"
              ? "Numeric Canadian account number (7–12 digits)."
              : iso === "MX"
                ? "18-digit numeric CLABE."
                : "Numeric account number (5–20 digits) or valid IBAN.",
      routingLabel: "SWIFT / BIC Code",
      routingPlaceholder: iso ? `e.g. BANK${iso}XX` : "e.g. BARCGB22",
      routingHint: `8 or 11 character ISO 9362 SWIFT/BIC${iso ? ` with country code ${iso}` : ""}.`,
      postalHint,
    };
  }

  const cur = (currency || "CAD").toUpperCase();
  if (cur === "USD") {
    return {
      accountLabel: "US Account Number",
      accountPlaceholder: "4 to 17 digits",
      accountHint: "Numeric US checking or brokerage account (4–17 digits).",
      routingLabel: "ABA Routing Number",
      routingPlaceholder: "9-digit ABA (e.g. 021000021)",
      routingHint: "Exact 9-digit US ABA routing transit number (checksum verified).",
      postalHint,
    };
  }
  if (cur === "GBP") {
    return {
      accountLabel: "UK Account Number (or GB IBAN)",
      accountPlaceholder: "8 digits (e.g. 12345678)",
      accountHint: "Standard 8-digit UK account number or 22-character GB IBAN.",
      routingLabel: "UK Sort Code",
      routingPlaceholder: "6 digits (e.g. 20-00-00)",
      routingHint: "6-digit UK sort code (e.g. 20-00-00 or 200000).",
      postalHint,
    };
  }
  if (cur === "EUR" || cur === "CHF") {
    return {
      accountLabel: "IBAN",
      accountPlaceholder: cur === "CHF" ? "CH93 0076 2011 6238 5295 7" : "DE89 3704 0044 0532 0130 00",
      accountHint: "Valid IBAN (MOD-97 checksum verified).",
      routingLabel: "SWIFT / BIC",
      routingPlaceholder: cur === "CHF" ? "e.g. UBSWCHZH80A" : "e.g. DEUTDEFF",
      routingHint: "8 or 11 character SWIFT/BIC code.",
      postalHint,
    };
  }
  if (cur === "AUD") {
    return {
      accountLabel: "Australian Account Number",
      accountPlaceholder: "6 to 10 digits",
      accountHint: "Numeric Australian bank account (6–10 digits).",
      routingLabel: "BSB Code",
      routingPlaceholder: "6 digits (e.g. 062-000)",
      routingHint: "6-digit Australian BSB number.",
      postalHint,
    };
  }
  // Default CAD / domestic
  return {
    accountLabel: "Account Number",
    accountPlaceholder: cur === "CAD" ? "7 to 12 digits" : "5 to 20 digits",
    accountHint: cur === "CAD" ? "Canadian bank account number (7–12 numeric digits)." : "Numeric bank account number (5–20 digits).",
    routingLabel: cur === "CAD" ? "Transit + Institution No." : "Routing / Transit Number",
    routingPlaceholder: cur === "CAD" ? "8 or 9 digits (e.g. 00001003)" : "6 to 11 digits or SWIFT/BIC",
    routingHint: cur === "CAD" ? "5-digit transit + 3-digit institution (8 digits) or 9-digit MICR routing." : "Numeric routing/transit code or 8/11-char SWIFT/BIC.",
    postalHint,
  };
}

export type ValidatedBeneficiaryAddress = {
  addressLine1: string;
  addressLine2: string;
  city: string;
  stateProvince: string;
  postalCode: string;
  businessRegistrationId: string;
  contactPerson: string;
};

export function validateBeneficiaryDetails(
  input: BeneficiaryValidationInput,
):
  | { valid: true; accountNumber: string; routingNumber: string; address: ValidatedBeneficiaryAddress }
  | { valid: false; field: string; message: string } {
  const isBusiness = (input.type || "individual").toLowerCase() === "business";
  const nameCheck = isBusiness
    ? validateEntityName(input.name || "", "Business legal name")
    : validatePersonName(input.name || "", { requireFullName: true, label: "Beneficiary legal name" });
  if (!nameCheck.valid) {
    return { valid: false, field: "name", message: nameCheck.message };
  }

  const bankCheck = validateEntityName(input.bankName || "", "Receiving bank name");
  if (!bankCheck.valid) {
    return { valid: false, field: "bankName", message: bankCheck.message };
  }

  const rawAccount = (input.accountNumber || "").trim();
  const rawRouting = (input.routingNumber || "").trim();
  const isInternational =
    input.scope === "international" ||
    Boolean(input.country && input.country.trim() && input.country.trim().toLowerCase() !== "domestic");

  const iso = isInternational ? resolveCountryIso(input.country) : null;
  if (isInternational && !iso) {
    return { valid: false, field: "country", message: "Select a valid destination country for an international beneficiary." };
  }

  // ISO 20022 / FATF Travel Rule physical address validation
  const requireAddress = input.requireAddress !== false;
  let validatedAddress: ValidatedBeneficiaryAddress = {
    addressLine1: (input.addressLine1 || "").trim(),
    addressLine2: (input.addressLine2 || "").trim(),
    city: (input.city || "").trim(),
    stateProvince: (input.stateProvince || "").trim(),
    postalCode: (input.postalCode || "").trim(),
    businessRegistrationId: (input.businessRegistrationId || "").trim(),
    contactPerson: (input.contactPerson || "").trim(),
  };

  if (requireAddress || validatedAddress.addressLine1 || validatedAddress.city || validatedAddress.postalCode) {
    const streetCheck = validateStreetAddress(validatedAddress.addressLine1, {
      rejectPoBox: true,
      label: isBusiness ? "Registered business street address" : "Residential street address",
    });
    if (!streetCheck.valid) {
      return { valid: false, field: "addressLine1", message: streetCheck.message };
    }
    const cityCheck = validateCityName(validatedAddress.city, "Beneficiary city");
    if (!cityCheck.valid) {
      return { valid: false, field: "city", message: cityCheck.message };
    }
    if (validatedAddress.stateProvince) {
      if (/^\d+$/.test(validatedAddress.stateProvince) || isPlaceholderText(validatedAddress.stateProvince)) {
        return { valid: false, field: "stateProvince", message: "Enter a valid state, province, or region." };
      }
    }
    const addressCountry =
      iso ||
      resolveCountryIso(input.country && input.country.toLowerCase() !== "domestic" ? input.country : undefined) ||
      ((input.currency || "CAD").toUpperCase() === "USD"
        ? "US"
        : (input.currency || "CAD").toUpperCase() === "GBP"
          ? "GB"
          : (input.currency || "CAD").toUpperCase() === "CHF"
            ? "CH"
            : (input.currency || "CAD").toUpperCase() === "AUD"
              ? "AU"
              : (input.currency || "CAD").toUpperCase() === "CAD"
                ? "CA"
                : null);

    const postalCheck = validatePostalCodeForCountry(validatedAddress.postalCode, addressCountry);
    if (!postalCheck.valid) {
      return { valid: false, field: "postalCode", message: postalCheck.message };
    }

    if (isBusiness && validatedAddress.contactPerson) {
      const contactCheck = validatePersonName(validatedAddress.contactPerson, {
        label: "Business contact person",
      });
      if (!contactCheck.valid) {
        return { valid: false, field: "contactPerson", message: contactCheck.message };
      }
      validatedAddress.contactPerson = contactCheck.normalized;
    }

    if (isBusiness && validatedAddress.businessRegistrationId) {
      if (!/^[A-Za-z0-9\-/.\s]{3,40}$/.test(validatedAddress.businessRegistrationId)) {
        return { valid: false, field: "businessRegistrationId", message: "Enter a valid company registration or tax ID (3–40 characters)." };
      }
    }

    validatedAddress = {
      ...validatedAddress,
      addressLine1: streetCheck.normalized,
      city: cityCheck.normalized,
      postalCode: postalCheck.normalized,
    };
  }

  if (isInternational && iso) {
    // 1. Validate SWIFT / BIC
    const swiftRes = validateSwiftBic(rawRouting, iso);
    if (!swiftRes.valid) {
      return { valid: false, field: "routingNumber", message: swiftRes.message };
    }

    // 2. Validate IBAN or country-specific account format
    const ibanLen = IBAN_COUNTRY_LENGTHS[iso] || (IBAN_PREFIX_ALIASES[iso]?.[0] ? IBAN_COUNTRY_LENGTHS[IBAN_PREFIX_ALIASES[iso][0]] : undefined);
    const cleanedAcct = rawAccount.replace(/[\s-]/g, "").toUpperCase();
    if (ibanLen) {
      const ibanRes = validateIban(cleanedAcct, iso);
      if (!ibanRes.valid) {
        return { valid: false, field: "accountNumber", message: ibanRes.message };
      }
      return { valid: true, accountNumber: ibanRes.normalized, routingNumber: swiftRes.normalized, address: validatedAddress };
    }

    if (iso === "US") {
      if (!/^\d{4,17}$/.test(cleanedAcct)) {
        return { valid: false, field: "accountNumber", message: "US receiving accounts must be 4 to 17 numeric digits." };
      }
    } else if (iso === "CA") {
      if (!/^\d{7,12}$/.test(cleanedAcct)) {
        return { valid: false, field: "accountNumber", message: "Canadian receiving accounts must be 7 to 12 numeric digits." };
      }
    } else if (iso === "AU") {
      if (!/^\d{6,10}$/.test(cleanedAcct)) {
        return { valid: false, field: "accountNumber", message: "Australian receiving accounts must be 6 to 10 numeric digits." };
      }
    } else if (iso === "MX") {
      if (!/^\d{18}$/.test(cleanedAcct)) {
        return { valid: false, field: "accountNumber", message: "Mexican CLABE account numbers must be exactly 18 digits." };
      }
    } else if (iso === "JP") {
      if (!/^\d{7,8}$/.test(cleanedAcct)) {
        return { valid: false, field: "accountNumber", message: "Japanese bank accounts must be 7 or 8 numeric digits." };
      }
    } else {
      // Non-IBAN countries: either valid IBAN or strictly numeric 5-20 digit account
      if (/^[A-Z]{2}\d{2}/.test(cleanedAcct)) {
        const ibanRes = validateIban(cleanedAcct, iso);
        if (!ibanRes.valid) return { valid: false, field: "accountNumber", message: ibanRes.message };
      } else if (!/^\d{5,20}$/.test(cleanedAcct)) {
        return { valid: false, field: "accountNumber", message: "Enter a valid numeric account number (5 to 20 digits) or IBAN." };
      }
    }

    return { valid: true, accountNumber: cleanedAcct, routingNumber: swiftRes.normalized, address: validatedAddress };
  }

  // Domestic validation based on currency
  const cur = (input.currency || "CAD").toUpperCase();
  const cleanAcct = rawAccount.replace(/[\s-]/g, "").toUpperCase();
  const cleanRoute = rawRouting.replace(/[\s-]/g, "").toUpperCase();

  if (cur === "USD") {
    const aba = validateAbaRouting(cleanRoute);
    if (!aba.valid) return { valid: false, field: "routingNumber", message: aba.message };
    if (!/^\d{4,17}$/.test(cleanAcct)) {
      return { valid: false, field: "accountNumber", message: "US bank account numbers must be 4 to 17 numeric digits." };
    }
    return { valid: true, accountNumber: cleanAcct, routingNumber: aba.normalized, address: validatedAddress };
  }

  if (cur === "GBP") {
    if (!/^\d{6}$/.test(cleanRoute)) {
      return { valid: false, field: "routingNumber", message: "UK sort codes must be exactly 6 digits (e.g. 20-00-00)." };
    }
    if (/^GB\d{2}/.test(cleanAcct)) {
      const ibanRes = validateIban(cleanAcct, "GB");
      if (!ibanRes.valid) return { valid: false, field: "accountNumber", message: ibanRes.message };
    } else if (!/^\d{8}$/.test(cleanAcct)) {
      return { valid: false, field: "accountNumber", message: "UK bank account numbers must be exactly 8 numeric digits." };
    }
    return { valid: true, accountNumber: cleanAcct, routingNumber: cleanRoute, address: validatedAddress };
  }

  if (cur === "EUR" || cur === "CHF") {
    const ibanRes = validateIban(cleanAcct, cur === "CHF" ? "CH" : undefined);
    if (!ibanRes.valid) return { valid: false, field: "accountNumber", message: ibanRes.message };
    const swiftRes = validateSwiftBic(cleanRoute);
    if (!swiftRes.valid) return { valid: false, field: "routingNumber", message: swiftRes.message };
    return { valid: true, accountNumber: ibanRes.normalized, routingNumber: swiftRes.normalized, address: validatedAddress };
  }

  if (cur === "AUD") {
    if (!/^\d{6}$/.test(cleanRoute)) {
      return { valid: false, field: "routingNumber", message: "Australian BSB codes must be exactly 6 digits (e.g. 062-000)." };
    }
    if (!/^\d{6,10}$/.test(cleanAcct)) {
      return { valid: false, field: "accountNumber", message: "Australian account numbers must be 6 to 10 numeric digits." };
    }
    return { valid: true, accountNumber: cleanAcct, routingNumber: cleanRoute, address: validatedAddress };
  }

  if (cur === "CAD") {
    if (!/^\d{8,9}$/.test(cleanRoute)) {
      return { valid: false, field: "routingNumber", message: "Canadian EFT routing numbers must be 8 or 9 digits (transit + institution)." };
    }
    if (!/^\d{7,12}$/.test(cleanAcct)) {
      return { valid: false, field: "accountNumber", message: "Canadian bank account numbers must be 7 to 12 numeric digits." };
    }
    return { valid: true, accountNumber: cleanAcct, routingNumber: cleanRoute, address: validatedAddress };
  }

  // Generic domestic fallback
  if (!/^\d{5,20}$/.test(cleanAcct)) {
    return { valid: false, field: "accountNumber", message: "Domestic account numbers must be 5 to 20 numeric digits." };
  }
  if (!(/^\d{6,11}$/.test(cleanRoute) || /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(cleanRoute))) {
    return { valid: false, field: "routingNumber", message: "Enter a 6–11 digit routing number or valid 8/11-character SWIFT/BIC." };
  }
  return { valid: true, accountNumber: cleanAcct, routingNumber: cleanRoute, address: validatedAddress };
}

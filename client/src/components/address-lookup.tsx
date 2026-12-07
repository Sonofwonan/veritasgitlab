import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Loader2, MapPin, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { destinationCountryName } from "@shared/countries";
import {
  looksLikeFullAddress,
  mergeSuggestionWithPastedUnit,
  parsePastedAddress,
  pickBestAddressMatch,
  resolveCountryIsoCode,
  type AddressSuggestion,
} from "@shared/address-lookup";
import { cn } from "@/lib/utils";

export type AddressAutofillValues = {
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode: string;
};

type AddressLookupInputProps = {
  id?: string;
  value: string;
  onChange: (line1: string) => void;
  onSelectAddress: (parts: AddressAutofillValues) => void;
  country?: string | null;
  fallbackCurrency?: string | null;
  existingLine2?: string;
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  variant?: "client" | "admin";
  hideHelper?: boolean;
  "data-testid"?: string;
};

async function fetchAddressSuggestions(
  query: string,
  countryCode: string,
  signal: AbortSignal,
): Promise<AddressSuggestion[]> {
  const params = new URLSearchParams({
    q: query,
    country: countryCode,
  });
  const res = await fetch(`/api/addresses/search?${params.toString()}`, {
    signal,
    credentials: "same-origin",
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: AddressSuggestion[] };
  return Array.isArray(data.results) ? data.results : [];
}

export function AddressLookupInput({
  id,
  value,
  onChange,
  onSelectAddress,
  country,
  fallbackCurrency,
  existingLine2 = "",
  placeholder,
  autoComplete = "address-line1",
  required,
  disabled,
  className,
  variant = "client",
  hideHelper = false,
  "data-testid": dataTestId,
}: AddressLookupInputProps) {
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipNextEffectSearchRef = useRef(false);

  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [statusNote, setStatusNote] = useState<string>("");

  const countryCode = useMemo(
    () => resolveCountryIsoCode(country, fallbackCurrency),
    [country, fallbackCurrency],
  );
  const countryDisplay = useMemo(
    () => (countryCode ? destinationCountryName(countryCode) : ""),
    [countryCode],
  );

  // Close dropdown when clicking outside
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  // Clear suggestions if selected country changes
  useEffect(() => {
    setSuggestions([]);
    setOpen(false);
    setActiveIndex(-1);
    setStatusNote("");
  }, [countryCode]);

  // Cleanup timers/requests on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortRef.current?.abort();
    };
  }, []);

  // Debounced live OpenStreetMap typeahead when user types
  useEffect(() => {
    if (skipNextEffectSearchRef.current) {
      skipNextEffectSearchRef.current = false;
      return;
    }
    const trimmed = value.trim();
    if (!countryCode || trimmed.length < 3 || disabled) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortRef.current?.abort();
      setSuggestions([]);
      setOpen(false);
      setLoading(false);
      return;
    }

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      try {
        const results = await fetchAddressSuggestions(trimmed, countryCode, controller.signal);
        if (controller.signal.aborted) return;
        setSuggestions(results);
        setActiveIndex(results.length > 0 ? 0 : -1);
        setOpen(results.length > 0);
      } catch {
        if (!controller.signal.aborted) {
          setSuggestions([]);
          setOpen(false);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, 320);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [value, countryCode, disabled]);

  const applySuggestion = (rawSuggestion: AddressSuggestion, unitFallback?: string) => {
    const merged = mergeSuggestionWithPastedUnit(rawSuggestion, unitFallback ?? existingLine2);
    skipNextEffectSearchRef.current = true;
    setOpen(false);
    setSuggestions([]);
    setActiveIndex(-1);
    setStatusNote(`Auto-filled from OpenStreetMap (${merged.countryName || countryDisplay})`);
    onSelectAddress({
      line1: merged.line1,
      line2: merged.line2 || undefined,
      city: merged.city,
      region: merged.region || undefined,
      postalCode: merged.postalCode,
    });
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text")?.trim() || "";
    if (!pasted || !looksLikeFullAddress(pasted)) {
      return;
    }

    e.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    abortRef.current?.abort();

    const parsed = parsePastedAddress(pasted, countryCode);
    const effectiveLine2 = parsed.line2 || existingLine2;

    // 1. Immediately populate parsed structure as instant feedback/fallback
    skipNextEffectSearchRef.current = true;
    onSelectAddress({
      line1: parsed.line1 || pasted,
      line2: effectiveLine2 || undefined,
      city: parsed.city,
      region: parsed.region || undefined,
      postalCode: parsed.postalCode,
    });

    if (!countryCode) {
      setStatusNote("Parsed pasted address. Select a country above for live verification.");
      return;
    }

    // 2. Immediately verify and enrich via OpenStreetMap (Photon / Nominatim)
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setStatusNote(`Looking up real-world address in ${countryDisplay}…`);

    try {
      let results = await fetchAddressSuggestions(pasted, countryCode, controller.signal);
      // If pasted string included suite/apt noise and returned 0 hits, retry using clean parsed street + city + postal
      if (results.length === 0 && !controller.signal.aborted) {
        const cleanQuery = [parsed.line1, parsed.city, parsed.postalCode].filter(Boolean).join(", ");
        if (cleanQuery && cleanQuery.toLowerCase() !== pasted.toLowerCase()) {
          results = await fetchAddressSuggestions(cleanQuery, countryCode, controller.signal);
        }
      }
      if (controller.signal.aborted) return;

      const best = pickBestAddressMatch(pasted, results, parsed);
      if (best) {
        applySuggestion(best, effectiveLine2);
      } else if (results.length > 0) {
        setSuggestions(results);
        setActiveIndex(0);
        setOpen(true);
        setStatusNote("Select the exact OpenStreetMap match below to confirm all fields.");
      } else {
        setStatusNote("Structured fields populated from pasted address.");
      }
    } catch {
      if (!controller.signal.aborted) {
        setStatusNote("Structured fields populated from pasted address.");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || suggestions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((idx) => (idx + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((idx) => (idx <= 0 ? suggestions.length - 1 : idx - 1));
    } else if (e.key === "Enter" && activeIndex >= 0 && suggestions[activeIndex]) {
      e.preventDefault();
      applySuggestion(suggestions[activeIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  };

  const isAdmin = variant === "admin";
  const resolvedPlaceholder =
    placeholder ||
    (countryCode
      ? `Paste full ${countryDisplay} address or type street to auto-fill`
      : "Select country above first, then paste or type address");

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Input
          id={id}
          value={value}
          onChange={(e) => {
            setStatusNote("");
            onChange(e.target.value);
          }}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (suggestions.length > 0) setOpen(true);
          }}
          placeholder={resolvedPlaceholder}
          autoComplete={autoComplete}
          required={required}
          disabled={disabled}
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          data-testid={dataTestId}
          className={cn("pr-8", className)}
        />
        <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">
          {loading ? (
            <Loader2
              className={cn("h-3.5 w-3.5 animate-spin", isAdmin ? "text-emerald-400" : "text-slate-400")}
              aria-hidden="true"
            />
          ) : (
            <MapPin
              className={cn("h-3.5 w-3.5", isAdmin ? "text-slate-400" : "text-slate-400")}
              aria-hidden="true"
            />
          )}
        </span>
      </div>

      {open && suggestions.length > 0 && (
        <ul
          id={listboxId}
          role="listbox"
          className={cn(
            "absolute z-50 mt-1 max-h-60 w-full overflow-y-auto rounded-md border shadow-lg text-xs",
            isAdmin
              ? "border-slate-700 bg-[#0B1220] text-slate-100"
              : "border-slate-200 dark:border-border bg-white dark:bg-card text-slate-900 dark:text-foreground",
          )}
        >
          {suggestions.map((s, idx) => {
            const active = idx === activeIndex;
            return (
              <li
                key={s.id}
                role="option"
                aria-selected={active}
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  applySuggestion(s);
                }}
                onMouseEnter={() => setActiveIndex(idx)}
                className={cn(
                  "flex cursor-pointer items-start gap-2 px-3 py-2 transition-colors border-b last:border-b-0",
                  isAdmin ? "border-slate-800/80" : "border-slate-100 dark:border-border/60",
                  active
                    ? isAdmin
                      ? "bg-slate-800 text-white"
                      : "bg-slate-100 dark:bg-muted text-slate-900 dark:text-foreground"
                    : isAdmin
                      ? "hover:bg-slate-800/70"
                      : "hover:bg-slate-50 dark:hover:bg-muted/60",
                )}
              >
                <MapPin
                  className={cn(
                    "mt-0.5 h-3.5 w-3.5 shrink-0",
                    isAdmin ? "text-emerald-400" : "text-[var(--site-brand)] dark:text-primary",
                  )}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium truncate">{s.line1}</p>
                  <p className={cn("text-[11px] truncate", isAdmin ? "text-slate-400" : "text-slate-500 dark:text-muted-foreground")}>
                    {[s.city, s.region, s.postalCode, s.countryName].filter(Boolean).join(", ")}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!hideHelper && (
        <p
          className={cn(
            "mt-1 flex items-center gap-1 text-[11px]",
            statusNote
              ? isAdmin
                ? "text-emerald-400"
                : "text-emerald-700 dark:text-emerald-400"
              : isAdmin
                ? "text-slate-400"
                : "text-slate-500 dark:text-muted-foreground",
          )}
        >
          {statusNote ? (
            <>
              <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{statusNote}</span>
            </>
          ) : countryCode ? (
            <>
              <Sparkles className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
              <span>Paste a full {countryDisplay} address or type to auto-fill via OpenStreetMap.</span>
            </>
          ) : (
            <span>Select Country first above to enable OpenStreetMap address auto-fill.</span>
          )}
        </p>
      )}
    </div>
  );
}

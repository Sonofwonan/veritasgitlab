import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import type {
  LiveMarketChartResponse,
  LiveMarketQuote,
  LiveMarketSearchItem,
  MarketChartRange,
} from "@shared/market";

export interface LiveQuotesPayload {
  quotes: LiveMarketQuote[];
  fetchedAt: string;
}

export function useLiveMarketQuotes(symbols: string[], enabled = true) {
  const uniqueSymbols = Array.from(
    new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean)),
  ).sort();
  const keyParam = uniqueSymbols.join(",");

  return useQuery<LiveQuotesPayload>({
    queryKey: ["/api/market/live/quotes", keyParam],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/market/live/quotes?symbols=${encodeURIComponent(keyParam)}`);
      return res.json();
    },
    enabled: enabled && uniqueSymbols.length > 0,
    refetchInterval: 20_000,
    staleTime: 12_000,
    retry: 1,
  });
}

export function useLiveMarketChart(symbol: string, range: MarketChartRange, enabled = true) {
  const cleanSymbol = symbol.trim().toUpperCase();
  return useQuery<LiveMarketChartResponse>({
    queryKey: ["/api/market/live/chart", cleanSymbol, range],
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        `/api/market/live/chart/${encodeURIComponent(cleanSymbol)}?range=${encodeURIComponent(range)}`,
      );
      return res.json();
    },
    enabled: enabled && Boolean(cleanSymbol),
    refetchInterval: range === "1d" ? 20_000 : 60_000,
    staleTime: 12_000,
    retry: 1,
  });
}

export function useLiveMarketSearch(query: string, enabled = true) {
  const trimmed = query.trim();
  return useQuery<{ results: LiveMarketSearchItem[] }>({
    queryKey: ["/api/market/live/search", trimmed],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/market/live/search?q=${encodeURIComponent(trimmed)}`);
      return res.json();
    },
    enabled: enabled && trimmed.length >= 1,
    staleTime: 60_000,
    retry: false,
  });
}

export function formatMarketPrice(price: number, currency = "USD"): string {
  if (!Number.isFinite(price)) return "—";
  const decimals = currency === "CAD" || currency === "USD" ? (price < 10 ? 4 : 2) : 2;
  if (currency === "USD") {
    return `$${price.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
  }
  if (currency === "CAD") {
    return `CA$${price.toLocaleString("en-CA", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
  }
  return `${currency} ${price.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

export function formatBenchmarkLabel(symbol: string, fallbackName: string): string {
  switch (symbol) {
    case "^GSPC":
      return "S&P 500";
    case "^IXIC":
      return "Nasdaq Composite";
    case "^DJI":
      return "Dow Jones";
    case "^GSPTSE":
      return "S&P/TSX";
    case "GC=F":
      return "Gold Futures";
    case "CAD=X":
      return "USD / CAD";
    default:
      return fallbackName;
  }
}

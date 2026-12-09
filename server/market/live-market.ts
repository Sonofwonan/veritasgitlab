import {
  MARKET_RANGES,
  type LiveChartPoint,
  type LiveMarketChartResponse,
  type LiveMarketQuote,
  type LiveMarketSearchItem,
  type MarketChartRange,
} from "@shared/market";

const YAHOO_HOSTS = [
  "https://query1.finance.yahoo.com",
  "https://query2.finance.yahoo.com",
] as const;

const SYMBOL_REGEX = /^[A-Z0-9^.=_-]{1,20}$/;
const CACHE_TTL_MS = 15_000;
const SEARCH_CACHE_TTL_MS = 60_000;
const UPSTREAM_TIMEOUT_MS = 6_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const chartCache = new Map<string, CacheEntry<LiveMarketChartResponse>>();
const searchCache = new Map<string, CacheEntry<LiveMarketSearchItem[]>>();

const RANGE_INTERVAL_MAP: Record<MarketChartRange, string> = {
  "1d": "5m",
  "5d": "30m",
  "1mo": "1d",
  "3mo": "1d",
  "6mo": "1d",
  "1y": "1wk",
};

export function normalizeMarketSymbol(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase();
  if (!SYMBOL_REGEX.test(cleaned)) return null;
  return cleaned;
}

export function normalizeMarketRange(raw?: string): MarketChartRange {
  const candidate = (raw || "1d").trim().toLowerCase();
  if ((MARKET_RANGES as readonly string[]).includes(candidate)) {
    return candidate as MarketChartRange;
  }
  return "1d";
}

function finiteOrNull(val: unknown): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  return val;
}

function inferMarketState(meta: Record<string, any>): LiveMarketQuote["marketState"] {
  const nowSec = Math.floor(Date.now() / 1000);
  const periods = meta.currentTradingPeriod;
  if (periods && typeof periods === "object") {
    const reg = periods.regular;
    const pre = periods.pre;
    const post = periods.post;
    if (reg && typeof reg.start === "number" && typeof reg.end === "number" && nowSec >= reg.start && nowSec <= reg.end) {
      return "REGULAR";
    }
    if (pre && typeof pre.start === "number" && typeof pre.end === "number" && nowSec >= pre.start && nowSec <= pre.end) {
      return "PRE";
    }
    if (post && typeof post.start === "number" && typeof post.end === "number" && nowSec >= post.start && nowSec <= post.end) {
      return "POST";
    }
    return "CLOSED";
  }
  return "UNKNOWN";
}

async function fetchYahooJson(pathAndQuery: string): Promise<any> {
  let lastError: Error | null = null;
  for (const host of YAHOO_HOSTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const res = await fetch(`${host}${pathAndQuery}`, {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0 (compatible; VeritasWealth/1.0)",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        lastError = new Error(`Upstream HTTP ${res.status}`);
        continue;
      }
      return await res.json();
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new Error("Market feed unreachable");
}

function parseYahooChartResponse(
  payload: any,
  requestedSymbol: string,
  range: MarketChartRange,
  interval: string,
): LiveMarketChartResponse | null {
  const result = payload?.chart?.result?.[0];
  if (!result || !result.meta) return null;

  const meta = result.meta as Record<string, any>;
  const timestamps: number[] = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quoteIndicator = result.indicators?.quote?.[0] || {};
  const closes: unknown[] = Array.isArray(quoteIndicator.close) ? quoteIndicator.close : [];
  const opens: unknown[] = Array.isArray(quoteIndicator.open) ? quoteIndicator.open : [];
  const highs: unknown[] = Array.isArray(quoteIndicator.high) ? quoteIndicator.high : [];
  const lows: unknown[] = Array.isArray(quoteIndicator.low) ? quoteIndicator.low : [];
  const volumes: unknown[] = Array.isArray(quoteIndicator.volume) ? quoteIndicator.volume : [];

  const points: LiveChartPoint[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const ts = timestamps[i];
    const closeVal = finiteOrNull(closes[i]);
    if (typeof ts !== "number" || !Number.isFinite(ts) || closeVal === null) continue;
    points.push({
      timestamp: ts,
      isoTime: new Date(ts * 1000).toISOString(),
      close: Number(closeVal.toFixed(4)),
      open: finiteOrNull(opens[i]),
      high: finiteOrNull(highs[i]),
      low: finiteOrNull(lows[i]),
      volume: finiteOrNull(volumes[i]),
    });
  }

  const lastPointClose = points.length > 0 ? points[points.length - 1].close : null;
  const price = finiteOrNull(meta.regularMarketPrice) ?? lastPointClose;
  if (price === null || price <= 0) return null;

  const previousClose =
    finiteOrNull(meta.chartPreviousClose) ??
    finiteOrNull(meta.previousClose) ??
    (points.length > 1 ? points[0].close : null);

  let change: number | null = finiteOrNull(meta.regularMarketChange);
  if (change === null && previousClose !== null) {
    change = Number((price - previousClose).toFixed(4));
  }

  let changePercent: number | null = finiteOrNull(meta.regularMarketChangePercent);
  if (changePercent === null && change !== null && previousClose !== null && previousClose > 0) {
    changePercent = Number(((change / previousClose) * 100).toFixed(3));
  }

  const marketEpoch = finiteOrNull(meta.regularMarketTime);

  const quote: LiveMarketQuote = {
    symbol: String(meta.symbol || requestedSymbol).toUpperCase(),
    name: String(meta.longName || meta.shortName || meta.symbol || requestedSymbol),
    price: Number(price.toFixed(4)),
    previousClose: previousClose !== null ? Number(previousClose.toFixed(4)) : null,
    change: change !== null ? Number(change.toFixed(4)) : null,
    changePercent: changePercent !== null ? Number(changePercent.toFixed(2)) : null,
    currency: String(meta.currency || "USD").toUpperCase(),
    exchange: String(meta.fullExchangeName || meta.exchangeName || "Market"),
    instrumentType: String(meta.instrumentType || "EQUITY"),
    dayHigh: finiteOrNull(meta.regularMarketDayHigh),
    dayLow: finiteOrNull(meta.regularMarketDayLow),
    fiftyTwoWeekHigh: finiteOrNull(meta.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: finiteOrNull(meta.fiftyTwoWeekLow),
    volume: finiteOrNull(meta.regularMarketVolume),
    marketTime: marketEpoch ? new Date(marketEpoch * 1000).toISOString() : null,
    marketState: inferMarketState(meta),
    source: "yahoo-finance",
  };

  return {
    quote,
    range,
    interval,
    points,
  };
}

export async function fetchLiveChart(rawSymbol: string, rawRange?: string): Promise<LiveMarketChartResponse | null> {
  const symbol = normalizeMarketSymbol(rawSymbol);
  if (!symbol) return null;
  const range = normalizeMarketRange(rawRange);
  const interval = RANGE_INTERVAL_MAP[range];
  const cacheKey = `${symbol}:${range}`;
  const now = Date.now();

  const cached = chartCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  try {
    const encoded = encodeURIComponent(symbol);
    const payload = await fetchYahooChartPath(encoded, range, interval);
    const parsed = parseYahooChartResponse(payload, symbol, range, interval);
    if (!parsed) return cached?.value ?? null;
    chartCache.set(cacheKey, { value: parsed, expiresAt: now + CACHE_TTL_MS });
    return parsed;
  } catch {
    return cached?.value ?? null;
  }
}

async function fetchYahooChartPath(encodedSymbol: string, range: MarketChartRange, interval: string) {
  return fetchYahooJson(
    `/v8/finance/chart/${encodedSymbol}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}&includePrePost=false`,
  );
}

export async function fetchLiveQuote(rawSymbol: string): Promise<LiveMarketQuote | null> {
  const chart = await fetchLiveChart(rawSymbol, "1d");
  return chart?.quote ?? null;
}

export async function fetchLiveQuotesBatch(rawSymbols: string[]): Promise<LiveMarketQuote[]> {
  const uniqueSymbols = Array.from(
    new Set(
      rawSymbols
        .map((s) => normalizeMarketSymbol(s))
        .filter((s): s is string => Boolean(s)),
    ),
  ).slice(0, 24);

  const settled = await Promise.all(uniqueSymbols.map((sym) => fetchLiveQuote(sym)));
  return settled.filter((q): q is LiveMarketQuote => q !== null);
}

export function normalizeQuotePriceAndCurrency(
  rawPrice: number,
  rawCurrency?: string | null,
): { price: number; currency: string } {
  const code = (rawCurrency || "USD").trim();
  if (code === "GBp" || code === "GBX") {
    return { price: rawPrice / 100, currency: "GBP" };
  }
  return { price: rawPrice, currency: code.toUpperCase() || "USD" };
}

const fxRateCache = new Map<string, CacheEntry<number>>();
const FX_CACHE_TTL_MS = 60_000;
let fallbackRatesInFlight: Promise<Map<string, number> | null> | null = null;

async function fetchFallbackUsdRates(): Promise<Map<string, number> | null> {
  if (fallbackRatesInFlight) return fallbackRatesInFlight;
  fallbackRatesInFlight = (async () => {
    const urls = [
      "https://open.er-api.com/v6/latest/USD",
      "https://api.frankfurter.dev/v1/latest?base=USD",
    ];
    for (const url of urls) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
      try {
        const res = await fetch(url, {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!res.ok) continue;
        const data: any = await res.json();
        const rawRates = data?.rates;
        if (!rawRates || typeof rawRates !== "object") continue;
        const now = Date.now();
        const map = new Map<string, number>([["USD", 1]]);
        for (const [code, val] of Object.entries(rawRates)) {
          const upper = String(code).trim().toUpperCase();
          const num = Number(val);
          if (upper && Number.isFinite(num) && num > 0) {
            map.set(upper, num);
            fxRateCache.set(`USD->${upper}`, { value: num, expiresAt: now + FX_CACHE_TTL_MS });
          }
        }
        if (map.size > 1) return map;
      } catch {
        // Try next public FX feed
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  })();

  try {
    return await fallbackRatesInFlight;
  } finally {
    fallbackRatesInFlight = null;
  }
}

async function fetchUsdToCurrencyRate(currency: string): Promise<number | null> {
  const code = currency.trim().toUpperCase();
  if (!code || code === "USD") return 1;

  const cacheKey = `USD->${code}`;
  const now = Date.now();
  const cached = fxRateCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const quote = await fetchLiveQuote(`${code}=X`);
  if (quote && Number.isFinite(quote.price) && quote.price > 0) {
    fxRateCache.set(cacheKey, { value: quote.price, expiresAt: now + FX_CACHE_TTL_MS });
    return quote.price;
  }

  const fallbackRates = await fetchFallbackUsdRates();
  const fallbackVal = fallbackRates?.get(code);
  if (fallbackVal && Number.isFinite(fallbackVal) && fallbackVal > 0) {
    return fallbackVal;
  }

  return cached?.value ?? null;
}

export async function fetchLiveFxRate(fromCurrency: string, toCurrency: string): Promise<number | null> {
  const from = fromCurrency.trim().toUpperCase() || "USD";
  const to = toCurrency.trim().toUpperCase() || "USD";
  if (from === to) return 1;

  const [usdToFrom, usdToTo] = await Promise.all([
    fetchUsdToCurrencyRate(from),
    fetchUsdToCurrencyRate(to),
  ]);

  if (!usdToFrom || !usdToTo || usdToFrom <= 0 || usdToTo <= 0) {
    return null;
  }
  return usdToTo / usdToFrom;
}

export async function fetchLiveFxRatesForTarget(
  fromCurrencies: string[],
  targetCurrency: string,
): Promise<Map<string, number>> {
  const target = targetCurrency.trim().toUpperCase() || "USD";
  const uniqueSources = Array.from(
    new Set(fromCurrencies.map((c) => c.trim().toUpperCase()).filter(Boolean)),
  );
  const result = new Map<string, number>();
  await Promise.all(
    uniqueSources.map(async (src) => {
      const rate = await fetchLiveFxRate(src, target);
      if (rate !== null && Number.isFinite(rate) && rate > 0) {
        result.set(src, rate);
      }
    }),
  );
  return result;
}

export async function convertAmountWithFx(
  amount: string | number,
  fromCurrency: string,
  toCurrency: string,
): Promise<{ rate: number; convertedAmount: string; fromCurrency: string; toCurrency: string } | null> {
  const from = fromCurrency.trim().toUpperCase() || "USD";
  const to = toCurrency.trim().toUpperCase() || "USD";
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) return null;
  const rate = await fetchLiveFxRate(from, to);
  if (!rate || !Number.isFinite(rate) || rate <= 0) return null;
  const converted = (numericAmount * rate).toFixed(2);
  if (!Number.isFinite(Number(converted)) || Number(converted) <= 0) return null;
  return {
    rate,
    convertedAmount: converted,
    fromCurrency: from,
    toCurrency: to,
  };
}

export async function searchLiveSymbols(rawQuery: string): Promise<LiveMarketSearchItem[]> {
  const query = rawQuery.trim();
  if (query.length < 1 || query.length > 40) return [];
  const cacheKey = query.toLowerCase();
  const now = Date.now();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  try {
    const payload = await fetchYahooJson(
      `/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=10&newsCount=0`,
    );
    const rawQuotes: any[] = Array.isArray(payload?.quotes) ? payload.quotes : [];
    const results: LiveMarketSearchItem[] = rawQuotes
      .filter((item) => typeof item?.symbol === "string" && normalizeMarketSymbol(item.symbol))
      .slice(0, 10)
      .map((item) => ({
        symbol: String(item.symbol).toUpperCase(),
        name: String(item.longname || item.shortname || item.symbol),
        exchange: String(item.exchDisp || item.exchange || "Market"),
        type: String(item.typeDisp || item.quoteType || "Security"),
      }));

    searchCache.set(cacheKey, { value: results, expiresAt: now + SEARCH_CACHE_TTL_MS });
    return results;
  } catch {
    return cached?.value ?? [];
  }
}

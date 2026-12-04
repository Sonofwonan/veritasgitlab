import {
  fetchLiveFxRatesForTarget,
  fetchLiveQuotesBatch,
  normalizeQuotePriceAndCurrency,
} from "./live-market";

export interface ValuableHolding {
  id: number;
  symbol: string;
  shares: string;
  purchasePrice: string;
  currentPrice: string | null;
}

export async function syncHoldingsWithLiveMarket<T extends ValuableHolding>(options: {
  holdings: T[];
  targetCurrency: string;
  enabled: boolean;
  persistPrice?: (holdingId: number, nextPrice: string) => Promise<void>;
}): Promise<T[]> {
  const { holdings, targetCurrency, enabled, persistPrice } = options;
  if (!enabled || holdings.length === 0) {
    return holdings;
  }

  const candidateHoldings = holdings.filter((h) => {
    if (h.currentPrice !== null && h.currentPrice !== undefined && Number(h.currentPrice) === 0) {
      return false;
    }
    return Boolean(String(h.symbol || "").trim());
  });

  if (candidateHoldings.length === 0) {
    return holdings;
  }

  const symbols = Array.from(
    new Set(candidateHoldings.map((h) => h.symbol.trim().toUpperCase())),
  );

  const quotes = await fetchLiveQuotesBatch(symbols).catch(() => []);
  if (quotes.length === 0) {
    return holdings;
  }

  const quoteMap = new Map(quotes.map((q) => [q.symbol.toUpperCase(), q]));
  const normalizedCurrencies = quotes.map(
    (q) => normalizeQuotePriceAndCurrency(q.price, q.currency).currency,
  );
  const fxRates = await fetchLiveFxRatesForTarget(normalizedCurrencies, targetCurrency).catch(
    () => new Map<string, number>(),
  );

  const updated = await Promise.all(
    holdings.map(async (holding) => {
      if (
        holding.currentPrice !== null &&
        holding.currentPrice !== undefined &&
        Number(holding.currentPrice) === 0
      ) {
        return holding;
      }

      const quote = quoteMap.get(holding.symbol.trim().toUpperCase());
      if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) {
        return holding;
      }

      const normalized = normalizeQuotePriceAndCurrency(quote.price, quote.currency);
      const fxRate = fxRates.get(normalized.currency);
      if (!fxRate || !Number.isFinite(fxRate) || fxRate <= 0) {
        return holding;
      }

      const converted = normalized.price * fxRate;
      if (!Number.isFinite(converted) || converted <= 0) {
        return holding;
      }

      const formatted = converted >= 1 ? converted.toFixed(2) : converted.toFixed(4);
      const prevNum = holding.currentPrice !== null ? Number(holding.currentPrice) : NaN;
      const changed = !Number.isFinite(prevNum) || Math.abs(prevNum - Number(formatted)) >= 0.01;

      if (changed && persistPrice) {
        try {
          await persistPrice(holding.id, formatted);
        } catch {
          // Do not fail portfolio reads if price persistence hits a transient DB error
        }
      }

      return {
        ...holding,
        currentPrice: formatted,
      };
    }),
  );

  return updated;
}

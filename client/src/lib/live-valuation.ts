import type { LiveMarketQuote } from "@shared/market";

export interface HoldingLike {
  id?: number;
  symbol: string;
  shares: string | number;
  purchasePrice: string | number;
  currentPrice?: string | number | null;
}

export interface HoldingValuation {
  unitPrice: number;
  marketValue: number;
  costBasis: number;
  gainLoss: number | null;
  gainLossPercent: number | null;
  isLive: boolean;
  quote: LiveMarketQuote | null;
}

export function normalizeQuoteCurrencyClient(
  rawCurrency?: string | null,
): { currency: string; unitScale: number } {
  const trimmed = (rawCurrency || "USD").trim();
  if (trimmed === "GBp" || trimmed === "GBX") {
    return { currency: "GBP", unitScale: 0.01 };
  }
  return { currency: trimmed.toUpperCase() || "USD", unitScale: 1 };
}

export function fxSymbolsNeededForCurrency(
  targetCurrency: string,
  sourceCurrencies: string[] = [],
): string[] {
  const needed = new Set<string>();
  const target = targetCurrency.trim().toUpperCase() || "USD";
  if (target !== "USD") {
    needed.add(`${target}=X`);
  }
  for (const raw of sourceCurrencies) {
    const { currency } = normalizeQuoteCurrencyClient(raw);
    if (currency !== "USD") {
      needed.add(`${currency}=X`);
    }
  }
  return Array.from(needed);
}

export function resolveClientFxFactor(
  rawFromCurrency: string | null | undefined,
  targetCurrency: string,
  quoteMap: Map<string, LiveMarketQuote>,
): number | null {
  const { currency: from, unitScale } = normalizeQuoteCurrencyClient(rawFromCurrency);
  const to = targetCurrency.trim().toUpperCase() || "USD";
  if (from === to) return unitScale;

  const usdTo = (code: string): number | null => {
    if (code === "USD") return 1;
    const fxQuote = quoteMap.get(`${code}=X`);
    if (fxQuote && Number.isFinite(fxQuote.price) && fxQuote.price > 0) {
      return fxQuote.price;
    }
    return null;
  };

  const usdToFrom = usdTo(from);
  const usdToTo = usdTo(to);
  if (!usdToFrom || !usdToTo || usdToFrom <= 0 || usdToTo <= 0) {
    return null;
  }
  return unitScale * (usdToTo / usdToFrom);
}

export function evaluateHoldingValuation(
  holding: HoldingLike,
  quoteMap: Map<string, LiveMarketQuote>,
  targetCurrency: string,
  liveValuationEnabled = true,
): HoldingValuation {
  const shares = Number(holding.shares);
  const storedRaw = holding.currentPrice ?? holding.purchasePrice;
  const storedUnit = Number(storedRaw);
  const costBasis = shares * Number(holding.purchasePrice);
  const storedValue = shares * storedUnit;

  const explicitZero =
    holding.currentPrice !== null &&
    holding.currentPrice !== undefined &&
    String(holding.currentPrice).trim() !== "" &&
    Number(holding.currentPrice) === 0;

  if (!liveValuationEnabled || explicitZero) {
    return {
      unitPrice: storedUnit,
      marketValue: storedValue,
      costBasis,
      gainLoss: null,
      gainLossPercent: null,
      isLive: false,
      quote: null,
    };
  }

  const symbolKey = String(holding.symbol || "").trim().toUpperCase();
  const quote = quoteMap.get(symbolKey);
  if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) {
    return {
      unitPrice: storedUnit,
      marketValue: storedValue,
      costBasis,
      gainLoss: null,
      gainLossPercent: null,
      isLive: false,
      quote: null,
    };
  }

  const fxFactor = resolveClientFxFactor(quote.currency, targetCurrency, quoteMap);
  if (fxFactor === null || !Number.isFinite(fxFactor) || fxFactor <= 0) {
    return {
      unitPrice: storedUnit,
      marketValue: storedValue,
      costBasis,
      gainLoss: null,
      gainLossPercent: null,
      isLive: false,
      quote: null,
    };
  }

  const unitPrice = quote.price * fxFactor;
  const marketValue = shares * unitPrice;
  const gainLoss = Number.isFinite(costBasis) ? marketValue - costBasis : null;
  const gainLossPercent =
    gainLoss !== null && Number.isFinite(costBasis) && costBasis > 0
      ? (gainLoss / costBasis) * 100
      : null;

  return {
    unitPrice,
    marketValue,
    costBasis,
    gainLoss,
    gainLossPercent,
    isLive: true,
    quote,
  };
}

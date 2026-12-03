import { z } from "zod";

// Deliberately suspended until a licensed provider and execution-price policy
// are approved. Stored holding prices are not a fallback market-data source.
export const MARKET_TRADING_ENABLED = false;
export const MARKET_TRADING_NOTICE =
  "Trading is paused until verified market pricing is available. No orders can be placed.";
export const marketUnavailableSchema = z.object({
  code: z.literal("MARKET_DATA_UNAVAILABLE"),
  reason: z.literal("NO_APPROVED_PROVIDER"),
  tradingEnabled: z.literal(false),
  message: z.literal(MARKET_TRADING_NOTICE),
}).strict();
export const MARKET_UNAVAILABLE = marketUnavailableSchema.parse({
  code: "MARKET_DATA_UNAVAILABLE",
  reason: "NO_APPROVED_PROVIDER",
  tradingEnabled: MARKET_TRADING_ENABLED,
  message: MARKET_TRADING_NOTICE,
});

export const MARKET_RANGES = ["1d", "5d", "1mo", "3mo", "6mo", "1y"] as const;
export type MarketChartRange = (typeof MARKET_RANGES)[number];

export const liveQuoteSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  price: z.number(),
  previousClose: z.number().nullable(),
  change: z.number().nullable(),
  changePercent: z.number().nullable(),
  currency: z.string(),
  exchange: z.string(),
  instrumentType: z.string(),
  dayHigh: z.number().nullable(),
  dayLow: z.number().nullable(),
  fiftyTwoWeekHigh: z.number().nullable(),
  fiftyTwoWeekLow: z.number().nullable(),
  volume: z.number().nullable(),
  marketTime: z.string().nullable(),
  marketState: z.enum(["PRE", "REGULAR", "POST", "CLOSED", "UNKNOWN"]).default("UNKNOWN"),
  source: z.literal("yahoo-finance"),
});
export type LiveMarketQuote = z.infer<typeof liveQuoteSchema>;

export const liveChartPointSchema = z.object({
  timestamp: z.number(),
  isoTime: z.string(),
  close: z.number(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  volume: z.number().nullable(),
});
export type LiveChartPoint = z.infer<typeof liveChartPointSchema>;

export const liveChartResponseSchema = z.object({
  quote: liveQuoteSchema,
  range: z.enum(MARKET_RANGES),
  interval: z.string(),
  points: z.array(liveChartPointSchema),
});
export type LiveMarketChartResponse = z.infer<typeof liveChartResponseSchema>;

export const liveSearchItemSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  exchange: z.string(),
  type: z.string(),
});
export type LiveMarketSearchItem = z.infer<typeof liveSearchItemSchema>;

export const DEFAULT_BENCHMARK_SYMBOLS = [
  "^GSPC",
  "^IXIC",
  "^DJI",
  "^GSPTSE",
  "GC=F",
  "CAD=X",
] as const;

export const DEFAULT_STOCK_SYMBOLS = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "TSLA", "JPM", "BRK-B"] as const;
export const DEFAULT_ETF_SYMBOLS = ["SPY", "QQQ", "IVV", "VOO", "VTI", "GLD", "BND"] as const;


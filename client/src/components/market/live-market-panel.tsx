import { useMemo, useState } from "react";
import { RefreshCw, Search, TrendingDown, TrendingUp } from "lucide-react";
import {
  DEFAULT_BENCHMARK_SYMBOLS,
  MARKET_RANGES,
  type LiveMarketQuote,
  type MarketChartRange,
} from "@shared/market";
import {
  formatBenchmarkLabel,
  formatMarketPrice,
  useLiveMarketChart,
  useLiveMarketQuotes,
  useLiveMarketSearch,
} from "@/hooks/use-market";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const RANGE_LABELS: Record<MarketChartRange, string> = {
  "1d": "1D",
  "5d": "5D",
  "1mo": "1M",
  "3mo": "3M",
  "6mo": "6M",
  "1y": "1Y",
};

function marketSessionLabel(state: LiveMarketQuote["marketState"]): string {
  switch (state) {
    case "REGULAR":
      return "Market Open";
    case "PRE":
      return "Pre-Market";
    case "POST":
      return "After Hours";
    case "CLOSED":
      return "Market Closed";
    default:
      return "Live Feed";
  }
}

function formatVolume(vol: number | null): string {
  if (vol === null || !Number.isFinite(vol) || vol <= 0) return "—";
  if (vol >= 1_000_000_000) return `${(vol / 1_000_000_000).toFixed(2)}B`;
  if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`;
  if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`;
  return vol.toLocaleString("en-US");
}

function formatChartTimestamp(isoTime: string, range: MarketChartRange): string {
  const date = new Date(isoTime);
  if (Number.isNaN(date.getTime())) return isoTime;
  if (range === "1d") {
    return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  if (range === "5d") {
    return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: range === "1y" ? "numeric" : undefined });
}

export function LiveMarketPanel({
  activeSymbol,
  onSelectSymbol,
  enabled = true,
}: {
  activeSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  enabled?: boolean;
}) {
  const [range, setRange] = useState<MarketChartRange>("1d");
  const [searchInput, setSearchInput] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const benchmarksQuery = useLiveMarketQuotes([...DEFAULT_BENCHMARK_SYMBOLS], enabled);
  const chartQuery = useLiveMarketChart(activeSymbol, range, enabled);
  const searchQuery = useLiveMarketSearch(searchInput, enabled && searchOpen && searchInput.trim().length >= 1);

  const chartData = chartQuery.data;
  const quote = chartData?.quote;
  const points = chartData?.points ?? [];
  const benchmarks = benchmarksQuery.data?.quotes ?? [];

  const isPositive = useMemo(() => {
    if (!quote) return true;
    if (quote.change !== null) return quote.change >= 0;
    if (points.length >= 2) return points[points.length - 1].close >= points[0].close;
    return true;
  }, [quote, points]);

  const hoveredPoint = hoverIndex !== null && points[hoverIndex] ? points[hoverIndex] : null;
  const displayPrice = hoveredPoint ? hoveredPoint.close : quote?.price;

  return (
    <section
      aria-label="Live Market Explorer"
      data-testid="section-live-market-panel"
      className="bg-white dark:bg-card border border-slate-200/90 dark:border-border rounded-lg shadow-xs overflow-hidden"
    >
      {/* Top Benchmarks Strip */}
      <div className="border-b border-slate-200/80 dark:border-border bg-slate-50/75 dark:bg-muted/20">
        <div className="px-5 py-2.5 border-b border-slate-100 dark:border-border/60 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-slate-800 dark:text-foreground">
            Live Market Watch
          </p>
          <p className="text-[11px] text-slate-500 dark:text-muted-foreground">
            Public exchange quotes · auto-refreshes every 20s
          </p>
        </div>

        {benchmarksQuery.isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/70 dark:divide-border">
            {DEFAULT_BENCHMARK_SYMBOLS.map((sym) => (
              <div key={sym} className="px-4 py-3 space-y-1.5 animate-pulse">
                <div className="h-3 w-16 bg-slate-200 dark:bg-muted rounded" />
                <div className="h-4 w-20 bg-slate-200 dark:bg-muted rounded" />
              </div>
            ))}
          </div>
        ) : benchmarks.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/70 dark:divide-border">
            {benchmarks.map((item) => {
              const up = (item.change ?? 0) >= 0;
              const isSelected = activeSymbol.toUpperCase() === item.symbol.toUpperCase();
              return (
                <button
                  key={item.symbol}
                  type="button"
                  data-testid={`benchmark-card-${item.symbol}`}
                  onClick={() => {
                    setHoverIndex(null);
                    onSelectSymbol(item.symbol);
                  }}
                  className={cn(
                    "text-left px-4 py-3 transition-colors hover:bg-white dark:hover:bg-muted/40 min-w-0",
                    isSelected && "bg-white dark:bg-muted/50 ring-1 ring-inset ring-[var(--site-brand)]/30",
                  )}
                >
                  <p className="text-[11px] font-medium text-slate-500 dark:text-muted-foreground truncate">
                    {formatBenchmarkLabel(item.symbol, item.name)}
                  </p>
                  <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground truncate">
                    {formatMarketPrice(item.price, item.currency)}
                  </p>
                  {item.changePercent !== null && (
                    <p
                      className={cn(
                        "mt-0.5 font-mono text-[11px] font-medium tabular-nums inline-flex items-center gap-1",
                        up ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400",
                      )}
                    >
                      {up ? <TrendingUp className="w-3 h-3 shrink-0" /> : <TrendingDown className="w-3 h-3 shrink-0" />}
                      <span>
                        {up ? "+" : ""}
                        {item.changePercent.toFixed(2)}%
                      </span>
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="px-5 py-3 text-xs text-slate-500 dark:text-muted-foreground">
            Market benchmarks are temporarily unavailable.
          </div>
        )}
      </div>

      {/* Main Chart & Search Workspace */}
      <div className="p-5 space-y-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Ticker Search */}
          <div className="relative w-full lg:max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={searchInput}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Search any stock, ETF, index, or commodity..."
              data-testid="input-market-search"
              className="pl-9 h-9 text-xs bg-white dark:bg-background border-slate-200 dark:border-border"
            />
            {searchOpen && searchInput.trim().length >= 1 && (
              <div
                className="absolute left-0 right-0 top-10 z-30 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-popover shadow-lg max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-border/50"
                data-testid="market-search-results"
              >
                {searchQuery.isLoading ? (
                  <p className="px-3.5 py-2.5 text-xs text-slate-500">Searching exchanges...</p>
                ) : (searchQuery.data?.results?.length ?? 0) === 0 ? (
                  <p className="px-3.5 py-2.5 text-xs text-slate-500">No matching symbols found.</p>
                ) : (
                  searchQuery.data!.results.map((item) => (
                    <button
                      key={item.symbol}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setHoverIndex(null);
                        onSelectSymbol(item.symbol);
                        setSearchInput("");
                        setSearchOpen(false);
                      }}
                      className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-muted/40 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-semibold text-slate-900 dark:text-foreground">
                          {item.symbol}
                        </span>
                        <span className="ml-2 text-slate-600 dark:text-muted-foreground truncate">
                          {item.name}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400 shrink-0 whitespace-nowrap">
                        {item.exchange} · {item.type}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Range Tabs + Refresh */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-border bg-slate-50 dark:bg-muted/30 p-0.5">
              {MARKET_RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  data-testid={`button-chart-range-${r}`}
                  onClick={() => {
                    setHoverIndex(null);
                    setRange(r);
                  }}
                  className={cn(
                    "px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0",
                    range === r
                      ? "bg-white dark:bg-card text-slate-900 dark:text-foreground shadow-xs"
                      : "text-slate-500 dark:text-muted-foreground hover:text-slate-900 dark:hover:text-foreground",
                  )}
                >
                  {RANGE_LABELS[r]}
                </button>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={chartQuery.isFetching || benchmarksQuery.isFetching}
              onClick={() => {
                void chartQuery.refetch();
                void benchmarksQuery.refetch();
              }}
              data-testid="button-refresh-live-market"
              className="h-8 px-3 text-xs border-slate-200 dark:border-border whitespace-nowrap shrink-0"
            >
              <RefreshCw className={cn("w-3.5 h-3.5 mr-1.5", (chartQuery.isFetching || benchmarksQuery.isFetching) && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Active Quote Header */}
        {chartQuery.isLoading ? (
          <div className="space-y-3 animate-pulse">
            <div className="h-6 w-56 bg-slate-200 dark:bg-muted rounded" />
            <div className="h-10 w-40 bg-slate-200 dark:bg-muted rounded" />
            <div className="h-52 w-full bg-slate-100 dark:bg-muted/40 rounded-md" />
          </div>
        ) : chartQuery.isError || !quote ? (
          <div className="border border-slate-200 dark:border-border rounded-md p-6 text-center space-y-2">
            <p className="text-sm font-medium text-slate-800 dark:text-foreground">
              Live quote for {activeSymbol} is currently unavailable
            </p>
            <p className="text-xs text-slate-500 dark:text-muted-foreground">
              The public market feed did not return pricing for this symbol. Try another ticker or refresh shortly.
            </p>
            <Button size="sm" variant="outline" onClick={() => void chartQuery.refetch()}>
              Retry quote
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{quote.symbol}</span>
                  <span aria-hidden="true">·</span>
                  <span>{quote.exchange}</span>
                  <span aria-hidden="true">·</span>
                  <span>{quote.currency}</span>
                  <span aria-hidden="true">·</span>
                  <span>{marketSessionLabel(quote.marketState)}</span>
                </div>
                <h2 className="mt-1 text-lg sm:text-xl font-semibold text-slate-900 dark:text-foreground">
                  {quote.name}
                </h2>
              </div>

              <div className="sm:text-right">
                <p
                  data-testid="text-live-active-price"
                  className="font-mono text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight text-slate-900 dark:text-foreground"
                >
                  {displayPrice !== undefined ? formatMarketPrice(displayPrice, quote.currency) : "—"}
                </p>
                {hoveredPoint ? (
                  <p className="mt-0.5 text-xs font-mono tabular-nums text-slate-500 dark:text-muted-foreground">
                    {formatChartTimestamp(hoveredPoint.isoTime, range)}
                  </p>
                ) : quote.change !== null && quote.changePercent !== null ? (
                  <p
                    className={cn(
                      "mt-0.5 font-mono text-xs font-medium tabular-nums inline-flex items-center gap-1",
                      isPositive ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400",
                    )}
                  >
                    {isPositive ? <TrendingUp className="w-3.5 h-3.5 shrink-0" /> : <TrendingDown className="w-3.5 h-3.5 shrink-0" />}
                    <span>
                      {quote.change >= 0 ? "+" : ""}
                      {quote.change.toFixed(2)} ({quote.changePercent >= 0 ? "+" : ""}
                      {quote.changePercent.toFixed(2)}%) today
                    </span>
                  </p>
                ) : null}
              </div>
            </div>

            {/* Interactive SVG Area Chart */}
            <PriceLineChart
              points={points}
              previousClose={quote.previousClose}
              positive={isPositive}
              range={range}
              currency={quote.currency}
              hoverIndex={hoverIndex}
              onHoverIndex={setHoverIndex}
            />

            {/* Key Quote Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-100 dark:border-border text-xs">
              <div>
                <p className="text-slate-500 dark:text-muted-foreground">Previous Close</p>
                <p className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-foreground">
                  {quote.previousClose !== null ? formatMarketPrice(quote.previousClose, quote.currency) : "—"}
                </p>
              </div>
              <div>
                <p className="text-slate-500 dark:text-muted-foreground">Day Range</p>
                <p className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-foreground">
                  {quote.dayLow !== null && quote.dayHigh !== null
                    ? `${formatMarketPrice(quote.dayLow, quote.currency)} – ${formatMarketPrice(quote.dayHigh, quote.currency)}`
                    : "—"}
                </p>
              </div>
              <div>
                <p className="text-slate-500 dark:text-muted-foreground">52-Week Range</p>
                <p className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-foreground">
                  {quote.fiftyTwoWeekLow !== null && quote.fiftyTwoWeekHigh !== null
                    ? `${formatMarketPrice(quote.fiftyTwoWeekLow, quote.currency)} – ${formatMarketPrice(quote.fiftyTwoWeekHigh, quote.currency)}`
                    : "—"}
                </p>
              </div>
              <div>
                <p className="text-slate-500 dark:text-muted-foreground">Volume</p>
                <p className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-foreground">
                  {formatVolume(quote.volume)}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function PriceLineChart({
  points,
  previousClose,
  positive,
  range,
  currency,
  hoverIndex,
  onHoverIndex,
}: {
  points: { timestamp: number; isoTime: string; close: number }[];
  previousClose: number | null;
  positive: boolean;
  range: MarketChartRange;
  currency: string;
  hoverIndex: number | null;
  onHoverIndex: (idx: number | null) => void;
}) {
  if (points.length < 2) {
    return (
      <div className="h-48 flex items-center justify-center border border-slate-100 dark:border-border rounded-md bg-slate-50/50 dark:bg-muted/10 text-xs text-slate-500">
        Intraday chart points are unavailable for this range.
      </div>
    );
  }

  const width = 760;
  const height = 220;
  const padLeft = 10;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 24;

  const prices = points.map((p) => p.close);
  if (range === "1d" && previousClose !== null && Number.isFinite(previousClose)) {
    prices.push(previousClose);
  }
  const minVal = Math.min(...prices);
  const maxVal = Math.max(...prices);
  const span = maxVal - minVal || Math.max(1, maxVal * 0.01);
  const yMin = minVal - span * 0.08;
  const yMax = maxVal + span * 0.08;

  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const xFor = (i: number) => padLeft + (i / (points.length - 1)) * plotW;
  const yFor = (val: number) => padTop + ((yMax - val) / (yMax - yMin)) * plotH;

  const linePath = points
    .map((pt, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(2)},${yFor(pt.close).toFixed(2)}`)
    .join(" ");
  const areaPath = `${linePath} L${xFor(points.length - 1).toFixed(2)},${(padTop + plotH).toFixed(2)} L${xFor(0).toFixed(2)},${(padTop + plotH).toFixed(2)} Z`;

  const strokeColor = positive ? "#059669" : "#e11d48";
  const gradId = positive ? "marketGradUp" : "marketGradDown";

  const prevY = range === "1d" && previousClose !== null ? yFor(previousClose) : null;
  const activeIdx = hoverIndex !== null && hoverIndex >= 0 && hoverIndex < points.length ? hoverIndex : null;
  const activePt = activeIdx !== null ? points[activeIdx] : null;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    const clamped = Math.max(padLeft, Math.min(padLeft + plotW, relX));
    const idx = Math.round(((clamped - padLeft) / plotW) * (points.length - 1));
    onHoverIndex(Math.max(0, Math.min(points.length - 1, idx)));
  };

  return (
    <div className="relative w-full select-none" data-testid="live-price-chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-52 sm:h-60 overflow-visible cursor-crosshair"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => onHoverIndex(null)}
        role="img"
        aria-label="Live price history chart"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.24" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[0.25, 0.5, 0.75].map((frac) => {
          const y = padTop + plotH * frac;
          return (
            <line
              key={frac}
              x1={padLeft}
              x2={padLeft + plotW}
              y1={y}
              y2={y}
              stroke="currentColor"
              strokeOpacity="0.08"
              strokeWidth="1"
            />
          );
        })}

        {prevY !== null && prevY >= padTop && prevY <= padTop + plotH && (
          <line
            x1={padLeft}
            x2={padLeft + plotW}
            y1={prevY}
            y2={prevY}
            stroke="#64748b"
            strokeDasharray="4 4"
            strokeOpacity="0.55"
            strokeWidth="1"
          />
        )}

        <path d={areaPath} fill={`url(#${gradId})`} />
        <path d={linePath} fill="none" stroke={strokeColor} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

        {activeIdx !== null && activePt && (
          <>
            <line
              x1={xFor(activeIdx)}
              x2={xFor(activeIdx)}
              y1={padTop}
              y2={padTop + plotH}
              stroke="#64748b"
              strokeOpacity="0.45"
              strokeWidth="1"
            />
            <circle cx={xFor(activeIdx)} cy={yFor(activePt.close)} r="4" fill={strokeColor} stroke="#ffffff" strokeWidth="1.5" />
          </>
        )}

        <text x={padLeft} y={height - 4} fontSize="10" fill="currentColor" opacity="0.5">
          {formatChartTimestamp(points[0].isoTime, range)}
        </text>
        <text x={padLeft + plotW} y={height - 4} fontSize="10" fill="currentColor" opacity="0.5" textAnchor="end">
          {formatChartTimestamp(points[points.length - 1].isoTime, range)}
        </text>
      </svg>

      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 mt-1">
        <span>Range low: {formatMarketPrice(Math.min(...points.map((p) => p.close)), currency)}</span>
        <span>Range high: {formatMarketPrice(Math.max(...points.map((p) => p.close)), currency)}</span>
      </div>
    </div>
  );
}

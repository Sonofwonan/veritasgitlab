import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, Loader2, PieChart as PieChartIcon, RefreshCw, Trash2, TrendingUp } from "lucide-react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { formatBalance, type BalanceCurrency } from "@shared/balance-currency";

type WatchlistItem = {
  id: number;
  symbol: string;
  name: string;
  targetAlertPrice: string | null;
};

type LimitOrderItem = {
  id: number;
  accountId: number;
  accountLabel?: string;
  symbol: string;
  side: "buy" | "sell";
  orderType: "limit" | "stop";
  targetPrice: string;
  amount: string | null;
  shares: string | null;
  currency: string;
  status: string;
  executedPrice: string | null;
  failureReason: string | null;
  createdAt: string;
};

type DividendItem = {
  id: number;
  accountId: number;
  accountLabel?: string;
  symbol: string;
  sharesHeld: string;
  dividendPerShare: string;
  grossAmount: string;
  currency: string;
  note: string | null;
  paidAt: string;
};

type PerformanceResponse = {
  hidden?: boolean;
  totalMarketValue: number;
  totalCostBasis: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  totalDividends: number;
  totalCash: number;
  allocation: Array<{
    symbol: string;
    shares: number;
    marketValue: number;
    costBasis: number;
    unrealizedPnl: number;
    unrealizedPnlPercent: number;
    portfolioSharePercent: number;
    currency: string;
  }>;
};

const ALLOCATION_COLORS = ["#0f2942", "#b48a3c", "#2d6a4f", "#457b9d", "#6d597a", "#b56576"];

export function InvestmentsInsightsSection({
  currency,
  forceHideBalances,
  canViewPortfolioPerformance,
  canPlaceLimitOrders,
  onSelectSymbol,
}: {
  currency: BalanceCurrency;
  forceHideBalances: boolean;
  canViewPortfolioPerformance: boolean;
  canPlaceLimitOrders: boolean;
  onSelectSymbol?: (symbol: string) => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [newWatchSymbol, setNewWatchSymbol] = useState("");

  const { data: watchlist = [] } = useQuery<WatchlistItem[]>({
    queryKey: ["/api/investments/watchlist"],
  });

  const { data: orders = [] } = useQuery<LimitOrderItem[]>({
    queryKey: ["/api/investments/orders"],
  });

  const { data: dividends = [] } = useQuery<DividendItem[]>({
    queryKey: ["/api/investments/dividends"],
  });

  const { data: performance } = useQuery<PerformanceResponse>({
    queryKey: ["/api/investments/performance"],
    enabled: canViewPortfolioPerformance,
  });

  const addWatchMutation = useMutation({
    mutationFn: async (symbol: string) => {
      const res = await apiRequest("POST", "/api/investments/watchlist", { symbol });
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/investments/watchlist"] });
      setNewWatchSymbol("");
      toast({ title: "Added to watchlist" });
    },
    onError: (err: Error) => {
      toast({ title: "Watchlist update failed", description: err.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
    },
  });

  const removeWatchMutation = useMutation({
    mutationFn: async (symbol: string) => {
      const res = await apiRequest("DELETE", `/api/investments/watchlist/${encodeURIComponent(symbol)}`);
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/investments/watchlist"] });
    },
  });

  const evaluateOrdersMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/investments/orders/evaluate", {});
      return res.json();
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/api/investments/orders"] });
      qc.invalidateQueries({ queryKey: ["/api/investments"] });
      qc.invalidateQueries({ queryKey: ["/api/accounts"] });
      qc.invalidateQueries({ queryKey: ["/api/investments/performance"] });
      toast({
        title: "Market Trigger Check Complete",
        description:
          data?.executedCount > 0
            ? `${data.executedCount} limit/stop order(s) filled at live market prices.`
            : "No open orders reached their trigger price yet.",
      });
    },
    onError: (err: Error) => {
      toast({ title: "Price check failed", description: err.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
    },
  });

  const cancelOrderMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("DELETE", `/api/investments/orders/${id}`);
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/investments/orders"] });
      toast({ title: "Order cancelled" });
    },
    onError: (err: Error) => {
      toast({ title: "Could not cancel order", description: err.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
    },
  });

  const money = (v: number | string, curr: string = currency) =>
    forceHideBalances ? "••••••" : formatBalance(v, (curr || currency) as BalanceCurrency);

  return (
    <div className="space-y-5">
      {/* Portfolio Performance & Allocation */}
      {canViewPortfolioPerformance && performance && !performance.hidden && !forceHideBalances && (
        <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
          <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
            <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
              <PieChartIcon className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
              Portfolio Performance &amp; Allocation
            </CardTitle>
            <CardDescription className="text-xs">
              Cost basis, unrealized appreciation, cumulative dividends, and asset weighting
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_240px] items-center">
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <p className="text-xs text-slate-500 dark:text-muted-foreground">Securities Value</p>
                  <p className="text-base font-semibold tabular-nums mt-0.5">{money(performance.totalMarketValue)}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-muted-foreground">Cost Basis</p>
                  <p className="text-base font-semibold tabular-nums mt-0.5">{money(performance.totalCostBasis)}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-muted-foreground">Unrealized P&amp;L</p>
                  <p
                    className={cn(
                      "text-base font-semibold tabular-nums mt-0.5",
                      performance.unrealizedPnl >= 0
                        ? "text-emerald-700 dark:text-emerald-400"
                        : "text-rose-700 dark:text-rose-400",
                    )}
                  >
                    {performance.unrealizedPnl >= 0 ? "+" : ""}
                    {money(performance.unrealizedPnl)} ({performance.unrealizedPnlPercent.toFixed(2)}%)
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-muted-foreground">Dividends Earned</p>
                  <p className="text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
                    +{money(performance.totalDividends)}
                  </p>
                </div>
              </div>

              {performance.allocation.length > 0 && (
                <div className="divide-y divide-slate-100 dark:divide-border border-t border-slate-100 dark:border-border">
                  {performance.allocation.map((item, idx) => (
                    <div key={item.symbol} className="py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-xs"
                          style={{ backgroundColor: ALLOCATION_COLORS[idx % ALLOCATION_COLORS.length] }}
                          aria-hidden="true"
                        />
                        <span className="font-mono font-semibold text-slate-900 dark:text-foreground">{item.symbol}</span>
                        <span className="text-slate-500 dark:text-muted-foreground tabular-nums">
                          {item.shares.toFixed(4)} sh · {item.portfolioSharePercent.toFixed(1)}% weight
                        </span>
                      </div>
                      <span className="font-sans font-semibold tabular-nums">{money(item.marketValue, item.currency)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="h-[190px] w-full">
              {performance.allocation.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={performance.allocation}
                      dataKey="marketValue"
                      nameKey="symbol"
                      cx="50%"
                      cy="50%"
                      innerRadius={48}
                      outerRadius={78}
                      paddingAngle={2}
                    >
                      {performance.allocation.map((entry, idx) => (
                        <Cell key={entry.symbol} fill={ALLOCATION_COLORS[idx % ALLOCATION_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(val: any) => formatBalance(Number(val), currency)}
                    />
                  </PieChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-border rounded-md">
                  No allocated positions yet
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Personal Watchlist */}
      <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
        <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
              <Bookmark className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
              Saved Watchlist
            </CardTitle>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newWatchSymbol.trim()) return;
              addWatchMutation.mutate(newWatchSymbol.trim().toUpperCase());
            }}
            className="flex items-center gap-2"
          >
            <Input
              value={newWatchSymbol}
              onChange={(e) => setNewWatchSymbol(e.target.value)}
              placeholder="Add symbol (e.g. NVDA)"
              className="h-9 w-40 text-xs uppercase rounded-md border-slate-200 dark:border-border"
              data-testid="input-watchlist-symbol"
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={addWatchMutation.isPending || !newWatchSymbol.trim()}
              data-testid="button-add-watchlist"
              className="h-9 text-xs"
            >
              Add
            </Button>
          </form>
        </CardHeader>
        <CardContent className="p-4">
          {watchlist.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-muted-foreground">
              Save securities here for quick trade access and chart inspection.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {watchlist.map((item) => (
                <div
                  key={item.id}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-200 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-3 py-1.5 text-xs"
                  data-testid={`watchlist-item-${item.symbol}`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectSymbol?.(item.symbol)}
                    className="font-mono font-semibold text-slate-900 dark:text-foreground hover:text-[var(--site-brand)]"
                  >
                    {item.symbol}
                  </button>
                  <span className="text-slate-500 dark:text-muted-foreground hidden sm:inline">{item.name}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.symbol} from watchlist`}
                    onClick={() => removeWatchMutation.mutate(item.symbol)}
                    className="text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Open Limit & Stop Orders + Dividends */}
      <div className="grid gap-5 lg:grid-cols-2">
        {canPlaceLimitOrders && (
          <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
            <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5 flex flex-row items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
                Limit &amp; Stop Orders
              </CardTitle>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={evaluateOrdersMutation.isPending}
                onClick={() => evaluateOrdersMutation.mutate()}
                data-testid="button-evaluate-limit-orders"
                className="min-h-8 text-xs gap-1.5"
              >
                {evaluateOrdersMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Check Prices Now
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {orders.length === 0 ? (
                <p className="p-5 text-xs text-slate-500 dark:text-muted-foreground">No limit or stop orders placed yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-border">
                  {orders.map((ord) => (
                    <div
                      key={ord.id}
                      data-testid={`limit-order-row-${ord.id}`}
                      className="px-5 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-sm font-medium text-slate-900 dark:text-foreground">
                          <span className="uppercase font-semibold">{ord.side}</span>{" "}
                          <span className="font-mono font-semibold">{ord.symbol}</span>{" "}
                          <span className="text-xs text-slate-500">({ord.orderType})</span>
                        </p>
                        <p className="text-xs text-slate-500 dark:text-muted-foreground tabular-nums">
                          Target {money(ord.targetPrice, ord.currency)}
                          {" · "}
                          {ord.amount ? money(ord.amount, ord.currency) : `${ord.shares} sh`}
                          {" · "}
                          <span className="capitalize font-semibold">{ord.status}</span>
                        </p>
                        {ord.failureReason && (
                          <p className="text-xs text-rose-700 dark:text-rose-400">{ord.failureReason}</p>
                        )}
                      </div>
                      {ord.status === "open" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={cancelOrderMutation.isPending}
                          onClick={() => cancelOrderMutation.mutate(ord.id)}
                          className="min-h-8 text-xs text-rose-700"
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
          <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5">
            <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">
              Dividends &amp; Yield Distributions
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {dividends.length === 0 ? (
              <p className="p-5 text-xs text-slate-500 dark:text-muted-foreground">
                No cash dividends or coupon distributions credited yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-border">
                {dividends.map((d) => (
                  <div key={d.id} className="px-5 py-3.5 flex items-center justify-between gap-3" data-testid={`dividend-row-${d.id}`}>
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium text-slate-900 dark:text-foreground">
                        <span className="font-mono font-semibold">{d.symbol}</span>
                        {d.accountLabel ? ` · ${d.accountLabel}` : ""}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-muted-foreground tabular-nums">
                        {Number(d.sharesHeld).toFixed(4)} sh @ {d.dividendPerShare}/sh · {new Date(d.paidAt).toLocaleDateString()}
                      </p>
                    </div>
                    <span className="font-sans text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                      +{money(d.grossAmount, d.currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function DashboardPerformanceWidget({
  currency,
  forceHideBalances,
  canViewPortfolioPerformance,
}: {
  currency: BalanceCurrency;
  forceHideBalances: boolean;
  canViewPortfolioPerformance: boolean;
}) {
  const { data: performance } = useQuery<PerformanceResponse>({
    queryKey: ["/api/investments/performance"],
    enabled: canViewPortfolioPerformance && !forceHideBalances,
  });

  if (!canViewPortfolioPerformance || forceHideBalances || !performance || performance.hidden || performance.allocation.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Portfolio allocation and performance"
      className="bg-white dark:bg-card border border-slate-200/90 dark:border-border rounded-lg overflow-hidden shadow-xs"
      data-testid="dashboard-performance-widget"
    >
      <div className="px-4 sm:px-6 py-3.5 border-b border-slate-100 dark:border-border flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-sans font-semibold text-sm text-slate-900 dark:text-foreground">Portfolio Allocation</h2>
          <p className="text-xs text-slate-500 dark:text-muted-foreground mt-0.5">
            Unrealized P&amp;L:{" "}
            <span
              className={cn(
                "font-semibold tabular-nums",
                performance.unrealizedPnl >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400",
              )}
            >
              {performance.unrealizedPnl >= 0 ? "+" : ""}
              {formatBalance(performance.unrealizedPnl, currency)} ({performance.unrealizedPnlPercent.toFixed(2)}%)
            </span>
          </p>
        </div>
        <div className="text-xs text-slate-500 dark:text-muted-foreground tabular-nums">
          Dividends: <span className="font-semibold text-emerald-700 dark:text-emerald-400">+{formatBalance(performance.totalDividends, currency)}</span>
        </div>
      </div>
      <div className="p-4 sm:p-6 grid gap-4 md:grid-cols-[minmax(0,1fr)_180px] items-center">
        <div className="divide-y divide-slate-100 dark:divide-border">
          {performance.allocation.slice(0, 5).map((item, idx) => (
            <div key={item.symbol} className="py-2 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-xs shrink-0"
                  style={{ backgroundColor: ALLOCATION_COLORS[idx % ALLOCATION_COLORS.length] }}
                  aria-hidden="true"
                />
                <span className="font-mono font-semibold text-slate-900 dark:text-foreground">{item.symbol}</span>
                <span className="text-slate-500 dark:text-muted-foreground tabular-nums">{item.portfolioSharePercent.toFixed(1)}%</span>
              </div>
              <span className="font-sans font-semibold tabular-nums">{formatBalance(item.marketValue, item.currency as BalanceCurrency)}</span>
            </div>
          ))}
        </div>
        <div className="h-[140px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={performance.allocation}
                dataKey="marketValue"
                nameKey="symbol"
                cx="50%"
                cy="50%"
                innerRadius={36}
                outerRadius={60}
                paddingAngle={2}
              >
                {performance.allocation.map((entry, idx) => (
                  <Cell key={entry.symbol} fill={ALLOCATION_COLORS[idx % ALLOCATION_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip formatter={(val: any) => formatBalance(Number(val), currency)} />
            </PieChart>
          </ResponsiveContainer>
        </div>
      </div>
    </section>
  );
}

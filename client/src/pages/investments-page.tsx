import { useInvestments, useAccounts, useBuyInvestment, useSellInvestment } from "@/hooks/use-finances";
import { DEFAULT_ETF_SYMBOLS, DEFAULT_STOCK_SYMBOLS } from "@shared/market";
import { accountLabel } from "@shared/account-display";
import { accountCurrency, clientBalanceCurrency, formatBalance, type BalanceCurrency } from "@shared/balance-currency";
import { LayoutShell } from "@/components/layout-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useEffect, useMemo, useState } from "react";
import { useFundsAccess } from "@/hooks/use-funds-access";
import { useClientControls } from "@/hooks/use-client-controls";
import { FundsAccessNotice } from "@/components/fees/funds-access-notice";
import { useToast } from "@/hooks/use-toast";
import { TrendingUp, DollarSign, Lock } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useLocation } from "wouter";
import { InfoTip } from "@/components/ui/info-tip";
import { cn } from "@/lib/utils";
import { LiveMarketPanel } from "@/components/market/live-market-panel";
import { formatMarketPrice, useLiveMarketQuotes } from "@/hooks/use-market";
import { resolveEffectiveLiveValuation } from "@shared/client-controls";
import { formatBankingAmountOnBlur, validatePositiveAmount } from "@shared/banking-validation";
import { evaluateHoldingValuation, fxSymbolsNeededForCurrency, resolveClientFxFactor } from "@/lib/live-valuation";

const STOCKS = [...DEFAULT_STOCK_SYMBOLS];
const ETFS = [...DEFAULT_ETF_SYMBOLS];
const ETF_DESCRIPTIONS: Record<string, string> = {
  SPY: "S&P 500 ETF",
  QQQ: "Nasdaq-100 ETF",
  IVV: "Core S&P 500 ETF",
  VOO: "Vanguard S&P 500",
  VTI: "Total Stock Market",
  GLD: "SPDR Gold Shares",
  BND: "Vanguard Total Bond Market",
};
const STOCK_DESCRIPTIONS: Record<string, string> = {
  AAPL: "Apple Inc.",
  MSFT: "Microsoft Corp.",
  NVDA: "NVIDIA Corp.",
  GOOGL: "Alphabet Inc.",
  AMZN: "Amazon.com Inc.",
  TSLA: "Tesla, Inc.",
  JPM: "JPMorgan Chase & Co.",
  "BRK-B": "Berkshire Hathaway",
};

export default function InvestmentsPage() {
  const access = useFundsAccess();
  const { data: investments, isLoading: loadingInv } = useInvestments();
  const { data: accounts } = useAccounts();
  const buyMutation = useBuyInvestment();
  const sellMutation = useSellInvestment();
  const { toast } = useToast();
  const { user } = useAuth();
  const { platform, features } = useClientControls();
  const [, setLocation] = useLocation();
  const initialDepositPending = user?.initialDepositStatus === "pending_review";
  const needsInitialDeposit = user?.initialDepositStatus === "required" || initialDepositPending;
  const kycRequired = Boolean(user?.kycStatus && user.kycStatus !== "verified");

  useEffect(() => {
    if (!features.canViewInvestments) {
      setLocation("/dashboard");
    }
  }, [features.canViewInvestments, setLocation]);

  const initialSymbol = useMemo(() => {
    if (typeof window === "undefined") return "AAPL";
    const param = new URLSearchParams(window.location.search).get("symbol")?.trim().toUpperCase();
    return param || "AAPL";
  }, []);
  const [chartSymbol, setChartSymbol] = useState(initialSymbol);

  // Stock Trading State
  const [selectedSymbol, setSelectedSymbol] = useState("AAPL");
  const [amount, setAmount] = useState("");
  const [shares, setShares] = useState("");
  const [selectedAccount, setSelectedAccount] = useState<string>("");

  // ETF/Fractional Trading State
  const [selectedETF, setSelectedETF] = useState("SPY");
  const [etfAmount, setEtfAmount] = useState("");
  const [etfAccount, setEtfAccount] = useState<string>("");

  const clientCurrency = clientBalanceCurrency(user);
  const liveValuationEnabled = resolveEffectiveLiveValuation(platform, features);
  const formatVal = (v: any, curr: BalanceCurrency = clientCurrency) =>
    features.forceHideBalances ? "••••••" : formatBalance(v, curr);

  const accountById = useMemo(
    () => new Map((accounts || []).map((a) => [a.id, a])),
    [accounts],
  );
  const accountCurrencies = useMemo(
    () => Array.from(new Set((accounts || []).map((a) => accountCurrency(a, user)))),
    [accounts, user],
  );
  const hasMixedCurrencies = useMemo(
    () => accountCurrencies.some((c) => c !== clientCurrency),
    [accountCurrencies, clientCurrency],
  );

  const watchlistSymbols = useMemo(() => {
    const held = (investments ?? []).map((inv) => inv.symbol.toUpperCase());
    const fx = fxSymbolsNeededForCurrency(clientCurrency, accountCurrencies);
    return Array.from(new Set([...STOCKS, ...ETFS, ...held, ...fx]));
  }, [investments, clientCurrency, accountCurrencies]);

  const liveQuotesQuery = useLiveMarketQuotes(
    watchlistSymbols,
    Boolean(user && features.canViewInvestments && !needsInitialDeposit && (hasMixedCurrencies || features.canViewMarketWatch || liveValuationEnabled)),
  );

  const liveQuoteMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof liveQuotesQuery.data>["quotes"][number]>();
    for (const q of liveQuotesQuery.data?.quotes ?? []) {
      map.set(q.symbol.toUpperCase(), q);
    }
    return map;
  }, [liveQuotesQuery.data]);

  const portfolioSummary = useMemo(() => {
    const rows = investments ?? [];
    let marketTotal = 0;
    let costTotal = 0;
    let hasLive = false;
    for (const inv of rows) {
      const hCurr = accountCurrency(accountById.get(inv.accountId), user);
      const val = evaluateHoldingValuation(inv, liveQuoteMap, hCurr, liveValuationEnabled);
      const fx = hCurr === clientCurrency ? 1 : (resolveClientFxFactor(hCurr, clientCurrency, liveQuoteMap) ?? 1);
      marketTotal += val.marketValue * fx;
      costTotal += val.costBasis * fx;
      if (val.isLive) hasLive = true;
    }
    const totalGain = marketTotal - costTotal;
    const totalGainPercent = costTotal > 0 ? (totalGain / costTotal) * 100 : null;
    return { marketTotal, costTotal, totalGain, totalGainPercent, hasLive };
  }, [investments, accountById, user, liveQuoteMap, clientCurrency, liveValuationEnabled]);

  // Trading follows admin platform policy and per-client authorization.
  const tradingEnabled = Boolean(platform.marketTradingEnabled && features.canTradeInvestments);
  const canBuy = tradingEnabled && features.canBuyInvestments;
  const canSell = tradingEnabled && features.canSellInvestments;
  const pricingBlocked = !tradingEnabled;
  const rejectUnpricedOrder = () => {
    toast({ title: "Order unavailable", description: "Orders cannot be placed at this time.", variant: "destructive" });
  };

  // Trading eligibility is independent of Accounts-page presentation groups:
  // trusts display under Business & Trust but can also hold and trade investments.
  const investmentAccounts = useMemo(
    () =>
      (accounts || []).filter(
        (a: any) =>
          !a.isHiddenFromClient &&
          ['Brokerage Account', 'Traditional IRA', 'Roth IRA', '401(k) / 403(b)', '529 Savings Plan', 'Trust Account'].includes(a.accountType),
      ),
    [accounts],
  );

  const selectedStockAccObj = useMemo(
    () => investmentAccounts.find((a) => String(a.id) === selectedAccount) || null,
    [investmentAccounts, selectedAccount],
  );
  const stockAccCurrency = selectedStockAccObj ? accountCurrency(selectedStockAccObj, user) : clientCurrency;
  const stockAccTradingBlocked = Boolean((selectedStockAccObj as any)?.isFrozen || (selectedStockAccObj as any)?.blockTrading);

  const selectedEtfAccObj = useMemo(
    () => investmentAccounts.find((a) => String(a.id) === etfAccount) || null,
    [investmentAccounts, etfAccount],
  );
  const etfAccCurrency = selectedEtfAccObj ? accountCurrency(selectedEtfAccObj, user) : clientCurrency;
  const etfAccTradingBlocked = Boolean((selectedEtfAccObj as any)?.isFrozen || (selectedEtfAccObj as any)?.blockTrading);

  const handleBuy = () => {
    if (access.blocked) return;
    if (pricingBlocked || !canBuy) return rejectUnpricedOrder();
    if (!selectedAccount) {
      toast({ title: "Select an account", variant: "destructive" });
      return;
    }
    if (stockAccTradingBlocked) {
      toast({ title: "Trading paused", description: "Trading is disabled on the selected account.", variant: "destructive" });
      return;
    }
    const amtCheck = validatePositiveAmount(amount, { label: "Order amount", max: features.maxTradeAmount ?? undefined });
    if (!amtCheck.valid) {
      toast({ title: "Invalid order amount", description: amtCheck.message, variant: "destructive" });
      return;
    }
    setAmount(amtCheck.formatted);
    buyMutation.mutate({
      accountId: parseInt(selectedAccount),
      symbol: selectedSymbol,
      amount: amtCheck.canonical
    }, {
      onSuccess: () => {
        toast({ title: "Purchase Successful", description: `Bought ${formatVal(amtCheck.canonical, stockAccCurrency)} of ${selectedSymbol}` });
        setAmount("");
      },
      onError: (err) => {
        toast({ title: "Failed", description: err.message, variant: "destructive" });
      }
    });
  };

  const handleSell = () => {
    if (access.blocked) return;
    if (pricingBlocked || !canSell) return rejectUnpricedOrder();
    if (!selectedAccount) {
      toast({ title: "Select an account", variant: "destructive" });
      return;
    }
    if (stockAccTradingBlocked) {
      toast({ title: "Trading paused", description: "Trading is disabled on the selected account.", variant: "destructive" });
      return;
    }
    const sharesNum = Number(shares);
    if (!shares.trim() || !Number.isFinite(sharesNum) || sharesNum <= 0) {
      toast({ title: "Enter share quantity", description: "Shares to sell must be greater than zero.", variant: "destructive" });
      return;
    }
    sellMutation.mutate({
      accountId: parseInt(selectedAccount),
      symbol: selectedSymbol,
      shares: shares
    }, {
      onSuccess: () => {
        toast({ title: "Sale Successful", description: `Sold ${shares} shares of ${selectedSymbol}` });
        setShares("");
      },
      onError: (err) => {
        toast({ title: "Failed", description: err.message, variant: "destructive" });
      }
    });
  };

  const handleFractionalBuy = () => {
    if (access.blocked) return;
    if (pricingBlocked || !canBuy) return rejectUnpricedOrder();
    if (!etfAccount) {
      toast({ title: "Select an account", variant: "destructive" });
      return;
    }
    if (etfAccTradingBlocked) {
      toast({ title: "Trading paused", description: "Trading is disabled on the selected account.", variant: "destructive" });
      return;
    }
    const amtCheck = validatePositiveAmount(etfAmount, { label: "Investment amount", max: features.maxTradeAmount ?? undefined });
    if (!amtCheck.valid) {
      toast({ title: "Invalid order amount", description: amtCheck.message, variant: "destructive" });
      return;
    }
    setEtfAmount(amtCheck.formatted);
    buyMutation.mutate(
      {
        accountId: parseInt(etfAccount, 10),
        symbol: selectedETF,
        amount: amtCheck.canonical,
      },
      {
        onSuccess: () => {
          toast({ title: "Purchase Successful", description: `Bought ${formatVal(amtCheck.canonical, etfAccCurrency)} of ${selectedETF}` });
          setEtfAmount("");
        },
        onError: (err) => {
          toast({ title: "Failed", description: err.message, variant: "destructive" });
        },
      },
    );
  };

  if (!features.canViewInvestments) {
    return null;
  }

  return (
    <LayoutShell>
      <FundsAccessNotice />
      <div className="space-y-5">
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 px-0.5">
          <div>
            <h1 className="font-sans text-[28px] sm:text-[32px] font-semibold tracking-tight text-slate-900 dark:text-foreground">
              Wealth &amp; Custody
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">
              Live exchange quotes, market charts, and recorded custody positions
            </p>
          </div>
          {features.canViewFixedTerms && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLocation("/fixed-terms")}
              className="border-slate-200 dark:border-border bg-white dark:bg-card text-xs gap-1.5 whitespace-nowrap shrink-0"
              data-testid="button-goto-fixed-terms"
            >
              <Lock className="w-3.5 h-3.5 text-[var(--site-brand)] dark:text-primary" />
              <span>Fixed-Term &amp; Locked Plans (7M–30Y)</span>
            </Button>
          )}
        </header>

        {needsInitialDeposit ? (
          <div
            className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 shadow-xs"
            data-testid="investments-activation-notice"
          >
            <div className="flex items-center gap-3 text-sm text-slate-700 dark:text-foreground">
              <Lock className="w-4 h-4 text-[var(--site-brand)] dark:text-primary shrink-0" />
              <span>
                {kycRequired
                  ? "Complete KYC verification first before submitting your initial deposit to unlock investing."
                  : initialDepositPending
                    ? "Initial deposit pending review — investing unlocks after verification."
                    : "Complete your initial deposit to unlock portfolio investing."}
              </span>
              <InfoTip
                label="Investing activation notice"
                content={
                  kycRequired
                    ? "New enrollments must complete KYC identity verification first, followed by an initial deposit, before unlocking full account features."
                    : "Your portfolio investments unlock automatically once an administrator verifies your initial deposit."
                }
              />
            </div>
            <Button
              size="sm"
              onClick={() => setLocation(kycRequired ? "/settings?tab=kyc" : "/transfers?tab=deposit")}
              className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md text-xs whitespace-nowrap shrink-0"
            >
              {kycRequired
                ? "Complete KYC Verification"
                : initialDepositPending
                  ? "View Deposit"
                  : "Make Initial Deposit"}
            </Button>
          </div>
        ) : (
          <div className="space-y-6">
            {features.canViewMarketWatch && (
              <LiveMarketPanel
                activeSymbol={chartSymbol}
                onSelectSymbol={(sym) => {
                  setChartSymbol(sym);
                  if (STOCKS.includes(sym as (typeof STOCKS)[number])) setSelectedSymbol(sym);
                  if (ETFS.includes(sym as (typeof ETFS)[number])) setSelectedETF(sym);
                }}
                enabled={Boolean(user && features.canViewInvestments && features.canViewMarketWatch && !needsInitialDeposit)}
              />
            )}

          <Tabs defaultValue="stocks" className="w-full">
            <TabsList className="grid w-full sm:w-auto sm:inline-grid grid-cols-3 mb-5 bg-slate-200/60 dark:bg-muted/40 p-1 rounded-lg">
              <TabsTrigger value="stocks" aria-label="Stocks" className="gap-2 text-xs sm:text-sm rounded-md whitespace-nowrap">
                <TrendingUp className="w-3.5 h-3.5" />
                <span>Stocks</span>
              </TabsTrigger>
              <TabsTrigger value="etfs" aria-label="ETFs" className="gap-2 text-xs sm:text-sm rounded-md whitespace-nowrap">
                <DollarSign className="w-3.5 h-3.5" />
                <span>ETFs</span>
              </TabsTrigger>
              <TabsTrigger value="cash" aria-label="Cash" className="gap-2 text-xs sm:text-sm rounded-md whitespace-nowrap">
                <DollarSign className="w-3.5 h-3.5" />
                <span>Cash</span>
              </TabsTrigger>
            </TabsList>

            {/* Stock Trading */}
            <TabsContent value="stocks" className="space-y-6">
              <div className={cn("grid gap-5 items-start", tradingEnabled && "lg:grid-cols-3")}>
                {/* Order Entry Panel (only rendered when trading enabled) */}
                {tradingEnabled && (
                <div className="min-w-0 lg:col-span-1">
                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                    <div className="bg-slate-50/75 dark:bg-muted/20 p-5 border-b border-slate-100 dark:border-border">
                      <div className="flex justify-between items-start mb-3">
                        <div>
                          <p className="text-[11px] font-medium text-slate-500 dark:text-muted-foreground">Equity Custody</p>
                          <h2 className="text-xl font-semibold text-slate-900 dark:text-foreground mt-0.5">{selectedSymbol}</h2>
                        </div>
                        {(() => {
                          const q = liveQuoteMap.get(selectedSymbol);
                          if (!q) return null;
                          const up = (q.changePercent ?? 0) >= 0;
                          return (
                            <div className="text-right">
                              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                {formatMarketPrice(q.price, q.currency)}
                              </p>
                              {q.changePercent !== null && (
                                <p className={cn("font-mono text-[11px] tabular-nums", up ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                                  {up ? "+" : ""}{q.changePercent.toFixed(2)}%
                                </p>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      <Select value={selectedSymbol} onValueChange={(val) => { setSelectedSymbol(val); setChartSymbol(val); }}>
                        <SelectTrigger className="bg-white dark:bg-background h-10 rounded-md border-slate-200 dark:border-border">
                          <SelectValue placeholder="Select Stock" />
                        </SelectTrigger>
                        <SelectContent>
                          {STOCKS.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>

                    <CardContent className="p-5">
                      <div className="mb-4">
                        <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground mb-1.5 block">Source Account</Label>
                        <Select value={selectedAccount} onValueChange={setSelectedAccount}>
                          <SelectTrigger className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background">
                            <SelectValue placeholder="Select Account" />
                          </SelectTrigger>
                          <SelectContent>
                            {investmentAccounts.map(a => {
                              const acctCurr = accountCurrency(a, user);
                              return (
                                <SelectItem key={a.id} value={a.id.toString()}>
                                  {accountLabel(a)} ({formatVal(a.balance, acctCurr)})
                                </SelectItem>
                              );
                            })}
                          </SelectContent>
                        </Select>
                      </div>

                      {stockAccTradingBlocked && (
                        <div className="mb-4 rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                          Trading is currently paused on this account.
                        </div>
                      )}

                      <Tabs defaultValue={canBuy ? "buy" : "sell"} className="w-full">
                        <TabsList className={cn("grid w-full mb-4 bg-slate-100 dark:bg-muted/40 rounded-md p-1", canBuy && canSell ? "grid-cols-2" : "grid-cols-1")}>
                          {canBuy && <TabsTrigger value="buy" className="rounded-sm text-xs">Buy</TabsTrigger>}
                          {canSell && <TabsTrigger value="sell" className="rounded-sm text-xs">Sell</TabsTrigger>}
                        </TabsList>

                        {canBuy && (
                        <TabsContent value="buy" className="space-y-4">
                          <div className="space-y-1.5">
                            <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Amount ({stockAccCurrency})</Label>
                            <Input
                              type="text"
                              inputMode="decimal"
                              placeholder="0.00"
                              className="h-10 rounded-md border-slate-200 dark:border-border tabular-nums"
                              value={amount}
                              onChange={e => setAmount(e.target.value)}
                              onBlur={() => setAmount(prev => formatBankingAmountOnBlur(prev))}
                            />
                            {features.maxTradeAmount !== null && (
                              <p className="text-[11px] text-slate-600 dark:text-muted-foreground">
                                Max single order: {formatBalance(features.maxTradeAmount, stockAccCurrency)}
                              </p>
                            )}
                          </div>
                          <Button
                            data-funds-action=""
                            className="w-full bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md"
                            onClick={handleBuy}
                            disabled={(pricingBlocked && !access.blocked) || stockAccTradingBlocked || buyMutation.isPending}
                          >
                            {buyMutation.isPending ? "Processing..." : "Buy Stock"}
                          </Button>
                        </TabsContent>
                        )}

                        {canSell && (
                        <TabsContent value="sell" className="space-y-4">
                          <div className="space-y-1.5">
                            <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Shares</Label>
                            <Input
                              type="number"
                              placeholder="0"
                              className="h-10 rounded-md border-slate-200 dark:border-border tabular-nums"
                              value={shares}
                              onChange={e => setShares(e.target.value)}
                            />
                          </div>
                          <Button
                            data-funds-action=""
                            className="w-full bg-rose-800 hover:bg-rose-900 text-white rounded-md"
                            onClick={handleSell}
                            disabled={(pricingBlocked && !access.blocked) || stockAccTradingBlocked || sellMutation.isPending}
                          >
                            {sellMutation.isPending ? "Processing..." : "Sell Shares"}
                          </Button>
                        </TabsContent>
                        )}
                      </Tabs>
                    </CardContent>
                  </Card>
                </div>
                )}

                {/* Portfolio Table & Live Equities */}
                <div className={cn("min-w-0 space-y-5", tradingEnabled && "lg:col-span-2")}>
                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                    <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">Current Holdings</CardTitle>
                        <CardDescription className="text-xs">
                          {liveValuationEnabled
                            ? `Mark-to-market portfolio value in ${clientCurrency} alongside live exchange quotes`
                            : "Recorded custody positions alongside live exchange quotes"}
                        </CardDescription>
                      </div>
                      {(investments?.length ?? 0) > 0 && (
                        <div className="flex flex-wrap items-center gap-4 text-right">
                          <div>
                            <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-muted-foreground">Portfolio Value</p>
                            <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground" data-testid="text-investments-portfolio-total">
                              {formatVal(portfolioSummary.marketTotal)}
                            </p>
                          </div>
                          {!features.forceHideBalances && features.canViewPortfolioPerformance && portfolioSummary.hasLive && portfolioSummary.totalGainPercent !== null && (
                            <div>
                              <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-muted-foreground">Unrealized P&amp;L</p>
                              <p className={cn(
                                "font-mono text-xs font-semibold tabular-nums",
                                portfolioSummary.totalGain >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400",
                              )}>
                                {portfolioSummary.totalGain >= 0 ? "+" : ""}{formatBalance(portfolioSummary.totalGain, clientCurrency)} ({portfolioSummary.totalGain >= 0 ? "+" : ""}{portfolioSummary.totalGainPercent.toFixed(2)}%)
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </CardHeader>
                    <CardContent className="p-0 overflow-x-auto">
                      {loadingInv ? (
                        <p className="text-center py-10 text-xs text-slate-500 dark:text-muted-foreground">Loading portfolio...</p>
                      ) : investments && investments.length > 0 ? (
                        <Table>
                          <TableHeader>
                            <TableRow className="border-slate-100 dark:border-border">
                              <TableHead className="text-xs">Symbol</TableHead>
                              <TableHead className="text-xs text-right">Shares</TableHead>
                              <TableHead className="text-xs text-right">Avg Price</TableHead>
                              <TableHead className="text-xs text-right">Live Quote</TableHead>
                              <TableHead className="text-xs text-right">{hasMixedCurrencies ? "Mark Price" : `Mark Price (${clientCurrency})`}</TableHead>
                              <TableHead className="text-xs text-right">{hasMixedCurrencies ? "Market Value" : `Market Value (${clientCurrency})`}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {investments.map((inv) => {
                              const holdingCurr = accountCurrency(accountById.get(inv.accountId), user);
                              const valuation = evaluateHoldingValuation(inv, liveQuoteMap, holdingCurr, liveValuationEnabled);
                              const liveQuote = valuation.quote ?? liveQuoteMap.get(inv.symbol.toUpperCase());
                              const up = (liveQuote?.changePercent ?? 0) >= 0;
                              const pnlUp = (valuation.gainLoss ?? 0) >= 0;
                              return (
                                <TableRow
                                  key={inv.id}
                                  className="border-slate-100 dark:border-border/50 cursor-pointer hover:bg-slate-50/80 dark:hover:bg-muted/30"
                                  onClick={() => setChartSymbol(inv.symbol.toUpperCase())}
                                >
                                  <TableCell className="font-semibold text-slate-900 dark:text-foreground">
                                    <div className="inline-flex items-center gap-1.5 flex-wrap">
                                      <span>{inv.symbol}</span>
                                      {holdingCurr !== clientCurrency && (
                                        <span className="text-[10px] font-mono font-medium text-slate-500 dark:text-muted-foreground">
                                          {holdingCurr}
                                        </span>
                                      )}
                                      {valuation.isLive && (
                                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                                          Live
                                        </span>
                                      )}
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-right font-sans text-xs tabular-nums">{features.forceHideBalances ? "••••" : Number(inv.shares).toFixed(4)}</TableCell>
                                  <TableCell className="text-right text-xs tabular-nums">{formatBalance(inv.purchasePrice, holdingCurr)}</TableCell>
                                  <TableCell className="text-right font-mono text-xs tabular-nums">
                                    {liveQuote ? (
                                      <div className="inline-flex flex-col items-end">
                                        <span className="text-slate-900 dark:text-foreground">{formatMarketPrice(liveQuote.price, liveQuote.currency)}</span>
                                        {liveQuote.changePercent !== null && (
                                          <span className={cn("text-[11px]", up ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                                            {up ? "+" : ""}{liveQuote.changePercent.toFixed(2)}%
                                          </span>
                                        )}
                                      </div>
                                    ) : "—"}
                                  </TableCell>
                                  <TableCell className="text-right text-xs tabular-nums">
                                    {formatBalance(valuation.unitPrice, holdingCurr)}
                                  </TableCell>
                                  <TableCell className="text-right font-semibold text-xs tabular-nums text-slate-900 dark:text-foreground">
                                    <div className="inline-flex flex-col items-end">
                                      <span>{formatVal(valuation.marketValue, holdingCurr)}</span>
                                      {features.canViewPortfolioPerformance && !features.forceHideBalances && valuation.isLive && valuation.gainLoss !== null && valuation.gainLossPercent !== null && (
                                        <span className={cn("text-[11px] font-mono", pnlUp ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                                          {pnlUp ? "+" : ""}{formatBalance(valuation.gainLoss, holdingCurr)} ({pnlUp ? "+" : ""}{valuation.gainLossPercent.toFixed(2)}%)
                                        </span>
                                      )}
                                    </div>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      ) : (
                        <p className="text-center py-12 text-xs text-slate-500 dark:text-muted-foreground">No holdings yet</p>
                      )}
                    </CardContent>
                  </Card>

                  {features.canViewMarketWatch && (
                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                    <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                      <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">Live Equities Watchlist</CardTitle>
                      <CardDescription className="text-xs">Select any equity to inspect its intraday and historical chart</CardDescription>
                    </CardHeader>
                    <CardContent className="p-0 divide-y divide-slate-100 dark:divide-border/50">
                      {STOCKS.map((sym) => {
                        const q = liveQuoteMap.get(sym);
                        const up = (q?.changePercent ?? 0) >= 0;
                        return (
                          <button
                            key={sym}
                            type="button"
                            onClick={() => {
                              setChartSymbol(sym);
                              setSelectedSymbol(sym);
                            }}
                            className="w-full text-left flex items-center justify-between gap-4 px-5 py-3 hover:bg-slate-50/80 dark:hover:bg-muted/30 transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="font-mono font-semibold text-sm text-slate-900 dark:text-foreground">{sym}</p>
                              <p className="text-xs text-slate-500 dark:text-muted-foreground truncate">
                                {q?.name || STOCK_DESCRIPTIONS[sym] || sym}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                {q ? formatMarketPrice(q.price, q.currency) : "Loading..."}
                              </p>
                              {q && q.changePercent !== null && (
                                <p className={cn("font-mono text-xs tabular-nums", up ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                                  {up ? "+" : ""}{q.changePercent.toFixed(2)}%
                                </p>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </CardContent>
                  </Card>
                  )}
                </div>
              </div>
            </TabsContent>

            {/* ETF/Fractional Trading */}
            <TabsContent value="etfs" className="space-y-6">
              <div className={cn("grid gap-5 items-start", canBuy && features.canViewMarketWatch && "lg:grid-cols-3")}>
                {canBuy && (
                <div className="lg:col-span-1">
                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                    <div className="bg-slate-50/75 dark:bg-muted/20 p-5 border-b border-slate-100 dark:border-border">
                      <div className="flex justify-between items-start mb-3">
                        <div>
                          <p className="text-[11px] font-medium text-slate-500 dark:text-muted-foreground">Index &amp; Fund Custody</p>
                          <h2 className="text-xl font-semibold text-slate-900 dark:text-foreground mt-0.5">{selectedETF}</h2>
                        </div>
                      </div>

                      <Select value={selectedETF} onValueChange={(val) => { setSelectedETF(val); setChartSymbol(val); }}>
                        <SelectTrigger className="bg-white dark:bg-background h-10 rounded-md border-slate-200 dark:border-border">
                          <SelectValue placeholder="Select ETF" />
                        </SelectTrigger>
                        <SelectContent>
                          {ETFS.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>

                    <CardContent className="p-5 space-y-4">
                      <div>
                        <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground mb-1.5 block">Account</Label>
                        <Select value={etfAccount} onValueChange={setEtfAccount}>
                          <SelectTrigger className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background">
                            <SelectValue placeholder="Select Account" />
                          </SelectTrigger>
                          <SelectContent>
                            {investmentAccounts.map(a => {
                              const acctCurr = accountCurrency(a, user);
                              return (
                                <SelectItem key={a.id} value={a.id.toString()}>
                                  {accountLabel(a)} ({formatVal(a.balance, acctCurr)})
                                </SelectItem>
                              );
                            })}
                          </SelectContent>
                        </Select>
                      </div>

                      {etfAccTradingBlocked && (
                        <div className="rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                          Trading is currently paused on this account.
                        </div>
                      )}

                      <div>
                        <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground mb-1.5 block">Invest Amount ({etfAccCurrency})</Label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="0.00"
                          className="h-10 rounded-md border-slate-200 dark:border-border tabular-nums"
                          value={etfAmount}
                          onChange={e => setEtfAmount(e.target.value)}
                          onBlur={() => setEtfAmount(prev => formatBankingAmountOnBlur(prev))}
                        />
                        {features.maxTradeAmount !== null && (
                          <p className="mt-1 text-[11px] text-slate-600 dark:text-muted-foreground">
                            Max single order: {formatBalance(features.maxTradeAmount, etfAccCurrency)}
                          </p>
                        )}
                      </div>

                      <Button
                        data-funds-action=""
                        className="w-full bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md"
                        onClick={handleFractionalBuy}
                        disabled={(pricingBlocked && !access.blocked) || etfAccTradingBlocked || buyMutation.isPending}
                      >
                        {buyMutation.isPending ? "Processing..." : "Buy Fractional Shares"}
                      </Button>
                    </CardContent>
                  </Card>
                </div>
                )}

                {features.canViewMarketWatch ? (
                <div className={cn(canBuy && "lg:col-span-2")}>
                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                    <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                      <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">Live ETF Quotes</CardTitle>
                      <CardDescription className="text-xs">Index and fixed-income ETFs with live market pricing</CardDescription>
                    </CardHeader>
                    <CardContent className="p-0 divide-y divide-slate-100 dark:divide-border/50">
                      {ETFS.map(sym => {
                        const q = liveQuoteMap.get(sym);
                        const up = (q?.changePercent ?? 0) >= 0;
                        return (
                          <button
                            key={sym}
                            type="button"
                            onClick={() => {
                              setSelectedETF(sym);
                              setChartSymbol(sym);
                            }}
                            className="w-full text-left flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-slate-50/80 dark:hover:bg-muted/30 transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="font-mono font-semibold text-sm text-slate-900 dark:text-foreground">{sym}</p>
                              <p className="text-xs text-slate-500 dark:text-muted-foreground truncate">
                                {q?.name || ETF_DESCRIPTIONS[sym] || sym}
                              </p>
                            </div>
                            <div className="flex items-center gap-4 shrink-0">
                              <div className="text-right">
                                <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                  {q ? formatMarketPrice(q.price, q.currency) : "Loading..."}
                                </p>
                                {q && q.changePercent !== null && (
                                  <p className={cn("font-mono text-xs tabular-nums", up ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                                    {up ? "+" : ""}{q.changePercent.toFixed(2)}%
                                  </p>
                                )}
                              </div>
                              {chartSymbol === sym && (
                                <span className="text-xs font-medium text-[var(--site-brand)] dark:text-primary">Selected</span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </CardContent>
                  </Card>
                </div>
                ) : (
                  !canBuy && (
                    <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs p-6 text-center text-xs text-slate-500 dark:text-muted-foreground">
                      Market watch quotes are hidden under your current account configuration.
                    </Card>
                  )
                )}
              </div>
            </TabsContent>

            {/* Cash Management */}
            <TabsContent value="cash" className="space-y-6">
              <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                  <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">Cash Positions</CardTitle>
                  <CardDescription className="text-xs">Cash balances held in your investment accounts.</CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                  <Table>
                    <TableHeader>
                      <TableRow className="border-slate-100 dark:border-border">
                        <TableHead className="text-xs">Account</TableHead>
                        <TableHead className="text-xs text-right">Cash Balance</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {investmentAccounts.map(a => {
                        const balance = Number(a.balance);
                        const acctCurr = accountCurrency(a, user);
                        return (
                          <TableRow key={a.id} className="border-slate-100 dark:border-border/50">
                            <TableCell className="text-sm font-medium text-slate-900 dark:text-foreground">
                              {accountLabel(a)}
                              {acctCurr !== clientCurrency && (
                                <span className="ml-2 text-xs font-mono text-slate-500 dark:text-muted-foreground">{acctCurr}</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right font-sans text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">{formatVal(balance, acctCurr)}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
          </div>
        )}
      </div>
    </LayoutShell>
  );
}

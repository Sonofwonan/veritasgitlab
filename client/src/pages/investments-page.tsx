import { useInvestments, useAccounts, useBuyInvestment, useSellInvestment } from "@/hooks/use-finances";
import {
  useFixedTermPositions,
  useFixedTermProducts,
  useRedeemMaturedFixedTerm,
  useRequestEarlyExitFixedTerm,
  useRequestHoldingEarlyRelease,
  useSubscribeFixedTerm,
  useToggleFixedTermAutoRenew,
} from "@/hooks/use-fixed-terms";
import { DEFAULT_ETF_SYMBOLS, DEFAULT_STOCK_SYMBOLS } from "@shared/market";
import { accountLabel } from "@shared/account-display";
import { accountCurrency, clientBalanceCurrency, formatBalance, type BalanceCurrency } from "@shared/balance-currency";
import {
  DEFAULT_EARLY_RELEASE_POLICY,
  FIXED_TERM_CATEGORY_LABELS,
  FIXED_TERM_STATUS_LABELS,
  addMonthsUtc,
  calculateHoldingEarlyExitPenalty,
  formatCompactRemainingCountdown,
  formatCompactTermShort,
  type FixedTermPosition,
  type FixedTermProduct,
} from "@shared/fixed-terms";
import type { InvestmentOrderRecord, TaxLotRecord, WatchlistItemRecord } from "@shared/wealth-automation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@shared/routes";
import { apiRequest } from "@/lib/queryClient";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, PieChart, Pie, Cell } from "recharts";
import { LayoutShell } from "@/components/layout-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useEffect, useMemo, useState } from "react";
import { useFundsAccess } from "@/hooks/use-funds-access";
import { useClientControls } from "@/hooks/use-client-controls";
import { FundsAccessNotice } from "@/components/fees/funds-access-notice";
import { useToast } from "@/hooks/use-toast";
import {
  TrendingUp,
  DollarSign,
  Lock,
  Info,
  Clock,
  MessageSquare,
  ArrowUpRight,
  ShieldCheck,
  BookmarkPlus,
  Trash2,
  XCircle,
  Layers,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useLocation } from "wouter";
import { InfoTip } from "@/components/ui/info-tip";
import { cn } from "@/lib/utils";
import { LiveMarketPanel } from "@/components/market/live-market-panel";
import { formatMarketPrice, useLiveMarketQuotes } from "@/hooks/use-market";
import { resolveEffectiveLiveValuation } from "@shared/client-controls";
import { formatBankingAmountOnBlur, validatePositiveAmount } from "@shared/banking-validation";
import { evaluateHoldingValuation, fxSymbolsNeededForCurrency, resolveClientFxFactor } from "@/lib/live-valuation";
import { useLanguage } from "@/lib/i18n";

const ALLOCATION_PALETTE = ["#0A1D37", "#0F766E", "#1D4ED8", "#B45309", "#6D28D9", "#0369A1"];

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

const STARTER_PICKS = [
  { symbol: "AAPL", name: "Apple Inc.", type: "stock" as const },
  { symbol: "MSFT", name: "Microsoft Corp.", type: "stock" as const },
  { symbol: "SPY", name: "S&P 500 ETF", type: "etf" as const },
  { symbol: "VOO", name: "Vanguard S&P 500", type: "etf" as const },
];

function isLotCurrentlyLocked(inv: { fixedTermLocked?: boolean | null; fixedTermMaturityDate?: string | Date | null }): boolean {
  if (!inv.fixedTermLocked) return false;
  if (!inv.fixedTermMaturityDate) return true;
  return new Date(inv.fixedTermMaturityDate).getTime() > Date.now();
}

function formatDateIsoShort(dt: string | Date | null | undefined): string {
  if (!dt) return "—";
  const d = new Date(dt);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 10);
}

function FixedTermLockInfoPopover({
  inv,
  holdingCurrency,
  defaultPenaltyPercent,
  canRequestEarlyRelease,
  onRequestEarlyRelease,
  onContactSupport,
}: {
  inv: {
    id: number;
    symbol: string;
    fixedTermLabel?: string | null;
    fixedTermMonths?: number | null;
    fixedTermApy?: string | null;
    fixedTermStartDate?: string | Date | null;
    fixedTermMaturityDate?: string | Date | null;
    fixedTermLocked?: boolean | null;
    fixedTermAdminNotes?: string | null;
    earlyReleaseStatus?: string | null;
    earlyReleaseReason?: string | null;
    earlyReleaseRequestedAt?: string | Date | null;
    earlyReleaseDecisionReason?: string | null;
    earlyWithdrawalAllowed?: boolean | null;
    earlyPenaltyPercent?: string | number | null;
    earlyReleasePenaltyWaived?: boolean | null;
    earlyReleasePenaltyAmount?: string | number | null;
    earlyReleasePenaltyCurrency?: string | null;
  };
  holdingCurrency: BalanceCurrency;
  defaultPenaltyPercent: number;
  canRequestEarlyRelease: boolean;
  onRequestEarlyRelease: () => void;
  onContactSupport: () => void;
}) {
  const hasTerm = Boolean(inv.fixedTermMonths != null || inv.fixedTermMaturityDate);
  const countdown = hasTerm ? formatCompactRemainingCountdown(inv.fixedTermMaturityDate) : null;
  const termShort = inv.fixedTermMonths != null ? formatCompactTermShort(inv.fixedTermMonths) : null;
  const lockedActive = Boolean(inv.fixedTermLocked && (!countdown || !countdown.isMatured));
  const earlyStatus = inv.earlyReleaseStatus ?? "none";
  const earlyAllowed = inv.earlyWithdrawalAllowed !== false;
  const penaltyPct = Number(inv.earlyPenaltyPercent ?? defaultPenaltyPercent);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          aria-label={`Fixed-term details for ${inv.symbol}`}
          data-testid={`button-holding-term-info-${inv.symbol}`}
          className="inline-flex h-5 w-5 items-center justify-center rounded-full text-slate-400 hover:text-[var(--site-brand)] hover:bg-slate-100 dark:hover:bg-muted transition-colors shrink-0"
        >
          <Info className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        onClick={(e) => e.stopPropagation()}
        className="w-80 p-4 border-slate-200 dark:border-border bg-white dark:bg-card text-slate-900 dark:text-foreground shadow-lg rounded-lg"
      >
        {hasTerm ? (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-muted-foreground">
                  Fixed-Term Custody
                </p>
                <p className="text-sm font-semibold text-slate-900 dark:text-foreground mt-0.5 truncate">
                  {inv.fixedTermLabel || `${termShort ?? ""} Fixed Term`}
                </p>
              </div>
              <span
                className={cn(
                  "text-[11px] font-semibold px-2 py-0.5 rounded shrink-0",
                  lockedActive
                    ? "bg-amber-50 text-amber-800 border border-amber-200/80 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800/60"
                    : "bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/60",
                )}
              >
                {lockedActive ? "Locked" : countdown?.isMatured ? "Matured" : "Unlocked"}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-md border border-slate-100 dark:border-border bg-slate-50/80 dark:bg-muted/25 p-2.5 text-xs">
              <div>
                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Term</p>
                <p className="font-mono font-semibold text-slate-900 dark:text-foreground tabular-nums">
                  {termShort ?? "—"}{inv.fixedTermMonths != null ? ` (${inv.fixedTermMonths}M)` : ""}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Remaining</p>
                <p className="font-mono font-semibold text-slate-900 dark:text-foreground tabular-nums">
                  {countdown ? `${countdown.compact} (${countdown.totalDays}d)` : "—"}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Start Date</p>
                <p className="font-mono text-slate-800 dark:text-foreground tabular-nums">
                  {formatDateIsoShort(inv.fixedTermStartDate)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Maturity</p>
                <p className="font-mono font-semibold text-slate-900 dark:text-foreground tabular-nums">
                  {formatDateIsoShort(inv.fixedTermMaturityDate)}
                </p>
              </div>
              {inv.fixedTermApy && (
                <div className="col-span-2 pt-1 border-t border-slate-200/60 dark:border-border/60 flex items-center justify-between">
                  <span className="text-[11px] text-slate-500 dark:text-muted-foreground">Reference Rate</span>
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {Number(inv.fixedTermApy).toFixed(2)}% APY
                  </span>
                </div>
              )}
              <div className="col-span-2 pt-1 border-t border-slate-200/60 dark:border-border/60 flex items-center justify-between">
                <span className="text-[11px] text-slate-500 dark:text-muted-foreground">Early Release Terms</span>
                <span className="font-mono font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                  {earlyAllowed ? `${penaltyPct.toFixed(2)}% Exit Fee` : "Restricted"}
                </span>
              </div>
            </div>

            {inv.fixedTermAdminNotes && (
              <div className="rounded-md bg-slate-50 dark:bg-muted/30 px-2.5 py-2 text-[11px] text-slate-600 dark:text-muted-foreground border border-slate-100 dark:border-border">
                <span className="font-semibold text-slate-700 dark:text-foreground">Advisor note: </span>
                {inv.fixedTermAdminNotes}
              </div>
            )}

            {lockedActive && earlyStatus === "requested" && (
              <div
                className="rounded-md border border-amber-200/90 dark:border-amber-800/60 bg-amber-50/75 dark:bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-900 dark:text-amber-200 space-y-0.5"
                data-testid={`holding-early-release-pending-${inv.id}`}
              >
                <p className="font-semibold">Early Release Under Review</p>
                {inv.earlyReleaseReason && <p className="text-amber-800/90 dark:text-amber-200/80">{inv.earlyReleaseReason}</p>}
              </div>
            )}

            {earlyStatus === "declined" && (
              <div className="rounded-md border border-rose-200/80 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/30 px-2.5 py-2 text-[11px] text-rose-900 dark:text-rose-200 space-y-0.5">
                <p className="font-semibold">Early Release Declined</p>
                {inv.earlyReleaseDecisionReason && (
                  <p className="text-rose-800/90 dark:text-rose-200/80">{inv.earlyReleaseDecisionReason}</p>
                )}
              </div>
            )}

            {earlyStatus === "approved" && !lockedActive && (
              <div className="rounded-md border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-2.5 py-2 text-[11px] text-emerald-900 dark:text-emerald-200 space-y-0.5">
                <p className="font-semibold">Early Release Approved</p>
                <p className="text-emerald-800/90 dark:text-emerald-200/80">
                  Custody lock lifted — shares may now be sold.
                </p>
                {inv.earlyReleasePenaltyWaived ? (
                  <p className="text-emerald-800/90 dark:text-emerald-200/80">Exit fee waived ($0.00).</p>
                ) : inv.earlyReleasePenaltyAmount && Number(inv.earlyReleasePenaltyAmount) > 0 ? (
                  <p className="text-emerald-800/90 dark:text-emerald-200/80">
                    Settled exit fee:{" "}
                    {formatBalance(
                      String(inv.earlyReleasePenaltyAmount),
                      (inv.earlyReleasePenaltyCurrency as BalanceCurrency) || holdingCurrency,
                    )}
                  </p>
                ) : null}
              </div>
            )}

            <p className="text-[11px] text-slate-500 dark:text-muted-foreground leading-relaxed">
              {lockedActive && !earlyAllowed
                ? "Early release is restricted for this lot. Please contact Veritas Support for custody assistance."
                : "Fixed-term custody schedules are set at order placement and can only be updated or unlocked by Veritas Support."}
            </p>

            <div className="flex flex-col gap-1.5">
              {lockedActive && canRequestEarlyRelease && earlyAllowed && earlyStatus !== "requested" && (
                <Button
                  type="button"
                  size="sm"
                  onClick={onRequestEarlyRelease}
                  data-testid={`button-request-holding-early-release-${inv.id}`}
                  className="w-full h-8 text-xs bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
                >
                  Request Early Release
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onContactSupport}
                className="w-full h-8 text-xs gap-1.5 border-slate-200 dark:border-border"
              >
                <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                Contact Support
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <p className="text-xs font-semibold text-slate-900 dark:text-foreground">Standard Liquid Custody</p>
            <p className="text-[11px] text-slate-500 dark:text-muted-foreground leading-relaxed">
              No fixed-term maturity hold is attached to this holding. Only Veritas Support can attach or modify a fixed-term custody period on existing positions.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onContactSupport}
              className="w-full h-8 text-xs gap-1.5 border-slate-200 dark:border-border"
            >
              <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
              Contact Support
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FixedTermOrderHighlightPopover({ onContactSupport }: { onContactSupport: () => void }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Learn about fixed-term investment lock-up"
          className="inline-flex h-4 w-4 items-center justify-center rounded-full text-slate-400 hover:text-[var(--site-brand)] transition-colors"
        >
          <Info className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-72 p-3.5 border-slate-200 dark:border-border bg-white dark:bg-card text-slate-900 dark:text-foreground shadow-lg rounded-lg space-y-2"
      >
        <p className="text-xs font-semibold text-slate-900 dark:text-foreground">About Fixed-Term Lock-Ups</p>
        <p className="text-[11px] text-slate-600 dark:text-muted-foreground leading-relaxed">
          Select your preferred custody duration (7 months or longer) before starting an investment. Locked shares remain held until maturity and can only be updated or unlocked early upon Veritas Support review.
        </p>
        <button
          type="button"
          onClick={onContactSupport}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--site-brand)] dark:text-primary hover:underline"
        >
          Need help? Contact Support <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
        </button>
      </PopoverContent>
    </Popover>
  );
}

export default function InvestmentsPage() {
  const access = useFundsAccess();
  const { data: investments, isLoading: loadingInv } = useInvestments();
  const { data: accounts } = useAccounts();
  const buyMutation = useBuyInvestment();
  const sellMutation = useSellInvestment();
  const requestEarlyReleaseMutation = useRequestHoldingEarlyRelease();
  const { toast } = useToast();
  const { user } = useAuth();
  const { platform, features } = useClientControls();
  const earlyReleasePolicy = platform.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;
  const [, setLocation] = useLocation();
  const initialDepositPending = user?.initialDepositStatus === "pending_review";
  const needsInitialDeposit = user?.initialDepositStatus === "required" || initialDepositPending;
  const kycRequired = Boolean(user?.kycStatus && user.kycStatus !== "verified");
  const [earlyReleaseTarget, setEarlyReleaseTarget] = useState<NonNullable<typeof investments>[number] | null>(null);
  const [earlyReleaseReason, setEarlyReleaseReason] = useState("");

  const queryClient = useQueryClient();
  const { t } = useLanguage();
  const subscribeFixedTerm = useSubscribeFixedTerm();
  const toggleAutoRenew = useToggleFixedTermAutoRenew();
  const requestFixedTermEarlyExit = useRequestEarlyExitFixedTerm();
  const redeemFixedTerm = useRedeemMaturedFixedTerm();

  const fixedTermProductsQuery = useFixedTermProducts(
    Boolean(user && features.canViewInvestments && features.canViewFixedTerms),
  );
  const fixedTermPositionsQuery = useFixedTermPositions(
    Boolean(user && features.canViewInvestments && features.canViewFixedTerms),
  );
  const activeFixedTermProducts = useMemo(
    () =>
      (fixedTermProductsQuery.data ?? [])
        .filter((p) => p.isActive && p.termMonths >= 7)
        .sort((a, b) => a.termMonths - b.termMonths || a.sortOrder - b.sortOrder),
    [fixedTermProductsQuery.data],
  );

  const ordersQuery = useQuery<InvestmentOrderRecord[]>({
    queryKey: ["/api/investment-orders"],
    queryFn: async () => (await apiRequest("GET", "/api/investment-orders")).json(),
    enabled: Boolean(user && features.canViewInvestments),
  });
  const watchlistQuery = useQuery<WatchlistItemRecord[]>({
    queryKey: ["/api/watchlist"],
    queryFn: async () => (await apiRequest("GET", "/api/watchlist")).json(),
    enabled: Boolean(user && features.canViewInvestments),
  });
  const taxLotsQuery = useQuery<TaxLotRecord[]>({
    queryKey: ["/api/investments/tax-lots"],
    queryFn: async () => (await apiRequest("GET", "/api/investments/tax-lots")).json(),
    enabled: Boolean(user && features.canViewInvestments),
  });
  const analyticsQuery = useQuery<{
    cashTotal: number;
    holdingsMarketValue: number;
    fixedTermValue: number;
    unrealizedPnl: number;
    realizedPnl: number;
    allocation: Array<{ name: string; value: number; kind: string }>;
    valuationHistory: Array<{ month: string; netWorth: number }>;
  }>({
    queryKey: ["/api/investments/analytics"],
    queryFn: async () => (await apiRequest("GET", "/api/investments/analytics")).json(),
    enabled: Boolean(user && features.canViewInvestments),
  });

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
  const [activeTab, setActiveTab] = useState<"stocks" | "etfs" | "cash" | "fixed-terms">(
    ETFS.includes(initialSymbol as (typeof ETFS)[number]) ? "etfs" : "stocks",
  );
  const [chartSymbol, setChartSymbol] = useState(initialSymbol);

  // Stock Trading State
  const [selectedSymbol, setSelectedSymbol] = useState(
    STOCKS.includes(initialSymbol as (typeof STOCKS)[number]) ? initialSymbol : "AAPL",
  );
  const [amount, setAmount] = useState("");
  const [shares, setShares] = useState("");
  const [selectedAccount, setSelectedAccount] = useState<string>("");
  const [stockTermProductId, setStockTermProductId] = useState<string>("");
  const [stockTermAgreed, setStockTermAgreed] = useState(false);
  const [stockOrderType, setStockOrderType] = useState<"market" | "limit" | "stop">("market");
  const [stockLimitPrice, setStockLimitPrice] = useState("");
  const [stockStopPrice, setStockStopPrice] = useState("");
  const [stockTimeInForce, setStockTimeInForce] = useState<"gtc" | "day">("gtc");
  const [stockCostBasisMethod, setStockCostBasisMethod] = useState<"fifo" | "lifo" | "average">("fifo");
  const [orderSharesBuy, setOrderSharesBuy] = useState("");

  // Watchlist add state
  const [watchSymbol, setWatchSymbol] = useState("AAPL");
  const [watchTargetPrice, setWatchTargetPrice] = useState("");

  // Fixed-term standalone mandate state
  const [ftProductId, setFtProductId] = useState<string>("");
  const [ftAccountId, setFtAccountId] = useState<string>("");
  const [ftAmount, setFtAmount] = useState("");
  const [ftAutoRenew, setFtAutoRenew] = useState(false);
  const [ftAgreed, setFtAgreed] = useState(false);
  const [ftDestinationMap, setFtDestinationMap] = useState<Record<number, string>>({});
  const [ftEarlyTarget, setFtEarlyTarget] = useState<FixedTermPosition | null>(null);
  const [ftEarlyReason, setFtEarlyReason] = useState("");

  // ETF/Fractional Trading State
  const [selectedETF, setSelectedETF] = useState(
    ETFS.includes(initialSymbol as (typeof ETFS)[number]) ? initialSymbol : "SPY",
  );
  const [etfAmount, setEtfAmount] = useState("");
  const [etfAccount, setEtfAccount] = useState<string>("");
  const [etfTermProductId, setEtfTermProductId] = useState<string>("");
  const [etfTermAgreed, setEtfTermAgreed] = useState(false);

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
    let lockedCount = 0;
    for (const inv of rows) {
      const hCurr = accountCurrency(accountById.get(inv.accountId), user);
      const val = evaluateHoldingValuation(inv, liveQuoteMap, hCurr, liveValuationEnabled);
      const fx = hCurr === clientCurrency ? 1 : (resolveClientFxFactor(hCurr, clientCurrency, liveQuoteMap) ?? 1);
      marketTotal += val.marketValue * fx;
      costTotal += val.costBasis * fx;
      if (val.isLive) hasLive = true;
      if (isLotCurrentlyLocked(inv)) lockedCount += 1;
    }
    const totalGain = marketTotal - costTotal;
    const totalGainPercent = costTotal > 0 ? (totalGain / costTotal) * 100 : null;
    return { marketTotal, costTotal, totalGain, totalGainPercent, hasLive, lockedCount };
  }, [investments, accountById, user, liveQuoteMap, clientCurrency, liveValuationEnabled]);

  const tradingEnabled = Boolean(platform.marketTradingEnabled && features.canTradeInvestments);
  const canBuy = tradingEnabled && features.canBuyInvestments;
  const canSell = tradingEnabled && features.canSellInvestments;
  const pricingBlocked = !tradingEnabled;
  const rejectUnpricedOrder = () => {
    toast({ title: "Order unavailable", description: "Orders cannot be placed at this time.", variant: "destructive" });
  };

  const investmentAccounts = useMemo(
    () =>
      (accounts || []).filter(
        (a: any) =>
          !a.isHiddenFromClient &&
          ['Brokerage Account', 'Traditional IRA', 'Roth IRA', '401(k) / 403(b)', '529 Savings Plan', 'Trust Account'].includes(a.accountType),
      ),
    [accounts],
  );

  // Default to first eligible investment account once accounts load
  useEffect(() => {
    if (investmentAccounts.length === 0) return;
    if (!selectedAccount || !investmentAccounts.some((a) => String(a.id) === selectedAccount)) {
      const funded = investmentAccounts.find((a) => Number(a.balance) > 0) ?? investmentAccounts[0];
      setSelectedAccount(String(funded.id));
    }
    if (!etfAccount || !investmentAccounts.some((a) => String(a.id) === etfAccount)) {
      const funded = investmentAccounts.find((a) => Number(a.balance) > 0) ?? investmentAccounts[0];
      setEtfAccount(String(funded.id));
    }
  }, [investmentAccounts, selectedAccount, etfAccount]);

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

  const eligibleStockTerms = useMemo(
    () => activeFixedTermProducts.filter((p) => p.currency === "MULTI" || p.currency === stockAccCurrency),
    [activeFixedTermProducts, stockAccCurrency],
  );
  const eligibleEtfTerms = useMemo(
    () => activeFixedTermProducts.filter((p) => p.currency === "MULTI" || p.currency === etfAccCurrency),
    [activeFixedTermProducts, etfAccCurrency],
  );

  useEffect(() => {
    if (eligibleStockTerms.length > 0 && !eligibleStockTerms.some((p) => String(p.id) === stockTermProductId)) {
      setStockTermProductId(String(eligibleStockTerms[0].id));
      setStockTermAgreed(false);
    }
  }, [eligibleStockTerms, stockTermProductId]);

  useEffect(() => {
    if (eligibleEtfTerms.length > 0 && !eligibleEtfTerms.some((p) => String(p.id) === etfTermProductId)) {
      setEtfTermProductId(String(eligibleEtfTerms[0].id));
      setEtfTermAgreed(false);
    }
  }, [eligibleEtfTerms, etfTermProductId]);

  const selectedStockTerm: FixedTermProduct | null = useMemo(
    () => eligibleStockTerms.find((p) => String(p.id) === stockTermProductId) ?? null,
    [eligibleStockTerms, stockTermProductId],
  );
  const selectedEtfTerm: FixedTermProduct | null = useMemo(
    () => eligibleEtfTerms.find((p) => String(p.id) === etfTermProductId) ?? null,
    [eligibleEtfTerms, etfTermProductId],
  );

  // Inspect existing holdings for selectedAccount + selectedSymbol for Sell tab lock feedback
  const sellSymbolLots = useMemo(() => {
    if (!selectedAccount || !investments) return [];
    const accId = Number(selectedAccount);
    return investments.filter(
      (inv) => inv.accountId === accId && inv.symbol.toUpperCase() === selectedSymbol.toUpperCase(),
    );
  }, [investments, selectedAccount, selectedSymbol]);

  const sellLockStatus = useMemo(() => {
    let unlockedShares = 0;
    let lockedShares = 0;
    let earliestMaturity: string | null = null;
    for (const lot of sellSymbolLots) {
      const sh = Number(lot.shares || 0);
      if (isLotCurrentlyLocked(lot)) {
        lockedShares += sh;
        if (lot.fixedTermMaturityDate) {
          const iso = formatDateIsoShort(lot.fixedTermMaturityDate);
          if (!earliestMaturity || iso < earliestMaturity) earliestMaturity = iso;
        }
      } else {
        unlockedShares += sh;
      }
    }
    return { unlockedShares, lockedShares, earliestMaturity };
  }, [sellSymbolLots]);

  const requiresInitialFixedTerm = features.canViewFixedTerms && eligibleStockTerms.length > 0;
  const requiresInitialEtfFixedTerm = features.canViewFixedTerms && eligibleEtfTerms.length > 0;

  const createLimitStopOrder = useMutation({
    mutationFn: async (payload: {
      accountId: number;
      symbol: string;
      side: "buy" | "sell";
      orderType: "market" | "limit" | "stop";
      shares: number;
      limitPrice?: number;
      stopPrice?: number;
      timeInForce: "gtc" | "day";
      costBasisMethod: "fifo" | "lifo" | "average";
    }) => (await apiRequest("POST", "/api/investment-orders", payload)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/investment-orders"] });
      queryClient.invalidateQueries({ queryKey: [api.investments.list.path] });
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/investments/tax-lots"] });
      queryClient.invalidateQueries({ queryKey: ["/api/investments/analytics"] });
    },
  });

  const cancelOrderMutation = useMutation({
    mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/investment-orders/${id}`)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/investment-orders"] });
      toast({ title: "Order cancelled" });
    },
  });

  const saveWatchlistMutation = useMutation({
    mutationFn: async (payload: { symbol: string; targetAlertPrice?: number | null }) =>
      (await apiRequest("POST", "/api/watchlist", payload)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/watchlist"] });
      setWatchTargetPrice("");
      toast({ title: "Watchlist updated" });
    },
    onError: (err: any) => toast({ title: "Could not save watchlist item", description: err?.message, variant: "destructive" }),
  });

  const removeWatchlistMutation = useMutation({
    mutationFn: async (symbol: string) => (await apiRequest("DELETE", `/api/watchlist/${encodeURIComponent(symbol)}`)).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/watchlist"] }),
  });

  const allVisibleCashAccounts = useMemo(
    () => (accounts || []).filter((a: any) => !a.isHiddenFromClient),
    [accounts],
  );

  useEffect(() => {
    if (activeFixedTermProducts.length > 0 && !ftProductId) {
      setFtProductId(String(activeFixedTermProducts[0].id));
    }
    if (allVisibleCashAccounts.length > 0 && !ftAccountId) {
      const funded = allVisibleCashAccounts.find((a) => Number(a.balance) > 0) ?? allVisibleCashAccounts[0];
      setFtAccountId(String(funded.id));
    }
  }, [activeFixedTermProducts, allVisibleCashAccounts, ftProductId, ftAccountId]);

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
    if (stockOrderType !== "market") {
      const sh = Number(orderSharesBuy);
      if (!Number.isFinite(sh) || sh <= 0) {
        toast({ title: "Enter share quantity", description: "Share quantity must be greater than zero.", variant: "destructive" });
        return;
      }
      const lp = stockOrderType === "limit" ? Number(stockLimitPrice) : undefined;
      const sp = stockOrderType === "stop" ? Number(stockStopPrice) : undefined;
      if (stockOrderType === "limit" && (!lp || !Number.isFinite(lp) || lp <= 0)) {
        toast({ title: "Invalid limit price", variant: "destructive" });
        return;
      }
      if (stockOrderType === "stop" && (!sp || !Number.isFinite(sp) || sp <= 0)) {
        toast({ title: "Invalid stop price", variant: "destructive" });
        return;
      }
      createLimitStopOrder.mutate(
        {
          accountId: parseInt(selectedAccount, 10),
          symbol: selectedSymbol,
          side: "buy",
          orderType: stockOrderType,
          shares: sh,
          limitPrice: lp,
          stopPrice: sp,
          timeInForce: stockTimeInForce,
          costBasisMethod: stockCostBasisMethod,
        },
        {
          onSuccess: (created: any) => {
            toast({
              title: created?.status === "executed" ? "Order Executed" : `${stockOrderType.toUpperCase()} Buy Order Placed`,
              description: `${sh} sh of ${selectedSymbol} (${stockTimeInForce.toUpperCase()})`,
            });
            setOrderSharesBuy("");
            setStockLimitPrice("");
            setStockStopPrice("");
          },
          onError: (err: any) => toast({ title: "Order Failed", description: err.message, variant: "destructive" }),
        },
      );
      return;
    }
    if (requiresInitialFixedTerm) {
      if (!selectedStockTerm) {
        toast({ title: "Select fixed-term duration", description: "Choose a fixed-term maturity schedule to start this investment.", variant: "destructive" });
        return;
      }
      if (!stockTermAgreed) {
        toast({ title: "Accept fixed-term schedule", description: `Confirm the ${formatCompactTermShort(selectedStockTerm.termMonths)} custody hold before placing this order.`, variant: "destructive" });
        return;
      }
    }
    const amtCheck = validatePositiveAmount(amount, { label: "Order amount", max: features.maxTradeAmount ?? undefined });
    if (!amtCheck.valid) {
      toast({ title: "Invalid order amount", description: amtCheck.message, variant: "destructive" });
      return;
    }
    setAmount(amtCheck.formatted);
    buyMutation.mutate({
      accountId: parseInt(selectedAccount, 10),
      symbol: selectedSymbol,
      amount: amtCheck.canonical,
      ...(selectedStockTerm ? { fixedTermProductId: selectedStockTerm.id, agreedToFixedTerm: true } : {}),
    }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ["/api/investments/tax-lots"] });
        queryClient.invalidateQueries({ queryKey: ["/api/investments/analytics"] });
        toast({
          title: "Investment Placed",
          description: selectedStockTerm
            ? `Bought ${formatVal(amtCheck.canonical, stockAccCurrency)} of ${selectedSymbol} (${formatCompactTermShort(selectedStockTerm.termMonths)} fixed term)`
            : `Bought ${formatVal(amtCheck.canonical, stockAccCurrency)} of ${selectedSymbol}`,
        });
        setAmount("");
        setStockTermAgreed(false);
      },
      onError: (err) => {
        toast({ title: "Order Failed", description: err.message, variant: "destructive" });
      },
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
    if (sellLockStatus.unlockedShares <= 0 && sellLockStatus.lockedShares > 0) {
      toast({
        title: "Fixed-term hold active",
        description: `Only Veritas Support can modify or release fixed terms${sellLockStatus.earliestMaturity ? ` (matures ${sellLockStatus.earliestMaturity})` : ""}. Submit an Early Release Request or contact Support.`,
        variant: "destructive",
      });
      return;
    }
    const sharesNum = Number(shares);
    if (!shares.trim() || !Number.isFinite(sharesNum) || sharesNum <= 0) {
      toast({ title: "Enter share quantity", description: "Shares to sell must be greater than zero.", variant: "destructive" });
      return;
    }
    if (stockOrderType !== "market") {
      const lp = stockOrderType === "limit" ? Number(stockLimitPrice) : undefined;
      const sp = stockOrderType === "stop" ? Number(stockStopPrice) : undefined;
      if (stockOrderType === "limit" && (!lp || !Number.isFinite(lp) || lp <= 0)) {
        toast({ title: "Invalid limit price", variant: "destructive" });
        return;
      }
      if (stockOrderType === "stop" && (!sp || !Number.isFinite(sp) || sp <= 0)) {
        toast({ title: "Invalid stop price", variant: "destructive" });
        return;
      }
      createLimitStopOrder.mutate(
        {
          accountId: parseInt(selectedAccount, 10),
          symbol: selectedSymbol,
          side: "sell",
          orderType: stockOrderType,
          shares: sharesNum,
          limitPrice: lp,
          stopPrice: sp,
          timeInForce: stockTimeInForce,
          costBasisMethod: stockCostBasisMethod,
        },
        {
          onSuccess: (created: any) => {
            toast({
              title: created?.status === "executed" ? "Sell Order Executed" : `${stockOrderType.toUpperCase()} Sell Order Placed`,
              description: `${sharesNum} sh of ${selectedSymbol} (${stockCostBasisMethod.toUpperCase()})`,
            });
            setShares("");
            setStockLimitPrice("");
            setStockStopPrice("");
          },
          onError: (err: any) => toast({ title: "Order Failed", description: err.message, variant: "destructive" }),
        },
      );
      return;
    }
    sellMutation.mutate({
      accountId: parseInt(selectedAccount, 10),
      symbol: selectedSymbol,
      shares,
      costBasisMethod: stockCostBasisMethod,
    }, {
      onSuccess: () => {
        toast({ title: "Sale Successful", description: `Sold ${shares} shares of ${selectedSymbol} (${stockCostBasisMethod.toUpperCase()} tax lot basis)` });
        setShares("");
      },
      onError: (err) => {
        toast({ title: "Sale Restricted", description: err.message, variant: "destructive" });
      },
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
    if (requiresInitialEtfFixedTerm) {
      if (!selectedEtfTerm) {
        toast({ title: "Select fixed-term duration", description: "Choose a fixed-term maturity schedule to start this ETF investment.", variant: "destructive" });
        return;
      }
      if (!etfTermAgreed) {
        toast({ title: "Accept fixed-term schedule", description: `Confirm the ${formatCompactTermShort(selectedEtfTerm.termMonths)} custody hold before placing this order.`, variant: "destructive" });
        return;
      }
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
        ...(selectedEtfTerm ? { fixedTermProductId: selectedEtfTerm.id, agreedToFixedTerm: true } : {}),
      },
      {
        onSuccess: () => {
          toast({
            title: "Investment Placed",
            description: selectedEtfTerm
              ? `Bought ${formatVal(amtCheck.canonical, etfAccCurrency)} of ${selectedETF} (${formatCompactTermShort(selectedEtfTerm.termMonths)} fixed term)`
              : `Bought ${formatVal(amtCheck.canonical, etfAccCurrency)} of ${selectedETF}`,
          });
          setEtfAmount("");
          setEtfTermAgreed(false);
        },
        onError: (err) => {
          toast({ title: "Order Failed", description: err.message, variant: "destructive" });
        },
      },
    );
  };

  if (!features.canViewInvestments) {
    return null;
  }

  const totalEligibleCash = investmentAccounts.reduce((s, a) => s + Math.max(0, Number(a.balance || 0)), 0);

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
              Live exchange quotes, custody holdings, and maturity schedules
            </p>
          </div>
          {(investments?.length ?? 0) > 0 && (
            <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card px-4 py-2.5 shadow-2xs">
              <div>
                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Holdings Value</p>
                <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">
                  {formatVal(portfolioSummary.marketTotal)}
                </p>
              </div>
              {portfolioSummary.lockedCount > 0 && (
                <div className="border-l border-slate-200 dark:border-border pl-4">
                  <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Fixed-Term Custody</p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-foreground inline-flex items-center gap-1">
                    <Lock className="w-3 h-3 text-[var(--site-brand)] dark:text-primary" aria-hidden="true" />
                    {portfolioSummary.lockedCount} Active {portfolioSummary.lockedCount === 1 ? "Hold" : "Holds"}
                  </p>
                </div>
              )}
            </div>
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
                    : "Your portfolio investments unlock automatically once Veritas Support verifies your initial deposit."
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

            {analyticsQuery.data && !features.forceHideBalances && (
              <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card p-5 shadow-xs space-y-4" data-testid="investments-analytics-section">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-border pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                      {t("investments.portfolioAnalytics", "Portfolio Analytics & Asset Allocation")}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-muted-foreground">
                      Consolidated cash, fixed-term custody, equity valuations, and tax-lot P&amp;L
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="rounded-md border border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3">
                    <p className="text-[11px] text-slate-500">Liquid Cash</p>
                    <p className="font-mono text-sm font-semibold tabular-nums mt-0.5">{formatVal(analyticsQuery.data.cashTotal)}</p>
                  </div>
                  <div className="rounded-md border border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3">
                    <p className="text-[11px] text-slate-500">Fixed-Term Custody</p>
                    <p className="font-mono text-sm font-semibold tabular-nums mt-0.5">{formatVal(analyticsQuery.data.fixedTermValue)}</p>
                  </div>
                  <div className="rounded-md border border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3">
                    <p className="text-[11px] text-slate-500">Equities Market Value</p>
                    <p className="font-mono text-sm font-semibold tabular-nums mt-0.5">{formatVal(analyticsQuery.data.holdingsMarketValue)}</p>
                  </div>
                  <div className="rounded-md border border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3">
                    <p className="text-[11px] text-slate-500">Unrealized P&amp;L</p>
                    <p className={cn("font-mono text-sm font-semibold tabular-nums mt-0.5", analyticsQuery.data.unrealizedPnl >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                      {analyticsQuery.data.unrealizedPnl >= 0 ? "+" : ""}{formatVal(analyticsQuery.data.unrealizedPnl)}
                    </p>
                  </div>
                  <div className="rounded-md border border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3">
                    <p className="text-[11px] text-slate-500">Realized Gains (YTD)</p>
                    <p className={cn("font-mono text-sm font-semibold tabular-nums mt-0.5", analyticsQuery.data.realizedPnl >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                      {analyticsQuery.data.realizedPnl >= 0 ? "+" : ""}{formatVal(analyticsQuery.data.realizedPnl)}
                    </p>
                  </div>
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="h-44 rounded-md border border-slate-100 dark:border-border p-3">
                    <p className="text-[11px] font-medium text-slate-500 mb-2">6-Month Net Worth Trajectory</p>
                    <ResponsiveContainer width="100%" height="85%">
                      <AreaChart data={analyticsQuery.data.valuationHistory}>
                        <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                        <YAxis hide />
                        <Tooltip formatter={(val: any) => formatBalance(val, clientCurrency)} />
                        <Area type="monotone" dataKey="netWorth" stroke="#0A1D37" fill="#0A1D37" fillOpacity={0.14} strokeWidth={2} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="h-44 rounded-md border border-slate-100 dark:border-border p-3 flex items-center gap-4">
                    <div className="w-36 h-36 shrink-0">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie data={analyticsQuery.data.allocation} dataKey="value" nameKey="name" innerRadius={28} outerRadius={56} paddingAngle={2}>
                            {analyticsQuery.data.allocation.map((entry, idx) => (
                              <Cell key={entry.name} fill={ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length]} />
                            ))}
                          </Pie>
                          <Tooltip formatter={(val: any) => formatBalance(val, clientCurrency)} />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="flex-1 min-w-0 space-y-1.5 overflow-y-auto max-h-36">
                      {analyticsQuery.data.allocation.length === 0 ? (
                        <p className="text-xs text-slate-500">No allocated positions yet.</p>
                      ) : analyticsQuery.data.allocation.map((item, idx) => (
                        <div key={item.name} className="flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-1.5 truncate">
                            <span className="h-2.5 w-2.5 rounded-xs shrink-0" style={{ backgroundColor: ALLOCATION_PALETTE[idx % ALLOCATION_PALETTE.length] }} />
                            <span className="truncate">{item.name}</span>
                          </span>
                          <span className="font-mono tabular-nums text-slate-700 dark:text-foreground shrink-0">{formatVal(item.value)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )}

          <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "stocks" | "etfs" | "cash" | "fixed-terms")} className="w-full">
            <TabsList className={cn("grid w-full sm:w-auto sm:inline-grid mb-5 bg-slate-200/60 dark:bg-muted/40 p-1 rounded-lg", features.canViewFixedTerms ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")}>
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
              {features.canViewFixedTerms && (
                <TabsTrigger value="fixed-terms" data-testid="tab-fixed-terms" className="gap-2 text-xs sm:text-sm rounded-md whitespace-nowrap">
                  <Lock className="w-3.5 h-3.5" />
                  <span>Fixed-Term Custody</span>
                </TabsTrigger>
              )}
            </TabsList>

            {/* Stock Trading */}
            <TabsContent value="stocks" className="space-y-6">
              <div className={cn("grid gap-5 items-start", tradingEnabled && "lg:grid-cols-3")}>
                {/* Order Entry Panel */}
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
                          {STOCKS.map(s => <SelectItem key={s} value={s}>{s} — {STOCK_DESCRIPTIONS[s] ?? s}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>

                    <CardContent className="p-5">
                      <div className="mb-4">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Source Account</Label>
                          {selectedStockAccObj && (
                            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-muted-foreground">
                              Avail: {formatVal(selectedStockAccObj.balance, stockAccCurrency)}
                            </span>
                          )}
                        </div>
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

                      <div className="mb-4 grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label className="text-[11px] font-medium text-slate-600 dark:text-muted-foreground">Order Type</Label>
                          <Select value={stockOrderType} onValueChange={(v) => setStockOrderType(v as "market" | "limit" | "stop")}>
                            <SelectTrigger className="h-9 rounded-md border-slate-200 dark:border-border text-xs" data-testid="select-order-type">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="market">Market</SelectItem>
                              <SelectItem value="limit">Limit</SelectItem>
                              <SelectItem value="stop">Stop Trigger</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[11px] font-medium text-slate-600 dark:text-muted-foreground">Duration</Label>
                          <Select value={stockTimeInForce} onValueChange={(v) => setStockTimeInForce(v as "gtc" | "day")} disabled={stockOrderType === "market"}>
                            <SelectTrigger className="h-9 rounded-md border-slate-200 dark:border-border text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="gtc">GTC (Good Til Cancelled)</SelectItem>
                              <SelectItem value="day">Day Order</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {stockOrderType === "limit" && (
                        <div className="mb-4 space-y-1.5">
                          <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Limit Price ({stockAccCurrency})</Label>
                          <Input
                            type="number"
                            step="0.01"
                            placeholder="0.00"
                            value={stockLimitPrice}
                            onChange={(e) => setStockLimitPrice(e.target.value)}
                            className="h-9 rounded-md tabular-nums"
                            data-testid="input-order-limit-price"
                          />
                        </div>
                      )}
                      {stockOrderType === "stop" && (
                        <div className="mb-4 space-y-1.5">
                          <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Stop Trigger Price ({stockAccCurrency})</Label>
                          <Input
                            type="number"
                            step="0.01"
                            placeholder="0.00"
                            value={stockStopPrice}
                            onChange={(e) => setStockStopPrice(e.target.value)}
                            className="h-9 rounded-md tabular-nums"
                            data-testid="input-order-stop-price"
                          />
                        </div>
                      )}

                      <Tabs defaultValue={canBuy ? "buy" : "sell"} className="w-full">
                        <TabsList className={cn("grid w-full mb-4 bg-slate-100 dark:bg-muted/40 rounded-md p-1", canBuy && canSell ? "grid-cols-2" : "grid-cols-1")}>
                          {canBuy && <TabsTrigger value="buy" className="rounded-sm text-xs">Buy</TabsTrigger>}
                          {canSell && <TabsTrigger value="sell" className="rounded-sm text-xs">Sell</TabsTrigger>}
                        </TabsList>

                        {canBuy && (
                        <TabsContent value="buy" className="space-y-4">
                          {stockOrderType === "market" ? (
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
                          ) : (
                          <div className="space-y-1.5">
                            <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Shares to Buy</Label>
                            <Input
                              type="number"
                              step="0.01"
                              placeholder="0"
                              className="h-10 rounded-md border-slate-200 dark:border-border tabular-nums"
                              value={orderSharesBuy}
                              onChange={(e) => setOrderSharesBuy(e.target.value)}
                              data-testid="input-order-buy-shares"
                            />
                          </div>
                          )}

                          {stockOrderType === "market" && requiresInitialFixedTerm && (
                            <div className="space-y-2.5 rounded-md border border-slate-200/90 dark:border-border bg-slate-50/75 dark:bg-muted/20 p-3">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  <Label className="text-xs font-medium text-slate-700 dark:text-foreground">Fixed-Term Custody</Label>
                                  <FixedTermOrderHighlightPopover onContactSupport={() => setLocation("/settings?tab=chat")} />
                                </div>
                                {selectedStockTerm && (
                                  <span className="font-mono text-[11px] font-semibold tabular-nums text-slate-700 dark:text-foreground">
                                    Mat. {formatDateIsoShort(addMonthsUtc(new Date(), selectedStockTerm.termMonths))}
                                  </span>
                                )}
                              </div>

                              <Select
                                value={stockTermProductId}
                                onValueChange={(v) => {
                                  setStockTermProductId(v);
                                  setStockTermAgreed(false);
                                }}
                              >
                                <SelectTrigger
                                  data-testid="select-stock-fixed-term"
                                  className="h-9 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background text-xs font-mono"
                                >
                                  <SelectValue placeholder="Choose fixed term" />
                                </SelectTrigger>
                                <SelectContent>
                                  {eligibleStockTerms.map((prod) => (
                                    <SelectItem key={prod.id} value={String(prod.id)}>
                                      <span className="font-mono font-semibold">{formatCompactTermShort(prod.termMonths)}</span>
                                      <span className="text-slate-500 ml-1.5">· {Number(prod.apyPercent).toFixed(2)}% · {prod.name}</span>
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>

                              {selectedStockTerm && (
                                <label className="flex items-start gap-2 cursor-pointer pt-0.5">
                                  <Checkbox
                                    checked={stockTermAgreed}
                                    onCheckedChange={(checked) => setStockTermAgreed(Boolean(checked))}
                                    data-testid="checkbox-stock-fixed-term-agree"
                                    className="mt-0.5"
                                  />
                                  <span className="text-[11px] leading-snug text-slate-600 dark:text-muted-foreground">
                                    Confirm <strong className="text-slate-800 dark:text-foreground">{formatCompactTermShort(selectedStockTerm.termMonths)}</strong> lock until{" "}
                                    <span className="font-mono">{formatDateIsoShort(addMonthsUtc(new Date(), selectedStockTerm.termMonths))}</span>.
                                  </span>
                                </label>
                              )}
                            </div>
                          )}

                          <Button
                            data-funds-action=""
                            data-testid="button-buy-stock"
                            className="w-full bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md"
                            onClick={handleBuy}
                            disabled={
                              (pricingBlocked && !access.blocked) ||
                              stockAccTradingBlocked ||
                              buyMutation.isPending ||
                              createLimitStopOrder.isPending ||
                              (stockOrderType === "market" && requiresInitialFixedTerm && (!selectedStockTerm || !stockTermAgreed))
                            }
                          >
                            {buyMutation.isPending || createLimitStopOrder.isPending
                              ? "Processing..."
                              : stockOrderType === "market"
                                ? "Buy & Lock Custody"
                                : `Submit ${stockOrderType.toUpperCase()} Buy Order`}
                          </Button>
                        </TabsContent>
                        )}

                        {canSell && (
                        <TabsContent value="sell" className="space-y-4">
                          {sellSymbolLots.length > 0 && sellLockStatus.unlockedShares <= 0 && sellLockStatus.lockedShares > 0 ? (
                            <div className="rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/75 dark:bg-amber-950/30 p-3 space-y-2.5 text-xs">
                              <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                                <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>
                                  {selectedSymbol} locked until {sellLockStatus.earliestMaturity ?? "maturity"}
                                </span>
                              </div>
                              {(() => {
                                const firstLockedLot = sellSymbolLots.find((l) => isLotCurrentlyLocked(l));
                                const pendingLot = sellSymbolLots.find(
                                  (l) => isLotCurrentlyLocked(l) && l.earlyReleaseStatus === "requested",
                                );
                                const declinedLot = sellSymbolLots.find(
                                  (l) => isLotCurrentlyLocked(l) && l.earlyReleaseStatus === "declined",
                                );
                                return (
                                  <>
                                    {pendingLot ? (
                                      <div className="rounded bg-white/80 dark:bg-card/80 border border-amber-200/80 dark:border-amber-800/50 px-2.5 py-2 text-[11px] text-amber-900 dark:text-amber-200 space-y-0.5">
                                        <p className="font-semibold">Early release request under review</p>
                                        {pendingLot.earlyReleaseReason && (
                                          <p className="text-amber-800/90 dark:text-amber-200/80">{pendingLot.earlyReleaseReason}</p>
                                        )}
                                      </div>
                                    ) : (
                                      <>
                                        {declinedLot?.earlyReleaseDecisionReason && (
                                          <p className="text-[11px] text-rose-700 dark:text-rose-300 leading-relaxed">
                                            Previous request declined: {declinedLot.earlyReleaseDecisionReason}
                                          </p>
                                        )}
                                        <p className="text-[11px] text-amber-800/90 dark:text-amber-200/80 leading-relaxed">
                                          Only Veritas Support can modify or unlock an active fixed-term holding.
                                          {firstLockedLot && firstLockedLot.earlyWithdrawalAllowed !== false && (
                                            <> Standard early-exit fee: {Number(firstLockedLot.earlyPenaltyPercent ?? earlyReleasePolicy.defaultHoldingPenaltyPercent).toFixed(2)}%.</>
                                          )}
                                        </p>
                                      </>
                                    )}
                                    <div className="flex flex-col gap-1.5">
                                      {features.canRequestEarlyFixedTermExit &&
                                        firstLockedLot &&
                                        firstLockedLot.earlyWithdrawalAllowed !== false &&
                                        !pendingLot && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            onClick={() => {
                                              setEarlyReleaseTarget(firstLockedLot);
                                              setEarlyReleaseReason("");
                                            }}
                                            data-testid="button-sell-panel-request-early-release"
                                            className="h-8 w-full text-xs bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
                                          >
                                            Request Early Release
                                          </Button>
                                        )}
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setLocation("/settings?tab=chat")}
                                        className="h-8 w-full text-xs gap-1.5 bg-white dark:bg-card border-amber-300/80 dark:border-amber-700"
                                      >
                                        <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                                        Contact Support
                                      </Button>
                                    </div>
                                  </>
                                );
                              })()}
                            </div>
                          ) : (
                            <>
                              {sellSymbolLots.length > 0 && (
                                <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-muted-foreground">
                                  Unlocked available: {sellLockStatus.unlockedShares.toFixed(4)} sh
                                  {sellLockStatus.lockedShares > 0 ? ` (${sellLockStatus.lockedShares.toFixed(4)} sh locked)` : ""}
                                </p>
                              )}
                              <div className="space-y-1.5">
                                <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Tax Lot Cost Basis</Label>
                                <Select value={stockCostBasisMethod} onValueChange={(v) => setStockCostBasisMethod(v as "fifo" | "lifo" | "average")}>
                                  <SelectTrigger className="h-9 rounded-md border-slate-200 dark:border-border text-xs">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="fifo">FIFO (First-In, First-Out)</SelectItem>
                                    <SelectItem value="lifo">LIFO (Last-In, First-Out)</SelectItem>
                                    <SelectItem value="average">Average Cost Basis</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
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
                                disabled={(pricingBlocked && !access.blocked) || stockAccTradingBlocked || sellMutation.isPending || createLimitStopOrder.isPending}
                              >
                                {sellMutation.isPending || createLimitStopOrder.isPending
                                  ? "Processing..."
                                  : stockOrderType === "market"
                                    ? "Sell Shares"
                                    : `Submit ${stockOrderType.toUpperCase()} Sell Order`}
                              </Button>
                            </>
                          )}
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
                            ? `Mark-to-market custody positions in ${clientCurrency} with maturity schedules`
                            : "Recorded custody positions and maturity schedules"}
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
                              <TableHead className="text-xs text-right">{hasMixedCurrencies ? "Market Value" : `Market Value (${clientCurrency})`}</TableHead>
                              <TableHead className="text-xs text-right">Fixed Term</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {investments.map((inv) => {
                              const holdingCurr = accountCurrency(accountById.get(inv.accountId), user);
                              const valuation = evaluateHoldingValuation(inv, liveQuoteMap, holdingCurr, liveValuationEnabled);
                              const liveQuote = valuation.quote ?? liveQuoteMap.get(inv.symbol.toUpperCase());
                              const up = (liveQuote?.changePercent ?? 0) >= 0;
                              const pnlUp = (valuation.gainLoss ?? 0) >= 0;
                              const hasFixedTerm = Boolean(inv.fixedTermMonths != null || inv.fixedTermMaturityDate);
                              const countdown = hasFixedTerm ? formatCompactRemainingCountdown(inv.fixedTermMaturityDate) : null;
                              const termShort = inv.fixedTermMonths != null ? formatCompactTermShort(inv.fixedTermMonths) : null;
                              const isLockedActive = isLotCurrentlyLocked(inv);

                              return (
                                <TableRow
                                  key={inv.id}
                                  className="border-slate-100 dark:border-border/50 cursor-pointer hover:bg-slate-50/80 dark:hover:bg-muted/30"
                                  onClick={() => setChartSymbol(inv.symbol.toUpperCase())}
                                  data-testid={`holding-row-${inv.id}`}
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
                                  <TableCell className="text-right">
                                    <div className="inline-flex items-center justify-end gap-1.5">
                                      {hasFixedTerm && countdown ? (
                                        <div className="inline-flex flex-col items-end">
                                          <div className="inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                            {isLockedActive && <Lock className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />}
                                            <span>{termShort ? `${termShort} · ` : ""}{countdown.maturityShort}</span>
                                          </div>
                                          <span
                                            className={cn(
                                              "inline-flex items-center gap-1 font-mono text-[11px] tabular-nums",
                                              countdown.isMatured
                                                ? "text-emerald-700 dark:text-emerald-400 font-semibold"
                                                : "text-slate-500 dark:text-muted-foreground",
                                            )}
                                            data-testid={`holding-countdown-${inv.id}`}
                                          >
                                            <Clock className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                            {countdown.compact}
                                          </span>
                                          {isLockedActive && inv.earlyReleaseStatus === "requested" && (
                                            <span className="font-mono text-[10px] font-medium text-amber-700 dark:text-amber-400">
                                              Release Pending
                                            </span>
                                          )}
                                        </div>
                                      ) : (
                                        <span className="font-mono text-[11px] text-slate-500 dark:text-muted-foreground">
                                          Liquid
                                        </span>
                                      )}
                                      <FixedTermLockInfoPopover
                                        inv={inv}
                                        holdingCurrency={holdingCurr}
                                        defaultPenaltyPercent={earlyReleasePolicy.defaultHoldingPenaltyPercent}
                                        canRequestEarlyRelease={features.canRequestEarlyFixedTermExit}
                                        onRequestEarlyRelease={() => {
                                          setEarlyReleaseTarget(inv);
                                          setEarlyReleaseReason("");
                                        }}
                                        onContactSupport={() => setLocation("/settings?tab=chat")}
                                      />
                                    </div>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      ) : (
                        <div className="p-6 sm:p-8 space-y-5" data-testid="investments-starter-empty">
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                            <div className="space-y-2 max-w-lg">
                              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--site-brand)] dark:text-primary">
                                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                                <span>Institutional Custody Portfolio</span>
                              </div>
                              <h3 className="text-lg font-semibold text-slate-900 dark:text-foreground tracking-tight">
                                Start Investing with Veritas Custody
                              </h3>
                              <p className="text-xs text-slate-600 dark:text-muted-foreground leading-relaxed">
                                Select an equity or index fund in the order ticket, choose your source account, and set your preferred fixed-term custody maturity (7M+). Once placed, your live market value and maturity countdown track automatically here.
                              </p>
                            </div>
                            {totalEligibleCash <= 0 && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setLocation("/transfers?tab=deposit")}
                                className="shrink-0 rounded-md border-slate-200 dark:border-border text-xs gap-1.5"
                              >
                                Fund Investment Account <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                              </Button>
                            )}
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                            {STARTER_PICKS.map((pick) => {
                              const q = liveQuoteMap.get(pick.symbol);
                              const up = (q?.changePercent ?? 0) >= 0;
                              return (
                                <button
                                  key={pick.symbol}
                                  type="button"
                                  onClick={() => {
                                    setChartSymbol(pick.symbol);
                                    if (pick.type === "etf") {
                                      setSelectedETF(pick.symbol);
                                      setActiveTab("etfs");
                                    } else {
                                      setSelectedSymbol(pick.symbol);
                                      setActiveTab("stocks");
                                    }
                                  }}
                                  className="text-left rounded-md border border-slate-200/90 dark:border-border bg-slate-50/70 dark:bg-muted/20 hover:bg-white dark:hover:bg-muted/40 hover:border-[var(--site-brand)]/40 px-3.5 py-3 transition-colors"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono text-xs font-semibold text-slate-900 dark:text-foreground">{pick.symbol}</span>
                                    <ArrowUpRight className="w-3 h-3 text-slate-400" aria-hidden="true" />
                                  </div>
                                  <p className="text-[11px] text-slate-500 dark:text-muted-foreground truncate mt-0.5">{pick.name}</p>
                                  <div className="mt-2 flex items-baseline justify-between gap-2">
                                    <span className="font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                      {q ? formatMarketPrice(q.price, q.currency) : "—"}
                                    </span>
                                    {q && q.changePercent !== null && (
                                      <span className={cn("font-mono text-[10px] tabular-nums", up ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
                                        {up ? "+" : ""}{q.changePercent.toFixed(1)}%
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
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

                  {/* Custom Price-Alert Watchlist */}
                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden" data-testid="card-custom-watchlist">
                    <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">
                          {t("investments.watchlist", "Price-Alert Watchlist")}
                        </CardTitle>
                        <CardDescription className="text-xs">Track target price levels across equities and ETFs</CardDescription>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Select value={watchSymbol} onValueChange={setWatchSymbol}>
                          <SelectTrigger className="h-8 w-28 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {[...STOCKS, ...ETFS].map((s) => (
                              <SelectItem key={s} value={s}>{s}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input
                          type="number"
                          step="0.01"
                          placeholder="Target $"
                          value={watchTargetPrice}
                          onChange={(e) => setWatchTargetPrice(e.target.value)}
                          className="h-8 w-24 text-xs tabular-nums"
                          data-testid="input-watchlist-target"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={saveWatchlistMutation.isPending}
                          onClick={() =>
                            saveWatchlistMutation.mutate({
                              symbol: watchSymbol,
                              targetAlertPrice: watchTargetPrice ? Number(watchTargetPrice) : null,
                            })
                          }
                          data-testid="button-add-watchlist"
                          className="h-8 gap-1.5 text-xs bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" /> Save
                        </Button>
                      </div>
                    </CardHeader>
                    <CardContent className="p-0">
                      {(watchlistQuery.data?.length ?? 0) === 0 ? (
                        <p className="px-5 py-4 text-xs text-slate-500">No saved symbols in your price-alert watchlist yet.</p>
                      ) : (
                        <div className="divide-y divide-slate-100 dark:divide-border/50">
                          {watchlistQuery.data!.map((w) => {
                            const q = liveQuoteMap.get(w.symbol.toUpperCase());
                            const hit = Boolean(w.targetAlertPrice && q && q.price >= Number(w.targetAlertPrice));
                            return (
                              <div key={w.id} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                                <div className="min-w-0">
                                  <button type="button" onClick={() => { setChartSymbol(w.symbol); setSelectedSymbol(w.symbol); }} className="font-mono font-semibold text-sm text-slate-900 dark:text-foreground hover:underline">
                                    {w.symbol}
                                  </button>
                                  <p className="text-[11px] text-slate-500">
                                    {w.targetAlertPrice ? `Target: $${Number(w.targetAlertPrice).toFixed(2)}` : "No price target"}
                                    {hit && <span className="ml-2 text-emerald-700 font-semibold">· Target Reached</span>}
                                  </p>
                                </div>
                                <div className="flex items-center gap-3 shrink-0">
                                  <span className="font-mono font-semibold tabular-nums">
                                    {q ? formatMarketPrice(q.price, q.currency) : "—"}
                                  </span>
                                  <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-slate-400 hover:text-destructive" onClick={() => removeWatchlistMutation.mutate(w.symbol)}>
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Limit / Stop Orders Ledger */}
                  {(ordersQuery.data?.length ?? 0) > 0 && (
                    <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden" data-testid="card-investment-orders">
                      <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5">
                        <CardTitle className="text-sm font-semibold">{t("investments.limitOrders", "Limit & Stop Orders")}</CardTitle>
                      </CardHeader>
                      <CardContent className="p-0 overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow className="border-slate-100 dark:border-border">
                              <TableHead className="text-xs">Order</TableHead>
                              <TableHead className="text-xs text-right">Shares</TableHead>
                              <TableHead className="text-xs text-right">Trigger / Limit</TableHead>
                              <TableHead className="text-xs text-right">Status</TableHead>
                              <TableHead className="text-xs text-right">Action</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {ordersQuery.data!.map((o) => (
                              <TableRow key={o.id} className="border-slate-100 dark:border-border/50 text-xs">
                                <TableCell className="font-mono font-semibold">
                                  {o.side.toUpperCase()} {o.symbol} <span className="text-[11px] font-normal text-slate-500">({o.orderType.toUpperCase()} · {o.timeInForce.toUpperCase()})</span>
                                </TableCell>
                                <TableCell className="text-right font-mono tabular-nums">{Number(o.shares).toFixed(4)}</TableCell>
                                <TableCell className="text-right font-mono tabular-nums">
                                  {o.limitPrice ? `LMT $${Number(o.limitPrice).toFixed(2)}` : o.stopPrice ? `STP $${Number(o.stopPrice).toFixed(2)}` : "MKT"}
                                </TableCell>
                                <TableCell className="text-right uppercase font-medium text-[11px]">{o.status}</TableCell>
                                <TableCell className="text-right">
                                  {o.status === "open" && (
                                    <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs text-rose-700" onClick={() => cancelOrderMutation.mutate(o.id)}>
                                      <XCircle className="w-3.5 h-3.5 mr-1" /> Cancel
                                    </Button>
                                  )}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </CardContent>
                    </Card>
                  )}

                  {/* Tax Lots & Realized Cost Basis */}
                  {(taxLotsQuery.data?.length ?? 0) > 0 && (
                    <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden" data-testid="card-tax-lots">
                      <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5">
                        <CardTitle className="text-sm font-semibold flex items-center gap-2">
                          <Layers className="w-4 h-4 text-[var(--site-brand)]" /> Tax Lots &amp; Cost Basis
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="p-0 overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow className="border-slate-100 dark:border-border">
                              <TableHead className="text-xs">Symbol</TableHead>
                              <TableHead className="text-xs">Acquired</TableHead>
                              <TableHead className="text-xs text-right">Remaining / Orig.</TableHead>
                              <TableHead className="text-xs text-right">Cost / Sh</TableHead>
                              <TableHead className="text-xs text-right">Realized P&amp;L</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {taxLotsQuery.data!.map((lot) => {
                              const realized = (lot.realizedEvents || []).reduce((s, ev) => s + Number(ev.realizedPnl || 0), 0);
                              return (
                                <TableRow key={lot.id} className="border-slate-100 dark:border-border/50 text-xs">
                                  <TableCell className="font-mono font-semibold">{lot.symbol}</TableCell>
                                  <TableCell className="font-mono text-slate-500">{lot.acquiredAt.slice(0, 10)}</TableCell>
                                  <TableCell className="text-right font-mono tabular-nums">{Number(lot.remainingShares).toFixed(4)} / {Number(lot.originalShares).toFixed(4)}</TableCell>
                                  <TableCell className="text-right font-mono tabular-nums">{formatBalance(lot.costPerShare, lot.currency as any)}</TableCell>
                                  <TableCell className={cn("text-right font-mono tabular-nums font-medium", realized >= 0 ? "text-emerald-700" : "text-rose-700")}>
                                    {realized >= 0 ? "+" : ""}{formatBalance(realized.toFixed(2), lot.currency as any)}
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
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
                        {(() => {
                          const q = liveQuoteMap.get(selectedETF);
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

                      <Select value={selectedETF} onValueChange={(val) => { setSelectedETF(val); setChartSymbol(val); }}>
                        <SelectTrigger className="bg-white dark:bg-background h-10 rounded-md border-slate-200 dark:border-border">
                          <SelectValue placeholder="Select ETF" />
                        </SelectTrigger>
                        <SelectContent>
                          {ETFS.map(s => <SelectItem key={s} value={s}>{s} — {ETF_DESCRIPTIONS[s] ?? s}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>

                    <CardContent className="p-5 space-y-4">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Source Account</Label>
                          {selectedEtfAccObj && (
                            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-muted-foreground">
                              Avail: {formatVal(selectedEtfAccObj.balance, etfAccCurrency)}
                            </span>
                          )}
                        </div>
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

                      {requiresInitialEtfFixedTerm && (
                        <div className="space-y-2.5 rounded-md border border-slate-200/90 dark:border-border bg-slate-50/75 dark:bg-muted/20 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <Label className="text-xs font-medium text-slate-700 dark:text-foreground">Fixed-Term Custody</Label>
                              <FixedTermOrderHighlightPopover onContactSupport={() => setLocation("/settings?tab=chat")} />
                            </div>
                            {selectedEtfTerm && (
                              <span className="font-mono text-[11px] font-semibold tabular-nums text-slate-700 dark:text-foreground">
                                Mat. {formatDateIsoShort(addMonthsUtc(new Date(), selectedEtfTerm.termMonths))}
                              </span>
                            )}
                          </div>

                          <Select
                            value={etfTermProductId}
                            onValueChange={(v) => {
                              setEtfTermProductId(v);
                              setEtfTermAgreed(false);
                            }}
                          >
                            <SelectTrigger
                              data-testid="select-etf-fixed-term"
                              className="h-9 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background text-xs font-mono"
                            >
                              <SelectValue placeholder="Choose fixed term" />
                            </SelectTrigger>
                            <SelectContent>
                              {eligibleEtfTerms.map((prod) => (
                                <SelectItem key={prod.id} value={String(prod.id)}>
                                  <span className="font-mono font-semibold">{formatCompactTermShort(prod.termMonths)}</span>
                                  <span className="text-slate-500 ml-1.5">· {Number(prod.apyPercent).toFixed(2)}% · {prod.name}</span>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>

                          {selectedEtfTerm && (
                            <label className="flex items-start gap-2 cursor-pointer pt-0.5">
                              <Checkbox
                                checked={etfTermAgreed}
                                onCheckedChange={(checked) => setEtfTermAgreed(Boolean(checked))}
                                data-testid="checkbox-etf-fixed-term-agree"
                                className="mt-0.5"
                              />
                              <span className="text-[11px] leading-snug text-slate-600 dark:text-muted-foreground">
                                Confirm <strong className="text-slate-800 dark:text-foreground">{formatCompactTermShort(selectedEtfTerm.termMonths)}</strong> lock until{" "}
                                <span className="font-mono">{formatDateIsoShort(addMonthsUtc(new Date(), selectedEtfTerm.termMonths))}</span>.
                              </span>
                            </label>
                          )}
                        </div>
                      )}

                      <Button
                        data-funds-action=""
                        data-testid="button-buy-etf"
                        className="w-full bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md"
                        onClick={handleFractionalBuy}
                        disabled={
                          (pricingBlocked && !access.blocked) ||
                          etfAccTradingBlocked ||
                          buyMutation.isPending ||
                          (requiresInitialEtfFixedTerm && (!selectedEtfTerm || !etfTermAgreed))
                        }
                      >
                        {buyMutation.isPending ? "Processing..." : "Buy & Lock ETF"}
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

            {/* Fixed-Term Custody Mandates */}
            {features.canViewFixedTerms && (
              <TabsContent value="fixed-terms" className="space-y-6" data-testid="panel-fixed-terms">
                <div className="grid gap-5 lg:grid-cols-3 items-start">
                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs lg:col-span-1">
                    <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                      <CardTitle className="text-sm font-semibold">Subscribe Fixed-Term Certificate</CardTitle>
                      <CardDescription className="text-xs">Lock cash principal at a guaranteed institutional APY</CardDescription>
                    </CardHeader>
                    <CardContent className="p-5 space-y-4">
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">Mandate Product</Label>
                        <Select value={ftProductId} onValueChange={(v) => { setFtProductId(v); setFtAgreed(false); }}>
                          <SelectTrigger className="h-9 text-xs" data-testid="select-ft-product">
                            <SelectValue placeholder="Choose mandate" />
                          </SelectTrigger>
                          <SelectContent>
                            {activeFixedTermProducts.map((p) => (
                              <SelectItem key={p.id} value={String(p.id)}>
                                {p.name} ({Number(p.apyPercent).toFixed(2)}% APY · {formatCompactTermShort(p.termMonths)})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">Funding Account</Label>
                        <Select value={ftAccountId} onValueChange={setFtAccountId}>
                          <SelectTrigger className="h-9 text-xs" data-testid="select-ft-account">
                            <SelectValue placeholder="Select cash account" />
                          </SelectTrigger>
                          <SelectContent>
                            {allVisibleCashAccounts.map((a) => (
                              <SelectItem key={a.id} value={String(a.id)}>
                                {accountLabel(a)} ({formatVal(a.balance, accountCurrency(a, user))})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">Principal Amount</Label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="1000.00"
                          value={ftAmount}
                          onChange={(e) => setFtAmount(e.target.value)}
                          onBlur={() => setFtAmount((p) => formatBankingAmountOnBlur(p))}
                          className="h-9 tabular-nums"
                          data-testid="input-ft-amount"
                        />
                      </div>
                      {(() => {
                        const prod = activeFixedTermProducts.find((p) => String(p.id) === ftProductId);
                        if (!prod) return null;
                        return (
                          <div className="space-y-3 rounded-md border border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3 text-xs">
                            <div className="flex justify-between">
                              <span className="text-slate-500">Category</span>
                              <span className="font-medium">{FIXED_TERM_CATEGORY_LABELS[prod.category]}</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-slate-500">Payout Schedule</span>
                              <span className="font-mono capitalize">{prod.payoutFrequency.replace(/_/g, " ")}</span>
                            </div>
                            <p className="text-[11px] text-slate-600 dark:text-muted-foreground leading-relaxed">{prod.agreementText}</p>
                            {prod.autoRenewAllowed && (
                              <div className="flex items-center justify-between pt-1">
                                <Label htmlFor="ft-auto-renew" className="text-xs">Auto-renew at maturity</Label>
                                <Switch id="ft-auto-renew" checked={ftAutoRenew} onCheckedChange={setFtAutoRenew} />
                              </div>
                            )}
                            <label className="flex items-start gap-2 pt-1 cursor-pointer">
                              <Checkbox checked={ftAgreed} onCheckedChange={(c) => setFtAgreed(Boolean(c))} data-testid="checkbox-ft-agree" />
                              <span className="text-[11px] text-slate-700 dark:text-foreground">I accept the {formatCompactTermShort(prod.termMonths)} custody schedule and early exit terms.</span>
                            </label>
                          </div>
                        );
                      })()}
                      <Button
                        type="button"
                        data-testid="button-subscribe-fixed-term"
                        disabled={!ftProductId || !ftAccountId || !ftAgreed || subscribeFixedTerm.isPending}
                        onClick={() => {
                          const amt = validatePositiveAmount(ftAmount, { label: "Principal amount" });
                          if (!amt.valid) {
                            toast({ title: "Invalid amount", description: amt.message, variant: "destructive" });
                            return;
                          }
                          subscribeFixedTerm.mutate(
                            {
                              productId: Number(ftProductId),
                              accountId: Number(ftAccountId),
                              amount: amt.canonical,
                              autoRenew: ftAutoRenew,
                              agreedToTerms: true,
                            },
                            {
                              onSuccess: () => {
                                toast({ title: "Fixed-Term Certificate Active", description: `Locked ${amt.canonical} into custody mandate.` });
                                setFtAmount("");
                                setFtAgreed(false);
                              },
                              onError: (err: any) => toast({ title: "Subscription Failed", description: err?.message, variant: "destructive" }),
                            },
                          );
                        }}
                        className="w-full bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
                      >
                        {subscribeFixedTerm.isPending ? "Locking Mandate..." : "Confirm & Lock Mandate"}
                      </Button>
                    </CardContent>
                  </Card>

                  <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs lg:col-span-2 overflow-hidden">
                    <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                      <CardTitle className="text-sm font-semibold">Active &amp; Matured Fixed-Term Certificates</CardTitle>
                      <CardDescription className="text-xs">Manage auto-renewal, periodic payouts, early-exit requests, and cross-currency cash redemption</CardDescription>
                    </CardHeader>
                    <CardContent className="p-0 divide-y divide-slate-100 dark:divide-border/50">
                      {(fixedTermPositionsQuery.data?.length ?? 0) === 0 ? (
                        <p className="p-6 text-xs text-slate-500">You have no active fixed-term certificates.</p>
                      ) : fixedTermPositionsQuery.data!.map((pos) => {
                        const isMatured = pos.status === "matured" || (pos.status === "active" && pos.isMaturedByDate);
                        const destAccountId = ftDestinationMap[pos.id] ?? (pos.accountId ? String(pos.accountId) : String(allVisibleCashAccounts[0]?.id || ""));
                        return (
                          <div key={pos.id} className="p-4 sm:p-5 space-y-3" data-testid={`ft-position-${pos.id}`}>
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <p className="text-sm font-semibold text-slate-900 dark:text-foreground">{pos.productName}</p>
                                <p className="text-xs text-slate-500 mt-0.5">
                                  Principal <span className="font-mono font-semibold text-slate-800 dark:text-foreground">{formatVal(pos.principalAmount, pos.currency as BalanceCurrency)}</span>
                                  {" · "}APY <span className="font-mono">{Number(pos.apyPercent).toFixed(2)}%</span>
                                  {" · "}Mat. <span className="font-mono">{pos.maturityDate.slice(0, 10)}</span>
                                </p>
                              </div>
                              <span className="text-xs font-medium px-2.5 py-1 rounded border border-slate-200 dark:border-border bg-slate-50 dark:bg-muted/30">
                                {FIXED_TERM_STATUS_LABELS[pos.status] ?? pos.status}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-1">
                              <div className="flex items-center gap-4">
                                <span className="text-slate-500">Projected Maturity: <strong className="font-mono text-slate-900 dark:text-foreground">{formatVal(pos.projectedMaturityValue || pos.principalAmount, pos.currency as BalanceCurrency)}</strong></span>
                                {pos.status === "active" && !isMatured && (
                                  <label className="inline-flex items-center gap-2 cursor-pointer">
                                    <Switch
                                      checked={pos.autoRenew}
                                      onCheckedChange={(checked) => toggleAutoRenew.mutate({ id: pos.id, autoRenew: checked })}
                                    />
                                    <span>Auto-Renew</span>
                                  </label>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                {isMatured && (pos.status === "active" || pos.status === "matured") && (
                                  <>
                                    <Select
                                      value={destAccountId}
                                      onValueChange={(val) => setFtDestinationMap((prev) => ({ ...prev, [pos.id]: val }))}
                                    >
                                      <SelectTrigger className="h-8 w-44 text-xs" data-testid={`select-ft-dest-${pos.id}`}>
                                        <SelectValue placeholder="Destination account" />
                                      </SelectTrigger>
                                      <SelectContent>
                                        {allVisibleCashAccounts.map((a) => (
                                          <SelectItem key={a.id} value={String(a.id)}>
                                            {accountLabel(a)} ({accountCurrency(a, user)})
                                          </SelectItem>
                                        ))}
                                      </SelectContent>
                                    </Select>
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={redeemFixedTerm.isPending}
                                      onClick={() =>
                                        redeemFixedTerm.mutate(
                                          { id: pos.id, destinationAccountId: destAccountId ? Number(destAccountId) : undefined },
                                          {
                                            onSuccess: () => toast({ title: "Certificate Redeemed", description: "Proceeds credited to your selected account." }),
                                            onError: (err: any) => toast({ title: "Redemption Failed", description: err?.message, variant: "destructive" }),
                                          },
                                        )
                                      }
                                      data-testid={`button-redeem-ft-${pos.id}`}
                                      className="h-8 text-xs bg-emerald-700 hover:bg-emerald-800 text-white"
                                    >
                                      Redeem to Cash
                                    </Button>
                                  </>
                                )}
                                {pos.status === "active" && !isMatured && pos.earlyWithdrawalAllowed && features.canRequestEarlyFixedTermExit && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => { setFtEarlyTarget(pos); setFtEarlyReason(""); }}
                                    className="h-8 text-xs"
                                  >
                                    Request Early Exit
                                  </Button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </CardContent>
                  </Card>
                </div>
              </TabsContent>
            )}
          </Tabs>
          </div>
        )}
      </div>

      <Dialog open={Boolean(ftEarlyTarget)} onOpenChange={(o) => { if (!o) { setFtEarlyTarget(null); setFtEarlyReason(""); } }}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Request Early Fixed-Term Exit</DialogTitle>
            <DialogDescription className="text-xs">
              {ftEarlyTarget ? `Request early redemption review for ${ftEarlyTarget.productName} (${ftEarlyTarget.earlyPenaltyPercent}% exit penalty applies unless waived).` : ""}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            rows={3}
            value={ftEarlyReason}
            onChange={(e) => setFtEarlyReason(e.target.value)}
            placeholder="Reason for early liquidity request..."
            className="text-xs"
          />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setFtEarlyTarget(null)}>Cancel</Button>
            <Button
              type="button"
              size="sm"
              disabled={ftEarlyReason.trim().length < 5 || requestFixedTermEarlyExit.isPending}
              onClick={() => {
                if (!ftEarlyTarget) return;
                requestFixedTermEarlyExit.mutate(
                  { id: ftEarlyTarget.id, reason: ftEarlyReason.trim() },
                  {
                    onSuccess: () => {
                      toast({ title: "Early Exit Requested" });
                      setFtEarlyTarget(null);
                      setFtEarlyReason("");
                    },
                    onError: (err: any) => toast({ title: "Request Failed", description: err?.message, variant: "destructive" }),
                  },
                );
              }}
              className="bg-[var(--site-brand)] text-white"
            >
              Submit Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(earlyReleaseTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setEarlyReleaseTarget(null);
            setEarlyReleaseReason("");
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md bg-white dark:bg-card border-slate-200 dark:border-border text-slate-900 dark:text-foreground"
          data-testid="dialog-request-holding-early-release"
        >
          <DialogHeader>
            <DialogTitle className="text-base font-semibold flex items-center gap-2">
              <Lock className="w-4 h-4 text-[var(--site-brand)]" aria-hidden="true" />
              Request Early Release · {earlyReleaseTarget?.symbol}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-muted-foreground">
              {earlyReleaseTarget
                ? `Submit an early release review request for ${Number(earlyReleaseTarget.shares).toFixed(4)} shares of ${earlyReleaseTarget.symbol} (Mat. ${formatDateIsoShort(earlyReleaseTarget.fixedTermMaturityDate)}). Veritas Support will review your request and notify you once a decision is made.`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {earlyReleaseTarget && (() => {
            const targetAcc = accounts?.find((a) => a.id === earlyReleaseTarget.accountId);
            const targetCurr = accountCurrency(targetAcc, user);
            const penaltyPct = Number(
              earlyReleaseTarget.earlyPenaltyPercent ?? earlyReleasePolicy.defaultHoldingPenaltyPercent,
            );
            const unitPrice = Number(
              earlyReleaseTarget.currentPrice ?? earlyReleaseTarget.purchasePrice ?? 0,
            );
            const feeEstimate = calculateHoldingEarlyExitPenalty({
              shares: earlyReleaseTarget.shares,
              unitPrice,
              penaltyPercent: penaltyPct,
            });
            return (
              <div className="rounded-md border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between text-amber-900 dark:text-amber-200 font-semibold">
                  <span>Configured Exit Penalty</span>
                  <span className="font-mono tabular-nums">
                    {penaltyPct.toFixed(2)}% (~{formatBalance(feeEstimate.penaltyFormatted, targetCurr)})
                  </span>
                </div>
                <p className="text-[11px] text-amber-800/90 dark:text-amber-200/80 leading-relaxed">
                  {earlyReleasePolicy.clientPolicySummary}
                </p>
                {earlyReleasePolicy.minHoldDaysBeforeRequest > 0 && (
                  <p className="text-[11px] text-slate-600 dark:text-muted-foreground">
                    Minimum hold before early release: {earlyReleasePolicy.minHoldDaysBeforeRequest} day(s).
                  </p>
                )}
              </div>
            );
          })()}

          <div className="space-y-2 py-1">
            <Label htmlFor="early-release-reason-input" className="text-xs font-medium text-slate-700 dark:text-foreground">
              Reason for Early Release{earlyReleasePolicy.requireClientReason ? "" : " (optional)"}
            </Label>
            <Textarea
              id="early-release-reason-input"
              rows={3}
              maxLength={500}
              value={earlyReleaseReason}
              onChange={(e) => setEarlyReleaseReason(e.target.value)}
              placeholder="Briefly explain why you are requesting early release prior to maturity..."
              data-testid="textarea-holding-early-release-reason"
              className="text-xs bg-white dark:bg-background border-slate-200 dark:border-border resize-none"
            />
            <p className="text-[11px] text-slate-500 dark:text-muted-foreground">
              {earlyReleasePolicy.requireClientReason
                ? `Minimum ${earlyReleasePolicy.minReasonLength} characters. `
                : ""}
              Submitting this request does not automatically sell shares until Veritas Support lifts the custody lock.
            </p>
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setEarlyReleaseTarget(null)}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                (earlyReleasePolicy.requireClientReason &&
                  earlyReleaseReason.trim().length < earlyReleasePolicy.minReasonLength) ||
                requestEarlyReleaseMutation.isPending
              }
              data-testid="button-submit-holding-early-release"
              onClick={() => {
                if (!earlyReleaseTarget) return;
                requestEarlyReleaseMutation.mutate(
                  { id: earlyReleaseTarget.id, reason: earlyReleaseReason.trim() },
                  {
                    onSuccess: () => {
                      toast({
                        title: "Early Release Requested",
                        description: `Your early release request for ${earlyReleaseTarget.symbol} has been sent to Veritas Support for review.`,
                      });
                      setEarlyReleaseTarget(null);
                      setEarlyReleaseReason("");
                    },
                    onError: (err: any) => {
                      toast({
                        title: "Request Failed",
                        description: err?.message || "Could not submit early release request.",
                        variant: "destructive",
                      });
                    },
                  },
                );
              }}
              className="text-xs bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
            >
              {requestEarlyReleaseMutation.isPending ? "Submitting..." : "Submit Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </LayoutShell>
  );
}

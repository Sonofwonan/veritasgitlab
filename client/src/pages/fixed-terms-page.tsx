import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { LayoutShell } from "@/components/layout-shell";
import { FundsAccessNotice } from "@/components/fees/funds-access-notice";
import { useAuth } from "@/hooks/use-auth";
import { useAccounts } from "@/hooks/use-finances";
import { useClientControls } from "@/hooks/use-client-controls";
import { useFundsAccess } from "@/hooks/use-funds-access";
import { useToast } from "@/hooks/use-toast";
import { useLiveMarketQuotes } from "@/hooks/use-market";
import { fxSymbolsNeededForCurrency, resolveClientFxFactor } from "@/lib/live-valuation";
import {
  useFixedTermPositions,
  useFixedTermProducts,
  useRedeemMaturedFixedTerm,
  useRequestEarlyExitFixedTerm,
  useSubscribeFixedTerm,
  useToggleFixedTermAutoRenew,
} from "@/hooks/use-fixed-terms";
import {
  FIXED_TERM_CATEGORIES,
  FIXED_TERM_CATEGORY_LABELS,
  FIXED_TERM_COMPOUNDING_LABELS,
  FIXED_TERM_STATUS_LABELS,
  addMonthsUtc,
  calculateMaturityValue,
  formatTermDurationLabel,
  type FixedTermCategory,
  type FixedTermPosition,
  type FixedTermProduct,
} from "@shared/fixed-terms";
import { accountCurrency, clientBalanceCurrency, formatBalance, type BalanceCurrency } from "@shared/balance-currency";
import { accountLabel } from "@shared/account-display";
import { formatBankingAmountOnBlur, validatePositiveAmount } from "@shared/banking-validation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  FileText,
  Landmark,
  Lock,
  ShieldCheck,
  Unlock,
} from "lucide-react";

const STATUS_BADGE_CLASSES: Record<string, string> = {
  active: "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60",
  paused: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60",
  early_exit_requested: "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/60",
  matured: "bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800/60",
  redeemed: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-muted dark:text-muted-foreground dark:border-border",
  early_redeemed: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60",
  cancelled: "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/60",
};

export default function FixedTermsPage() {
  const { user } = useAuth();
  const { features } = useClientControls();
  const access = useFundsAccess();
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  const initialDepositPending = user?.initialDepositStatus === "pending_review";
  const needsInitialDeposit = user?.initialDepositStatus === "required" || initialDepositPending;
  const kycRequired = Boolean(user?.kycStatus && user.kycStatus !== "verified");

  useEffect(() => {
    if (!features.canViewFixedTerms) {
      setLocation("/dashboard");
    }
  }, [features.canViewFixedTerms, setLocation]);

  const { data: accounts = [] } = useAccounts();
  const visibleAccounts = useMemo(() => (accounts || []).filter((a: any) => !a.isHiddenFromClient), [accounts]);

  const productsQuery = useFixedTermProducts(Boolean(user && features.canViewFixedTerms));
  const positionsQuery = useFixedTermPositions(Boolean(user && features.canViewFixedTerms));
  const products = productsQuery.data ?? [];
  const positions = positionsQuery.data ?? [];

  const subscribeMutation = useSubscribeFixedTerm();
  const autoRenewMutation = useToggleFixedTermAutoRenew();
  const earlyExitMutation = useRequestEarlyExitFixedTerm();
  const redeemMutation = useRedeemMaturedFixedTerm();

  const clientCurrency = clientBalanceCurrency(user);
  const positionCurrencies = useMemo(
    () => Array.from(new Set([...visibleAccounts.map((a: any) => accountCurrency(a, user)), ...positions.map((p) => p.currency as BalanceCurrency)])),
    [visibleAccounts, positions, user],
  );
  const hasMixedCurrencies = positionCurrencies.some((c) => c !== clientCurrency);
  const fxSymbols = useMemo(
    () => (hasMixedCurrencies ? fxSymbolsNeededForCurrency(clientCurrency, positionCurrencies) : []),
    [hasMixedCurrencies, clientCurrency, positionCurrencies],
  );
  const fxQuery = useLiveMarketQuotes(fxSymbols, Boolean(user && hasMixedCurrencies));
  const quoteMap = useMemo(() => {
    const m = new Map<string, any>();
    for (const q of fxQuery.data?.quotes ?? []) m.set(q.symbol.toUpperCase(), q);
    return m;
  }, [fxQuery.data]);

  const toClientCurrency = (amount: number, fromCurr: string) => {
    const c = (fromCurr || clientCurrency) as BalanceCurrency;
    if (c === clientCurrency) return amount;
    const f = resolveClientFxFactor(c, clientCurrency, quoteMap);
    return f !== null && Number.isFinite(f) && f > 0 ? amount * f : amount;
  };

  const fmtVal = (val: string | number, curr: string = clientCurrency) =>
    features.forceHideBalances ? "••••••" : formatBalance(val, curr as BalanceCurrency);

  // Portfolio Summary Metrics
  const summary = useMemo(() => {
    const lockedStatuses = new Set(["active", "paused", "early_exit_requested", "matured"]);
    let lockedPrincipal = 0;
    let projectedMaturity = 0;
    let accruedYield = 0;
    let activeCount = 0;
    let readyCount = 0;

    for (const pos of positions) {
      if (!lockedStatuses.has(pos.status)) continue;
      activeCount += 1;
      if (pos.isMaturedByDate || pos.status === "matured") readyCount += 1;
      lockedPrincipal += toClientCurrency(Number(pos.principalAmount || 0), pos.currency);
      projectedMaturity += toClientCurrency(Number(pos.projectedMaturityValue || pos.principalAmount || 0), pos.currency);
      accruedYield += toClientCurrency(Number(pos.accruedInterestToDate || 0), pos.currency);
    }
    return { lockedPrincipal, projectedMaturity, accruedYield, activeCount, readyCount };
  }, [positions, clientCurrency, quoteMap]);

  // Catalog filtering
  const [categoryFilter, setCategoryFilter] = useState<"all" | FixedTermCategory>("all");
  const filteredProducts = useMemo(
    () =>
      products.filter((p) => (categoryFilter === "all" ? true : p.category === categoryFilter)),
    [products, categoryFilter],
  );

  // Subscribe Dialog state
  const [subscribingProduct, setSubscribingProduct] = useState<FixedTermProduct | null>(null);
  const [subAccountId, setSubAccountId] = useState<string>("");
  const [subAmount, setSubAmount] = useState<string>("");
  const [subAutoRenew, setSubAutoRenew] = useState<boolean>(false);
  const [subAgreed, setSubAgreed] = useState<boolean>(false);

  const openSubscribeModal = (product: FixedTermProduct) => {
    setSubscribingProduct(product);
    const compatibleAccounts = visibleAccounts.filter((a: any) => {
      if (a.isFrozen || a.blockOutgoingTransfers || a.blockTrading) return false;
      if (product.currency === "MULTI") return true;
      return accountCurrency(a, user) === product.currency;
    });
    const preferred = compatibleAccounts[0] || visibleAccounts[0];
    setSubAccountId(preferred ? String(preferred.id) : "");
    setSubAmount(Number(product.minAmount).toFixed(2));
    setSubAutoRenew(false);
    setSubAgreed(false);
  };

  const selectedSubAccount = useMemo(
    () => visibleAccounts.find((a: any) => String(a.id) === subAccountId) ?? null,
    [visibleAccounts, subAccountId],
  );
  const selectedSubCurrency = selectedSubAccount ? accountCurrency(selectedSubAccount, user) : clientCurrency;
  const subPreview = useMemo(() => {
    if (!subscribingProduct) return null;
    const amtCheck = validatePositiveAmount(subAmount, { label: "Amount" });
    if (!amtCheck.valid) return null;
    const calc = calculateMaturityValue({
      principalAmount: amtCheck.canonical,
      apyPercent: subscribingProduct.apyPercent,
      termMonths: subscribingProduct.termMonths,
      compounding: subscribingProduct.compounding,
    });
    const maturityDate = addMonthsUtc(new Date(), subscribingProduct.termMonths);
    return { calc, maturityDate };
  }, [subscribingProduct, subAmount]);

  const handleSubscribeSubmit = () => {
    if (!subscribingProduct || access.blocked) return;
    if (!subAccountId) {
      toast({ title: "Select funding account", variant: "destructive" });
      return;
    }
    const amtCheck = validatePositiveAmount(subAmount, {
      label: "Allocation amount",
      min: Number(subscribingProduct.minAmount),
      max: subscribingProduct.maxAmount ? Number(subscribingProduct.maxAmount) : undefined,
    });
    if (!amtCheck.valid) {
      toast({ title: "Invalid amount", description: amtCheck.message, variant: "destructive" });
      return;
    }
    if (!subAgreed) {
      toast({
        title: "Agreement acceptance required",
        description: "Please review and accept the Fixed-Term Investment Agreement.",
        variant: "destructive",
      });
      return;
    }

    subscribeMutation.mutate(
      {
        productId: subscribingProduct.id,
        accountId: Number(subAccountId),
        amount: amtCheck.canonical,
        autoRenew: subscribingProduct.autoRenewAllowed ? subAutoRenew : false,
        agreedToTerms: true,
      },
      {
        onSuccess: (created) => {
          toast({
            title: "Fixed-Term Position Locked",
            description: `${formatBalance(created.principalAmount, created.currency as BalanceCurrency)} committed for ${formatTermDurationLabel(created.termMonths)}.`,
          });
          setSubscribingProduct(null);
        },
        onError: (err: any) => {
          toast({ title: "Lock-up failed", description: err?.message || "Unable to lock funds.", variant: "destructive" });
        },
      },
    );
  };

  // Early Exit Dialog state
  const [earlyExitPos, setEarlyExitPos] = useState<FixedTermPosition | null>(null);
  const [earlyExitReason, setEarlyExitReason] = useState("");

  // Redeem Maturity Dialog state
  const [redeemPos, setRedeemPos] = useState<FixedTermPosition | null>(null);
  const [redeemAccountId, setRedeemAccountId] = useState<string>("");

  // Agreement inspection dialog
  const [agreementPos, setAgreementPos] = useState<FixedTermPosition | null>(null);

  if (!features.canViewFixedTerms) return null;

  return (
    <LayoutShell>
      <FundsAccessNotice />
      <div className="space-y-6">
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 px-0.5">
          <div>
            <h1 className="font-sans text-[28px] sm:text-[32px] font-semibold tracking-tight text-slate-900 dark:text-foreground">
              Fixed-Term &amp; Locked Custody
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">
              Guaranteed fixed-rate deposits, sovereign bonds, private credit, and multi-year institutional lock-ups (7 months to 30+ years)
            </p>
          </div>
          {features.canViewInvestments && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLocation("/investments")}
              className="border-slate-200 dark:border-border bg-white dark:bg-card text-xs gap-1.5 whitespace-nowrap shrink-0"
            >
              <span>Equities &amp; ETFs</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          )}
        </header>

        {needsInitialDeposit ? (
          <div className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 shadow-xs">
            <div className="flex items-center gap-3 text-sm text-slate-700 dark:text-foreground">
              <Lock className="w-4 h-4 text-[var(--site-brand)] dark:text-primary shrink-0" />
              <span>
                {kycRequired
                  ? "Complete KYC verification and your initial deposit to unlock fixed-term commitments."
                  : initialDepositPending
                    ? "Initial deposit pending verification — fixed-term commitments unlock upon completion."
                    : "Complete your initial deposit to allocate into fixed-term lock-ups."}
              </span>
            </div>
            <Button
              size="sm"
              onClick={() => setLocation(kycRequired ? "/settings?tab=kyc" : "/transfers?tab=deposit")}
              className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md text-xs whitespace-nowrap shrink-0"
            >
              {kycRequired ? "Complete KYC" : initialDepositPending ? "View Deposit" : "Make Initial Deposit"}
            </Button>
          </div>
        ) : (
          <>
            {/* Summary KPI Strip */}
            <section
              aria-label="Fixed-Term Summary"
              className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 dark:divide-border"
            >
              <div className="px-5 py-4">
                <p className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Locked Principal</p>
                <p className="mt-1.5 text-2xl font-semibold font-sans tabular-nums text-slate-900 dark:text-foreground" data-testid="fixed-term-locked-principal">
                  {fmtVal(summary.lockedPrincipal)}
                </p>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-muted-foreground">
                  {summary.activeCount} active commitment{summary.activeCount === 1 ? "" : "s"}
                </p>
              </div>
              <div className="px-5 py-4">
                <p className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Accrued Yield to Date</p>
                <p className="mt-1.5 text-2xl font-semibold font-sans tabular-nums text-emerald-700 dark:text-emerald-400">
                  +{fmtVal(summary.accruedYield)}
                </p>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-muted-foreground">Pro-rata fixed return</p>
              </div>
              <div className="px-5 py-4">
                <p className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Projected Maturity Value</p>
                <p className="mt-1.5 text-2xl font-semibold font-sans tabular-nums text-slate-900 dark:text-foreground">
                  {fmtVal(summary.projectedMaturity)}
                </p>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-muted-foreground">Principal + contracted yield</p>
              </div>
              <div className="px-5 py-4">
                <p className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Matured &amp; Claimable</p>
                <p className="mt-1.5 text-2xl font-semibold font-sans tabular-nums text-slate-900 dark:text-foreground">
                  {summary.readyCount}
                </p>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-muted-foreground">
                  {summary.readyCount > 0 ? "Ready to settle into cash" : "Held in fixed lock-up"}
                </p>
              </div>
            </section>

            <Tabs defaultValue="offerings" className="w-full">
              <TabsList className="grid w-full sm:w-auto sm:inline-grid grid-cols-2 mb-5 bg-slate-200/60 dark:bg-muted/40 p-1 rounded-lg">
                <TabsTrigger value="offerings" className="gap-2 text-xs sm:text-sm rounded-md whitespace-nowrap">
                  <Landmark className="w-3.5 h-3.5" />
                  <span>Available Fixed Terms ({products.length})</span>
                </TabsTrigger>
                <TabsTrigger value="positions" className="gap-2 text-xs sm:text-sm rounded-md whitespace-nowrap">
                  <Lock className="w-3.5 h-3.5" />
                  <span>My Locked Positions ({positions.length})</span>
                </TabsTrigger>
              </TabsList>

              {/* ── TAB: AVAILABLE FIXED-TERM CATALOG ──────────────────────────────── */}
              <TabsContent value="offerings" className="space-y-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCategoryFilter("all")}
                    className={cn(
                      "px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap",
                      categoryFilter === "all"
                        ? "bg-[var(--site-brand)] text-white border-[var(--site-brand)]"
                        : "bg-white dark:bg-card text-slate-700 dark:text-foreground border-slate-200 dark:border-border hover:bg-slate-50 dark:hover:bg-muted",
                    )}
                  >
                    All Terms ({products.length})
                  </button>
                  {FIXED_TERM_CATEGORIES.map((cat) => {
                    const count = products.filter((p) => p.category === cat).length;
                    if (count === 0) return null;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setCategoryFilter(cat)}
                        className={cn(
                          "px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap",
                          categoryFilter === cat
                            ? "bg-[var(--site-brand)] text-white border-[var(--site-brand)]"
                            : "bg-white dark:bg-card text-slate-700 dark:text-foreground border-slate-200 dark:border-border hover:bg-slate-50 dark:hover:bg-muted",
                        )}
                      >
                        {FIXED_TERM_CATEGORY_LABELS[cat]} ({count})
                      </button>
                    );
                  })}
                </div>

                {productsQuery.isLoading ? (
                  <div className="rounded-lg border border-slate-200 dark:border-border bg-white dark:bg-card p-8 text-center text-xs text-slate-500">
                    Loading fixed-term mandates…
                  </div>
                ) : filteredProducts.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 dark:border-border bg-white dark:bg-card p-8 text-center text-sm text-slate-500">
                    No fixed-term offerings available in this category.
                  </div>
                ) : (
                  <div className="grid gap-4 md:grid-cols-2">
                    {filteredProducts.map((product) => (
                      <article
                        key={product.id}
                        data-testid={`fixed-term-product-${product.id}`}
                        className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs flex flex-col justify-between overflow-hidden"
                      >
                        <div className="p-5 space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-[11px] font-medium text-[var(--site-brand)] dark:text-primary uppercase tracking-wider">
                                {FIXED_TERM_CATEGORY_LABELS[product.category]}
                              </p>
                              <h2 className="text-base font-semibold text-slate-900 dark:text-foreground mt-0.5">
                                {product.name}
                              </h2>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-2xl font-semibold font-sans tabular-nums text-emerald-700 dark:text-emerald-400 leading-none">
                                {Number(product.apyPercent).toFixed(2)}%
                              </p>
                              <p className="text-[10px] text-slate-500 dark:text-muted-foreground mt-1">Fixed APY</p>
                            </div>
                          </div>

                          <p className="text-xs text-slate-600 dark:text-muted-foreground leading-relaxed">
                            {product.summary}
                          </p>

                          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 pt-2 border-t border-slate-100 dark:border-border text-xs">
                            <div>
                              <dt className="text-[11px] text-slate-500 dark:text-muted-foreground">Lock Duration</dt>
                              <dd className="font-semibold text-slate-900 dark:text-foreground tabular-nums">
                                {formatTermDurationLabel(product.termMonths)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[11px] text-slate-500 dark:text-muted-foreground">Minimum Commitment</dt>
                              <dd className="font-semibold text-slate-900 dark:text-foreground tabular-nums">
                                {formatBalance(
                                  product.minAmount,
                                  (product.currency === "MULTI" ? clientCurrency : product.currency) as BalanceCurrency,
                                )}
                                {product.currency === "MULTI" && (
                                  <span className="ml-1 text-[10px] font-normal text-slate-500">(Account curr.)</span>
                                )}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[11px] text-slate-500 dark:text-muted-foreground">Early Redemption</dt>
                              <dd className="font-medium text-slate-800 dark:text-foreground">
                                {product.earlyWithdrawalAllowed
                                  ? `Review · ${Number(product.earlyPenaltyPercent).toFixed(2)}% fee`
                                  : "Hard lock to maturity"}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[11px] text-slate-500 dark:text-muted-foreground">Compounding / Risk</dt>
                              <dd className="font-medium text-slate-800 dark:text-foreground">
                                {product.compounding === "annual"
                                  ? "Annual APY"
                                  : product.compounding === "monthly"
                                    ? "Monthly"
                                    : "Simple"}{" "}
                                · {product.riskRating}
                              </dd>
                            </div>
                          </dl>
                        </div>

                        <div className="px-5 py-3 bg-slate-50/75 dark:bg-muted/20 border-t border-slate-100 dark:border-border flex items-center justify-between gap-3">
                          <span className="text-[11px] text-slate-500 dark:text-muted-foreground">
                            {product.autoRenewAllowed ? "Auto-renew optional" : "Fixed settlement at maturity"}
                          </span>
                          <Button
                            size="sm"
                            data-funds-action=""
                            disabled={!features.canSubscribeFixedTerms || access.blocked}
                            onClick={() => openSubscribeModal(product)}
                            data-testid={`button-subscribe-product-${product.id}`}
                            className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md text-xs whitespace-nowrap shrink-0 gap-1.5"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>{features.canSubscribeFixedTerms ? "Lock Funds" : "Restricted"}</span>
                          </Button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </TabsContent>

              {/* ── TAB: CLIENT POSITIONS ──────────────────────────────────────────── */}
              <TabsContent value="positions" className="space-y-4">
                {positionsQuery.isLoading ? (
                  <div className="rounded-lg border border-slate-200 dark:border-border bg-white dark:bg-card p-8 text-center text-xs text-slate-500">
                    Loading your fixed-term allocations…
                  </div>
                ) : positions.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 dark:border-border bg-white dark:bg-card p-8 text-center space-y-2">
                    <p className="text-sm font-medium text-slate-900 dark:text-foreground">No fixed-term commitments yet</p>
                    <p className="text-xs text-slate-500 dark:text-muted-foreground">
                      Explore available terms from 7 months to 30 years under the Available Fixed Terms tab to lock in a fixed APY.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {positions.map((pos) => {
                      const posCurr = pos.currency as BalanceCurrency;
                      const isActive = pos.status === "active";
                      const isClaimable =
                        features.canRedeemMaturedFixedTerms &&
                        !pos.lockedByAdmin &&
                        pos.status !== "paused" &&
                        ["active", "matured"].includes(pos.status) &&
                        Boolean(pos.isMaturedByDate);
                      const canRequestEarly =
                        features.canRequestEarlyFixedTermExit &&
                        !pos.lockedByAdmin &&
                        pos.earlyWithdrawalAllowed &&
                        isActive &&
                        !pos.isMaturedByDate;

                      return (
                        <div
                          key={pos.id}
                          data-testid={`fixed-term-position-${pos.id}`}
                          className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden"
                        >
                          <div className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                            <div className="space-y-1.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs text-slate-500 dark:text-muted-foreground">
                                  FT-{pos.id}
                                </span>
                                <span
                                  className={cn(
                                    "inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-medium",
                                    STATUS_BADGE_CLASSES[pos.status] || STATUS_BADGE_CLASSES.active,
                                  )}
                                >
                                  {FIXED_TERM_STATUS_LABELS[pos.status] || pos.status}
                                </span>
                                {pos.lockedByAdmin && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[11px] font-medium">
                                    <Lock className="w-3 h-3" /> Custodial Hold
                                  </span>
                                )}
                              </div>
                              <h3 className="text-base font-semibold text-slate-900 dark:text-foreground">
                                {pos.productName}
                              </h3>
                              <p className="text-xs text-slate-500 dark:text-muted-foreground">
                                {FIXED_TERM_CATEGORY_LABELS[pos.category]} · {formatTermDurationLabel(pos.termMonths)} ·{" "}
                                <strong className="text-emerald-700 dark:text-emerald-400 tabular-nums">
                                  {Number(pos.apyPercent).toFixed(2)}% APY
                                </strong>{" "}
                                ({FIXED_TERM_COMPOUNDING_LABELS[pos.compounding]})
                                {pos.accountLabel ? ` · Linked: ${pos.accountLabel}` : ""}
                              </p>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 shrink-0 text-left lg:text-right">
                              <div>
                                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Locked Principal</p>
                                <p className="text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                  {fmtVal(pos.principalAmount, posCurr)}
                                </p>
                              </div>
                              <div>
                                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Accrued Yield</p>
                                <p className="text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                                  +{fmtVal(pos.accruedInterestToDate ?? "0.00", posCurr)}
                                </p>
                              </div>
                              <div>
                                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">
                                  {pos.redeemedAmount ? "Settled Payout" : "Maturity Payout"}
                                </p>
                                <p className="text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                  {fmtVal(pos.redeemedAmount ?? pos.projectedMaturityValue ?? pos.principalAmount, posCurr)}
                                </p>
                              </div>
                              <div>
                                <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Maturity Date</p>
                                <p className="text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground">
                                  {new Date(pos.maturityDate).toLocaleDateString("en-CA")}
                                </p>
                                {["active", "paused", "early_exit_requested"].includes(pos.status) && (
                                  <p className="text-[11px] text-slate-500 dark:text-muted-foreground tabular-nums">
                                    {pos.daysRemaining === 0 ? "Matured today" : `${pos.daysRemaining}d remaining`}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>

                          {pos.adminNotes && (
                            <div className="px-5 py-2.5 bg-slate-50 dark:bg-muted/20 border-t border-slate-100 dark:border-border text-xs text-slate-600 dark:text-muted-foreground">
                              <span className="font-medium text-slate-800 dark:text-foreground">Advisor note: </span>
                              {pos.adminNotes}
                            </div>
                          )}

                          <div className="px-5 py-3 bg-slate-50/75 dark:bg-muted/20 border-t border-slate-100 dark:border-border flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-4 text-xs">
                              {["active", "matured"].includes(pos.status) && (
                                <label className="inline-flex items-center gap-2 cursor-pointer">
                                  <Switch
                                    checked={pos.autoRenew}
                                    disabled={pos.lockedByAdmin || autoRenewMutation.isPending}
                                    onCheckedChange={(checked) => {
                                      autoRenewMutation.mutate(
                                        { id: pos.id, autoRenew: checked },
                                        {
                                          onSuccess: () =>
                                            toast({
                                              title: "Auto-renew updated",
                                              description: checked
                                                ? "Position will roll over at maturity."
                                                : "Position will settle to cash at maturity.",
                                            }),
                                          onError: (err: any) =>
                                            toast({ title: "Cannot update", description: err.message, variant: "destructive" }),
                                        },
                                      );
                                    }}
                                  />
                                  <span className="text-slate-600 dark:text-muted-foreground">Auto-renew at maturity</span>
                                </label>
                              )}
                              {pos.agreementSnapshot && (
                                <button
                                  type="button"
                                  onClick={() => setAgreementPos(pos)}
                                  className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 dark:text-muted-foreground dark:hover:text-foreground underline underline-offset-2"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  <span>View Agreement</span>
                                </button>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              {isClaimable && (
                                <Button
                                  size="sm"
                                  data-funds-action=""
                                  onClick={() => {
                                    setRedeemPos(pos);
                                    setRedeemAccountId(pos.accountId ? String(pos.accountId) : "");
                                  }}
                                  className="bg-emerald-700 hover:bg-emerald-800 text-white rounded-md text-xs gap-1.5"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Claim Maturity Payout</span>
                                </Button>
                              )}
                              {canRequestEarly && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-funds-action=""
                                  onClick={() => {
                                    setEarlyExitPos(pos);
                                    setEarlyExitReason("");
                                  }}
                                  className="border-slate-200 dark:border-border text-xs gap-1.5"
                                >
                                  <Unlock className="w-3.5 h-3.5" />
                                  <span>Request Early Exit</span>
                                </Button>
                              )}
                              {!pos.earlyWithdrawalAllowed && isActive && !pos.isMaturedByDate && (
                                <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-muted-foreground">
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                  Locked until {new Date(pos.maturityDate).toLocaleDateString("en-CA")}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </TabsContent>
            </Tabs>
          </>
        )}
      </div>

      {/* ── Subscribe / Lock Funds Dialog ─────────────────────────────────── */}
      <Dialog open={!!subscribingProduct} onOpenChange={(o) => !o && setSubscribingProduct(null)}>
        <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto bg-white dark:bg-card border-slate-200 dark:border-border text-slate-900 dark:text-foreground">
          <DialogHeader>
            <DialogTitle className="font-sans font-semibold text-xl">
              Commit to {subscribingProduct?.name}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-muted-foreground">
              {subscribingProduct ? `${formatTermDurationLabel(subscribingProduct.termMonths)} · ${Number(subscribingProduct.apyPercent).toFixed(2)}% Fixed APY` : ""}
            </DialogDescription>
          </DialogHeader>

          {subscribingProduct && (
            <div className="space-y-4 py-1">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Funding Account</Label>
                <Select value={subAccountId} onValueChange={setSubAccountId}>
                  <SelectTrigger className="h-10 bg-white dark:bg-background border-slate-200 dark:border-border">
                    <SelectValue placeholder="Select funding account" />
                  </SelectTrigger>
                  <SelectContent>
                    {visibleAccounts.map((acc: any) => {
                      const acctCurr = accountCurrency(acc, user);
                      const incompatible = subscribingProduct.currency !== "MULTI" && subscribingProduct.currency !== acctCurr;
                      const restricted = Boolean(acc.isFrozen || acc.blockOutgoingTransfers || acc.blockTrading);
                      return (
                        <SelectItem key={acc.id} value={String(acc.id)} disabled={incompatible || restricted}>
                          {accountLabel(acc)} ({fmtVal(acc.balance, acctCurr)})
                          {incompatible ? ` · Requires ${subscribingProduct.currency}` : restricted ? " · Restricted" : ""}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">Principal Amount ({selectedSubCurrency})</Label>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={subAmount}
                  onChange={(e) => setSubAmount(e.target.value)}
                  onBlur={() => setSubAmount((prev) => formatBankingAmountOnBlur(prev))}
                  placeholder={subscribingProduct.minAmount}
                  className="h-10 tabular-nums"
                  data-testid="input-fixed-term-amount"
                />
                <p className="text-[11px] text-slate-500 dark:text-muted-foreground tabular-nums">
                  Min: {formatBalance(subscribingProduct.minAmount, selectedSubCurrency)}
                  {subscribingProduct.maxAmount
                    ? ` · Max: ${formatBalance(subscribingProduct.maxAmount, selectedSubCurrency)}`
                    : ""}
                </p>
              </div>

              {subPreview && (
                <div className="rounded-md border border-slate-200 dark:border-border bg-slate-50/80 dark:bg-muted/20 p-3.5 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-muted-foreground flex items-center gap-1">
                      <CalendarClock className="w-3 h-3" /> Maturity Date
                    </p>
                    <p className="font-semibold text-slate-900 dark:text-foreground tabular-nums mt-0.5">
                      {subPreview.maturityDate.toLocaleDateString("en-CA")}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Projected Interest</p>
                    <p className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
                      +{formatBalance(subPreview.calc.interestFormatted, selectedSubCurrency)}
                    </p>
                  </div>
                  <div className="col-span-2 pt-2 border-t border-slate-200/80 dark:border-border flex items-center justify-between">
                    <span className="text-slate-600 dark:text-muted-foreground font-medium">Total Maturity Settlement</span>
                    <span className="text-base font-semibold text-slate-900 dark:text-foreground tabular-nums">
                      {formatBalance(subPreview.calc.maturityValueFormatted, selectedSubCurrency)}
                    </span>
                  </div>
                </div>
              )}

              {subscribingProduct.autoRenewAllowed && (
                <label className="flex items-center justify-between gap-3 rounded-md border border-slate-200 dark:border-border px-3 py-2.5 text-xs cursor-pointer">
                  <span>Auto-renew principal and yield into same term at maturity</span>
                  <Switch checked={subAutoRenew} onCheckedChange={setSubAutoRenew} />
                </label>
              )}

              <div className="space-y-2">
                <Label className="text-xs font-medium">Fixed-Term Custody Agreement</Label>
                <div className="rounded-md border border-slate-200 dark:border-border bg-slate-50 dark:bg-muted/30 p-3 text-xs text-slate-600 dark:text-muted-foreground leading-relaxed max-h-32 overflow-y-auto">
                  {subscribingProduct.agreementText}
                </div>
                <label className="flex items-start gap-2.5 text-xs cursor-pointer pt-1">
                  <Checkbox
                    checked={subAgreed}
                    onCheckedChange={(v) => setSubAgreed(Boolean(v))}
                    data-testid="checkbox-accept-fixed-term-agreement"
                  />
                  <span className="text-slate-700 dark:text-foreground leading-snug">
                    I confirm and accept the lock-up period ({formatTermDurationLabel(subscribingProduct.termMonths)}),
                    early-withdrawal restriction{subscribingProduct.earlyWithdrawalAllowed ? ` (${subscribingProduct.earlyPenaltyPercent}% penalty)` : ""},
                    and custody terms above.
                  </span>
                </label>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setSubscribingProduct(null)} disabled={subscribeMutation.isPending}>
              Cancel
            </Button>
            <Button
              onClick={handleSubscribeSubmit}
              disabled={!subAgreed || subscribeMutation.isPending}
              data-testid="button-confirm-fixed-term-subscribe"
              className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
            >
              {subscribeMutation.isPending ? "Locking Funds…" : "Confirm & Lock Funds"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Request Early Exit Dialog ─────────────────────────────────────── */}
      <Dialog open={!!earlyExitPos} onOpenChange={(o) => !o && setEarlyExitPos(null)}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card border-slate-200 dark:border-border text-slate-900 dark:text-foreground">
          <DialogHeader>
            <DialogTitle className="font-sans font-semibold text-lg">Request Early Redemption</DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-muted-foreground">
              {earlyExitPos?.productName} (FT-{earlyExitPos?.id})
            </DialogDescription>
          </DialogHeader>
          {earlyExitPos && (
            <div className="space-y-3 py-1 text-xs">
              <div className="rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-muted-foreground">Early Exit Penalty ({earlyExitPos.earlyPenaltyPercent}%):</span>
                  <span className="font-semibold tabular-nums text-rose-700 dark:text-rose-400">
                    -{fmtVal(earlyExitPos.estimatedEarlyPenaltyAmount ?? "0", earlyExitPos.currency)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-amber-200/70 dark:border-amber-800/50 pt-1.5">
                  <span className="font-medium text-slate-800 dark:text-foreground">Estimated Net Early Payout:</span>
                  <span className="font-semibold tabular-nums text-slate-900 dark:text-foreground">
                    {fmtVal(earlyExitPos.estimatedEarlyExitPayout ?? earlyExitPos.principalAmount, earlyExitPos.currency)}
                  </span>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Reason for Early Exit Request</Label>
                <Textarea
                  value={earlyExitReason}
                  onChange={(e) => setEarlyExitReason(e.target.value)}
                  placeholder="Describe why you need to unlock these funds prior to maturity..."
                  rows={3}
                />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEarlyExitPos(null)} disabled={earlyExitMutation.isPending}>
              Cancel
            </Button>
            <Button
              disabled={earlyExitReason.trim().length < 5 || earlyExitMutation.isPending}
              onClick={() => {
                if (!earlyExitPos) return;
                earlyExitMutation.mutate(
                  { id: earlyExitPos.id, reason: earlyExitReason.trim() },
                  {
                    onSuccess: () => {
                      toast({
                        title: "Early Exit Request Submitted",
                        description: "Your advisor will review and process the early settlement.",
                      });
                      setEarlyExitPos(null);
                    },
                    onError: (err: any) => toast({ title: "Request failed", description: err.message, variant: "destructive" }),
                  },
                );
              }}
              className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
            >
              {earlyExitMutation.isPending ? "Submitting…" : "Submit Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Claim Maturity Payout Dialog ──────────────────────────────────── */}
      <Dialog open={!!redeemPos} onOpenChange={(o) => !o && setRedeemPos(null)}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card border-slate-200 dark:border-border text-slate-900 dark:text-foreground">
          <DialogHeader>
            <DialogTitle className="font-sans font-semibold text-lg">Claim Maturity Settlement</DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-muted-foreground">
              {redeemPos?.productName} (FT-{redeemPos?.id})
            </DialogDescription>
          </DialogHeader>
          {redeemPos && (
            <div className="space-y-3 py-1 text-xs">
              <div className="rounded-md border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/30 p-3 flex items-center justify-between">
                <span className="font-medium text-emerald-900 dark:text-emerald-200">Total Maturity Credit</span>
                <span className="text-base font-semibold tabular-nums text-emerald-800 dark:text-emerald-300">
                  {fmtVal(redeemPos.projectedMaturityValue ?? redeemPos.principalAmount, redeemPos.currency)}
                </span>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Destination Account ({redeemPos.currency})</Label>
                <Select value={redeemAccountId} onValueChange={setRedeemAccountId}>
                  <SelectTrigger className="h-10 bg-white dark:bg-background border-slate-200 dark:border-border">
                    <SelectValue placeholder="Select destination account" />
                  </SelectTrigger>
                  <SelectContent>
                    {visibleAccounts
                      .filter((a: any) => !a.isFrozen && accountCurrency(a, user) === redeemPos.currency)
                      .map((a: any) => (
                        <SelectItem key={a.id} value={String(a.id)}>
                          {accountLabel(a)} ({fmtVal(a.balance, accountCurrency(a, user))})
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRedeemPos(null)} disabled={redeemMutation.isPending}>
              Cancel
            </Button>
            <Button
              disabled={!redeemAccountId || redeemMutation.isPending}
              onClick={() => {
                if (!redeemPos) return;
                redeemMutation.mutate(
                  { id: redeemPos.id, destinationAccountId: Number(redeemAccountId) },
                  {
                    onSuccess: () => {
                      toast({ title: "Maturity Funds Credited", description: "Principal and fixed yield settled to your account." });
                      setRedeemPos(null);
                    },
                    onError: (err: any) => toast({ title: "Settlement failed", description: err.message, variant: "destructive" }),
                  },
                );
              }}
              className="bg-emerald-700 hover:bg-emerald-800 text-white"
            >
              {redeemMutation.isPending ? "Crediting…" : "Credit Settlement"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Agreement Receipt Dialog ──────────────────────────────────────── */}
      <Dialog open={!!agreementPos} onOpenChange={(o) => !o && setAgreementPos(null)}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card border-slate-200 dark:border-border text-slate-900 dark:text-foreground">
          <DialogHeader>
            <DialogTitle className="font-sans font-semibold text-lg">Custody Lock-Up Agreement</DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-muted-foreground">
              FT-{agreementPos?.id} · {agreementPos?.productName}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs text-slate-600 dark:text-muted-foreground leading-relaxed">
            <p>{agreementPos?.agreementSnapshot}</p>
            {agreementPos?.agreementAcceptedAt && (
              <p className="text-[11px] font-mono text-slate-500">
                Accepted: {new Date(agreementPos.agreementAcceptedAt).toLocaleString()}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button onClick={() => setAgreementPos(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </LayoutShell>
  );
}

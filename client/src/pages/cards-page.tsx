import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useAccounts } from "@/hooks/use-finances";
import { useAuth } from "@/hooks/use-auth";
import { useClientControls } from "@/hooks/use-client-controls";
import { LayoutShell } from "@/components/layout-shell";
import { MetallicCard } from "@/components/metallic-card";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { accountLabel } from "@shared/account-display";
import { clientBalanceCurrency, formatBalance, type BalanceCurrency } from "@shared/balance-currency";
import { cn } from "@/lib/utils";
import type { CardKind, ClientCardRecord } from "@shared/client-controls";
import type { CardActivityRecord } from "@shared/wealth-automation";
import { validateEntityName } from "@shared/banking-validation";
import {
  CreditCard,
  Eye,
  Globe,
  KeyRound,
  Lock,
  PackageCheck,
  Plus,
  Receipt,
  Shield,
  ShoppingBag,
  Unlock,
} from "lucide-react";

const CARD_KIND_LABELS: Record<CardKind, string> = {
  physical: "Physical Metal Card",
  virtual: "Virtual Wealth Card",
  one_time: "Virtual One-Time Card",
  business_platinum: "Business Platinum",
};

const SHIPPING_STEPS = [
  { key: "ordered", label: "Ordered" },
  { key: "manufacturing", label: "Embossing" },
  { key: "shipped", label: "In Transit" },
  { key: "delivered", label: "Delivered" },
] as const;

export default function CardsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const { data: accounts } = useAccounts();
  const { features } = useClientControls();
  const currency = clientBalanceCurrency(user);
  const needsInitialDeposit = user?.initialDepositStatus === "required" || user?.initialDepositStatus === "pending_review";
  const kycRequired = Boolean(user?.kycStatus && user.kycStatus !== "verified");

  const allowedKinds: CardKind[] = features.allowedCardKinds.length > 0 ? features.allowedCardKinds : ["virtual"];
  const visibleAccounts = (accounts ?? []).filter((a: any) => !a.isHiddenFromClient);

  const [newCardLabel, setNewCardLabel] = useState("");
  const [newCardKind, setNewCardKind] = useState<CardKind>(allowedKinds[0]);
  const [newCardAccountId, setNewCardAccountId] = useState<string>("");

  // Card lifecycle dialog states
  const [activityCard, setActivityCard] = useState<ClientCardRecord | null>(null);
  const [revealCard, setRevealCard] = useState<ClientCardRecord | null>(null);
  const [revealPassword, setRevealPassword] = useState("");
  const [revealCode, setRevealCode] = useState("");
  const [revealedSecret, setRevealedSecret] = useState<{
    cardNumber: string;
    cvv: string;
    expiry: string;
    network: string;
    label: string;
  } | null>(null);

  const [pinCard, setPinCard] = useState<ClientCardRecord | null>(null);
  const [pinPassword, setPinPassword] = useState("");
  const [pinValue, setPinValue] = useState("");

  useEffect(() => {
    if (!allowedKinds.includes(newCardKind)) {
      setNewCardKind(allowedKinds[0]);
    }
  }, [allowedKinds, newCardKind]);

  useEffect(() => {
    if (!features.canAccessCards) {
      setLocation("/dashboard");
    }
  }, [features.canAccessCards, setLocation]);

  const { data: cards = [], isLoading } = useQuery<ClientCardRecord[]>({
    queryKey: ["/api/cards"],
    enabled: Boolean(user) && features.canAccessCards,
    retry: false,
  });

  const { data: cardActivity = [], isLoading: loadingActivity } = useQuery<CardActivityRecord[]>({
    queryKey: ["/api/cards", activityCard?.id, "activity"],
    queryFn: async () => (await apiRequest("GET", `/api/cards/${activityCard!.id}/activity`)).json(),
    enabled: Boolean(activityCard),
  });

  const createCardMutation = useMutation({
    mutationFn: async (payload: { label: string; cardKind: CardKind; accountId: number | null }) => {
      const res = await apiRequest("POST", "/api/cards", payload);
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/cards"] });
      setNewCardLabel("");
      toast({ title: "Card issued", description: "Your new card is ready for immediate use." });
    },
    onError: (err: any) => {
      toast({ title: "Unable to issue card", description: err.message, variant: "destructive" });
    },
  });

  const updateCardMutation = useMutation({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: number;
      patch: { status?: "active" | "locked"; fraudProtection?: boolean; onlinePayments?: boolean; internationalSpend?: boolean };
    }) => {
      const res = await apiRequest("PATCH", `/api/cards/${id}`, patch);
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/cards"] });
    },
    onError: (err: any) => {
      toast({ title: "Unable to update card", description: err.message, variant: "destructive" });
    },
  });

  const revealMutation = useMutation({
    mutationFn: async ({ id, password, code }: { id: number; password: string; code?: string }) =>
      (await apiRequest("POST", `/api/cards/${id}/reveal`, { password, code: code || undefined })).json(),
    onSuccess: (data) => {
      setRevealedSecret(data);
      setRevealPassword("");
      setRevealCode("");
    },
    onError: (err: any) => {
      toast({ title: "Verification failed", description: err.message, variant: "destructive" });
    },
  });

  const pinMutation = useMutation({
    mutationFn: async ({ id, password, pin }: { id: number; password: string; pin: string }) =>
      (await apiRequest("POST", `/api/cards/${id}/pin`, { password, pin })).json(),
    onSuccess: () => {
      toast({ title: "Card PIN updated", description: "Your new 4-digit PIN is active immediately." });
      setPinCard(null);
      setPinPassword("");
      setPinValue("");
    },
    onError: (err: any) => {
      toast({ title: "Could not update PIN", description: err.message, variant: "destructive" });
    },
  });

  if (!features.canAccessCards) {
    return null;
  }

  const showIssuanceColumn = features.canRequestNewCards && !needsInitialDeposit;

  return (
    <LayoutShell>
      <div className="space-y-6" data-testid="cards-page">
        <div>
          <h1 className="font-sans text-[28px] sm:text-[32px] font-semibold tracking-tight text-slate-900 dark:text-foreground">
            Wealth Cards
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">
            Manage physical, virtual, and single-use custodial cards issued to your portfolio
          </p>
        </div>

        {needsInitialDeposit && (
          <div
            className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-xs"
            data-testid="cards-activation-notice"
          >
            <div className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-foreground">
              <Lock className="w-3.5 h-3.5 text-[var(--site-brand)] dark:text-primary shrink-0" />
              <span>
                {kycRequired
                  ? "Complete KYC verification first before submitting your initial deposit to unlock card issuance."
                  : user?.initialDepositStatus === "pending_review"
                    ? "Initial deposit pending review — card issuance unlocks after verification."
                    : "Complete your initial deposit to unlock card issuance."}
              </span>
            </div>
            <Button
              size="sm"
              onClick={() => setLocation(kycRequired ? "/settings?tab=kyc" : "/transfers?tab=deposit")}
              className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md text-xs whitespace-nowrap shrink-0"
            >
              {kycRequired
                ? "Complete KYC Verification"
                : user?.initialDepositStatus === "pending_review"
                  ? "View Deposit"
                  : "Make Initial Deposit"}
            </Button>
          </div>
        )}

        <div className={cn("grid gap-6", showIssuanceColumn && "lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]")}>
          <div className="space-y-4">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 dark:text-muted-foreground flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-primary" />
              Issued Cards ({cards.length})
            </h2>

            {isLoading ? (
              <div className="border border-border rounded-lg p-6 text-sm text-muted-foreground bg-white dark:bg-card">
                Loading your issued cards…
              </div>
            ) : cards.length === 0 ? (
              <div className="border border-dashed border-border rounded-lg p-6 text-sm text-muted-foreground bg-white dark:bg-card">
                No cards have been issued yet.{showIssuanceColumn ? " Generate a virtual or one-time card using the issuance panel." : ""}
              </div>
            ) : (
              <div className="space-y-4">
                {cards.map((card) => {
                  const locked = card.status === "locked";
                  const adminLocked = card.status === "frozen" || card.status === "cancelled";
                  const shippingIdx = card.shippingStatus
                    ? SHIPPING_STEPS.findIndex((s) => s.key === card.shippingStatus)
                    : -1;
                  return (
                    <Card key={card.id} className="border-slate-200/90 dark:border-border bg-white dark:bg-card overflow-hidden">
                      <CardContent className="p-5 space-y-5">
                        <div className="grid gap-5 md:grid-cols-[260px_minmax(0,1fr)] items-start">
                          <div className="max-w-[260px]">
                            <MetallicCard
                              userName={user?.name || "Veritas Client"}
                              accountType={card.label}
                              accountNumber={`•••• •••• •••• ${card.last4}`}
                            />
                          </div>
                          <div className="space-y-4 min-w-0">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="text-base font-semibold text-foreground">{card.label}</span>
                                  <span className="text-xs font-mono text-muted-foreground">
                                    {card.network} ·••{card.last4}
                                  </span>
                                </div>
                                <p className="text-xs text-muted-foreground mt-0.5 capitalize">
                                  {card.cardKind.replace("_", " ")} · Expires {card.expiry}
                                  {card.accountLabel ? ` · Linked to ${card.accountLabel}` : ""}
                                </p>
                              </div>
                              <span
                                className={`text-xs font-semibold uppercase tracking-wide ${
                                  card.status === "active"
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : card.status === "locked"
                                    ? "text-amber-600 dark:text-amber-400"
                                    : "text-rose-600 dark:text-rose-400"
                                }`}
                              >
                                {card.status}
                              </span>
                            </div>

                            <div className="text-xs text-muted-foreground flex items-center justify-between border-y border-border/60 py-2">
                              <span>Daily spend limit</span>
                              <span className="font-sans tabular-nums font-medium text-foreground">
                                {features.forceHideBalances ? "••••••" : formatBalance(Number(card.dailyLimit || 0), currency)}
                              </span>
                            </div>

                            {/* Card Lifecycle Actions */}
                            <div className="flex flex-wrap gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs gap-1.5"
                                onClick={() => setActivityCard(card)}
                                data-testid={`button-card-activity-${card.id}`}
                              >
                                <Receipt className="w-3.5 h-3.5" /> Activity
                              </Button>
                              {card.status !== "cancelled" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-8 text-xs gap-1.5"
                                  onClick={() => {
                                    setRevealedSecret(null);
                                    setRevealPassword("");
                                    setRevealCode("");
                                    setRevealCard(card);
                                  }}
                                  data-testid={`button-card-reveal-${card.id}`}
                                >
                                  <Eye className="w-3.5 h-3.5" /> Reveal Card
                                </Button>
                              )}
                              {features.canManageOwnCards && !adminLocked && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-8 text-xs gap-1.5"
                                  onClick={() => {
                                    setPinPassword("");
                                    setPinValue("");
                                    setPinCard(card);
                                  }}
                                  data-testid={`button-card-pin-${card.id}`}
                                >
                                  <KeyRound className="w-3.5 h-3.5" /> Set PIN
                                </Button>
                              )}
                            </div>

                            {(card.cardKind === "physical" || card.shippingStatus) && (
                              <div className="rounded-md border border-slate-200/80 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                  <span className="font-semibold text-foreground inline-flex items-center gap-1.5">
                                    <PackageCheck className="w-3.5 h-3.5 text-primary" />
                                    Physical Card Delivery
                                  </span>
                                  {card.shippingCarrier && (
                                    <span className="font-mono text-muted-foreground">
                                      {card.shippingCarrier}
                                      {card.shippingTrackingNumber ? ` · ${card.shippingTrackingNumber}` : ""}
                                    </span>
                                  )}
                                </div>
                                <div className="grid grid-cols-4 gap-1.5">
                                  {SHIPPING_STEPS.map((st, idx) => {
                                    const active = shippingIdx >= idx;
                                    return (
                                      <div key={st.key} className="space-y-1">
                                        <div className={cn("h-1 rounded-full", active ? "bg-emerald-600" : "bg-slate-200 dark:bg-border")} />
                                        <p className={cn("text-[10px] font-medium text-center", active ? "text-foreground" : "text-muted-foreground")}>
                                          {st.label}
                                        </p>
                                      </div>
                                    );
                                  })}
                                </div>
                                {card.estimatedDelivery && (
                                  <p className="text-[11px] text-muted-foreground">
                                    Est. delivery: {card.estimatedDelivery}
                                  </p>
                                )}
                              </div>
                            )}

                            {features.canManageOwnCards && !adminLocked && (
                              features.canLockOwnCardsOnly ? (
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <span className="text-muted-foreground">
                                    Spending channel settings are managed by Private Client Operations.
                                  </span>
                                  <Button
                                    size="sm"
                                    variant={locked ? "default" : "outline"}
                                    disabled={updateCardMutation.isPending}
                                    onClick={() =>
                                      updateCardMutation.mutate({
                                        id: card.id,
                                        patch: { status: locked ? "active" : "locked" },
                                      })
                                    }
                                    className="h-8 text-xs gap-1.5 whitespace-nowrap"
                                  >
                                    {locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                                    {locked ? "Unlock Card" : "Instant Lock"}
                                  </Button>
                                </div>
                              ) : (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="flex items-center gap-1.5 text-muted-foreground">
                                      <Shield className="w-3.5 h-3.5" /> Fraud Protection
                                    </span>
                                    <Switch
                                      checked={card.fraudProtection}
                                      disabled={updateCardMutation.isPending}
                                      onCheckedChange={(val) =>
                                        updateCardMutation.mutate({ id: card.id, patch: { fraudProtection: val } })
                                      }
                                    />
                                  </div>
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="flex items-center gap-1.5 text-muted-foreground">
                                      <ShoppingBag className="w-3.5 h-3.5" /> Online Spend
                                    </span>
                                    <Switch
                                      checked={card.onlinePayments}
                                      disabled={updateCardMutation.isPending}
                                      onCheckedChange={(val) =>
                                        updateCardMutation.mutate({ id: card.id, patch: { onlinePayments: val } })
                                      }
                                    />
                                  </div>
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="flex items-center gap-1.5 text-muted-foreground">
                                      <Globe className="w-3.5 h-3.5" /> International
                                    </span>
                                    <Switch
                                      checked={card.internationalSpend}
                                      disabled={updateCardMutation.isPending}
                                      onCheckedChange={(val) =>
                                        updateCardMutation.mutate({ id: card.id, patch: { internationalSpend: val } })
                                      }
                                    />
                                  </div>
                                  <div className="flex items-center justify-end">
                                    <Button
                                      size="sm"
                                      variant={locked ? "default" : "outline"}
                                      disabled={updateCardMutation.isPending}
                                      onClick={() =>
                                        updateCardMutation.mutate({
                                          id: card.id,
                                          patch: { status: locked ? "active" : "locked" },
                                        })
                                      }
                                      className="h-8 text-xs gap-1.5 whitespace-nowrap"
                                    >
                                      {locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                                      {locked ? "Unlock Card" : "Instant Lock"}
                                    </Button>
                                  </div>
                                </div>
                              )
                            )}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>

          {showIssuanceColumn && (
            <div className="space-y-4">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 dark:text-muted-foreground flex items-center gap-2">
                <Plus className="w-4 h-4 text-primary" />
                Issue Virtual Card
              </h2>
              <Card className="border-slate-200/90 dark:border-border bg-white dark:bg-card">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Generate Card</CardTitle>
                  <CardDescription className="text-xs">
                    Create a dedicated virtual, single-use, or corporate platinum card linked to one of your accounts.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground">Card Label</label>
                    <Input
                      placeholder="e.g. Executive Travel Virtual"
                      value={newCardLabel}
                      onChange={(e) => setNewCardLabel(e.target.value)}
                      data-testid="input-new-card-label"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground">Card Type</label>
                    <select
                      value={newCardKind}
                      onChange={(e) => setNewCardKind(e.target.value as CardKind)}
                      className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                    >
                      {allowedKinds.map((kind) => (
                        <option key={kind} value={kind}>
                          {CARD_KIND_LABELS[kind]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground">Linked Account (Optional)</label>
                    <select
                      value={newCardAccountId}
                      onChange={(e) => setNewCardAccountId(e.target.value)}
                      className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                    >
                      <option value="">Portfolio Default</option>
                      {visibleAccounts.map((acc) => (
                        <option key={acc.id} value={String(acc.id)}>
                          {accountLabel(acc)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    className="w-full"
                    data-funds-action=""
                    disabled={!newCardLabel.trim() || createCardMutation.isPending}
                    onClick={() => {
                      const labelCheck = validateEntityName(newCardLabel, "Card label");
                      if (!labelCheck.valid) {
                        toast({ title: "Invalid card label", description: labelCheck.message, variant: "destructive" });
                        return;
                      }
                      createCardMutation.mutate({
                        label: labelCheck.normalized,
                        cardKind: newCardKind,
                        accountId: newCardAccountId ? Number(newCardAccountId) : null,
                      });
                    }}
                  >
                    {createCardMutation.isPending ? "Generating…" : "Generate Card"}
                  </Button>
                  {features.maxCardDailyLimit !== null && (
                    <p className="text-[11px] text-muted-foreground text-center">
                      New cards are capped at {formatBalance(features.maxCardDailyLimit, currency)} daily spend limit.
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </div>

      {/* Card Activity Dialog */}
      <Dialog open={Boolean(activityCard)} onOpenChange={(o) => !o && setActivityCard(null)}>
        <DialogContent className="sm:max-w-lg bg-white dark:bg-card">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              Card Activity · {activityCard?.label} (••{activityCard?.last4})
            </DialogTitle>
            <DialogDescription className="text-xs">
              Settled and pending merchant authorizations linked to this card.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 overflow-y-auto divide-y divide-border/60">
            {loadingActivity ? (
              <p className="py-6 text-xs text-muted-foreground text-center">Loading authorizations…</p>
            ) : cardActivity.length === 0 ? (
              <p className="py-6 text-xs text-muted-foreground text-center">No card spend recorded yet.</p>
            ) : (
              cardActivity.map((act) => (
                <div key={act.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{act.merchant}</p>
                    <p className="text-xs text-muted-foreground">
                      {act.category} · {new Date(act.createdAt).toLocaleDateString("en-CA")} ·{" "}
                      <span className="capitalize">{act.status}</span>
                    </p>
                  </div>
                  <p className="font-sans text-sm font-semibold tabular-nums whitespace-nowrap">
                    {features.forceHideBalances ? "••••" : formatBalance(act.amount, (act.currency || currency) as BalanceCurrency)}
                  </p>
                </div>
              ))
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setActivityCard(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Step-Up Reveal Credentials Dialog */}
      <Dialog
        open={Boolean(revealCard)}
        onOpenChange={(o) => {
          if (!o) {
            setRevealCard(null);
            setRevealedSecret(null);
            setRevealPassword("");
            setRevealCode("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md bg-white dark:bg-card">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Reveal Full Card Credentials</DialogTitle>
            <DialogDescription className="text-xs">
              Verify your identity to view the full card number and security code for {revealCard?.label}.
            </DialogDescription>
          </DialogHeader>
          {revealedSecret ? (
            <div className="space-y-3 rounded-md border border-emerald-300/60 dark:border-emerald-800/60 bg-slate-950 text-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span>{revealedSecret.label}</span>
                <span>{revealedSecret.network}</span>
              </div>
              <p className="font-mono text-lg tracking-wider font-semibold tabular-nums" data-testid="revealed-card-pan">
                {revealedSecret.cardNumber}
              </p>
              <div className="flex items-center gap-6 text-xs">
                <div>
                  <span className="text-slate-400 block">Expires</span>
                  <span className="font-mono font-semibold">{revealedSecret.expiry}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">CVV / CVC</span>
                  <span className="font-mono font-semibold" data-testid="revealed-card-cvv">{revealedSecret.cvv}</span>
                </div>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!revealCard) return;
                revealMutation.mutate({ id: revealCard.id, password: revealPassword, code: revealCode });
              }}
              className="space-y-3"
            >
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Account Password</label>
                <Input
                  type="password"
                  required
                  value={revealPassword}
                  onChange={(e) => setRevealPassword(e.target.value)}
                  placeholder="Enter password"
                  data-testid="input-reveal-password"
                />
              </div>
              {user?.twoFactorEnabled && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Authenticator or Recovery Code</label>
                  <Input
                    value={revealCode}
                    onChange={(e) => setRevealCode(e.target.value)}
                    placeholder="6-digit code"
                    data-testid="input-reveal-2fa"
                  />
                </div>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" size="sm" onClick={() => setRevealCard(null)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={revealMutation.isPending} data-testid="button-confirm-reveal">
                  {revealMutation.isPending ? "Verifying…" : "Reveal Details"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Set Card PIN Dialog */}
      <Dialog open={Boolean(pinCard)} onOpenChange={(o) => !o && setPinCard(null)}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Set 4-Digit Card PIN</DialogTitle>
            <DialogDescription className="text-xs">
              Update the ATM &amp; point-of-sale PIN for {pinCard?.label} (••{pinCard?.last4}).
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!pinCard) return;
              pinMutation.mutate({ id: pinCard.id, password: pinPassword, pin: pinValue });
            }}
            className="space-y-3"
          >
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Account Password</label>
              <Input
                type="password"
                required
                value={pinPassword}
                onChange={(e) => setPinPassword(e.target.value)}
                placeholder="Enter password"
                data-testid="input-pin-password"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">New 4-Digit PIN</label>
              <Input
                type="password"
                inputMode="numeric"
                maxLength={4}
                pattern="\d{4}"
                required
                value={pinValue}
                onChange={(e) => setPinValue(e.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder="••••"
                data-testid="input-new-card-pin"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setPinCard(null)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={pinMutation.isPending || pinValue.length !== 4} data-testid="button-confirm-pin">
                {pinMutation.isPending ? "Saving…" : "Update PIN"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </LayoutShell>
  );
}


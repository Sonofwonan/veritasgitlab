import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useAccounts } from "@/hooks/use-finances";
import { useAuth } from "@/hooks/use-auth";
import { useClientControls } from "@/hooks/use-client-controls";
import { LayoutShell } from "@/components/layout-shell";
import { MetallicCard } from "@/components/metallic-card";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { accountLabel } from "@shared/account-display";
import { clientBalanceCurrency, formatBalance } from "@shared/balance-currency";
import { cn } from "@/lib/utils";
import type { CardKind, ClientCardRecord } from "@shared/client-controls";
import { validateEntityName } from "@shared/banking-validation";
import { CreditCard, Shield, Lock, Unlock, Globe, ShoppingBag, Plus } from "lucide-react";

const CARD_KIND_LABELS: Record<CardKind, string> = {
  physical: "Physical Metal Card",
  virtual: "Virtual Wealth Card",
  one_time: "Virtual One-Time Card",
  business_platinum: "Business Platinum",
};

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
    </LayoutShell>
  );
}

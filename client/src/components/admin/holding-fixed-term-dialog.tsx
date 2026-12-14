import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_EARLY_RELEASE_POLICY,
  EARLY_RELEASE_NOTIFICATION_CHANNELS,
  MAX_FIXED_TERM_MONTHS,
  MIN_FIXED_TERM_MONTHS,
  addMonthsUtc,
  calculateHoldingEarlyExitPenalty,
  formatCompactRemainingCountdown,
  formatCompactTermShort,
  type EarlyReleaseNotificationChannel,
  type EarlyReleasePolicySettings,
  type FixedTermProduct,
} from "@shared/fixed-terms";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { Lock, Unlock } from "lucide-react";
import { adminFetch, StatusLabel } from "./admin-status";

export type HoldingFixedTermTarget = {
  id: number;
  symbol: string;
  shares: string | number;
  purchasePrice?: string | number | null;
  currentPrice?: string | number | null;
  accountLabel?: string;
  userId?: number;
  userName?: string;
  fixedTermProductId?: number | null;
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
  earlyReleaseReviewedAt?: string | Date | null;
  earlyReleaseReviewedBy?: string | null;
  earlyReleaseDecisionReason?: string | null;
  earlyWithdrawalAllowed?: boolean | null;
  earlyPenaltyPercent?: string | number | null;
  earlyReleasePenaltyWaived?: boolean | null;
  earlyReleasePenaltyAmount?: string | number | null;
  earlyReleasePenaltyCurrency?: string | null;
};

const CHANNEL_LABELS: Record<EarlyReleaseNotificationChannel, string> = {
  in_app: "Portal Inbox",
  email: "Email",
  sms: "SMS",
  whatsapp: "WhatsApp",
};

function toIsoDateInput(dt?: string | Date | null, fallbackNow = false): string {
  if (!dt) return fallbackNow ? new Date().toISOString().slice(0, 10) : "";
  const parsed = new Date(dt);
  if (Number.isNaN(parsed.getTime())) return fallbackNow ? new Date().toISOString().slice(0, 10) : "";
  return parsed.toISOString().slice(0, 10);
}

export function HoldingFixedTermBadge({ holding }: { holding: HoldingFixedTermTarget }) {
  const hasTerm = Boolean(holding.fixedTermMonths != null || holding.fixedTermMaturityDate);
  if (!hasTerm) {
    return <span className="font-mono text-[11px] text-slate-500">No fixed term</span>;
  }
  const countdown = formatCompactRemainingCountdown(holding.fixedTermMaturityDate);
  const shortTerm = holding.fixedTermMonths != null ? formatCompactTermShort(holding.fixedTermMonths) : "Term";
  const isLocked = Boolean(holding.fixedTermLocked && !countdown.isMatured);
  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <StatusLabel tone={isLocked ? "amber" : countdown.isMatured ? "emerald" : "neutral"}>
        {isLocked ? <Lock className="w-2.5 h-2.5 mr-1 inline" /> : <Unlock className="w-2.5 h-2.5 mr-1 inline" />}
        {shortTerm} · {countdown.maturityShort}
      </StatusLabel>
      <span className="font-mono text-[11px] text-slate-400 tabular-nums">{countdown.compact}</span>
      {isLocked && holding.earlyPenaltyPercent != null && (
        <span className="font-mono text-[10px] text-slate-400">
          ({Number(holding.earlyPenaltyPercent).toFixed(2)}% exit fee)
        </span>
      )}
      {isLocked && holding.earlyReleaseStatus === "requested" && (
        <StatusLabel tone="amber">Early Release Req.</StatusLabel>
      )}
      {isLocked && holding.earlyReleaseStatus === "declined" && (
        <StatusLabel tone="red">Release Declined</StatusLabel>
      )}
    </div>
  );
}

export function AdminHoldingFixedTermDialog({
  holding,
  open,
  onOpenChange,
  adminKey,
  onSaved,
}: {
  holding: HoldingFixedTermTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adminKey: string;
  onSaved?: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const productsQuery = useQuery<FixedTermProduct[]>({
    queryKey: ["/api/admin/fixed-terms/products"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/fixed-terms/products", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: open,
  });

  const policyQuery = useQuery<EarlyReleasePolicySettings>({
    queryKey: ["/api/admin/early-release/settings"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/early-release/settings", adminKey);
      if (!res.ok) return DEFAULT_EARLY_RELEASE_POLICY;
      return res.json();
    },
    enabled: open,
  });

  const policy = policyQuery.data ?? DEFAULT_EARLY_RELEASE_POLICY;

  const products = useMemo(
    () => (productsQuery.data ?? []).slice().sort((a, b) => a.termMonths - b.termMonths),
    [productsQuery.data],
  );

  const [selectedPreset, setSelectedPreset] = useState<string>("custom");
  const [label, setLabel] = useState("24M Fixed-Term Custody");
  const [termMonths, setTermMonths] = useState("24");
  const [apy, setApy] = useState("6.50");
  const [startDate, setStartDate] = useState(toIsoDateInput(null, true));
  const [maturityDate, setMaturityDate] = useState("");
  const [locked, setLocked] = useState(true);
  const [earlyWithdrawalAllowed, setEarlyWithdrawalAllowed] = useState(true);
  const [earlyPenaltyPercent, setEarlyPenaltyPercent] = useState("2.50");
  const [notes, setNotes] = useState("");
  const [notifyClient, setNotifyClient] = useState(true);

  useEffect(() => {
    if (!open || !holding) return;
    const hasExisting = holding.fixedTermMonths != null || holding.fixedTermMaturityDate != null;
    const initMonths = holding.fixedTermMonths ?? 12;
    const initStart = toIsoDateInput(holding.fixedTermStartDate, true);
    const initMat = holding.fixedTermMaturityDate
      ? toIsoDateInput(holding.fixedTermMaturityDate)
      : toIsoDateInput(addMonthsUtc(new Date(initStart), initMonths));

    setSelectedPreset(holding.fixedTermProductId ? String(holding.fixedTermProductId) : "custom");
    setLabel(holding.fixedTermLabel || `${formatCompactTermShort(initMonths)} Fixed Term`);
    setTermMonths(String(initMonths));
    setApy(holding.fixedTermApy != null ? String(holding.fixedTermApy) : "");
    setStartDate(initStart);
    setMaturityDate(initMat);
    setLocked(hasExisting ? Boolean(holding.fixedTermLocked) : true);
    setEarlyWithdrawalAllowed(holding.earlyWithdrawalAllowed ?? true);
    setEarlyPenaltyPercent(
      holding.earlyPenaltyPercent != null
        ? Number(holding.earlyPenaltyPercent).toFixed(2)
        : Number(policy.defaultHoldingPenaltyPercent).toFixed(2),
    );
    setNotes(holding.fixedTermAdminNotes || "");
    setNotifyClient(true);
  }, [open, holding, policy.defaultHoldingPenaltyPercent]);

  const handleSelectPreset = (val: string) => {
    setSelectedPreset(val);
    if (val === "custom") return;
    const prod = products.find((p) => String(p.id) === val);
    if (!prod) return;
    setLabel(prod.name);
    setTermMonths(String(prod.termMonths));
    setApy(Number(prod.apyPercent).toFixed(2));
    setEarlyWithdrawalAllowed(prod.earlyWithdrawalAllowed);
    setEarlyPenaltyPercent(Number(prod.earlyPenaltyPercent).toFixed(2));
    const baseStart = startDate ? new Date(startDate) : new Date();
    if (!Number.isNaN(baseStart.getTime())) {
      setMaturityDate(toIsoDateInput(addMonthsUtc(baseStart, prod.termMonths)));
    }
  };

  const recalcMaturity = (nextStart: string, nextMonths: string) => {
    const m = Number(nextMonths);
    const s = new Date(nextStart);
    if (Number.isFinite(m) && m >= MIN_FIXED_TERM_MONTHS && !Number.isNaN(s.getTime())) {
      setMaturityDate(toIsoDateInput(addMonthsUtc(s, m)));
    }
  };

  const saveMutation = useMutation({
    mutationFn: async (clearFixedTerm: boolean) => {
      if (!holding) return;
      const body = clearFixedTerm
        ? { clearFixedTerm: true, notifyClient }
        : {
            fixedTermProductId: selectedPreset !== "custom" ? Number(selectedPreset) : null,
            fixedTermLabel: label.trim() || `${termMonths}M Fixed Term`,
            fixedTermMonths: Number(termMonths),
            fixedTermApy: apy.trim() === "" ? null : Number(apy),
            fixedTermStartDate: startDate ? new Date(`${startDate}T00:00:00.000Z`).toISOString() : undefined,
            fixedTermMaturityDate: maturityDate ? new Date(`${maturityDate}T00:00:00.000Z`).toISOString() : undefined,
            fixedTermLocked: locked,
            earlyWithdrawalAllowed,
            earlyPenaltyPercent: Math.max(0, Math.min(100, Number(earlyPenaltyPercent) || 0)),
            fixedTermAdminNotes: notes.trim() || null,
            notifyClient,
          };
      const res = await adminFetch(`/api/admin/investments/${holding.id}/fixed-term`, adminKey, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to update holding fixed term");
      return json;
    },
    onSuccess: (_data, clearFixedTerm) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/investments"] });
      if (holding?.userId) {
        qc.invalidateQueries({ queryKey: ["/api/admin/users", holding.userId, "details"] });
      }
      qc.invalidateQueries({ queryKey: ["/api/investments"] });
      onSaved?.();
      onOpenChange(false);
      toast({
        title: clearFixedTerm ? "Fixed-term lock removed" : "Holding fixed term updated",
        description: clearFixedTerm
          ? `${holding?.symbol} is now standard liquid custody.`
          : `${holding?.symbol} set to ${formatCompactTermShort(Number(termMonths))} (maturity ${maturityDate}).`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Update failed", description: err.message, variant: "destructive" });
    },
  });

  const monthsNum = Number(termMonths);
  const monthsValid =
    Number.isInteger(monthsNum) && monthsNum >= MIN_FIXED_TERM_MONTHS && monthsNum <= MAX_FIXED_TERM_MONTHS;
  const hasExistingTerm = Boolean(holding?.fixedTermMonths != null || holding?.fixedTermMaturityDate != null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto"
        data-testid="dialog-admin-holding-fixed-term"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold flex items-center gap-2">
            <Lock className="w-4 h-4 text-emerald-400" />
            Manage Holding Fixed Term · {holding?.symbol}
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400">
            Attach, modify, lock, or remove fixed-term custody schedules (&ge; {MIN_FIXED_TERM_MONTHS} months) on{" "}
            {holding ? `${Number(holding.shares).toFixed(4)} shares` : "this holding"}
            {holding?.accountLabel ? ` (${holding.accountLabel})` : ""}. Only administrators can modify attached fixed terms.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 text-xs py-1">
          {holding?.earlyReleaseStatus === "requested" && (
            <div className="rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200 space-y-0.5">
              <p className="font-semibold">Pending Client Early Release Request</p>
              {holding.earlyReleaseReason && <p className="text-amber-200/90">{holding.earlyReleaseReason}</p>}
            </div>
          )}
          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Apply Fixed-Term Offering Preset</Label>
            <Select value={selectedPreset} onValueChange={handleSelectPreset}>
              <SelectTrigger className="h-9 bg-slate-900 border-slate-700 text-white text-xs">
                <SelectValue placeholder="Choose offering or custom" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="custom">Custom Duration (&ge; 7M)</SelectItem>
                {products.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {formatCompactTermShort(p.termMonths)} ({p.termMonths}M) · {Number(p.apyPercent).toFixed(2)}% — {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2 space-y-1">
              <Label className="text-xs text-slate-300">Schedule Label</Label>
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. 24M Institutional Custody Lock"
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-slate-300">Duration (Months, min 7)</Label>
              <Input
                type="number"
                min={MIN_FIXED_TERM_MONTHS}
                max={MAX_FIXED_TERM_MONTHS}
                value={termMonths}
                onChange={(e) => {
                  setTermMonths(e.target.value);
                  setSelectedPreset("custom");
                  recalcMaturity(startDate, e.target.value);
                }}
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs font-mono"
              />
              {!monthsValid && (
                <p className="text-[11px] text-rose-400">
                  Must be an integer between {MIN_FIXED_TERM_MONTHS} and {MAX_FIXED_TERM_MONTHS} months.
                </p>
              )}
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-slate-300">Reference APY % (optional)</Label>
              <Input
                type="number"
                step="0.01"
                value={apy}
                onChange={(e) => setApy(e.target.value)}
                placeholder="e.g. 6.50"
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-slate-300">Start Date</Label>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  recalcMaturity(e.target.value, termMonths);
                }}
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-slate-300">Maturity Date</Label>
              <Input
                type="date"
                value={maturityDate}
                onChange={(e) => setMaturityDate(e.target.value)}
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs font-mono"
              />
            </div>

            <div className="sm:col-span-2 space-y-1">
              <Label className="text-xs text-slate-300">Early Exit Penalty % (0–100)</Label>
              <Input
                type="number"
                min={0}
                max={100}
                step="0.25"
                value={earlyPenaltyPercent}
                onChange={(e) => setEarlyPenaltyPercent(e.target.value)}
                data-testid="input-holding-early-penalty-percent"
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2.5">
            <div>
              <p className="font-medium text-white">Enforce Custody Lock</p>
              <p className="text-[11px] text-slate-400">Blocks client self-service share sales until maturity date.</p>
            </div>
            <Switch checked={locked} onCheckedChange={setLocked} data-testid="switch-holding-fixed-term-lock" />
          </div>

          <div className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2.5">
            <div>
              <p className="font-medium text-white">Allow Client Early Release Requests</p>
              <p className="text-[11px] text-slate-400">When disabled, client cannot submit early unlock requests for this lot.</p>
            </div>
            <Switch
              checked={earlyWithdrawalAllowed}
              onCheckedChange={setEarlyWithdrawalAllowed}
              data-testid="switch-holding-early-withdrawal-allowed"
            />
          </div>

          <div className="space-y-1">
            <Label className="text-xs text-slate-300">Advisor / Admin Notes (visible in client &apos;ⓘ&apos; highlight)</Label>
            <Textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional custody terms or advisor notes..."
              className="bg-slate-900 border-slate-700 text-white text-xs resize-none"
            />
          </div>

          <label className="flex items-center gap-2 cursor-pointer text-slate-300">
            <Checkbox checked={notifyClient} onCheckedChange={(c) => setNotifyClient(Boolean(c))} />
            <span>Send notification alert to client about updated holding term</span>
          </label>
        </div>

        <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-between gap-2 pt-2">
          <div>
            {hasExistingTerm && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={saveMutation.isPending}
                onClick={() => saveMutation.mutate(true)}
                data-testid="button-clear-holding-fixed-term"
                className="border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs"
              >
                Remove Fixed Term
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2 justify-end">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="border-slate-700 text-slate-300 text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!monthsValid || !maturityDate || saveMutation.isPending}
              onClick={() => saveMutation.mutate(false)}
              data-testid="button-save-holding-fixed-term"
              className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
            >
              {saveMutation.isPending ? "Saving…" : "Save Fixed Term"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AdminHoldingEarlyReleaseDecisionDialog({
  holding,
  defaultDecision = "approve_unlock",
  open,
  onOpenChange,
  adminKey,
  onSaved,
}: {
  holding: HoldingFixedTermTarget | null;
  defaultDecision?: "approve_unlock" | "decline";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adminKey: string;
  onSaved?: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const policyQuery = useQuery<EarlyReleasePolicySettings>({
    queryKey: ["/api/admin/early-release/settings"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/early-release/settings", adminKey);
      if (!res.ok) return DEFAULT_EARLY_RELEASE_POLICY;
      return res.json();
    },
    enabled: open,
  });

  const policy = policyQuery.data ?? DEFAULT_EARLY_RELEASE_POLICY;

  const [decision, setDecision] = useState<"approve_unlock" | "decline">(defaultDecision);
  const [penaltyPercent, setPenaltyPercent] = useState("2.50");
  const [waivePenalty, setWaivePenalty] = useState(false);
  const [customPenaltyAmount, setCustomPenaltyAmount] = useState("");
  const [chargeAccount, setChargeAccount] = useState(true);
  const [reason, setReason] = useState("");
  const [notifyClient, setNotifyClient] = useState(true);
  const [channels, setChannels] = useState<EarlyReleaseNotificationChannel[]>(["in_app", "email"]);

  useEffect(() => {
    if (!open || !holding) return;
    setDecision(defaultDecision);
    setPenaltyPercent(
      holding.earlyPenaltyPercent != null
        ? Number(holding.earlyPenaltyPercent).toFixed(2)
        : Number(policy.defaultHoldingPenaltyPercent).toFixed(2),
    );
    setWaivePenalty(policy.holdingPenaltyMode === "waive_by_default");
    setCustomPenaltyAmount("");
    setChargeAccount(policy.holdingPenaltyMode === "deduct_account_cash");
    setChannels(
      defaultDecision === "approve_unlock"
        ? policy.defaultApprovalChannels
        : policy.defaultDeclineChannels,
    );
    setReason(
      defaultDecision === "approve_unlock"
        ? policy.defaultApprovalNote
        : policy.defaultDeclineNote,
    );
    setNotifyClient(true);
  }, [open, holding, defaultDecision, policy]);

  const penaltyPreview = useMemo(() => {
    if (!holding) return { marketValueFormatted: "0.00", penaltyFormatted: "0.00" };
    const unitPrice = Number(holding.currentPrice ?? holding.purchasePrice ?? 0);
    return calculateHoldingEarlyExitPenalty({
      shares: holding.shares,
      unitPrice,
      penaltyPercent: Number(penaltyPercent) || 0,
    });
  }, [holding, penaltyPercent]);

  const effectiveFeeAmount = waivePenalty
    ? "0.00"
    : customPenaltyAmount.trim() !== "" && Number.isFinite(Number(customPenaltyAmount))
      ? Math.max(0, Number(customPenaltyAmount)).toFixed(2)
      : penaltyPreview.penaltyFormatted;

  const decisionMutation = useMutation({
    mutationFn: async () => {
      if (!holding) return;
      const pctNum = Math.max(0, Math.min(100, Number(penaltyPercent) || 0));
      const res = await adminFetch(`/api/admin/investments/${holding.id}/early-release-decision`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          decision,
          reason: reason.trim() || undefined,
          notifyClient,
          channels,
          penaltyPercent: pctNum,
          waivePenalty,
          customPenaltyAmount: customPenaltyAmount.trim() !== "" ? customPenaltyAmount.trim() : null,
          chargeAccount,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to process early release decision");
      return json;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/investments"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/early-release/settings"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/transactions"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/stats"] });
      if (holding?.userId) {
        qc.invalidateQueries({ queryKey: ["/api/admin/users", holding.userId, "details"] });
      }
      qc.invalidateQueries({ queryKey: ["/api/investments"] });
      onSaved?.();
      onOpenChange(false);
      toast({
        title: decision === "approve_unlock" ? "Holding unlocked for client" : "Early release request declined",
        description:
          decision === "approve_unlock"
            ? waivePenalty
              ? `${holding?.symbol} custody lock lifted (exit fee waived).`
              : `${holding?.symbol} unlocked with $${effectiveFeeAmount} exit fee.`
            : `${holding?.symbol} remains locked until maturity.`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Action failed", description: err.message, variant: "destructive" });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto"
        data-testid="dialog-admin-holding-early-release-decision"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold flex items-center gap-2">
            {decision === "approve_unlock" ? (
              <Unlock className="w-4 h-4 text-emerald-400" />
            ) : (
              <Lock className="w-4 h-4 text-amber-400" />
            )}
            Review Holding Early Release · {holding?.symbol}
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400">
            {holding
              ? `${Number(holding.shares).toFixed(4)} shares${holding.accountLabel ? ` (${holding.accountLabel})` : ""}`
              : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs py-1">
          {holding?.earlyReleaseReason && (
            <div className="rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-amber-200 space-y-0.5">
              <p className="font-semibold">Client Request Reason:</p>
              <p className="text-amber-100/90">{holding.earlyReleaseReason}</p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Decision</Label>
            <Select
              value={decision}
              onValueChange={(v) => {
                const next = v as "approve_unlock" | "decline";
                setDecision(next);
                setChannels(
                  next === "approve_unlock"
                    ? policy.defaultApprovalChannels
                    : policy.defaultDeclineChannels,
                );
                setReason(
                  next === "approve_unlock"
                    ? policy.defaultApprovalNote
                    : policy.defaultDeclineNote,
                );
              }}
            >
              <SelectTrigger className="h-9 bg-slate-900 border-slate-700 text-white text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="approve_unlock">Approve &amp; Lift Custody Lock</SelectItem>
                <SelectItem value="decline">Decline Request &amp; Keep Lock</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {decision === "approve_unlock" && (
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-3">
              <div className="flex items-center justify-between text-[11px] text-slate-300">
                <span>Estimated Market Value:</span>
                <span className="font-mono font-semibold text-white">${penaltyPreview.marketValueFormatted}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-300">Exit Penalty % (0–100)</Label>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.25"
                    disabled={waivePenalty}
                    value={penaltyPercent}
                    onChange={(e) => setPenaltyPercent(e.target.value)}
                    data-testid="input-decision-penalty-percent"
                    className="h-8 bg-slate-950 border-slate-700 text-white font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-300">Custom Fee Override ($ optional)</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    disabled={waivePenalty}
                    value={customPenaltyAmount}
                    onChange={(e) => setCustomPenaltyAmount(e.target.value)}
                    placeholder={penaltyPreview.penaltyFormatted}
                    data-testid="input-decision-custom-penalty"
                    className="h-8 bg-slate-950 border-slate-700 text-white font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200">
                  <Checkbox
                    checked={waivePenalty}
                    onCheckedChange={(c) => setWaivePenalty(Boolean(c))}
                    data-testid="checkbox-decision-waive-penalty"
                  />
                  <span>Waive early-release exit fee ($0.00)</span>
                </label>

                {!waivePenalty && (
                  <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200">
                    <Checkbox
                      checked={chargeAccount}
                      onCheckedChange={(c) => setChargeAccount(Boolean(c))}
                      data-testid="checkbox-decision-charge-account"
                    />
                    <span>Deduct fee (${effectiveFeeAmount}) from client&apos;s funding cash account</span>
                  </label>
                )}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Decision Note / Reason Sent to Client</Label>
            <Textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="bg-slate-900 border-slate-700 text-white text-xs resize-none"
            />
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 cursor-pointer text-slate-300">
              <Checkbox checked={notifyClient} onCheckedChange={(c) => setNotifyClient(Boolean(c))} />
              <span>Notify client about this decision</span>
            </label>
            {notifyClient && (
              <div className="flex flex-wrap gap-3 pl-6">
                {EARLY_RELEASE_NOTIFICATION_CHANNELS.map((ch) => (
                  <label key={ch} className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                    <Checkbox
                      checked={channels.includes(ch)}
                      onCheckedChange={() =>
                        setChannels((prev) => {
                          const next = prev.includes(ch) ? prev.filter((x) => x !== ch) : [...prev, ch];
                          return next.length > 0 ? next : ["in_app"];
                        })
                      }
                    />
                    <span>{CHANNEL_LABELS[ch]}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="border-slate-700 text-slate-300 text-xs"
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={decisionMutation.isPending}
            onClick={() => decisionMutation.mutate()}
            data-testid="button-confirm-holding-early-release-decision"
            className={
              decision === "approve_unlock"
                ? "bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                : "bg-amber-600 hover:bg-amber-500 text-white text-xs"
            }
          >
            {decisionMutation.isPending
              ? "Processing…"
              : decision === "approve_unlock"
                ? waivePenalty
                  ? "Approve & Unlock ($0 Fee)"
                  : `Approve & Unlock ($${effectiveFeeAmount} Fee)`
                : "Confirm Decline"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_EARLY_RELEASE_POLICY,
  EARLY_RELEASE_NOTIFICATION_CHANNELS,
  FIXED_TERM_STATUS_LABELS,
  HOLDING_PENALTY_MODES,
  type EarlyReleaseNotificationChannel,
  type EarlyReleasePolicySettings,
  type FixedTermPosition,
  type HoldingPenaltyMode,
} from "@shared/fixed-terms";
import { accountCurrency, formatBalance, type BalanceCurrency } from "@shared/balance-currency";
import { accountLabel } from "@shared/account-display";
import { adminFetch, StatusLabel } from "./admin-status";
import {
  AdminHoldingEarlyReleaseDecisionDialog,
  AdminHoldingFixedTermDialog,
  HoldingFixedTermBadge,
  type HoldingFixedTermTarget,
} from "./holding-fixed-term-dialog";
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
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
  Unlock,
  XCircle,
} from "lucide-react";

type AdminEarlyReleasePanelProps = {
  adminKey: string;
  allUsers?: any[];
  scopedUserId?: number;
  scopedAccounts?: any[];
  scopedInvestments?: any[];
  onOpenClient?: (userId: number) => void;
  onMutationSuccess?: () => void;
};

const PENALTY_MODE_LABELS: Record<HoldingPenaltyMode, string> = {
  deduct_account_cash: "Deduct exit fee from client cash account",
  record_only: "Record exit fee on ledger without cash debit",
  waive_by_default: "Waive exit fee by default ($0.00)",
};

const CHANNEL_LABELS: Record<EarlyReleaseNotificationChannel, string> = {
  in_app: "Portal Inbox",
  email: "Email",
  sms: "SMS",
  whatsapp: "WhatsApp",
};

export function AdminEarlyReleasePanel({
  adminKey,
  scopedUserId,
  scopedAccounts,
  scopedInvestments,
  onOpenClient,
  onMutationSuccess,
}: AdminEarlyReleasePanelProps) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["/api/admin/early-release/settings"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/fixed-terms/positions"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/investments"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/transactions"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/stats"] });
    if (scopedUserId) {
      qc.invalidateQueries({ queryKey: ["/api/admin/users", scopedUserId, "details"] });
    }
    onMutationSuccess?.();
  };

  const policyQuery = useQuery<EarlyReleasePolicySettings>({
    queryKey: ["/api/admin/early-release/settings"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/early-release/settings", adminKey);
      if (!res.ok) throw new Error("Failed to load early-release policy");
      return res.json();
    },
  });

  const positionsQuery = useQuery<FixedTermPosition[]>({
    queryKey: ["/api/admin/fixed-terms/positions", scopedUserId ?? "all"],
    queryFn: async () => {
      const url = scopedUserId
        ? `/api/admin/fixed-terms/positions?userId=${scopedUserId}`
        : "/api/admin/fixed-terms/positions";
      const res = await adminFetch(url, adminKey);
      if (!res.ok) throw new Error("Failed to load fixed-term positions");
      return res.json();
    },
  });

  const adminInvestmentsQuery = useQuery<any[]>({
    queryKey: ["/api/admin/investments"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/investments", adminKey);
      if (!res.ok) throw new Error("Failed to load holdings");
      return res.json();
    },
    enabled: !scopedUserId,
  });

  const [policyForm, setPolicyForm] = useState<EarlyReleasePolicySettings>(DEFAULT_EARLY_RELEASE_POLICY);

  useEffect(() => {
    if (policyQuery.data) {
      setPolicyForm({
        ...DEFAULT_EARLY_RELEASE_POLICY,
        ...policyQuery.data,
      });
    }
  }, [policyQuery.data]);

  const savePolicyMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/early-release/settings", adminKey, {
        method: "PATCH",
        body: JSON.stringify(policyForm),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to update early-release policy");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Early-release policy saved" });
      invalidateAll();
    },
    onError: (err: any) => {
      toast({ title: "Policy update failed", description: err.message, variant: "destructive" });
    },
  });

  const holdingsList = useMemo<HoldingFixedTermTarget[]>(() => {
    const raw = scopedUserId ? (scopedInvestments ?? []) : (adminInvestmentsQuery.data ?? []);
    const accountMap = new Map((scopedAccounts ?? []).map((a) => [Number(a.id), a]));
    return raw.map((inv: any) => {
      const acc = accountMap.get(Number(inv.accountId));
      return {
        ...inv,
        accountLabel: inv.accountLabel ?? (acc ? accountLabel(acc) : `Account #${inv.accountId}`),
        userId: inv.userId ?? scopedUserId,
      };
    });
  }, [scopedUserId, scopedInvestments, adminInvestmentsQuery.data, scopedAccounts]);

  const lockedOrRequestedHoldings = useMemo(
    () =>
      holdingsList.filter(
        (h) =>
          h.earlyReleaseStatus === "requested" ||
          Boolean(h.fixedTermLocked) ||
          h.fixedTermMonths != null ||
          h.fixedTermMaturityDate != null,
      ),
    [holdingsList],
  );

  const pendingHoldingRequests = useMemo(
    () => lockedOrRequestedHoldings.filter((h) => h.earlyReleaseStatus === "requested"),
    [lockedOrRequestedHoldings],
  );

  const pendingPositionRequests = useMemo(
    () => (positionsQuery.data ?? []).filter((p) => p.status === "early_exit_requested"),
    [positionsQuery.data],
  );

  const [editingHoldingTerm, setEditingHoldingTerm] = useState<HoldingFixedTermTarget | null>(null);
  const [earlyDecisionTarget, setEarlyDecisionTarget] = useState<{
    holding: HoldingFixedTermTarget;
    decision: "approve_unlock" | "decline";
  } | null>(null);

  const [penaltyDrafts, setPenaltyDrafts] = useState<Record<number, string>>({});

  const updateHoldingRulesMutation = useMutation({
    mutationFn: async (params: {
      id: number;
      earlyWithdrawalAllowed?: boolean;
      earlyPenaltyPercent?: number;
      notifyClient?: boolean;
    }) => {
      const res = await adminFetch(`/api/admin/investments/${params.id}/early-release-rules`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          earlyWithdrawalAllowed: params.earlyWithdrawalAllowed,
          earlyPenaltyPercent: params.earlyPenaltyPercent,
          notifyClient: params.notifyClient ?? false,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to update holding rules");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Holding early-release rules updated" });
      invalidateAll();
    },
    onError: (err: any) => {
      toast({ title: "Update failed", description: err.message, variant: "destructive" });
    },
  });

  // Cash Fixed-Term Position Early-Exit Settlement / Decline Dialogs
  const [releasePos, setReleasePos] = useState<FixedTermPosition | null>(null);
  const [releaseDestId, setReleaseDestId] = useState("");
  const [releasePenaltyPct, setReleasePenaltyPct] = useState("2.50");
  const [releaseWaivePenalty, setReleaseWaivePenalty] = useState(false);
  const [releaseForfeitYield, setReleaseForfeitYield] = useState(false);
  const [releaseNote, setReleaseNote] = useState("");

  const releaseUserDetailsQuery = useQuery<any>({
    queryKey: ["/api/admin/users", releasePos?.userId, "details"],
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/users/${releasePos!.userId}/details`, adminKey);
      if (!res.ok) return null;
      return res.json();
    },
    enabled: Boolean(releasePos && !scopedAccounts),
  });
  const releaseAccounts: any[] = scopedAccounts ?? releaseUserDetailsQuery.data?.accounts ?? [];

  const openPositionRelease = (p: FixedTermPosition) => {
    setReleasePos(p);
    setReleaseDestId(p.accountId ? String(p.accountId) : "");
    setReleasePenaltyPct(String(p.earlyPenaltyPercent ?? policyForm.defaultPositionPenaltyPercent));
    setReleaseWaivePenalty(false);
    setReleaseForfeitYield(policyForm.forfeitAccruedYieldOnEarlyExit);
    setReleaseNote(policyForm.defaultApprovalNote);
  };

  const releasePositionMutation = useMutation({
    mutationFn: async () => {
      if (!releasePos) return;
      const res = await adminFetch(`/api/admin/fixed-terms/positions/${releasePos.id}/release`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          mode: "early_exit",
          destinationAccountId: releaseDestId ? Number(releaseDestId) : null,
          waivePenalty: releaseWaivePenalty,
          penaltyPercentOverride: Number(releasePenaltyPct) || 0,
          forfeitAccruedYield: releaseForfeitYield,
          adminNotes: releaseNote.trim() || null,
          notifyClient: true,
          channels: policyForm.defaultApprovalChannels,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to settle early exit");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Fixed-term early exit settled" });
      setReleasePos(null);
      invalidateAll();
    },
    onError: (err: any) => {
      toast({ title: "Settlement failed", description: err.message, variant: "destructive" });
    },
  });

  const [declinePos, setDeclinePos] = useState<FixedTermPosition | null>(null);
  const [declinePosReason, setDeclinePosReason] = useState(DEFAULT_EARLY_RELEASE_POLICY.defaultDeclineNote);

  const declinePositionMutation = useMutation({
    mutationFn: async () => {
      if (!declinePos) return;
      const res = await adminFetch(`/api/admin/fixed-terms/positions/${declinePos.id}/reject-early-exit`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          reason: declinePosReason.trim() || policyForm.defaultDeclineNote,
          notifyClient: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to decline early exit");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Position early-exit request declined" });
      setDeclinePos(null);
      invalidateAll();
    },
    onError: (err: any) => {
      toast({ title: "Action failed", description: err.message, variant: "destructive" });
    },
  });

  const toggleChannel = (
    field: "defaultApprovalChannels" | "defaultDeclineChannels",
    ch: EarlyReleaseNotificationChannel,
  ) => {
    setPolicyForm((prev) => {
      const curr = prev[field] ?? ["in_app"];
      const next = curr.includes(ch) ? curr.filter((x) => x !== ch) : [...curr, ch];
      return {
        ...prev,
        [field]: next.length > 0 ? next : ["in_app"],
      };
    });
  };

  return (
    <div className="space-y-5" data-testid="admin-early-release-panel">
      {/* Header Summary */}
      <div className="rounded-xl border border-[#1E293B] bg-[#0E1623] px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            Early Release Governance &amp; Exit Penalties
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure global early-redemption policies, settle queued fixed-term exit requests, and tune per-holding exit penalties.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <StatusLabel tone={policyForm.enabled ? "emerald" : "red"}>
            {policyForm.enabled ? "Requests Enabled" : "Platform Paused"}
          </StatusLabel>
          <StatusLabel tone={pendingHoldingRequests.length + pendingPositionRequests.length > 0 ? "amber" : "neutral"}>
            {pendingHoldingRequests.length + pendingPositionRequests.length} Pending Queue
          </StatusLabel>
        </div>
      </div>

      {/* Global Governance Policy (only top-level or always visible for admins) */}
      <section className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 space-y-4">
        <div className="flex items-center justify-between gap-3 border-b border-[#1E293B] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Platform Early-Release Policy</h3>
            <p className="text-xs text-slate-400">
              Defaults applied to new fixed-term locks and client self-service early-release submissions.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => savePolicyMutation.mutate()}
            disabled={savePolicyMutation.isPending || policyQuery.isLoading}
            data-testid="button-save-early-release-policy"
            className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5"
          >
            {savePolicyMutation.isPending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save Policy
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div className="flex items-center justify-between rounded-lg border border-[#1E293B] bg-[#080D15] px-3 py-2.5">
            <div>
              <p className="font-medium text-white">Allow Early-Release Requests</p>
              <p className="text-[11px] text-slate-400">Master switch for client early exit</p>
            </div>
            <Switch
              checked={policyForm.enabled}
              onCheckedChange={(v) => setPolicyForm((p) => ({ ...p, enabled: v }))}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-[#1E293B] bg-[#080D15] px-3 py-2.5">
            <div>
              <p className="font-medium text-white">Forfeit Accrued Yield</p>
              <p className="text-[11px] text-slate-400">Zero accrued interest on early exit</p>
            </div>
            <Switch
              checked={policyForm.forfeitAccruedYieldOnEarlyExit}
              onCheckedChange={(v) => setPolicyForm((p) => ({ ...p, forfeitAccruedYieldOnEarlyExit: v }))}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-[#1E293B] bg-[#080D15] px-3 py-2.5">
            <div>
              <p className="font-medium text-white">Require Client Explanation</p>
              <p className="text-[11px] text-slate-400">Mandate written justification</p>
            </div>
            <Switch
              checked={policyForm.requireClientReason}
              onCheckedChange={(v) => setPolicyForm((p) => ({ ...p, requireClientReason: v }))}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Default Holding Penalty (%)</Label>
            <Input
              type="number"
              min={0}
              max={100}
              step="0.25"
              value={policyForm.defaultHoldingPenaltyPercent}
              onChange={(e) =>
                setPolicyForm((p) => ({ ...p, defaultHoldingPenaltyPercent: Number(e.target.value) || 0 }))
              }
              className="h-9 bg-[#080D15] border-[#1E293B] text-white font-mono"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Default Cash Position Penalty (%)</Label>
            <Input
              type="number"
              min={0}
              max={100}
              step="0.25"
              value={policyForm.defaultPositionPenaltyPercent}
              onChange={(e) =>
                setPolicyForm((p) => ({ ...p, defaultPositionPenaltyPercent: Number(e.target.value) || 0 }))
              }
              className="h-9 bg-[#080D15] border-[#1E293B] text-white font-mono"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Min Hold Days Before Request</Label>
            <Input
              type="number"
              min={0}
              max={3650}
              value={policyForm.minHoldDaysBeforeRequest}
              onChange={(e) =>
                setPolicyForm((p) => ({ ...p, minHoldDaysBeforeRequest: Math.max(0, Number(e.target.value) || 0) }))
              }
              className="h-9 bg-[#080D15] border-[#1E293B] text-white font-mono"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Holding Penalty Settlement Mode</Label>
            <Select
              value={policyForm.holdingPenaltyMode}
              onValueChange={(v) => setPolicyForm((p) => ({ ...p, holdingPenaltyMode: v as HoldingPenaltyMode }))}
            >
              <SelectTrigger className="h-9 bg-[#080D15] border-[#1E293B] text-white text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HOLDING_PENALTY_MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {PENALTY_MODE_LABELS[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Default Approval Notification Channels</Label>
            <div className="flex flex-wrap gap-3 pt-1.5">
              {EARLY_RELEASE_NOTIFICATION_CHANNELS.map((ch) => (
                <label key={ch} className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <Checkbox
                    checked={policyForm.defaultApprovalChannels.includes(ch)}
                    onCheckedChange={() => toggleChannel("defaultApprovalChannels", ch)}
                  />
                  <span>{CHANNEL_LABELS[ch]}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-300">Default Decline Notification Channels</Label>
            <div className="flex flex-wrap gap-3 pt-1.5">
              {EARLY_RELEASE_NOTIFICATION_CHANNELS.map((ch) => (
                <label key={ch} className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <Checkbox
                    checked={policyForm.defaultDeclineChannels.includes(ch)}
                    onCheckedChange={() => toggleChannel("defaultDeclineChannels", ch)}
                  />
                  <span>{CHANNEL_LABELS[ch]}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="md:col-span-2 lg:col-span-3 space-y-1.5">
            <Label className="text-xs text-slate-300">Client-Facing Policy Summary</Label>
            <Textarea
              rows={2}
              value={policyForm.clientPolicySummary}
              onChange={(e) => setPolicyForm((p) => ({ ...p, clientPolicySummary: e.target.value }))}
              className="bg-[#080D15] border-[#1E293B] text-white text-xs"
            />
          </div>
        </div>
      </section>

      {/* Pending Early Release Requests Queue */}
      <section className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 space-y-3">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-400" />
          Pending Early-Release Queue ({pendingHoldingRequests.length + pendingPositionRequests.length})
        </h3>

        {pendingHoldingRequests.length + pendingPositionRequests.length === 0 ? (
          <p className="text-xs text-slate-400 py-3">No client early-release requests are awaiting review.</p>
        ) : (
          <div className="space-y-2.5">
            {pendingPositionRequests.map((pos) => {
              const posCurr = pos.currency as BalanceCurrency;
              return (
                <div
                  key={`pos-${pos.id}`}
                  className="rounded-lg border border-amber-500/30 bg-[#080D15] p-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-emerald-400 font-semibold">FT-{pos.id}</span>
                      <StatusLabel tone="amber">{FIXED_TERM_STATUS_LABELS[pos.status]}</StatusLabel>
                      <span className="text-xs font-semibold text-white">{pos.productName}</span>
                    </div>
                    <p className="text-xs text-slate-400">
                      {!scopedUserId && pos.userId && (
                        <>
                          Client:{" "}
                          <button
                            type="button"
                            onClick={() => onOpenClient?.(pos.userId)}
                            className="text-slate-200 hover:text-emerald-300 underline underline-offset-2 mr-2"
                          >
                            {pos.userName || `User #${pos.userId}`}
                          </button>
                        </>
                      )}
                      Principal: <span className="font-mono text-white">{formatBalance(pos.principalAmount, posCurr)}</span>
                      {" · "}Penalty: <span className="font-mono text-amber-300">{pos.earlyPenaltyPercent}%</span>
                    </p>
                    {pos.earlyExitReason && (
                      <p className="text-xs text-amber-200/90">Reason: {pos.earlyExitReason}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      onClick={() => openPositionRelease(pos)}
                      className="h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white gap-1"
                    >
                      <CheckCircle2 className="w-3 h-3" /> Approve &amp; Settle
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setDeclinePos(pos);
                        setDeclinePosReason(policyForm.defaultDeclineNote);
                      }}
                      className="h-8 text-xs border-amber-500/40 text-amber-300 hover:bg-amber-500/10 gap-1"
                    >
                      <XCircle className="w-3 h-3" /> Decline
                    </Button>
                  </div>
                </div>
              );
            })}

            {pendingHoldingRequests.map((h) => (
              <div
                key={`hold-${h.id}`}
                className="rounded-lg border border-amber-500/30 bg-[#080D15] p-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-white">{h.symbol}</span>
                    <span className="font-mono text-xs text-slate-300">{Number(h.shares).toFixed(4)} sh</span>
                    <HoldingFixedTermBadge holding={h} />
                  </div>
                  <p className="text-xs text-slate-400">
                    {!scopedUserId && h.userId && (
                      <>
                        Client:{" "}
                        <button
                          type="button"
                          onClick={() => onOpenClient?.(h.userId!)}
                          className="text-slate-200 hover:text-emerald-300 underline underline-offset-2 mr-2"
                        >
                          {h.userName || `User #${h.userId}`}
                        </button>
                      </>
                    )}
                    {h.accountLabel && <span>{h.accountLabel}</span>}
                  </p>
                  {h.earlyReleaseReason && (
                    <p className="text-xs text-amber-200/90">Reason: {h.earlyReleaseReason}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    size="sm"
                    onClick={() => setEarlyDecisionTarget({ holding: h, decision: "approve_unlock" })}
                    className="h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white gap-1"
                  >
                    <Unlock className="w-3 h-3" /> Approve &amp; Unlock
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setEarlyDecisionTarget({ holding: h, decision: "decline" })}
                    className="h-8 text-xs border-amber-500/40 text-amber-300 hover:bg-amber-500/10 gap-1"
                  >
                    <XCircle className="w-3 h-3" /> Decline
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Per-Holding Early Release Rules */}
      <section className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Lock className="w-4 h-4 text-emerald-400" />
            Locked Holdings &amp; Per-Holding Exit Rules ({lockedOrRequestedHoldings.length})
          </h3>
        </div>

        {lockedOrRequestedHoldings.length === 0 ? (
          <p className="text-xs text-slate-400 py-3">No holdings currently have fixed-term lock schedules.</p>
        ) : (
          <div className="space-y-2">
            {lockedOrRequestedHoldings.map((h) => {
              const draftVal =
                penaltyDrafts[h.id] ??
                (h.earlyPenaltyPercent != null
                  ? Number(h.earlyPenaltyPercent).toFixed(2)
                  : Number(policyForm.defaultHoldingPenaltyPercent).toFixed(2));
              return (
                <div
                  key={h.id}
                  className="rounded-lg border border-[#1E293B] bg-[#080D15] px-3 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-white">{h.symbol}</span>
                      <span className="font-mono text-xs text-slate-400">{Number(h.shares).toFixed(4)} sh</span>
                      <HoldingFixedTermBadge holding={h} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      {!scopedUserId && h.userId && (
                        <button
                          type="button"
                          onClick={() => onOpenClient?.(h.userId!)}
                          className="text-slate-300 hover:text-emerald-300 underline underline-offset-2"
                        >
                          {h.userName || `User #${h.userId}`}
                        </button>
                      )}
                      {h.accountLabel && <span>{h.accountLabel}</span>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
                    <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                      <Switch
                        checked={h.earlyWithdrawalAllowed ?? true}
                        onCheckedChange={(checked) =>
                          updateHoldingRulesMutation.mutate({
                            id: h.id,
                            earlyWithdrawalAllowed: checked,
                          })
                        }
                      />
                      <span>Allow Request</span>
                    </label>

                    <div className="flex items-center gap-1.5">
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step="0.25"
                        value={draftVal}
                        onChange={(e) => setPenaltyDrafts((prev) => ({ ...prev, [h.id]: e.target.value }))}
                        className="w-20 h-8 bg-[#0E1623] border-[#1E293B] text-white font-mono text-xs"
                      />
                      <span className="text-slate-400">%</span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={updateHoldingRulesMutation.isPending}
                        onClick={() =>
                          updateHoldingRulesMutation.mutate({
                            id: h.id,
                            earlyPenaltyPercent: Math.max(0, Math.min(100, Number(draftVal) || 0)),
                          })
                        }
                        className="h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800"
                      >
                        Apply Fee
                      </Button>
                    </div>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditingHoldingTerm(h)}
                      className="h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800 gap-1"
                    >
                      <Edit3 className="w-3 h-3" /> Edit Lock
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Dialog: Settle Cash Fixed-Term Early Exit */}
      <Dialog open={!!releasePos} onOpenChange={(o) => !o && setReleasePos(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Settle Early Exit (FT-{releasePos?.id})</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Credit net early-exit payout to a client cash account.
            </DialogDescription>
          </DialogHeader>
          {releasePos && (
            <div className="space-y-3 text-xs">
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Destination Account</Label>
                <Select value={releaseDestId} onValueChange={setReleaseDestId}>
                  <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                    <SelectValue placeholder="Select destination account" />
                  </SelectTrigger>
                  <SelectContent>
                    {releaseAccounts.map((a) => (
                      <SelectItem key={a.id} value={String(a.id)}>
                        {accountLabel(a)} ({formatBalance(a.balance, accountCurrency(a, { displayCurrency: releasePos.currency as BalanceCurrency }))})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Early Exit Penalty (%)</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="0.25"
                  disabled={releaseWaivePenalty}
                  value={releasePenaltyPct}
                  onChange={(e) => setReleasePenaltyPct(e.target.value)}
                  className="bg-[#080D15] border-[#1E293B] text-white font-mono"
                />
              </div>
              <div className="flex flex-wrap gap-4">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={releaseWaivePenalty} onCheckedChange={(v) => setReleaseWaivePenalty(Boolean(v))} />
                  <span>Waive penalty</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={releaseForfeitYield} onCheckedChange={(v) => setReleaseForfeitYield(Boolean(v))} />
                  <span>Forfeit accrued yield</span>
                </label>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Settlement Memo</Label>
                <Input
                  value={releaseNote}
                  onChange={(e) => setReleaseNote(e.target.value)}
                  className="bg-[#080D15] border-[#1E293B] text-white"
                />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setReleasePos(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              onClick={() => releasePositionMutation.mutate()}
              disabled={!releaseDestId || releasePositionMutation.isPending}
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {releasePositionMutation.isPending ? "Settling…" : "Approve & Credit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Decline Cash Position Early Exit */}
      <Dialog open={!!declinePos} onOpenChange={(o) => !o && setDeclinePos(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Decline Early Exit (FT-{declinePos?.id})</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <Label className="text-xs text-slate-300">Reason sent to client</Label>
            <Textarea
              rows={3}
              value={declinePosReason}
              onChange={(e) => setDeclinePosReason(e.target.value)}
              className="bg-[#080D15] border-[#1E293B] text-white"
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeclinePos(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              onClick={() => declinePositionMutation.mutate()}
              disabled={declinePositionMutation.isPending}
              className="bg-amber-600 hover:bg-amber-500 text-white"
            >
              Confirm Decline
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AdminHoldingFixedTermDialog
        holding={editingHoldingTerm}
        open={Boolean(editingHoldingTerm)}
        onOpenChange={(open) => {
          if (!open) setEditingHoldingTerm(null);
        }}
        adminKey={adminKey}
        onSaved={invalidateAll}
      />

      <AdminHoldingEarlyReleaseDecisionDialog
        holding={earlyDecisionTarget?.holding ?? null}
        defaultDecision={earlyDecisionTarget?.decision ?? "approve_unlock"}
        open={Boolean(earlyDecisionTarget)}
        onOpenChange={(open) => {
          if (!open) setEarlyDecisionTarget(null);
        }}
        adminKey={adminKey}
        onSaved={invalidateAll}
      />
    </div>
  );
}

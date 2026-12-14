import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_EARLY_RELEASE_POLICY,
  EARLY_RELEASE_NOTIFICATION_CHANNELS,
  HOLDING_PENALTY_MODES,
  calculateHoldingEarlyExitPenalty,
  calculatePositionAccrualAndEarlyExit,
  formatCompactRemainingCountdown,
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
  Landmark,
  Lock,
  Percent,
  Save,
  Search,
  ShieldCheck,
  Sliders,
  Unlock,
  UserCheck,
  XCircle,
} from "lucide-react";

type AdminEarlyReleaseProps = {
  adminKey: string;
  allUsers?: any[];
  scopedUserId?: number;
  scopedAccounts?: any[];
  scopedInvestments?: any[];
  onOpenClient?: (userId: number) => void;
  onMutationSuccess?: () => void;
};

const PENALTY_PRESETS = ["0", "1.5", "2.5", "5", "10"] as const;

const CHANNEL_LABELS: Record<EarlyReleaseNotificationChannel, string> = {
  in_app: "Portal Inbox",
  email: "Email",
  sms: "SMS",
  whatsapp: "WhatsApp",
};

const PENALTY_MODE_LABELS: Record<HoldingPenaltyMode, string> = {
  deduct_account_cash: "Deduct exit fee from client cash account",
  record_only: "Record exit fee on audit/receipt only (no cash debit)",
  waive_by_default: "Waive exit fee by default unless overridden",
};

export function AdminEarlyReleasePanel({
  adminKey,
  allUsers = [],
  scopedUserId,
  scopedAccounts,
  scopedInvestments,
  onOpenClient,
  onMutationSuccess,
}: AdminEarlyReleaseProps) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["/api/admin/early-release/settings"] });
    qc.invalidateQueries({ queryKey: ["/api/early-release/policy"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/platform-settings"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/fixed-terms/positions"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/investments"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/users"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/transactions"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/stats"] });
    if (scopedUserId) {
      qc.invalidateQueries({ queryKey: ["/api/admin/users", scopedUserId, "details"] });
    }
    onMutationSuccess?.();
  };

  // ── 1. Global Early-Release Policy Settings ───────────────────────────────
  const policyQuery = useQuery<EarlyReleasePolicySettings>({
    queryKey: ["/api/admin/early-release/settings"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/early-release/settings", adminKey);
      if (!res.ok) throw new Error("Failed to load early-release policy settings");
      return res.json();
    },
  });

  const [policyForm, setPolicyForm] = useState<EarlyReleasePolicySettings>(DEFAULT_EARLY_RELEASE_POLICY);
  const [policyDirty, setPolicyDirty] = useState(false);

  useEffect(() => {
    if (policyQuery.data && !policyDirty) {
      setPolicyForm({
        ...DEFAULT_EARLY_RELEASE_POLICY,
        ...policyQuery.data,
      });
    }
  }, [policyQuery.data, policyDirty]);

  const updatePolicyField = <K extends keyof EarlyReleasePolicySettings>(
    key: K,
    val: EarlyReleasePolicySettings[K],
  ) => {
    setPolicyDirty(true);
    setPolicyForm((prev) => ({ ...prev, [key]: val }));
  };

  const togglePolicyChannel = (
    field: "defaultApprovalChannels" | "defaultDeclineChannels",
    channel: EarlyReleaseNotificationChannel,
  ) => {
    setPolicyDirty(true);
    setPolicyForm((prev) => {
      const existing = prev[field] ?? ["in_app"];
      const has = existing.includes(channel);
      const next = has
        ? existing.filter((c: EarlyReleaseNotificationChannel) => c !== channel)
        : [...existing, channel];
      return { ...prev, [field]: next.length > 0 ? next : ["in_app"] };
    });
  };

  const savePolicyMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/early-release/settings", adminKey, {
        method: "PATCH",
        body: JSON.stringify(policyForm),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to save early-release policy");
      return json;
    },
    onSuccess: (data) => {
      setPolicyDirty(false);
      if (data?.policy) setPolicyForm(data.policy);
      toast({
        title: "Early release policy updated",
        description: "Global rules, exit penalties, and client policy disclosure are now live.",
      });
      invalidateAll();
    },
    onError: (err: any) => {
      toast({ title: "Policy save failed", description: err.message, variant: "destructive" });
    },
  });

  // ── 2. Holdings + Cash Positions Data ─────────────────────────────────────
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

  const investmentsQuery = useQuery<any[]>({
    queryKey: ["/api/admin/investments"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/investments", adminKey);
      if (!res.ok) throw new Error("Failed to load holdings");
      return res.json();
    },
    enabled: !scopedUserId,
  });

  const positions = positionsQuery.data ?? [];
  const holdings = useMemo<
    Array<
      HoldingFixedTermTarget & {
        userClientRef?: string | null;
        currency?: string;
      }
    >
  >(() => {
    const raw = scopedUserId ? (scopedInvestments ?? []) : (investmentsQuery.data ?? []);
    const accountMap = new Map((scopedAccounts ?? []).map((a) => [Number(a.id), a]));
    return raw.map((inv: any) => {
      const acc = accountMap.get(Number(inv.accountId));
      return {
        ...inv,
        accountLabel: inv.accountLabel ?? (acc ? accountLabel(acc) : `Account #${inv.accountId}`),
        currency: acc ? accountCurrency(acc) : "USD",
      };
    });
  }, [scopedUserId, scopedInvestments, investmentsQuery.data, scopedAccounts]);

  // ── 3. Unified Request Queue Filters & Dialogs ────────────────────────────
  const [queueFilter, setQueueFilter] = useState<"pending" | "all" | "approved" | "declined">("pending");
  const [queueTypeFilter, setQueueTypeFilter] = useState<"all" | "holdings" | "positions">("all");
  const [queueSearch, setQueueSearch] = useState("");

  const [holdingDecisionTarget, setHoldingDecisionTarget] = useState<{
    holding: HoldingFixedTermTarget;
    decision: "approve_unlock" | "decline";
  } | null>(null);

  const [releasePos, setReleasePos] = useState<FixedTermPosition | null>(null);
  const [releaseForm, setReleaseForm] = useState<{
    mode: "early_exit" | "maturity" | "custom";
    destinationAccountId: string;
    penaltyPercentOverride: string;
    waivePenalty: boolean;
    forfeitAccruedYield: boolean;
    customPayoutAmount: string;
    adminNotes: string;
    notifyClient: boolean;
    channels: EarlyReleaseNotificationChannel[];
  }>({
    mode: "early_exit",
    destinationAccountId: "",
    penaltyPercentOverride: "2.50",
    waivePenalty: false,
    forfeitAccruedYield: false,
    customPayoutAmount: "",
    adminNotes: "",
    notifyClient: true,
    channels: ["in_app", "email"],
  });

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

  const openPositionReleaseModal = (p: FixedTermPosition) => {
    setReleasePos(p);
    setReleaseForm({
      mode: "early_exit",
      destinationAccountId: p.accountId ? String(p.accountId) : "",
      penaltyPercentOverride: String(p.earlyPenaltyPercent ?? policyForm.defaultPositionPenaltyPercent ?? "2.50"),
      waivePenalty: false,
      forfeitAccruedYield: policyForm.forfeitAccruedYieldOnEarlyExit,
      customPayoutAmount: p.estimatedEarlyExitPayout ?? p.principalAmount,
      adminNotes: policyForm.defaultApprovalNote,
      notifyClient: true,
      channels: policyForm.defaultApprovalChannels,
    });
  };

  const livePosPreview = useMemo(() => {
    if (!releasePos) return null;
    const pct = Number(releaseForm.penaltyPercentOverride);
    return calculatePositionAccrualAndEarlyExit(
      {
        principalAmount: releasePos.principalAmount,
        apyPercent: releasePos.apyPercent,
        termMonths: releasePos.termMonths,
        compounding: releasePos.compounding,
        payoutOverride: releasePos.payoutOverride,
        earlyPenaltyPercent: Number.isFinite(pct) && pct >= 0 ? pct : releasePos.earlyPenaltyPercent,
        startDate: releasePos.startDate,
        maturityDate: releasePos.maturityDate,
        status: releasePos.status,
      },
      new Date(),
      { forfeitAccruedYield: releaseForm.forfeitAccruedYield },
    );
  }, [releasePos, releaseForm.penaltyPercentOverride, releaseForm.forfeitAccruedYield]);

  const releasePositionMutation = useMutation({
    mutationFn: async () => {
      if (!releasePos) return;
      const pctNum = Number(releaseForm.penaltyPercentOverride);
      const res = await adminFetch(`/api/admin/fixed-terms/positions/${releasePos.id}/release`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          mode: releaseForm.mode,
          destinationAccountId: releaseForm.destinationAccountId ? Number(releaseForm.destinationAccountId) : null,
          customPayoutAmount: releaseForm.mode === "custom" ? releaseForm.customPayoutAmount.trim() : null,
          waivePenalty: releaseForm.waivePenalty,
          penaltyPercentOverride: Number.isFinite(pctNum) ? pctNum : undefined,
          forfeitAccruedYield: releaseForm.forfeitAccruedYield,
          adminNotes: releaseForm.adminNotes.trim() || null,
          notifyClient: releaseForm.notifyClient,
          channels: releaseForm.channels,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to release fixed-term position");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Fixed-term position released", description: "Settlement posted to client cash account." });
      setReleasePos(null);
      invalidateAll();
    },
    onError: (err: any) => toast({ title: "Release failed", description: err.message, variant: "destructive" }),
  });

  const [rejectPos, setRejectPos] = useState<FixedTermPosition | null>(null);
  const [rejectReason, setRejectReason] = useState(DEFAULT_EARLY_RELEASE_POLICY.defaultDeclineNote);
  const [rejectChannels, setRejectChannels] = useState<EarlyReleaseNotificationChannel[]>(["in_app", "email"]);

  const rejectPosMutation = useMutation({
    mutationFn: async () => {
      if (!rejectPos) return;
      const res = await adminFetch(`/api/admin/fixed-terms/positions/${rejectPos.id}/reject-early-exit`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          reason: rejectReason.trim() || policyForm.defaultDeclineNote,
          notifyClient: true,
          channels: rejectChannels,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to decline early exit");
      return json;
    },
    onSuccess: () => {
      toast({ title: "Early exit declined", description: "Position remains active under original schedule." });
      setRejectPos(null);
      invalidateAll();
    },
    onError: (err: any) => toast({ title: "Decline failed", description: err.message, variant: "destructive" }),
  });

  // Build unified queue items
  const unifiedQueue = useMemo(() => {
    const q = queueSearch.trim().toLowerCase();

    const holdingRows = holdings
      .filter((h) => h.earlyReleaseStatus && h.earlyReleaseStatus !== "none")
      .map((h) => {
        const statusCategory =
          h.earlyReleaseStatus === "requested"
            ? "pending"
            : h.earlyReleaseStatus === "approved"
              ? "approved"
              : "declined";
        const unitPrice = Number(h.currentPrice ?? h.purchasePrice ?? 0);
        const calc = calculateHoldingEarlyExitPenalty({
          shares: h.shares,
          unitPrice,
          penaltyPercent: h.earlyPenaltyPercent ?? policyForm.defaultHoldingPenaltyPercent,
        });
        return {
          kind: "holding" as const,
          id: h.id,
          refCode: `INV-${h.id}`,
          title: `${h.symbol} (${Number(h.shares).toFixed(4)} sh)`,
          subtitle: h.fixedTermLabel || (h.fixedTermMonths ? `${h.fixedTermMonths}M Lock` : "Fixed-Term Holding"),
          userId: h.userId,
          userName: h.userName || "Client",
          userClientRef: h.userClientRef || null,
          accountLabel: h.accountLabel || "",
          currency: (h.currency || "USD") as BalanceCurrency,
          principalOrValue: calc.marketValueFormatted,
          penaltyPercent: String(h.earlyPenaltyPercent ?? policyForm.defaultHoldingPenaltyPercent),
          estimatedFee: calc.penaltyFormatted,
          settledFee: h.earlyReleasePenaltyAmount != null ? String(h.earlyReleasePenaltyAmount) : null,
          feeWaived: Boolean(h.earlyReleasePenaltyWaived),
          statusCategory,
          rawStatus: h.earlyReleaseStatus || "none",
          reason: h.earlyReleaseReason || "",
          decisionReason: h.earlyReleaseDecisionReason || "",
          requestedAt: h.earlyReleaseRequestedAt ? String(h.earlyReleaseRequestedAt) : null,
          maturityDate: h.fixedTermMaturityDate ? String(h.fixedTermMaturityDate) : null,
          holding: h,
        };
      });

    const positionRows = positions
      .filter(
        (p) =>
          p.status === "early_exit_requested" ||
          p.status === "early_redeemed" ||
          Boolean(p.earlyExitRequestedAt),
      )
      .map((p) => {
        const statusCategory =
          p.status === "early_exit_requested"
            ? "pending"
            : p.status === "early_redeemed"
              ? "approved"
              : "declined";
        return {
          kind: "position" as const,
          id: p.id,
          refCode: `FT-${p.id}`,
          title: p.productName,
          subtitle: `${p.termMonths}M @ ${p.apyPercent}% APY`,
          userId: p.userId,
          userName: p.userName || "Client",
          userClientRef: p.userClientRef || null,
          accountLabel: p.accountLabel || "",
          currency: (p.currency || "CAD") as BalanceCurrency,
          principalOrValue: p.principalAmount,
          penaltyPercent: String(p.earlyPenaltyPercent ?? policyForm.defaultPositionPenaltyPercent),
          estimatedFee: p.estimatedEarlyPenaltyAmount ?? "0.00",
          settledFee: p.redeemedAmount ?? null,
          feeWaived: false,
          statusCategory,
          rawStatus: p.status,
          reason: p.earlyExitReason || "",
          decisionReason: p.adminNotes || "",
          requestedAt: p.earlyExitRequestedAt || p.updatedAt,
          maturityDate: p.maturityDate,
          position: p,
        };
      });

    return [...holdingRows, ...positionRows]
      .filter((item) => {
        if (queueFilter !== "all" && item.statusCategory !== queueFilter) return false;
        if (queueTypeFilter === "holdings" && item.kind !== "holding") return false;
        if (queueTypeFilter === "positions" && item.kind !== "position") return false;
        if (!q) return true;
        return (
          item.title.toLowerCase().includes(q) ||
          item.refCode.toLowerCase().includes(q) ||
          item.userName.toLowerCase().includes(q) ||
          (item.userClientRef || "").toLowerCase().includes(q) ||
          item.reason.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aP = a.statusCategory === "pending" ? 0 : 1;
        const bP = b.statusCategory === "pending" ? 0 : 1;
        if (aP !== bP) return aP - bP;
        const aT = a.requestedAt ? new Date(a.requestedAt).getTime() : 0;
        const bT = b.requestedAt ? new Date(b.requestedAt).getTime() : 0;
        return bT - aT;
      });
  }, [holdings, positions, queueFilter, queueTypeFilter, queueSearch, policyForm]);

  const pendingQueueCount = useMemo(
    () =>
      holdings.filter((h) => h.earlyReleaseStatus === "requested").length +
      positions.filter((p) => p.status === "early_exit_requested").length,
    [holdings, positions],
  );

  // ── 4. Per-Asset Exit Penalty Rules Inline Editor ─────────────────────────
  const [rulesSearch, setRulesSearch] = useState("");
  const [holdingDrafts, setHoldingDrafts] = useState<
    Record<number, { allowed: boolean; penalty: string }>
  >({});
  const [posDrafts, setPosDrafts] = useState<
    Record<number, { allowed: boolean; penalty: string }>
  >({});

  const lockedHoldingsForRules = useMemo(() => {
    const q = rulesSearch.trim().toLowerCase();
    return holdings
      .filter((h) => h.fixedTermMonths != null || h.fixedTermMaturityDate != null || h.fixedTermLocked)
      .filter((h) => {
        if (!q) return true;
        return (
          String(h.symbol || "").toLowerCase().includes(q) ||
          String(h.userName || "").toLowerCase().includes(q) ||
          String(h.userClientRef || "").toLowerCase().includes(q) ||
          String(h.accountLabel || "").toLowerCase().includes(q)
        );
      });
  }, [holdings, rulesSearch]);

  const activePositionsForRules = useMemo(() => {
    const q = rulesSearch.trim().toLowerCase();
    return positions
      .filter((p) => ["active", "paused", "early_exit_requested", "matured"].includes(p.status))
      .filter((p) => {
        if (!q) return true;
        return (
          String(p.productName || "").toLowerCase().includes(q) ||
          String(p.userName || "").toLowerCase().includes(q) ||
          String(p.userClientRef || "").toLowerCase().includes(q) ||
          `ft-${p.id}`.includes(q)
        );
      });
  }, [positions, rulesSearch]);

  const saveHoldingRuleMutation = useMutation({
    mutationFn: async (vars: { id: number; allowed: boolean; penalty: number }) => {
      const res = await adminFetch(`/api/admin/investments/${vars.id}/early-release-rules`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          earlyWithdrawalAllowed: vars.allowed,
          earlyPenaltyPercent: vars.penalty,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to update holding rules");
      return json;
    },
    onSuccess: (_data, vars) => {
      setHoldingDrafts((prev) => {
        const next = { ...prev };
        delete next[vars.id];
        return next;
      });
      toast({ title: "Holding penalty rules updated" });
      invalidateAll();
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const savePositionRuleMutation = useMutation({
    mutationFn: async (vars: { id: number; allowed: boolean; penalty: number }) => {
      const res = await adminFetch(`/api/admin/fixed-terms/positions/${vars.id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          earlyWithdrawalAllowed: vars.allowed,
          earlyPenaltyPercent: vars.penalty.toFixed(2),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to update position rules");
      return json;
    },
    onSuccess: (_data, vars) => {
      setPosDrafts((prev) => {
        const next = { ...prev };
        delete next[vars.id];
        return next;
      });
      toast({ title: "Position penalty rules updated" });
      invalidateAll();
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  // ── 5. Per-Client Early Release Permission Quick Toggle ───────────────────
  const [selectedClientId, setSelectedClientId] = useState<string>(
    scopedUserId ? String(scopedUserId) : allUsers[0]?.id ? String(allUsers[0].id) : "",
  );
  useEffect(() => {
    if (!selectedClientId && allUsers[0]?.id) {
      setSelectedClientId(String(allUsers[0].id));
    }
  }, [allUsers, selectedClientId]);

  const effectiveClientId = scopedUserId ? String(scopedUserId) : selectedClientId;

  const clientControlQuery = useQuery<any>({
    queryKey: ["/api/admin/users", effectiveClientId, "controls"],
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/users/${effectiveClientId}/controls`, adminKey);
      if (!res.ok) throw new Error("Failed to load client controls");
      return res.json();
    },
    enabled: Boolean(effectiveClientId),
  });

  const toggleClientAccessMutation = useMutation({
    mutationFn: async (allowed: boolean) => {
      const res = await adminFetch(`/api/admin/users/${effectiveClientId}/controls`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          features: { canRequestEarlyFixedTermExit: allowed },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || "Failed to update client permission");
      return json;
    },
    onSuccess: (_data, allowed) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/users", effectiveClientId, "controls"] });
      qc.invalidateQueries({ queryKey: ["/api/client/controls"] });
      toast({
        title: allowed ? "Client early release enabled" : "Client early release disabled",
        description: "Client portal access permission updated immediately.",
      });
      invalidateAll();
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-6" data-testid="admin-early-release-panel">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[#1E293B] bg-[#0E1623] px-4 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Sliders className="w-4 h-4 text-amber-400" />
            Early Release Governance, Exit Penalties &amp; Request Queue
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Set exit penalty percentages, forfeiture rules, holding periods, and approve or decline early release requests across holdings and fixed-term positions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <StatusLabel tone={policyForm.enabled ? "emerald" : "red"}>
            {policyForm.enabled ? "Requests Enabled" : "Requests Paused"}
          </StatusLabel>
          {pendingQueueCount > 0 && (
            <StatusLabel tone="amber">{pendingQueueCount} Pending Review</StatusLabel>
          )}
        </div>
      </div>

      {/* ── SECTION A: Global Early Release Policy & Penalty Controls ── */}
      {!scopedUserId && (
        <div
          className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 sm:p-5 space-y-5"
          data-testid="card-admin-early-release-policy"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1E293B] pb-3.5">
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Percent className="w-4 h-4 text-emerald-400" />
                Global Early Release Policy &amp; Default Exit Penalties
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Configure platform-wide penalty defaults, settlement behavior, hold period locks, and notification channels.
              </p>
            </div>
            <Button
              size="sm"
              onClick={() => savePolicyMutation.mutate()}
              disabled={savePolicyMutation.isPending}
              data-testid="button-save-early-release-policy"
              className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5 shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              {savePolicyMutation.isPending ? "Saving Policy…" : "Save Early Release Policy"}
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            {/* Master Switch */}
            <div className="md:col-span-2 flex items-center justify-between rounded-lg border border-[#1E293B] bg-[#080D15] px-4 py-3">
              <div>
                <p className="font-semibold text-white">Allow Client Early Release Submissions</p>
                <p className="text-[11px] text-slate-400">
                  Master switch governing whether clients can request early unlock on holdings or fixed-term cash deposits.
                </p>
              </div>
              <Switch
                checked={policyForm.enabled}
                onCheckedChange={(v) => updatePolicyField("enabled", v)}
                data-testid="switch-policy-early-release-enabled"
              />
            </div>

            {/* Default Holding Exit Penalty % */}
            <div className="rounded-lg border border-[#1E293B] bg-[#080D15] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium text-slate-200">
                  Default Stock / ETF Holding Exit Penalty (%)
                </Label>
                <span className="font-mono text-amber-300 font-semibold">
                  {Number(policyForm.defaultHoldingPenaltyPercent).toFixed(2)}%
                </span>
              </div>
              <Input
                type="number"
                min={0}
                max={100}
                step="0.25"
                value={policyForm.defaultHoldingPenaltyPercent}
                onChange={(e) =>
                  updatePolicyField(
                    "defaultHoldingPenaltyPercent",
                    Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                  )
                }
                data-testid="input-policy-holding-penalty"
                className="h-9 bg-[#0E1623] border-[#1E293B] text-white font-mono"
              />
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {PENALTY_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => updatePolicyField("defaultHoldingPenaltyPercent", Number(pct))}
                    className={`px-2 py-0.5 rounded border text-[11px] font-mono transition-colors ${
                      Number(policyForm.defaultHoldingPenaltyPercent) === Number(pct)
                        ? "bg-amber-500/20 border-amber-500/50 text-amber-200"
                        : "bg-[#0E1623] border-[#1E293B] text-slate-400 hover:text-white"
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            {/* Default Cash Fixed-Term Exit Penalty % */}
            <div className="rounded-lg border border-[#1E293B] bg-[#080D15] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium text-slate-200">
                  Default Fixed-Term Cash Deposit Penalty (%)
                </Label>
                <span className="font-mono text-amber-300 font-semibold">
                  {Number(policyForm.defaultPositionPenaltyPercent).toFixed(2)}%
                </span>
              </div>
              <Input
                type="number"
                min={0}
                max={100}
                step="0.25"
                value={policyForm.defaultPositionPenaltyPercent}
                onChange={(e) =>
                  updatePolicyField(
                    "defaultPositionPenaltyPercent",
                    Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                  )
                }
                data-testid="input-policy-position-penalty"
                className="h-9 bg-[#0E1623] border-[#1E293B] text-white font-mono"
              />
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {PENALTY_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => updatePolicyField("defaultPositionPenaltyPercent", Number(pct))}
                    className={`px-2 py-0.5 rounded border text-[11px] font-mono transition-colors ${
                      Number(policyForm.defaultPositionPenaltyPercent) === Number(pct)
                        ? "bg-amber-500/20 border-amber-500/50 text-amber-200"
                        : "bg-[#0E1623] border-[#1E293B] text-slate-400 hover:text-white"
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            {/* Holding Penalty Settlement Mode */}
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Holding Exit Fee Settlement Mode</Label>
              <Select
                value={policyForm.holdingPenaltyMode}
                onValueChange={(v) => updatePolicyField("holdingPenaltyMode", v as HoldingPenaltyMode)}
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

            {/* Minimum Hold Days Before Request */}
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">
                Minimum Days Held Before Early Request Allowed (0 = anytime)
              </Label>
              <Input
                type="number"
                min={0}
                max={3650}
                value={policyForm.minHoldDaysBeforeRequest}
                onChange={(e) =>
                  updatePolicyField(
                    "minHoldDaysBeforeRequest",
                    Math.max(0, Math.min(3650, parseInt(e.target.value, 10) || 0)),
                  )
                }
                data-testid="input-policy-min-hold-days"
                className="h-9 bg-[#080D15] border-[#1E293B] text-white font-mono"
              />
            </div>

            {/* Yield Forfeiture + Reason Requirements */}
            <div className="flex items-center justify-between rounded-lg border border-[#1E293B] bg-[#080D15] px-3.5 py-2.5">
              <div>
                <p className="font-medium text-white">Forfeit Accrued Yield on Cash Early Exit</p>
                <p className="text-[11px] text-slate-400">
                  When enabled, early cash redemption pays Principal minus Penalty without accrued interest.
                </p>
              </div>
              <Switch
                checked={policyForm.forfeitAccruedYieldOnEarlyExit}
                onCheckedChange={(v) => updatePolicyField("forfeitAccruedYieldOnEarlyExit", v)}
                data-testid="switch-policy-forfeit-yield"
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-[#1E293B] bg-[#080D15] px-3.5 py-2.5">
              <div className="flex items-center gap-3">
                <Switch
                  checked={policyForm.requireClientReason}
                  onCheckedChange={(v) => updatePolicyField("requireClientReason", v)}
                />
                <div>
                  <p className="font-medium text-white">Require Client Explanation</p>
                  <p className="text-[11px] text-slate-400">Minimum character length enforced on submission.</p>
                </div>
              </div>
              <Input
                type="number"
                min={0}
                max={200}
                disabled={!policyForm.requireClientReason}
                value={policyForm.minReasonLength}
                onChange={(e) =>
                  updatePolicyField(
                    "minReasonLength",
                    Math.max(0, Math.min(200, parseInt(e.target.value, 10) || 0)),
                  )
                }
                className="w-20 h-8 bg-[#0E1623] border-[#1E293B] text-white font-mono text-center"
              />
            </div>

            {/* Default Notification Channels */}
            <div className="rounded-lg border border-[#1E293B] bg-[#080D15] p-3.5 space-y-2">
              <Label className="text-xs text-slate-300">Default Approval Alert Channels</Label>
              <div className="flex flex-wrap gap-3 pt-1">
                {EARLY_RELEASE_NOTIFICATION_CHANNELS.map((ch) => (
                  <label key={ch} className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                    <Checkbox
                      checked={policyForm.defaultApprovalChannels.includes(ch)}
                      onCheckedChange={() => togglePolicyChannel("defaultApprovalChannels", ch)}
                    />
                    <span>{CHANNEL_LABELS[ch]}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[#1E293B] bg-[#080D15] p-3.5 space-y-2">
              <Label className="text-xs text-slate-300">Default Decline Alert Channels</Label>
              <div className="flex flex-wrap gap-3 pt-1">
                {EARLY_RELEASE_NOTIFICATION_CHANNELS.map((ch) => (
                  <label key={ch} className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                    <Checkbox
                      checked={policyForm.defaultDeclineChannels.includes(ch)}
                      onCheckedChange={() => togglePolicyChannel("defaultDeclineChannels", ch)}
                    />
                    <span>{CHANNEL_LABELS[ch]}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Default Decision Messages */}
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Default Approval Note</Label>
              <Input
                value={policyForm.defaultApprovalNote}
                onChange={(e) => updatePolicyField("defaultApprovalNote", e.target.value)}
                className="bg-[#080D15] border-[#1E293B] text-white text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Default Decline Note</Label>
              <Input
                value={policyForm.defaultDeclineNote}
                onChange={(e) => updatePolicyField("defaultDeclineNote", e.target.value)}
                className="bg-[#080D15] border-[#1E293B] text-white text-xs"
              />
            </div>

            {/* Client-Facing Policy Disclosure */}
            <div className="md:col-span-2 space-y-1.5">
              <Label className="text-xs text-slate-300">
                Client-Facing Early Release Policy Disclosure (shown in client portal &amp; request modals)
              </Label>
              <Textarea
                rows={2}
                value={policyForm.clientPolicySummary}
                onChange={(e) => updatePolicyField("clientPolicySummary", e.target.value)}
                className="bg-[#080D15] border-[#1E293B] text-white text-xs resize-none"
              />
            </div>
          </div>
        </div>
      )}

      {/* ── SECTION B: Unified Early Release Request Queue ── */}
      <div
        className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 sm:p-5 space-y-4"
        data-testid="card-admin-early-release-queue"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              Unified Early Release Request Queue
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Review pending and historical early release requests for both stock/ETF holdings and cash fixed-term deposits.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={queueSearch}
                onChange={(e) => setQueueSearch(e.target.value)}
                placeholder="Filter client, ticker, FT-id..."
                className="h-8 w-48 pl-8 bg-[#080D15] border-[#1E293B] text-white text-xs"
              />
            </div>
            <Select value={queueFilter} onValueChange={(v) => setQueueFilter(v as any)}>
              <SelectTrigger className="h-8 w-36 bg-[#080D15] border-[#1E293B] text-white text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">Pending ({pendingQueueCount})</SelectItem>
                <SelectItem value="all">All Requests</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="declined">Declined</SelectItem>
              </SelectContent>
            </Select>
            <Select value={queueTypeFilter} onValueChange={(v) => setQueueTypeFilter(v as any)}>
              <SelectTrigger className="h-8 w-36 bg-[#080D15] border-[#1E293B] text-white text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Asset Types</SelectItem>
                <SelectItem value="holdings">Stock / ETF Holdings</SelectItem>
                <SelectItem value="positions">Cash Fixed Terms</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {unifiedQueue.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#1E293B] bg-[#080D15]/60 px-4 py-8 text-center text-xs text-slate-400">
            No early release requests match the current filter.
          </div>
        ) : (
          <div className="space-y-2.5">
            {unifiedQueue.map((item) => {
              const countdown = formatCompactRemainingCountdown(item.maturityDate);
              return (
                <div
                  key={`${item.kind}-${item.id}`}
                  className={`rounded-lg border px-3.5 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                    item.statusCategory === "pending"
                      ? "border-amber-500/40 bg-amber-950/15"
                      : "border-[#1E293B] bg-[#080D15]"
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] text-slate-400">{item.refCode}</span>
                      <StatusLabel tone={item.kind === "holding" ? "sky" : "neutral"}>
                        {item.kind === "holding" ? "Holding Lock" : "Cash Fixed Term"}
                      </StatusLabel>
                      <span className="font-semibold text-white text-xs">{item.title}</span>
                      <span className="text-[11px] text-slate-400">{item.subtitle}</span>
                      <StatusLabel
                        tone={
                          item.statusCategory === "pending"
                            ? "amber"
                            : item.statusCategory === "approved"
                              ? "emerald"
                              : "red"
                        }
                      >
                        {item.rawStatus.replace(/_/g, " ")}
                      </StatusLabel>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-300">
                      {!scopedUserId && item.userId && (
                        <button
                          type="button"
                          onClick={() => onOpenClient?.(item.userId!)}
                          className="text-emerald-300 hover:underline font-medium"
                        >
                          {item.userName} {item.userClientRef ? `[${item.userClientRef}]` : ""}
                        </button>
                      )}
                      {item.accountLabel && <span className="text-slate-400">{item.accountLabel}</span>}
                      <span className="font-mono">
                        Basis: {formatBalance(item.principalOrValue, item.currency)}
                      </span>
                      <span className="font-mono text-amber-300">
                        Exit Fee ({Number(item.penaltyPercent).toFixed(2)}%):{" "}
                        {item.feeWaived
                          ? "Waived ($0.00)"
                          : formatBalance(item.estimatedFee, item.currency)}
                      </span>
                      {item.maturityDate && (
                        <span className="text-slate-400 font-mono">
                          Maturity {countdown.maturityShort} ({countdown.compact})
                        </span>
                      )}
                    </div>

                    {item.reason && (
                      <p className="text-[11px] text-amber-200/90">
                        <span className="font-semibold">Client reason:</span> {item.reason}
                      </p>
                    )}
                    {item.statusCategory !== "pending" && item.decisionReason && (
                      <p className="text-[11px] text-slate-400">
                        <span className="font-semibold text-slate-300">Decision note:</span> {item.decisionReason}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.kind === "holding" ? (
                      <>
                        {item.statusCategory === "pending" ? (
                          <>
                            <Button
                              size="sm"
                              onClick={() =>
                                setHoldingDecisionTarget({ holding: item.holding, decision: "approve_unlock" })
                              }
                              data-testid={`button-approve-holding-queue-${item.id}`}
                              className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1"
                            >
                              <Unlock className="w-3.5 h-3.5" /> Approve &amp; Settle Fee
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                setHoldingDecisionTarget({ holding: item.holding, decision: "decline" })
                              }
                              data-testid={`button-decline-holding-queue-${item.id}`}
                              className="h-8 border-amber-500/40 text-amber-300 hover:bg-amber-500/10 text-xs gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Decline
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setHoldingDecisionTarget({
                                holding: item.holding,
                                decision: item.statusCategory === "approved" ? "approve_unlock" : "decline",
                              })
                            }
                            className="h-8 border-[#1E293B] text-slate-300 hover:bg-slate-800 text-xs"
                          >
                            Review Decision
                          </Button>
                        )}
                      </>
                    ) : (
                      <>
                        {item.statusCategory === "pending" && (
                          <>
                            <Button
                              size="sm"
                              onClick={() => openPositionReleaseModal(item.position)}
                              data-testid={`button-approve-position-queue-${item.id}`}
                              className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> Approve &amp; Release
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setRejectPos(item.position);
                                setRejectReason(policyForm.defaultDeclineNote);
                                setRejectChannels(policyForm.defaultDeclineChannels);
                              }}
                              className="h-8 border-amber-500/40 text-amber-300 hover:bg-amber-500/10 text-xs gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Decline
                            </Button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── SECTION C: Per-Holding & Per-Position Exit Penalty Rules ── */}
      <div
        className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 sm:p-5 space-y-4"
        data-testid="card-admin-per-asset-penalty-rules"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Lock className="w-4 h-4 text-sky-400" />
              Per-Holding &amp; Per-Position Exit Penalty Rules
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Override whether early release is permitted and set custom exit penalty percentages (0%–100%) per asset.
            </p>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <Input
              value={rulesSearch}
              onChange={(e) => setRulesSearch(e.target.value)}
              placeholder="Search symbol, client, FT-id..."
              className="h-8 w-56 pl-8 bg-[#080D15] border-[#1E293B] text-white text-xs"
            />
          </div>
        </div>

        {/* Locked Holdings Rules */}
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Fixed-Term Stock / ETF Holdings ({lockedHoldingsForRules.length})
          </p>
          {lockedHoldingsForRules.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No fixed-term holdings found.</p>
          ) : (
            <div className="divide-y divide-[#1E293B] rounded-lg border border-[#1E293B] bg-[#080D15]">
              {lockedHoldingsForRules.map((h) => {
                const draft = holdingDrafts[h.id] ?? {
                  allowed: h.earlyWithdrawalAllowed !== false,
                  penalty: String(h.earlyPenaltyPercent ?? policyForm.defaultHoldingPenaltyPercent),
                };
                const changed =
                  draft.allowed !== (h.earlyWithdrawalAllowed !== false) ||
                  Number(draft.penalty).toFixed(2) !==
                    Number(h.earlyPenaltyPercent ?? policyForm.defaultHoldingPenaltyPercent).toFixed(2);
                return (
                  <div
                    key={h.id}
                    className="px-3.5 py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">{h.symbol}</span>
                        <span className="font-mono text-slate-400">{Number(h.shares).toFixed(4)} sh</span>
                        <span className="text-[11px] text-slate-400">{h.fixedTermLabel || `${h.fixedTermMonths}M Term`}</span>
                        {!h.fixedTermLocked && <StatusLabel tone="emerald">Unlocked</StatusLabel>}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {h.userName || "Client"} · {h.accountLabel}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                        <Switch
                          checked={draft.allowed}
                          onCheckedChange={(v) =>
                            setHoldingDrafts((prev) => ({
                              ...prev,
                              [h.id]: { ...draft, allowed: v },
                            }))
                          }
                        />
                        <span className="text-[11px]">{draft.allowed ? "Early Req Allowed" : "Locked Only"}</span>
                      </label>

                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-slate-400">Penalty %</span>
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          step="0.25"
                          value={draft.penalty}
                          onChange={(e) =>
                            setHoldingDrafts((prev) => ({
                              ...prev,
                              [h.id]: { ...draft, penalty: e.target.value },
                            }))
                          }
                          data-testid={`input-rule-holding-penalty-${h.id}`}
                          className="h-8 w-20 bg-[#0E1623] border-[#1E293B] text-white font-mono text-xs"
                        />
                      </div>

                      <Button
                        size="sm"
                        disabled={!changed || saveHoldingRuleMutation.isPending}
                        onClick={() =>
                          saveHoldingRuleMutation.mutate({
                            id: h.id,
                            allowed: draft.allowed,
                            penalty: Math.max(0, Math.min(100, Number(draft.penalty) || 0)),
                          })
                        }
                        data-testid={`button-save-rule-holding-${h.id}`}
                        className="h-8 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs"
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Fixed-Term Cash Positions Rules */}
        <div className="space-y-2 pt-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <Landmark className="w-3.5 h-3.5 text-emerald-400" />
            Active Fixed-Term Cash Positions ({activePositionsForRules.length})
          </p>
          {activePositionsForRules.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No active cash fixed-term positions found.</p>
          ) : (
            <div className="divide-y divide-[#1E293B] rounded-lg border border-[#1E293B] bg-[#080D15]">
              {activePositionsForRules.map((p) => {
                const draft = posDrafts[p.id] ?? {
                  allowed: p.earlyWithdrawalAllowed,
                  penalty: String(p.earlyPenaltyPercent),
                };
                const changed =
                  draft.allowed !== p.earlyWithdrawalAllowed ||
                  Number(draft.penalty).toFixed(2) !== Number(p.earlyPenaltyPercent).toFixed(2);
                return (
                  <div
                    key={p.id}
                    className="px-3.5 py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] text-slate-400">FT-{p.id}</span>
                        <span className="font-semibold text-white">{p.productName}</span>
                        <span className="font-mono text-emerald-300">
                          {formatBalance(p.principalAmount, p.currency as BalanceCurrency)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {p.userName || `Client #${p.userId}`} · {p.termMonths}M @ {p.apyPercent}% APY
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                        <Switch
                          checked={draft.allowed}
                          onCheckedChange={(v) =>
                            setPosDrafts((prev) => ({
                              ...prev,
                              [p.id]: { ...draft, allowed: v },
                            }))
                          }
                        />
                        <span className="text-[11px]">{draft.allowed ? "Early Exit Allowed" : "No Early Exit"}</span>
                      </label>

                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-slate-400">Penalty %</span>
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          step="0.25"
                          value={draft.penalty}
                          onChange={(e) =>
                            setPosDrafts((prev) => ({
                              ...prev,
                              [p.id]: { ...draft, penalty: e.target.value },
                            }))
                          }
                          data-testid={`input-rule-position-penalty-${p.id}`}
                          className="h-8 w-20 bg-[#0E1623] border-[#1E293B] text-white font-mono text-xs"
                        />
                      </div>

                      <Button
                        size="sm"
                        disabled={!changed || savePositionRuleMutation.isPending}
                        onClick={() =>
                          savePositionRuleMutation.mutate({
                            id: p.id,
                            allowed: draft.allowed,
                            penalty: Math.max(0, Math.min(100, Number(draft.penalty) || 0)),
                          })
                        }
                        data-testid={`button-save-rule-position-${p.id}`}
                        className="h-8 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs"
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ── SECTION D: Per-Client Early Release Permission Toggle ── */}
      {(allUsers.length > 0 || scopedUserId) && (
        <div
          className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 sm:p-5 space-y-3"
          data-testid="card-admin-client-early-release-access"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-emerald-400" />
                Per-Client Early Release Request Permission
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Override whether an individual client can submit early-release requests in their portal.
              </p>
            </div>
            {!scopedUserId && allUsers.length > 0 && (
              <Select value={effectiveClientId} onValueChange={setSelectedClientId}>
                <SelectTrigger className="h-9 w-full sm:w-72 bg-[#080D15] border-[#1E293B] text-white text-xs">
                  <SelectValue placeholder="Choose client" />
                </SelectTrigger>
                <SelectContent>
                  {allUsers.map((u: any) => (
                    <SelectItem key={u.id} value={String(u.id)}>
                      {u.name} {u.clientRef ? `[${u.clientRef}]` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {effectiveClientId && (
            <div className="flex items-center justify-between rounded-lg border border-[#1E293B] bg-[#080D15] px-4 py-3 text-xs">
              <div className="space-y-0.5">
                <p className="font-medium text-white flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Client Early Fixed-Term &amp; Holding Release Access
                </p>
                <p className="text-[11px] text-slate-400">
                  {!policyForm.enabled
                    ? "Note: Global master switch is currently paused, so client submissions remain blocked until re-enabled."
                    : "When enabled, this client can submit early-release requests subject to asset-level rules."}
                </p>
              </div>
              <Switch
                checked={clientControlQuery.data?.features?.canRequestEarlyFixedTermExit ?? true}
                disabled={clientControlQuery.isLoading || toggleClientAccessMutation.isPending}
                onCheckedChange={(v) => toggleClientAccessMutation.mutate(v)}
                data-testid="switch-client-early-release-access"
              />
            </div>
          )}
        </div>
      )}

      {/* Holding Early Release Decision Dialog */}
      <AdminHoldingEarlyReleaseDecisionDialog
        holding={holdingDecisionTarget?.holding ?? null}
        defaultDecision={holdingDecisionTarget?.decision ?? "approve_unlock"}
        open={Boolean(holdingDecisionTarget)}
        onOpenChange={(o) => !o && setHoldingDecisionTarget(null)}
        adminKey={adminKey}
        onSaved={invalidateAll}
      />

      {/* Cash Position Early Release Settlement Dialog */}
      <Dialog open={Boolean(releasePos)} onOpenChange={(o) => !o && setReleasePos(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              Approve &amp; Settle Early Exit (FT-{releasePos?.id})
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              {releasePos?.productName} · Adjust exit penalty %, yield forfeiture, destination account, and client alerts.
            </DialogDescription>
          </DialogHeader>

          {releasePos && (
            <div className="space-y-3.5 text-xs">
              {releasePos.earlyExitReason && (
                <div className="rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-amber-200">
                  <p className="font-semibold">Client Request Reason:</p>
                  <p>{releasePos.earlyExitReason}</p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs text-slate-300">Settlement Mode</Label>
                  <Select
                    value={releaseForm.mode}
                    onValueChange={(v) => setReleaseForm((f) => ({ ...f, mode: v as any }))}
                  >
                    <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="early_exit">Early Exit Formula</SelectItem>
                      <SelectItem value="maturity">Full Maturity Payout</SelectItem>
                      <SelectItem value="custom">Custom Payout Override</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs text-slate-300">Exit Penalty % (0–100)</Label>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.25"
                    disabled={releaseForm.waivePenalty || releaseForm.mode !== "early_exit"}
                    value={releaseForm.penaltyPercentOverride}
                    onChange={(e) => setReleaseForm((f) => ({ ...f, penaltyPercentOverride: e.target.value }))}
                    className="bg-[#080D15] border-[#1E293B] text-white font-mono"
                  />
                </div>
              </div>

              {releaseForm.mode === "early_exit" && (
                <div className="space-y-2 rounded-lg border border-[#1E293B] bg-[#080D15] p-3">
                  <div className="flex flex-wrap gap-4">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={releaseForm.waivePenalty}
                        onCheckedChange={(v) => setReleaseForm((f) => ({ ...f, waivePenalty: Boolean(v) }))}
                      />
                      <span>Waive exit penalty ($0.00 fee)</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={releaseForm.forfeitAccruedYield}
                        onCheckedChange={(v) => setReleaseForm((f) => ({ ...f, forfeitAccruedYield: Boolean(v) }))}
                      />
                      <span>Forfeit accrued yield</span>
                    </label>
                  </div>
                  {livePosPreview && (
                    <div className="pt-1.5 border-t border-[#1E293B] flex flex-wrap justify-between gap-2 text-[11px]">
                      <span className="text-slate-400">
                        Penalty Deducted:{" "}
                        <strong className="text-amber-300 font-mono">
                          {releaseForm.waivePenalty
                            ? formatBalance("0.00", releasePos.currency as BalanceCurrency)
                            : formatBalance(livePosPreview.estimatedEarlyPenaltyAmount, releasePos.currency as BalanceCurrency)}
                        </strong>
                      </span>
                      <span className="text-slate-400">
                        Net Client Credit:{" "}
                        <strong className="text-emerald-300 font-mono">
                          {formatBalance(
                            releaseForm.waivePenalty
                              ? (
                                  Number(releasePos.principalAmount) +
                                  (releaseForm.forfeitAccruedYield ? 0 : Number(livePosPreview.accruedInterestToDate))
                                ).toFixed(2)
                              : livePosPreview.estimatedEarlyExitPayout,
                            releasePos.currency as BalanceCurrency,
                          )}
                        </strong>
                      </span>
                    </div>
                  )}
                </div>
              )}

              {releaseForm.mode === "custom" && (
                <div className="space-y-1.5">
                  <Label className="text-xs text-slate-300">Custom Payout Amount ({releasePos.currency})</Label>
                  <Input
                    value={releaseForm.customPayoutAmount}
                    onChange={(e) => setReleaseForm((f) => ({ ...f, customPayoutAmount: e.target.value }))}
                    className="bg-[#080D15] border-[#1E293B] text-white font-mono"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Destination Cash Account</Label>
                <Select
                  value={releaseForm.destinationAccountId}
                  onValueChange={(v) => setReleaseForm((f) => ({ ...f, destinationAccountId: v }))}
                >
                  <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                    <SelectValue placeholder="Select destination account" />
                  </SelectTrigger>
                  <SelectContent>
                    {releaseAccounts.map((a) => (
                      <SelectItem key={a.id} value={String(a.id)}>
                        {accountLabel(a)} (
                        {formatBalance(
                          a.balance,
                          accountCurrency(a, { displayCurrency: releasePos.currency as BalanceCurrency }),
                        )}
                        )
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Settlement Memo</Label>
                <Input
                  value={releaseForm.adminNotes}
                  onChange={(e) => setReleaseForm((f) => ({ ...f, adminNotes: e.target.value }))}
                  className="bg-[#080D15] border-[#1E293B] text-white"
                />
              </div>

              <div className="space-y-2">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={releaseForm.notifyClient}
                    onCheckedChange={(v) => setReleaseForm((f) => ({ ...f, notifyClient: Boolean(v) }))}
                  />
                  <span>Notify client on settlement</span>
                </label>
                {releaseForm.notifyClient && (
                  <div className="flex flex-wrap gap-3 pl-6">
                    {EARLY_RELEASE_NOTIFICATION_CHANNELS.map((ch) => (
                      <label key={ch} className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                        <Checkbox
                          checked={releaseForm.channels.includes(ch)}
                          onCheckedChange={() =>
                            setReleaseForm((f) => {
                              const next = f.channels.includes(ch)
                                ? f.channels.filter((x) => x !== ch)
                                : [...f.channels, ch];
                              return { ...f, channels: next.length > 0 ? next : ["in_app"] };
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
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setReleasePos(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              disabled={!releaseForm.destinationAccountId || releasePositionMutation.isPending}
              onClick={() => releasePositionMutation.mutate()}
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {releasePositionMutation.isPending ? "Releasing…" : "Confirm Release & Credit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cash Position Decline Early Exit Dialog */}
      <Dialog open={Boolean(rejectPos)} onOpenChange={(o) => !o && setRejectPos(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Decline Early Exit (FT-{rejectPos?.id})</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Reason sent to client</Label>
              <Textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>
            <div className="flex flex-wrap gap-3">
              {EARLY_RELEASE_NOTIFICATION_CHANNELS.map((ch) => (
                <label key={ch} className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                  <Checkbox
                    checked={rejectChannels.includes(ch)}
                    onCheckedChange={() =>
                      setRejectChannels((prev) => {
                        const next = prev.includes(ch) ? prev.filter((x) => x !== ch) : [...prev, ch];
                        return next.length > 0 ? next : ["in_app"];
                      })
                    }
                  />
                  <span>{CHANNEL_LABELS[ch]}</span>
                </label>
              ))}
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRejectPos(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              disabled={rejectPosMutation.isPending}
              onClick={() => rejectPosMutation.mutate()}
              className="bg-amber-600 hover:bg-amber-500 text-white"
            >
              {rejectPosMutation.isPending ? "Declining…" : "Confirm Decline"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  EARLY_RELEASE_NOTIFICATION_CHANNELS,
  FIXED_TERM_CATEGORIES,
  FIXED_TERM_CATEGORY_LABELS,
  FIXED_TERM_COMPOUNDING_LABELS,
  FIXED_TERM_COMPOUNDING_MODES,
  FIXED_TERM_CURRENCY_OPTIONS,
  FIXED_TERM_PAYOUT_FREQUENCIES,
  FIXED_TERM_POSITION_STATUSES,
  FIXED_TERM_RISK_RATINGS,
  FIXED_TERM_STATUS_LABELS,
  MAX_FIXED_TERM_MONTHS,
  MIN_FIXED_TERM_MONTHS,
  calculatePositionAccrualAndEarlyExit,
  formatTermDurationLabel,
  type EarlyReleaseNotificationChannel,
  type FixedTermCategory,
  type FixedTermCompounding,
  type FixedTermCurrencyOption,
  type FixedTermPayoutFrequency,
  type FixedTermPosition,
  type FixedTermPositionStatus,
  type FixedTermProduct,
  type FixedTermRiskRating,
} from "@shared/fixed-terms";
import { accountCurrency, formatBalance, type BalanceCurrency } from "@shared/balance-currency";
import { accountLabel } from "@shared/account-display";
import { adminFetch, StatusLabel } from "./admin-status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  CheckCircle2,
  Clock,
  DollarSign,
  Edit3,
  Landmark,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Unlock,
  XCircle,
} from "lucide-react";
import {
  AdminHoldingEarlyReleaseDecisionDialog,
  AdminHoldingFixedTermDialog,
  HoldingFixedTermBadge,
  type HoldingFixedTermTarget,
} from "./holding-fixed-term-dialog";
import { AdminEarlyReleasePanel } from "./admin-early-release";

const CHANNEL_LABELS: Record<EarlyReleaseNotificationChannel, string> = {
  in_app: "Portal Inbox",
  email: "Email",
  sms: "SMS",
  whatsapp: "WhatsApp",
};

type AdminFixedTermsProps = {
  adminKey: string;
  allUsers?: any[];
  scopedUserId?: number;
  scopedUser?: any;
  scopedAccounts?: any[];
  scopedInvestments?: any[];
  onOpenClient?: (userId: number) => void;
  onMutationSuccess?: () => void;
};

const TERM_PRESETS = [7, 12, 18, 24, 36, 60, 120, 360] as const;

function statusTone(status: string): "emerald" | "amber" | "red" | "sky" | "neutral" {
  if (status === "active" || status === "redeemed") return "emerald";
  if (status === "matured") return "sky";
  if (status === "paused" || status === "early_exit_requested" || status === "early_redeemed") return "amber";
  if (status === "cancelled") return "red";
  return "neutral";
}

function toDateInputValue(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

export function AdminFixedTermsPanel({
  adminKey,
  allUsers = [],
  scopedUserId,
  scopedUser,
  scopedAccounts,
  scopedInvestments,
  onOpenClient,
  onMutationSuccess,
}: AdminFixedTermsProps) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["/api/admin/fixed-terms/products"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/fixed-terms/positions"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/investments"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/users"] });
    if (scopedUserId) {
      qc.invalidateQueries({ queryKey: ["/api/admin/users", scopedUserId, "details"] });
    }
    qc.invalidateQueries({ queryKey: ["/api/admin/transactions"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/stats"] });
    onMutationSuccess?.();
  };

  const productsQuery = useQuery<FixedTermProduct[]>({
    queryKey: ["/api/admin/fixed-terms/products"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/fixed-terms/products", adminKey);
      if (!res.ok) throw new Error("Failed to load fixed-term products");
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

  const products = productsQuery.data ?? [];
  const positions = positionsQuery.data ?? [];

  const [posStatusFilter, setPosStatusFilter] = useState<string>("all");
  const [posSearch, setPosSearch] = useState<string>("");
  const [holdingSearch, setHoldingSearch] = useState<string>("");
  const [holdingLockFilter, setHoldingLockFilter] = useState<"all" | "with_term" | "no_term" | "early_release_requested">("all");
  const [editingHoldingTerm, setEditingHoldingTerm] = useState<HoldingFixedTermTarget | null>(null);
  const [earlyDecisionTarget, setEarlyDecisionTarget] = useState<{
    holding: HoldingFixedTermTarget;
    decision: "approve_unlock" | "decline";
  } | null>(null);

  const holdingsList = useMemo<Array<HoldingFixedTermTarget & { purchasePrice?: string; currentPrice?: string; userClientRef?: string | null }>>(() => {
    const raw = scopedUserId ? (scopedInvestments ?? []) : (adminInvestmentsQuery.data ?? []);
    const accountMap = new Map((scopedAccounts ?? []).map((a) => [Number(a.id), a]));
    return raw.map((inv: any) => {
      const acc = accountMap.get(Number(inv.accountId));
      return {
        ...inv,
        accountLabel: inv.accountLabel ?? (acc ? accountLabel(acc) : `Account #${inv.accountId}`),
        userId: inv.userId ?? scopedUserId,
        userName: inv.userName ?? scopedUser?.name,
        userClientRef: inv.userClientRef ?? scopedUser?.clientRef ?? null,
      };
    });
  }, [scopedUserId, scopedInvestments, adminInvestmentsQuery.data, scopedAccounts, scopedUser]);

  const filteredHoldings = useMemo(() => {
    const q = holdingSearch.trim().toLowerCase();
    return holdingsList
      .filter((h) => {
        const hasTerm = h.fixedTermMonths != null || h.fixedTermMaturityDate != null;
        if (holdingLockFilter === "with_term" && !hasTerm) return false;
        if (holdingLockFilter === "no_term" && hasTerm) return false;
        if (holdingLockFilter === "early_release_requested" && h.earlyReleaseStatus !== "requested") return false;
        if (!q) return true;
        return (
          String(h.symbol || "").toLowerCase().includes(q) ||
          String(h.fixedTermLabel || "").toLowerCase().includes(q) ||
          String(h.accountLabel || "").toLowerCase().includes(q) ||
          String(h.userName || "").toLowerCase().includes(q) ||
          String(h.userClientRef || "").toLowerCase().includes(q) ||
          String(h.earlyReleaseReason || "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aReq = a.earlyReleaseStatus === "requested" ? 0 : 1;
        const bReq = b.earlyReleaseStatus === "requested" ? 0 : 1;
        return aReq - bReq || b.id - a.id;
      });
  }, [holdingsList, holdingSearch, holdingLockFilter]);

  const filteredPositions = useMemo(() => {
    const q = posSearch.trim().toLowerCase();
    return positions.filter((p) => {
      if (posStatusFilter !== "all" && p.status !== posStatusFilter) return false;
      if (!q) return true;
      return (
        String(p.productName || "").toLowerCase().includes(q) ||
        String(p.userName || "").toLowerCase().includes(q) ||
        String(p.userClientRef || "").toLowerCase().includes(q) ||
        String(p.userEmail || "").toLowerCase().includes(q) ||
        `ft-${p.id}`.includes(q)
      );
    });
  }, [positions, posStatusFilter, posSearch]);

  const pendingHoldingReleaseCount = useMemo(
    () => holdingsList.filter((h) => h.earlyReleaseStatus === "requested").length,
    [holdingsList],
  );
  const earlyRequestsCount = useMemo(
    () => positions.filter((p) => p.status === "early_exit_requested").length + pendingHoldingReleaseCount,
    [positions, pendingHoldingReleaseCount],
  );

  // ── Product Create / Edit Dialog State ───────────────────────────────────
  const [productDialog, setProductDialog] = useState<{ mode: "create" | "edit"; product?: FixedTermProduct } | null>(null);
  const [productForm, setProductForm] = useState<{
    name: string;
    category: FixedTermCategory;
    termMonths: string;
    apyPercent: string;
    compounding: FixedTermCompounding;
    payoutFrequency: FixedTermPayoutFrequency;
    currency: FixedTermCurrencyOption;
    minAmount: string;
    maxAmount: string;
    earlyWithdrawalAllowed: boolean;
    earlyPenaltyPercent: string;
    autoRenewAllowed: boolean;
    riskRating: FixedTermRiskRating;
    summary: string;
    agreementText: string;
    isActive: boolean;
    sortOrder: string;
  }>({
    name: "",
    category: "term_deposit",
    termMonths: "12",
    apyPercent: "5.50",
    compounding: "annual",
    payoutFrequency: "at_maturity",
    currency: "MULTI",
    minAmount: "1000.00",
    maxAmount: "",
    earlyWithdrawalAllowed: false,
    earlyPenaltyPercent: "3.00",
    autoRenewAllowed: true,
    riskRating: "Low",
    summary: "",
    agreementText: "",
    isActive: true,
    sortOrder: "100",
  });

  const openCreateProduct = () => {
    setProductForm({
      name: "24-Month Custom Institutional Fixed Term",
      category: "term_deposit",
      termMonths: "24",
      apyPercent: "6.00",
      compounding: "annual",
      payoutFrequency: "at_maturity",
      currency: "MULTI",
      minAmount: "5000.00",
      maxAmount: "",
      earlyWithdrawalAllowed: false,
      earlyPenaltyPercent: "3.50",
      autoRenewAllowed: true,
      riskRating: "Low-Moderate",
      summary: "Guaranteed fixed-rate custodial lock-up for 24 months.",
      agreementText: "Principal and fixed yield are locked until maturity under custodial terms.",
      isActive: true,
      sortOrder: String((products.length + 1) * 10),
    });
    setProductDialog({ mode: "create" });
  };

  const openEditProduct = (p: FixedTermProduct) => {
    setProductForm({
      name: p.name,
      category: p.category,
      termMonths: String(p.termMonths),
      apyPercent: p.apyPercent,
      compounding: p.compounding,
      payoutFrequency: p.payoutFrequency,
      currency: p.currency,
      minAmount: p.minAmount,
      maxAmount: p.maxAmount ?? "",
      earlyWithdrawalAllowed: p.earlyWithdrawalAllowed,
      earlyPenaltyPercent: p.earlyPenaltyPercent,
      autoRenewAllowed: p.autoRenewAllowed,
      riskRating: p.riskRating,
      summary: p.summary,
      agreementText: p.agreementText,
      isActive: p.isActive,
      sortOrder: String(p.sortOrder),
    });
    setProductDialog({ mode: "edit", product: p });
  };

  const saveProductMutation = useMutation({
    mutationFn: async () => {
      const termMonths = Number(productForm.termMonths);
      if (!Number.isInteger(termMonths) || termMonths < MIN_FIXED_TERM_MONTHS || termMonths > MAX_FIXED_TERM_MONTHS) {
        throw new Error(`Term must be between ${MIN_FIXED_TERM_MONTHS} and ${MAX_FIXED_TERM_MONTHS} months.`);
      }
      const payload = {
        name: productForm.name.trim(),
        category: productForm.category,
        termMonths,
        apyPercent: Number(productForm.apyPercent),
        compounding: productForm.compounding,
        payoutFrequency: productForm.payoutFrequency,
        currency: productForm.currency,
        minAmount: Number(productForm.minAmount),
        maxAmount: productForm.maxAmount.trim() ? Number(productForm.maxAmount) : null,
        earlyWithdrawalAllowed: productForm.earlyWithdrawalAllowed,
        earlyPenaltyPercent: Number(productForm.earlyPenaltyPercent || 0),
        autoRenewAllowed: productForm.autoRenewAllowed,
        riskRating: productForm.riskRating,
        summary: productForm.summary.trim(),
        agreementText: productForm.agreementText.trim(),
        isActive: productForm.isActive,
        sortOrder: Number(productForm.sortOrder || 100),
      };
      const isEdit = productDialog?.mode === "edit" && productDialog.product;
      const res = await adminFetch(
        isEdit ? `/api/admin/fixed-terms/products/${productDialog.product!.id}` : "/api/admin/fixed-terms/products",
        adminKey,
        {
          method: isEdit ? "PATCH" : "POST",
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to save fixed-term product");
      return data;
    },
    onSuccess: () => {
      toast({ title: productDialog?.mode === "edit" ? "Product updated" : "Fixed-term product created" });
      setProductDialog(null);
      invalidate();
    },
    onError: (err: any) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const deleteProductMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/fixed-terms/products/${id}`, adminKey, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to delete product");
      return data;
    },
    onSuccess: () => {
      toast({ title: "Fixed-term product deleted" });
      invalidate();
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  // ── Admin Create Position Dialog ─────────────────────────────────────────
  const [createPosOpen, setCreatePosOpen] = useState(false);
  const [createPosForm, setCreatePosForm] = useState({
    userId: scopedUserId ? String(scopedUserId) : "",
    accountId: "",
    productId: "custom",
    productName: "12-Month Senior Fixed Certificate",
    category: "term_deposit" as FixedTermCategory,
    currency: "CAD",
    principalAmount: "25000.00",
    apyPercent: "5.25",
    termMonths: "12",
    compounding: "annual" as FixedTermCompounding,
    payoutOverride: "",
    earlyWithdrawalAllowed: false,
    earlyPenaltyPercent: "2.50",
    autoRenew: false,
    lockedByAdmin: false,
    status: "active" as FixedTermPositionStatus,
    startDate: new Date().toISOString().slice(0, 10),
    maturityDate: "",
    debitAccount: true,
    notifyClient: true,
    adminNotes: "",
    agreementSnapshot: "",
  });

  const selectedCreateUserId = scopedUserId ?? (Number(createPosForm.userId) || null);
  const createUserDetailsQuery = useQuery<any>({
    queryKey: ["/api/admin/users", selectedCreateUserId, "details"],
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/users/${selectedCreateUserId}/details`, adminKey);
      if (!res.ok) return null;
      return res.json();
    },
    enabled: Boolean(createPosOpen && selectedCreateUserId && !scopedAccounts),
  });

  const createPosAccounts: any[] = scopedAccounts ?? createUserDetailsQuery.data?.accounts ?? [];

  const applyTemplateToCreateForm = (templateId: string) => {
    if (templateId === "custom") {
      setCreatePosForm((f) => ({ ...f, productId: "custom" }));
      return;
    }
    const p = products.find((item) => String(item.id) === templateId);
    if (!p) return;
    setCreatePosForm((f) => ({
      ...f,
      productId: String(p.id),
      productName: p.name,
      category: p.category,
      apyPercent: p.apyPercent,
      termMonths: String(p.termMonths),
      compounding: p.compounding,
      earlyWithdrawalAllowed: p.earlyWithdrawalAllowed,
      earlyPenaltyPercent: p.earlyPenaltyPercent,
      agreementSnapshot: p.agreementText,
      currency: p.currency !== "MULTI" ? p.currency : f.currency,
    }));
  };

  const createPosMutation = useMutation({
    mutationFn: async () => {
      const uid = scopedUserId ?? Number(createPosForm.userId);
      if (!uid) throw new Error("Select a client first.");
      const termMonths = Number(createPosForm.termMonths);
      if (!Number.isInteger(termMonths) || termMonths < MIN_FIXED_TERM_MONTHS || termMonths > MAX_FIXED_TERM_MONTHS) {
        throw new Error(`Term must be between ${MIN_FIXED_TERM_MONTHS} and ${MAX_FIXED_TERM_MONTHS} months.`);
      }
      const res = await adminFetch("/api/admin/fixed-terms/positions", adminKey, {
        method: "POST",
        body: JSON.stringify({
          userId: uid,
          accountId: createPosForm.accountId ? Number(createPosForm.accountId) : null,
          productId: createPosForm.productId !== "custom" ? Number(createPosForm.productId) : null,
          productName: createPosForm.productName.trim(),
          category: createPosForm.category,
          currency: createPosForm.currency,
          principalAmount: createPosForm.principalAmount.trim(),
          apyPercent: createPosForm.apyPercent.trim(),
          termMonths,
          compounding: createPosForm.compounding,
          payoutOverride: createPosForm.payoutOverride.trim() || null,
          earlyWithdrawalAllowed: createPosForm.earlyWithdrawalAllowed,
          earlyPenaltyPercent: createPosForm.earlyPenaltyPercent.trim() || "0",
          autoRenew: createPosForm.autoRenew,
          lockedByAdmin: createPosForm.lockedByAdmin,
          status: createPosForm.status,
          startDate: createPosForm.startDate ? new Date(`${createPosForm.startDate}T00:00:00Z`).toISOString() : undefined,
          maturityDate: createPosForm.maturityDate ? new Date(`${createPosForm.maturityDate}T00:00:00Z`).toISOString() : undefined,
          debitAccount: createPosForm.debitAccount && Boolean(createPosForm.accountId),
          notifyClient: createPosForm.notifyClient,
          adminNotes: createPosForm.adminNotes.trim() || null,
          agreementSnapshot: createPosForm.agreementSnapshot.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to issue fixed-term position");
      return data;
    },
    onSuccess: () => {
      toast({ title: "Fixed-term position created" });
      setCreatePosOpen(false);
      invalidate();
    },
    onError: (err: any) => toast({ title: "Creation failed", description: err.message, variant: "destructive" }),
  });

  // ── Admin Edit Existing Position Dialog ──────────────────────────────────
  const [editingPos, setEditingPos] = useState<FixedTermPosition | null>(null);
  const [editPosForm, setEditPosForm] = useState({
    productName: "",
    category: "term_deposit" as FixedTermCategory,
    currency: "CAD",
    principalAmount: "",
    apyPercent: "",
    termMonths: "",
    compounding: "annual" as FixedTermCompounding,
    payoutOverride: "",
    earlyWithdrawalAllowed: false,
    earlyPenaltyPercent: "",
    autoRenew: false,
    lockedByAdmin: false,
    status: "active" as FixedTermPositionStatus,
    startDate: "",
    maturityDate: "",
    adminNotes: "",
    agreementSnapshot: "",
    notifyClient: false,
  });

  const openEditPos = (p: FixedTermPosition) => {
    setEditingPos(p);
    setEditPosForm({
      productName: p.productName,
      category: p.category,
      currency: p.currency,
      principalAmount: p.principalAmount,
      apyPercent: p.apyPercent,
      termMonths: String(p.termMonths),
      compounding: p.compounding,
      payoutOverride: p.payoutOverride ?? "",
      earlyWithdrawalAllowed: p.earlyWithdrawalAllowed,
      earlyPenaltyPercent: p.earlyPenaltyPercent,
      autoRenew: p.autoRenew,
      lockedByAdmin: p.lockedByAdmin,
      status: p.status,
      startDate: toDateInputValue(p.startDate),
      maturityDate: toDateInputValue(p.maturityDate),
      adminNotes: p.adminNotes ?? "",
      agreementSnapshot: p.agreementSnapshot ?? "",
      notifyClient: false,
    });
  };

  const updatePosMutation = useMutation({
    mutationFn: async ({ id, patch }: { id: number; patch: Record<string, any> }) => {
      const res = await adminFetch(`/api/admin/fixed-terms/positions/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update position");
      return data;
    },
    onSuccess: () => {
      toast({ title: "Position updated" });
      setEditingPos(null);
      invalidate();
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  // ── Admin Release / Settle Position Dialog ───────────────────────────────
  const [releasePos, setReleasePos] = useState<FixedTermPosition | null>(null);
  const [releaseForm, setReleaseForm] = useState<{
    mode: "maturity" | "early_exit" | "custom";
    destinationAccountId: string;
    customPayoutAmount: string;
    waivePenalty: boolean;
    penaltyPercentOverride: string;
    forfeitAccruedYield: boolean;
    adminNotes: string;
    notifyClient: boolean;
    channels: EarlyReleaseNotificationChannel[];
  }>({
    mode: "maturity",
    destinationAccountId: "",
    customPayoutAmount: "",
    waivePenalty: false,
    penaltyPercentOverride: "2.50",
    forfeitAccruedYield: false,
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

  const openReleaseDialog = (p: FixedTermPosition, defaultMode: "maturity" | "early_exit" = "maturity") => {
    setReleasePos(p);
    setReleaseForm({
      mode: p.status === "early_exit_requested" ? "early_exit" : defaultMode,
      destinationAccountId: p.accountId ? String(p.accountId) : "",
      customPayoutAmount: p.projectedMaturityValue ?? p.principalAmount,
      waivePenalty: false,
      penaltyPercentOverride: String(p.earlyPenaltyPercent ?? "2.50"),
      forfeitAccruedYield: false,
      adminNotes: "",
      notifyClient: true,
      channels: ["in_app", "email"],
    });
  };

  const releaseLivePreview = useMemo(() => {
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

  const releaseMutation = useMutation({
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
          penaltyPercentOverride:
            releaseForm.mode === "early_exit" && Number.isFinite(pctNum) ? pctNum : undefined,
          forfeitAccruedYield: releaseForm.forfeitAccruedYield,
          adminNotes: releaseForm.adminNotes.trim() || null,
          notifyClient: releaseForm.notifyClient,
          channels: releaseForm.channels,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to release fixed-term funds");
      return data;
    },
    onSuccess: () => {
      toast({ title: "Funds released & credited to client account" });
      setReleasePos(null);
      invalidate();
    },
    onError: (err: any) => toast({ title: "Release failed", description: err.message, variant: "destructive" }),
  });

  // ── Reject Early Exit & Delete Position Dialogs ──────────────────────────
  const [rejectEarlyPos, setRejectEarlyPos] = useState<FixedTermPosition | null>(null);
  const [rejectReason, setRejectReason] = useState("Early redemption declined under lock-up agreement.");
  const rejectEarlyMutation = useMutation({
    mutationFn: async () => {
      if (!rejectEarlyPos) return;
      const res = await adminFetch(`/api/admin/fixed-terms/positions/${rejectEarlyPos.id}/reject-early-exit`, adminKey, {
        method: "POST",
        body: JSON.stringify({ reason: rejectReason.trim(), notifyClient: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to decline early exit");
      return data;
    },
    onSuccess: () => {
      toast({ title: "Early exit request declined", description: "Position returned to Active status." });
      setRejectEarlyPos(null);
      invalidate();
    },
    onError: (err: any) => toast({ title: "Action failed", description: err.message, variant: "destructive" }),
  });

  const [deletePosTarget, setDeletePosTarget] = useState<FixedTermPosition | null>(null);
  const [refundOnDelete, setRefundOnDelete] = useState(true);
  const deletePosMutation = useMutation({
    mutationFn: async () => {
      if (!deletePosTarget) return;
      const res = await adminFetch(
        `/api/admin/fixed-terms/positions/${deletePosTarget.id}?refundAccount=${refundOnDelete ? "true" : "false"}`,
        adminKey,
        { method: "DELETE" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to delete position");
      return data;
    },
    onSuccess: (data) => {
      toast({
        title: "Fixed-term position deleted",
        description: data?.refunded ? "Principal refunded to linked account." : "Record removed.",
      });
      setDeletePosTarget(null);
      invalidate();
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const dueAutoRenewCount = useMemo(
    () =>
      positions.filter(
        (p) =>
          p.autoRenew &&
          !p.lockedByAdmin &&
          (p.status === "active" || p.status === "matured") &&
          p.isMaturedByDate,
      ).length,
    [positions],
  );

  const processAutoRenewMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/fixed-terms/process-auto-renew", adminKey, {
        method: "POST",
        body: JSON.stringify({ notifyClient: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to process auto-renewals");
      return data as { processedCount: number };
    },
    onSuccess: (data) => {
      toast({
        title: data.processedCount > 0 ? "Auto-renewals processed" : "No matured auto-renew positions due",
        description:
          data.processedCount > 0
            ? `Rolled over ${data.processedCount} matured fixed-term position(s) into new terms.`
            : "All auto-renew contracts are either active prior to maturity or locked by administration.",
      });
      invalidate();
    },
    onError: (err: any) => toast({ title: "Auto-renew failed", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-5" data-testid="admin-fixed-terms-panel">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[#1E293B] bg-[#0E1623] px-4 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Lock className="w-4 h-4 text-emerald-400" />
            {scopedUser ? `Fixed-Term Commitments · ${scopedUser.name}` : "Fixed-Term & Locked Investments Control"}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Full lifecycle authority over lock-up offerings (&ge; 7 months), custom maturity terms, pauses, early redemptions, and payouts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {earlyRequestsCount > 0 && (
            <StatusLabel tone="amber">{earlyRequestsCount} Early Exit Req.</StatusLabel>
          )}
          <Button
            size="sm"
            onClick={() => {
              setCreatePosForm((f) => ({
                ...f,
                userId: scopedUserId ? String(scopedUserId) : f.userId,
                accountId: scopedAccounts?.[0] ? String(scopedAccounts[0].id) : "",
              }));
              setCreatePosOpen(true);
            }}
            data-testid="button-admin-create-fixed-term-pos"
            className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Assign Position
          </Button>
          {!scopedUserId && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => processAutoRenewMutation.mutate()}
                disabled={processAutoRenewMutation.isPending}
                data-testid="button-admin-process-auto-renew"
                className="border-[#1E293B] text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${processAutoRenewMutation.isPending ? "animate-spin" : ""}`} />
                {dueAutoRenewCount > 0 ? `Run Auto-Renew (${dueAutoRenewCount})` : "Run Auto-Renew"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={openCreateProduct}
                data-testid="button-admin-create-fixed-term-product"
                className="border-[#1E293B] text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> New Product Term
              </Button>
            </>
          )}
        </div>
      </div>

      <Tabs
        defaultValue={scopedUserId && (scopedInvestments?.length ?? 0) > 0 && positions.length === 0 ? "holdings" : "positions"}
        className="w-full"
      >
        <TabsList className="bg-[#0E1623] border border-[#1E293B] p-1 rounded-lg mb-4 flex-wrap h-auto">
          <TabsTrigger value="positions" className="text-xs data-[state=active]:bg-emerald-600 data-[state=active]:text-white">
            {scopedUserId ? `Cash Positions (${positions.length})` : `Client Positions (${positions.length})`}
          </TabsTrigger>
          <TabsTrigger value="holdings" data-testid="tab-admin-holding-locks" className="text-xs data-[state=active]:bg-emerald-600 data-[state=active]:text-white gap-1.5">
            <span>Holding Locks ({holdingsList.length})</span>
            {pendingHoldingReleaseCount > 0 && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.2 text-[10px] font-mono font-semibold text-amber-300">
                {pendingHoldingReleaseCount} req
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="early-release" data-testid="tab-admin-fixed-terms-early-release" className="text-xs data-[state=active]:bg-emerald-600 data-[state=active]:text-white gap-1.5">
            <span>Early Release Controls</span>
            {earlyRequestsCount > 0 && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.2 text-[10px] font-mono font-semibold text-amber-300">
                {earlyRequestsCount}
              </span>
            )}
          </TabsTrigger>
          {!scopedUserId && (
            <TabsTrigger value="products" className="text-xs data-[state=active]:bg-emerald-600 data-[state=active]:text-white">
              Product Catalog &ge; 7M ({products.length})
            </TabsTrigger>
          )}
        </TabsList>

        {/* ── POSITIONS TAB ─────────────────────────────────────────────────── */}
        <TabsContent value="positions" className="space-y-4 mt-0">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={posSearch}
                onChange={(e) => setPosSearch(e.target.value)}
                placeholder="Search by FT-#, client, or product..."
                className="pl-8 h-9 bg-[#0E1623] border-[#1E293B] text-white text-xs"
              />
            </div>
            <Select value={posStatusFilter} onValueChange={setPosStatusFilter}>
              <SelectTrigger className="w-full sm:w-52 h-9 bg-[#0E1623] border-[#1E293B] text-white text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                {FIXED_TERM_POSITION_STATUSES.map((st) => (
                  <SelectItem key={st} value={st}>
                    {FIXED_TERM_STATUS_LABELS[st]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {positionsQuery.isLoading ? (
            <div className="py-12 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" /> Loading locked positions…
            </div>
          ) : filteredPositions.length === 0 ? (
            <div className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-8 text-center text-xs text-slate-400">
              No fixed-term positions match this filter.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPositions.map((pos) => {
                const posCurr = pos.currency as BalanceCurrency;
                const isClosed = ["redeemed", "early_redeemed", "cancelled"].includes(pos.status);
                return (
                  <div
                    key={pos.id}
                    data-testid={`admin-fixed-term-pos-${pos.id}`}
                    className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-emerald-400 font-semibold">FT-{pos.id}</span>
                          <StatusLabel tone={statusTone(pos.status)}>
                            {FIXED_TERM_STATUS_LABELS[pos.status] || pos.status}
                          </StatusLabel>
                          {pos.lockedByAdmin && <StatusLabel tone="red">Admin Hold</StatusLabel>}
                          {pos.isMaturedByDate && !isClosed && <StatusLabel tone="sky">Maturity Reached</StatusLabel>}
                        </div>
                        <p className="text-sm font-semibold text-white">{pos.productName}</p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400">
                          {!scopedUserId && (
                            <span>
                              Client:{" "}
                              <button
                                type="button"
                                onClick={() => onOpenClient?.(pos.userId)}
                                className="text-slate-200 hover:text-emerald-300 underline underline-offset-2"
                              >
                                {pos.userName || `User #${pos.userId}`}
                              </button>
                              {pos.userClientRef && <span className="font-mono text-emerald-300 ml-1">[{pos.userClientRef}]</span>}
                            </span>
                          )}
                          <span>{FIXED_TERM_CATEGORY_LABELS[pos.category]}</span>
                          <span className="tabular-nums">{formatTermDurationLabel(pos.termMonths)}</span>
                          <span className="font-mono tabular-nums text-emerald-300">{Number(pos.apyPercent).toFixed(2)}% APY</span>
                          {pos.accountLabel && <span>Acct: {pos.accountLabel}</span>}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs shrink-0">
                        <div className="rounded bg-[#080D15] border border-[#1E293B] px-3 py-2">
                          <p className="text-[10px] text-slate-400">Principal</p>
                          <p className="font-mono font-semibold text-white tabular-nums mt-0.5">
                            {formatBalance(pos.principalAmount, posCurr)}
                          </p>
                        </div>
                        <div className="rounded bg-[#080D15] border border-[#1E293B] px-3 py-2">
                          <p className="text-[10px] text-slate-400">Accrued Yield</p>
                          <p className="font-mono font-semibold text-emerald-300 tabular-nums mt-0.5">
                            +{formatBalance(pos.accruedInterestToDate ?? "0", posCurr)}
                          </p>
                        </div>
                        <div className="rounded bg-[#080D15] border border-[#1E293B] px-3 py-2">
                          <p className="text-[10px] text-slate-400">
                            {pos.redeemedAmount ? "Settled" : "Maturity Payout"}
                          </p>
                          <p className="font-mono font-semibold text-white tabular-nums mt-0.5">
                            {formatBalance(pos.redeemedAmount ?? pos.projectedMaturityValue ?? pos.principalAmount, posCurr)}
                          </p>
                        </div>
                        <div className="rounded bg-[#080D15] border border-[#1E293B] px-3 py-2">
                          <p className="text-[10px] text-slate-400">Maturity Date</p>
                          <p className="font-mono font-semibold text-white tabular-nums mt-0.5">
                            {new Date(pos.maturityDate).toLocaleDateString("en-CA")}
                          </p>
                        </div>
                      </div>
                    </div>

                    {pos.status === "early_exit_requested" && pos.earlyExitReason && (
                      <div className="rounded-md border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
                        <span className="font-semibold">Client Early Exit Reason: </span>
                        {pos.earlyExitReason} (Est. payout w/ {pos.earlyPenaltyPercent}% penalty:{" "}
                        <strong className="font-mono">
                          {formatBalance(pos.estimatedEarlyExitPayout ?? pos.principalAmount, posCurr)}
                        </strong>
                        )
                      </div>
                    )}
                    {pos.adminNotes && (
                      <p className="text-xs text-slate-400 italic">Admin Note: {pos.adminNotes}</p>
                    )}

                    {/* Action Toolbar */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#1E293B]">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => openEditPos(pos)}
                        data-testid={`button-admin-edit-ft-${pos.id}`}
                        className="h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800 gap-1"
                      >
                        <Edit3 className="w-3 h-3" /> Edit Terms
                      </Button>

                      {!isClosed && (
                        <>
                          <Button
                            size="sm"
                            onClick={() => openReleaseDialog(pos, pos.isMaturedByDate ? "maturity" : "early_exit")}
                            data-testid={`button-admin-release-ft-${pos.id}`}
                            className="h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white gap-1"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            {pos.status === "early_exit_requested" ? "Approve & Release" : "Release / Settle"}
                          </Button>

                          {pos.status === "early_exit_requested" && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setRejectEarlyPos(pos);
                                setRejectReason("Early redemption declined under lock-up agreement.");
                              }}
                              className="h-8 text-xs border-amber-500/40 text-amber-300 hover:bg-amber-500/10 gap-1"
                            >
                              <XCircle className="w-3 h-3" /> Decline Early Exit
                            </Button>
                          )}

                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              updatePosMutation.mutate({
                                id: pos.id,
                                patch: { status: pos.status === "paused" ? "active" : "paused" },
                              })
                            }
                            className="h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800 gap-1"
                          >
                            {pos.status === "paused" ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                            {pos.status === "paused" ? "Resume" : "Pause"}
                          </Button>

                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              updatePosMutation.mutate({
                                id: pos.id,
                                patch: { lockedByAdmin: !pos.lockedByAdmin },
                              })
                            }
                            className="h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800 gap-1"
                          >
                            {pos.lockedByAdmin ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                            {pos.lockedByAdmin ? "Lift Admin Hold" : "Enforce Hold"}
                          </Button>
                        </>
                      )}

                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setRefundOnDelete(!isClosed && Boolean(pos.accountId));
                          setDeletePosTarget(pos);
                        }}
                        data-testid={`button-admin-delete-ft-${pos.id}`}
                        className="h-8 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 ml-auto"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* ── HOLDING LOCKS TAB ─────────────────────────────────────────────── */}
        <TabsContent value="holdings" className="space-y-4 mt-0">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={holdingSearch}
                onChange={(e) => setHoldingSearch(e.target.value)}
                placeholder="Search holdings by symbol, client, account, or term label..."
                className="pl-8 h-9 bg-[#0E1623] border-[#1E293B] text-white text-xs"
              />
            </div>
            <Select value={holdingLockFilter} onValueChange={(v) => setHoldingLockFilter(v as any)}>
              <SelectTrigger className="w-full sm:w-56 h-9 bg-[#0E1623] border-[#1E293B] text-white text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Holdings</SelectItem>
                <SelectItem value="early_release_requested">
                  Early Release Requested ({pendingHoldingReleaseCount})
                </SelectItem>
                <SelectItem value="with_term">With Fixed Term</SelectItem>
                <SelectItem value="no_term">No Fixed Term</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {!scopedUserId && adminInvestmentsQuery.isLoading ? (
            <div className="py-12 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" /> Loading holdings…
            </div>
          ) : filteredHoldings.length === 0 ? (
            <div className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-8 text-center text-xs text-slate-400">
              No client equity/ETF holdings match this filter.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredHoldings.map((h) => {
                const hasTerm = h.fixedTermMonths != null || h.fixedTermMaturityDate != null;
                const isEarlyRequested = h.earlyReleaseStatus === "requested";
                return (
                  <div
                    key={h.id}
                    data-testid={`admin-holding-lock-row-${h.id}`}
                    className="rounded-xl border border-[#1E293B] bg-[#0E1623] px-4 py-3 space-y-2.5"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-white">{h.symbol}</span>
                          <span className="font-mono text-xs text-slate-300 tabular-nums">
                            {Number(h.shares).toLocaleString("en-US", { maximumFractionDigits: 4 })} sh
                          </span>
                          <HoldingFixedTermBadge holding={h} />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400">
                          {!scopedUserId && h.userId && (
                            <span>
                              Client:{" "}
                              <button
                                type="button"
                                onClick={() => onOpenClient?.(h.userId!)}
                                className="text-slate-200 hover:text-emerald-300 underline underline-offset-2"
                              >
                                {h.userName || `User #${h.userId}`}
                              </button>
                              {h.userClientRef && <span className="font-mono text-emerald-300 ml-1">[{h.userClientRef}]</span>}
                            </span>
                          )}
                          {h.accountLabel && <span>Acct: {h.accountLabel}</span>}
                          {h.fixedTermLabel && <span className="text-slate-300">{h.fixedTermLabel}</span>}
                          {h.fixedTermApy && <span className="font-mono text-emerald-300">{Number(h.fixedTermApy).toFixed(2)}% APY</span>}
                        </div>
                        {h.fixedTermAdminNotes && (
                          <p className="text-[11px] text-slate-400 italic">Note: {h.fixedTermAdminNotes}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isEarlyRequested && (
                          <>
                            <Button
                              size="sm"
                              onClick={() => setEarlyDecisionTarget({ holding: h, decision: "approve_unlock" })}
                              data-testid={`button-admin-approve-holding-release-${h.id}`}
                              className="h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white gap-1"
                            >
                              <CheckCircle2 className="w-3 h-3" /> Approve &amp; Unlock
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setEarlyDecisionTarget({ holding: h, decision: "decline" })}
                              data-testid={`button-admin-decline-holding-release-${h.id}`}
                              className="h-8 text-xs border-amber-500/40 text-amber-300 hover:bg-amber-500/10 gap-1"
                            >
                              <XCircle className="w-3 h-3" /> Decline
                            </Button>
                          </>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingHoldingTerm(h)}
                          data-testid={`button-admin-holding-fixed-term-${h.id}`}
                          className="h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800 gap-1.5"
                        >
                          <Edit3 className="w-3 h-3" />
                          {hasTerm ? "Edit Term" : "Attach Term"}
                        </Button>
                      </div>
                    </div>

                    {isEarlyRequested && h.earlyReleaseReason && (
                      <div className="rounded-md border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
                        <span className="font-semibold">Client Early Release Request: </span>
                        {h.earlyReleaseReason}
                        {h.earlyReleaseRequestedAt && (
                          <span className="ml-2 text-[11px] text-amber-300/75 font-mono">
                            ({new Date(h.earlyReleaseRequestedAt).toISOString().slice(0, 10)})
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* ── PRODUCTS CATALOG TAB ──────────────────────────────────────────── */}
        {!scopedUserId && (
          <TabsContent value="products" className="space-y-3 mt-0">
            {productsQuery.isLoading ? (
              <div className="py-12 text-center text-slate-400 text-xs">Loading offerings…</div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {products.map((prod) => (
                  <div
                    key={prod.id}
                    data-testid={`admin-fixed-term-product-${prod.id}`}
                    className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <StatusLabel tone={prod.isActive ? "emerald" : "neutral"}>
                              {prod.isActive ? "Active" : "Paused"}
                            </StatusLabel>
                            <span className="text-[11px] font-mono text-slate-400">
                              {formatTermDurationLabel(prod.termMonths)}
                            </span>
                            <span className="text-[11px] text-slate-400">{FIXED_TERM_CATEGORY_LABELS[prod.category]}</span>
                          </div>
                          <h3 className="text-sm font-semibold text-white mt-1">{prod.name}</h3>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="font-mono text-lg font-semibold text-emerald-300 tabular-nums">
                            {Number(prod.apyPercent).toFixed(2)}%
                          </span>
                          <p className="text-[10px] text-slate-400">APY</p>
                        </div>
                      </div>
                      <p className="text-xs text-slate-400">{prod.summary}</p>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-300 pt-1">
                        <span>Currency: {prod.currency}</span>
                        <span>Min: {prod.minAmount}</span>
                        <span>{prod.earlyWithdrawalAllowed ? `Early exit (${prod.earlyPenaltyPercent}% fee)` : "Hard lock"}</span>
                        <span>{prod.compounding}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#1E293B]">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                        <Switch
                          checked={prod.isActive}
                          onCheckedChange={async (checked) => {
                            await adminFetch(`/api/admin/fixed-terms/products/${prod.id}`, adminKey, {
                              method: "PATCH",
                              body: JSON.stringify({ isActive: checked }),
                            });
                            invalidate();
                          }}
                        />
                        <span>Visible to clients</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openEditProduct(prod)}
                          className="h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800 gap-1"
                        >
                          <Edit3 className="w-3 h-3" /> Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => deleteProductMutation.mutate(prod.id)}
                          disabled={deleteProductMutation.isPending}
                          className="h-8 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        )}

        {/* ── EARLY RELEASE CONTROLS TAB ───────────────────────────────────── */}
        <TabsContent value="early-release" className="space-y-4 mt-0">
          <AdminEarlyReleasePanel
            adminKey={adminKey}
            allUsers={allUsers}
            scopedUserId={scopedUserId}
            scopedAccounts={scopedAccounts}
            scopedInvestments={scopedInvestments}
            onOpenClient={onOpenClient}
            onMutationSuccess={invalidate}
          />
        </TabsContent>
      </Tabs>

      {/* ── DIALOG: Create / Edit Fixed-Term Product ──────────────────────── */}
      <Dialog open={!!productDialog} onOpenChange={(o) => !o && setProductDialog(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              {productDialog?.mode === "edit" ? "Edit Fixed-Term Product" : "Create Fixed-Term Offering (>= 7 Months)"}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Configure lock duration (7 months up to 100 years), yield rate, early exit policy, and legal agreement copy.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <div className="sm:col-span-2 space-y-1.5">
              <Label className="text-xs text-slate-300">Product Name</Label>
              <Input
                value={productForm.name}
                onChange={(e) => setProductForm((f) => ({ ...f, name: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Asset Class / Type</Label>
              <Select
                value={productForm.category}
                onValueChange={(v) => setProductForm((f) => ({ ...f, category: v as FixedTermCategory }))}
              >
                <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIXED_TERM_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {FIXED_TERM_CATEGORY_LABELS[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Term Length (Months &ge; 7)</Label>
              <Input
                type="number"
                min={MIN_FIXED_TERM_MONTHS}
                max={MAX_FIXED_TERM_MONTHS}
                value={productForm.termMonths}
                onChange={(e) => setProductForm((f) => ({ ...f, termMonths: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
              <div className="flex flex-wrap gap-1 pt-1">
                {TERM_PRESETS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setProductForm((f) => ({ ...f, termMonths: String(m) }))}
                    className="px-2 py-0.5 rounded border border-[#1E293B] bg-[#080D15] text-[10px] text-slate-300 hover:border-emerald-500/60"
                  >
                    {m < 12 ? `${m}M` : `${m / 12}Y`}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Fixed APY (%)</Label>
              <Input
                type="number"
                step="0.01"
                value={productForm.apyPercent}
                onChange={(e) => setProductForm((f) => ({ ...f, apyPercent: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Compounding</Label>
              <Select
                value={productForm.compounding}
                onValueChange={(v) => setProductForm((f) => ({ ...f, compounding: v as FixedTermCompounding }))}
              >
                <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIXED_TERM_COMPOUNDING_MODES.map((m) => (
                    <SelectItem key={m} value={m}>
                      {FIXED_TERM_COMPOUNDING_LABELS[m]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Currency Scope</Label>
              <Select
                value={productForm.currency}
                onValueChange={(v) => setProductForm((f) => ({ ...f, currency: v as FixedTermCurrencyOption }))}
              >
                <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIXED_TERM_CURRENCY_OPTIONS.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c === "MULTI" ? "MULTI (Any Account Currency)" : c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Risk Rating</Label>
              <Select
                value={productForm.riskRating}
                onValueChange={(v) => setProductForm((f) => ({ ...f, riskRating: v as FixedTermRiskRating }))}
              >
                <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIXED_TERM_RISK_RATINGS.map((r) => (
                    <SelectItem key={r} value={r}>
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Minimum Amount</Label>
              <Input
                type="number"
                step="0.01"
                value={productForm.minAmount}
                onChange={(e) => setProductForm((f) => ({ ...f, minAmount: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Maximum Amount (optional)</Label>
              <Input
                type="number"
                step="0.01"
                value={productForm.maxAmount}
                onChange={(e) => setProductForm((f) => ({ ...f, maxAmount: e.target.value }))}
                placeholder="No limit"
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Early Exit Penalty (%)</Label>
              <Input
                type="number"
                step="0.01"
                value={productForm.earlyPenaltyPercent}
                onChange={(e) => setProductForm((f) => ({ ...f, earlyPenaltyPercent: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Display Sort Order</Label>
              <Input
                type="number"
                value={productForm.sortOrder}
                onChange={(e) => setProductForm((f) => ({ ...f, sortOrder: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="sm:col-span-2 flex flex-wrap gap-5 py-1">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Switch
                  checked={productForm.earlyWithdrawalAllowed}
                  onCheckedChange={(v) => setProductForm((f) => ({ ...f, earlyWithdrawalAllowed: v }))}
                />
                <span>Allow Early Exit Requests</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Switch
                  checked={productForm.autoRenewAllowed}
                  onCheckedChange={(v) => setProductForm((f) => ({ ...f, autoRenewAllowed: v }))}
                />
                <span>Allow Auto-Renew</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Switch
                  checked={productForm.isActive}
                  onCheckedChange={(v) => setProductForm((f) => ({ ...f, isActive: v }))}
                />
                <span>Active in Catalog</span>
              </label>
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <Label className="text-xs text-slate-300">Summary Description</Label>
              <Textarea
                rows={2}
                value={productForm.summary}
                onChange={(e) => setProductForm((f) => ({ ...f, summary: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <Label className="text-xs text-slate-300">Custody Agreement Terms</Label>
              <Textarea
                rows={3}
                value={productForm.agreementText}
                onChange={(e) => setProductForm((f) => ({ ...f, agreementText: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setProductDialog(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              onClick={() => saveProductMutation.mutate()}
              disabled={saveProductMutation.isPending}
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {saveProductMutation.isPending ? "Saving…" : "Save Product"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── DIALOG: Admin Assign / Create Position ────────────────────────── */}
      <Dialog open={createPosOpen} onOpenChange={setCreatePosOpen}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Assign Fixed-Term Position</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Lock cash from a client account or place an institutional fixed-term allocation directly on their profile.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            {!scopedUserId && (
              <div className="sm:col-span-2 space-y-1.5">
                <Label className="text-xs text-slate-300">Client</Label>
                <Select
                  value={createPosForm.userId}
                  onValueChange={(v) => setCreatePosForm((f) => ({ ...f, userId: v, accountId: "" }))}
                >
                  <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                    <SelectValue placeholder="Select client" />
                  </SelectTrigger>
                  <SelectContent>
                    {allUsers.map((u: any) => (
                      <SelectItem key={u.id} value={String(u.id)}>
                        {u.name} {u.clientRef ? `[${u.clientRef}]` : ""} · {u.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Product Template</Label>
              <Select value={createPosForm.productId} onValueChange={applyTemplateToCreateForm}>
                <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="custom">Custom Mandate</SelectItem>
                  {products.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name} ({p.termMonths}M @ {p.apyPercent}%)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Linked Account (optional)</Label>
              <Select
                value={createPosForm.accountId || "none"}
                onValueChange={(v) => {
                  const chosen = createPosAccounts.find((a) => String(a.id) === v);
                  setCreatePosForm((f) => ({
                    ...f,
                    accountId: v === "none" ? "" : v,
                    currency: chosen ? accountCurrency(chosen, scopedUser) : f.currency,
                  }));
                }}
              >
                <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                  <SelectValue placeholder="Select account" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Standalone Custody (No linked account)</SelectItem>
                  {createPosAccounts.map((a) => (
                    <SelectItem key={a.id} value={String(a.id)}>
                      {accountLabel(a)} ({formatBalance(a.balance, accountCurrency(a, scopedUser))})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Contract Title</Label>
              <Input
                value={createPosForm.productName}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, productName: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Principal Amount ({createPosForm.currency})</Label>
              <Input
                type="text"
                inputMode="decimal"
                value={createPosForm.principalAmount}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, principalAmount: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Term Months (&ge; 7)</Label>
              <Input
                type="number"
                min={MIN_FIXED_TERM_MONTHS}
                max={MAX_FIXED_TERM_MONTHS}
                value={createPosForm.termMonths}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, termMonths: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Fixed APY (%)</Label>
              <Input
                type="number"
                step="0.01"
                value={createPosForm.apyPercent}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, apyPercent: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Start Date</Label>
              <Input
                type="date"
                value={createPosForm.startDate}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, startDate: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Custom Maturity Date (optional)</Label>
              <Input
                type="date"
                value={createPosForm.maturityDate}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, maturityDate: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Early Exit Penalty (%)</Label>
              <Input
                type="number"
                min={0}
                max={100}
                step="0.25"
                value={createPosForm.earlyPenaltyPercent}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, earlyPenaltyPercent: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="sm:col-span-2 flex flex-wrap gap-4 py-1">
              {createPosForm.accountId && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={createPosForm.debitAccount}
                    onCheckedChange={(v) => setCreatePosForm((f) => ({ ...f, debitAccount: Boolean(v) }))}
                  />
                  <span>Debit principal from linked account &amp; post ledger</span>
                </label>
              )}
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Checkbox
                  checked={createPosForm.earlyWithdrawalAllowed}
                  onCheckedChange={(v) => setCreatePosForm((f) => ({ ...f, earlyWithdrawalAllowed: Boolean(v) }))}
                />
                <span>Allow early exit request</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Checkbox
                  checked={createPosForm.lockedByAdmin}
                  onCheckedChange={(v) => setCreatePosForm((f) => ({ ...f, lockedByAdmin: Boolean(v) }))}
                />
                <span>Enforce Admin Hold</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Checkbox
                  checked={createPosForm.notifyClient}
                  onCheckedChange={(v) => setCreatePosForm((f) => ({ ...f, notifyClient: Boolean(v) }))}
                />
                <span>Notify client</span>
              </label>
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <Label className="text-xs text-slate-300">Admin Notes (visible in position details)</Label>
              <Textarea
                rows={2}
                value={createPosForm.adminNotes}
                onChange={(e) => setCreatePosForm((f) => ({ ...f, adminNotes: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setCreatePosOpen(false)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              onClick={() => createPosMutation.mutate()}
              disabled={createPosMutation.isPending}
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {createPosMutation.isPending ? "Creating…" : "Create Position"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── DIALOG: Admin Edit Existing Position ──────────────────────────── */}
      <Dialog open={!!editingPos} onOpenChange={(o) => !o && setEditingPos(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Edit Position FT-{editingPos?.id}</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Override lock term, maturity date, APY, principal, custom payout, status, early-exit penalty, or custodial hold.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Contract Title</Label>
              <Input
                value={editPosForm.productName}
                onChange={(e) => setEditPosForm((f) => ({ ...f, productName: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Status</Label>
              <Select
                value={editPosForm.status}
                onValueChange={(v) => setEditPosForm((f) => ({ ...f, status: v as FixedTermPositionStatus }))}
              >
                <SelectTrigger className="bg-[#080D15] border-[#1E293B] text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIXED_TERM_POSITION_STATUSES.map((st) => (
                    <SelectItem key={st} value={st}>
                      {FIXED_TERM_STATUS_LABELS[st]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Principal ({editPosForm.currency})</Label>
              <Input
                value={editPosForm.principalAmount}
                onChange={(e) => setEditPosForm((f) => ({ ...f, principalAmount: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Fixed APY (%)</Label>
              <Input
                type="number"
                step="0.01"
                value={editPosForm.apyPercent}
                onChange={(e) => setEditPosForm((f) => ({ ...f, apyPercent: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Term Months (&ge; 7)</Label>
              <Input
                type="number"
                min={MIN_FIXED_TERM_MONTHS}
                max={MAX_FIXED_TERM_MONTHS}
                value={editPosForm.termMonths}
                onChange={(e) => setEditPosForm((f) => ({ ...f, termMonths: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Maturity Date</Label>
              <Input
                type="date"
                value={editPosForm.maturityDate}
                onChange={(e) => setEditPosForm((f) => ({ ...f, maturityDate: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Early Exit Penalty (%)</Label>
              <Input
                type="number"
                step="0.01"
                value={editPosForm.earlyPenaltyPercent}
                onChange={(e) => setEditPosForm((f) => ({ ...f, earlyPenaltyPercent: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Custom Payout Override (optional)</Label>
              <Input
                value={editPosForm.payoutOverride}
                onChange={(e) => setEditPosForm((f) => ({ ...f, payoutOverride: e.target.value }))}
                placeholder="Auto-computed from APY"
                className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
              />
            </div>

            <div className="sm:col-span-2 flex flex-wrap gap-5 py-1">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Switch
                  checked={editPosForm.earlyWithdrawalAllowed}
                  onCheckedChange={(v) => setEditPosForm((f) => ({ ...f, earlyWithdrawalAllowed: v }))}
                />
                <span>Early Withdrawal Allowed</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Switch
                  checked={editPosForm.lockedByAdmin}
                  onCheckedChange={(v) => setEditPosForm((f) => ({ ...f, lockedByAdmin: v }))}
                />
                <span>Admin Custodial Hold</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Switch
                  checked={editPosForm.autoRenew}
                  onCheckedChange={(v) => setEditPosForm((f) => ({ ...f, autoRenew: v }))}
                />
                <span>Auto-Renew</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <Switch
                  checked={editPosForm.notifyClient}
                  onCheckedChange={(v) => setEditPosForm((f) => ({ ...f, notifyClient: v }))}
                />
                <span>Notify client</span>
              </label>
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <Label className="text-xs text-slate-300">Admin Notes</Label>
              <Textarea
                rows={2}
                value={editPosForm.adminNotes}
                onChange={(e) => setEditPosForm((f) => ({ ...f, adminNotes: e.target.value }))}
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditingPos(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              disabled={updatePosMutation.isPending}
              onClick={() => {
                if (!editingPos) return;
                updatePosMutation.mutate({
                  id: editingPos.id,
                  patch: {
                    productName: editPosForm.productName.trim(),
                    status: editPosForm.status,
                    principalAmount: editPosForm.principalAmount.trim(),
                    apyPercent: editPosForm.apyPercent,
                    termMonths: Number(editPosForm.termMonths),
                    maturityDate: editPosForm.maturityDate
                      ? new Date(`${editPosForm.maturityDate}T00:00:00Z`).toISOString()
                      : undefined,
                    earlyPenaltyPercent: editPosForm.earlyPenaltyPercent,
                    payoutOverride: editPosForm.payoutOverride.trim() || null,
                    earlyWithdrawalAllowed: editPosForm.earlyWithdrawalAllowed,
                    lockedByAdmin: editPosForm.lockedByAdmin,
                    autoRenew: editPosForm.autoRenew,
                    adminNotes: editPosForm.adminNotes.trim() || null,
                    notifyClient: editPosForm.notifyClient,
                  },
                });
              }}
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {updatePosMutation.isPending ? "Saving…" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── DIALOG: Release / Settle Funds ────────────────────────────────── */}
      <Dialog open={!!releasePos} onOpenChange={(o) => !o && setReleasePos(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Release Fixed-Term Funds (FT-{releasePos?.id})</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Credit principal and return back to a client cash account and post a completed ledger record.
            </DialogDescription>
          </DialogHeader>

          {releasePos && (
            <div className="space-y-3.5 text-xs">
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
                    <SelectItem value="maturity">
                      Maturity Payout ({formatBalance(releasePos.projectedMaturityValue ?? releasePos.principalAmount, releasePos.currency as BalanceCurrency)})
                    </SelectItem>
                    <SelectItem value="early_exit">
                      Early Exit ({formatBalance(releasePos.estimatedEarlyExitPayout ?? releasePos.principalAmount, releasePos.currency as BalanceCurrency)})
                    </SelectItem>
                    <SelectItem value="custom">Custom Release Amount</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {releaseForm.mode === "early_exit" && (
                <div className="space-y-2.5 rounded-lg border border-[#1E293B] bg-[#080D15] p-3">
                  <div className="space-y-1">
                    <Label className="text-xs text-slate-300">Early Exit Penalty Override (%)</Label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      step="0.25"
                      disabled={releaseForm.waivePenalty}
                      value={releaseForm.penaltyPercentOverride}
                      onChange={(e) => setReleaseForm((f) => ({ ...f, penaltyPercentOverride: e.target.value }))}
                      className="h-8 bg-[#0E1623] border-[#1E293B] text-white font-mono"
                    />
                  </div>
                  <div className="flex flex-wrap gap-4">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={releaseForm.waivePenalty}
                        onCheckedChange={(v) => setReleaseForm((f) => ({ ...f, waivePenalty: Boolean(v) }))}
                      />
                      <span>Waive exit penalty</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={releaseForm.forfeitAccruedYield}
                        onCheckedChange={(v) => setReleaseForm((f) => ({ ...f, forfeitAccruedYield: Boolean(v) }))}
                      />
                      <span>Forfeit accrued yield</span>
                    </label>
                  </div>
                  {releaseLivePreview && (
                    <div className="pt-1.5 border-t border-[#1E293B] flex flex-wrap justify-between gap-2 text-[11px] text-slate-400">
                      <span>
                        Penalty:{" "}
                        <strong className="text-amber-300 font-mono">
                          {releaseForm.waivePenalty
                            ? formatBalance("0.00", releasePos.currency as BalanceCurrency)
                            : formatBalance(releaseLivePreview.estimatedEarlyPenaltyAmount, releasePos.currency as BalanceCurrency)}
                        </strong>
                      </span>
                      <span>
                        Net Payout:{" "}
                        <strong className="text-emerald-300 font-mono">
                          {formatBalance(
                            releaseForm.waivePenalty
                              ? (
                                  Number(releasePos.principalAmount) +
                                  (releaseForm.forfeitAccruedYield ? 0 : Number(releaseLivePreview.accruedInterestToDate))
                                ).toFixed(2)
                              : releaseLivePreview.estimatedEarlyExitPayout,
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
                  <Label className="text-xs text-slate-300">Custom Credit Amount ({releasePos.currency})</Label>
                  <Input
                    value={releaseForm.customPayoutAmount}
                    onChange={(e) => setReleaseForm((f) => ({ ...f, customPayoutAmount: e.target.value }))}
                    className="bg-[#080D15] border-[#1E293B] text-white tabular-nums"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Destination Account</Label>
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
                        {accountLabel(a)} ({formatBalance(a.balance, accountCurrency(a, { displayCurrency: releasePos.currency as BalanceCurrency }))})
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
                  placeholder="Optional compliance/settlement note"
                  className="bg-[#080D15] border-[#1E293B] text-white"
                />
              </div>

              <div className="space-y-2">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={releaseForm.notifyClient}
                    onCheckedChange={(v) => setReleaseForm((f) => ({ ...f, notifyClient: Boolean(v) }))}
                  />
                  <span>Send client notification</span>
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
              onClick={() => releaseMutation.mutate()}
              disabled={!releaseForm.destinationAccountId || releaseMutation.isPending}
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {releaseMutation.isPending ? "Releasing…" : "Release & Credit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── DIALOG: Decline Early Exit ────────────────────────────────────── */}
      <Dialog open={!!rejectEarlyPos} onOpenChange={(o) => !o && setRejectEarlyPos(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Decline Early Exit (FT-{rejectEarlyPos?.id})</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <Label className="text-xs text-slate-300">Reason sent to client</Label>
            <Textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="bg-[#080D15] border-[#1E293B] text-white"
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRejectEarlyPos(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              onClick={() => rejectEarlyMutation.mutate()}
              disabled={rejectEarlyMutation.isPending}
              className="bg-amber-600 hover:bg-amber-500 text-white"
            >
              Confirm Decline
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── DIALOG: Delete Position ───────────────────────────────────────── */}
      <Dialog open={!!deletePosTarget} onOpenChange={(o) => !o && setDeletePosTarget(null)}>
        <DialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Delete Fixed-Term FT-{deletePosTarget?.id}?</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              {deletePosTarget?.productName}
            </DialogDescription>
          </DialogHeader>
          {deletePosTarget &&
            deletePosTarget.accountId &&
            ["active", "paused", "early_exit_requested", "matured"].includes(deletePosTarget.status) && (
              <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer py-1">
                <Checkbox checked={refundOnDelete} onCheckedChange={(v) => setRefundOnDelete(Boolean(v))} />
                <span>
                  Refund principal ({formatBalance(deletePosTarget.principalAmount, deletePosTarget.currency as BalanceCurrency)}) back to funding account
                </span>
              </label>
            )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeletePosTarget(null)} className="border-slate-700 text-slate-200">
              Cancel
            </Button>
            <Button
              onClick={() => deletePosMutation.mutate()}
              disabled={deletePosMutation.isPending}
              className="bg-rose-600 hover:bg-rose-500 text-white"
            >
              {deletePosMutation.isPending ? "Deleting…" : "Delete Position"}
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
        onSaved={invalidate}
      />

      <AdminHoldingEarlyReleaseDecisionDialog
        holding={earlyDecisionTarget?.holding ?? null}
        defaultDecision={earlyDecisionTarget?.decision ?? "approve_unlock"}
        open={Boolean(earlyDecisionTarget)}
        onOpenChange={(open) => {
          if (!open) setEarlyDecisionTarget(null);
        }}
        adminKey={adminKey}
        onSaved={invalidate}
      />
    </div>
  );
}

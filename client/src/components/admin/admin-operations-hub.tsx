import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminFetch, StatusLabel } from "./admin-status";
import type { AdminStaff } from "./admin-transactions";
import { BALANCE_CURRENCIES } from "@shared/balance-currency";
import {
  type DividendDistributionRecord,
  type DualApprovalRequestRecord,
  type PaperStatementFulfillmentRecord,
  type SchedulerJobRunRecord,
  type SensitiveActionKind,
  type TransactionDisputeRecord,
} from "@shared/wealth-automation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Coins,
  FileArchive,
  FolderCheck,
  Mail,
  Play,
  Printer,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  XCircle,
} from "lucide-react";

const SENSITIVE_ACTION_LABELS: Record<SensitiveActionKind, string> = {
  account_freeze: "Client Profile Freeze",
  account_unfreeze: "Client Profile Unfreeze",
  kyc_decision: "KYC Profile Status Override",
  currency_switch: "Client / Account Currency Switch",
  fixed_term_early_release: "Fixed-Term Early Release",
};

export function AdminOperationsHub({
  adminKey,
  allUsers,
  currentStaff,
}: {
  adminKey: string;
  allUsers: any[];
  currentStaff: AdminStaff | null;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const isAuditor = currentStaff?.role === "read_only_auditor";
  const canApproveDual = !currentStaff || currentStaff.role === "super_admin" || currentStaff.role === "compliance_approver";

  // ── 1. Dual Approvals State & Queries ──────────────────────────────────────
  const [daKind, setDaKind] = useState<SensitiveActionKind>("account_freeze");
  const [daTargetUserId, setDaTargetUserId] = useState<string>("");
  const [daSummary, setDaSummary] = useState("");
  const [daReason, setDaReason] = useState("");
  const [daCurrency, setDaCurrency] = useState("USD");
  const [daKycStatus, setDaKycStatus] = useState("verified");
  const [rejectingId, setRejectingId] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const dualApprovalsQuery = useQuery<DualApprovalRequestRecord[]>({
    queryKey: ["/api/admin/dual-approvals"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/dual-approvals", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const createDualApprovalMutation = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {};
      if (daKind === "account_freeze" || daKind === "account_unfreeze") {
        payload.reason = daReason.trim() || daSummary.trim();
      } else if (daKind === "kyc_decision") {
        payload.status = daKycStatus;
        payload.reviewNote = daReason.trim() || daSummary.trim();
      } else if (daKind === "currency_switch") {
        payload.currency = daCurrency;
      }
      const res = await adminFetch("/api/admin/dual-approvals", adminKey, {
        method: "POST",
        body: JSON.stringify({
          actionKind: daKind,
          targetUserId: Number(daTargetUserId),
          summary: daSummary.trim(),
          payload,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to submit dual-approval request");
      return data;
    },
    onSuccess: () => {
      setDaSummary("");
      setDaReason("");
      qc.invalidateQueries({ queryKey: ["/api/admin/dual-approvals"] });
      toast({ title: "Submitted for Second-Admin Approval", description: "Another compliance or super admin must review." });
    },
    onError: (err: any) => toast({ title: "Submission Failed", description: err.message, variant: "destructive" }),
  });

  const approveDualMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/dual-approvals/${id}/approve`, adminKey, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to approve request");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/dual-approvals"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Dual-Control Action Executed" });
    },
    onError: (err: any) => toast({ title: "Approval Blocked", description: err.message, variant: "destructive" }),
  });

  const rejectDualMutation = useMutation({
    mutationFn: async ({ id, reason }: { id: number; reason: string }) => {
      const res = await adminFetch(`/api/admin/dual-approvals/${id}/reject`, adminKey, {
        method: "POST",
        body: JSON.stringify({ rejectionReason: reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to reject request");
      return data;
    },
    onSuccess: () => {
      setRejectingId(null);
      setRejectReason("");
      qc.invalidateQueries({ queryKey: ["/api/admin/dual-approvals"] });
      toast({ title: "Dual-Control Request Rejected" });
    },
    onError: (err: any) => toast({ title: "Rejection Failed", description: err.message, variant: "destructive" }),
  });

  // ── 2. Disputes & Compliance ───────────────────────────────────────────────
  const [editingDisputeId, setEditingDisputeId] = useState<number | null>(null);
  const [disputeStatus, setDisputeStatus] = useState<"under_review" | "resolved" | "dismissed">("under_review");
  const [disputeNote, setDisputeNote] = useState("");

  const disputesQuery = useQuery<TransactionDisputeRecord[]>({
    queryKey: ["/api/admin/disputes"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/disputes", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const updateDisputeMutation = useMutation({
    mutationFn: async ({ id, status, resolutionNote }: { id: number; status: string; resolutionNote: string }) => {
      const res = await adminFetch(`/api/admin/disputes/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ status, resolutionNote }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update dispute");
      return data;
    },
    onSuccess: () => {
      setEditingDisputeId(null);
      setDisputeNote("");
      qc.invalidateQueries({ queryKey: ["/api/admin/disputes"] });
      toast({ title: "Dispute Updated", description: "Client has been notified of the compliance review status." });
    },
    onError: (err: any) => toast({ title: "Dispute Update Failed", description: err.message, variant: "destructive" }),
  });

  // ── 3. Dividends Distribution ──────────────────────────────────────────────
  const [divSymbol, setDivSymbol] = useState("AAPL");
  const [divPerShare, setDivPerShare] = useState("0.25");
  const [divMemo, setDivMemo] = useState("Quarterly Cash Dividend");
  const [divNotify, setDivNotify] = useState(true);

  const dividendsQuery = useQuery<DividendDistributionRecord[]>({
    queryKey: ["/api/admin/dividends"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/dividends", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const distributeDividendMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/dividends/distribute", adminKey, {
        method: "POST",
        body: JSON.stringify({
          symbol: divSymbol.trim().toUpperCase(),
          dividendPerShare: Number(divPerShare),
          memo: divMemo.trim() || undefined,
          notifyClients: divNotify,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to distribute dividend");
      return data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/dividends"] });
      toast({
        title: "Dividends Credited",
        description: `Credited ${data.holdersCredited ?? 0} holder(s) for ${data.symbol}.`,
      });
    },
    onError: (err: any) => toast({ title: "Dividend Distribution Failed", description: err.message, variant: "destructive" }),
  });

  // ── 4. Paper Statement Fulfillment Queue ───────────────────────────────────
  const paperQueueQuery = useQuery<PaperStatementFulfillmentRecord[]>({
    queryKey: ["/api/admin/paper-statements"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/paper-statements", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const updatePaperStatusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "queued" | "generated" | "mailed" }) => {
      const res = await adminFetch(`/api/admin/paper-statements/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update paper fulfillment status");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/paper-statements"] });
      toast({ title: "Fulfillment Status Updated" });
    },
    onError: (err: any) => toast({ title: "Update Failed", description: err.message, variant: "destructive" }),
  });

  // ── 5. Scheduler Jobs & Web Push Test ──────────────────────────────────────
  const [pushUserId, setPushUserId] = useState<string>("");
  const [pushTitle, setPushTitle] = useState("Veritas Wealth Custody Alert");
  const [pushBody, setPushBody] = useState("Automated security & statement delivery channel verification.");

  const jobRunsQuery = useQuery<SchedulerJobRunRecord[]>({
    queryKey: ["/api/admin/jobs/runs"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/jobs/runs", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const triggerJobMutation = useMutation({
    mutationFn: async (jobName: "standing_orders" | "limit_orders" | "fixed_term_lifecycle") => {
      const res = await adminFetch(`/api/admin/jobs/${jobName}/run`, adminKey, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to trigger automation job");
      return data as SchedulerJobRunRecord;
    },
    onSuccess: (run) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/jobs/runs"] });
      toast({ title: `Job Executed: ${run.jobName}`, description: `${run.itemsProcessed} item(s) processed — ${run.summary}` });
    },
    onError: (err: any) => toast({ title: "Job Run Failed", description: err.message, variant: "destructive" }),
  });

  const sendPushTestMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/push/test", adminKey, {
        method: "POST",
        body: JSON.stringify({
          userId: Number(pushUserId),
          title: pushTitle.trim(),
          body: pushBody.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Push test failed");
      return data;
    },
    onSuccess: (data) => {
      toast({
        title: "Web Push Dispatched",
        description: `Sent: ${data.sent ?? 0}, Failed/Expired: ${data.failed ?? 0}`,
      });
    },
    onError: (err: any) => toast({ title: "Push Delivery Error", description: err.message, variant: "destructive" }),
  });

  // ── 6. Client Vault & Beneficiaries ────────────────────────────────────────
  const [vaultUserId, setVaultUserId] = useState<string>("");
  const [docTitle, setDocTitle] = useState("");
  const [docCategory, setDocCategory] = useState<"statement" | "tax_letter" | "wire_receipt" | "advisory" | "compliance">("advisory");
  const [docPeriod, setDocPeriod] = useState("2026-Q4");
  const [docSummary, setDocSummary] = useState("");

  const wealthProfileQuery = useQuery<{
    beneficiaries: any[];
    authorizedViewers: any[];
    documents: any[];
  }>({
    queryKey: ["/api/admin/users", vaultUserId, "wealth-profile"],
    enabled: Boolean(vaultUserId),
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/users/${vaultUserId}/wealth-profile`, adminKey);
      if (!res.ok) return { beneficiaries: [], authorizedViewers: [], documents: [] };
      return res.json();
    },
  });

  const verifyBeneficiaryMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/beneficiaries/${id}/verify`, adminKey, { method: "PATCH" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to verify beneficiary");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/users", vaultUserId, "wealth-profile"] });
      toast({ title: "Beneficiary Verified" });
    },
    onError: (err: any) => toast({ title: "Verification Failed", description: err.message, variant: "destructive" }),
  });

  const uploadAdminDocumentMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/documents", adminKey, {
        method: "POST",
        body: JSON.stringify({
          userId: Number(vaultUserId),
          title: docTitle.trim(),
          category: docCategory,
          periodLabel: docPeriod.trim() || null,
          summary: docSummary.trim() || null,
          documentPayload: { publishedByDesk: true, issuedAt: new Date().toISOString() },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to publish document");
      return data;
    },
    onSuccess: () => {
      setDocTitle("");
      setDocSummary("");
      qc.invalidateQueries({ queryKey: ["/api/admin/users", vaultUserId, "wealth-profile"] });
      toast({ title: "Document Published to Client Vault" });
    },
    onError: (err: any) => toast({ title: "Upload Failed", description: err.message, variant: "destructive" }),
  });

  const deleteAdminDocumentMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/documents/${id}`, adminKey, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to remove document");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/users", vaultUserId, "wealth-profile"] });
      toast({ title: "Document Removed" });
    },
  });

  const dualPendingCount = (dualApprovalsQuery.data ?? []).filter((r) => r.status === "pending_second_admin").length;
  const openDisputesCount = (disputesQuery.data ?? []).filter((d) => d.status === "open" || d.status === "under_review").length;
  const queuedPaperCount = (paperQueueQuery.data ?? []).filter((p) => p.status === "queued").length;

  return (
    <div className="space-y-6" data-testid="admin-operations-hub">
      <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-white">Compliance, Automation &amp; Fulfillment Hub</h2>
          <p className="text-xs text-slate-400 mt-1">
            Dual-control maker-checker approvals, transaction disputes, dividend distributions, paper statements, job scheduler, and client estate vault.
          </p>
        </div>
        {isAuditor && <StatusLabel tone="amber">Read-Only Auditor Mode</StatusLabel>}
      </section>

      <Tabs defaultValue="dual-approvals" className="space-y-4">
        <TabsList className="w-full bg-[#0E1623] border border-[#1E293B] p-1 h-auto flex items-center justify-start gap-1 overflow-x-auto">
          <TabsTrigger value="dual-approvals" className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white">
            <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
            Dual Approvals {dualPendingCount > 0 ? `(${dualPendingCount})` : ""}
          </TabsTrigger>
          <TabsTrigger value="disputes" className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white">
            <AlertTriangle className="w-3.5 h-3.5 mr-1.5" />
            Disputes {openDisputesCount > 0 ? `(${openDisputesCount})` : ""}
          </TabsTrigger>
          <TabsTrigger value="dividends" className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white">
            <Coins className="w-3.5 h-3.5 mr-1.5" />
            Dividends
          </TabsTrigger>
          <TabsTrigger value="paper-statements" className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white">
            <Printer className="w-3.5 h-3.5 mr-1.5" />
            Paper Mail Queue {queuedPaperCount > 0 ? `(${queuedPaperCount})` : ""}
          </TabsTrigger>
          <TabsTrigger value="jobs-push" className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white">
            <Clock className="w-3.5 h-3.5 mr-1.5" />
            Automation &amp; Push
          </TabsTrigger>
          <TabsTrigger value="client-vault" className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white">
            <FolderCheck className="w-3.5 h-3.5 mr-1.5" />
            Client Vault &amp; Estate
          </TabsTrigger>
        </TabsList>

        {/* ── TAB 1: DUAL-ADMIN APPROVALS ───────────────────────────────────── */}
        <TabsContent value="dual-approvals" className="space-y-5 m-0">
          {!isAuditor && (
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">Initiate Sensitive Dual-Control Request</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Creates a maker request that requires a second Compliance Approver or Super Admin to sign off before execution.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Sensitive Action</label>
                  <select
                    value={daKind}
                    onChange={(e) => setDaKind(e.target.value as SensitiveActionKind)}
                    className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-white"
                  >
                    {(Object.keys(SENSITIVE_ACTION_LABELS) as SensitiveActionKind[]).map((k) => (
                      <option key={k} value={k}>
                        {SENSITIVE_ACTION_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Target Client</label>
                  <select
                    value={daTargetUserId}
                    onChange={(e) => setDaTargetUserId(e.target.value)}
                    className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-white"
                  >
                    <option value="">Select client…</option>
                    {allUsers.map((u) => (
                      <option key={u.id} value={String(u.id)}>
                        {u.name} ({u.clientRef || `#${u.id}`})
                      </option>
                    ))}
                  </select>
                </div>
                {daKind === "currency_switch" ? (
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Target Display Currency</label>
                    <select
                      value={daCurrency}
                      onChange={(e) => setDaCurrency(e.target.value)}
                      className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-white"
                    >
                      {BALANCE_CURRENCIES.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                ) : daKind === "kyc_decision" ? (
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Target KYC Status</label>
                    <select
                      value={daKycStatus}
                      onChange={(e) => setDaKycStatus(e.target.value)}
                      className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-white"
                    >
                      <option value="verified">Verified</option>
                      <option value="action_required">Action Required</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Compliance Reason</label>
                    <Input
                      value={daReason}
                      onChange={(e) => setDaReason(e.target.value)}
                      placeholder="Audit note / compliance case ref"
                      className="h-9 bg-slate-900 border-slate-700 text-white"
                    />
                  </div>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-3">
                <Input
                  value={daSummary}
                  onChange={(e) => setDaSummary(e.target.value)}
                  placeholder="Summary for checker review (min 5 characters)…"
                  className="h-9 bg-slate-900 border-slate-700 text-white text-xs flex-1"
                />
                <Button
                  size="sm"
                  disabled={!daTargetUserId || daSummary.trim().length < 5 || createDualApprovalMutation.isPending}
                  onClick={() => createDualApprovalMutation.mutate()}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs shrink-0"
                >
                  {createDualApprovalMutation.isPending ? "Submitting…" : "Queue for Second Admin"}
                </Button>
              </div>
            </section>
          )}

          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Dual-Control Request Queue</h3>
              <Button size="sm" variant="ghost" onClick={() => dualApprovalsQuery.refetch()} className="text-xs text-slate-400">
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
              </Button>
            </div>
            <div className="divide-y divide-slate-800/80">
              {(dualApprovalsQuery.data ?? []).length === 0 ? (
                <p className="p-6 text-xs text-slate-400">No dual-control approval requests queued.</p>
              ) : (
                (dualApprovalsQuery.data ?? []).map((item) => {
                  const isSameMaker = Boolean(currentStaff?.id && item.requestedByStaffId && currentStaff.id === item.requestedByStaffId);
                  return (
                    <div key={item.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-mono text-emerald-300">DA-{item.id}</span>
                          <span className="text-sm font-semibold text-white">{SENSITIVE_ACTION_LABELS[item.actionKind] ?? item.actionKind}</span>
                          <StatusLabel
                            tone={item.status === "approved" ? "emerald" : item.status === "rejected" ? "red" : "amber"}
                          >
                            {item.status.replace(/_/g, " ")}
                          </StatusLabel>
                        </div>
                        <p className="text-xs text-slate-300">
                          Client: <span className="font-medium text-white">{item.targetUserName || `User #${item.targetUserId}`}</span>
                          {item.targetClientRef ? ` (${item.targetClientRef})` : ""} · {item.summary}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Maker: {item.requestedByStaffName} · {new Date(item.createdAt).toLocaleString()}
                          {item.reviewedByStaffName && ` · Checker: ${item.reviewedByStaffName}`}
                        </p>
                        {item.rejectionReason && (
                          <p className="text-[11px] text-rose-300">Rejection reason: {item.rejectionReason}</p>
                        )}
                      </div>

                      {item.status === "pending_second_admin" && (
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                          {rejectingId === item.id ? (
                            <div className="flex items-center gap-2">
                              <Input
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder="Rejection reason…"
                                className="h-8 w-48 bg-slate-900 border-slate-700 text-xs text-white"
                              />
                              <Button
                                size="sm"
                                disabled={rejectReason.trim().length < 3 || rejectDualMutation.isPending}
                                onClick={() => rejectDualMutation.mutate({ id: item.id, reason: rejectReason.trim() })}
                                className="h-8 bg-rose-600 hover:bg-rose-500 text-white text-xs"
                              >
                                Confirm
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setRejectingId(null)} className="h-8 text-xs text-slate-400">
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <>
                              {isSameMaker ? (
                                <span className="text-[11px] text-amber-300 px-2 py-1 rounded border border-amber-500/30 bg-amber-500/10">
                                  Awaiting different second admin
                                </span>
                              ) : !canApproveDual ? (
                                <span className="text-[11px] text-slate-400">Requires Compliance Approver / Super Admin</span>
                              ) : (
                                <>
                                  <Button
                                    size="sm"
                                    disabled={approveDualMutation.isPending}
                                    onClick={() => approveDualMutation.mutate(item.id)}
                                    className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5 mr-1" /> Approve &amp; Execute
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => { setRejectingId(item.id); setRejectReason(""); }}
                                    className="h-8 border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs"
                                  >
                                    <XCircle className="w-3.5 h-3.5 mr-1" /> Reject
                                  </Button>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </TabsContent>

        {/* ── TAB 2: DISPUTES & COMPLIANCE ──────────────────────────────────── */}
        <TabsContent value="disputes" className="m-0">
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Client Transaction Disputes &amp; Flags</h3>
                <p className="text-xs text-slate-400 mt-0.5">Review client-flagged transactions and send resolution updates.</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => disputesQuery.refetch()} className="text-xs text-slate-400">
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
              </Button>
            </div>
            <div className="divide-y divide-slate-800/80">
              {(disputesQuery.data ?? []).length === 0 ? (
                <p className="p-6 text-xs text-slate-400">No transaction disputes filed.</p>
              ) : (
                (disputesQuery.data ?? []).map((d) => (
                  <div key={d.id} className="p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-emerald-300">TXN-{d.transactionId}</span>
                          <span className="text-sm font-medium text-white">
                            {d.userName || `Client #${d.userId}`} {d.userClientRef ? `(${d.userClientRef})` : ""}
                          </span>
                          <StatusLabel
                            tone={d.status === "resolved" ? "emerald" : d.status === "dismissed" ? "neutral" : "amber"}
                          >
                            {d.status.replace(/_/g, " ")}
                          </StatusLabel>
                        </div>
                        <p className="text-xs text-slate-300">
                          Category: <span className="font-mono text-amber-300">{d.category.replace(/_/g, " ")}</span>
                          {d.transactionAmount ? ` · Amount: ${d.transactionAmount}` : ""}
                          {d.transactionDescription ? ` · ${d.transactionDescription}` : ""}
                        </p>
                        <p className="text-xs text-slate-200 bg-[#080D15] border border-slate-800 rounded px-2.5 py-1.5">
                          Client Statement: &ldquo;{d.reason}&rdquo;
                        </p>
                        {d.resolutionNote && (
                          <p className="text-[11px] text-emerald-300">
                            Compliance Resolution ({d.reviewedByStaffName || "Desk"}): {d.resolutionNote}
                          </p>
                        )}
                      </div>
                      {!isAuditor && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditingDisputeId(editingDisputeId === d.id ? null : d.id);
                            setDisputeStatus(d.status === "resolved" ? "resolved" : d.status === "dismissed" ? "dismissed" : "under_review");
                            setDisputeNote(d.resolutionNote || "");
                          }}
                          className="h-8 border-slate-700 text-xs text-slate-200 shrink-0"
                        >
                          {editingDisputeId === d.id ? "Close Review" : "Review / Resolve"}
                        </Button>
                      )}
                    </div>

                    {editingDisputeId === d.id && (
                      <div className="rounded-md border border-slate-700 bg-[#080D15] p-3 space-y-2.5 text-xs">
                        <div className="grid sm:grid-cols-3 gap-2.5">
                          <select
                            value={disputeStatus}
                            onChange={(e) => setDisputeStatus(e.target.value as any)}
                            className="h-8 rounded border border-slate-700 bg-slate-900 px-2 text-white"
                          >
                            <option value="under_review">Under Compliance Review</option>
                            <option value="resolved">Resolved</option>
                            <option value="dismissed">Dismissed</option>
                          </select>
                          <Input
                            value={disputeNote}
                            onChange={(e) => setDisputeNote(e.target.value)}
                            placeholder="Resolution note sent to client (min 3 chars)…"
                            className="sm:col-span-2 h-8 bg-slate-900 border-slate-700 text-white"
                          />
                        </div>
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            disabled={disputeNote.trim().length < 3 || updateDisputeMutation.isPending}
                            onClick={() =>
                              updateDisputeMutation.mutate({
                                id: d.id,
                                status: disputeStatus,
                                resolutionNote: disputeNote.trim(),
                              })
                            }
                            className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                          >
                            {updateDisputeMutation.isPending ? "Saving…" : "Save & Notify Client"}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        </TabsContent>

        {/* ── TAB 3: DIVIDENDS DISTRIBUTION ─────────────────────────────────── */}
        <TabsContent value="dividends" className="space-y-5 m-0">
          {!isAuditor && (
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-4 sm:p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-white">Post Equity / ETF Dividend Distribution</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Automatically credits every client holding shares in the ticker based on share count and posts completed cash ledger transactions.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Ticker Symbol</label>
                  <Input value={divSymbol} onChange={(e) => setDivSymbol(e.target.value)} className="h-9 bg-slate-900 border-slate-700 text-white font-mono uppercase" />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Dividend / Share</label>
                  <Input value={divPerShare} onChange={(e) => setDivPerShare(e.target.value)} inputMode="decimal" className="h-9 bg-slate-900 border-slate-700 text-white font-mono" />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-slate-300 font-medium">Distribution Memo</label>
                  <Input value={divMemo} onChange={(e) => setDivMemo(e.target.value)} className="h-9 bg-slate-900 border-slate-700 text-white" />
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={divNotify} onChange={(e) => setDivNotify(e.target.checked)} />
                  <span>Send portal inbox &amp; email dividend credit notice to all credited holders</span>
                </label>
                <Button
                  size="sm"
                  disabled={!divSymbol.trim() || !(Number(divPerShare) > 0) || distributeDividendMutation.isPending}
                  onClick={() => distributeDividendMutation.mutate()}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                >
                  {distributeDividendMutation.isPending ? "Distributing…" : "Distribute Cash Dividends"}
                </Button>
              </div>
            </section>
          )}

          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Dividend Distribution Log</h3>
              <Button size="sm" variant="ghost" onClick={() => dividendsQuery.refetch()} className="text-xs text-slate-400">
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
              </Button>
            </div>
            <div className="divide-y divide-slate-800/80">
              {(dividendsQuery.data ?? []).length === 0 ? (
                <p className="p-6 text-xs text-slate-400">No dividend distributions recorded yet.</p>
              ) : (
                (dividendsQuery.data ?? []).map((div) => (
                  <div key={div.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <p className="font-medium text-white">
                        <span className="font-mono text-emerald-300 mr-2">{div.symbol}</span>
                        {div.dividendPerShare}/share · {div.holdersCredited} holder(s) · Total {div.totalAmountCredited}
                      </p>
                      <p className="text-slate-400 mt-0.5">
                        {div.memo || "Dividend payout"} · Posted by {div.createdByStaffName || "Admin"} on {new Date(div.createdAt).toLocaleString()}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </TabsContent>

        {/* ── TAB 4: PAPER STATEMENT QUEUE ──────────────────────────────────── */}
        <TabsContent value="paper-statements" className="m-0">
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Physical Mail Statement Fulfillment Queue</h3>
                <p className="text-xs text-slate-400 mt-0.5">Clients opting for Electronic &amp; Paper Mail delivery or requesting physical printouts.</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => paperQueueQuery.refetch()} className="text-xs text-slate-400">
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
              </Button>
            </div>
            <div className="divide-y divide-slate-800/80">
              {(paperQueueQuery.data ?? []).length === 0 ? (
                <p className="p-6 text-xs text-slate-400">Paper statement fulfillment queue is empty.</p>
              ) : (
                (paperQueueQuery.data ?? []).map((p) => (
                  <div key={p.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-white">{p.userName || `Client #${p.userId}`}</span>
                        <span className="font-mono text-slate-400">Period {p.periodLabel}</span>
                        <StatusLabel tone={p.status === "mailed" ? "emerald" : p.status === "generated" ? "sky" : "amber"}>
                          {p.status}
                        </StatusLabel>
                      </div>
                      <p className="text-slate-400">
                        Mailing Address: {p.mailingAddressSummary || "Use KYC Residential Address"}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Requested {new Date(p.createdAt).toLocaleString()}
                        {p.fulfilledAt ? ` · Mailed ${new Date(p.fulfilledAt).toLocaleString()}` : ""}
                      </p>
                    </div>
                    {!isAuditor && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {(["queued", "generated", "mailed"] as const).map((st) => (
                          <Button
                            key={st}
                            size="sm"
                            variant={p.status === st ? "default" : "outline"}
                            disabled={updatePaperStatusMutation.isPending}
                            onClick={() => updatePaperStatusMutation.mutate({ id: p.id, status: st })}
                            className={`h-7 text-[11px] capitalize ${
                              p.status === st ? "bg-emerald-600 text-white" : "border-slate-700 text-slate-300"
                            }`}
                          >
                            {st}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        </TabsContent>

        {/* ── TAB 5: AUTOMATION JOBS & WEB PUSH ─────────────────────────────── */}
        <TabsContent value="jobs-push" className="space-y-5 m-0">
          {!isAuditor && (
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-4 sm:p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white">Manual Scheduler Triggers</h3>
                <p className="text-xs text-slate-400">
                  Run automated banking engines on demand and record execution telemetry.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={triggerJobMutation.isPending}
                    onClick={() => triggerJobMutation.mutate("standing_orders")}
                    className="border-slate-700 text-slate-200 hover:bg-slate-800 text-xs"
                  >
                    <Play className="w-3.5 h-3.5 mr-1.5 text-emerald-400" /> Run Standing Orders
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={triggerJobMutation.isPending}
                    onClick={() => triggerJobMutation.mutate("limit_orders")}
                    className="border-slate-700 text-slate-200 hover:bg-slate-800 text-xs"
                  >
                    <Play className="w-3.5 h-3.5 mr-1.5 text-sky-400" /> Match Limit/Stop Orders
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={triggerJobMutation.isPending}
                    onClick={() => triggerJobMutation.mutate("fixed_term_lifecycle")}
                    className="border-slate-700 text-slate-200 hover:bg-slate-800 text-xs"
                  >
                    <Play className="w-3.5 h-3.5 mr-1.5 text-amber-400" /> Process Fixed-Term Lifecycle
                  </Button>
                </div>
              </section>

              <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-4 sm:p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white flex items-center gap-1.5">
                  <Bell className="w-4 h-4 text-emerald-400" /> Test Client Web Push Delivery
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <select
                    value={pushUserId}
                    onChange={(e) => setPushUserId(e.target.value)}
                    className="h-8 rounded border border-slate-700 bg-slate-900 px-2 text-white"
                  >
                    <option value="">Select target client…</option>
                    {allUsers.map((u) => (
                      <option key={u.id} value={String(u.id)}>
                        {u.name} ({u.clientRef || `#${u.id}`})
                      </option>
                    ))}
                  </select>
                  <Input
                    value={pushTitle}
                    onChange={(e) => setPushTitle(e.target.value)}
                    placeholder="Notification title"
                    className="h-8 bg-slate-900 border-slate-700 text-white"
                  />
                </div>
                <div className="flex gap-2">
                  <Input
                    value={pushBody}
                    onChange={(e) => setPushBody(e.target.value)}
                    placeholder="Push body message"
                    className="h-8 bg-slate-900 border-slate-700 text-white text-xs flex-1"
                  />
                  <Button
                    size="sm"
                    disabled={!pushUserId || sendPushTestMutation.isPending}
                    onClick={() => sendPushTestMutation.mutate()}
                    className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs shrink-0"
                  >
                    Send Test Push
                  </Button>
                </div>
              </section>
            </div>
          )}

          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Scheduler Job Execution History</h3>
              <Button size="sm" variant="ghost" onClick={() => jobRunsQuery.refetch()} className="text-xs text-slate-400">
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
              </Button>
            </div>
            <div className="divide-y divide-slate-800/80">
              {(jobRunsQuery.data ?? []).length === 0 ? (
                <p className="p-6 text-xs text-slate-400">No job runs recorded yet.</p>
              ) : (
                (jobRunsQuery.data ?? []).map((run) => (
                  <div key={run.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-medium text-white">{run.jobName}</span>
                        <StatusLabel tone={run.status === "completed" ? "emerald" : run.status === "failed" ? "red" : "neutral"}>
                          {run.status}
                        </StatusLabel>
                        <span className="text-slate-400">{run.triggerSource.replace(/_/g, " ")}</span>
                      </div>
                      <p className="text-slate-300 mt-0.5">{run.summary}</p>
                      {run.errorMessage && <p className="text-rose-300 mt-0.5">{run.errorMessage}</p>}
                    </div>
                    <div className="text-right text-slate-400 shrink-0 font-mono">
                      <div>{run.itemsProcessed} processed</div>
                      <div className="text-[11px]">{new Date(run.startedAt).toLocaleString()}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </TabsContent>

        {/* ── TAB 6: CLIENT VAULT, BENEFICIARIES & VIEWERS ──────────────────── */}
        <TabsContent value="client-vault" className="space-y-5 m-0">
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white">Client Document Vault &amp; Estate Nominations</h3>
              <p className="text-xs text-slate-400 mt-0.5">Verify TOD/POD beneficiaries, inspect authorized viewers, and publish advisory vault documents.</p>
            </div>
            <select
              value={vaultUserId}
              onChange={(e) => setVaultUserId(e.target.value)}
              className="h-9 w-full sm:w-72 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
            >
              <option value="">Select client profile…</option>
              {allUsers.map((u) => (
                <option key={u.id} value={String(u.id)}>
                  {u.name} ({u.clientRef || `#${u.id}`})
                </option>
              ))}
            </select>
          </section>

          {vaultUserId && (
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-emerald-400" />
                  <h4 className="text-sm font-semibold text-white">TOD/POD Beneficiaries &amp; Authorized Viewers</h4>
                </div>
                <div className="p-4 space-y-4 text-xs">
                  <div className="space-y-2">
                    <p className="text-slate-400 font-medium uppercase tracking-wider text-[11px]">Beneficiaries</p>
                    {(wealthProfileQuery.data?.beneficiaries ?? []).length === 0 ? (
                      <p className="text-slate-500">No beneficiaries designated.</p>
                    ) : (
                      (wealthProfileQuery.data?.beneficiaries ?? []).map((b: any) => (
                        <div key={b.id} className="rounded border border-slate-800 bg-[#080D15] p-2.5 flex items-center justify-between gap-2">
                          <div>
                            <p className="text-white font-medium">
                              {b.fullName} ({b.relationship}) · {b.allocationPercent}% {b.designation}
                            </p>
                            <p className="text-slate-400 text-[11px]">{b.email || "No email"} · {b.verificationStatus}</p>
                          </div>
                          {b.verificationStatus !== "verified" && !isAuditor ? (
                            <Button
                              size="sm"
                              onClick={() => verifyBeneficiaryMutation.mutate(b.id)}
                              className="h-7 bg-emerald-600 hover:bg-emerald-500 text-white text-[11px]"
                            >
                              Verify
                            </Button>
                          ) : (
                            <StatusLabel tone="emerald">{b.verificationStatus}</StatusLabel>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-800">
                    <p className="text-slate-400 font-medium uppercase tracking-wider text-[11px]">Authorized Viewers (CPAs / Advisors)</p>
                    {(wealthProfileQuery.data?.authorizedViewers ?? []).length === 0 ? (
                      <p className="text-slate-500">No authorized viewers listed.</p>
                    ) : (
                      (wealthProfileQuery.data?.authorizedViewers ?? []).map((v: any) => (
                        <div key={v.id} className="rounded border border-slate-800 bg-[#080D15] p-2.5 flex items-center justify-between gap-2">
                          <div>
                            <p className="text-white font-medium">{v.fullName} ({v.relationship})</p>
                            <p className="text-slate-400 text-[11px]">{v.email} · {v.accessScope.replace(/_/g, " ")}</p>
                          </div>
                          <StatusLabel tone="emerald">{v.status}</StatusLabel>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </section>

              <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2">
                  <FileArchive className="w-4 h-4 text-sky-400" />
                  <h4 className="text-sm font-semibold text-white">Client Document Vault</h4>
                </div>
                <div className="p-4 space-y-4 text-xs">
                  {!isAuditor && (
                    <div className="rounded border border-slate-800 bg-[#080D15] p-3 space-y-2.5">
                      <p className="font-medium text-slate-200">Publish Advisory / Custody Document</p>
                      <div className="grid sm:grid-cols-2 gap-2">
                        <Input
                          value={docTitle}
                          onChange={(e) => setDocTitle(e.target.value)}
                          placeholder="Document title"
                          className="h-8 bg-slate-900 border-slate-700 text-white"
                        />
                        <select
                          value={docCategory}
                          onChange={(e) => setDocCategory(e.target.value as any)}
                          className="h-8 rounded border border-slate-700 bg-slate-900 px-2 text-white"
                        >
                          <option value="advisory">Advisory Letter</option>
                          <option value="statement">Account Statement</option>
                          <option value="tax_letter">Tax Slip / Letter</option>
                          <option value="wire_receipt">Wire Confirmation</option>
                          <option value="compliance">Compliance Notice</option>
                        </select>
                      </div>
                      <div className="grid sm:grid-cols-3 gap-2">
                        <Input
                          value={docPeriod}
                          onChange={(e) => setDocPeriod(e.target.value)}
                          placeholder="Period (e.g. 2026-Q4)"
                          className="h-8 bg-slate-900 border-slate-700 text-white"
                        />
                        <Input
                          value={docSummary}
                          onChange={(e) => setDocSummary(e.target.value)}
                          placeholder="Summary note…"
                          className="sm:col-span-2 h-8 bg-slate-900 border-slate-700 text-white"
                        />
                      </div>
                      <Button
                        size="sm"
                        disabled={docTitle.trim().length < 2 || uploadAdminDocumentMutation.isPending}
                        onClick={() => uploadAdminDocumentMutation.mutate()}
                        className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                      >
                        <Mail className="w-3.5 h-3.5 mr-1.5" /> Publish to Client Vault
                      </Button>
                    </div>
                  )}

                  <div className="space-y-2">
                    {(wealthProfileQuery.data?.documents ?? []).length === 0 ? (
                      <p className="text-slate-500">No documents in client vault.</p>
                    ) : (
                      (wealthProfileQuery.data?.documents ?? []).map((doc: any) => (
                        <div key={doc.id} className="rounded border border-slate-800 bg-[#080D15] p-2.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-white font-medium truncate">{doc.title}</p>
                            <p className="text-slate-400 text-[11px]">
                              {doc.category.replace(/_/g, " ")} {doc.periodLabel ? `· ${doc.periodLabel}` : ""} · {new Date(doc.createdAt).toLocaleDateString()}
                            </p>
                          </div>
                          {!isAuditor && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => deleteAdminDocumentMutation.mutate(doc.id)}
                              className="h-7 px-2 text-rose-400 hover:bg-rose-950/30"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </section>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

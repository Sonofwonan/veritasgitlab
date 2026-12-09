import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  FileText,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from "lucide-react";
import {
  KYC_DOCUMENT_LABELS,
  KYC_RISK_TIERS,
  KYC_STATUSES,
  KYC_STATUS_LABELS,
  type AdminKycQueueItem,
  type ClientKycBundle,
  type KycDocumentRecord,
  type KycRiskTier,
  type KycStatus,
} from "@shared/kyc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { adminFetch, StatusLabel } from "./admin-status";

function kycStatusTone(status: KycStatus): "emerald" | "amber" | "red" | "sky" | "neutral" {
  switch (status) {
    case "verified":
      return "emerald";
    case "pending_review":
      return "amber";
    case "action_required":
      return "sky";
    case "rejected":
    case "expired":
      return "red";
    default:
      return "neutral";
  }
}

export function ClientKycReviewWorkspace({
  userId,
  adminKey,
  compactHeader = false,
}: {
  userId: number;
  adminKey: string;
  compactHeader?: boolean;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data, isLoading, refetch } = useQuery<ClientKycBundle>({
    queryKey: ["/api/admin/users", userId, "kyc"],
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/kyc`, adminKey);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to load client KYC record");
      return body;
    },
  });

  const [status, setStatus] = useState<KycStatus>("pending_review");
  const [riskTier, setRiskTier] = useState<KycRiskTier>("standard");
  const [idVerified, setIdVerified] = useState(false);
  const [addressVerified, setAddressVerified] = useState(false);
  const [sourceOfWealthVerified, setSourceOfWealthVerified] = useState(false);
  const [pepSanctionsCleared, setPepSanctionsCleared] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");
  const [reviewerNotes, setReviewerNotes] = useState("");
  const [clientMessage, setClientMessage] = useState("");
  const [notifyClient, setNotifyClient] = useState(false);

  const [previewDoc, setPreviewDoc] = useState<{
    doc: KycDocumentRecord;
    objectUrl: string;
  } | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<number | null>(null);

  useEffect(() => {
    if (!data?.profile) return;
    const p = data.profile;
    setStatus(p.status);
    setRiskTier(p.riskTier);
    setIdVerified(Boolean(p.idVerified));
    setAddressVerified(Boolean(p.addressVerified));
    setSourceOfWealthVerified(Boolean(p.sourceOfWealthVerified));
    setPepSanctionsCleared(Boolean(p.pepSanctionsCleared));
    setExpiresAt(p.expiresAt ? p.expiresAt.slice(0, 10) : "");
    setReviewerNotes(p.reviewerNotes || "");
    setClientMessage(p.clientMessage || "");
  }, [data]);

  useEffect(() => {
    return () => {
      if (previewDoc?.objectUrl) URL.revokeObjectURL(previewDoc.objectUrl);
    };
  }, [previewDoc]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/kyc"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/users", userId, "kyc"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/users", userId, "details"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/logs"] });
  };

  const reviewProfileMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/kyc/review`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          status,
          riskTier,
          idVerified,
          addressVerified,
          sourceOfWealthVerified,
          pepSanctionsCleared,
          expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59Z`).toISOString() : null,
          reviewerNotes: reviewerNotes.trim() || null,
          clientMessage: clientMessage.trim() || null,
          notifyClient,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to save KYC decision");
      return body;
    },
    onSuccess: () => {
      invalidate();
      toast({
        title: "KYC Verification Updated",
        description: `Status set to ${KYC_STATUS_LABELS[status]}.`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    },
  });

  const reviewDocMutation = useMutation({
    mutationFn: async ({
      docId,
      reviewStatus,
      rejectionReason,
    }: {
      docId: number;
      reviewStatus: "pending" | "approved" | "rejected";
      rejectionReason?: string | null;
    }) => {
      const res = await adminFetch(`/api/admin/kyc/documents/${docId}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ reviewStatus, rejectionReason: rejectionReason ?? null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update document status");
      return body;
    },
    onSuccess: () => {
      invalidate();
      toast({ title: "Document review saved" });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const openDocumentPreview = async (doc: KycDocumentRecord) => {
    setPreviewLoadingId(doc.id);
    try {
      const res = await adminFetch(`/api/admin/kyc/documents/${doc.id}/file`, adminKey);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message || `Unable to open document (${res.status})`);
      }
      const blob = await res.blob();
      if (previewDoc?.objectUrl) URL.revokeObjectURL(previewDoc.objectUrl);
      const objectUrl = URL.createObjectURL(blob);
      setPreviewDoc({ doc, objectUrl });
    } catch (err: any) {
      toast({ title: "Preview failed", description: err.message, variant: "destructive" });
    } finally {
      setPreviewLoadingId(null);
    }
  };

  const setExpiryPresetYears = (years: number) => {
    const d = new Date();
    d.setFullYear(d.getFullYear() + years);
    setExpiresAt(d.toISOString().slice(0, 10));
  };

  if (isLoading) {
    return (
      <div className="py-12 text-center text-xs text-slate-400">
        <RefreshCw className="w-4 h-4 animate-spin inline mr-2" />
        Loading client KYC dossier…
      </div>
    );
  }

  const profile = data?.profile;
  const documents = data?.documents ?? [];

  return (
    <div className="space-y-4 sm:space-y-5" data-testid={`admin-kyc-workspace-${userId}`}>
      {!compactHeader && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0E1623] px-3.5 sm:px-5 py-3.5">
          <div className="flex items-start gap-2.5">
            <FileCheck2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-white">KYC Compliance Dossier</h3>
              <p className="text-xs text-slate-400">
                Submitted identity declarations, document vault, and regulatory sign-off
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <StatusLabel tone={kycStatusTone(profile?.status || "unverified")}>
              {KYC_STATUS_LABELS[profile?.status || "unverified"]}
            </StatusLabel>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void refetch()}
              className="h-7 text-xs border-slate-700 text-slate-200"
            >
              <RefreshCw className="w-3 h-3 mr-1" /> Refresh
            </Button>
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:gap-5 lg:grid-cols-2">
        {/* Submitted Identity Profile + Document Vault */}
        <div className="space-y-4 sm:space-y-5">
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-white">Submitted Identity &amp; Source of Wealth</h4>
              <StatusLabel tone={kycStatusTone(profile?.status || "unverified")}>
                {KYC_STATUS_LABELS[profile?.status || "unverified"]}
              </StatusLabel>
            </div>
            <dl className="divide-y divide-slate-800/70">
              {[
                ["Legal Full Name", profile?.legalFullName || "Not provided"],
                ["Date of Birth", profile?.dateOfBirth || "Not provided"],
                ["Nationality", profile?.nationality || "Not provided"],
                ["Tax Residency", profile?.taxResidencyCountry || "Not provided"],
                [
                  "ID Type & Last 4",
                  profile?.idDocumentType
                    ? `${KYC_DOCUMENT_LABELS[profile.idDocumentType] || profile.idDocumentType} (${profile.idNumberLast4 || "—"})`
                    : "Not provided",
                ],
                ["Occupation", profile?.occupation || "Not provided"],
                ["Source of Wealth", profile?.sourceOfWealth || "Not provided"],
                ["Expected Annual Volume", profile?.expectedAnnualVolume || "Not provided"],
                ["PEP Self-Declaration", profile?.isPep ? "Yes — Politically Exposed" : "No"],
              ].map(([label, val]) => (
                <div key={label} className="py-2 flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4">
                  <dt className="text-slate-400">{label}</dt>
                  <dd className="sm:text-right font-medium text-white break-words">{val}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-3 text-xs">
            <h4 className="text-sm font-semibold text-white">
              Uploaded Verification Documents ({documents.length})
            </h4>
            {documents.length === 0 ? (
              <p className="py-5 text-center text-slate-500">No documents uploaded by client yet.</p>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {documents.map((doc) => (
                  <div key={doc.id} className="py-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-white">
                          {KYC_DOCUMENT_LABELS[doc.documentType] || doc.documentType}
                        </p>
                        <p className="text-[11px] font-mono text-slate-400 truncate">
                          {doc.fileName} · {(doc.fileSizeBytes / 1024).toFixed(1)} KB · sha256:{doc.sha256Digest.slice(0, 10)}
                        </p>
                        {(doc.issuingCountry || doc.documentExpiryDate) && (
                          <p className="text-[11px] text-slate-400">
                            {doc.issuingCountry ? `Issued: ${doc.issuingCountry}` : ""}
                            {doc.issuingCountry && doc.documentExpiryDate ? " · " : ""}
                            {doc.documentExpiryDate ? `Expires: ${doc.documentExpiryDate}` : ""}
                          </p>
                        )}
                      </div>
                      <StatusLabel
                        tone={
                          doc.reviewStatus === "approved"
                            ? "emerald"
                            : doc.reviewStatus === "rejected"
                              ? "red"
                              : "amber"
                        }
                      >
                        {doc.reviewStatus}
                      </StatusLabel>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={previewLoadingId === doc.id}
                        onClick={() => void openDocumentPreview(doc)}
                        className="h-7 text-[11px] border-slate-700 text-slate-200"
                      >
                        <Eye className="w-3 h-3 mr-1" />
                        {previewLoadingId === doc.id ? "Loading…" : "Inspect File"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={reviewDocMutation.isPending || doc.reviewStatus === "approved"}
                        onClick={() =>
                          reviewDocMutation.mutate({ docId: doc.id, reviewStatus: "approved" })
                        }
                        className="h-7 text-[11px] border-emerald-500/40 bg-emerald-950/30 text-emerald-300"
                      >
                        <CheckCircle2 className="w-3 h-3 mr-1" /> Approve Doc
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={reviewDocMutation.isPending || doc.reviewStatus === "rejected"}
                        onClick={() =>
                          reviewDocMutation.mutate({
                            docId: doc.id,
                            reviewStatus: "rejected",
                            rejectionReason: "Document unclear or expired — please re-upload.",
                          })
                        }
                        className="h-7 text-[11px] border-rose-500/40 bg-rose-950/30 text-rose-300"
                      >
                        <XCircle className="w-3 h-3 mr-1" /> Reject Doc
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Compliance Checklist & Final Sign-off */}
        <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-4 text-xs h-fit">
          <h4 className="text-sm font-semibold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Compliance Verification &amp; Sign-Off
          </h4>

          <div className="space-y-2.5 rounded-md border border-slate-800 bg-slate-950/50 p-3.5">
            {[
              { label: "Government ID Verified", checked: idVerified, set: setIdVerified },
              { label: "Residential Address Verified", checked: addressVerified, set: setAddressVerified },
              { label: "Source of Wealth Verified", checked: sourceOfWealthVerified, set: setSourceOfWealthVerified },
              { label: "PEP & Watchlist Screening Cleared", checked: pepSanctionsCleared, set: setPepSanctionsCleared },
            ].map((item) => (
              <div key={item.label} className="flex items-center justify-between">
                <span className="text-slate-200">{item.label}</span>
                <Switch checked={item.checked} onCheckedChange={item.set} />
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-slate-300 block">KYC Determination</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as KycStatus)}
                data-testid="select-admin-kyc-status"
                className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
              >
                {KYC_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {KYC_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-slate-300 block">AML Risk Tier</label>
              <select
                value={riskTier}
                onChange={(e) => setRiskTier(e.target.value as KycRiskTier)}
                data-testid="select-admin-kyc-risk"
                className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white capitalize"
              >
                {KYC_RISK_TIERS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-slate-300">KYC Renewal / Expiration Date</label>
              <div className="flex gap-1">
                {[1, 2, 3].map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => setExpiryPresetYears(yr)}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
                  >
                    +{yr} yr
                  </button>
                ))}
              </div>
            </div>
            <Input
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="h-9 bg-slate-900 border-slate-700 text-white font-mono"
            />
          </div>

          <div className="space-y-1">
            <label className="text-slate-300 block">Message to Client (shown on KYC Verification tab)</label>
            <Textarea
              rows={2}
              value={clientMessage}
              onChange={(e) => setClientMessage(e.target.value)}
              placeholder="e.g. Verification complete through 2027, or please upload a clearer utility bill."
              className="bg-slate-900 border-slate-700 text-white resize-none"
            />
          </div>

          <div className="space-y-1">
            <label className="text-slate-300 block">Internal Compliance Reviewer Notes</label>
            <Textarea
              rows={2}
              value={reviewerNotes}
              onChange={(e) => setReviewerNotes(e.target.value)}
              placeholder="Internal audit remarks (never shown to client)"
              className="bg-slate-900 border-slate-700 text-white resize-none"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-slate-300">Send Email / SMS notice (portal Alerts &amp; Inbox stay quiet)</span>
            <Switch checked={notifyClient} onCheckedChange={setNotifyClient} />
          </div>

          <div className="flex flex-col sm:flex-row flex-wrap gap-2 pt-2">
            <Button
              size="sm"
              disabled={reviewProfileMutation.isPending}
              onClick={() => reviewProfileMutation.mutate()}
              data-testid="button-save-kyc-review"
              className="w-full sm:w-auto sm:flex-1 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
            >
              <UserCheck className="w-3.5 h-3.5 mr-1.5" />
              {reviewProfileMutation.isPending ? "Saving Review…" : "Save KYC Determination"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={reviewProfileMutation.isPending}
              onClick={() => {
                setStatus("verified");
                setIdVerified(true);
                setAddressVerified(true);
                setSourceOfWealthVerified(true);
                setPepSanctionsCleared(true);
                if (!expiresAt) setExpiryPresetYears(1);
              }}
              className="w-full sm:w-auto border-emerald-500/40 text-emerald-300 text-xs"
            >
              Mark All Verified
            </Button>
          </div>
        </section>
      </div>

      {/* Secure Document Preview Modal */}
      <Dialog
        open={Boolean(previewDoc)}
        onOpenChange={(open) => {
          if (!open) {
            if (previewDoc?.objectUrl) URL.revokeObjectURL(previewDoc.objectUrl);
            setPreviewDoc(null);
          }
        }}
      >
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-3xl max-h-[90dvh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-sm font-semibold flex items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-400" />
              {previewDoc ? `${KYC_DOCUMENT_LABELS[previewDoc.doc.documentType]} — ${previewDoc.doc.fileName}` : "Document Preview"}
            </DialogTitle>
          </DialogHeader>
          {previewDoc && (
            <div className="flex-1 min-h-[380px] rounded border border-slate-800 bg-slate-950 overflow-hidden flex items-center justify-center">
              {previewDoc.doc.mimeType === "application/pdf" ? (
                <iframe
                  title={previewDoc.doc.fileName}
                  src={previewDoc.objectUrl}
                  className="w-full h-[65vh] border-0"
                />
              ) : (
                <img
                  src={previewDoc.objectUrl}
                  alt={previewDoc.doc.fileName}
                  className="max-h-[65vh] w-auto object-contain"
                />
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (previewDoc?.objectUrl) URL.revokeObjectURL(previewDoc.objectUrl);
                setPreviewDoc(null);
              }}
              className="border-slate-700 text-slate-200"
            >
              Close Preview
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AdminKycPanel({
  adminKey,
  onOpenClientProfile,
}: {
  adminKey: string;
  onOpenClientProfile: (userId: number) => void;
}) {
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);

  const { data: queue = [], isLoading, refetch } = useQuery<AdminKycQueueItem[]>({
    queryKey: ["/api/admin/kyc"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/kyc", adminKey);
      const body = await res.json().catch(() => []);
      if (!res.ok) throw new Error(body?.message || "Failed to load KYC queue");
      return Array.isArray(body) ? body : [];
    },
  });

  const filtered = queue.filter((item) => {
    if (filterStatus !== "all" && item.status !== filterStatus) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${item.userName} ${item.userEmail} ${item.userClientRef || ""} ${item.legalFullName || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const counts = {
    pending: queue.filter((i) => i.status === "pending_review").length,
    action: queue.filter((i) => i.status === "action_required").length,
    verified: queue.filter((i) => i.status === "verified").length,
    attention: queue.filter((i) => i.status === "rejected" || i.status === "expired").length,
    unverified: queue.filter((i) => i.status === "unverified").length,
  };

  if (selectedUserId !== null) {
    const selectedItem = queue.find((i) => i.userId === selectedUserId);
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setSelectedUserId(null)}
              className="border-slate-700 text-slate-200 text-xs"
            >
              ← Back to KYC Queue
            </Button>
            {selectedItem && (
              <span className="text-sm font-semibold text-white">
                {selectedItem.userName}{" "}
                <span className="font-mono text-xs text-slate-400">
                  ({selectedItem.userClientRef || `#${selectedItem.userId}`})
                </span>
              </span>
            )}
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onOpenClientProfile(selectedUserId)}
            className="border-slate-700 text-slate-200 text-xs"
          >
            Open Full Client Control Center
          </Button>
        </div>
        <ClientKycReviewWorkspace userId={selectedUserId} adminKey={adminKey} />
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5" data-testid="admin-kyc-panel">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 sm:gap-3">
        {[
          { label: "Pending Review", value: counts.pending, tone: counts.pending > 0 ? "text-amber-300" : "text-white", icon: Clock },
          { label: "Action Required", value: counts.action, tone: "text-sky-300", icon: ShieldAlert },
          { label: "Verified Clients", value: counts.verified, tone: "text-emerald-300", icon: ShieldCheck },
          { label: "Expired / Rejected", value: counts.attention, tone: counts.attention > 0 ? "text-rose-300" : "text-white", icon: XCircle },
          { label: "Unverified", value: counts.unverified, tone: "text-slate-300", icon: FileCheck2 },
        ].map((card, idx) => {
          const Icon = card.icon;
          return (
            <div key={card.label} className={`rounded-lg border border-[#1E293B] bg-[#0E1623] p-3 sm:p-4 ${idx === 4 ? "col-span-2 md:col-span-1" : ""}`}>
              <div className="flex items-center justify-between text-slate-400">
                <span className="text-[11px] font-medium uppercase tracking-wider">{card.label}</span>
                <Icon className="w-4 h-4 text-slate-500 shrink-0" />
              </div>
              <p className={`mt-1.5 sm:mt-2 font-mono text-xl font-semibold tabular-nums ${card.tone}`}>{card.value}</p>
            </div>
          );
        })}
      </div>

      {/* Filters */}
      <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 sm:flex-wrap">
          {[
            { id: "all", label: `All (${queue.length})` },
            { id: "pending_review", label: `Pending (${counts.pending})` },
            { id: "action_required", label: `Action Required (${counts.action})` },
            { id: "verified", label: `Verified (${counts.verified})` },
            { id: "expired", label: "Expired" },
            { id: "rejected", label: "Rejected" },
            { id: "unverified", label: `Unverified (${counts.unverified})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterStatus(tab.id)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                filterStatus === tab.id
                  ? "bg-emerald-600 text-white border-emerald-500"
                  : "bg-[#080D15] text-slate-300 border-[#1E293B] hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 w-full lg:w-auto">
          <div className="relative flex-1 lg:flex-initial">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search client or ref…"
              className="h-8 pl-8 w-full lg:w-52 bg-[#080D15] border-[#1E293B] text-white text-xs"
            />
          </div>
          <Button size="sm" variant="outline" onClick={() => void refetch()} className="h-8 border-[#1E293B] text-slate-300 text-xs shrink-0">
            <RefreshCw className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* Queue Table */}
      <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] overflow-hidden">
        {isLoading ? (
          <div className="p-10 text-center text-xs text-slate-400">Loading compliance queue…</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">No clients match the selected KYC filter.</div>
        ) : (
          <>
            {/* Mobile KYC Queue Stack */}
            <div className="md:hidden divide-y divide-[#1E293B] text-xs">
              {filtered.map((item) => (
                <div key={`m-kyc-${item.userId}`} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-white">{item.userName}</p>
                      <p className="font-mono text-[11px] text-slate-400 break-all">
                        {item.userClientRef || `#${item.userId}`} · {item.userEmail}
                      </p>
                    </div>
                    <StatusLabel tone={kycStatusTone(item.status)}>
                      {KYC_STATUS_LABELS[item.status]}
                    </StatusLabel>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span>
                      Risk: <strong className="capitalize text-slate-200">{item.riskTier}</strong>
                    </span>
                    <span className="font-mono">
                      {item.documentCount} files
                      {item.pendingDocumentCount > 0 ? ` (${item.pendingDocumentCount} pending)` : ""}
                    </span>
                    <span className="font-mono">
                      {item.expiresAt ? `Exp ${new Date(item.expiresAt).toLocaleDateString()}` : "No expiry"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap gap-1">
                      {[
                        { label: "ID", ok: item.idVerified },
                        { label: "Addr", ok: item.addressVerified },
                        { label: "SoW", ok: item.sourceOfWealthVerified },
                        { label: "PEP", ok: item.pepSanctionsCleared },
                      ].map((c) => (
                        <span
                          key={c.label}
                          className={`rounded px-1.5 py-0.5 text-[10px] font-mono border ${
                            c.ok
                              ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-300"
                              : "border-slate-700 bg-slate-900 text-slate-500"
                          }`}
                        >
                          {c.label}
                        </span>
                      ))}
                    </div>
                    <Button
                      size="sm"
                      onClick={() => setSelectedUserId(item.userId)}
                      className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs shrink-0"
                    >
                      Review KYC
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#1E293B] bg-[#080D15]/70 text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-3">Client</th>
                  <th className="px-4 py-3">KYC Status</th>
                  <th className="px-4 py-3">Risk Tier</th>
                  <th className="px-4 py-3">Verification Checks</th>
                  <th className="px-4 py-3">Documents</th>
                  <th className="px-4 py-3">Expires</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]">
                {filtered.map((item) => (
                  <tr key={item.userId} className="hover:bg-[#080D15]/40">
                    <td className="px-4 py-3">
                      <p className="font-medium text-white">{item.userName}</p>
                      <p className="font-mono text-[11px] text-slate-400">
                        {item.userClientRef || `#${item.userId}`} · {item.userEmail}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <StatusLabel tone={kycStatusTone(item.status)}>
                        {KYC_STATUS_LABELS[item.status]}
                      </StatusLabel>
                    </td>
                    <td className="px-4 py-3 capitalize font-mono text-slate-300">{item.riskTier}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {[
                          { label: "ID", ok: item.idVerified },
                          { label: "Addr", ok: item.addressVerified },
                          { label: "SoW", ok: item.sourceOfWealthVerified },
                          { label: "PEP", ok: item.pepSanctionsCleared },
                        ].map((c) => (
                          <span
                            key={c.label}
                            className={`rounded px-1.5 py-0.5 text-[10px] font-mono border ${
                              c.ok
                                ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-300"
                                : "border-slate-700 bg-slate-900 text-slate-500"
                            }`}
                          >
                            {c.label}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">
                      {item.documentCount} files{" "}
                      {item.pendingDocumentCount > 0 && (
                        <span className="text-amber-300">({item.pendingDocumentCount} pending)</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400">
                      {item.expiresAt ? new Date(item.expiresAt).toLocaleDateString() : "—"}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        size="sm"
                        onClick={() => setSelectedUserId(item.userId)}
                        data-testid={`button-review-kyc-${item.userId}`}
                        className="h-7 bg-emerald-600 hover:bg-emerald-500 text-white text-[11px]"
                      >
                        Review KYC
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>
    </div>
  );
}

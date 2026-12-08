import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCheck2,
  FileText,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import {
  KYC_DOCUMENT_LABELS,
  KYC_DOCUMENT_TYPES,
  KYC_STATUS_LABELS,
  MAX_KYC_DOCUMENT_BYTES,
  type ClientKycBundle,
  type KycAllowedMimeType,
  type KycDocumentType,
  type KycStatus,
} from "@shared/kyc";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { useClientControls } from "@/hooks/use-client-controls";
import {
  isPlaceholderText,
  validateDateOfBirthAdult,
  validateEntityName,
  validatePersonName,
} from "@shared/banking-validation";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const STATUS_BADGE_CLASS: Record<KycStatus, string> = {
  unverified: "border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300",
  pending_review: "border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300",
  action_required: "border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-950/40 text-orange-800 dark:text-orange-300",
  verified: "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300",
  rejected: "border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300",
  expired: "border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300",
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read selected file."));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ClientKycPanel() {
  const { user } = useAuth();
  const { features } = useClientControls();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const kycEditable = features.canEditKyc;
  const docUploadEditable = kycEditable && features.canUploadKycDocuments;

  const kycQuery = useQuery<ClientKycBundle>({
    queryKey: ["/api/kyc"],
    queryFn: async () => (await apiRequest("GET", "/api/kyc")).json(),
  });

  const [form, setForm] = useState({
    legalFullName: "",
    dateOfBirth: "",
    nationality: "",
    taxResidencyCountry: "",
    idDocumentType: "passport" as "passport" | "drivers_license" | "national_id",
    idNumberLast4: "",
    occupation: "",
    sourceOfWealth: "",
    expectedAnnualVolume: "$100,000 – $500,000",
    isPep: false,
    attested: false,
  });
  const [profileError, setProfileError] = useState("");
  const [profileSaved, setProfileSaved] = useState("");

  const [docType, setDocType] = useState<KycDocumentType>("passport");
  const [issuingCountry, setIssuingCountry] = useState("");
  const [docExpiry, setDocExpiry] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [docError, setDocError] = useState("");
  const [docSuccess, setDocSuccess] = useState("");

  useEffect(() => {
    if (!kycQuery.data) return;
    const p = kycQuery.data.profile;
    setForm((prev) => ({
      ...prev,
      legalFullName: p.legalFullName || user?.name || "",
      dateOfBirth: p.dateOfBirth || "",
      nationality: p.nationality || "",
      taxResidencyCountry: p.taxResidencyCountry || "",
      idDocumentType: p.idDocumentType || "passport",
      idNumberLast4: p.idNumberLast4 || "",
      occupation: p.occupation || "",
      sourceOfWealth: p.sourceOfWealth || "",
      expectedAnnualVolume: p.expectedAnnualVolume || "$100,000 – $500,000",
      isPep: Boolean(p.isPep),
    }));
  }, [kycQuery.data, user?.name]);

  const submitProfileMutation = useMutation({
    mutationFn: async (submitForReview: boolean) => {
      const res = await apiRequest("PUT", "/api/kyc/profile", {
        ...form,
        submitForReview,
      });
      return res.json();
    },
    onSuccess: (_data, submitForReview) => {
      setProfileError("");
      setProfileSaved(
        submitForReview
          ? "KYC profile submitted for compliance review."
          : "KYC draft saved.",
      );
      queryClient.invalidateQueries({ queryKey: ["/api/kyc"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
    },
    onError: (err: any) => {
      setProfileSaved("");
      setProfileError(err instanceof Error ? err.message.replace(/^\d+:\s*/, "") : "Could not save KYC profile.");
    },
  });

  const uploadDocMutation = useMutation({
    mutationFn: async () => {
      if (!selectedFile) throw new Error("Choose a PDF, JPG, PNG, or WebP document first.");
      if (selectedFile.size > MAX_KYC_DOCUMENT_BYTES) {
        throw new Error("Document exceeds the 5 MB limit.");
      }
      const allowed: KycAllowedMimeType[] = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
      const mimeType = allowed.includes(selectedFile.type as KycAllowedMimeType)
        ? (selectedFile.type as KycAllowedMimeType)
        : null;
      if (!mimeType) {
        throw new Error("Unsupported file type. Upload a JPG, PNG, WebP, or PDF file.");
      }
      const base64Data = await readFileAsDataUrl(selectedFile);
      const res = await apiRequest("POST", "/api/kyc/documents", {
        documentType: docType,
        fileName: selectedFile.name,
        mimeType,
        base64Data,
        issuingCountry: issuingCountry.trim() || null,
        documentExpiryDate: docExpiry.trim() || null,
      });
      return res.json();
    },
    onSuccess: () => {
      setDocError("");
      setDocSuccess("Document uploaded securely to the compliance vault.");
      setSelectedFile(null);
      setIssuingCountry("");
      setDocExpiry("");
      queryClient.invalidateQueries({ queryKey: ["/api/kyc"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
    },
    onError: (err: any) => {
      setDocSuccess("");
      setDocError(err instanceof Error ? err.message.replace(/^\d+:\s*/, "") : "Document upload failed.");
    },
  });

  const deleteDocMutation = useMutation({
    mutationFn: async (docId: number) => {
      const res = await apiRequest("DELETE", `/api/kyc/documents/${docId}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/kyc"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
    },
    onError: (err: any) => {
      setDocError(err instanceof Error ? err.message.replace(/^\d+:\s*/, "") : "Could not remove document.");
    },
  });

  const handleSubmitKyc = () => {
    if (!kycEditable) return;
    setProfileError("");
    setProfileSaved("");

    const nameCheck = validatePersonName(form.legalFullName, {
      requireFullName: true,
      label: "Full legal name",
    });
    if (!nameCheck.valid) {
      setProfileError(nameCheck.message);
      return;
    }
    const dobCheck = validateDateOfBirthAdult(form.dateOfBirth);
    if (!dobCheck.valid) {
      setProfileError(dobCheck.message);
      return;
    }
    const natCheck = validateEntityName(form.nationality, "Nationality / Citizenship");
    if (!natCheck.valid) {
      setProfileError(natCheck.message);
      return;
    }
    const taxCheck = validateEntityName(form.taxResidencyCountry, "Country of tax residency");
    if (!taxCheck.valid) {
      setProfileError(taxCheck.message);
      return;
    }
    const idClean = form.idNumberLast4.replace(/[^A-Za-z0-9]/g, "");
    if (idClean.length < 2 || isPlaceholderText(idClean)) {
      setProfileError("Enter the last 4 characters of your valid government ID.");
      return;
    }
    if (form.occupation.trim().length < 2 || isPlaceholderText(form.occupation)) {
      setProfileError("Enter a valid occupation or business role.");
      return;
    }
    if (form.sourceOfWealth.trim().length < 2 || isPlaceholderText(form.sourceOfWealth)) {
      setProfileError("Enter a valid primary source of wealth.");
      return;
    }
    if (!form.attested) {
      setProfileError("Please confirm the accuracy attestation checkbox before submitting.");
      return;
    }
    submitProfileMutation.mutate(true);
  };

  const profile = kycQuery.data?.profile;
  const documents = kycQuery.data?.documents ?? [];
  const status: KycStatus = profile?.status || "unverified";
  const needsInitialDeposit =
    user?.initialDepositStatus === "required" || user?.initialDepositStatus === "pending_review";

  return (
    <div className="space-y-5" data-testid="client-kyc-panel">
      {!kycEditable && (
        <div
          role="status"
          className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
        >
          <p className="font-semibold">KYC Editing Locked</p>
          <p className="mt-0.5 opacity-90">
            Compliance profile amendments and document uploads are currently locked by your administrator.
          </p>
        </div>
      )}
      {needsInitialDeposit && (
        <section
          data-testid="kyc-onboarding-priority-banner"
          className={cn(
            "rounded-lg border p-4 sm:px-6 shadow-xs space-y-3",
            status === "verified"
              ? "border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30"
              : "border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30",
          )}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-foreground">
                {status === "verified"
                  ? "Step 1 Complete — Proceed to Initial Deposit"
                  : "Onboarding Priority: Complete KYC Verification First"}
              </p>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-muted-foreground">
                {status === "verified"
                  ? "Your KYC verification is approved. Submit your initial deposit to unlock full account access."
                  : "Complete Step 1 (KYC verification) below to unlock your initial funding deposit and full account features."}
              </p>
            </div>
            {status === "verified" && user?.initialDepositStatus === "required" && (
              <Button
                type="button"
                size="sm"
                data-testid="button-kyc-proceed-deposit"
                onClick={() => setLocation("/transfers?tab=deposit")}
                className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md whitespace-nowrap shrink-0"
              >
                Proceed to Initial Deposit
                <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
              </Button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
            <div className="rounded-md border border-slate-200/80 dark:border-border bg-white/80 dark:bg-card/80 px-3 py-2">
              <p className="font-semibold text-slate-900 dark:text-foreground">1. KYC Verification</p>
              <p className="text-[11px] text-slate-500 dark:text-muted-foreground">{KYC_STATUS_LABELS[status]}</p>
            </div>
            <div className="rounded-md border border-slate-200/80 dark:border-border bg-white/80 dark:bg-card/80 px-3 py-2">
              <p className="font-semibold text-slate-900 dark:text-foreground">2. Initial Deposit</p>
              <p className="text-[11px] text-slate-500 dark:text-muted-foreground">
                {status !== "verified"
                  ? "Waiting for KYC"
                  : user?.initialDepositStatus === "pending_review"
                    ? "Under review"
                    : "Ready"}
              </p>
            </div>
            <div className="rounded-md border border-slate-200/80 dark:border-border bg-white/80 dark:bg-card/80 px-3 py-2">
              <p className="font-semibold text-slate-900 dark:text-foreground">3. Full Access</p>
              <p className="text-[11px] text-slate-500 dark:text-muted-foreground">Wires &amp; investing</p>
            </div>
          </div>
        </section>
      )}
      {/* Status Summary Card */}
      <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--site-soft-tint)] dark:bg-primary/15 text-[var(--site-brand)] dark:text-primary">
              <FileCheck2 className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                Know Your Customer (KYC) Verification
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                Self-hosted identity &amp; regulatory compliance verification managed directly by Veritas Compliance.
              </p>
            </div>
          </div>
          <span
            data-testid="badge-client-kyc-status"
            className={cn(
              "inline-flex w-fit items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold",
              STATUS_BADGE_CLASS[status],
            )}
          >
            {status === "verified" ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : status === "rejected" || status === "expired" ? (
              <XCircle className="h-3.5 w-3.5" />
            ) : (
              <Clock className="h-3.5 w-3.5" />
            )}
            {KYC_STATUS_LABELS[status]}
          </span>
        </div>

        <div className="p-5 sm:px-6 space-y-4">
          {profile?.clientMessage && (
            <div className="rounded-md border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
              <p className="font-semibold">Compliance Desk Note</p>
              <p className="mt-1 leading-relaxed">{profile.clientMessage}</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: "Government ID", ok: Boolean(profile?.idVerified) },
              { label: "Address Proof", ok: Boolean(profile?.addressVerified) },
              { label: "Source of Wealth", ok: Boolean(profile?.sourceOfWealthVerified) },
              { label: "PEP / Sanctions", ok: Boolean(profile?.pepSanctionsCleared) },
            ].map((chk) => (
              <div
                key={chk.label}
                className="flex items-center justify-between gap-2 rounded-md border border-slate-200/80 dark:border-border px-3 py-2.5 text-xs"
              >
                <span className="font-medium text-slate-700 dark:text-foreground">{chk.label}</span>
                {chk.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Clock className="h-4 w-4 shrink-0 text-slate-400" />
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-muted-foreground">
            <span>
              Last submitted:{" "}
              <span className="font-medium text-slate-700 dark:text-foreground">
                {profile?.submittedAt ? new Date(profile.submittedAt).toLocaleDateString() : "Not yet submitted"}
              </span>
            </span>
            {profile?.expiresAt && (
              <span>
                Valid through:{" "}
                <span className="font-mono font-medium text-slate-700 dark:text-foreground">
                  {new Date(profile.expiresAt).toLocaleDateString()}
                </span>
              </span>
            )}
          </div>
        </div>
      </section>

      {/* KYC Identity & Source of Wealth Form */}
      <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
        <div className="border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-foreground">
            Identity &amp; Source of Wealth Attestation
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
            Complete your regulatory profile and attach supporting documents below.
          </p>
        </div>

        <div className="p-5 sm:px-6 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-legal-name" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Full Legal Name
              </Label>
              <Input
                id="kyc-legal-name"
                disabled={!kycEditable}
                value={form.legalFullName}
                onChange={(e) => setForm((f) => ({ ...f, legalFullName: e.target.value }))}
                className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-dob" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Date of Birth (YYYY-MM-DD)
              </Label>
              <Input
                id="kyc-dob"
                type="date"
                disabled={!kycEditable}
                value={form.dateOfBirth}
                onChange={(e) => setForm((f) => ({ ...f, dateOfBirth: e.target.value }))}
                className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-nationality" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Nationality / Citizenship
              </Label>
              <Input
                id="kyc-nationality"
                disabled={!kycEditable}
                value={form.nationality}
                onChange={(e) => setForm((f) => ({ ...f, nationality: e.target.value }))}
                placeholder="e.g. Canadian"
                className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-tax-country" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Country of Tax Residency
              </Label>
              <Input
                id="kyc-tax-country"
                disabled={!kycEditable}
                value={form.taxResidencyCountry}
                onChange={(e) => setForm((f) => ({ ...f, taxResidencyCountry: e.target.value }))}
                placeholder="e.g. Canada"
                className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-id-type" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Primary Government ID Type
              </Label>
              <select
                id="kyc-id-type"
                disabled={!kycEditable}
                value={form.idDocumentType}
                onChange={(e) => setForm((f) => ({ ...f, idDocumentType: e.target.value as any }))}
                className="h-10 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-sm disabled:opacity-60"
              >
                <option value="passport">Passport</option>
                <option value="drivers_license">Driver&apos;s License / State ID</option>
                <option value="national_id">National Identity Card</option>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-id-last4" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                ID Document Number (Last 4 Characters)
              </Label>
              <Input
                id="kyc-id-last4"
                maxLength={8}
                disabled={!kycEditable}
                value={form.idNumberLast4}
                onChange={(e) => setForm((f) => ({ ...f, idNumberLast4: e.target.value.toUpperCase() }))}
                placeholder="e.g. 8492"
                className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background font-mono"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-occupation" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Occupation / Business Role
              </Label>
              <Input
                id="kyc-occupation"
                disabled={!kycEditable}
                value={form.occupation}
                onChange={(e) => setForm((f) => ({ ...f, occupation: e.target.value }))}
                placeholder="e.g. Managing Director / Private Investor"
                className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-sow" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Primary Source of Wealth
              </Label>
              <Input
                id="kyc-sow"
                disabled={!kycEditable}
                value={form.sourceOfWealth}
                onChange={(e) => setForm((f) => ({ ...f, sourceOfWealth: e.target.value }))}
                placeholder="e.g. Executive Compensation, Estate Inheritance, Investments"
                className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
              />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="kyc-volume" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Expected Annual Custody / Transfer Volume
              </Label>
              <select
                id="kyc-volume"
                disabled={!kycEditable}
                value={form.expectedAnnualVolume}
                onChange={(e) => setForm((f) => ({ ...f, expectedAnnualVolume: e.target.value }))}
                className="h-10 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-sm disabled:opacity-60"
              >
                <option value="Under $100,000">Under $100,000</option>
                <option value="$100,000 – $500,000">$100,000 – $500,000</option>
                <option value="$500,000 – $2,000,000">$500,000 – $2,000,000</option>
                <option value="Over $2,000,000">Over $2,000,000</option>
              </select>
            </div>
          </div>

          <div className="space-y-2.5 border-t border-slate-100 dark:border-border pt-4 text-xs">
            <label className="flex items-start gap-2.5 cursor-pointer text-slate-700 dark:text-foreground">
              <input
                type="checkbox"
                disabled={!kycEditable}
                checked={form.isPep}
                onChange={(e) => setForm((f) => ({ ...f, isPep: e.target.checked }))}
                className="mt-0.5"
              />
              <span>
                I am, or am closely associated with, a Politically Exposed Person (PEP) or senior public official.
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer text-slate-700 dark:text-foreground">
              <input
                type="checkbox"
                disabled={!kycEditable}
                checked={form.attested}
                onChange={(e) => setForm((f) => ({ ...f, attested: e.target.checked }))}
                data-testid="checkbox-kyc-attested"
                className="mt-0.5"
              />
              <span>
                I certify that the identity details, tax residency, and source of wealth statements above are true and complete.
              </span>
            </label>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-slate-100 dark:border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            {profileError && (
              <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {profileError}
              </p>
            )}
            {profileSaved && (
              <p role="status" className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <Check className="h-3.5 w-3.5 shrink-0" />
                {profileSaved}
              </p>
            )}
          </div>
          <Button
            type="button"
            size="sm"
            data-testid="button-submit-kyc-profile"
            disabled={!kycEditable || submitProfileMutation.isPending}
            onClick={handleSubmitKyc}
            className="rounded-md bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
          >
            <ShieldCheck className="h-3.5 w-3.5 mr-1.5" />
            {submitProfileMutation.isPending ? "Submitting…" : "Submit KYC for Verification"}
          </Button>
        </div>
      </section>

      {/* Document Upload & Vault */}
      <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
        <div className="border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-foreground">
            Verification Document Vault
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
            Upload clear copies of your government ID, residential proof of address, or source of wealth documents (JPG, PNG, WebP, or PDF up to 5 MB).
          </p>
        </div>

        <div className="p-5 sm:px-6 space-y-5">
          {kycEditable && !features.canUploadKycDocuments && (
            <div className="rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200">
              Document uploads are currently locked by your administrator. Contact Support if you need to submit new files.
            </div>
          )}
          <div className="grid gap-3 rounded-md border border-slate-200/80 dark:border-border bg-slate-50/60 dark:bg-muted/20 p-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-doc-type" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Document Type
              </Label>
              <select
                id="kyc-doc-type"
                disabled={!docUploadEditable}
                value={docType}
                onChange={(e) => setDocType(e.target.value as KycDocumentType)}
                className="h-9 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-2.5 text-xs disabled:opacity-60"
              >
                {KYC_DOCUMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {KYC_DOCUMENT_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-doc-country" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Issuing Country (optional)
              </Label>
              <Input
                id="kyc-doc-country"
                disabled={!docUploadEditable}
                value={issuingCountry}
                onChange={(e) => setIssuingCountry(e.target.value)}
                placeholder="e.g. Canada"
                className="h-9 bg-white dark:bg-background text-xs"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-doc-expiry" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Document Expiry Date (optional)
              </Label>
              <Input
                id="kyc-doc-expiry"
                type="date"
                disabled={!docUploadEditable}
                value={docExpiry}
                onChange={(e) => setDocExpiry(e.target.value)}
                className="h-9 bg-white dark:bg-background text-xs"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kyc-doc-file" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                Select File (max 5 MB)
              </Label>
              <Input
                id="kyc-doc-file"
                type="file"
                disabled={!docUploadEditable}
                accept=".jpg,.jpeg,.png,.webp,.pdf"
                onChange={(e) => {
                  setDocError("");
                  setDocSuccess("");
                  setSelectedFile(e.target.files?.[0] ?? null);
                }}
                className="h-9 bg-white dark:bg-background text-xs file:mr-2 file:text-xs"
              />
            </div>
            <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="text-xs">
                {docError && <span className="text-destructive">{docError}</span>}
                {docSuccess && <span className="text-emerald-700 dark:text-emerald-400 font-medium">{docSuccess}</span>}
              </div>
              <Button
                type="button"
                size="sm"
                data-testid="button-upload-kyc-doc"
                disabled={!docUploadEditable || !selectedFile || uploadDocMutation.isPending}
                onClick={() => uploadDocMutation.mutate()}
                className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white text-xs"
              >
                <Upload className="h-3.5 w-3.5 mr-1.5" />
                {uploadDocMutation.isPending ? "Uploading…" : "Upload Document"}
              </Button>
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-border">
            {documents.length === 0 ? (
              <p className="py-5 text-center text-xs text-slate-500 dark:text-muted-foreground">
                No KYC documents uploaded yet. Upload your government ID and proof of address above.
              </p>
            ) : (
              documents.map((doc) => (
                <div key={doc.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <FileText className="h-4 w-4 shrink-0 text-slate-500 mt-0.5" />
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-foreground truncate">
                        {KYC_DOCUMENT_LABELS[doc.documentType] || doc.documentType}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-muted-foreground font-mono truncate">
                        {doc.fileName} · {formatBytes(doc.fileSizeBytes)} · Uploaded{" "}
                        {new Date(doc.uploadedAt).toLocaleDateString()}
                      </p>
                      {doc.rejectionReason && (
                        <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                          Compliance note: {doc.rejectionReason}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={cn(
                        "rounded border px-2 py-0.5 text-[11px] font-medium capitalize",
                        doc.reviewStatus === "approved"
                          ? "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                          : doc.reviewStatus === "rejected"
                            ? "border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                            : "border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300",
                      )}
                    >
                      {doc.reviewStatus}
                    </span>
                    <a
                      href={`/api/kyc/documents/${doc.id}/file`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-border px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-foreground hover:bg-slate-50 dark:hover:bg-muted"
                    >
                      View <ExternalLink className="h-3 w-3" />
                    </a>
                    {docUploadEditable && doc.reviewStatus !== "approved" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={deleteDocMutation.isPending}
                        onClick={() => deleteDocMutation.mutate(doc.id)}
                        className="h-7 px-2 text-rose-600 hover:text-rose-700"
                        title="Remove document"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

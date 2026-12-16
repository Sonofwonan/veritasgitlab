import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  ArrowLeftRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileCheck2,
  Globe2,
  Landmark,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { LayoutShell } from "@/components/layout-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InfoTip } from "@/components/ui/info-tip";
import { FundsAccessNotice } from "@/components/fees/funds-access-notice";
import { InstitutionalTransferModal } from "@/components/institutional-transfer-modal";
import { RecurringTransfersPanel } from "@/components/recurring-transfers-panel";
import { AddressLookupInput } from "@/components/address-lookup";
import { TransactionDetailModal, type TransactionDetailItem } from "@/components/transaction-detail-modal";
import { currencyToDefaultCountryIso } from "@shared/address-lookup";
import { useAuth } from "@/hooks/use-auth";
import {
  useAccounts,
  useCreatePayee,
  useDeletePayee,
  usePayees,
  usePayment,
  usePortfolioTransactions,
  useTransfer,
} from "@/hooks/use-finances";
import { useFundsAccess } from "@/hooks/use-funds-access";
import { useClientControls } from "@/hooks/use-client-controls";
import { useActiveLiquidation } from "@/hooks/use-liquidation-status";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { accountLabel, maskAccountNumber, transactionDate } from "@shared/account-display";
import {
  BALANCE_CURRENCIES,
  BALANCE_CURRENCY_INFO,
  accountCurrency,
  clientBalanceCurrency,
  formatBalance,
  isBalanceCurrency,
  type BalanceCurrency,
} from "@shared/balance-currency";
import { destinationCountryName } from "@shared/institutional-destination";
import { formatOnboardingLabel, ONBOARDING_COUNTRIES } from "@shared/onboarding-options";
import { formatBankingAmountOnBlur, getBeneficiaryFieldHints, validateBeneficiaryDetails, validateEntityName, validatePositiveAmount } from "@shared/banking-validation";
import type { StandingFrequency, StandingOrderRecord } from "@shared/wealth-automation";

type TransferTab = "wire" | "deposit" | "internal" | "standing" | "institutional";

const FUNDING_METHODS = [
  "Domestic Bank Wire",
  "International Wire (SWIFT)",
  "EFT / ACH Transfer",
  "Institutional Rollover",
];

function parseTabFromLocation(
  needsInitialDeposit: boolean,
  features: {
    canWireExternal: boolean;
    canTransferInternal: boolean;
    canInstitutionalTransfer: boolean;
  },
): TransferTab {
  if (needsInitialDeposit) return "deposit";
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const tab = params.get("tab");
  if (tab === "wire" && features.canWireExternal) return "wire";
  if (tab === "internal" && features.canTransferInternal) return "internal";
  if (tab === "standing" && features.canTransferInternal) return "standing";
  if (tab === "institutional" && features.canInstitutionalTransfer) return "institutional";
  if (features.canWireExternal) return "wire";
  if (features.canTransferInternal) return "internal";
  if (features.canInstitutionalTransfer) return "institutional";
  return "wire";
}

function StatusLabel({ status }: { status: string }) {
  const tone =
    status === "completed" || status === "approved"
      ? "text-emerald-700 dark:text-emerald-400"
      : status === "failed" || status === "rejected"
        ? "text-rose-700 dark:text-rose-400"
        : "text-amber-700 dark:text-amber-400";
  const label =
    status === "pending_approval"
      ? "Pending Verification"
      : status === "failed"
        ? "Declined"
        : status === "under_review"
          ? "Under Review"
          : status.replace(/_/g, " ");
  return (
    <span className={`text-xs font-semibold capitalize whitespace-nowrap ${tone}`}>
      {label}
    </span>
  );
}

export default function TransfersPage() {
  const { user } = useAuth();
  const { features } = useClientControls();
  const [location, setLocation] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const access = useFundsAccess();
  const displayCurrency = clientBalanceCurrency(user);

  const initialDepositRequired = user?.initialDepositStatus === "required";
  const initialDepositPending = user?.initialDepositStatus === "pending_review";
  const needsInitialDeposit = initialDepositRequired || initialDepositPending;
  const kycRequired = Boolean(user?.kycStatus && user.kycStatus !== "verified");
  const hasAnyTransferChannel =
    features.canWireExternal || features.canTransferInternal || features.canInstitutionalTransfer;

  const { data: accounts, isLoading: loadingAccounts } = useAccounts();
  const { data: payees = [], isLoading: loadingPayees } = usePayees();
  const { data: portfolioTxns = [], isLoading: loadingTxns } = usePortfolioTransactions();
  const createPayee = useCreatePayee();
  const deletePayee = useDeletePayee();
  const paymentMutation = usePayment();
  const transferMutation = useTransfer();

  const { transfers: _institutionalTransferRaw, statusUnavailable } = useActiveLiquidation();
  const institutionalTransfersList = _institutionalTransferRaw.filter((t: any) => t.status !== "rejected");

  const visibleAccounts = useMemo(
    () => (accounts || []).filter((a: any) => !a.isHiddenFromClient),
    [accounts],
  );

  const [activeTab, setActiveTab] = useState<TransferTab>(() => parseTabFromLocation(needsInitialDeposit, features));
  const [showInstTransferModal, setShowInstTransferModal] = useState(false);

  useEffect(() => {
    if (!needsInitialDeposit && !hasAnyTransferChannel) {
      setLocation("/dashboard");
    }
  }, [needsInitialDeposit, hasAnyTransferChannel, setLocation]);

  useEffect(() => {
    setActiveTab(parseTabFromLocation(needsInitialDeposit, features));
  }, [location, needsInitialDeposit, features]);

  // Wire & International Transfer form state
  const [wireSourceId, setWireSourceId] = useState<string>("");
  const [wireType, setWireType] = useState<"domestic" | "international">(
    features.canWireDomestic ? "domestic" : "international",
  );
  const [wirePayeeId, setWirePayeeId] = useState<string>("");
  const [wireTargetCurrency, setWireTargetCurrency] = useState<BalanceCurrency>(displayCurrency);
  const [wireAmount, setWireAmount] = useState<string>("");
  const [wireReference, setWireReference] = useState<string>("");
  const [wireDescription, setWireDescription] = useState<string>("");

  // Add Beneficiary modal state
  const [payeeModalOpen, setPayeeModalOpen] = useState(false);
  const [payeeScope, setPayeeScope] = useState<"domestic" | "international">(
    features.canWireDomestic ? "domestic" : "international",
  );
  const [payeeName, setPayeeName] = useState("");
  const [payeeType, setPayeeType] = useState<"individual" | "business">("individual");
  const [payeeCountry, setPayeeCountry] = useState("United States");
  const [payeeCurrency, setPayeeCurrency] = useState<BalanceCurrency>("USD");
  const [payeeBankName, setPayeeBankName] = useState("");
  const [payeeAccountNumber, setPayeeAccountNumber] = useState("");
  const [payeeRoutingNumber, setPayeeRoutingNumber] = useState("");
  const [payeeAddressLine1, setPayeeAddressLine1] = useState("");
  const [payeeAddressLine2, setPayeeAddressLine2] = useState("");
  const [payeeCity, setPayeeCity] = useState("");
  const [payeeStateProvince, setPayeeStateProvince] = useState("");
  const [payeePostalCode, setPayeePostalCode] = useState("");
  const [payeeRegId, setPayeeRegId] = useState("");
  const [payeeContactPerson, setPayeeContactPerson] = useState("");
  const [payeeFormError, setPayeeFormError] = useState("");

  // Initial Deposit form state
  const [depositAccountId, setDepositAccountId] = useState<string>("");
  const [depositMethod, setDepositMethod] = useState<string>(FUNDING_METHODS[0]);
  const [depositBankName, setDepositBankName] = useState<string>("");
  const [depositAmount, setDepositAmount] = useState<string>("");
  const [depositReference, setDepositReference] = useState<string>("");

  // Internal Account Transfer form state
  const [internalFromId, setInternalFromId] = useState<string>("");
  const [internalToId, setInternalToId] = useState<string>("");
  const [internalAmount, setInternalAmount] = useState<string>("");

  // Standing Order & Payee Micro-Deposit & Transaction Modal state
  const [standingFromId, setStandingFromId] = useState<string>("");
  const [standingToId, setStandingToId] = useState<string>("");
  const [standingAmount, setStandingAmount] = useState<string>("");
  const [standingFreq, setStandingFreq] = useState<StandingFrequency>("monthly");
  const [standingStartDate, setStandingStartDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [standingMemo, setStandingMemo] = useState<string>("");
  const [verifyOpenPayeeId, setVerifyOpenPayeeId] = useState<number | null>(null);
  const [microAmt1, setMicroAmt1] = useState("");
  const [microAmt2, setMicroAmt2] = useState("");
  const [selectedTxn, setSelectedTxn] = useState<TransactionDetailItem | null>(null);

  const { data: standingOrders = [], isLoading: loadingStanding } = useQuery<StandingOrderRecord[]>({
    queryKey: ["/api/standing-orders"],
    queryFn: async () => (await apiRequest("GET", "/api/standing-orders")).json(),
    enabled: Boolean(user && !needsInitialDeposit && features.canTransferInternal),
  });

  const { data: payeeVerifications = [] } = useQuery<Array<{
    payeeId: number;
    status: "pending" | "verified" | "locked";
    attempts: number;
  }>>({
    queryKey: ["/api/payees/verifications"],
    queryFn: async () => (await apiRequest("GET", "/api/payees/verifications")).json(),
    enabled: Boolean(user && !needsInitialDeposit),
  });

  const verificationByPayeeId = useMemo(() => {
    const m = new Map<number, { status: "pending" | "verified" | "locked"; attempts: number }>();
    for (const v of payeeVerifications) m.set(v.payeeId, v);
    return m;
  }, [payeeVerifications]);

  const createStandingOrder = useMutation({
    mutationFn: async (payload: {
      fromAccountId: number;
      toAccountId: number;
      amount: string;
      frequency: StandingFrequency;
      startDate?: string;
      memo?: string;
    }) => (await apiRequest("POST", "/api/standing-orders", payload)).json(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/standing-orders"] });
      setStandingAmount("");
      setStandingMemo("");
      toast({ title: "Standing order scheduled", description: "Recurring transfer rule is now active." });
    },
    onError: (err: any) => toast({ title: "Could not schedule standing order", description: err.message, variant: "destructive" }),
  });

  const toggleStandingOrder = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "active" | "paused" | "cancelled" }) =>
      (await apiRequest("PATCH", `/api/standing-orders/${id}`, { status })).json(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["/api/standing-orders"] }),
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const deleteStandingOrder = useMutation({
    mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/standing-orders/${id}`)).json(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/standing-orders"] });
      toast({ title: "Standing order removed" });
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const initiatePayeeVerify = useMutation({
    mutationFn: async (payeeId: number) => (await apiRequest("POST", `/api/payees/${payeeId}/verify-initiate`, {})).json(),
    onSuccess: (data: any, payeeId) => {
      qc.invalidateQueries({ queryKey: ["/api/payees/verifications"] });
      qc.invalidateQueries({ queryKey: ["/api/notifications"] });
      setVerifyOpenPayeeId(payeeId);
      toast({
        title: "Micro-deposits initiated",
        description: data?.hint || "Check your alert inbox for the two test cent amounts to confirm ownership.",
      });
    },
    onError: (err: any) => toast({ title: "Verification failed", description: err.message, variant: "destructive" }),
  });

  const confirmPayeeVerify = useMutation({
    mutationFn: async ({ payeeId, amount1, amount2 }: { payeeId: number; amount1: number; amount2: number }) =>
      (await apiRequest("POST", `/api/payees/${payeeId}/verify-confirm`, { amount1, amount2 })).json(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/payees/verifications"] });
      qc.invalidateQueries({ queryKey: ["/api/payees"] });
      setVerifyOpenPayeeId(null);
      setMicroAmt1("");
      setMicroAmt2("");
      toast({ title: "Beneficiary verified", description: "Micro-deposit ownership confirmed." });
    },
    onError: (err: any) => toast({ title: "Verification failed", description: err.message, variant: "destructive" }),
  });

  useEffect(() => {
    if (!features.canWireDomestic && features.canWireInternational && wireType === "domestic") {
      setWireType("international");
    } else if (!features.canWireInternational && features.canWireDomestic && wireType === "international") {
      setWireType("domestic");
    }
  }, [features.canWireDomestic, features.canWireInternational, wireType]);

  useEffect(() => {
    if (visibleAccounts.length === 0) return;
    const primaryId = String(visibleAccounts[0].id);
    if (!wireSourceId || !visibleAccounts.some(a => String(a.id) === wireSourceId)) setWireSourceId(primaryId);
    if (!depositAccountId || !visibleAccounts.some(a => String(a.id) === depositAccountId)) setDepositAccountId(primaryId);
    if (!internalFromId || !visibleAccounts.some(a => String(a.id) === internalFromId)) setInternalFromId(primaryId);
    if (!standingFromId || !visibleAccounts.some(a => String(a.id) === standingFromId)) setStandingFromId(primaryId);
    if ((!internalToId || !visibleAccounts.some(a => String(a.id) === internalToId)) && visibleAccounts.length > 1) {
      setInternalToId(String(visibleAccounts[1].id));
    }
    if ((!standingToId || !visibleAccounts.some(a => String(a.id) === standingToId)) && visibleAccounts.length > 1) {
      setStandingToId(String(visibleAccounts[1].id));
    }
  }, [visibleAccounts, wireSourceId, depositAccountId, internalFromId, internalToId, standingFromId, standingToId]);

  const selectedWireSource = useMemo(
    () => visibleAccounts.find((a: any) => String(a.id) === wireSourceId) || null,
    [visibleAccounts, wireSourceId],
  );
  const wireSourceCurrency = selectedWireSource ? accountCurrency(selectedWireSource, user) : displayCurrency;
  const wireSourceBlocked = Boolean((selectedWireSource as any)?.isFrozen || (selectedWireSource as any)?.blockOutgoingTransfers);

  const selectedDepositAccount = useMemo(
    () => visibleAccounts.find((a: any) => String(a.id) === depositAccountId) || visibleAccounts[0] || null,
    [visibleAccounts, depositAccountId],
  );
  const depositCurrency = selectedDepositAccount ? accountCurrency(selectedDepositAccount, user) : displayCurrency;

  const selectedInternalFrom = useMemo(
    () => visibleAccounts.find((a: any) => String(a.id) === internalFromId) || null,
    [visibleAccounts, internalFromId],
  );
  const selectedInternalTo = useMemo(
    () => visibleAccounts.find((a: any) => String(a.id) === internalToId) || null,
    [visibleAccounts, internalToId],
  );
  const internalFromCurrency = selectedInternalFrom ? accountCurrency(selectedInternalFrom, user) : displayCurrency;
  const internalToCurrency = selectedInternalTo ? accountCurrency(selectedInternalTo, user) : displayCurrency;
  const internalFromBlocked = Boolean((selectedInternalFrom as any)?.isFrozen || (selectedInternalFrom as any)?.blockOutgoingTransfers);
  const internalToFrozen = Boolean((selectedInternalTo as any)?.isFrozen);

  const selectedPayee = useMemo(
    () => payees.find((p: any) => String(p.id) === wirePayeeId) || null,
    [payees, wirePayeeId],
  );

  // Sync wire settlement currency only for international wires
  useEffect(() => {
    if (wireType === "domestic") {
      setWireTargetCurrency(wireSourceCurrency);
    } else if (selectedPayee && isBalanceCurrency(selectedPayee.currency)) {
      setWireTargetCurrency(selectedPayee.currency);
    }
  }, [wireType, selectedPayee, wireSourceCurrency]);

  const isFxSplitCreditLeg = (t: any) =>
    t?.transactionType === "transfer" &&
    (t?.fromAccountId === null || t?.fromAccountId === undefined) &&
    typeof t?.description === "string" &&
    /\(Credit\)$/i.test(t.description);

  const wireHistory = useMemo(
    () =>
      (portfolioTxns || []).filter(
        (t: any) => t.transactionType === "payment" || t.transactionType === "withdrawal",
      ),
    [portfolioTxns],
  );

  const depositHistory = useMemo(
    () =>
      (portfolioTxns || []).filter(
        (t: any) =>
          t.transactionType === "transfer" &&
          (t.fromAccountId === null || t.fromAccountId === undefined) &&
          !isFxSplitCreditLeg(t),
      ),
    [portfolioTxns],
  );

  const internalHistory = useMemo(
    () =>
      (portfolioTxns || []).filter(
        (t: any) =>
          t.transactionType === "transfer" &&
          ((t.fromAccountId !== null && t.fromAccountId !== undefined) || isFxSplitCreditLeg(t)),
      ),
    [portfolioTxns],
  );

  const cleanedInternalAmtNum = useMemo(() => {
    const n = Number(internalAmount.replace(/,/g, "").trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [internalAmount]);

  const isInternalCrossCurrency = Boolean(
    internalFromId &&
      internalToId &&
      internalFromId !== internalToId &&
      internalFromCurrency !== internalToCurrency,
  );

  const { data: internalFxPreview, isFetching: loadingInternalFx } = useQuery<{
    from: string;
    to: string;
    rate: number | null;
    convertedAmount: number | null;
    available: boolean;
  }>({
    queryKey: ["/api/fx/rate", "internal", internalFromCurrency, internalToCurrency, cleanedInternalAmtNum ?? 1],
    queryFn: async () => {
      const amtParam = cleanedInternalAmtNum ?? 1;
      const res = await fetch(
        `/api/fx/rate?from=${encodeURIComponent(internalFromCurrency)}&to=${encodeURIComponent(internalToCurrency)}&amount=${encodeURIComponent(String(amtParam))}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to fetch live FX rate");
      return res.json();
    },
    enabled: activeTab === "internal" && isInternalCrossCurrency,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const cleanedWireAmtNum = useMemo(() => {
    const n = Number(wireAmount.replace(/,/g, "").trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [wireAmount]);

  const isWireCrossCurrency = Boolean(
    wireType === "international" && wireTargetCurrency !== wireSourceCurrency,
  );

  const { data: wireFxPreview, isFetching: loadingWireFx } = useQuery<{
    from: string;
    to: string;
    rate: number | null;
    convertedAmount: number | null;
    available: boolean;
  }>({
    queryKey: ["/api/fx/rate", "wire", wireSourceCurrency, wireTargetCurrency, cleanedWireAmtNum ?? 1],
    queryFn: async () => {
      const amtParam = cleanedWireAmtNum ?? 1;
      const res = await fetch(
        `/api/fx/rate?from=${encodeURIComponent(wireSourceCurrency)}&to=${encodeURIComponent(wireTargetCurrency)}&amount=${encodeURIComponent(String(amtParam))}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to fetch live FX rate");
      return res.json();
    },
    enabled: activeTab === "wire" && isWireCrossCurrency,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const accountById = useMemo(() => {
    const map = new Map<number, any>();
    (accounts || []).forEach(a => map.set(a.id, a));
    return map;
  }, [accounts]);

  const displayAmount = (val: unknown, curr: BalanceCurrency = displayCurrency) =>
    features.forceHideBalances ? "••••••" : formatBalance(val as any, curr);

  const selectTab = (tab: TransferTab) => {
    if (needsInitialDeposit && tab !== "deposit") {
      toast({
        title: kycRequired ? "Verification Required" : "Activation Required",
        description: kycRequired
          ? "Complete KYC verification and your initial deposit first to unlock transfers."
          : "Complete your initial deposit first to unlock transfers.",
      });
      return;
    }
    setActiveTab(tab);
    window.history.replaceState({}, "", `/transfers?tab=${tab}`);
  };

  const beneficiaryHints = useMemo(
    () =>
      getBeneficiaryFieldHints(
        payeeScope,
        payeeScope === "domestic" ? "Domestic" : payeeCountry,
        payeeScope === "domestic" ? wireSourceCurrency : payeeCurrency,
      ),
    [payeeScope, payeeCountry, wireSourceCurrency, payeeCurrency],
  );

  const openAddBeneficiaryModal = () => {
    const initialScope =
      wireType === "domestic" && features.canWireDomestic
        ? "domestic"
        : features.canWireInternational
          ? "international"
          : "domestic";
    setPayeeScope(initialScope);
    setPayeeFormError("");
    setPayeeModalOpen(true);
  };

  const handleCreatePayee = async (e: React.FormEvent) => {
    e.preventDefault();
    setPayeeFormError("");
    const validation = validateBeneficiaryDetails({
      scope: payeeScope,
      type: payeeType,
      name: payeeName,
      country: payeeScope === "domestic" ? "Domestic" : payeeCountry,
      currency: payeeScope === "domestic" ? wireSourceCurrency : payeeCurrency,
      bankName: payeeBankName,
      accountNumber: payeeAccountNumber,
      routingNumber: payeeRoutingNumber,
      addressLine1: payeeAddressLine1,
      addressLine2: payeeAddressLine2,
      city: payeeCity,
      stateProvince: payeeStateProvince,
      postalCode: payeePostalCode,
      businessRegistrationId: payeeRegId,
      contactPerson: payeeContactPerson,
      requireAddress: true,
    });
    if (!validation.valid) {
      setPayeeFormError(validation.message || "Please verify all bank, routing, and address details.");
      return;
    }
    try {
      const created = await createPayee.mutateAsync({
        name: payeeName.trim(),
        type: payeeType,
        country: payeeScope === "domestic" ? "Domestic" : payeeCountry,
        currency: payeeScope === "domestic" ? wireSourceCurrency : payeeCurrency,
        bankName: payeeBankName.trim(),
        accountNumber: validation.accountNumber || payeeAccountNumber.trim(),
        routingNumber: validation.routingNumber || payeeRoutingNumber.trim(),
        addressLine1: validation.address.addressLine1,
        addressLine2: validation.address.addressLine2 || undefined,
        city: validation.address.city,
        stateProvince: validation.address.stateProvince || undefined,
        postalCode: validation.address.postalCode,
        ...(payeeType === "business"
          ? {
              businessRegistrationId: validation.address.businessRegistrationId || undefined,
              contactPerson: validation.address.contactPerson || undefined,
            }
          : {}),
      });
      setPayeeModalOpen(false);
      setWirePayeeId(String(created.id));
      setPayeeName("");
      setPayeeBankName("");
      setPayeeAccountNumber("");
      setPayeeRoutingNumber("");
      setPayeeAddressLine1("");
      setPayeeAddressLine2("");
      setPayeeCity("");
      setPayeeStateProvince("");
      setPayeePostalCode("");
      setPayeeRegId("");
      setPayeeContactPerson("");
      setPayeeFormError("");
      toast({
        title: created?.status === "approved" ? "Beneficiary Approved" : "Beneficiary Saved",
        description:
          created?.status === "approved"
            ? `${created.name} has been saved and approved for immediate wire use.`
            : `${created.name} added and queued for review.`,
      });
    } catch (err: any) {
      const msg = err?.message || "Please verify all bank, routing, and address details.";
      setPayeeFormError(msg);
      toast({
        title: "Could Not Save Beneficiary",
        description: msg,
        variant: "destructive",
      });
    }
  };

  const handleSubmitWire = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wireSourceId || !wirePayeeId) {
      toast({
        title: "Missing Wire Details",
        description: "Select a source account and destination beneficiary.",
        variant: "destructive",
      });
      return;
    }
    if (wireSourceBlocked) {
      toast({
        title: "Account Restricted",
        description: (selectedWireSource as any)?.isFrozen
          ? "Outgoing wires are disabled while this account is frozen."
          : "Outgoing transfers are paused on the selected account.",
        variant: "destructive",
      });
      return;
    }
    if (selectedPayee?.status === "rejected") {
      toast({
        title: "Beneficiary Declined",
        description: "This beneficiary cannot receive wire transfers.",
        variant: "destructive",
      });
      return;
    }
    const activeWireCap = [features.dailyWireLimit, features.maxSingleWireAmount].filter(
      (n): n is number => typeof n === "number" && Number.isFinite(n),
    );
    const maxAllowedWire = activeWireCap.length > 0 ? Math.min(...activeWireCap) : undefined;
    const amtCheck = validatePositiveAmount(wireAmount, {
      label: "Wire amount",
      max: maxAllowedWire,
    });
    if (!amtCheck.valid) {
      toast({
        title: "Invalid Wire Amount",
        description: amtCheck.message,
        variant: "destructive",
      });
      return;
    }
    if (features.requireWireReference && !wireReference.trim()) {
      toast({
        title: "Wire Reference Required",
        description: "Enter a wire reference before submitting this instruction.",
        variant: "destructive",
      });
      return;
    }
    setWireAmount(amtCheck.formatted);
    try {
      const created = await paymentMutation.mutateAsync({
        fromAccountId: Number(wireSourceId),
        payeeId: Number(wirePayeeId),
        amount: amtCheck.canonical,
        wireType,
        targetCurrency: wireType === "domestic" ? wireSourceCurrency : wireTargetCurrency,
        reference: wireReference.trim() || undefined,
        description: wireDescription.trim() || undefined,
      });
      setWireAmount("");
      setWireReference("");
      setWireDescription("");
      toast({
        title: created?.status === "completed" ? "Wire Transfer Completed" : "Wire Request Submitted",
        description:
          created?.status === "completed"
            ? "Funds have been disbursed to your beneficiary."
            : "Pending administrative verification.",
      });
    } catch (err: any) {
      toast({
        title: "Wire Request Failed",
        description: err?.message || "Unable to submit wire transfer.",
        variant: "destructive",
      });
    }
  };

  const handleSubmitDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = depositAccountId || (visibleAccounts[0] ? String(visibleAccounts[0].id) : "");
    if (!targetId) {
      toast({
        title: "Account Unavailable",
        description: "No destination account found.",
        variant: "destructive",
      });
      return;
    }
    const bankCheck = validateEntityName(depositBankName, "Originating bank");
    if (!bankCheck.valid) {
      toast({
        title: "Invalid Bank Name",
        description: bankCheck.message,
        variant: "destructive",
      });
      return;
    }
    const amtCheck = validatePositiveAmount(depositAmount, { label: "Deposit amount" });
    if (!amtCheck.valid) {
      toast({
        title: "Invalid Deposit Amount",
        description: amtCheck.message,
        variant: "destructive",
      });
      return;
    }
    setDepositAmount(amtCheck.formatted);
    try {
      await transferMutation.mutateAsync({
        fromAccountId: -1,
        toAccountId: Number(targetId),
        amount: amtCheck.canonical,
        fundingMethod: depositMethod,
        senderBankName: bankCheck.normalized,
        senderReference: depositReference.trim() || undefined,
      });
      setDepositAmount("");
      setDepositBankName("");
      setDepositReference("");
      toast({
        title: "Initial Deposit Submitted",
        description: "Pending administrative verification.",
      });
    } catch (err: any) {
      toast({
        title: "Deposit Failed",
        description: err?.message || "Enter a valid deposit amount.",
        variant: "destructive",
      });
    }
  };

  const handleSubmitInternalTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!internalFromId || !internalToId || internalFromId === internalToId) {
      toast({
        title: "Select Two Distinct Accounts",
        description: "Choose different source and destination accounts.",
        variant: "destructive",
      });
      return;
    }
    if (internalFromBlocked || internalToFrozen) {
      toast({
        title: "Account Restricted",
        description: "Transfers cannot be executed while a selected account is frozen or restricted.",
        variant: "destructive",
      });
      return;
    }
    const amtCheck = validatePositiveAmount(internalAmount, {
      label: "Transfer amount",
      max: features.dailyInternalTransferLimit ?? undefined,
    });
    if (!amtCheck.valid) {
      toast({
        title: "Invalid Transfer Amount",
        description: amtCheck.message,
        variant: "destructive",
      });
      return;
    }
    setInternalAmount(amtCheck.formatted);
    try {
      const created = await transferMutation.mutateAsync({
        fromAccountId: Number(internalFromId),
        toAccountId: Number(internalToId),
        amount: amtCheck.canonical,
      });
      setInternalAmount("");
      toast({
        title: created?.status === "pending" ? "Internal Transfer Submitted" : "Internal Transfer Recorded",
        description:
          (created as any)?.note ||
          (created?.status === "pending"
            ? "Queued for administrative approval before balances update."
            : "Account balances updated."),
      });
    } catch (err: any) {
      toast({
        title: "Internal Transfer Failed",
        description: err?.message || "Could not complete internal transfer.",
        variant: "destructive",
      });
    }
  };

  if (!needsInitialDeposit && !hasAnyTransferChannel) {
    return null;
  }

  if (loadingAccounts) {
    return (
      <LayoutShell>
        <div className="flex items-center justify-center min-h-[50vh]">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
        </div>
      </LayoutShell>
    );
  }

  const tabs: Array<{ id: TransferTab; label: string; icon: any }> = (needsInitialDeposit
    ? [
        { id: "deposit" as const, label: "Initial Deposit", icon: Landmark },
        ...(features.canWireExternal ? [{ id: "wire" as const, label: "Wire & International", icon: Globe2 }] : []),
        ...(features.canTransferInternal ? [{ id: "internal" as const, label: "Internal Transfer", icon: ArrowLeftRight }] : []),
        ...(features.canTransferInternal ? [{ id: "standing" as const, label: "Standing Orders", icon: CalendarClock }] : []),
        ...(features.canInstitutionalTransfer ? [{ id: "institutional" as const, label: "Institutional", icon: Building2 }] : []),
      ]
    : [
        ...(features.canWireExternal ? [{ id: "wire" as const, label: "Wire & International", icon: Globe2 }] : []),
        ...(features.canTransferInternal ? [{ id: "internal" as const, label: "Internal Transfer", icon: ArrowLeftRight }] : []),
        ...(features.canTransferInternal ? [{ id: "standing" as const, label: "Standing Orders", icon: CalendarClock }] : []),
        ...(features.canInstitutionalTransfer ? [{ id: "institutional" as const, label: "Institutional", icon: Building2 }] : []),
      ]);

  const fieldClass = "w-full h-10 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";
  const labelClass = "text-xs font-medium text-slate-600 dark:text-muted-foreground block";

  return (
    <LayoutShell>
      <FundsAccessNotice />
      <div className="space-y-5">
        <header className="px-0.5">
          <div className="flex items-center gap-2.5">
            <h1 className="font-sans text-[28px] sm:text-[32px] font-semibold tracking-tight text-slate-900 dark:text-foreground">
              {needsInitialDeposit ? "Account Activation" : "Transfers & Wires"}
            </h1>
            <InfoTip
              label="Transfer overview"
              content={
                needsInitialDeposit
                  ? kycRequired
                    ? "Complete KYC identity verification first, then submit your initial funding deposit to unlock full account access."
                    : "Submit your initial funding deposit for administrative verification to unlock wires, additional accounts, and investing."
                  : "Initiate domestic or international SWIFT wires, transfer funds between accounts, or request an institutional portfolio transfer."
              }
            />
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">
            {needsInitialDeposit
              ? kycRequired
                ? "Step 1: Complete KYC verification · Step 2: Submit your initial funding deposit"
                : "Complete your initial funding deposit to unlock external wires and investing"
              : "Domestic and SWIFT wire payments, internal transfers, and institutional custody movements"}
          </p>
        </header>

        {/* Segmented Navigation Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 dark:border-border" role="tablist" aria-label="Transfer channels">
          {tabs.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            const lockedTab = needsInitialDeposit && id !== "deposit";
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-disabled={lockedTab}
                onClick={() => selectTab(id)}
                data-testid={`tab-transfer-${id}`}
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? "border-[var(--site-brand)] dark:border-primary text-slate-900 dark:text-foreground"
                    : lockedTab
                      ? "border-transparent text-slate-400 dark:text-muted-foreground/45 cursor-not-allowed"
                      : "border-transparent text-slate-500 dark:text-muted-foreground hover:text-slate-900 dark:hover:text-foreground"
                }`}
              >
                {lockedTab ? <Lock className="w-3.5 h-3.5" /> : <Icon className="w-3.5 h-3.5" />}
                {label}
              </button>
            );
          })}
        </div>

        {/* ── TAB 1: WIRE & INTERNATIONAL TRANSFERS (Activated clients only) ── */}
        {!needsInitialDeposit && activeTab === "wire" && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)] gap-5 items-start">
              <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                <CardHeader className="pb-4 border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                  <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
                    <Send className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
                    Wire Transfer
                    <InfoTip
                      label="Wire transfer policy"
                      content={
                        features.autoApproveWires
                          ? "Domestic wires settle in your account currency. International SWIFT wires allow currency selection. Transfers to verified beneficiaries settle immediately within your limits."
                          : "Domestic wires settle in your account currency. International SWIFT wires allow currency selection. Funds are only debited after administrative verification."
                      }
                    />
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-5 sm:p-6">
                  <form onSubmit={handleSubmitWire} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label htmlFor="wire-source-account" className={labelClass}>
                          From Account
                        </label>
                        <select
                          id="wire-source-account"
                          value={wireSourceId}
                          onChange={e => setWireSourceId(e.target.value)}
                          className={fieldClass}
                          data-testid="select-wire-source"
                          required
                        >
                          <option value="">Select account</option>
                          {visibleAccounts.map(acc => (
                            <option key={acc.id} value={acc.id}>
                              {accountLabel(acc)} ({displayAmount(acc.balance, accountCurrency(acc, user))})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="wire-channel" className={labelClass}>
                          Channel
                        </label>
                        <select
                          id="wire-channel"
                          value={wireType}
                          onChange={e => setWireType(e.target.value === "international" ? "international" : "domestic")}
                          className={fieldClass}
                          data-testid="select-wire-channel"
                        >
                          {features.canWireDomestic && <option value="domestic">Domestic Wire</option>}
                          {features.canWireInternational && <option value="international">International Wire (SWIFT)</option>}
                        </select>
                      </div>
                    </div>

                    {wireSourceBlocked && (
                      <div className="rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                        <p className="font-semibold">
                          {(selectedWireSource as any)?.isFrozen
                            ? "Selected account is frozen."
                            : "Outgoing transfers are paused on this account."}
                        </p>
                        {(selectedWireSource as any)?.statusNote && (
                          <p className="mt-0.5 opacity-90">{(selectedWireSource as any).statusNote}</p>
                        )}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="wire-beneficiary" className={labelClass}>
                          Beneficiary
                        </label>
                        {features.canAddBeneficiaries && (() => {
                          const activeCount = payees.filter((p: any) => p.status !== "rejected").length;
                          const capReached =
                            features.maxSavedBeneficiaries !== null && activeCount >= features.maxSavedBeneficiaries;
                          return (
                            <button
                              type="button"
                              disabled={capReached}
                              onClick={openAddBeneficiaryModal}
                              className="text-xs font-medium text-[var(--site-brand)] dark:text-primary hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                              data-testid="button-open-add-beneficiary"
                            >
                              {capReached
                                ? `Limit reached (${activeCount}/${features.maxSavedBeneficiaries})`
                                : "+ Add Beneficiary"}
                            </button>
                          );
                        })()}
                      </div>
                      <select
                        id="wire-beneficiary"
                        value={wirePayeeId}
                        onChange={e => setWirePayeeId(e.target.value)}
                        className={fieldClass}
                        data-testid="select-wire-beneficiary"
                        required
                      >
                        <option value="">Select beneficiary</option>
                        {payees.map((p: any) => (
                          <option key={p.id} value={p.id}>
                            {p.name} — {p.bankName || "Bank"}
                            {p.country && p.country !== "Domestic" ? ` (${p.country} · ${p.currency || displayCurrency})` : ""}
                            {p.status === "approved"
                              ? ""
                              : p.status === "rejected"
                                ? " · Declined"
                                : " · Pending"}
                          </option>
                        ))}
                      </select>
                      {selectedPayee?.status === "pending_approval" && (
                        <p className="text-xs text-amber-700 dark:text-amber-300">
                          Beneficiary pending verification.
                        </p>
                      )}
                      {selectedPayee?.status === "rejected" && (
                        <p className="text-xs text-destructive">
                          Beneficiary declined.
                        </p>
                      )}
                    </div>

                    <div className={wireType === "international" ? "grid grid-cols-1 sm:grid-cols-2 gap-4" : ""}>
                      {wireType === "international" && (
                        <div className="space-y-1.5">
                          <label htmlFor="wire-currency" className={labelClass}>
                            Settlement Currency
                          </label>
                          <select
                            id="wire-currency"
                            value={wireTargetCurrency}
                            onChange={e => {
                              if (isBalanceCurrency(e.target.value)) setWireTargetCurrency(e.target.value);
                            }}
                            className={fieldClass}
                            data-testid="select-wire-currency"
                          >
                            {BALANCE_CURRENCIES.map(code => (
                              <option key={code} value={code}>
                                {code} — {BALANCE_CURRENCY_INFO[code].name} ({BALANCE_CURRENCY_INFO[code].symbol})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <label htmlFor="wire-amount" className={labelClass}>
                          Amount ({wireSourceCurrency})
                        </label>
                        <Input
                          id="wire-amount"
                          type="text"
                          inputMode="decimal"
                          value={wireAmount}
                          onChange={e => setWireAmount(e.target.value)}
                          onBlur={() => setWireAmount(prev => formatBankingAmountOnBlur(prev))}
                          placeholder="0.00"
                          className="h-10 rounded-md border-slate-200 dark:border-border font-sans tabular-nums"
                          data-testid="input-wire-amount"
                          required
                        />
                        {(features.dailyWireLimit !== null || features.maxSingleWireAmount !== null) && (
                          <p className="text-xs text-slate-600 dark:text-muted-foreground">
                            {[
                              features.maxSingleWireAmount !== null &&
                                `Single-wire max: ${formatBalance(features.maxSingleWireAmount, wireSourceCurrency)}`,
                              features.dailyWireLimit !== null &&
                                `24h cap: ${formatBalance(features.dailyWireLimit, wireSourceCurrency)}`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        )}
                      </div>
                    </div>

                    {isWireCrossCurrency && (
                      <div
                        className="rounded-md border border-sky-200 dark:border-sky-800/60 bg-sky-50/80 dark:bg-sky-950/30 px-3.5 py-2.5 text-xs text-sky-900 dark:text-sky-200 flex flex-wrap items-center justify-between gap-2"
                        data-testid="wire-fx-preview"
                      >
                        <div>
                          <span className="font-semibold">Live Indicative FX:</span>{" "}
                          {loadingWireFx && !wireFxPreview?.rate ? (
                            "Fetching live exchange rate…"
                          ) : wireFxPreview?.available && wireFxPreview.rate ? (
                            <span className="font-mono">
                              1 {wireSourceCurrency} = {wireFxPreview.rate.toFixed(4)} {wireTargetCurrency}
                            </span>
                          ) : (
                            "Rate currently unavailable — wire amount will be held in source currency."
                          )}
                        </div>
                        {wireFxPreview?.available && wireFxPreview.rate && cleanedWireAmtNum ? (
                          <div className="font-mono font-semibold">
                            Est. Payout: {displayAmount(cleanedWireAmtNum * wireFxPreview.rate, wireTargetCurrency)}
                          </div>
                        ) : null}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label htmlFor="wire-reference" className={labelClass}>
                          Reference{" "}
                          <span className="text-slate-400 dark:text-muted-foreground/70">
                            ({features.requireWireReference ? "required" : "optional"})
                          </span>
                        </label>
                        <Input
                          id="wire-reference"
                          maxLength={120}
                          required={features.requireWireReference}
                          value={wireReference}
                          onChange={e => setWireReference(e.target.value)}
                          placeholder="INV-2026-041"
                          className="h-10 rounded-md border-slate-200 dark:border-border font-mono text-xs"
                          data-testid="input-wire-reference"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label htmlFor="wire-purpose" className={labelClass}>
                          Purpose <span className="text-slate-400 dark:text-muted-foreground/70">(optional)</span>
                        </label>
                        <Input
                          id="wire-purpose"
                          maxLength={200}
                          value={wireDescription}
                          onChange={e => setWireDescription(e.target.value)}
                          placeholder="Optional memo"
                          className="h-10 rounded-md border-slate-200 dark:border-border"
                          data-testid="input-wire-description"
                        />
                      </div>
                    </div>

                    <div className="pt-2 flex justify-end">
                      <Button
                        type="submit"
                        data-funds-action=""
                        disabled={access.blocked || wireSourceBlocked || paymentMutation.isPending || !wireSourceId || !wirePayeeId || selectedPayee?.status === "rejected"}
                        className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md whitespace-nowrap shrink-0"
                        data-testid="button-submit-wire"
                      >
                        {paymentMutation.isPending && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                        Submit Wire
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              {/* Saved Beneficiaries Sidebar */}
              <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5 flex flex-row items-center justify-between gap-2 space-y-0">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">
                      Beneficiaries
                      {features.maxSavedBeneficiaries !== null && (
                        <span className="ml-1.5 text-[11px] font-mono font-normal text-slate-500 dark:text-muted-foreground">
                          ({payees.filter((p: any) => p.status !== "rejected").length}/{features.maxSavedBeneficiaries})
                        </span>
                      )}
                    </CardTitle>
                    <InfoTip
                      label="Beneficiary review"
                      content={
                        features.autoApproveBeneficiaries
                          ? "Validated beneficiaries are approved immediately for wire transfers."
                          : "Recipients undergo compliance review before outgoing wires can be released."
                      }
                    />
                  </div>
                  {features.canAddBeneficiaries && (() => {
                    const activeCount = payees.filter((p: any) => p.status !== "rejected").length;
                    const capReached =
                      features.maxSavedBeneficiaries !== null && activeCount >= features.maxSavedBeneficiaries;
                    return (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={capReached}
                        onClick={openAddBeneficiaryModal}
                        className="rounded-md border-slate-200 dark:border-border bg-white dark:bg-card whitespace-nowrap shrink-0 text-xs gap-1"
                        data-testid="button-add-beneficiary-card"
                      >
                        <Plus className="w-3.5 h-3.5" /> {capReached ? "Limit Reached" : "Add"}
                      </Button>
                    );
                  })()}
                </CardHeader>
                <CardContent className="p-0">
                  {loadingPayees ? (
                    <p className="text-xs text-slate-500 dark:text-muted-foreground p-5">Loading…</p>
                  ) : payees.length === 0 ? (
                    <div className="py-10 px-5 text-center space-y-2">
                      <Globe2 className="w-6 h-6 text-slate-300 dark:text-muted-foreground/40 mx-auto" />
                      <p className="text-xs text-slate-500 dark:text-muted-foreground">No beneficiaries saved.</p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-border/60">
                      {payees.map((p: any) => {
                        const verif = verificationByPayeeId.get(p.id);
                        const isMicroVerified = verif?.status === "verified";
                        const isMicroLocked = verif?.status === "locked";
                        const isMicroPending = verif?.status === "pending";
                        const isFormOpen = verifyOpenPayeeId === p.id;
                        return (
                        <div key={p.id} className="px-5 py-3.5 space-y-2.5" data-testid={`beneficiary-row-${p.id}`}>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                                <span className="text-sm font-semibold text-slate-900 dark:text-foreground">{p.name}</span>
                                <span className="text-[11px] font-medium capitalize text-slate-500 dark:text-muted-foreground">
                                  {p.type === "business" ? "Business" : "Individual"}
                                </span>
                                {p.status !== "approved" && <StatusLabel status={p.status} />}
                                {isMicroVerified && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                                    <ShieldCheck className="w-3 h-3" /> Micro-Verified
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-muted-foreground">
                                {p.bankName || "—"}
                                {p.country && p.country !== "Domestic" ? ` · ${p.country} (${p.currency || displayCurrency})` : " · Domestic"}
                              </p>
                              <p className="text-xs font-mono text-slate-500 dark:text-muted-foreground">
                                Acct {maskAccountNumber(p.accountNumber || "")} {p.routingNumber ? `· ${p.routingNumber}` : ""}
                              </p>
                              {(p.addressLine1 || p.city || p.postalCode) && (
                                <p className="text-xs text-slate-500 dark:text-muted-foreground">
                                  {[p.addressLine1, p.addressLine2, p.city, p.stateProvince, p.postalCode].filter(Boolean).join(", ")}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {!isMicroVerified && !isMicroLocked && p.status !== "rejected" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-[11px]"
                                  disabled={initiatePayeeVerify.isPending}
                                  onClick={() => {
                                    if (isMicroPending) {
                                      setVerifyOpenPayeeId(isFormOpen ? null : p.id);
                                    } else {
                                      initiatePayeeVerify.mutate(p.id);
                                    }
                                  }}
                                  data-testid={`button-verify-payee-${p.id}`}
                                >
                                  {isMicroPending ? (isFormOpen ? "Hide Code" : "Enter Amounts") : "Verify Micro-Deposits"}
                                </Button>
                              )}
                              {features.canDeleteBeneficiaries && (
                                <button
                                  type="button"
                                  onClick={() => deletePayee.mutate(p.id)}
                                  disabled={deletePayee.isPending}
                                  aria-label={`Remove beneficiary ${p.name}`}
                                  className="text-slate-400 hover:text-destructive p-1.5 transition-colors shrink-0"
                                  data-testid={`button-delete-beneficiary-${p.id}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                          {isMicroLocked && (
                            <p className="text-[11px] text-rose-700 dark:text-rose-400">
                              Micro-deposit verification locked after maximum attempts. Contact support.
                            </p>
                          )}
                          {isFormOpen && !isMicroVerified && !isMicroLocked && (
                            <div className="rounded-md border border-slate-200 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3 space-y-2">
                              <p className="text-[11px] text-slate-600 dark:text-muted-foreground">
                                Enter the two test deposit amounts (in dollars, e.g. 0.14 and 0.37) from your alert inbox:
                              </p>
                              <div className="flex flex-wrap items-center gap-2">
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0.01"
                                  max="0.99"
                                  placeholder="0.14"
                                  value={microAmt1}
                                  onChange={(e) => setMicroAmt1(e.target.value)}
                                  className="h-8 w-24 text-xs font-mono"
                                  data-testid={`input-micro-amt1-${p.id}`}
                                />
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0.01"
                                  max="0.99"
                                  placeholder="0.37"
                                  value={microAmt2}
                                  onChange={(e) => setMicroAmt2(e.target.value)}
                                  className="h-8 w-24 text-xs font-mono"
                                  data-testid={`input-micro-amt2-${p.id}`}
                                />
                                <Button
                                  type="button"
                                  size="sm"
                                  className="h-8 text-xs"
                                  disabled={confirmPayeeVerify.isPending}
                                  onClick={() => {
                                    const a1 = Number(microAmt1);
                                    const a2 = Number(microAmt2);
                                    if (!(a1 > 0 && a1 < 1 && a2 > 0 && a2 < 1)) {
                                      toast({ title: "Enter two valid amounts between 0.01 and 0.99", variant: "destructive" });
                                      return;
                                    }
                                    confirmPayeeVerify.mutate({ payeeId: p.id, amount1: a1, amount2: a2 });
                                  }}
                                  data-testid={`button-confirm-payee-${p.id}`}
                                >
                                  Confirm
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Wire Request History */}
            <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
              <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5">
                <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
                  Wire Activity
                  <InfoTip label="Wire activity details" content="Click any wire entry to inspect its settlement timeline, download a PDF receipt, cancel a pending wire, or raise a dispute." />
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                {loadingTxns ? (
                  <p className="text-xs text-slate-500 dark:text-muted-foreground p-5">Loading…</p>
                ) : wireHistory.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-muted-foreground py-8 text-center">No wire transfers yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-border/60">
                    {wireHistory.map((t: any) => {
                      const srcAcc = accountById.get(t.fromAccountId);
                      const rowCurr = accountCurrency(srcAcc, user);
                      return (
                      <div
                        key={t.id}
                        onClick={() => setSelectedTxn(t)}
                        className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 cursor-pointer hover:bg-slate-50/80 dark:hover:bg-muted/30 transition-colors"
                        data-testid={`wire-history-row-${t.id}`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                            <span className="font-mono text-xs text-slate-500 dark:text-muted-foreground">WT-{t.id}</span>
                            <span className="text-sm font-medium text-slate-900 dark:text-foreground">{t.description || "Wire Transfer"}</span>
                            <StatusLabel status={t.status} />
                          </div>
                          <p className="text-xs text-slate-500 dark:text-muted-foreground font-sans tabular-nums">
                            {transactionDate(t.createdAt, true)}
                            {t.evidenceRef ? <> · <span className="font-mono">Ref: {t.evidenceRef}</span></> : ""}
                          </p>
                        </div>
                        <p className="font-sans text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground whitespace-nowrap shrink-0">
                          {displayAmount(t.amount, rowCurr)}
                        </p>
                      </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ── TAB 2: INITIAL DEPOSIT ACTIVATION (Unactivated clients only) ───── */}
        {needsInitialDeposit && activeTab === "deposit" && (
          <div className="space-y-5">
            <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
              <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
                    <Landmark className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
                    {initialDepositPending ? "Initial Deposit Under Review" : "Initial Deposit"}
                    <InfoTip
                      label="Initial deposit rules"
                      content="Send your initial funding deposit to activate your account. Once verified by an administrator, full transfers, additional accounts, and investing unlock."
                    />
                  </CardTitle>
                  {user?.selectedInitialDeposit && (
                    <span className="text-xs text-slate-500 dark:text-muted-foreground">
                      Selected:{" "}
                      <span className="font-sans font-semibold tabular-nums text-slate-900 dark:text-foreground">
                        {formatOnboardingLabel(user.selectedInitialDeposit)}
                      </span>
                    </span>
                  )}
                </div>
              </CardHeader>
              <CardContent className="p-5 sm:p-6 space-y-5">
                <div className="grid grid-cols-3 gap-2 rounded-md border border-slate-200/80 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                        !kycRequired
                          ? "bg-emerald-600 text-white"
                          : "bg-[var(--site-brand)] text-white"
                      }`}
                    >
                      {!kycRequired ? "✓" : "1"}
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-foreground truncate">KYC Verification</p>
                      <p className="text-[11px] text-slate-500 dark:text-muted-foreground truncate">
                        {!kycRequired
                          ? "Verified"
                          : user?.kycStatus === "pending_review"
                            ? "Pending Review"
                            : "Required first"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                        initialDepositPending
                          ? "bg-amber-600 text-white"
                          : !kycRequired
                            ? "bg-[var(--site-brand)] text-white"
                            : "bg-slate-200 dark:bg-muted text-slate-600 dark:text-muted-foreground"
                      }`}
                    >
                      2
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-foreground truncate">Initial Deposit</p>
                      <p className="text-[11px] text-slate-500 dark:text-muted-foreground truncate">
                        {initialDepositPending
                          ? "Under review"
                          : kycRequired
                            ? "Locked until KYC"
                            : "Ready to submit"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-200 dark:bg-muted text-slate-600 dark:text-muted-foreground text-[11px] font-semibold">
                      3
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-foreground truncate">Full Access</p>
                      <p className="text-[11px] text-slate-500 dark:text-muted-foreground truncate">
                        Wires &amp; investing
                      </p>
                    </div>
                  </div>
                </div>

                {initialDepositPending ? (
                  <div className="py-3 space-y-4">
                    <div className="flex items-center gap-2 text-sm font-medium text-amber-800 dark:text-amber-300">
                      <Clock className="w-4 h-4 shrink-0" />
                      <span>Pending administrative verification. Your account unlocks automatically once confirmed.</span>
                    </div>
                  </div>
                ) : kycRequired ? (
                  <div
                    data-testid="deposit-kyc-gate"
                    className="rounded-md border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-4 sm:p-5 space-y-3"
                  >
                    <div className="flex items-start gap-3">
                      <FileCheck2 className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                          {user?.kycStatus === "pending_review"
                            ? "KYC Verification Pending Review"
                            : "Complete KYC Verification Before Depositing"}
                        </h3>
                        <p className="text-xs leading-relaxed text-slate-700 dark:text-muted-foreground">
                          {user?.kycStatus === "pending_review"
                            ? "Your KYC documents and compliance profile are currently under review. Once verified, you will be able to submit your initial funding deposit here."
                            : "Identity verification (KYC) is required as Step 1 of onboarding before submitting your initial funding deposit."}
                        </p>
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        onClick={() => setLocation("/settings?tab=kyc")}
                        data-testid="button-deposit-complete-kyc"
                        className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md whitespace-nowrap shrink-0"
                      >
                        <FileCheck2 className="w-3.5 h-3.5 mr-1.5" />
                        {user?.kycStatus === "pending_review" ? "View KYC Verification" : "Complete KYC Verification"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleSubmitDeposit} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {visibleAccounts.length > 1 && (
                        <div className="space-y-1.5">
                          <label htmlFor="deposit-destination" className={labelClass}>
                            Account
                          </label>
                          <select
                            id="deposit-destination"
                            value={depositAccountId}
                            onChange={e => setDepositAccountId(e.target.value)}
                            className={fieldClass}
                            data-testid="select-deposit-account"
                            required
                          >
                            {visibleAccounts.map(acc => (
                              <option key={acc.id} value={acc.id}>
                                {accountLabel(acc)} ({displayAmount(acc.balance, accountCurrency(acc, user))})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <label htmlFor="deposit-method" className={labelClass}>
                          Method
                        </label>
                        <select
                          id="deposit-method"
                          value={depositMethod}
                          onChange={e => setDepositMethod(e.target.value)}
                          className={fieldClass}
                          data-testid="select-deposit-method"
                        >
                          {FUNDING_METHODS.map(m => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="deposit-bank" className={labelClass}>
                          Originating Bank
                        </label>
                        <Input
                          id="deposit-bank"
                          maxLength={140}
                          value={depositBankName}
                          onChange={e => setDepositBankName(e.target.value)}
                          placeholder="e.g. RBC, HSBC, Chase"
                          className="h-10 rounded-md border-slate-200 dark:border-border"
                          data-testid="input-deposit-bank"
                          required
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="deposit-amount" className={labelClass}>
                          Amount ({depositCurrency})
                        </label>
                        <Input
                          id="deposit-amount"
                          type="text"
                          inputMode="decimal"
                          value={depositAmount}
                          onChange={e => setDepositAmount(e.target.value)}
                          onBlur={() => setDepositAmount(prev => formatBankingAmountOnBlur(prev))}
                          placeholder="0.00"
                          className="h-10 rounded-md border-slate-200 dark:border-border font-sans tabular-nums"
                          data-testid="input-deposit-amount"
                          required
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="deposit-ref" className={labelClass}>
                          Reference <span className="text-slate-400 dark:text-muted-foreground/70">(optional)</span>
                        </label>
                        <Input
                          id="deposit-ref"
                          maxLength={100}
                          value={depositReference}
                          onChange={e => setDepositReference(e.target.value)}
                          placeholder="Trace or wire reference"
                          className="h-10 rounded-md border-slate-200 dark:border-border font-mono text-xs"
                          data-testid="input-deposit-reference"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end pt-2">
                      <Button
                        type="submit"
                        disabled={transferMutation.isPending || !depositAmount.trim()}
                        className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md whitespace-nowrap shrink-0"
                        data-testid="button-submit-deposit"
                      >
                        {transferMutation.isPending && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                        Submit Deposit
                      </Button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>

            {depositHistory.length > 0 && (
              <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
                <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5">
                  <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">Deposit Status</CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="divide-y divide-slate-100 dark:divide-border/60">
                    {depositHistory.map((t: any) => {
                      const dest = accountById.get(t.toAccountId);
                      const destCurr = accountCurrency(dest, user);
                      return (
                        <div key={t.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2" data-testid={`deposit-history-row-${t.id}`}>
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                              <span className="font-mono text-xs text-slate-500 dark:text-muted-foreground">DEP-{t.id}</span>
                              <span className="text-sm font-medium text-slate-900 dark:text-foreground">{t.description || "Initial Deposit"}</span>
                              <StatusLabel status={t.status} />
                            </div>
                            <p className="text-xs text-slate-500 dark:text-muted-foreground">
                              {dest ? accountLabel(dest) : "Account"} ·{" "}
                              <span className="font-sans tabular-nums">{transactionDate(t.createdAt, true)}</span>
                            </p>
                          </div>
                          <p className="font-sans text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-300 whitespace-nowrap shrink-0">
                            {features.forceHideBalances ? "••••••" : `+${formatBalance(t.amount, destCurr)}`}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        )}

        {/* ── TAB 3: INTERNAL TRANSFER (Activated clients only) ───────────────── */}
        {!needsInitialDeposit && activeTab === "internal" && (
          <div className="space-y-5">
            <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
              <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
                  Internal Transfer
                  <InfoTip
                    label="Internal transfer info"
                    content="Move available cash directly between your active Veritas Wealth accounts."
                  />
                </CardTitle>
              </CardHeader>
              <CardContent className="p-5 sm:p-6">
                {visibleAccounts.length < 2 ? (
                  <p className="text-sm text-slate-500 dark:text-muted-foreground py-4">
                    At least two active accounts are required for internal transfers.
                  </p>
                ) : (
                  <form onSubmit={handleSubmitInternalTransfer} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label htmlFor="internal-from" className={labelClass}>
                          From Account
                        </label>
                        <select
                          id="internal-from"
                          value={internalFromId}
                          onChange={e => setInternalFromId(e.target.value)}
                          className={fieldClass}
                          data-testid="select-internal-from"
                          required
                        >
                          {visibleAccounts.map(acc => (
                            <option key={acc.id} value={acc.id}>
                              {accountLabel(acc)} ({displayAmount(acc.balance, accountCurrency(acc, user))})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="internal-to" className={labelClass}>
                          To Account
                        </label>
                        <select
                          id="internal-to"
                          value={internalToId}
                          onChange={e => setInternalToId(e.target.value)}
                          className={fieldClass}
                          data-testid="select-internal-to"
                          required
                        >
                          {visibleAccounts.map(acc => (
                            <option key={acc.id} value={acc.id}>
                              {accountLabel(acc)} ({displayAmount(acc.balance, accountCurrency(acc, user))})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="internal-amount" className={labelClass}>
                          Amount ({internalFromCurrency})
                        </label>
                        <Input
                          id="internal-amount"
                          type="text"
                          inputMode="decimal"
                          value={internalAmount}
                          onChange={e => setInternalAmount(e.target.value)}
                          onBlur={() => setInternalAmount(prev => formatBankingAmountOnBlur(prev))}
                          placeholder="0.00"
                          className="h-10 rounded-md border-slate-200 dark:border-border font-sans tabular-nums"
                          data-testid="input-internal-amount"
                          required
                        />
                        {features.dailyInternalTransferLimit !== null && (
                          <p className="text-xs text-slate-600 dark:text-muted-foreground">
                            24h internal limit: {formatBalance(features.dailyInternalTransferLimit, internalFromCurrency)}
                          </p>
                        )}
                      </div>
                    </div>

                    {features.requireApprovalForInternalTransfers && (
                      <div className="rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                        Internal transfers on your profile require administrative review before balances move. Cross-currency transfers convert at the live FX rate upon approval.
                      </div>
                    )}

                    {isInternalCrossCurrency && (
                      <div
                        className="rounded-md border border-sky-200 dark:border-sky-800/60 bg-sky-50/80 dark:bg-sky-950/30 px-3.5 py-2.5 text-xs text-sky-900 dark:text-sky-200 space-y-1"
                        data-testid="internal-fx-preview"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            Cross-currency conversion:{" "}
                            <span className="font-mono font-semibold">{internalFromCurrency} → {internalToCurrency}</span>
                          </span>
                          <span className="font-mono font-semibold">
                            {loadingInternalFx && !internalFxPreview?.rate
                              ? "Fetching live FX rate…"
                              : internalFxPreview?.available && internalFxPreview.rate
                                ? `1 ${internalFromCurrency} = ${internalFxPreview.rate.toFixed(4)} ${internalToCurrency}`
                                : "Live FX rate temporarily unavailable"}
                          </span>
                        </div>
                        {internalFxPreview?.available && internalFxPreview.rate && cleanedInternalAmtNum ? (
                          <p className="font-mono text-xs pt-0.5">
                            Debit <span className="font-semibold">{displayAmount(cleanedInternalAmtNum, internalFromCurrency)}</span> →{" "}
                            {features.requireApprovalForInternalTransfers ? "Est. Credit on Approval" : "Credit"}{" "}
                            <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                              {displayAmount(cleanedInternalAmtNum * internalFxPreview.rate, internalToCurrency)}
                            </span>
                          </p>
                        ) : null}
                      </div>
                    )}

                    {(internalFromBlocked || internalToFrozen) && (
                      <div className="rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                        <p className="font-semibold">
                          {internalFromBlocked
                            ? (selectedInternalFrom as any)?.isFrozen
                              ? "Source account is frozen."
                              : "Outgoing transfers are paused on the source account."
                            : "Destination account is frozen."}
                        </p>
                      </div>
                    )}

                    <div className="flex justify-end pt-2">
                      <Button
                        type="submit"
                        data-funds-action=""
                        disabled={access.blocked || internalFromBlocked || internalToFrozen || transferMutation.isPending || !internalAmount.trim()}
                        className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md whitespace-nowrap shrink-0"
                        data-testid="button-submit-internal-transfer"
                      >
                        {transferMutation.isPending && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                        Transfer Cash
                      </Button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>

            <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
              <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5">
                <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">Recent Internal Transfers</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                {internalHistory.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-muted-foreground py-8 text-center">No internal transfers yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-border/60">
                    {internalHistory.map((t: any) => {
                      const fromAcc = accountById.get(t.fromAccountId);
                      const toAcc = accountById.get(t.toAccountId);
                      const rowCurr = accountCurrency(fromAcc ?? toAcc, user);
                      const isCreditLeg = t.fromAccountId == null && t.toAccountId != null;
                      const isDebitLeg = t.fromAccountId != null && t.toAccountId == null;
                      const routeLabel = isCreditLeg
                        ? `${toAcc ? accountLabel(toAcc) : `Account #${t.toAccountId}`} (FX Credit)`
                        : isDebitLeg
                          ? `${fromAcc ? accountLabel(fromAcc) : `Account #${t.fromAccountId}`} (FX Debit)`
                          : `${fromAcc ? accountLabel(fromAcc) : `Account #${t.fromAccountId}`} → ${toAcc ? accountLabel(toAcc) : `Account #${t.toAccountId}`}`;
                      return (
                        <div
                          key={t.id}
                          onClick={() => setSelectedTxn(t)}
                          className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 cursor-pointer hover:bg-slate-50/80 dark:hover:bg-muted/30 transition-colors"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                              <span className="font-mono text-xs text-slate-500 dark:text-muted-foreground">TXN-{t.id}</span>
                              <span className="text-sm font-medium text-slate-900 dark:text-foreground">
                                {routeLabel}
                              </span>
                              <StatusLabel status={t.status} />
                            </div>
                            {t.description && /FX/i.test(t.description) && (
                              <p className="text-xs text-slate-600 dark:text-muted-foreground truncate">{t.description}</p>
                            )}
                            <p className="text-xs text-slate-500 dark:text-muted-foreground font-sans tabular-nums">{transactionDate(t.createdAt, true)}</p>
                          </div>
                          <p className="font-sans text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground whitespace-nowrap shrink-0">
                            {isCreditLeg ? "+" : isDebitLeg ? "-" : ""}
                            {displayAmount(t.amount, rowCurr)}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            {features.canScheduleRecurringTransfers && (
              <RecurringTransfersPanel
                accounts={visibleAccounts}
                user={user}
                forceHideBalances={features.forceHideBalances}
                blocked={access.blocked}
              />
            )}
          </div>
        )}

        {/* ── TAB 3B: STANDING ORDERS (Recurring Transfers) ─────────────────── */}
        {!needsInitialDeposit && activeTab === "standing" && (
          <div className="space-y-5" data-testid="standing-orders-panel">
            <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
              <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
                <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
                  Schedule Standing Order
                  <InfoTip
                    label="Standing orders"
                    content="Automate recurring weekly, biweekly, or monthly cash movements between your active accounts."
                  />
                </CardTitle>
              </CardHeader>
              <CardContent className="p-5 sm:p-6">
                {visibleAccounts.length < 2 ? (
                  <p className="text-sm text-slate-500 dark:text-muted-foreground py-4">
                    At least two active accounts are required to schedule standing orders.
                  </p>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!standingFromId || !standingToId || standingFromId === standingToId) {
                        toast({ title: "Select two distinct accounts", variant: "destructive" });
                        return;
                      }
                      const amtCheck = validatePositiveAmount(standingAmount, { label: "Standing order amount" });
                      if (!amtCheck.valid) {
                        toast({ title: "Invalid amount", description: amtCheck.message, variant: "destructive" });
                        return;
                      }
                      createStandingOrder.mutate({
                        fromAccountId: Number(standingFromId),
                        toAccountId: Number(standingToId),
                        amount: amtCheck.canonical,
                        frequency: standingFreq,
                        startDate: standingStartDate || undefined,
                        memo: standingMemo.trim() || undefined,
                      });
                    }}
                    className="space-y-4"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div className="space-y-1.5">
                        <label htmlFor="standing-from" className={labelClass}>From Account</label>
                        <select
                          id="standing-from"
                          value={standingFromId}
                          onChange={(e) => setStandingFromId(e.target.value)}
                          className={fieldClass}
                          data-testid="select-standing-from"
                        >
                          {visibleAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {accountLabel(acc)} ({displayAmount(acc.balance, accountCurrency(acc, user))})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label htmlFor="standing-to" className={labelClass}>To Account</label>
                        <select
                          id="standing-to"
                          value={standingToId}
                          onChange={(e) => setStandingToId(e.target.value)}
                          className={fieldClass}
                          data-testid="select-standing-to"
                        >
                          {visibleAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {accountLabel(acc)} ({displayAmount(acc.balance, accountCurrency(acc, user))})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label htmlFor="standing-freq" className={labelClass}>Frequency</label>
                        <select
                          id="standing-freq"
                          value={standingFreq}
                          onChange={(e) => setStandingFreq(e.target.value as StandingFrequency)}
                          className={fieldClass}
                          data-testid="select-standing-frequency"
                        >
                          <option value="weekly">Weekly</option>
                          <option value="biweekly">Every 2 Weeks (Biweekly)</option>
                          <option value="monthly">Monthly</option>
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label htmlFor="standing-amount" className={labelClass}>Amount</label>
                        <Input
                          id="standing-amount"
                          type="text"
                          inputMode="decimal"
                          value={standingAmount}
                          onChange={(e) => setStandingAmount(e.target.value)}
                          onBlur={() => setStandingAmount((prev) => formatBankingAmountOnBlur(prev))}
                          placeholder="0.00"
                          className="h-10 rounded-md border-slate-200 dark:border-border font-sans tabular-nums"
                          data-testid="input-standing-amount"
                          required
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label htmlFor="standing-start" className={labelClass}>First Execution Date</label>
                        <Input
                          id="standing-start"
                          type="date"
                          value={standingStartDate}
                          onChange={(e) => setStandingStartDate(e.target.value)}
                          className="h-10 rounded-md border-slate-200 dark:border-border font-mono text-xs"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label htmlFor="standing-memo" className={labelClass}>Memo (optional)</label>
                        <Input
                          id="standing-memo"
                          maxLength={160}
                          value={standingMemo}
                          onChange={(e) => setStandingMemo(e.target.value)}
                          placeholder="Monthly savings contribution"
                          className="h-10 rounded-md border-slate-200 dark:border-border"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        disabled={access.blocked || createStandingOrder.isPending}
                        className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md"
                        data-testid="button-create-standing-order"
                      >
                        {createStandingOrder.isPending && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                        Schedule Standing Order
                      </Button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>

            <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
              <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3.5">
                <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground">
                  Active &amp; Scheduled Instructions ({standingOrders.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                {loadingStanding ? (
                  <p className="text-xs text-slate-500 p-5">Loading standing orders…</p>
                ) : standingOrders.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">No recurring standing orders configured.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-border/60">
                    {standingOrders.map((so) => (
                      <div
                        key={so.id}
                        className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                        data-testid={`standing-order-row-${so.id}`}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-foreground">
                              {so.fromAccountLabel} → {so.toAccountLabel}
                            </span>
                            <span className="text-[11px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                              {so.frequency}
                            </span>
                            <span className={`text-xs font-semibold capitalize ${
                              so.status === "active"
                                ? "text-emerald-700 dark:text-emerald-400"
                                : so.status === "paused"
                                  ? "text-amber-700 dark:text-amber-300"
                                  : "text-slate-500"
                            }`}>
                              {so.status}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-muted-foreground tabular-nums">
                            Next run: {new Date(so.nextRunAt).toLocaleDateString("en-CA")} · Executed {so.runCount} time(s)
                            {so.memo ? ` · ${so.memo}` : ""}
                          </p>
                          {so.lastError && (
                            <p className="text-xs text-rose-700 dark:text-rose-400">Last run note: {so.lastError}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-sans text-sm font-semibold tabular-nums text-slate-900 dark:text-foreground mr-2">
                            {displayAmount(so.amount, (so.currency || displayCurrency) as BalanceCurrency)}
                          </span>
                          {so.status !== "cancelled" && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 text-xs gap-1"
                              disabled={toggleStandingOrder.isPending}
                              onClick={() =>
                                toggleStandingOrder.mutate({
                                  id: so.id,
                                  status: so.status === "active" ? "paused" : "active",
                                })
                              }
                            >
                              {so.status === "active" ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                              {so.status === "active" ? "Pause" : "Resume"}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 text-xs text-rose-700 dark:text-rose-400"
                            disabled={deleteStandingOrder.isPending}
                            onClick={() => deleteStandingOrder.mutate(so.id)}
                          >
                            Remove
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ── TAB 4: INSTITUTIONAL TRANSFER (Activated clients only) ───────────── */}
        {!needsInitialDeposit && activeTab === "institutional" && (
          <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
            <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex items-center gap-2">
                  <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-foreground">
                    <Building2 className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
                    Institutional Transfer
                  </CardTitle>
                  <InfoTip
                    label="Institutional transfer info"
                    content="Request a transfer in-kind or as cash to an external institution. Destination support is verified and administrative approval is required."
                  />
                </div>
                <Button
                  data-funds-action=""
                  size="sm"
                  onClick={() => setShowInstTransferModal(true)}
                  className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md gap-1.5 shrink-0 whitespace-nowrap"
                  data-testid="button-new-institutional-transfer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New Request
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-5 sm:p-6">
              {statusUnavailable ? (
                <p className="text-sm text-slate-500 dark:text-muted-foreground">Transfer status is unavailable right now. Please retry.</p>
              ) : institutionalTransfersList.length === 0 ? (
                <div className="text-center py-10 space-y-3">
                  <Building2 className="w-6 h-6 text-slate-300 dark:text-muted-foreground/40 mx-auto" />
                  <p className="text-xs text-slate-500 dark:text-muted-foreground">No institutional transfers yet.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {institutionalTransfersList.map((t: any) => {
                    const stage = t.status === "pending" ? 0
                      : t.status === "under_review" ? 1
                      : (t.status === "liquidating" || t.status === "approved") ? 2
                      : t.status === "transfer_out" ? 3
                      : t.status === "completed" ? 4
                      : -1;
                    const isRejected = t.status === "rejected";
                    const isCash = t.transferType === "cash";

                    const LABELS: Record<string, string> = {
                      pending: "Pending",
                      under_review: "Under Review",
                      liquidating: "Liquidating",
                      approved: "Liquidating",
                      transfer_out: "Portfolio Transmission",
                      completed: "Transfer Complete",
                      rejected: "Rejected",
                    };
                    const cardBorder = stage === 4
                      ? "border-emerald-200 dark:border-emerald-800/40"
                      : isRejected
                      ? "border-rose-200 dark:border-rose-800/40"
                      : stage === 3
                      ? "border-violet-200 dark:border-violet-800/30"
                      : stage === 2
                      ? "border-orange-200 dark:border-orange-800/30"
                      : "border-amber-200 dark:border-amber-800/30";
                    const statusTextColor = stage === 4 ? "text-emerald-700 dark:text-emerald-400" : isRejected ? "text-rose-700 dark:text-rose-400" : stage === 3 ? "text-violet-700 dark:text-violet-400" : stage === 2 ? "text-orange-700 dark:text-orange-400" : "text-amber-700 dark:text-amber-400";
                    const statusBg = stage === 4 ? "bg-emerald-50/70 dark:bg-emerald-900/10" : isRejected ? "bg-rose-50/70 dark:bg-rose-900/10" : stage === 3 ? "bg-violet-50/70 dark:bg-violet-900/10" : stage === 2 ? "bg-orange-50/70 dark:bg-orange-900/10" : "bg-amber-50/70 dark:bg-amber-900/10";

                    const steps = [
                      { label: "Submitted", done: stage >= 0 },
                      { label: "Under Review", done: stage >= 1 },
                      { label: "Liquidating", done: stage >= 2 },
                      { label: "Transfer Out", done: stage >= 3 },
                      { label: "Complete", done: stage >= 4 },
                    ];
                    const stepColor = stage === 4 ? "bg-emerald-500" : stage === 3 ? "bg-violet-500" : stage === 2 ? "bg-orange-500" : "bg-amber-500";
                    const stepTextColor = stage === 4 ? "text-emerald-800 dark:text-emerald-300" : stage === 3 ? "text-violet-800 dark:text-violet-300" : stage === 2 ? "text-orange-800 dark:text-orange-300" : "text-amber-800 dark:text-amber-300";

                    return (
                      <div key={t.id} className={`rounded-lg border ${cardBorder} overflow-hidden`} data-testid={`inst-transfer-${t.id}`}>
                        <div className={`${statusBg} px-4 py-2.5 flex items-center justify-between border-b ${cardBorder}`}>
                          <span className={`text-xs font-semibold ${statusTextColor}`}>{LABELS[t.status] ?? t.status}</span>
                          <span className="text-xs font-sans tabular-nums text-slate-500 dark:text-muted-foreground">Submitted {new Date(t.createdAt).toLocaleDateString("en-CA")}</span>
                        </div>

                        <div className="p-4 sm:p-5 space-y-3">
                          <div className="flex items-start justify-between gap-4">
                            <div>
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                                <p className="font-semibold text-sm text-slate-900 dark:text-foreground">{t.institutionName}</p>
                                <span className="text-xs font-medium text-slate-500 dark:text-muted-foreground">· Full Portfolio</span>
                              </div>
                              {t.institutionCountry && <p className="text-xs text-slate-500 dark:text-muted-foreground mt-0.5">{destinationCountryName(t.institutionCountry)}</p>}
                              {t.destinationDetails && <p className="text-xs text-slate-500 dark:text-muted-foreground whitespace-pre-wrap break-words mt-1">{t.destinationDetails}</p>}
                              <p className="text-xs text-slate-600 dark:text-muted-foreground mt-1 tabular-nums">
                                {isCash ? "Cash Transfer" : "In-Kind Transfer"} · {displayAmount(t.partialAmount)}
                              </p>
                            </div>
                            {stage === 4 ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                            ) : isRejected ? (
                              <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                            ) : (
                              <Clock className={`w-4 h-4 shrink-0 mt-0.5 ${stage === 2 ? "text-orange-600" : "text-amber-600"}`} />
                            )}
                          </div>

                          {!isRejected && (
                            <div className="grid grid-cols-5 gap-1.5 pt-1">
                              {steps.map((step, i) => (
                                <div key={i} className="flex flex-col items-center gap-1">
                                  <div className={`w-full h-1 rounded-full ${step.done ? stepColor : "bg-slate-200 dark:bg-muted"}`} />
                                  <span className={`text-xs font-medium text-center leading-tight ${step.done ? stepTextColor : "text-slate-600 dark:text-muted-foreground"}`}>{step.label}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          {t.estimatedCompletionDate && (
                            <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800/40">
                              <Clock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <div>
                                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Estimated Completion</p>
                                <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-300">{new Date(t.estimatedCompletionDate).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric" })}</p>
                              </div>
                            </div>
                          )}
                          {t.adminNotes && t.adminNotes.toLowerCase().includes("estimated completion date") === false && (
                            <div className="border-t border-slate-100 dark:border-border/40 pt-2">
                              <p className="text-xs font-medium text-slate-600 dark:text-muted-foreground mb-0.5">Advisor Note</p>
                              <p className="text-xs text-slate-700 dark:text-foreground/80">{t.adminNotes}</p>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Add Beneficiary Dialog */}
      <Dialog open={payeeModalOpen} onOpenChange={setPayeeModalOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-card border-slate-200 dark:border-border text-slate-900 dark:text-foreground">
          <DialogHeader>
            <DialogTitle className="font-sans font-semibold text-2xl text-slate-900 dark:text-foreground flex items-center gap-2">
              Add Beneficiary
              <InfoTip
                label="Beneficiary review policy"
                content="New wire beneficiaries undergo compliance verification before funds can be released."
              />
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-muted-foreground">
              Register a domestic or international bank beneficiary.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreatePayee} className="space-y-4 py-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="payee-scope" className={labelClass}>Transfer Scope</label>
                <select
                  id="payee-scope"
                  value={payeeScope}
                  onChange={e => setPayeeScope(e.target.value === "international" ? "international" : "domestic")}
                  className={fieldClass}
                  data-testid="select-payee-scope"
                >
                  {(features.canWireDomestic || !features.canWireInternational) && (
                    <option value="domestic">Domestic ({displayCurrency})</option>
                  )}
                  {features.canWireInternational && (
                    <option value="international">International (SWIFT)</option>
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="payee-name" className={labelClass}>Beneficiary Name</label>
                <Input
                  id="payee-name"
                  value={payeeName}
                  onChange={e => setPayeeName(e.target.value)}
                  placeholder="Full legal or entity name"
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                  data-testid="input-payee-name"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="payee-type" className={labelClass}>Type</label>
                <select
                  id="payee-type"
                  value={payeeType}
                  onChange={e => setPayeeType(e.target.value === "business" ? "business" : "individual")}
                  className={fieldClass}
                  data-testid="select-payee-type"
                >
                  <option value="individual">Individual</option>
                  <option value="business">Business</option>
                </select>
              </div>

              {payeeScope === "international" && (
                <div className="space-y-1.5 sm:col-span-2">
                  <label htmlFor="payee-currency" className={labelClass}>Currency</label>
                  <select
                    id="payee-currency"
                    value={payeeCurrency}
                    onChange={e => {
                      if (isBalanceCurrency(e.target.value)) setPayeeCurrency(e.target.value);
                    }}
                    className={fieldClass}
                    data-testid="select-payee-currency"
                  >
                    {BALANCE_CURRENCIES.map(code => (
                      <option key={code} value={code}>
                        {code} — {BALANCE_CURRENCY_INFO[code].name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="payee-bank" className={labelClass}>Bank Name</label>
                <Input
                  id="payee-bank"
                  value={payeeBankName}
                  onChange={e => setPayeeBankName(e.target.value)}
                  placeholder={payeeScope === "domestic" ? "e.g. RBC Royal Bank" : "e.g. Barclays Bank PLC"}
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                  data-testid="input-payee-bank"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="payee-account" className={labelClass}>
                  {beneficiaryHints.accountLabel}
                </label>
                <Input
                  id="payee-account"
                  value={payeeAccountNumber}
                  onChange={e => {
                    setPayeeAccountNumber(e.target.value);
                    setPayeeFormError("");
                  }}
                  placeholder={beneficiaryHints.accountPlaceholder}
                  className="h-10 rounded-md border-slate-200 dark:border-border font-mono"
                  data-testid="input-payee-account"
                  required
                />
                <p className="text-xs text-slate-600 dark:text-muted-foreground">{beneficiaryHints.accountHint}</p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="payee-swift" className={labelClass}>
                  {beneficiaryHints.routingLabel}
                </label>
                <Input
                  id="payee-swift"
                  value={payeeRoutingNumber}
                  onChange={e => {
                    setPayeeRoutingNumber(e.target.value);
                    setPayeeFormError("");
                  }}
                  placeholder={beneficiaryHints.routingPlaceholder}
                  className="h-10 rounded-md border-slate-200 dark:border-border font-mono"
                  data-testid="input-payee-routing"
                  required
                />
                <p className="text-xs text-slate-600 dark:text-muted-foreground">{beneficiaryHints.routingHint}</p>
              </div>

              {/* ISO 20022 / FATF Physical Address & Entity Compliance Fields */}
              <div className="sm:col-span-2 border-t border-slate-100 dark:border-border pt-3 mt-1">
                <p className="text-xs font-semibold text-slate-900 dark:text-foreground">
                  {payeeType === "business" ? "Registered Business Address (ISO 20022)" : "Beneficiary Residential Address (ISO 20022)"}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-muted-foreground mt-0.5">
                  Select Country first, then paste a full address or type to auto-fill physical street fields (P.O. Boxes are not permitted).
                </p>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="payee-country" className={labelClass}>Country</label>
                {payeeScope === "international" ? (
                  <select
                    id="payee-country"
                    value={payeeCountry}
                    onChange={e => setPayeeCountry(e.target.value)}
                    className={fieldClass}
                    data-testid="select-payee-country"
                  >
                    {ONBOARDING_COUNTRIES.map(c => (
                      <option key={c.v} value={c.v}>{c.l}</option>
                    ))}
                  </select>
                ) : (
                  <Input
                    id="payee-country"
                    value={`${destinationCountryName(currencyToDefaultCountryIso(displayCurrency))} (Domestic · ${displayCurrency})`}
                    disabled
                    className="h-10 rounded-md border-slate-200 dark:border-border bg-slate-50 dark:bg-muted/40 text-slate-600 dark:text-muted-foreground"
                    data-testid="select-payee-country"
                  />
                )}
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="payee-address-line1" className={labelClass}>
                  {payeeType === "business" ? "Registered Street Address" : "Residential Street Address"}
                </label>
                <AddressLookupInput
                  id="payee-address-line1"
                  value={payeeAddressLine1}
                  country={payeeScope === "domestic" ? null : payeeCountry}
                  fallbackCurrency={payeeScope === "domestic" ? displayCurrency : payeeCurrency}
                  existingLine2={payeeAddressLine2}
                  onChange={value => {
                    setPayeeAddressLine1(value);
                    setPayeeFormError("");
                  }}
                  onSelectAddress={parts => {
                    setPayeeAddressLine1(parts.line1);
                    if (parts.line2 !== undefined) setPayeeAddressLine2(parts.line2);
                    setPayeeCity(parts.city);
                    if (parts.region !== undefined) setPayeeStateProvince(parts.region);
                    setPayeePostalCode(parts.postalCode);
                    setPayeeFormError("");
                  }}
                  placeholder="Paste full address or type street (e.g. 200 Bay Street, Suite 1400)"
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                  data-testid="input-payee-address-line1"
                  required
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="payee-address-line2" className={labelClass}>
                  Apartment, Suite, or Unit <span className="text-slate-400 dark:text-muted-foreground/70">(optional)</span>
                </label>
                <Input
                  id="payee-address-line2"
                  value={payeeAddressLine2}
                  onChange={e => setPayeeAddressLine2(e.target.value)}
                  placeholder="Floor, building, or unit"
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                  data-testid="input-payee-address-line2"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="payee-city" className={labelClass}>City</label>
                <Input
                  id="payee-city"
                  value={payeeCity}
                  onChange={e => { setPayeeCity(e.target.value); setPayeeFormError(""); }}
                  placeholder="e.g. Toronto"
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                  data-testid="input-payee-city"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="payee-state-province" className={labelClass}>
                  State / Province <span className="text-slate-400 dark:text-muted-foreground/70">(optional)</span>
                </label>
                <Input
                  id="payee-state-province"
                  value={payeeStateProvince}
                  onChange={e => setPayeeStateProvince(e.target.value)}
                  placeholder="e.g. ON or NY"
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                  data-testid="input-payee-state-province"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="payee-postal-code" className={labelClass}>Postal / ZIP Code</label>
                <Input
                  id="payee-postal-code"
                  value={payeePostalCode}
                  onChange={e => { setPayeePostalCode(e.target.value); setPayeeFormError(""); }}
                  placeholder={beneficiaryHints.postalHint}
                  className="h-10 rounded-md border-slate-200 dark:border-border font-mono"
                  data-testid="input-payee-postal-code"
                  required
                />
                <p className="text-xs text-slate-600 dark:text-muted-foreground">{beneficiaryHints.postalHint}</p>
              </div>

              {payeeType === "business" && (
                <>
                  <div className="space-y-1.5">
                    <label htmlFor="payee-reg-id" className={labelClass}>
                      Business Reg / Tax ID <span className="text-slate-400 dark:text-muted-foreground/70">(optional)</span>
                    </label>
                    <Input
                      id="payee-reg-id"
                      value={payeeRegId}
                      onChange={e => { setPayeeRegId(e.target.value); setPayeeFormError(""); }}
                      placeholder="e.g. EIN or Corp ID"
                      className="h-10 rounded-md border-slate-200 dark:border-border font-mono"
                      data-testid="input-payee-reg-id"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="payee-contact-person" className={labelClass}>
                      Authorized Contact Person <span className="text-slate-400 dark:text-muted-foreground/70">(optional)</span>
                    </label>
                    <Input
                      id="payee-contact-person"
                      value={payeeContactPerson}
                      onChange={e => { setPayeeContactPerson(e.target.value); setPayeeFormError(""); }}
                      placeholder="Full legal name"
                      className="h-10 rounded-md border-slate-200 dark:border-border"
                      data-testid="input-payee-contact-person"
                    />
                  </div>
                </>
              )}
            </div>
            {payeeFormError && (
              <p role="alert" className="rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive">
                {payeeFormError}
              </p>
            )}
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" className="rounded-md border-slate-200 dark:border-border" onClick={() => setPayeeModalOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={createPayee.isPending}
                className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md font-medium whitespace-nowrap shrink-0"
                data-testid="button-save-beneficiary"
              >
                {createPayee.isPending ? "Saving…" : "Save Beneficiary"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <InstitutionalTransferModal
        open={showInstTransferModal}
        onClose={() => setShowInstTransferModal(false)}
        accounts={visibleAccounts}
        userId={user?.id || 0}
      />

      {(() => {
        const srcAcc = selectedTxn?.fromAccountId ? accountById.get(selectedTxn.fromAccountId) : undefined;
        const destAcc = selectedTxn?.toAccountId ? accountById.get(selectedTxn.toAccountId) : undefined;
        const curr = accountCurrency(srcAcc ?? destAcc, user);
        const acctLabelText = srcAcc && destAcc
          ? `${accountLabel(srcAcc)} → ${accountLabel(destAcc)}`
          : srcAcc
            ? accountLabel(srcAcc)
            : destAcc
              ? accountLabel(destAcc)
              : "Portfolio Account";
        return (
          <TransactionDetailModal
            transaction={selectedTxn}
            open={Boolean(selectedTxn)}
            onOpenChange={(open) => { if (!open) setSelectedTxn(null); }}
            holderName={user?.name || "Private Client"}
            accountLabelText={acctLabelText}
            currency={curr}
            displayAmount={selectedTxn ? displayAmount(selectedTxn.amount, curr) : ""}
            hideBalances={features.forceHideBalances}
          />
        );
      })()}
    </LayoutShell>
  );
}

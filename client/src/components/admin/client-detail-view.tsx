import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Ban,
  Bell,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  CreditCard,
  DollarSign,
  Download,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  MapPin,
  Megaphone,
  MessageSquare,
  PencilLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Smartphone,
  Snowflake,
  Tablet,
  Trash2,
  TrendingUp,
  Unlock,
  UserCheck,
  Wallet,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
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
  BALANCE_CURRENCIES,
  BALANCE_CURRENCY_INFO,
  accountCurrency,
  accountHasCurrencyOverride,
  clientBalanceCurrency,
  formatBalance,
  type BalanceCurrency,
} from "@shared/balance-currency";
import { accountLabel, type CashPosting } from "@shared/account-display";
import { formatCAD } from "@shared/fees";
import { DESTINATION_COUNTRIES, destinationCountryName } from "@shared/institutional-destination";
import { formatOnboardingLabel } from "@shared/onboarding-options";
import {
  formatPhoneHint,
  getBeneficiaryFieldHints,
  getPostalHint,
  resolveCountryIso,
  validateBeneficiaryDetails,
  validateCardExpiry,
  validateCityName,
  validateLast4Digits,
  validatePersonName,
  validatePhoneForCountry,
  validatePositiveAmount,
  validatePostalCodeForCountry,
  validateStreetAddress,
  validateStrictEmail,
} from "@shared/banking-validation";
import { EditTransactionDialog } from "./edit-transaction-dialog";
import { AddressLookupInput } from "@/components/address-lookup";
import { currencyToDefaultCountryIso } from "@shared/address-lookup";
import {
  CARD_KINDS,
  DEFAULT_CLIENT_EXTRA_VERIFICATION,
  DEFAULT_CLIENT_FEATURE_FLAGS,
  DEFAULT_CLIENT_NOTICE,
  TOTP_TOLERANCE_SECONDS_OPTIONS,
  type CardKind,
  type CardNetwork,
  type CardStatus,
  type ClientCardRecord,
  type ClientExtraVerificationConfig,
  type ClientFeatureFlags,
  type ClientNotice,
  type NoticeSeverity,
} from "@shared/client-controls";
import { DEFAULT_BANKING_PREFERENCES, type BankingPreferences } from "@shared/client-settings";
import {
  buildTransferDeclineMessage,
  buildTransferDeclineSubject,
  TRANSFER_DECLINE_REASON_PRESETS,
  type NotificationChannel,
  type TransferNotificationDetails,
} from "@shared/notifications";
import type { ClientKycBundle } from "@shared/kyc";
import type { ClientSessionItem } from "@shared/security";
import { adminFetch, StatusLabel } from "./admin-status";
import { ClientKycReviewWorkspace } from "./admin-kyc-panel";
import { AdminFixedTermsPanel } from "./admin-fixed-terms";
import {
  AdminHoldingEarlyReleaseDecisionDialog,
  AdminHoldingFixedTermDialog,
  HoldingFixedTermBadge,
  type HoldingFixedTermTarget,
} from "./holding-fixed-term-dialog";
import {
  AdminBulkBar,
  AdminBulkConfirmDialog,
  invalidateAllAdminQueries,
  notifyAdminDeleteSuccess,
} from "./admin-bulk-undo";

export type ResetLinkResult = {
  userId: number;
  userName: string;
  email: string;
  clientRef: string | null;
  resetUrl: string;
  expiresAt: string;
};

type ClientSecurityEventItem = {
  id: number;
  event: string;
  category?: string;
  outcome?: string;
  actorType?: string;
  actorLabel?: string | null;
  ipAddress?: string | null;
  location?: string | null;
  deviceSummary?: string | null;
  browser?: string | null;
  os?: string | null;
  deviceType?: string | null;
  sessionPrefix?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
};

type ClientDetailsResponse = {
  user: any;
  contactDetails: {
    residentialAddress: Record<string, any> | null;
    mailingAddress: Record<string, any> | null;
    updatedAt?: string;
  } | null;
  bankingPreferences?: BankingPreferences;
  controls?: {
    features: ClientFeatureFlags;
    notice: ClientNotice;
  };
  extraVerification?: ClientExtraVerificationConfig;
  cards?: ClientCardRecord[];
  kyc?: ClientKycBundle;
  security: {
    mfaEnabled: boolean;
    version: number;
    hasPendingSetup?: boolean;
    pendingSetupExpiresAt?: string | null;
    challengeTtlMinutes?: number;
    setupTtlMinutes?: number;
    sessionTtlHours?: number;
    totpToleranceSeconds?: number;
    usingPlatformDefaults?: boolean;
    overrides?: {
      challengeTtlMinutes: number | null;
      setupTtlMinutes: number | null;
      sessionTtlHours: number | null;
      totpToleranceSeconds: number | null;
    };
    events: ClientSecurityEventItem[];
    sessions?: ClientSessionItem[];
    recoveryRequests: Array<{ id: number; status: string; createdAt: string; reviewedAt: string | null }>;
    setupTokens: Array<{
      id: number;
      purpose: string;
      expiresAt: string;
      consumedAt: string | null;
      createdAt: string;
    }>;
  };
  application: any | null;
  accounts: any[];
  accountRequests?: any[];
  investments: any[];
  fixedTermPositions?: any[];
  transactions: any[];
  payees: any[];
  institutionalTransfers: any[];
  displayCurrencyAudit: Array<{
    id: number;
    actor: string;
    previousCurrency: string;
    displayCurrency: string;
    reason: string;
    createdAt: string;
  }>;
  fees: {
    enrollments: any[];
    contracts: any[];
    assessments: any[];
  };
};

type ClientDetailViewProps = {
  userId: number;
  adminKey: string;
  onBack: () => void;
  onOpenCurrency: (user: any) => void;
  onOpenDebtNotice: (user: any) => void;
  onNotifyClient?: (userId: number) => void;
  onChatClient?: (userId: number) => void;
  onFreeze: (user: any) => void;
  onUnfreeze: (user: any) => void;
  onRestrict: (user: any) => void;
  onUnrestrict: (user: any) => void;
  onDeleteProfile: (user: any) => void;
  freezePending?: boolean;
  restrictPending?: boolean;
};

type DetailTab = "overview" | "kyc" | "controls" | "accounts" | "fixed-terms" | "cards" | "activity" | "security" | "fees";

const ACCOUNT_TYPES = [
  "Brokerage Account",
  "Traditional IRA",
  "Roth IRA",
  "401(k) / 403(b)",
  "529 Savings Plan",
  "Trust Account",
] as const;

type BooleanFeatureKey = {
  [K in keyof ClientFeatureFlags]: ClientFeatureFlags[K] extends boolean ? K : never;
}[keyof ClientFeatureFlags];

type FeatureCategoryId = "navigation" | "transfers" | "auto_approval" | "cards" | "security";

const FEATURE_GROUPS: Array<{
  category: FeatureCategoryId;
  title: string;
  subtitle: string;
  rows: Array<{ key: BooleanFeatureKey; label: string; description: string }>;
}> = [
  {
    category: "navigation",
    title: "Navigation, AI Desk & Workspace Visibility",
    subtitle: "Control which portal sections, portfolio metrics, support desks, and privacy masks this client sees.",
    rows: [
      { key: "canViewAccounts", label: "Accounts Workspace", description: "View account cards, balances, and individual ledgers." },
      { key: "canOpenAccounts", label: "Open Account Requests", description: "Submit requests to open new investment or trust accounts." },
      { key: "canCloseOwnAccounts", label: "Self-Close Empty Accounts", description: "Allow client to close eligible zero-balance custody accounts." },
      { key: "canViewTransactions", label: "Transaction History Tab", description: "Display full ledger and transaction history views." },
      { key: "canViewInvestments", label: "Investments & Holdings", description: "Access Wealth & Custody portfolio views and holdings table." },
      { key: "canViewFixedTerms", label: "Fixed-Term & Locked Plans (7M+)", description: "Show Fixed Terms catalog, maturity progress, and locked positions in client portal." },
      { key: "canViewPortfolioPerformance", label: "Portfolio Gain / Loss Metrics", description: "Show unrealized P&L columns and performance return banners." },
      { key: "canViewMarketWatch", label: "Market Watch Quotes", description: "Show live stock & ETF quote ticker panel inside the client portal." },
      { key: "canAccessCards", label: "Wealth Cards Access", description: "Show Wealth Cards navigation and card details." },
      { key: "canViewFeeStatements", label: "Fee Contracts & Assessments", description: "Allow viewing account fee schedules, contracts, and billing statements." },
      { key: "canViewKycTab", label: "KYC Verification Tab", description: "Display identity verification status and document uploads." },
      { key: "canUploadKycDocuments", label: "Upload KYC Documents", description: "Permit uploading or removing identity and compliance documents." },
      { key: "canViewSupportTab", label: "Concierge Support Tab", description: "Show advisor desk & support options in navigation." },
      { key: "canUseLiveChat", label: "Live Advisor Messaging", description: "Allow client to send real-time support chat messages to advisors." },
      { key: "canUseAiAssistant", label: "Veritas AI Assistant", description: "Permit client to switch live chat to Veritas Bot AI guidance." },
      { key: "canViewInboxTab", label: "Notifications & Inbox", description: "Allow viewing system notifications and advisor messages." },
      { key: "showQuickMoveFunds", label: "Quick Move Funds Action", description: "Display quick transfer shortcut cards on dashboard." },
      { key: "showAdvisorContactCard", label: "Advisor Contact Card", description: "Display private banker contact card and email link." },
      { key: "forceHideBalances", label: "Mask Cash Balances", description: "Force balance amounts to render masked (••••) for privacy." },
      { key: "lockClientThemeAndFont", label: "Lock Theme & Font Size", description: "Prevent client from changing platform palette or typography size." },
    ],
  },
  {
    category: "transfers",
    title: "Transfers, Wires & Trading",
    subtitle: "Fine-grained control over money movement, beneficiaries, compliance memos, and trade execution.",
    rows: [
      { key: "canTransferInternal", label: "Internal Transfers", description: "Move cash between client-owned accounts." },
      { key: "requireApprovalForInternalTransfers", label: "Hold Internal Transfers for Review", description: "Queue client internal transfers as pending until approved by an admin." },
      { key: "canWireExternal", label: "External Wires Master Switch", description: "Master toggle for all domestic & international wire disbursements." },
      { key: "canWireDomestic", label: "Domestic Wire Channel", description: "Allow EFT / ACH / domestic wire transfers." },
      { key: "canWireInternational", label: "International SWIFT Channel", description: "Allow cross-border SWIFT / IBAN wire transfers." },
      { key: "requireWireReference", label: "Mandatory Wire Reference / Memo", description: "Require an explicit payment reference or compliance memo on all wires." },
      { key: "canAddBeneficiaries", label: "Add Beneficiaries", description: "Allow adding new domestic or SWIFT payees." },
      { key: "canDeleteBeneficiaries", label: "Delete Beneficiaries", description: "Allow removing saved beneficiaries from address book." },
      { key: "canInstitutionalTransfer", label: "Institutional Transfers", description: "Submit ACAT / full-portfolio custody rollover requests." },
      { key: "canTradeInvestments", label: "Live Order Execution", description: "Master permission to submit buy/sell investment orders." },
      { key: "canBuyInvestments", label: "Allow Market Buy Orders", description: "Permit purchasing additional shares when trading is active." },
      { key: "canSellInvestments", label: "Allow Market Sell Orders", description: "Permit liquidating existing holdings into cash." },
      { key: "canSubscribeFixedTerms", label: "Subscribe to Fixed-Term Plans", description: "Allow locking cash into 7M+ fixed-term investment agreements." },
      { key: "canRequestEarlyFixedTermExit", label: "Request Fixed-Term Early Exit", description: "Permit requesting early liquidation on eligible fixed-term contracts." },
      { key: "canRedeemMaturedFixedTerms", label: "Claim Matured Fixed-Term Payouts", description: "Allow self-service redemption of matured fixed-term principal & interest." },
    ],
  },
  {
    category: "auto_approval",
    title: "Auto-Approval Rules",
    subtitle: "Bypass manual admin review queues for trusted clients. All toggles default to Off and still enforce holds, freezes, and limits.",
    rows: [
      { key: "autoApproveBeneficiaries", label: "Auto-Approve Beneficiaries", description: "Automatically approve newly added domestic and SWIFT payees upon submission." },
      { key: "autoApproveWires", label: "Auto-Approve External Wires", description: "Immediately settle wires to approved beneficiaries while enforcing freezes, holds, and daily limits." },
      { key: "autoApproveAccountRequests", label: "Auto-Approve Account Opening Requests", description: "Automatically open requested investment or trust accounts without waiting in the review queue." },
    ],
  },
  {
    category: "cards",
    title: "Cards & Statements",
    subtitle: "Manage card issuance, self-service switches, and CSV exports.",
    rows: [
      { key: "canRequestNewCards", label: "Request / Generate Cards", description: "Allow client to issue allowed virtual or one-time cards." },
      { key: "canManageOwnCards", label: "Self-Service Card Controls", description: "Allow client to toggle fraud shield, online spend, and international spend." },
      { key: "canLockOwnCardsOnly", label: "Lock/Unlock Own Cards Only", description: "Restrict card controls to freeze/lock toggle only (hide spend channel edits)." },
      { key: "canExportStatements", label: "CSV Statement Export", description: "Download transaction CSV statements from account detail pages." },
    ],
  },
  {
    category: "security",
    title: "Profile, Security & Access",
    subtitle: "Govern self-service edits, security enforcement, and maintenance bypass.",
    rows: [
      { key: "canEditContactDetails", label: "Self-Edit Contact & Address", description: "Allow client to update email, phone, and mailing/residential addresses." },
      { key: "canEditPreferences", label: "Self-Edit Preferences", description: "Allow client to modify alert preferences, delivery mode, and session timeout." },
      { key: "canEditKyc", label: "Self-Edit KYC Profile", description: "Allow client to submit or update KYC identity documents." },
      { key: "canViewSecurityActivity", label: "Recent Security Activity", description: "Display client's own security and sign-in activity log." },
      { key: "canChangePassword", label: "Self-Service Password Change", description: "Allow client to rotate their password in Security settings." },
      { key: "canDisable2fa", label: "Allow Disabling 2FA", description: "Permit client to disable Authenticator 2FA without advisor intervention." },
      { key: "canManageSessions", label: "Manage Active Device Sessions", description: "Allow client to revoke individual browser sessions." },
      { key: "lockSecurityPreferences", label: "Lock Security Preferences", description: "Make security & alert settings read-only for this client." },
      { key: "forcePasswordChange", label: "Force Password Rotation Notice", description: "Show mandatory password update banner until changed by client." },
      { key: "require2faEnrollment", label: "Require 2FA Enrollment Notice", description: "Display mandatory Authenticator 2FA enrollment prompt in portal." },
      { key: "bypassMaintenance", label: "Bypass Global Maintenance", description: "Allow this VIP/test client to log in even when global maintenance mode is active." },
    ],
  },
];

const CARD_KIND_LABELS: Record<CardKind, string> = {
  physical: "Physical",
  virtual: "Virtual",
  one_time: "One-Time",
  business_platinum: "Business Platinum",
};


const CLIENT_DECLINE_CHANNEL_OPTIONS: Array<{ value: NotificationChannel; label: string }> = [
  { value: "in_app", label: "Portal Inbox" },
  { value: "email", label: "Email" },
  { value: "sms", label: "SMS" },
  { value: "whatsapp", label: "WhatsApp" },
];

function formatAddressLines(addr: Record<string, any> | null | undefined): string[] {
  if (!addr || typeof addr !== "object") return [];
  const lines: string[] = [];
  const line1 = [addr.street, addr.line1, addr.addressLine1, addr.address].find(Boolean);
  const line2 = [addr.unit, addr.line2, addr.addressLine2].find(Boolean);
  const locality = [addr.city, addr.province || addr.state || addr.region, addr.postalCode || addr.zip]
    .filter(Boolean)
    .join(", ");
  const country = addr.country || "";
  if (line1) lines.push(String(line1));
  if (line2) lines.push(String(line2));
  if (locality) lines.push(locality);
  if (country) lines.push(String(country));
  return lines;
}

export function ClientDetailView({
  userId,
  adminKey,
  onBack,
  onOpenCurrency,
  onOpenDebtNotice,
  onNotifyClient,
  onChatClient,
  onFreeze,
  onUnfreeze,
  onRestrict,
  onUnrestrict,
  onDeleteProfile,
  freezePending = false,
  restrictPending = false,
}: ClientDetailViewProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<DetailTab>("overview");
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);
  const [resetResult, setResetResult] = useState<ResetLinkResult | null>(null);
  const [copiedReset, setCopiedReset] = useState(false);

  useEffect(() => {
    setActiveTab("overview");
    setSelectedAccountId(null);
    setResetResult(null);
    setCopiedReset(false);
    setSelectedTxnIds([]);
    setDeleteTxnTarget(null);
    setRejectTxnTarget(null);
    setNotifyDeclineTxnTarget(null);
    setBulkDeleteTxnsOpen(false);
    setAdjustBalanceAccount(null);
    setEditingTxn(null);
  }, [userId]);

  const { data, isLoading, isError, error, refetch } = useQuery<ClientDetailsResponse>({
    queryKey: ["/api/admin/users", userId, "details"],
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/details`, adminKey);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || `Failed to load client (${res.status})`);
      return body;
    },
  });

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/users", userId, "details"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/accounts"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/transactions"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/stats"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-trail"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/cards"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/investments"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/fees"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/fees/preview"] });
    queryClient.invalidateQueries({ queryKey: ["/api/client/controls"] });
    queryClient.invalidateQueries({ queryKey: ["/api/accounts"] });
    queryClient.invalidateQueries({ queryKey: ["/api/accounts/snapshot"] });
    queryClient.invalidateQueries({ queryKey: ["/api/fees"] });
  };

  // ── Profile / Contact / Preferences State ───────────────────────────────────
  const [profileForm, setProfileForm] = useState({
    name: "",
    email: "",
    phoneNumber: "",
    clientRef: "",
    initialDepositStatus: "completed" as "required" | "pending_review" | "completed",
    selectedInitialDeposit: "",
    advisorNotes: "",
  });
  const [contactForm, setContactForm] = useState({
    line1: "",
    line2: "",
    city: "",
    region: "",
    postalCode: "",
    country: "",
  });
  const [prefsForm, setPrefsForm] = useState<BankingPreferences>(DEFAULT_BANKING_PREFERENCES);
  const [editProfileOpen, setEditProfileOpen] = useState(false);

  // ── Feature Controls & Notice State ─────────────────────────────────────────
  const [featuresDraft, setFeaturesDraft] = useState<ClientFeatureFlags>(DEFAULT_CLIENT_FEATURE_FLAGS);
  const [noticeDraft, setNoticeDraft] = useState<ClientNotice>(DEFAULT_CLIENT_NOTICE);
  const [controlsDirty, setControlsDirty] = useState(false);
  const [controlsSearch, setControlsSearch] = useState("");
  const [controlsCategory, setControlsCategory] = useState<"all" | FeatureCategoryId>("all");

  // ── Extra Post-Password Login Security Verification State ──────────────────
  const [extraVerifyDraft, setExtraVerifyDraft] = useState<ClientExtraVerificationConfig>(
    DEFAULT_CLIENT_EXTRA_VERIFICATION,
  );
  const [extraVerifyDirty, setExtraVerifyDirty] = useState(false);
  const [clearanceTtl, setClearanceTtl] = useState<number>(1440);
  const [generatedClearance, setGeneratedClearance] = useState<{ code: string; expiresAt: string } | null>(null);
  const [copiedClearance, setCopiedClearance] = useState(false);

  // ── 2FA Expiration Policy State ─────────────────────────────────────────────
  const [mfaChallengeTtl, setMfaChallengeTtl] = useState<number>(5);
  const [mfaSetupTtl, setMfaSetupTtl] = useState<number>(10);
  const [mfaSessionTtlHours, setMfaSessionTtlHours] = useState<number>(8);
  const [mfaTotpTolerance, setMfaTotpTolerance] = useState<number>(60);
  const [mfaExpiryReason, setMfaExpiryReason] = useState("");

  useEffect(() => {
    if (!data) return;
    setProfileForm({
      name: data.user.name || "",
      email: data.user.email || "",
      phoneNumber: data.user.phoneNumber || "",
      clientRef: data.user.clientRef || "",
      initialDepositStatus: data.user.initialDepositStatus || "completed",
      selectedInitialDeposit: data.user.selectedInitialDeposit || "",
      advisorNotes: data.user.advisorNotes || "",
    });
    const resAddr = data.contactDetails?.residentialAddress || {};
    const resolvedIso = resolveCountryIso(String(resAddr.country || "")) || (resAddr.country ? String(resAddr.country) : "CA");
    setContactForm({
      line1: String(resAddr.line1 || resAddr.street || ""),
      line2: String(resAddr.line2 || ""),
      city: String(resAddr.city || ""),
      region: String(resAddr.region || resAddr.province || ""),
      postalCode: String(resAddr.postalCode || ""),
      country: resolvedIso,
    });
    if (data.bankingPreferences) {
      setPrefsForm(data.bankingPreferences);
    }
    if (data.controls && !controlsDirty) {
      setFeaturesDraft({ ...DEFAULT_CLIENT_FEATURE_FLAGS, ...data.controls.features });
      setNoticeDraft({ ...DEFAULT_CLIENT_NOTICE, ...data.controls.notice });
    }
    if (data.extraVerification && !extraVerifyDirty) {
      setExtraVerifyDraft({ ...DEFAULT_CLIENT_EXTRA_VERIFICATION, ...data.extraVerification });
    }
    if (data.security) {
      setMfaChallengeTtl(data.security.challengeTtlMinutes ?? 5);
      setMfaSetupTtl(data.security.setupTtlMinutes ?? 10);
      setMfaSessionTtlHours(data.security.sessionTtlHours ?? 8);
      setMfaTotpTolerance(data.security.totpToleranceSeconds ?? 60);
    }
  }, [data, controlsDirty, extraVerifyDirty]);

  // ── Profile & Controls Mutations ────────────────────────────────────────────
  const saveProfileMutation = useMutation({
    mutationFn: async () => {
      const countryValue = contactForm.country.trim() || "CA";
      let normalizedPhone: string | null = null;
      if (profileForm.phoneNumber.trim()) {
        const phoneCheck = validatePhoneForCountry(
          profileForm.phoneNumber,
          countryValue || (profileForm.phoneNumber.trim().startsWith("+") ? undefined : "Canada"),
        );
        if (!phoneCheck.valid) {
          throw new Error(phoneCheck.message);
        }
        normalizedPhone = phoneCheck.normalized;
      }

      const res = await adminFetch(`/api/admin/users/${userId}/profile`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          name: profileForm.name.trim(),
          email: profileForm.email.trim(),
          phoneNumber: normalizedPhone,
          country: countryValue,
          clientRef: profileForm.clientRef.trim() || null,
          initialDepositStatus: profileForm.initialDepositStatus,
          selectedInitialDeposit: profileForm.selectedInitialDeposit.trim() || null,
          advisorNotes: profileForm.advisorNotes.trim() || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to save profile");
      if (contactForm.line1.trim() && contactForm.city.trim() && contactForm.postalCode.trim() && countryValue) {
        const contactRes = await adminFetch(`/api/admin/users/${userId}/contact`, adminKey, {
          method: "PATCH",
          body: JSON.stringify({
            email: profileForm.email.trim(),
            phoneNumber: normalizedPhone || "",
            residentialAddress: {
              line1: contactForm.line1.trim(),
              line2: contactForm.line2.trim(),
              city: contactForm.city.trim(),
              region: contactForm.region.trim(),
              postalCode: contactForm.postalCode.trim(),
              country: destinationCountryName(countryValue),
            },
            mailingAddress: null,
          }),
        });
        const contactBody = await contactRes.json().catch(() => ({}));
        if (!contactRes.ok) throw new Error(contactBody?.message || "Failed to save contact address");
      }
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      setEditProfileOpen(false);
      toast({ title: "Client profile updated" });
    },
    onError: (err: any) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const savePrefsMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/banking-preferences`, adminKey, {
        method: "PATCH",
        body: JSON.stringify(prefsForm),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update preferences");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Client banking preferences saved" });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const saveControlsMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/controls`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ features: featuresDraft, notice: noticeDraft }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to save controls");
      return body;
    },
    onSuccess: () => {
      setControlsDirty(false);
      invalidateAll();
      toast({ title: "Client feature controls updated" });
    },
    onError: (err: any) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const saveExtraVerifyMutation = useMutation({
    mutationFn: async (override?: Partial<ClientExtraVerificationConfig>) => {
      const next = { ...extraVerifyDraft, ...(override || {}) };
      const res = await adminFetch(`/api/admin/users/${userId}/extra-verification`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          required: next.required,
          noticeTitle: next.noticeTitle,
          noticeMessage: next.noticeMessage,
          allowEmailOtp: next.allowEmailOtp,
          allowSmsOtp: next.allowSmsOtp,
          allowAuthenticator: next.allowAuthenticator,
          allowClearanceCode: next.allowClearanceCode,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to save extra verification settings");
      return body;
    },
    onSuccess: (body) => {
      setExtraVerifyDirty(false);
      if (body?.config) setExtraVerifyDraft({ ...DEFAULT_CLIENT_EXTRA_VERIFICATION, ...body.config });
      invalidateAll();
      toast({
        title: body?.config?.required
          ? "Extra Login Verification Armed"
          : "Extra Login Verification Updated",
        description: body?.config?.required
          ? "This client will be challenged right after password verification on their next sign-in."
          : "Post-password verification rule saved.",
      });
    },
    onError: (err: any) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const issueClearanceCodeMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/extra-verification/clearance-code`, adminKey, {
        method: "POST",
        body: JSON.stringify({ ttlMinutes: clearanceTtl }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to generate clearance code");
      return body as { code: string; expiresAt: string };
    },
    onSuccess: (body) => {
      setGeneratedClearance({ code: body.code, expiresAt: body.expiresAt });
      setCopiedClearance(false);
      setExtraVerifyDraft((prev) => ({
        ...prev,
        allowClearanceCode: true,
        hasActiveClearanceCode: true,
        clearanceCodeExpiresAt: body.expiresAt,
      }));
      invalidateAll();
      toast({ title: "One-Time Clearance Code Issued", description: `Valid until ${new Date(body.expiresAt).toLocaleString()}` });
    },
    onError: (err: any) => toast({ title: "Generation failed", description: err.message, variant: "destructive" }),
  });

  // ── Security Actions ────────────────────────────────────────────────────────
  const resetLinkMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/password-reset-link`, adminKey, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to generate password reset link");
      return body;
    },
    onSuccess: (body) => {
      setResetResult({
        userId: body.userId,
        userName: body.userName,
        email: body.email,
        clientRef: body.clientRef ?? null,
        resetUrl: new URL(body.resetPath, window.location.origin).toString(),
        expiresAt: body.expiresAt,
      });
      setCopiedReset(false);
      invalidateAll();
      toast({ title: "Password Reset Link Generated" });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const activateAccountMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/activate-account`, adminKey, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to activate client account");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Account Activated", description: "Client initial deposit marked as completed." });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const revokeSessionsMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/revoke-sessions`, adminKey, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to revoke sessions");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Sessions Revoked", description: "All active client sessions have been terminated." });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const revokeSingleSessionMutation = useMutation({
    mutationFn: async (prefix: string) => {
      const res = await adminFetch(`/api/admin/users/${userId}/sessions/${encodeURIComponent(prefix)}/revoke`, adminKey, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to revoke device session");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Device Session Terminated", description: "Selected client session has been signed out." });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const disable2faMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/disable-2fa`, adminKey, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to reset 2FA");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "2FA Disabled", description: "Authenticator cleared and recovery codes invalidated." });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const freezeAllAccountsMutation = useMutation({
    mutationFn: async (frozen: boolean) => {
      const res = await adminFetch(`/api/admin/users/${userId}/accounts/freeze-all`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          frozen,
          reason: frozen ? "All custody accounts frozen by administrator." : undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update custody account freeze state");
      return body as { ok: boolean; frozen: boolean; count: number };
    },
    onSuccess: (body) => {
      invalidateAll();
      toast({
        title: body.frozen ? "All Custody Accounts Frozen" : "All Custody Accounts Unfrozen",
        description: `${body.count} custody account${body.count === 1 ? "" : "s"} updated.`,
      });
    },
    onError: (err: any) => toast({ title: "Bulk Account Action Failed", description: err.message, variant: "destructive" }),
  });

  const lockAllCardsMutation = useMutation({
    mutationFn: async (locked: boolean) => {
      const res = await adminFetch(`/api/admin/users/${userId}/cards/lock-all`, adminKey, {
        method: "POST",
        body: JSON.stringify({ locked }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update wealth cards");
      return body as { ok: boolean; locked: boolean; count: number };
    },
    onSuccess: (body) => {
      invalidateAll();
      toast({
        title: body.locked ? "All Wealth Cards Locked" : "All Wealth Cards Unlocked",
        description: `${body.count} non-cancelled card${body.count === 1 ? "" : "s"} updated.`,
      });
    },
    onError: (err: any) => toast({ title: "Bulk Card Action Failed", description: err.message, variant: "destructive" }),
  });

  const approveAllPendingMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/approve-pending`, adminKey, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to batch-approve pending submissions");
      return body as { ok: boolean; approvedPayees: number; approvedAccountRequests: number };
    },
    onSuccess: (body) => {
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["/api/admin/payees"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/account-requests"] });
      toast({
        title: "Pending Submissions Approved",
        description: `Approved ${body.approvedPayees} beneficiar${body.approvedPayees === 1 ? "y" : "ies"} and ${body.approvedAccountRequests} account request${body.approvedAccountRequests === 1 ? "" : "s"}.`,
      });
    },
    onError: (err: any) => toast({ title: "Batch Approval Failed", description: err.message, variant: "destructive" }),
  });

  const resetPreferencesMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/reset-preferences`, adminKey, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to reset client preferences");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({
        title: "Preferences Reset to Defaults",
        description: "Client alert delivery, session timeout, and light portal theme restored.",
      });
    },
    onError: (err: any) => toast({ title: "Reset Failed", description: err.message, variant: "destructive" }),
  });

  const clearPending2faMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/security/clear-pending-2fa`, adminKey, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to clear pending 2FA setup");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({
        title: "Pending 2FA Enrollment Cleared",
        description: "Client can now initiate a clean Authenticator setup from Security settings.",
      });
    },
    onError: (err: any) => toast({ title: "Action Failed", description: err.message, variant: "destructive" }),
  });

  const quickToggleAccountLockMutation = useMutation({
    mutationFn: async (payload: {
      accountId: number;
      patch: {
        isFrozen?: boolean;
        blockOutgoingTransfers?: boolean;
        blockTrading?: boolean;
        isHiddenFromClient?: boolean;
      };
    }) => {
      const currentAcc = data?.accounts?.find((a) => a.id === payload.accountId);
      const res = await adminFetch(`/api/admin/accounts/${payload.accountId}/controls`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          isHiddenFromClient: payload.patch.isHiddenFromClient ?? Boolean(currentAcc?.isHiddenFromClient),
          isFrozen: payload.patch.isFrozen ?? Boolean(currentAcc?.isFrozen),
          blockOutgoingTransfers: payload.patch.blockOutgoingTransfers ?? Boolean(currentAcc?.blockOutgoingTransfers),
          blockTrading: payload.patch.blockTrading ?? Boolean(currentAcc?.blockTrading),
          statusNote: currentAcc?.statusNote || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to toggle account control");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Account lock updated" });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const updateActivationStageMutation = useMutation({
    mutationFn: async (stage: "required" | "pending_review" | "completed") => {
      const res = await adminFetch(`/api/admin/users/${userId}/profile`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ initialDepositStatus: stage }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update activation stage");
      return body;
    },
    onSuccess: (_body, stage) => {
      invalidateAll();
      toast({ title: "Activation stage updated", description: `Set client activation status to "${stage}".` });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const extend2faMutation = useMutation({
    mutationFn: async (payload: {
      challengeTtlMinutes?: number;
      setupTtlMinutes?: number;
      sessionTtlHours?: number;
      totpToleranceSeconds?: number | null;
      usePlatformDefaults?: boolean;
      extendPendingSetupMinutes?: number;
      extendPendingChallengeMinutes?: number;
      reason?: string;
    }) => {
      const res = await adminFetch(`/api/admin/users/${userId}/2fa-expiration`, adminKey, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update 2FA expiration");
      return body;
    },
    onSuccess: (body) => {
      setMfaExpiryReason("");
      invalidateAll();
      const details: string[] = [];
      if (body.usingPlatformDefaults) details.push("Using global platform defaults");
      if (typeof body.totpToleranceSeconds === "number") details.push(`Authenticator window ±${body.totpToleranceSeconds}s`);
      if (body.extendedPendingChallenges > 0) details.push(`${body.extendedPendingChallenges} active login challenge extended`);
      if (body.extendedActiveSessions > 0) details.push(`${body.extendedActiveSessions} active 2FA session extended`);
      if (body.pendingSetupExpiresAt) details.push(`setup window valid until ${new Date(body.pendingSetupExpiresAt).toLocaleString()}`);
      toast({
        title: "Client 2FA Expiration Updated",
        description: details.length > 0 ? details.join(" · ") : "2FA verification and session windows updated.",
      });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  // ── Accounts & Holdings CRUD ────────────────────────────────────────────────
  const [newAccType, setNewAccType] = useState<(typeof ACCOUNT_TYPES)[number]>("Brokerage Account");
  const [newAccDisplayName, setNewAccDisplayName] = useState("");
  const [newAccCurrency, setNewAccCurrency] = useState<string>("");
  const [editingAccount, setEditingAccount] = useState<any | null>(null);
  const [editAccType, setEditAccType] = useState<(typeof ACCOUNT_TYPES)[number]>("Brokerage Account");
  const [editAccDisplayName, setEditAccDisplayName] = useState("");
  const [editAccCurrency, setEditAccCurrency] = useState<string>("");
  const [editAccDemo, setEditAccDemo] = useState(false);
  const [acctLockDraft, setAcctLockDraft] = useState({
    isHiddenFromClient: false,
    isFrozen: false,
    blockOutgoingTransfers: false,
    blockTrading: false,
    statusNote: "",
  });

  useEffect(() => {
    if (selectedAccountId == null || !data?.accounts) return;
    const found = data.accounts.find((a) => a.id === selectedAccountId);
    if (!found) return;
    setAcctLockDraft({
      isHiddenFromClient: Boolean(found.isHiddenFromClient),
      isFrozen: Boolean(found.isFrozen),
      blockOutgoingTransfers: Boolean(found.blockOutgoingTransfers),
      blockTrading: Boolean(found.blockTrading),
      statusNote: found.statusNote || "",
    });
  }, [selectedAccountId, data?.accounts]);

  const saveAccountControlsMutation = useMutation({
    mutationFn: async (accountId: number) => {
      const res = await adminFetch(`/api/admin/accounts/${accountId}/controls`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          isHiddenFromClient: acctLockDraft.isHiddenFromClient,
          isFrozen: acctLockDraft.isFrozen,
          blockOutgoingTransfers: acctLockDraft.blockOutgoingTransfers,
          blockTrading: acctLockDraft.blockTrading,
          statusNote: acctLockDraft.statusNote.trim() || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update account access locks");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Account locks updated" });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const [adjustBalanceAccount, setAdjustBalanceAccount] = useState<any | null>(null);
  const [editingTxn, setEditingTxn] = useState<any | null>(null);
  const [balanceMode, setBalanceMode] = useState<"set" | "credit" | "debit">("set");
  const [balanceAmountInput, setBalanceAmountInput] = useState("");
  const [balanceReasonInput, setBalanceReasonInput] = useState("");

  const openAdjustBalanceModal = (acc: any, initialMode: "set" | "credit" | "debit" = "set") => {
    const rawNum = Number(acc?.balance ?? 0);
    setAdjustBalanceAccount(acc);
    setBalanceMode(initialMode);
    setBalanceAmountInput(initialMode === "set" ? (Number.isFinite(rawNum) ? rawNum.toFixed(2) : "0.00") : "");
    setBalanceReasonInput("");
  };

  const adjustBalanceMutation = useMutation({
    mutationFn: async () => {
      if (!adjustBalanceAccount) throw new Error("No account selected");
      const res = await adminFetch(`/api/admin/accounts/${adjustBalanceAccount.id}/balance`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          mode: balanceMode,
          amount: balanceAmountInput.trim(),
          reason: balanceReasonInput.trim() || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to adjust balance");
      return body;
    },
    onSuccess: (body) => {
      const targetAcc = adjustBalanceAccount;
      const targetCurr = accountCurrency(targetAcc, data?.user);
      setAdjustBalanceAccount(null);
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      toast({
        title: "Account Balance Updated",
        description: `${accountLabel(targetAcc)}: ${formatBalance(body.previousBalance ?? 0, targetCurr)} → ${formatBalance(body.newBalance ?? 0, targetCurr)}`,
      });
    },
    onError: (err: any) =>
      toast({
        title: "Balance update failed",
        description: err?.message || "Could not adjust account balance.",
        variant: "destructive",
      }),
  });

  // ── Switch Individual Account Currency Modal ────────────────────────────────
  const [currencySwitchAccount, setCurrencySwitchAccount] = useState<any | null>(null);
  const [switchCurrTarget, setSwitchCurrTarget] = useState<string>("USD");
  const [switchCurrMode, setSwitchCurrMode] = useState<"convert" | "relabel">("convert");
  const [switchCurrRate, setSwitchCurrRate] = useState<string>("");
  const [switchCurrRateFetching, setSwitchCurrRateFetching] = useState(false);
  const [switchCurrRateUnavailable, setSwitchCurrRateUnavailable] = useState(false);
  const [switchCurrConvertHoldings, setSwitchCurrConvertHoldings] = useState(true);
  const [switchCurrReason, setSwitchCurrReason] = useState("");

  const openSwitchCurrencyModal = (acc: any) => {
    const currentAccCurr = accountCurrency(acc, data?.user);
    setCurrencySwitchAccount(acc);
    setSwitchCurrTarget(currentAccCurr);
    setSwitchCurrMode(Math.abs(Number(acc?.balance || 0)) > 0 ? "convert" : "relabel");
    setSwitchCurrRate("1");
    setSwitchCurrRateUnavailable(false);
    setSwitchCurrConvertHoldings(true);
    setSwitchCurrReason("");
  };

  useEffect(() => {
    if (!currencySwitchAccount) return;
    const prevCurr = accountCurrency(currencySwitchAccount, data?.user);
    const nextCurr: BalanceCurrency =
      switchCurrTarget === "__inherit__"
        ? clientBalanceCurrency(data?.user)
        : (switchCurrTarget as BalanceCurrency);
    if (prevCurr === nextCurr) {
      setSwitchCurrRate("1");
      setSwitchCurrRateUnavailable(false);
      setSwitchCurrRateFetching(false);
      return;
    }
    let cancelled = false;
    setSwitchCurrRateFetching(true);
    setSwitchCurrRateUnavailable(false);
    adminFetch(`/api/admin/fx-rate?from=${encodeURIComponent(prevCurr)}&to=${encodeURIComponent(nextCurr)}`, adminKey)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && body?.available && typeof body.rate === "number" && Number.isFinite(body.rate) && body.rate > 0) {
          setSwitchCurrRate(String(body.rate));
          setSwitchCurrRateUnavailable(false);
        } else {
          setSwitchCurrRate("");
          setSwitchCurrRateUnavailable(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSwitchCurrRate("");
          setSwitchCurrRateUnavailable(true);
        }
      })
      .finally(() => {
        if (!cancelled) setSwitchCurrRateFetching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currencySwitchAccount?.id, switchCurrTarget, data?.user?.displayCurrency, adminKey]);

  const switchAccountCurrencyMutation = useMutation({
    mutationFn: async () => {
      if (!currencySwitchAccount) throw new Error("No account selected");
      const targetOverride = switchCurrTarget === "__inherit__" ? null : (switchCurrTarget as BalanceCurrency);
      const res = await adminFetch(`/api/admin/accounts/${currencySwitchAccount.id}/currency`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          currency: targetOverride,
          mode: switchCurrMode,
          customRate: switchCurrMode === "convert" && switchCurrRate.trim() ? Number(switchCurrRate.trim()) : undefined,
          convertHoldings: switchCurrConvertHoldings,
          reason: switchCurrReason.trim() || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to switch account currency");
      return body;
    },
    onSuccess: (body) => {
      const targetAcc = currencySwitchAccount;
      setCurrencySwitchAccount(null);
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      toast({
        title: "Account Currency Updated",
        description: `${accountLabel(targetAcc)}: ${body.previousCurrency} → ${body.newCurrency} (${formatBalance(body.newBalance ?? 0, body.newCurrency)})`,
      });
    },
    onError: (err: any) =>
      toast({
        title: "Currency switch failed",
        description: err?.message || "Could not switch account currency.",
        variant: "destructive",
      }),
  });

  const accountMaintenanceMutation = useMutation({
    mutationFn: async (payload: {
      accountId: number;
      action: "enroll_or_update" | "pause" | "resume" | "exempt" | "unexempt" | "charge_now";
      funding?: "cash_only" | "fee_overdraft";
      backfillFromOpening?: boolean;
    }) => {
      const { accountId: targetAccountId, ...bodyPayload } = payload;
      const res = await adminFetch(`/api/admin/fees/accounts/${targetAccountId}/control`, adminKey, {
        method: "POST",
        body: JSON.stringify(bodyPayload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Maintenance fee update failed");
      return body;
    },
    onSuccess: (body) => {
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      const assessedCount = Array.isArray(body?.assessments) ? body.assessments.length : 0;
      toast({
        title: "Account Maintenance Updated",
        description: assessedCount > 0
          ? `Action "${body.action}" completed and ${assessedCount} maintenance assessment${assessedCount === 1 ? "" : "s"} processed.`
          : `Action "${body.action || "update"}" completed.`,
      });
    },
    onError: (err: any) =>
      toast({
        title: "Maintenance Update Failed",
        description: err.message,
        variant: "destructive",
      }),
  });

  const createAccountMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch(`/api/admin/users/${userId}/accounts`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          accountType: newAccType,
          displayName: newAccDisplayName.trim() || null,
          currency: newAccCurrency ? (newAccCurrency as BalanceCurrency) : null,
          isDemo: false,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to create account");
      return body;
    },
    onSuccess: () => {
      setNewAccDisplayName("");
      setNewAccCurrency("");
      invalidateAll();
      toast({ title: "Account provisioned" });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const updateAccountMutation = useMutation({
    mutationFn: async () => {
      if (!editingAccount) return;
      const res = await adminFetch(`/api/admin/accounts/${editingAccount.id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          accountType: editAccType,
          displayName: editAccDisplayName.trim() || null,
          currency: editAccCurrency ? (editAccCurrency as BalanceCurrency) : null,
          isDemo: editAccDemo,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update account");
      return body;
    },
    onSuccess: () => {
      setEditingAccount(null);
      invalidateAll();
      toast({ title: "Account updated" });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const deleteAccountMutation = useMutation({
    mutationFn: async (accountId: number) => {
      const res = await adminFetch(`/api/admin/accounts/${accountId}`, adminKey, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to delete account");
      return body;
    },
    onSuccess: (body, deletedId) => {
      if (selectedAccountId === deletedId) {
        setSelectedAccountId(null);
      }
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      notifyAdminDeleteSuccess({
        toast,
        title: "Account deleted",
        description: body?.message || "Custody account archived and removed.",
        adminKey,
        undoId: body?.undoId,
        qc: queryClient,
      });
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const [holdingAccId, setHoldingAccId] = useState<string>("");
  const [holdingSymbol, setHoldingSymbol] = useState("");
  const [holdingShares, setHoldingShares] = useState("");
  const [holdingBuyPrice, setHoldingBuyPrice] = useState("");
  const [holdingCurPrice, setHoldingCurPrice] = useState("");
  const [editingHoldingTerm, setEditingHoldingTerm] = useState<HoldingFixedTermTarget | null>(null);
  const [earlyReleaseDecisionTarget, setEarlyReleaseDecisionTarget] = useState<{
    holding: HoldingFixedTermTarget;
    decision: "approve_unlock" | "decline";
  } | null>(null);

  const addHoldingMutation = useMutation({
    mutationFn: async (accountIdOverride?: number) => {
      const targetAccId = Number(accountIdOverride || holdingAccId || data?.accounts?.[0]?.id);
      if (!targetAccId) throw new Error("Select an account first");
      const res = await adminFetch(`/api/admin/accounts/${targetAccId}/investments`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          symbol: holdingSymbol.trim().toUpperCase(),
          shares: Number(holdingShares),
          purchasePrice: Number(holdingBuyPrice),
          currentPrice: holdingCurPrice ? Number(holdingCurPrice) : Number(holdingBuyPrice),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to add holding");
      return body;
    },
    onSuccess: () => {
      setHoldingSymbol("");
      setHoldingShares("");
      setHoldingBuyPrice("");
      setHoldingCurPrice("");
      invalidateAll();
      toast({ title: "Holding added to account" });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const deleteHoldingMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/investments/${id}`, adminKey, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to remove holding");
      return body;
    },
    onSuccess: (body) => {
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      notifyAdminDeleteSuccess({
        toast,
        title: "Holding removed",
        description: body?.message || "Investment holding archived and removed.",
        adminKey,
        undoId: body?.undoId,
        qc: queryClient,
      });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  // ── Cards CRUD ──────────────────────────────────────────────────────────────
  const [cardLabel, setCardLabel] = useState("");
  const [cardKind, setCardKind] = useState<CardKind>("virtual");
  const [cardNetwork, setCardNetwork] = useState<CardNetwork>("Visa");
  const [cardLimit, setCardLimit] = useState("15000");
  const [cardAccountId, setCardAccountId] = useState("");
  const [editingCard, setEditingCard] = useState<ClientCardRecord | null>(null);
  const [editCardForm, setEditCardForm] = useState({
    label: "",
    cardKind: "virtual" as CardKind,
    network: "Visa" as CardNetwork,
    status: "active" as CardStatus,
    dailyLimit: "15000",
    last4: "",
    expiry: "",
    accountId: "",
    adminNotes: "",
  });

  const openEditCardModal = (c: ClientCardRecord) => {
    setEditingCard(c);
    setEditCardForm({
      label: c.label || "",
      cardKind: c.cardKind,
      network: c.network,
      status: c.status,
      dailyLimit: String(c.dailyLimit ?? "10000"),
      last4: c.last4 || "",
      expiry: c.expiry || "",
      accountId: c.accountId ? String(c.accountId) : "",
      adminNotes: c.adminNotes || "",
    });
  };

  const issueCardMutation = useMutation({
    mutationFn: async () => {
      const limitCheck = validatePositiveAmount(cardLimit || "10000", { min: 100, max: 5000000, label: "Daily card limit" });
      if (!limitCheck.valid) throw new Error(limitCheck.message);
      const res = await adminFetch(`/api/admin/users/${userId}/cards`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          accountId: cardAccountId ? Number(cardAccountId) : null,
          cardKind,
          label: cardLabel.trim(),
          network: cardNetwork,
          dailyLimit: limitCheck.value,
          status: "active",
          fraudProtection: true,
          onlinePayments: true,
          internationalSpend: true,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to issue card");
      return body;
    },
    onSuccess: () => {
      setCardLabel("");
      invalidateAll();
      toast({ title: "Card issued for client" });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const updateCardMutation = useMutation({
    mutationFn: async ({ id, patch }: { id: number; patch: Record<string, any> }) => {
      const res = await adminFetch(`/api/admin/cards/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update card");
      return body;
    },
    onSuccess: () => {
      invalidateAll();
      setEditingCard(null);
    },
    onError: (err: any) => toast({ title: "Card update failed", description: err.message, variant: "destructive" }),
  });

  const deleteCardMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/cards/${id}`, adminKey, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to delete card");
      return body;
    },
    onSuccess: (body) => {
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      notifyAdminDeleteSuccess({
        toast,
        title: "Card revoked",
        description: body?.message || "Wealth card archived and removed.",
        adminKey,
        undoId: body?.undoId,
        qc: queryClient,
      });
    },
    onError: (err: any) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  // ── Client Transactions Reject, Notify & Delete CRUD ────────────────────────
  const [deleteTxnTarget, setDeleteTxnTarget] = useState<{
    id: number;
    description: string;
    amount: string | number;
    status: string;
    transactionType: string;
    fromAccountCurrency?: string | null;
    toAccountCurrency?: string | null;
  } | null>(null);
  const [reverseTxnBalance, setReverseTxnBalance] = useState(true);
  const [selectedTxnIds, setSelectedTxnIds] = useState<number[]>([]);
  const [bulkDeleteTxnsOpen, setBulkDeleteTxnsOpen] = useState(false);
  const [bulkReverseTxnBalance, setBulkReverseTxnBalance] = useState(true);

  const buildClientTxnDetails = (txn: any): TransferNotificationDetails => {
    const formattedAmount = formatBalance(
      txn.amount,
      accountCurrency(
        { currency: txn.fromAccountCurrency ?? txn.toAccountCurrency },
        user,
      ),
    );
    const fromAccountName = txn.fromAccountLabel
      ? `${txn.fromAccountLabel}${txn.fromAccountNumber ? ` (${txn.fromAccountNumber})` : ""}`
      : null;
    const toAccountName = txn.toAccountLabel
      ? `${txn.toAccountLabel}${txn.toAccountNumber ? ` (${txn.toAccountNumber})` : ""}`
      : null;
    return {
      reference: `TXN-${txn.id}`,
      amount: formattedAmount,
      transactionType: txn.transactionType ?? null,
      fromAccountName,
      toAccountName,
      payeeName: txn.payeeName ?? null,
      description: txn.description ?? null,
      evidenceRef: txn.evidenceRef ?? null,
    };
  };

  const [rejectTxnTarget, setRejectTxnTarget] = useState<any | null>(null);
  const [rejectTxnReason, setRejectTxnReason] = useState("");
  const [rejectTxnNotifyClient, setRejectTxnNotifyClient] = useState(true);
  const [rejectTxnChannels, setRejectTxnChannels] = useState<NotificationChannel[]>(["in_app", "email"]);
  const [rejectTxnClientMsg, setRejectTxnClientMsg] = useState("");
  const [rejectTxnSubject, setRejectTxnSubject] = useState("");
  const [rejectTxnMsgEdited, setRejectTxnMsgEdited] = useState(false);

  const [notifyDeclineTxnTarget, setNotifyDeclineTxnTarget] = useState<any | null>(null);
  const [notifyDeclineReason, setNotifyDeclineReason] = useState("");
  const [notifyDeclineChannels, setNotifyDeclineChannels] = useState<NotificationChannel[]>(["in_app", "email"]);
  const [notifyDeclineSubject, setNotifyDeclineSubject] = useState("");
  const [notifyDeclineMessage, setNotifyDeclineMessage] = useState("");
  const [notifyDeclineMsgEdited, setNotifyDeclineMsgEdited] = useState(false);

  const toggleDeclineChannel = (
    setter: React.Dispatch<React.SetStateAction<NotificationChannel[]>>,
    channel: NotificationChannel,
  ) => {
    setter((prev) =>
      prev.includes(channel) ? prev.filter((c) => c !== channel) : [...prev, channel],
    );
  };

  const syncRejectTxnDraft = (txn: any, reasonText: string, force = false) => {
    if (!txn) return;
    if (!force && rejectTxnMsgEdited) return;
    const details = buildClientTxnDetails(txn);
    if (!reasonText.trim()) {
      setRejectTxnSubject("");
      setRejectTxnClientMsg("");
      return;
    }
    setRejectTxnSubject(buildTransferDeclineSubject({ reason: reasonText, details }));
    setRejectTxnClientMsg(buildTransferDeclineMessage({ reason: reasonText, details }));
  };

  const openRejectTxnDialog = (txn: any) => {
    setRejectTxnReason("");
    setRejectTxnNotifyClient(true);
    setRejectTxnChannels(["in_app", "email"]);
    setRejectTxnClientMsg("");
    setRejectTxnSubject("");
    setRejectTxnMsgEdited(false);
    setRejectTxnTarget(txn);
  };

  const syncNotifyDeclineTxnDraft = (txn: any, reasonText: string, force = false) => {
    if (!txn) return;
    if (!force && notifyDeclineMsgEdited) return;
    const details = buildClientTxnDetails(txn);
    if (!reasonText.trim()) {
      setNotifyDeclineSubject("");
      setNotifyDeclineMessage("");
      return;
    }
    setNotifyDeclineSubject(buildTransferDeclineSubject({ reason: reasonText, details }));
    setNotifyDeclineMessage(buildTransferDeclineMessage({ reason: reasonText, details }));
  };

  const openNotifyDeclineTxnDialog = (txn: any) => {
    const initialReason = String(txn?.auditReason || txn?.adminNotes || "");
    const details = buildClientTxnDetails(txn);
    setNotifyDeclineReason(initialReason);
    setNotifyDeclineChannels(["in_app", "email"]);
    setNotifyDeclineMsgEdited(false);
    if (initialReason.trim()) {
      setNotifyDeclineSubject(buildTransferDeclineSubject({ reason: initialReason, details }));
      setNotifyDeclineMessage(buildTransferDeclineMessage({ reason: initialReason, details }));
    } else {
      setNotifyDeclineSubject("");
      setNotifyDeclineMessage("");
    }
    setNotifyDeclineTxnTarget(txn);
  };

  const rejectTransactionMutation = useMutation({
    mutationFn: async ({
      id,
      reason,
      notifyClient,
      clientMessage,
      notificationSubject,
      channels,
    }: {
      id: number;
      reason: string;
      notifyClient: boolean;
      clientMessage?: string;
      notificationSubject?: string;
      channels?: NotificationChannel[];
    }) => {
      const res = await adminFetch(`/api/admin/transactions/${id}/reject`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          reason,
          notifyClient,
          ...(notifyClient && clientMessage ? { clientMessage } : {}),
          ...(notifyClient && notificationSubject ? { notificationSubject } : {}),
          ...(notifyClient && channels && channels.length > 0 ? { channels } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to reject transaction");
      return body;
    },
    onSuccess: (body) => {
      toast({
        title: body?.clientNotified ? "Rejected & Client Notified" : "Transaction Rejected",
        description: body?.message || "Transaction updated.",
      });
      setRejectTxnTarget(null);
      setRejectTxnReason("");
      setRejectTxnClientMsg("");
      setRejectTxnSubject("");
      setRejectTxnMsgEdited(false);
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/logs"] });
    },
    onError: (err: any) =>
      toast({
        title: "Rejection failed",
        description: err?.message || "Could not reject transaction.",
        variant: "destructive",
      }),
  });

  const notifyDeclineMutation = useMutation({
    mutationFn: async ({
      id,
      reason,
      clientMessage,
      notificationSubject,
      channels,
    }: {
      id: number;
      reason: string;
      clientMessage?: string;
      notificationSubject?: string;
      channels: NotificationChannel[];
    }) => {
      const res = await adminFetch(`/api/admin/transactions/${id}/notify-decline`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          reason,
          ...(clientMessage ? { clientMessage } : {}),
          ...(notificationSubject ? { notificationSubject } : {}),
          channels,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to send decline notification");
      return body;
    },
    onSuccess: (body) => {
      toast({
        title: "Decline Notification Sent",
        description: body?.message || "Client notified.",
      });
      setNotifyDeclineTxnTarget(null);
      setNotifyDeclineReason("");
      setNotifyDeclineSubject("");
      setNotifyDeclineMessage("");
      setNotifyDeclineMsgEdited(false);
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/logs"] });
    },
    onError: (err: any) =>
      toast({
        title: "Notification failed",
        description: err?.message || "Could not notify client.",
        variant: "destructive",
      }),
  });

  const deleteTransactionMutation = useMutation({
    mutationFn: async (target: NonNullable<typeof deleteTxnTarget>) => {
      const reverseBalance = target.status === "completed" && reverseTxnBalance ? "true" : "false";
      const res = await adminFetch(
        `/api/admin/transactions/${target.id}?reverseBalance=${reverseBalance}`,
        adminKey,
        { method: "DELETE" },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to delete transaction");
      return body;
    },
    onSuccess: (body, target) => {
      setSelectedTxnIds((prev) => prev.filter((id) => id !== target.id));
      setDeleteTxnTarget(null);
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wire-transfers"] });
      notifyAdminDeleteSuccess({
        toast,
        title: `Transaction #${target.id} deleted`,
        description: body?.balanceReversed
          ? "Transaction archived, removed, and account balance impact reversed."
          : "Transaction archived and removed from client ledger.",
        adminKey,
        undoId: body?.undoId,
        qc: queryClient,
      });
    },
    onError: (err: any) =>
      toast({
        title: "Delete failed",
        description: err?.message || "Failed to delete transaction.",
        variant: "destructive",
      }),
  });

  const bulkDeleteTransactionsMutation = useMutation({
    mutationFn: async (ids: number[]) => {
      const res = await adminFetch("/api/admin/bulk-delete", adminKey, {
        method: "POST",
        body: JSON.stringify({
          kind: "transaction",
          ids,
          reverseBalance: bulkReverseTxnBalance,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Bulk delete failed");
      return body;
    },
    onSuccess: (body, ids) => {
      setSelectedTxnIds((prev) => prev.filter((id) => !ids.includes(id)));
      setBulkDeleteTxnsOpen(false);
      invalidateAll();
      invalidateAllAdminQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wire-transfers"] });
      notifyAdminDeleteSuccess({
        toast,
        title: `Deleted ${body?.deletedCount ?? ids.length} transaction(s)`,
        description: "Selected client transactions archived and removed.",
        adminKey,
        batchId: body?.batchId,
        qc: queryClient,
      });
    },
    onError: (err: any) =>
      toast({
        title: "Bulk delete failed",
        description: err?.message || "Could not delete selected transactions.",
        variant: "destructive",
      }),
  });

  // ── Beneficiary Direct Add & Edit ───────────────────────────────────────────
  const [newPayeeScope, setNewPayeeScope] = useState<"domestic" | "international">("domestic");
  const [newPayeeType, setNewPayeeType] = useState<"individual" | "business">("individual");
  const [newPayeeName, setNewPayeeName] = useState("");
  const [newPayeeBank, setNewPayeeBank] = useState("");
  const [newPayeeAcct, setNewPayeeAcct] = useState("");
  const [newPayeeRouting, setNewPayeeRouting] = useState("");
  const [newPayeeCountry, setNewPayeeCountry] = useState("CA");
  const [newPayeeAddress1, setNewPayeeAddress1] = useState("");
  const [newPayeeAddress2, setNewPayeeAddress2] = useState("");
  const [newPayeeCity, setNewPayeeCity] = useState("");
  const [newPayeeState, setNewPayeeState] = useState("");
  const [newPayeePostal, setNewPayeePostal] = useState("");
  const [newPayeeRegId, setNewPayeeRegId] = useState("");
  const [newPayeeContactPerson, setNewPayeeContactPerson] = useState("");
  const [editingPayee, setEditingPayee] = useState<any | null>(null);
  const [editPayeeForm, setEditPayeeForm] = useState({
    name: "",
    bankName: "",
    accountNumber: "",
    routingNumber: "",
    country: "CA",
    type: "individual" as "individual" | "business",
    status: "approved" as "pending_approval" | "approved" | "rejected",
    addressLine1: "",
    addressLine2: "",
    city: "",
    stateProvince: "",
    postalCode: "",
    businessRegistrationId: "",
    contactPerson: "",
    adminNotes: "",
  });

  const openEditPayeeModal = (p: any) => {
    setEditingPayee(p);
    const iso = p.country === "Domestic" ? "Domestic" : (resolveCountryIso(p.country || "") || "CA");
    setEditPayeeForm({
      name: p.name || "",
      bankName: p.bankName || "",
      accountNumber: p.accountNumber || "",
      routingNumber: p.routingNumber || "",
      country: iso,
      type: p.type === "business" ? "business" : "individual",
      status: p.status || "approved",
      addressLine1: p.addressLine1 || "",
      addressLine2: p.addressLine2 || "",
      city: p.city || "",
      stateProvince: p.stateProvince || "",
      postalCode: p.postalCode || "",
      businessRegistrationId: p.businessRegistrationId || "",
      contactPerson: p.contactPerson || "",
      adminNotes: p.adminNotes || "",
    });
  };

  const addPayeeMutation = useMutation({
    mutationFn: async () => {
      const cur = clientBalanceCurrency(data?.user);
      const targetCountry =
        newPayeeScope === "domestic" ? "Domestic" : destinationCountryName(newPayeeCountry || "CA");
      const check = validateBeneficiaryDetails({
        scope: newPayeeScope,
        type: newPayeeType,
        name: newPayeeName,
        bankName: newPayeeBank,
        accountNumber: newPayeeAcct,
        routingNumber: newPayeeRouting,
        country: targetCountry,
        currency: cur,
        addressLine1: newPayeeAddress1,
        addressLine2: newPayeeAddress2,
        city: newPayeeCity,
        stateProvince: newPayeeState,
        postalCode: newPayeePostal,
        businessRegistrationId: newPayeeRegId,
        contactPerson: newPayeeContactPerson,
        requireAddress: true,
      });
      if (!check.valid) {
        throw new Error(check.message);
      }
      const res = await adminFetch(`/api/admin/users/${userId}/payees`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          name: newPayeeName.trim(),
          bankName: newPayeeBank.trim(),
          accountNumber: check.accountNumber,
          routingNumber: check.routingNumber,
          country: targetCountry,
          currency: cur,
          type: newPayeeType,
          addressLine1: check.address.addressLine1,
          addressLine2: check.address.addressLine2,
          city: check.address.city,
          stateProvince: check.address.stateProvince,
          postalCode: check.address.postalCode,
          businessRegistrationId: check.address.businessRegistrationId,
          contactPerson: check.address.contactPerson,
          status: "approved",
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to add beneficiary");
      return body;
    },
    onSuccess: () => {
      setNewPayeeName("");
      setNewPayeeBank("");
      setNewPayeeAcct("");
      setNewPayeeRouting("");
      setNewPayeeAddress1("");
      setNewPayeeAddress2("");
      setNewPayeeCity("");
      setNewPayeeState("");
      setNewPayeePostal("");
      setNewPayeeRegId("");
      setNewPayeeContactPerson("");
      invalidateAll();
      toast({ title: "Beneficiary added & pre-approved" });
    },
    onError: (err: any) => toast({ title: "Invalid Beneficiary Details", description: err.message, variant: "destructive" }),
  });

  const updatePayeeMutation = useMutation({
    mutationFn: async ({ id, patch }: { id: number; patch: Record<string, any> }) => {
      const res = await adminFetch(`/api/admin/payees/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update beneficiary");
      return body;
    },
    onSuccess: () => {
      setEditingPayee(null);
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["/api/admin/payees"] });
      toast({ title: "Beneficiary updated" });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const copyResetLink = async () => {
    if (!resetResult) return;
    try {
      await navigator.clipboard.writeText(resetResult.resetUrl);
      setCopiedReset(true);
      setTimeout(() => setCopiedReset(false), 2500);
    } catch {
      toast({ title: "Copy manually from box below" });
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400 text-sm">
        <RefreshCw className="w-4 h-4 animate-spin mr-2" /> Loading client control center…
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="rounded-lg border border-rose-500/30 bg-[#0E1623] p-6 space-y-3">
        <p className="text-sm font-semibold text-rose-300">Unable to load client profile</p>
        <p className="text-xs text-slate-400">{(error as Error)?.message || "Record unavailable."}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={onBack} className="border-slate-700 text-slate-200">
            <ArrowLeft className="w-3.5 h-3.5 mr-1.5" /> Back
          </Button>
          <Button size="sm" onClick={() => void refetch()} className="bg-emerald-600 text-white">
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const { user, contactDetails, security, application, accounts, accountRequests = [], investments, fixedTermPositions = [], transactions, payees, institutionalTransfers, displayCurrencyAudit, fees } = data;
  const cards = data.cards ?? [];
  const currency = clientBalanceCurrency(user);
  const resLines = formatAddressLines(contactDetails?.residentialAddress);
  const mailLines = formatAddressLines(contactDetails?.mailingAddress);

  const tabs: Array<{ id: DetailTab; label: string }> = [
    { id: "overview", label: "Overview & Profile" },
    { id: "kyc", label: "KYC & Verification" },
    { id: "controls", label: "UI Controls & Banner" },
    { id: "accounts", label: `Accounts & Holdings (${accounts.length})` },
    { id: "fixed-terms", label: `Fixed Terms (${fixedTermPositions.length})` },
    { id: "cards", label: `Cards (${cards.length})` },
    { id: "activity", label: `Activity & Wires (${transactions.length})` },
    { id: "security", label: "Security & Access" },
    { id: "fees", label: "Fees & Contracts" },
  ];

  return (
    <div className="space-y-5" data-testid={`client-detail-view-${user.id}`}>
      {/* Header */}
      <div className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              data-testid="button-back-to-clients"
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Client Directory
            </button>
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <h2 className="text-lg sm:text-xl font-semibold text-white">{user.name}</h2>
              <span className="font-mono text-xs text-slate-400">{user.clientRef || `ID #${user.id}`}</span>
              {user.accountFrozen ? (
                <StatusLabel tone="red">Account Frozen</StatusLabel>
              ) : user.loginRestricted ? (
                <StatusLabel tone="amber">Sign-In Restricted</StatusLabel>
              ) : (
                <StatusLabel tone="emerald">Active</StatusLabel>
              )}
              {user.debtClearanceRequired && <StatusLabel tone="red">Debt Hold</StatusLabel>}
              {(user.initialDepositStatus === "required" || user.initialDepositStatus === "pending_review") && (
                <StatusLabel tone="amber">Awaiting Activation</StatusLabel>
              )}
            </div>
            <p className="text-xs text-slate-400 font-mono break-all sm:break-normal">
              {user.email} · {user.phoneNumber || "No phone"} · {currency}
            </p>
          </div>

          {/* Primary Actions — Grouped by Operational Domain */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditProfileOpen(true)}
              className="w-full sm:w-auto border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
            >
              <PencilLine className="w-3.5 h-3.5 shrink-0" /> Edit Profile
            </Button>
            {onNotifyClient && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onNotifyClient(user.id)}
                data-testid="button-notify-client"
                className="w-full sm:w-auto border-emerald-500/40 bg-emerald-950/30 text-emerald-200 hover:bg-emerald-900/40 text-xs gap-1.5"
              >
                <Send className="w-3.5 h-3.5 shrink-0" /> Notify Client
              </Button>
            )}
            {onChatClient && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onChatClient(user.id)}
                data-testid="button-chat-client"
                className="w-full sm:w-auto border-sky-500/40 bg-sky-950/30 text-sky-200 hover:bg-sky-900/40 text-xs gap-1.5"
              >
                <MessageSquare className="w-3.5 h-3.5 shrink-0" /> Live Chat
              </Button>
            )}
            {(user.initialDepositStatus === "required" || user.initialDepositStatus === "pending_review") && (() => {
              const kycVerified = (data.kyc?.profile?.status || user.kycStatus) === "verified";
              return (
                <Button
                  size="sm"
                  onClick={() => {
                    if (!kycVerified) {
                      setActiveTab("kyc");
                      toast({
                        title: "KYC Verification Required First",
                        description: "Approve the client's KYC verification before activating their account.",
                        variant: "destructive",
                      });
                      return;
                    }
                    activateAccountMutation.mutate();
                  }}
                  disabled={activateAccountMutation.isPending}
                  title={!kycVerified ? "Complete KYC verification before activating account" : "Mark initial deposit completed and unlock full account access"}
                  data-testid="button-admin-activate-account"
                  className={`w-full sm:w-auto ${kycVerified ? "bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5" : "bg-amber-600/80 hover:bg-amber-600 text-white text-xs gap-1.5"}`}
                >
                  <UserCheck className="w-3.5 h-3.5 shrink-0" /> {kycVerified ? "Activate Account" : "Verify KYC First"}
                </Button>
              );
            })()}
            <Button
              size="sm"
              variant="outline"
              onClick={() => resetLinkMutation.mutate()}
              disabled={resetLinkMutation.isPending}
              data-testid="button-generate-password-reset"
              className="w-full sm:w-auto border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0" /> Reset Link
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const payload = {
                  exportedAt: new Date().toISOString(),
                  profile: {
                    id: user.id,
                    clientRef: user.clientRef,
                    name: user.name,
                    email: user.email,
                    phoneNumber: user.phoneNumber,
                    displayCurrency: currency,
                    initialDepositStatus: user.initialDepositStatus,
                    accountFrozen: Boolean(user.accountFrozen),
                    loginRestricted: Boolean(user.loginRestricted),
                    debtClearanceRequired: Boolean(user.debtClearanceRequired),
                  },
                  accounts: accounts.map((a) => ({
                    id: a.id,
                    accountNumber: a.accountNumber,
                    accountType: a.accountType,
                    displayName: a.displayName,
                    currency: accountCurrency(a, user),
                    balance: a.balance,
                    isFrozen: Boolean(a.isFrozen),
                    blockOutgoingTransfers: Boolean(a.blockOutgoingTransfers),
                    blockTrading: Boolean(a.blockTrading),
                    isHiddenFromClient: Boolean(a.isHiddenFromClient),
                  })),
                  holdings: investments,
                  cards,
                  beneficiaries: payees,
                  recentTransactions: transactions.slice(0, 100),
                  controls: { features: featuresDraft, notice: noticeDraft },
                };
                const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.download = `${(user.clientRef || `client-${user.id}`).replace(/[^a-zA-Z0-9_-]/g, "_")}_dossier.json`;
                anchor.click();
                URL.revokeObjectURL(url);
                toast({ title: "Client Dossier Exported", description: "Downloaded complete client JSON report." });
              }}
              data-testid="button-export-client-dossier"
              className="w-full sm:w-auto border-indigo-500/40 bg-indigo-950/25 text-indigo-200 hover:bg-indigo-900/35 text-xs gap-1.5"
            >
              <Download className="w-3.5 h-3.5 shrink-0" /> Export Dossier
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpenDebtNotice(user)}
              data-testid={`debt-notice-detail-${user.id}`}
              className="w-full sm:w-auto border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
            >
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" /> Debt Hold
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => (user.accountFrozen ? onUnfreeze(user) : onFreeze(user))}
              disabled={freezePending}
              className="w-full sm:w-auto border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
            >
              <Snowflake className="w-3.5 h-3.5 shrink-0" /> {user.accountFrozen ? "Unfreeze" : "Freeze"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => (user.loginRestricted ? onUnrestrict(user) : onRestrict(user))}
              disabled={restrictPending}
              className="w-full sm:w-auto border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
            >
              {user.loginRestricted ? <Unlock className="w-3.5 h-3.5 shrink-0" /> : <Lock className="w-3.5 h-3.5 shrink-0" />}
              {user.loginRestricted ? "Unrestrict" : "Restrict"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onDeleteProfile(user)}
              data-testid={`button-detail-delete-user-${user.id}`}
              className="w-full sm:w-auto text-rose-400 hover:text-rose-300 hover:bg-rose-950/30 text-xs gap-1"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" /> Delete
            </Button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-800">
          <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
            <p className="text-[11px] text-slate-400">Cash Balance</p>
            <p className="text-base font-semibold font-mono tabular-nums text-white mt-0.5">
              {formatBalance(user.totalBalance ?? 0, currency)}
            </p>
          </div>
          <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
            <p className="text-[11px] text-slate-400">Custody Accounts</p>
            <p className="text-base font-semibold font-mono tabular-nums text-white mt-0.5">
              {accounts.length} <span className="text-xs font-normal text-slate-400">({investments.length} holdings)</span>
            </p>
          </div>
          <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
            <p className="text-[11px] text-slate-400">Wealth Cards</p>
            <p className="text-base font-semibold font-mono tabular-nums text-white mt-0.5">
              {cards.filter((c) => c.status === "active").length} active{" "}
              <span className="text-xs font-normal text-slate-400">/ {cards.length} total</span>
            </p>
          </div>
          <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
            <p className="text-[11px] text-slate-400">Security Posture</p>
            <p className="text-sm font-medium text-white mt-0.5">
              {security.mfaEnabled ? "2FA Enforced" : "Password Only"} · v{security.version}
            </p>
          </div>
        </div>

        {resetResult && (
          <div className="rounded-md border border-emerald-500/35 bg-emerald-950/30 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0 flex-1">
              <span className="font-semibold text-emerald-300">One-Time Password Reset Link Ready: </span>
              <span className="font-mono text-slate-200 break-all">{resetResult.resetUrl}</span>
            </div>
            <Button size="sm" variant="outline" onClick={copyResetLink} className="h-7 text-xs border-emerald-500/40 text-emerald-300">
              {copiedReset ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
              {copiedReset ? "Copied" : "Copy Link"}
            </Button>
          </div>
        )}
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-800 pb-0">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id !== "accounts") setSelectedAccountId(null);
              }}
              data-testid={`client-detail-tab-${tab.id}`}
              className={`px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? "border-emerald-500 text-white"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ── TAB: OVERVIEW & PROFILE ────────────────────────────────────────── */}
      {activeTab === "overview" && (() => {
        const pendingPayeesForClient = payees.filter((p) => p.status === "pending_approval").length;
        const pendingAccReqsForClient = accountRequests.filter((r: any) => r.status === "pending").length;
        const totalClientPending = pendingPayeesForClient + pendingAccReqsForClient;

        return (
        <div className="space-y-4 sm:space-y-5">
          {totalClientPending > 0 && (
            <section className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5 text-xs">
                <p className="font-semibold text-amber-200 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  {totalClientPending} Pending Submission{totalClientPending === 1 ? "" : "s"} Awaiting Approval
                </p>
                <p className="text-slate-300">
                  {pendingPayeesForClient} pending beneficiar{pendingPayeesForClient === 1 ? "y" : "ies"} ·{" "}
                  {pendingAccReqsForClient} account opening request{pendingAccReqsForClient === 1 ? "" : "s"}
                </p>
              </div>
              <Button
                size="sm"
                disabled={approveAllPendingMutation.isPending}
                onClick={() => approveAllPendingMutation.mutate()}
                data-testid="button-approve-all-client-pending"
                className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5 whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {approveAllPendingMutation.isPending
                  ? "Approving…"
                  : `Approve All Pending (${totalClientPending})`}
              </Button>
            </section>
          )}

          <div className="grid gap-4 sm:gap-5 lg:grid-cols-2">
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">Identity, Contact &amp; Currency</h3>
                <Button size="sm" variant="outline" onClick={() => onOpenCurrency(user)} className="h-7 text-xs border-slate-700 text-slate-200 whitespace-nowrap shrink-0">
                  Display Currency ({currency})
                </Button>
              </div>
              <dl className="divide-y divide-slate-800/80 text-xs">
                <div className="py-2.5 flex flex-col sm:flex-row sm:justify-between gap-1 sm:gap-4">
                  <dt className="text-slate-400">Display Currency</dt>
                  <dd className="text-white font-medium sm:text-right">{currency} — {BALANCE_CURRENCY_INFO[currency]?.name || currency}</dd>
                </div>
                {accounts.length > 0 && (
                  <div className="py-2.5 space-y-2">
                    <dt className="text-slate-400">Account Currencies ({accounts.length})</dt>
                    <dd className="space-y-1.5">
                      {accounts.map((acc) => {
                        const accCurr = accountCurrency(acc, user);
                        return (
                          <div
                            key={acc.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-950/50 px-2.5 py-1.5"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-slate-200">{accountLabel(acc)}</span>{" "}
                              <span className="font-mono text-[11px] text-slate-400">
                                ({accCurr} · {formatBalance(acc.balance, accCurr)})
                              </span>
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openSwitchCurrencyModal(acc)}
                              data-testid={`button-overview-switch-currency-${acc.id}`}
                              className="h-6 px-2 text-[11px] border-amber-500/40 text-amber-200 hover:bg-amber-500/10 whitespace-nowrap shrink-0 gap-1"
                            >
                              <Globe className="w-3 h-3" />
                              Switch Currency
                            </Button>
                          </div>
                        );
                      })}
                    </dd>
                  </div>
                )}
                <div className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <dt className="text-slate-400">Activation Stage</dt>
                  <dd className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "completed", label: "Completed" },
                        { id: "pending_review", label: "Pending Review" },
                        { id: "required", label: "Deposit Required" },
                      ] as const
                    ).map((st) => {
                      const active = user.initialDepositStatus === st.id;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          disabled={updateActivationStageMutation.isPending}
                          onClick={() => updateActivationStageMutation.mutate(st.id)}
                          data-testid={`button-activation-stage-${st.id}`}
                          className={`px-2 py-0.5 rounded border text-[11px] font-medium transition-colors ${
                            active
                              ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                              : "border-slate-700 bg-slate-900/60 text-slate-400 hover:text-white"
                          }`}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </dd>
                </div>
                <div className="py-2.5 flex flex-col sm:flex-row sm:justify-between gap-1 sm:gap-4">
                  <dt className="text-slate-400">Residential Address</dt>
                  <dd className="sm:text-right text-slate-200 break-words">{resLines.length ? resLines.join(", ") : "Not on file"}</dd>
                </div>
                <div className="py-2.5 flex flex-col sm:flex-row sm:justify-between gap-1 sm:gap-4">
                  <dt className="text-slate-400">Mailing Address</dt>
                  <dd className="sm:text-right text-slate-200 break-words">{mailLines.length ? mailLines.join(", ") : "Same as residential"}</dd>
                </div>
                {user.advisorNotes && (
                  <div className="py-2.5">
                    <dt className="text-slate-400 mb-1">Advisor Notes</dt>
                    <dd className="text-slate-200">{user.advisorNotes}</dd>
                  </div>
                )}
              </dl>
              {application && (
                <div className="pt-3 border-t border-slate-800 text-xs space-y-1">
                  <p className="font-semibold text-slate-300">Onboarding KYC Application (#{application.id})</p>
                  <p className="text-slate-400">
                    {formatOnboardingLabel(application.employmentStatus)} · Income {formatOnboardingLabel(application.annualIncome)} · Goal {formatOnboardingLabel(application.investmentGoal)}
                  </p>
                </div>
              )}
            </section>

            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">Client Banking Preferences</h3>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={resetPreferencesMutation.isPending}
                  onClick={() => resetPreferencesMutation.mutate()}
                  data-testid="button-reset-client-preferences"
                  className="h-7 px-2.5 text-[11px] border-amber-500/40 text-amber-200 hover:bg-amber-500/10 gap-1 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3 h-3" />
                  {resetPreferencesMutation.isPending ? "Resetting…" : "Reset Prefs & Theme"}
                </Button>
              </div>
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Statement Delivery</span>
                  <select
                    value={prefsForm.statementDelivery}
                    onChange={(e) => setPrefsForm((p) => ({ ...p, statementDelivery: e.target.value as any }))}
                    className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
                  >
                    <option value="electronic">Electronic Only</option>
                    <option value="electronic_and_mail">Electronic &amp; Mailed Paper</option>
                  </select>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Transaction Activity Alerts</span>
                  <Switch
                    checked={prefsForm.transactionAlerts}
                    onCheckedChange={(v) => setPrefsForm((p) => ({ ...p, transactionAlerts: v }))}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Security Sign-In Alerts</span>
                  <Switch
                    checked={prefsForm.loginAlerts}
                    onCheckedChange={(v) => setPrefsForm((p) => ({ ...p, loginAlerts: v }))}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Inactivity Timeout</span>
                  <select
                    value={prefsForm.sessionTimeoutMinutes}
                    onChange={(e) => setPrefsForm((p) => ({ ...p, sessionTimeoutMinutes: Number(e.target.value) as 5 | 10 | 15 | 25 }))}
                    className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white font-mono"
                  >
                    <option value={5}>5 min</option>
                    <option value={10}>10 min</option>
                    <option value={15}>15 min</option>
                    <option value={25}>25 min</option>
                  </select>
                </div>
                <Button
                  size="sm"
                  onClick={() => savePrefsMutation.mutate()}
                  disabled={savePrefsMutation.isPending}
                  className="w-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs mt-2"
                >
                  {savePrefsMutation.isPending ? "Saving…" : "Save Client Preferences"}
                </Button>
              </div>
            </section>
          </div>
        </div>
        );
      })()}

      {/* ── TAB: PER-CLIENT UI CONTROLS & CUSTOM BANNER ─────────────────────── */}
      {activeTab === "controls" && (() => {
        const searchTerm = controlsSearch.trim().toLowerCase();
        const visibleGroups = FEATURE_GROUPS
          .filter((g) => controlsCategory === "all" || g.category === controlsCategory)
          .map((g) => ({
            ...g,
            rows: !searchTerm
              ? g.rows
              : g.rows.filter(
                  (r) =>
                    r.label.toLowerCase().includes(searchTerm) ||
                    r.description.toLowerCase().includes(searchTerm) ||
                    r.key.toLowerCase().includes(searchTerm),
                ),
          }))
          .filter((g) => g.rows.length > 0);

        const applyPolicyPreset = (preset: "full" | "advisory" | "wire_lock" | "safe_mode" | "read_only") => {
          setControlsDirty(true);
          if (preset === "full") {
            setFeaturesDraft({ ...DEFAULT_CLIENT_FEATURE_FLAGS, canTradeInvestments: true });
            toast({ title: "Full Wealth Access Preset Applied", description: "Click Save Client Controls to commit." });
          } else if (preset === "advisory") {
            setFeaturesDraft({
              ...DEFAULT_CLIENT_FEATURE_FLAGS,
              canWireExternal: false,
              canWireDomestic: false,
              canWireInternational: false,
              canTradeInvestments: false,
              canBuyInvestments: false,
              canSellInvestments: false,
              canRequestNewCards: false,
              canCloseOwnAccounts: false,
              canUseAiAssistant: true,
              canUseLiveChat: true,
              canViewPortfolioPerformance: true,
              canViewFeeStatements: true,
            });
            toast({ title: "Advisory Monitor Preset Applied", description: "Read & review only; click Save Client Controls to commit." });
          } else if (preset === "wire_lock") {
            setFeaturesDraft((f) => ({
              ...f,
              canWireExternal: false,
              canWireDomestic: false,
              canWireInternational: false,
              canTradeInvestments: false,
              canBuyInvestments: false,
              canSellInvestments: false,
              autoApproveWires: false,
              autoApproveBeneficiaries: false,
              requireApprovalForInternalTransfers: true,
            }));
            toast({ title: "Wire & Trade Lock Applied", description: "Outflows & trading paused; click Save Client Controls to commit." });
          } else if (preset === "safe_mode") {
            setFeaturesDraft({
              ...DEFAULT_CLIENT_FEATURE_FLAGS,
              canOpenAccounts: false,
              canCloseOwnAccounts: false,
              canTransferInternal: false,
              requireApprovalForInternalTransfers: true,
              canWireExternal: false,
              canWireDomestic: false,
              canWireInternational: false,
              requireWireReference: true,
              canAddBeneficiaries: false,
              canDeleteBeneficiaries: false,
              autoApproveBeneficiaries: false,
              autoApproveWires: false,
              autoApproveAccountRequests: false,
              canInstitutionalTransfer: false,
              canTradeInvestments: false,
              canBuyInvestments: false,
              canSellInvestments: false,
              canRequestNewCards: false,
              canManageOwnCards: false,
              canLockOwnCardsOnly: true,
              canEditContactDetails: false,
              canEditPreferences: false,
              canEditKyc: false,
              canUploadKycDocuments: false,
              canDisable2fa: false,
              canManageSessions: false,
              lockSecurityPreferences: true,
              forceHideBalances: true,
              require2faEnrollment: true,
            });
            toast({ title: "Restricted Safe Mode Applied", description: "Balances masked and edits locked; click Save Client Controls to commit." });
          } else {
            setFeaturesDraft({
              ...DEFAULT_CLIENT_FEATURE_FLAGS,
              canOpenAccounts: false,
              canCloseOwnAccounts: false,
              canTransferInternal: false,
              canWireExternal: false,
              canWireDomestic: false,
              canWireInternational: false,
              canAddBeneficiaries: false,
              canDeleteBeneficiaries: false,
              autoApproveBeneficiaries: false,
              autoApproveWires: false,
              autoApproveAccountRequests: false,
              canInstitutionalTransfer: false,
              canTradeInvestments: false,
              canBuyInvestments: false,
              canSellInvestments: false,
              canRequestNewCards: false,
              canManageOwnCards: false,
              canLockOwnCardsOnly: true,
              canEditContactDetails: false,
              canEditPreferences: false,
              canEditKyc: false,
              canUploadKycDocuments: false,
              canViewSecurityActivity: false,
              canChangePassword: false,
              canDisable2fa: false,
              canManageSessions: false,
            });
          }
        };

        return (
        <div className="space-y-4 sm:space-y-5">
          <div className="rounded-lg border border-slate-800 bg-[#0E1623] px-3.5 sm:px-5 py-3.5 sm:py-4 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Sliders className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-semibold text-white">Client UI Permissions, Limits &amp; Dashboard Notice</h3>
                  <p className="text-xs text-slate-400">
                    Search or filter 45+ granular switches, quantitative caps, card permissions, and banner notices for {user.name}.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto">
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full sm:w-auto border-emerald-500/40 text-emerald-300 text-xs"
                  onClick={() => applyPolicyPreset("full")}
                >
                  Enable All
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full sm:w-auto border-sky-500/40 text-sky-300 text-xs"
                  onClick={() => applyPolicyPreset("advisory")}
                >
                  Advisory Monitor
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full sm:w-auto border-amber-500/40 text-amber-300 text-xs"
                  onClick={() => applyPolicyPreset("wire_lock")}
                >
                  Wire &amp; Trade Lock
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full sm:w-auto border-rose-500/40 text-rose-300 text-xs"
                  onClick={() => applyPolicyPreset("safe_mode")}
                >
                  Restricted Safe Mode
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="col-span-2 sm:col-span-1 w-full sm:w-auto border-slate-700 text-amber-300 text-xs"
                  onClick={() => applyPolicyPreset("read_only")}
                >
                  Read-Only Preset
                </Button>
                <Button
                  size="sm"
                  onClick={() => saveControlsMutation.mutate()}
                  disabled={saveControlsMutation.isPending}
                  data-testid="button-save-client-controls"
                  className="col-span-2 sm:col-span-1 w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500 text-white text-xs whitespace-nowrap shrink-0"
                >
                  {saveControlsMutation.isPending ? "Saving…" : controlsDirty ? "Save Changes *" : "Save Client Controls"}
                </Button>
              </div>
            </div>

            {/* Search & Domain Filter Strip */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-800/80">
              <div className="relative flex-1 sm:max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={controlsSearch}
                  onChange={(e) => setControlsSearch(e.target.value)}
                  placeholder="Filter permissions (e.g. wire, AI, KYC, fee, 2FA)…"
                  data-testid="input-search-client-controls"
                  className="h-8 pl-8 bg-slate-900 border-slate-700 text-white text-xs"
                />
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 sm:flex-wrap">
                {(
                  [
                    { id: "all", label: "All Controls" },
                    { id: "navigation", label: "Workspace & AI" },
                    { id: "transfers", label: "Wires & Trades" },
                    { id: "auto_approval", label: "Auto-Approval" },
                    { id: "cards", label: "Cards & Exports" },
                    { id: "security", label: "Profile & Security" },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setControlsCategory(cat.id)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap shrink-0 ${
                      controlsCategory === cat.id
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                        : "bg-slate-900/60 border-slate-700 text-slate-400 hover:text-white"
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <div className="space-y-4">
              {visibleGroups.length === 0 ? (
                <div className="rounded-lg border border-slate-800 bg-[#0E1623] p-8 text-center text-xs text-slate-400">
                  No controls match &quot;{controlsSearch}&quot;. Clear the filter to show all permission groups.
                </div>
              ) : (
                visibleGroups.map((group) => (
                  <section key={group.title} className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
                    <div className="px-3.5 sm:px-5 py-3 border-b border-slate-800 bg-slate-950/40 flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-semibold text-white">{group.title}</h4>
                        <p className="text-[11px] text-slate-400">{group.subtitle}</p>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400 shrink-0">{group.rows.length} toggles</span>
                    </div>
                    <div className="divide-y divide-slate-800/80">
                      {group.rows.map((row) => {
                        const enabled = Boolean(featuresDraft[row.key]);
                        return (
                          <div key={row.key} className="flex items-center justify-between gap-3 sm:gap-4 px-3.5 sm:px-5 py-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-medium text-white">{row.label}</span>
                                <StatusLabel tone={enabled ? "emerald" : "neutral"}>
                                  {enabled ? "On" : "Off"}
                                </StatusLabel>
                              </div>
                              <p className="text-[11px] text-slate-400 mt-0.5">{row.description}</p>
                            </div>
                            <Switch
                              checked={enabled}
                              onCheckedChange={(val) => {
                                setControlsDirty(true);
                                setFeaturesDraft((f) => ({ ...f, [row.key]: val }));
                              }}
                              data-testid={`switch-client-${row.key}`}
                              className="shrink-0"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))
              )}

              {/* Quantitative Caps, Allowed Card Kinds & Valuation Mode */}
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
                <div>
                  <h4 className="text-xs font-semibold text-white">Quantitative Limits, Card Kinds &amp; Market Valuation Mode</h4>
                  <p className="text-[11px] text-slate-400">Optional caps override platform-wide defaults for this specific client. Leave blank for no client-specific cap.</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                  <div className="space-y-1">
                    <label className="text-slate-300">Daily Wire Limit ({currency})</label>
                    <Input
                      type="number"
                      min="1"
                      placeholder="No custom cap"
                      value={featuresDraft.dailyWireLimit ?? ""}
                      onChange={(e) => {
                        setControlsDirty(true);
                        const raw = e.target.value.trim();
                        setFeaturesDraft((f) => ({
                          ...f,
                          dailyWireLimit: raw === "" ? null : Number(raw),
                        }));
                      }}
                      data-testid="input-limit-dailyWireLimit"
                      className="h-8 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300">Max Single Wire ({currency})</label>
                    <Input
                      type="number"
                      min="1"
                      placeholder="No custom cap"
                      value={featuresDraft.maxSingleWireAmount ?? ""}
                      onChange={(e) => {
                        setControlsDirty(true);
                        const raw = e.target.value.trim();
                        setFeaturesDraft((f) => ({
                          ...f,
                          maxSingleWireAmount: raw === "" ? null : Number(raw),
                        }));
                      }}
                      data-testid="input-limit-maxSingleWireAmount"
                      className="h-8 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300">Daily Internal Transfer Cap ({currency})</label>
                    <Input
                      type="number"
                      min="1"
                      placeholder="No custom cap"
                      value={featuresDraft.dailyInternalTransferLimit ?? ""}
                      onChange={(e) => {
                        setControlsDirty(true);
                        const raw = e.target.value.trim();
                        setFeaturesDraft((f) => ({
                          ...f,
                          dailyInternalTransferLimit: raw === "" ? null : Number(raw),
                        }));
                      }}
                      data-testid="input-limit-dailyInternalTransferLimit"
                      className="h-8 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300">Max Saved Beneficiaries</label>
                    <Input
                      type="number"
                      min="1"
                      max="100"
                      placeholder="No custom cap"
                      value={featuresDraft.maxSavedBeneficiaries ?? ""}
                      onChange={(e) => {
                        setControlsDirty(true);
                        const raw = e.target.value.trim();
                        setFeaturesDraft((f) => ({
                          ...f,
                          maxSavedBeneficiaries: raw === "" ? null : Number(raw),
                        }));
                      }}
                      data-testid="input-limit-maxSavedBeneficiaries"
                      className="h-8 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300">Max Single Trade ({currency})</label>
                    <Input
                      type="number"
                      min="1"
                      placeholder="No custom cap"
                      value={featuresDraft.maxTradeAmount ?? ""}
                      onChange={(e) => {
                        setControlsDirty(true);
                        const raw = e.target.value.trim();
                        setFeaturesDraft((f) => ({
                          ...f,
                          maxTradeAmount: raw === "" ? null : Number(raw),
                        }));
                      }}
                      data-testid="input-limit-maxTradeAmount"
                      className="h-8 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300">Max Card Daily Limit ({currency})</label>
                    <Input
                      type="number"
                      min="100"
                      placeholder="No custom cap"
                      value={featuresDraft.maxCardDailyLimit ?? ""}
                      onChange={(e) => {
                        setControlsDirty(true);
                        const raw = e.target.value.trim();
                        setFeaturesDraft((f) => ({
                          ...f,
                          maxCardDailyLimit: raw === "" ? null : Number(raw),
                        }));
                      }}
                      data-testid="input-limit-maxCardDailyLimit"
                      className="h-8 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                    />
                  </div>
                </div>
                <div className="space-y-1 text-xs">
                  <label className="text-slate-300">Portfolio Valuation Mode</label>
                  <select
                    value={featuresDraft.liveValuationMode || "inherit"}
                    onChange={(e) => {
                      setControlsDirty(true);
                      setFeaturesDraft((f) => ({
                        ...f,
                        liveValuationMode: e.target.value as "inherit" | "live" | "fixed",
                      }));
                    }}
                    className="w-full h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white text-xs"
                  >
                    <option value="inherit">Inherit Global Platform</option>
                    <option value="live">Force Live Market Pricing</option>
                    <option value="fixed">Force Fixed Book Pricing</option>
                  </select>
                </div>
                <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
                  <label className="text-xs text-slate-300 block">Allowed Client-Requestable Card Kinds</label>
                  <div className="flex flex-wrap gap-3 pt-1">
                    {CARD_KINDS.map((kind) => {
                      const active = (featuresDraft.allowedCardKinds || []).includes(kind);
                      return (
                        <label key={kind} className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                          <Checkbox
                            checked={active}
                            onCheckedChange={(checked) => {
                              setControlsDirty(true);
                              setFeaturesDraft((f) => {
                                const current = f.allowedCardKinds || [];
                                const next = checked
                                  ? Array.from(new Set([...current, kind]))
                                  : current.filter((k) => k !== kind);
                                return { ...f, allowedCardKinds: next };
                              });
                            }}
                          />
                          {CARD_KIND_LABELS[kind]}
                        </label>
                      );
                    })}
                  </div>
                </div>
              </section>
            </div>

            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-4 h-fit">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-[#C6A15B]" />
                  <h4 className="text-sm font-semibold text-white">Custom Advisor Notice</h4>
                </div>
                <Switch
                  checked={noticeDraft.enabled}
                  onCheckedChange={(val) => {
                    setControlsDirty(true);
                    setNoticeDraft((n) => ({ ...n, enabled: val }));
                  }}
                />
              </div>
              <p className="text-xs text-slate-400">
                Displays a dedicated banner across the top of this client&apos;s portal pages.
              </p>
              <div className="space-y-1.5">
                <label className="text-xs text-slate-300">Severity</label>
                <select
                  value={noticeDraft.severity}
                  onChange={(e) => {
                    setControlsDirty(true);
                    setNoticeDraft((n) => ({ ...n, severity: e.target.value as NoticeSeverity }));
                  }}
                  className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
                >
                  <option value="info">Information</option>
                  <option value="warning">Advisory Warning</option>
                  <option value="critical">Critical Action Required</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-slate-300">Banner Title</label>
                <Input
                  value={noticeDraft.title}
                  onChange={(e) => {
                    setControlsDirty(true);
                    setNoticeDraft((n) => ({ ...n, title: e.target.value }));
                  }}
                  placeholder="e.g. Updated Tax Form Required"
                  className="bg-slate-900 border-slate-700 text-white text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-slate-300">Message</label>
                <Textarea
                  rows={4}
                  value={noticeDraft.message}
                  onChange={(e) => {
                    setControlsDirty(true);
                    setNoticeDraft((n) => ({ ...n, message: e.target.value }));
                  }}
                  placeholder="Instructions or advisor notice shown to this client."
                  className="bg-slate-900 border-slate-700 text-white text-xs resize-none"
                />
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
                <div>
                  <span className="text-xs text-white font-medium block">Require Client Acknowledgment</span>
                  <span className="text-[11px] text-slate-400">Shows an Acknowledge button and records timestamp when read.</span>
                </div>
                <Switch
                  checked={Boolean(noticeDraft.requireAcknowledge)}
                  onCheckedChange={(val) => {
                    setControlsDirty(true);
                    setNoticeDraft((n) => ({ ...n, requireAcknowledge: val }));
                  }}
                />
              </div>
              {noticeDraft.acknowledgedAt && (
                <p className="text-[11px] text-emerald-300 font-mono">
                  Acknowledged by client on {new Date(noticeDraft.acknowledgedAt).toLocaleString()}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setControlsDirty(true);
                    setNoticeDraft({ ...DEFAULT_CLIENT_NOTICE });
                  }}
                  data-testid="button-clear-disable-notice"
                  className="h-8 text-xs border-rose-500/40 text-rose-300 hover:bg-rose-500/10 gap-1.5"
                >
                  <Ban className="w-3.5 h-3.5" /> Clear &amp; Disable Notice
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={saveControlsMutation.isPending}
                  onClick={() => saveControlsMutation.mutate()}
                  className="h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white"
                >
                  Save Notice &amp; Controls
                </Button>
              </div>
            </section>
          </div>
        </div>
        );
      })()}

      {/* ── TAB: ACCOUNTS & HOLDINGS ────────────────────────────────────────── */}
      {activeTab === "accounts" && (() => {
        const openedAccount = selectedAccountId != null
          ? accounts.find((a) => a.id === selectedAccountId) ?? null
          : null;

        if (openedAccount) {
          const openedCurrency = accountCurrency(openedAccount, user);
          const openedIsCustomCurr = accountHasCurrencyOverride(openedAccount);
          const accountHoldings = investments.filter((inv) => Number(inv.accountId) === openedAccount.id);
          const accountHoldingsValue = accountHoldings.reduce(
            (sum, inv) => sum + Number(inv.shares || 0) * Number(inv.currentPrice || inv.purchasePrice || 0),
            0,
          );
          const accountCash = Number(openedAccount.balance || 0);
          const accountTransactions = transactions.filter(
            (t) => Number(t.fromAccountId) === openedAccount.id || Number(t.toAccountId) === openedAccount.id,
          );
          const accountEnrollments = fees.enrollments.filter((e) => Number(e.accountId) === openedAccount.id);
          const accountContracts = fees.contracts.filter((c) => Number(c.accountId) === openedAccount.id);
          const accountAssessments = fees.assessments.filter((a) => Number(a.accountId) === openedAccount.id);

          return (
            <div className="space-y-4 sm:space-y-5" data-testid={`admin-account-workspace-${openedAccount.id}`}>
              {/* Workspace Header */}
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setSelectedAccountId(null)}
                      data-testid="button-back-to-client-accounts"
                      className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" /> Back to Client Accounts
                    </button>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-semibold text-white">{accountLabel(openedAccount)}</h3>
                      <span className="font-mono text-xs text-slate-400">{openedAccount.accountNumber}</span>
                      <StatusLabel tone={openedAccount.isDemo ? "amber" : "emerald"}>
                        {openedAccount.isDemo ? "Demo" : openedAccount.accountType}
                      </StatusLabel>
                      <StatusLabel tone={openedIsCustomCurr ? "amber" : "neutral"}>
                        {openedCurrency}{openedIsCustomCurr ? " · Custom" : " · Default"}
                      </StatusLabel>
                    </div>
                    <p className="text-xs text-slate-400">
                      {user.name} · {openedAccount.accountType} · Account Currency{" "}
                      <span className="text-white font-medium">{openedCurrency}</span>{" "}
                      ({BALANCE_CURRENCY_INFO[openedCurrency]?.name || openedCurrency})
                    </p>
                  </div>

                  <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openSwitchCurrencyModal(openedAccount)}
                      data-testid="button-workspace-switch-currency"
                      className="w-full sm:w-auto border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20 text-xs gap-1.5 whitespace-nowrap"
                    >
                      <Globe className="w-3.5 h-3.5 shrink-0" /> Switch Currency ({openedCurrency})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => openAdjustBalanceModal(openedAccount, "set")}
                      data-testid="button-workspace-adjust-balance"
                      className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5 whitespace-nowrap"
                    >
                      <DollarSign className="w-3.5 h-3.5 shrink-0" /> Change Balance
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEditingAccount(openedAccount);
                        setEditAccType(openedAccount.accountType);
                        setEditAccDisplayName(openedAccount.displayName || "");
                        setEditAccCurrency(openedAccount.currency || "");
                        setEditAccDemo(Boolean(openedAccount.isDemo));
                      }}
                      data-testid="button-workspace-edit-account"
                      className="w-full sm:w-auto border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs gap-1.5 whitespace-nowrap"
                    >
                      <PencilLine className="w-3.5 h-3.5 shrink-0" /> Edit Details
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => deleteAccountMutation.mutate(openedAccount.id)}
                      data-testid="button-workspace-delete-account"
                      className="w-full sm:w-auto text-rose-400 hover:text-rose-300 hover:bg-rose-950/30 text-xs gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" /> Delete
                    </Button>
                  </div>
                </div>

                {/* Account Metrics Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-800">
                  <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
                    <p className="text-[11px] text-slate-400">Cash Balance ({openedCurrency})</p>
                    <p
                      className={`text-base font-semibold font-mono tabular-nums mt-0.5 ${accountCash < 0 ? "text-rose-400" : "text-white"}`}
                      data-testid={`workspace-account-balance-${openedAccount.id}`}
                    >
                      {formatBalance(openedAccount.balance, openedCurrency)}
                    </p>
                  </div>
                  <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
                    <p className="text-[11px] text-slate-400">Holdings Market Value ({openedCurrency})</p>
                    <p className="text-base font-semibold font-mono tabular-nums text-white mt-0.5">
                      {formatBalance(accountHoldingsValue, openedCurrency)}
                    </p>
                  </div>
                  <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
                    <p className="text-[11px] text-slate-400">Total Account Value ({openedCurrency})</p>
                    <p className="text-base font-semibold font-mono tabular-nums text-emerald-300 mt-0.5">
                      {formatBalance(accountCash + accountHoldingsValue, openedCurrency)}
                    </p>
                  </div>
                  <div className="rounded-md bg-slate-950/60 border border-slate-800/80 px-3.5 py-2.5">
                    <p className="text-[11px] text-slate-400">Account Ledger Entries</p>
                    <p className="text-base font-semibold font-mono tabular-nums text-white mt-0.5">
                      {accountTransactions.length}
                    </p>
                  </div>
                </div>
              </section>

              {/* Per-Account Access & Locks */}
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-3" data-testid={`workspace-account-locks-${openedAccount.id}`}>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <h4 className="text-sm font-semibold text-white">Per-Account Access &amp; Compliance Locks</h4>
                    <p className="text-xs text-slate-400">Isolate or restrict activity on this individual account without affecting other accounts.</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={saveAccountControlsMutation.isPending}
                    onClick={() => saveAccountControlsMutation.mutate(openedAccount.id)}
                    data-testid="button-save-account-locks"
                    className="w-full sm:w-auto h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs shrink-0"
                  >
                    {saveAccountControlsMutation.isPending ? "Saving…" : "Save Account Locks"}
                  </Button>
                </div>
                <div className="grid gap-2.5 sm:gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                  <label className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/50 px-3 py-2.5 cursor-pointer">
                    <span className="text-slate-200">Freeze Account</span>
                    <Switch
                      checked={acctLockDraft.isFrozen}
                      onCheckedChange={(v) => setAcctLockDraft((d) => ({ ...d, isFrozen: v }))}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/50 px-3 py-2.5 cursor-pointer">
                    <span className="text-slate-200">Block Outgoing Transfers</span>
                    <Switch
                      checked={acctLockDraft.blockOutgoingTransfers}
                      onCheckedChange={(v) => setAcctLockDraft((d) => ({ ...d, blockOutgoingTransfers: v }))}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/50 px-3 py-2.5 cursor-pointer">
                    <span className="text-slate-200">Block Trading Orders</span>
                    <Switch
                      checked={acctLockDraft.blockTrading}
                      onCheckedChange={(v) => setAcctLockDraft((d) => ({ ...d, blockTrading: v }))}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/50 px-3 py-2.5 cursor-pointer">
                    <span className="text-slate-200">Hide From Client UI</span>
                    <Switch
                      checked={acctLockDraft.isHiddenFromClient}
                      onCheckedChange={(v) => setAcctLockDraft((d) => ({ ...d, isHiddenFromClient: v }))}
                    />
                  </label>
                </div>
                <Input
                  value={acctLockDraft.statusNote}
                  onChange={(e) => setAcctLockDraft((d) => ({ ...d, statusNote: e.target.value }))}
                  placeholder="Optional restriction notice shown to client for this account (e.g. Pending escrow verification)"
                  className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                />
              </section>

              {/* Monthly Maintenance Fee Control */}
              {(() => {
                const activeAccEnrollment =
                  accountEnrollments.find((e) => e.state !== "ended") || accountEnrollments[0] || null;
                const isExempt = Boolean(openedAccount.maintenanceFeeExempt);
                const isActiveOverdraft =
                  activeAccEnrollment?.state === "active" && activeAccEnrollment?.scheduleFunding === "fee_overdraft";
                const statusDescription = isExempt
                  ? "Exempt from automatic monthly maintenance fees"
                  : !activeAccEnrollment
                    ? "Unenrolled — no monthly maintenance plan active"
                    : `${activeAccEnrollment.state[0].toUpperCase()}${activeAccEnrollment.state.slice(1)} · ${activeAccEnrollment.scheduleFunding === "fee_overdraft" ? "Overdraft authorized" : "Cash-only"}`;

                return (
                  <section
                    className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-3"
                    data-testid={`workspace-maintenance-control-${openedAccount.id}`}
                  >
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div className="space-y-1">
                        <h4 className="text-sm font-semibold text-white">Monthly Maintenance Fee Control</h4>
                        <p className="text-xs text-slate-400">
                          <span className={isExempt ? "text-slate-400" : isActiveOverdraft ? "text-emerald-300 font-medium" : "text-amber-300 font-medium"}>
                            {statusDescription}
                          </span>
                          {activeAccEnrollment?.scheduleName && (
                            <> · {activeAccEnrollment.scheduleName} ({formatCAD(activeAccEnrollment.scheduleTotal || "0")}/mo)</>
                          )}
                          {accountCash < 0 && (
                            <> · <span className="text-rose-300 font-mono">Overdrawn {formatBalance(accountCash, openedCurrency)}</span></>
                          )}
                        </p>
                      </div>
                      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
                        {!isExempt ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={accountMaintenanceMutation.isPending || activeAccEnrollment?.state === "paused"}
                              data-testid="button-workspace-charge-maintenance"
                              onClick={() => accountMaintenanceMutation.mutate({
                                accountId: openedAccount.id,
                                action: "charge_now",
                                funding: "fee_overdraft",
                              })}
                              className="h-8 px-3 text-xs border-amber-500/40 text-amber-200 hover:bg-amber-500/10 whitespace-nowrap shrink-0"
                            >
                              Charge Monthly Fee Now
                            </Button>
                            {!isActiveOverdraft ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={accountMaintenanceMutation.isPending}
                                data-testid="button-workspace-enforce-overdraft"
                                onClick={() => accountMaintenanceMutation.mutate({
                                  accountId: openedAccount.id,
                                  action: "enroll_or_update",
                                  funding: "fee_overdraft",
                                  backfillFromOpening: true,
                                })}
                                className="h-8 px-3 text-xs border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                              >
                                Enforce Overdraft
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={accountMaintenanceMutation.isPending}
                                onClick={() => accountMaintenanceMutation.mutate({
                                  accountId: openedAccount.id,
                                  action: "enroll_or_update",
                                  funding: "cash_only",
                                })}
                                className="h-8 px-3 text-xs border-slate-700 text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
                              >
                                Switch to Cash-Only
                              </Button>
                            )}
                            {activeAccEnrollment?.state === "active" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={accountMaintenanceMutation.isPending}
                                onClick={() => accountMaintenanceMutation.mutate({
                                  accountId: openedAccount.id,
                                  action: "pause",
                                })}
                                className="h-8 px-3 text-xs border-slate-700 text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
                              >
                                Pause
                              </Button>
                            )}
                            {activeAccEnrollment?.state === "paused" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={accountMaintenanceMutation.isPending}
                                onClick={() => accountMaintenanceMutation.mutate({
                                  accountId: openedAccount.id,
                                  action: "resume",
                                })}
                                className="h-8 px-3 text-xs border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                              >
                                Resume
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={accountMaintenanceMutation.isPending}
                              data-testid="button-workspace-exempt-maintenance"
                              onClick={() => accountMaintenanceMutation.mutate({
                                accountId: openedAccount.id,
                                action: "exempt",
                              })}
                              className="h-8 px-3 text-xs border-rose-900 text-rose-200 hover:bg-rose-950/30 whitespace-nowrap shrink-0"
                            >
                              Exempt
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={accountMaintenanceMutation.isPending}
                            data-testid="button-workspace-unexempt-maintenance"
                            onClick={() => accountMaintenanceMutation.mutate({
                              accountId: openedAccount.id,
                              action: "unexempt",
                            })}
                            className="h-8 px-3 text-xs border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                          >
                            Re-enable Maintenance
                          </Button>
                        )}
                      </div>
                    </div>
                  </section>
                );
              })()}

              {/* Scoped Holdings for this Account */}
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-4">
                <h4 className="text-sm font-semibold text-white flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-[#C6A15B]" /> Account Holdings ({accountHoldings.length})
                </h4>
                <div className="grid gap-2.5 sm:grid-cols-4 items-end bg-slate-950/50 border border-slate-800 p-3 rounded-md">
                  <Input
                    placeholder="Symbol (AAPL)"
                    value={holdingSymbol}
                    onChange={(e) => setHoldingSymbol(e.target.value)}
                    className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                  />
                  <Input
                    type="number"
                    placeholder="Shares"
                    value={holdingShares}
                    onChange={(e) => setHoldingShares(e.target.value)}
                    className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                  />
                  <Input
                    type="number"
                    placeholder="Cost / Price"
                    value={holdingBuyPrice}
                    onChange={(e) => setHoldingBuyPrice(e.target.value)}
                    className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                  />
                  <Button
                    size="sm"
                    disabled={!holdingSymbol.trim() || !holdingShares || !holdingBuyPrice || addHoldingMutation.isPending}
                    onClick={() => addHoldingMutation.mutate(openedAccount.id)}
                    className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                  >
                    Add Holding
                  </Button>
                </div>
                <div className="divide-y divide-slate-800/70 text-xs">
                  {accountHoldings.length === 0 ? (
                    <p className="py-4 text-center text-slate-500">No holdings held in this account.</p>
                  ) : (
                    accountHoldings.map((inv) => (
                      <div key={inv.id} className="flex flex-wrap items-center justify-between py-2.5 gap-3">
                        <div className="space-y-1">
                          <div>
                            <span className="font-mono font-semibold text-white">{inv.symbol}</span>{" "}
                            <span className="text-slate-400">· {Number(inv.shares).toFixed(4)} shares</span>
                          </div>
                          <HoldingFixedTermBadge holding={inv} />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono tabular-nums text-emerald-300">
                            {formatBalance(Number(inv.shares) * Number(inv.currentPrice || inv.purchasePrice), openedCurrency)}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 border-slate-700 text-slate-200 hover:bg-slate-800 text-[11px]"
                            onClick={() =>
                              setEditingHoldingTerm({
                                ...inv,
                                userId: user.id,
                                userName: user.name,
                                accountLabel: accountLabel(openedAccount),
                              })
                            }
                          >
                            <Lock className="w-3 h-3 mr-1" /> Fixed Term
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-rose-400"
                            onClick={() => deleteHoldingMutation.mutate(inv.id)}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Scoped Transactions for this Account */}
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
                <div className="px-3.5 sm:px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
                  <h4 className="text-sm font-semibold text-white">Account Transactions ({accountTransactions.length})</h4>
                </div>
                <div className="divide-y divide-slate-800/70 text-xs">
                  {accountTransactions.length === 0 ? (
                    <p className="p-6 text-center text-slate-500">No transactions recorded for this account.</p>
                  ) : (
                    accountTransactions.map((t) => {
                      const isInbound = Number(t.toAccountId) === openedAccount.id && Number(t.fromAccountId) !== openedAccount.id;
                      const isOutbound = Number(t.fromAccountId) === openedAccount.id && Number(t.toAccountId) !== openedAccount.id;
                      return (
                        <div key={t.id} className="px-3.5 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
                          <div className="min-w-0">
                            <p className="text-white truncate">{t.description || t.transactionType}</p>
                            <p className="font-mono text-[11px] text-slate-400">
                              #{t.id} · {t.transactionType} · {isInbound ? "Credit" : isOutbound ? "Debit" : "Internal"} ·{" "}
                              {new Date(t.createdAt).toLocaleDateString()}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <span className={`font-mono tabular-nums font-semibold ${isInbound ? "text-emerald-300" : isOutbound ? "text-rose-300" : "text-white"}`}>
                              {isInbound ? "+" : isOutbound ? "-" : ""}
                              {formatBalance(t.amount, openedCurrency)}
                            </span>
                            <StatusLabel tone={t.status === "completed" ? "emerald" : t.status === "failed" ? "red" : "amber"}>
                              {t.status}
                            </StatusLabel>
                            {t.postingRequestStatus !== "pending_second_admin" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setEditingTxn({ ...t, userName: user.name })}
                                data-testid={`button-edit-account-txn-${t.id}`}
                                aria-label={`Edit transaction #${t.id}`}
                                className="h-7 px-2 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 gap-1 whitespace-nowrap shrink-0"
                              >
                                <PencilLine className="w-3 h-3" />
                                Edit
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={deleteTransactionMutation.isPending}
                              onClick={() => {
                                setReverseTxnBalance(t.status === "completed");
                                setDeleteTxnTarget({
                                  id: t.id,
                                  description: t.description || t.transactionType || `Transaction #${t.id}`,
                                  amount: t.amount,
                                  status: t.status,
                                  transactionType: t.transactionType,
                                });
                              }}
                              data-testid={`button-delete-account-txn-${t.id}`}
                              aria-label={`Delete transaction #${t.id}`}
                              className="h-7 px-2 text-[11px] border-rose-500/40 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 gap-1 whitespace-nowrap shrink-0"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </Button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {(accountEnrollments.length > 0 || accountContracts.length > 0 || accountAssessments.length > 0) && (
                <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-3 text-xs">
                  <h4 className="text-sm font-semibold text-white">Account Fee Plans &amp; Assessments</h4>
                  <div className="grid gap-3 md:grid-cols-3">
                    <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 space-y-1.5">
                      <p className="font-semibold text-slate-300">Fee Enrollments ({accountEnrollments.length})</p>
                      {accountEnrollments.length === 0 ? (
                        <p className="text-slate-500">None</p>
                      ) : (
                        accountEnrollments.map((e) => (
                          <div key={e.id} className="text-slate-400">
                            {e.scheduleName || `Schedule #${e.scheduleId}`} · <span className="text-white">{e.state}</span>
                          </div>
                        ))
                      )}
                    </div>
                    <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 space-y-1.5">
                      <p className="font-semibold text-slate-300">Management Contracts ({accountContracts.length})</p>
                      {accountContracts.length === 0 ? (
                        <p className="text-slate-500">None</p>
                      ) : (
                        accountContracts.map((c) => (
                          <div key={c.id} className="text-slate-400">
                            {c.annualRatePercent}% · Min {formatCAD(c.annualMinimum)} · <span className="text-white">{c.state}</span>
                          </div>
                        ))
                      )}
                    </div>
                    <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 space-y-1.5">
                      <p className="font-semibold text-slate-300">Fee Assessments ({accountAssessments.length})</p>
                      {accountAssessments.length === 0 ? (
                        <p className="text-slate-500">None</p>
                      ) : (
                        accountAssessments.slice(0, 8).map((a) => (
                          <div key={a.id} className="flex justify-between gap-2 text-slate-400">
                            <span>{a.kind} ({a.period})</span>
                            <span className="font-mono text-white">{formatCAD(a.total)} · {a.status}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </section>
              )}
            </div>
          );
        }

        return (
        <div className="space-y-4 sm:space-y-6">
          {/* Open New Account Directly */}
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Wallet className="w-4 h-4 text-emerald-400 shrink-0" /> Provision New Custody Account
            </h3>
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
              <select
                value={newAccType}
                onChange={(e) => setNewAccType(e.target.value as any)}
                className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
              >
                {ACCOUNT_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <Input
                value={newAccDisplayName}
                onChange={(e) => setNewAccDisplayName(e.target.value)}
                placeholder="Optional custom label (e.g. Family Trust)"
                className="bg-slate-900 border-slate-700 text-white text-xs h-9"
              />
              <select
                value={newAccCurrency}
                onChange={(e) => setNewAccCurrency(e.target.value)}
                aria-label="New account currency"
                data-testid="select-new-account-currency"
                className="h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
              >
                <option value="">Inherit client default ({currency})</option>
                {BALANCE_CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {code} — {BALANCE_CURRENCY_INFO[code].name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                onClick={() => createAccountMutation.mutate()}
                disabled={createAccountMutation.isPending}
                className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> Create Account
              </Button>
            </div>
          </section>

          {/* Accounts Table */}
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-3.5 sm:px-5 py-3.5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-sm font-semibold text-white">Client Accounts ({accounts.length})</h3>
                <span className="text-[11px] text-slate-400">Select an account for its workspace, or use inline quick locks below</span>
              </div>
              {accounts.length > 0 && (
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={freezeAllAccountsMutation.isPending}
                    onClick={() => freezeAllAccountsMutation.mutate(true)}
                    data-testid="button-freeze-all-accounts"
                    className="h-7 px-2.5 text-[11px] border-sky-500/40 text-sky-300 hover:bg-sky-500/10 gap-1 whitespace-nowrap"
                  >
                    <Snowflake className="w-3 h-3 shrink-0" /> Freeze All Accounts
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={freezeAllAccountsMutation.isPending}
                    onClick={() => freezeAllAccountsMutation.mutate(false)}
                    data-testid="button-unfreeze-all-accounts"
                    className="h-7 px-2.5 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 gap-1 whitespace-nowrap"
                  >
                    <Unlock className="w-3 h-3 shrink-0" /> Unfreeze All
                  </Button>
                </div>
              )}
            </div>
            <div className="divide-y divide-slate-800/70">
              {accounts.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">No accounts found.</p>
              ) : (
                accounts.map((acc) => {
                  const accCurr = accountCurrency(acc, user);
                  const isCustomCurr = accountHasCurrencyOverride(acc);
                  const accEnrollment =
                    fees.enrollments.find((e) => Number(e.accountId) === acc.id && e.state !== "ended") ||
                    fees.enrollments.find((e) => Number(e.accountId) === acc.id);
                  const maintLabel = acc.maintenanceFeeExempt
                    ? "Maintenance: Exempt"
                    : !accEnrollment
                      ? "Maintenance: Unenrolled"
                      : `Maintenance: ${accEnrollment.state} · ${accEnrollment.scheduleFunding === "fee_overdraft" ? "Overdraft" : "Cash-only"}`;
                  return (
                  <div
                    key={acc.id}
                    className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-3.5 sm:px-5 py-3.5 text-xs hover:bg-slate-900/40 transition-colors"
                    data-testid={`admin-account-row-${acc.id}`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedAccountId(acc.id)}
                      data-testid={`open-account-${acc.id}`}
                      className="text-left min-w-0 flex-1 group"
                    >
                      <div className="font-medium text-white group-hover:text-emerald-300 transition-colors inline-flex flex-wrap items-center gap-1.5">
                        <span>{accountLabel(acc)}</span>
                        <StatusLabel tone={isCustomCurr ? "amber" : "neutral"}>
                          {accCurr}
                        </StatusLabel>
                        {acc.isFrozen && <StatusLabel tone="red">Frozen</StatusLabel>}
                        {acc.isHiddenFromClient && <StatusLabel tone="neutral">Hidden</StatusLabel>}
                        {acc.blockOutgoingTransfers && <StatusLabel tone="amber">No Outgoing</StatusLabel>}
                        {acc.blockTrading && <StatusLabel tone="amber">No Trading</StatusLabel>}
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-emerald-300 group-hover:translate-x-0.5 transition-all" />
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {acc.accountNumber} · {acc.accountType} {acc.isDemo ? "· Demo" : ""} · <span className="font-sans text-slate-400">{maintLabel}</span>
                      </div>
                    </button>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0 w-full lg:w-auto">
                      <span
                        className={`font-mono tabular-nums font-semibold text-sm mr-1 ${Number(acc.balance || 0) < 0 ? "text-rose-400" : "text-white"}`}
                        data-testid={`admin-account-balance-${acc.id}`}
                      >
                        {formatBalance(acc.balance, accCurr)}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={quickToggleAccountLockMutation.isPending}
                        onClick={() =>
                          quickToggleAccountLockMutation.mutate({
                            accountId: acc.id,
                            patch: { isFrozen: !Boolean(acc.isFrozen) },
                          })
                        }
                        data-testid={`button-quick-freeze-account-${acc.id}`}
                        className={`h-7 px-2 text-[11px] whitespace-nowrap shrink-0 ${
                          acc.isFrozen
                            ? "border-rose-500/60 bg-rose-950/30 text-rose-300"
                            : "border-slate-700 text-slate-300 hover:text-white"
                        }`}
                        title="Toggle individual account freeze"
                      >
                        {acc.isFrozen ? "Unfreeze Acct" : "Freeze Acct"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={quickToggleAccountLockMutation.isPending}
                        onClick={() =>
                          quickToggleAccountLockMutation.mutate({
                            accountId: acc.id,
                            patch: { blockOutgoingTransfers: !Boolean(acc.blockOutgoingTransfers) },
                          })
                        }
                        data-testid={`button-quick-outgoing-account-${acc.id}`}
                        className={`h-7 px-2 text-[11px] whitespace-nowrap shrink-0 ${
                          acc.blockOutgoingTransfers
                            ? "border-amber-500/60 bg-amber-950/30 text-amber-300"
                            : "border-slate-700 text-slate-300 hover:text-white"
                        }`}
                        title="Toggle outgoing transfer block"
                      >
                        {acc.blockOutgoingTransfers ? "Allow Outgoing" : "Pause Outgoing"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={quickToggleAccountLockMutation.isPending}
                        onClick={() =>
                          quickToggleAccountLockMutation.mutate({
                            accountId: acc.id,
                            patch: { blockTrading: !Boolean(acc.blockTrading) },
                          })
                        }
                        data-testid={`button-quick-trading-account-${acc.id}`}
                        className={`h-7 px-2 text-[11px] whitespace-nowrap shrink-0 ${
                          acc.blockTrading
                            ? "border-amber-500/60 bg-amber-950/30 text-amber-300"
                            : "border-slate-700 text-slate-300 hover:text-white"
                        }`}
                        title="Toggle trading lock"
                      >
                        {acc.blockTrading ? "Allow Trades" : "Block Trades"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={quickToggleAccountLockMutation.isPending}
                        onClick={() =>
                          quickToggleAccountLockMutation.mutate({
                            accountId: acc.id,
                            patch: { isHiddenFromClient: !Boolean(acc.isHiddenFromClient) },
                          })
                        }
                        data-testid={`button-quick-hide-account-${acc.id}`}
                        className={`h-7 px-2 text-[11px] whitespace-nowrap shrink-0 gap-1 ${
                          acc.isHiddenFromClient
                            ? "border-sky-500/60 bg-sky-950/30 text-sky-300"
                            : "border-slate-700 text-slate-300 hover:text-white"
                        }`}
                        title="Hide/show account in client portal"
                      >
                        <EyeOff className="w-3 h-3" />
                        {acc.isHiddenFromClient ? "Unhide" : "Hide"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-[11px] border-amber-500/40 text-amber-200 hover:bg-amber-500/10 whitespace-nowrap shrink-0"
                        data-testid={`button-switch-currency-${acc.id}`}
                        onClick={() => openSwitchCurrencyModal(acc)}
                      >
                        Switch Currency
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                        data-testid={`button-adjust-balance-${acc.id}`}
                        onClick={() => openAdjustBalanceModal(acc, "set")}
                      >
                        Adjust Balance
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-[11px] border-slate-700 text-slate-200 whitespace-nowrap shrink-0"
                        data-testid={`button-edit-account-${acc.id}`}
                        onClick={() => {
                          setEditingAccount(acc);
                          setEditAccType(acc.accountType);
                          setEditAccDisplayName(acc.displayName || "");
                          setEditAccCurrency(acc.currency || "");
                          setEditAccDemo(Boolean(acc.isDemo));
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-rose-400 hover:text-rose-300"
                        data-testid={`button-delete-account-${acc.id}`}
                        onClick={() => deleteAccountMutation.mutate(acc.id)}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                      </div>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Investment Holdings CRUD */}
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-4">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#C6A15B]" /> Investment Holdings ({investments.length})
            </h3>
            {accounts.length > 0 && (
              <div className="grid gap-2.5 sm:grid-cols-6 items-end bg-slate-950/50 border border-slate-800 p-3 rounded-md">
                <select
                  value={holdingAccId || String(accounts[0]?.id || "")}
                  onChange={(e) => setHoldingAccId(e.target.value)}
                  className="h-8 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-white sm:col-span-2"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={String(a.id)}>{accountLabel(a)}</option>
                  ))}
                </select>
                <Input
                  placeholder="Symbol (AAPL)"
                  value={holdingSymbol}
                  onChange={(e) => setHoldingSymbol(e.target.value)}
                  className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                />
                <Input
                  type="number"
                  placeholder="Shares"
                  value={holdingShares}
                  onChange={(e) => setHoldingShares(e.target.value)}
                  className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                />
                <Input
                  type="number"
                  placeholder="Cost / Price"
                  value={holdingBuyPrice}
                  onChange={(e) => setHoldingBuyPrice(e.target.value)}
                  className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                />
                <Button
                  size="sm"
                  disabled={!holdingSymbol.trim() || !holdingShares || !holdingBuyPrice || addHoldingMutation.isPending}
                  onClick={() => addHoldingMutation.mutate(undefined)}
                  className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                >
                  Add Holding
                </Button>
              </div>
            )}
            <div className="divide-y divide-slate-800/70 text-xs">
              {investments.length === 0 ? (
                <p className="py-4 text-center text-slate-500">No holdings recorded.</p>
              ) : (
                investments.map((inv) => {
                  const invAcc = accounts.find((a) => a.id === Number(inv.accountId));
                  const invCurr = accountCurrency(invAcc, user);
                  return (
                  <div key={inv.id} className="py-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div>
                          <span className="font-mono font-semibold text-white">{inv.symbol}</span>{" "}
                          <span className="text-slate-400">
                            · {Number(inv.shares).toFixed(4)} shares
                            {invAcc ? ` · ${accountLabel(invAcc)} (${invCurr})` : ""}
                          </span>
                        </div>
                        <HoldingFixedTermBadge holding={inv} />
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono tabular-nums text-emerald-300">
                          {formatBalance(Number(inv.shares) * Number(inv.currentPrice || inv.purchasePrice), invCurr)}
                        </span>
                        {inv.earlyReleaseStatus === "requested" && (
                          <Button
                            size="sm"
                            className="h-7 px-2 bg-amber-600 hover:bg-amber-500 text-white text-[11px]"
                            onClick={() =>
                              setEarlyReleaseDecisionTarget({
                                holding: {
                                  ...inv,
                                  userId: user.id,
                                  userName: user.name,
                                  accountLabel: invAcc ? accountLabel(invAcc) : undefined,
                                },
                                decision: "approve_unlock",
                              })
                            }
                            data-testid={`button-client-holding-review-release-${inv.id}`}
                          >
                            <Unlock className="w-3 h-3 mr-1" /> Review Release
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 border-slate-700 text-slate-200 hover:bg-slate-800 text-[11px]"
                          onClick={() =>
                            setEditingHoldingTerm({
                              ...inv,
                              userId: user.id,
                              userName: user.name,
                              accountLabel: invAcc ? accountLabel(invAcc) : undefined,
                            })
                          }
                          data-testid={`button-client-holding-term-${inv.id}`}
                        >
                          <Lock className="w-3 h-3 mr-1" /> Fixed Term
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-rose-400"
                          onClick={() => deleteHoldingMutation.mutate(inv.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                    {inv.earlyReleaseStatus === "requested" && inv.earlyReleaseReason && (
                      <div className="rounded border border-amber-500/35 bg-amber-950/25 px-2.5 py-1.5 text-[11px] text-amber-200">
                        <span className="font-semibold">Early release reason: </span>
                        {inv.earlyReleaseReason}
                      </div>
                    )}
                  </div>
                  );
                })
              )}
            </div>
          </section>

          {accountRequests.length > 0 && (
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-2 text-xs">
              <h4 className="font-semibold text-white">Account Opening Request History</h4>
              {accountRequests.map((r: any) => (
                <div key={r.id} className="flex justify-between py-2 border-b border-slate-800/60 last:border-0">
                  <span className="text-slate-200">{r.requestedDisplayName || r.accountType} ({r.jurisdiction})</span>
                  <StatusLabel tone={r.status === "approved" ? "emerald" : r.status === "rejected" ? "red" : "amber"}>
                    {r.status}
                  </StatusLabel>
                </div>
              ))}
            </section>
          )}
        </div>
        );
      })()}

      {/* ── TAB: CARDS & CONTROLS ───────────────────────────────────────────── */}
      {activeTab === "cards" && (
        <div className="space-y-4 sm:space-y-5">
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-emerald-400 shrink-0" /> Issue New Card for {user.name}
              </h3>
              {cards.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={lockAllCardsMutation.isPending}
                    onClick={() => lockAllCardsMutation.mutate(true)}
                    data-testid="button-lock-all-cards"
                    className="h-7 px-2.5 text-[11px] border-amber-500/40 text-amber-300 hover:bg-amber-500/10 gap-1 whitespace-nowrap"
                  >
                    <Lock className="w-3 h-3" /> Lock All Cards
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={lockAllCardsMutation.isPending}
                    onClick={() => lockAllCardsMutation.mutate(false)}
                    data-testid="button-unlock-all-cards"
                    className="h-7 px-2.5 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 gap-1 whitespace-nowrap"
                  >
                    <Unlock className="w-3 h-3" /> Unlock All Cards
                  </Button>
                </div>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-5 items-end">
              <Input
                value={cardLabel}
                onChange={(e) => setCardLabel(e.target.value)}
                placeholder="Card label (e.g. Metal Reserve)"
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs sm:col-span-2"
              />
              <select
                value={cardKind}
                onChange={(e) => setCardKind(e.target.value as CardKind)}
                className="h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
              >
                <option value="physical">Physical</option>
                <option value="virtual">Virtual</option>
                <option value="one_time">One-Time</option>
                <option value="business_platinum">Business Platinum</option>
              </select>
              <Input
                type="number"
                value={cardLimit}
                onChange={(e) => setCardLimit(e.target.value)}
                placeholder="Daily limit"
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs font-mono"
              />
              <Button
                size="sm"
                disabled={
                  !cardLabel.trim() ||
                  !validatePositiveAmount(cardLimit || "10000", { min: 100, max: 5000000, label: "Daily limit" }).valid ||
                  issueCardMutation.isPending
                }
                onClick={() => issueCardMutation.mutate()}
                className="h-9 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
              >
                Issue Card
              </Button>
            </div>
            {cardLimit.trim() !== "" && !validatePositiveAmount(cardLimit, { min: 100, max: 5000000, label: "Daily card limit" }).valid && (
              <p className="text-[11px] text-rose-400">
                Daily limit must be between 100 and 5,000,000.
              </p>
            )}
            {accounts.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2">
                <select
                  value={cardAccountId}
                  onChange={(e) => setCardAccountId(e.target.value)}
                  className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                >
                  <option value="">Portfolio Default (No specific account)</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={String(a.id)}>{accountLabel(a)}</option>
                  ))}
                </select>
                <select
                  value={cardNetwork}
                  onChange={(e) => setCardNetwork(e.target.value as CardNetwork)}
                  className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                >
                  <option value="Visa">Visa Network</option>
                  <option value="Mastercard">Mastercard Network</option>
                </select>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-slate-800 bg-[#0E1623] divide-y divide-slate-800/70">
            {cards.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-500">No cards issued to this client yet.</p>
            ) : (
              cards.map((c) => (
                <div key={c.id} className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 text-xs">
                  <div>
                    <div className="font-medium text-white">
                      {c.label} <span className="font-mono text-slate-400">••{c.last4} · Exp {c.expiry}</span>
                    </div>
                    <div className="text-[11px] text-slate-400 capitalize">
                      {c.cardKind.replace("_", " ")} · {c.network} · Daily Limit ${Number(c.dailyLimit || 0).toLocaleString()}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                    <select
                      value={c.status}
                      onChange={(e) => updateCardMutation.mutate({ id: c.id, patch: { status: e.target.value as CardStatus } })}
                      className="h-7 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-white"
                    >
                      <option value="active">Active</option>
                      <option value="locked">Locked</option>
                      <option value="frozen">Frozen</option>
                      <option value="cancelled">Cancelled</option>
                    </select>
                    <label className="flex items-center gap-1 text-[11px] text-slate-300">
                      <Switch
                        checked={c.fraudProtection}
                        onCheckedChange={(v) => updateCardMutation.mutate({ id: c.id, patch: { fraudProtection: v } })}
                      />
                      Fraud
                    </label>
                    <label className="flex items-center gap-1 text-[11px] text-slate-300">
                      <Switch
                        checked={c.onlinePayments}
                        onCheckedChange={(v) => updateCardMutation.mutate({ id: c.id, patch: { onlinePayments: v } })}
                      />
                      Online
                    </label>
                    <label className="flex items-center gap-1 text-[11px] text-slate-300">
                      <Switch
                        checked={c.internationalSpend}
                        onCheckedChange={(v) => updateCardMutation.mutate({ id: c.id, patch: { internationalSpend: v } })}
                      />
                      Intl
                    </label>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 border-slate-700 text-slate-200 text-[11px]"
                      onClick={() => openEditCardModal(c)}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-rose-400"
                      onClick={() => deleteCardMutation.mutate(c.id)}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {/* ── TAB: ACTIVITY, BENEFICIARIES & TRANSFERS ────────────────────────── */}
      {activeTab === "activity" && (
        <div className="space-y-4 sm:space-y-6">
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="text-sm font-semibold text-white">Beneficiaries ({payees.length})</h3>
                {payees.filter((p) => p.status === "pending_approval").length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={approveAllPendingMutation.isPending}
                    onClick={() => approveAllPendingMutation.mutate()}
                    data-testid="button-approve-all-payees"
                    className="h-7 px-2.5 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white gap-1 whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    Approve All Pending ({payees.filter((p) => p.status === "pending_approval").length})
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setNewPayeeType("individual")}
                  className={`px-2.5 py-1 rounded border text-xs ${
                    newPayeeType === "individual"
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-slate-900 border-slate-700 text-slate-400"
                  }`}
                >
                  Individual
                </button>
                <button
                  type="button"
                  onClick={() => setNewPayeeType("business")}
                  className={`px-2.5 py-1 rounded border text-xs ${
                    newPayeeType === "business"
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-slate-900 border-slate-700 text-slate-400"
                  }`}
                >
                  Business / Entity
                </button>
                <span className="text-slate-600 px-1">|</span>
                <button
                  type="button"
                  onClick={() => setNewPayeeScope("domestic")}
                  className={`px-2.5 py-1 rounded border text-xs ${
                    newPayeeScope === "domestic"
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-slate-900 border-slate-700 text-slate-400"
                  }`}
                >
                  Domestic ({currency})
                </button>
                <button
                  type="button"
                  onClick={() => setNewPayeeScope("international")}
                  className={`px-2.5 py-1 rounded border text-xs ${
                    newPayeeScope === "international"
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-slate-900 border-slate-700 text-slate-400"
                  }`}
                >
                  International SWIFT
                </button>
              </div>
            </div>
            {(() => {
              const targetCountryForHint = newPayeeScope === "domestic" ? currency : newPayeeCountry;
              const hints = getBeneficiaryFieldHints(
                newPayeeScope,
                newPayeeScope === "domestic" ? "Domestic" : newPayeeCountry,
                currency,
              );
              const addrCheck = newPayeeAddress1.trim() ? validateStreetAddress(newPayeeAddress1, { rejectPoBox: true }) : null;
              const postalCheck = newPayeePostal.trim()
                ? validatePostalCodeForCountry(newPayeePostal, targetCountryForHint)
                : null;
              return (
                <div className="space-y-2.5 bg-slate-950/50 border border-slate-800 p-3.5 rounded-md">
                  <div className="grid gap-2.5 sm:grid-cols-4 items-end">
                    <Input
                      placeholder={newPayeeType === "business" ? "Legal business name" : "Recipient full name"}
                      value={newPayeeName}
                      onChange={(e) => setNewPayeeName(e.target.value)}
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                    />
                    <Input
                      placeholder="Bank name"
                      value={newPayeeBank}
                      onChange={(e) => setNewPayeeBank(e.target.value)}
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                    />
                    <Input
                      placeholder={hints.accountPlaceholder}
                      value={newPayeeAcct}
                      onChange={(e) => setNewPayeeAcct(e.target.value)}
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                    />
                    <Input
                      placeholder={hints.routingPlaceholder}
                      value={newPayeeRouting}
                      onChange={(e) => setNewPayeeRouting(e.target.value)}
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                    />
                  </div>

                  {/* Physical Address (ISO 20022 / FATF) — Country First */}
                  <div className="grid gap-2.5 sm:grid-cols-6 items-start pt-2 border-t border-slate-800/70">
                    {newPayeeScope === "domestic" ? (
                      <Input
                        value={`${destinationCountryName(currencyToDefaultCountryIso(currency))} (Domestic)`}
                        disabled
                        className="h-8 bg-slate-900/60 border-slate-700 text-slate-400 text-xs sm:col-span-2"
                      />
                    ) : (
                      <select
                        value={newPayeeCountry}
                        onChange={(e) => setNewPayeeCountry(e.target.value)}
                        aria-label="Beneficiary country"
                        className="h-8 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-white sm:col-span-2"
                      >
                        {DESTINATION_COUNTRIES.map((iso) => (
                          <option key={iso} value={iso}>
                            {destinationCountryName(iso)}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="sm:col-span-4">
                      <AddressLookupInput
                        variant="admin"
                        value={newPayeeAddress1}
                        country={newPayeeScope === "domestic" ? null : newPayeeCountry}
                        fallbackCurrency={currency}
                        existingLine2={newPayeeAddress2}
                        onChange={setNewPayeeAddress1}
                        onSelectAddress={(parts) => {
                          setNewPayeeAddress1(parts.line1);
                          if (parts.line2 !== undefined) setNewPayeeAddress2(parts.line2);
                          setNewPayeeCity(parts.city);
                          if (parts.region !== undefined) setNewPayeeState(parts.region);
                          setNewPayeePostal(parts.postalCode);
                        }}
                        placeholder="Paste full address or type physical street (No P.O. Box)"
                        className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                      />
                    </div>
                    <Input
                      placeholder="Suite / Unit (optional)"
                      value={newPayeeAddress2}
                      onChange={(e) => setNewPayeeAddress2(e.target.value)}
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs sm:col-span-2"
                    />
                    <Input
                      placeholder="City"
                      value={newPayeeCity}
                      onChange={(e) => setNewPayeeCity(e.target.value)}
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                    />
                    <Input
                      placeholder="State / Province"
                      value={newPayeeState}
                      onChange={(e) => setNewPayeeState(e.target.value)}
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                    />
                    <div className="flex gap-1.5 sm:col-span-2">
                      <Input
                        placeholder={getPostalHint(targetCountryForHint)}
                        value={newPayeePostal}
                        onChange={(e) => setNewPayeePostal(e.target.value)}
                        className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono flex-1"
                      />
                      <Button
                        size="sm"
                        disabled={
                          !newPayeeName.trim() ||
                          !newPayeeBank.trim() ||
                          !newPayeeAcct.trim() ||
                          !newPayeeRouting.trim() ||
                          !newPayeeAddress1.trim() ||
                          !newPayeeCity.trim() ||
                          !newPayeePostal.trim() ||
                          addPayeeMutation.isPending
                        }
                        onClick={() => addPayeeMutation.mutate()}
                        className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs shrink-0 whitespace-nowrap"
                      >
                        Add Payee
                      </Button>
                    </div>
                  </div>
                  {newPayeeType === "business" && (
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <Input
                        placeholder="Business Reg / Tax ID (optional)"
                        value={newPayeeRegId}
                        onChange={(e) => setNewPayeeRegId(e.target.value)}
                        className="h-8 bg-slate-900 border-slate-700 text-white text-xs font-mono"
                      />
                      <Input
                        placeholder="Authorized contact person (optional)"
                        value={newPayeeContactPerson}
                        onChange={(e) => setNewPayeeContactPerson(e.target.value)}
                        className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                      />
                    </div>
                  )}
                  <div className="flex flex-wrap justify-between gap-2 text-[11px] text-slate-400">
                    <span>
                      <span className="text-slate-300 font-medium">{hints.accountLabel}:</span> {hints.accountHint} ·{" "}
                      <span className="text-slate-300 font-medium">{hints.routingLabel}:</span> {hints.routingHint}
                    </span>
                    {addrCheck && !addrCheck.valid && <span className="text-rose-400">{addrCheck.message}</span>}
                    {postalCheck && !postalCheck.valid && <span className="text-rose-400">{postalCheck.message}</span>}
                  </div>
                </div>
              );
            })()}
            <div className="divide-y divide-slate-800/70 text-xs">
              {payees.length === 0 ? (
                <p className="py-3 text-slate-500 text-center">No beneficiaries configured.</p>
              ) : (
                payees.map((p) => (
                  <div key={p.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-white">{p.name}</span>
                        <StatusLabel tone="neutral">{p.type === "business" ? "Business" : "Individual"}</StatusLabel>
                        <span className="text-slate-400">· {p.bankName} ({p.country || "Domestic"})</span>
                      </div>
                      {(p.addressLine1 || p.city) && (
                        <p className="text-[11px] text-slate-400">
                          {[p.addressLine1, p.addressLine2, p.city, p.stateProvince, p.postalCode].filter(Boolean).join(", ")}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <StatusLabel tone={p.status === "approved" ? "emerald" : p.status === "rejected" ? "red" : "amber"}>
                        {p.status}
                      </StatusLabel>
                      {p.status === "pending_approval" && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 border-emerald-500/40 text-emerald-300 text-[11px]"
                            onClick={() => updatePayeeMutation.mutate({ id: p.id, patch: { status: "approved" } })}
                          >
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 border-rose-500/40 text-rose-400 text-[11px]"
                            onClick={() => updatePayeeMutation.mutate({ id: p.id, patch: { status: "rejected" } })}
                          >
                            Reject
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 border-slate-700 text-slate-200 text-[11px]"
                        onClick={() => openEditPayeeModal(p)}
                      >
                        Edit
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-3.5 sm:px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-white">Recent Client Transactions ({transactions.length})</h3>
            </div>
            {(() => {
              const recentTransactions = transactions.slice(0, 40);
              const recentIds = recentTransactions.map((t) => t.id);
              const activeSelectedIds = selectedTxnIds.filter((id) => recentIds.includes(id));
              const allRecentSelected =
                recentIds.length > 0 && recentIds.every((id) => activeSelectedIds.includes(id));

              return (
                <>
                  {recentTransactions.length > 0 && (
                    <div className="px-3.5 sm:px-5 pt-3">
                      <AdminBulkBar
                        totalCount={recentTransactions.length}
                        selectedCount={activeSelectedIds.length}
                        allSelected={allRecentSelected}
                        onToggleAll={() => setSelectedTxnIds(allRecentSelected ? [] : recentIds)}
                        onClear={() => setSelectedTxnIds([])}
                        onDeleteSelected={() => {
                          setBulkReverseTxnBalance(true);
                          setBulkDeleteTxnsOpen(true);
                        }}
                        isDeleting={bulkDeleteTransactionsMutation.isPending}
                        label="transaction(s)"
                        testIdPrefix="client-txns"
                      />
                    </div>
                  )}
                  <div className="divide-y divide-slate-800/70 text-xs">
                    {transactions.length === 0 ? (
                      <p className="p-6 text-center text-slate-500">No recorded transactions.</p>
                    ) : (
                      recentTransactions.map((t) => (
                        <div
                          key={t.id}
                          className="px-3.5 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4"
                          data-testid={`client-txn-row-${t.id}`}
                        >
                          <div className="flex items-start sm:items-center gap-3 min-w-0">
                            <Checkbox
                              checked={activeSelectedIds.includes(t.id)}
                              onCheckedChange={(v) =>
                                setSelectedTxnIds((prev) =>
                                  v ? Array.from(new Set([...prev, t.id])) : prev.filter((id) => id !== t.id),
                                )
                              }
                              aria-label={`Select transaction #${t.id}`}
                              data-testid={`checkbox-client-txn-${t.id}`}
                              className="mt-0.5 sm:mt-0"
                            />
                            <div className="min-w-0">
                              <p className="text-white truncate">{t.description || t.transactionType}</p>
                              <p className="font-mono text-[11px] text-slate-400">
                                #{t.id} · {t.transactionType} · {new Date(t.createdAt).toLocaleDateString()}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 flex-wrap sm:justify-end">
                            <div className="flex flex-col items-start sm:items-end">
                              <span className="font-mono tabular-nums font-semibold text-white">
                                {formatBalance(
                                  t.amount,
                                  accountCurrency(
                                    { currency: t.fromAccountCurrency ?? t.toAccountCurrency },
                                    user,
                                  ),
                                )}
                              </span>
                              {t.status === "completed" && Array.isArray(t.cashPostings) && t.cashPostings.length > 0 && (
                                <div className="flex flex-col items-start sm:items-end gap-0.5 mt-0.5">
                                  {(t.cashPostings as CashPosting[]).map((posting) => {
                                    const postingCurr = accountCurrency({ currency: posting.currency }, user);
                                    return (
                                      <span
                                        key={posting.accountId}
                                        data-admin-balance-after={posting.accountId}
                                        className="text-[11px] text-slate-400 font-mono tabular-nums"
                                      >
                                        <span>
                                          {t.cashPostings.length > 1 || posting.accountName
                                            ? `Bal. after (${posting.accountName}): `
                                            : "Bal. after: "}
                                        </span>
                                        <span className="text-emerald-300/90 font-medium whitespace-nowrap">
                                          {formatBalance(posting.balanceAfter, postingCurr)}
                                        </span>
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                            <StatusLabel tone={t.status === "completed" ? "emerald" : t.status === "failed" || t.status === "rejected" ? "red" : "amber"}>
                              {t.status}
                            </StatusLabel>
                            {t.status === "pending" && t.entryOrigin !== "staff" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => openRejectTxnDialog(t)}
                                data-testid={`button-reject-client-txn-${t.id}`}
                                aria-label={`Reject and notify transaction #${t.id}`}
                                className="h-7 px-2 text-[11px] border-rose-500/40 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 gap-1 whitespace-nowrap shrink-0"
                              >
                                <XCircle className="w-3 h-3" />
                                Reject &amp; Notify
                              </Button>
                            )}
                            {(t.status === "failed" || t.status === "rejected") && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => openNotifyDeclineTxnDialog(t)}
                                data-testid={`button-notify-decline-client-txn-${t.id}`}
                                aria-label={`Notify decline reason for transaction #${t.id}`}
                                className="h-7 px-2 text-[11px] border-amber-500/40 text-amber-300 hover:bg-amber-500/10 gap-1 whitespace-nowrap shrink-0"
                              >
                                <Bell className="w-3 h-3" />
                                Notify Decline
                              </Button>
                            )}
                            {t.postingRequestStatus !== "pending_second_admin" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setEditingTxn({ ...t, userName: user.name })}
                                data-testid={`button-edit-client-txn-${t.id}`}
                                aria-label={`Edit transaction #${t.id}`}
                                className="h-7 px-2 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 gap-1 whitespace-nowrap shrink-0"
                              >
                                <PencilLine className="w-3 h-3" />
                                Edit
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={deleteTransactionMutation.isPending}
                              onClick={() => {
                                setReverseTxnBalance(t.status === "completed");
                                setDeleteTxnTarget({
                                  id: t.id,
                                  description: t.description || t.transactionType || `Transaction #${t.id}`,
                                  amount: t.amount,
                                  status: t.status,
                                  transactionType: t.transactionType,
                                });
                              }}
                              data-testid={`button-delete-client-txn-${t.id}`}
                              aria-label={`Delete transaction #${t.id}`}
                              className="h-7 px-2 text-[11px] border-rose-500/40 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 gap-1 whitespace-nowrap shrink-0"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </Button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              );
            })()}
          </section>

          {institutionalTransfers.length > 0 && (
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-2 text-xs">
              <h4 className="font-semibold text-white flex items-center gap-2">
                <Building2 className="w-4 h-4 text-emerald-400" /> Institutional Transfers
              </h4>
              {institutionalTransfers.map((tr) => (
                <div key={tr.id} className="flex justify-between py-2 border-b border-slate-800/60 last:border-0">
                  <span className="text-slate-200">{tr.institutionName} ({destinationCountryName(tr.institutionCountry)})</span>
                  <StatusLabel tone={tr.status === "completed" ? "emerald" : tr.status === "rejected" ? "red" : "amber"}>
                    {tr.status}
                  </StatusLabel>
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {/* ── TAB: SECURITY & ACCESS ──────────────────────────────────────────── */}
      {activeTab === "security" && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-5">
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-4">
              <h3 className="text-sm font-semibold text-white">Administrative Security Controls</h3>
              <p className="text-xs text-slate-400">
                Current posture: {security.mfaEnabled ? "Authenticator 2FA Active" : "Password Only"} · Security Version {security.version}
              </p>
              <div className="grid gap-2.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => resetLinkMutation.mutate()}
                  disabled={resetLinkMutation.isPending}
                  className="justify-start border-slate-700 bg-slate-900/60 text-slate-200 text-xs gap-2"
                >
                  <KeyRound className="w-3.5 h-3.5 text-emerald-400" /> Issue One-Time Password Reset Link
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => revokeSessionsMutation.mutate()}
                  disabled={revokeSessionsMutation.isPending}
                  className="justify-start border-slate-700 bg-slate-900/60 text-slate-200 text-xs gap-2"
                >
                  <Lock className="w-3.5 h-3.5 text-amber-400" /> Terminate All Active Client Sessions
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => disable2faMutation.mutate()}
                  disabled={disable2faMutation.isPending || !security.mfaEnabled}
                  className="justify-start border-rose-500/30 bg-rose-950/20 text-rose-300 hover:bg-rose-950/40 text-xs gap-2"
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> Force Disable Authenticator 2FA &amp; Clear Recovery Codes
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => clearPending2faMutation.mutate()}
                  disabled={clearPending2faMutation.isPending || !security.hasPendingSetup}
                  data-testid="button-clear-pending-2fa"
                  className="justify-start border-amber-500/30 bg-amber-950/20 text-amber-300 hover:bg-amber-950/40 text-xs gap-2"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Clear Pending 2FA Enrollment Setup
                </Button>
              </div>
            </section>

            {/* Post-Password Extra Login Security Verification */}
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-4" data-testid="section-extra-login-verification">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-amber-400" />
                    Post-Password Extra Login Verification
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Require an additional verification step with custom security notice after the client enters their password. Passing once clears this requirement.
                  </p>
                </div>
                <Switch
                  checked={extraVerifyDraft.required}
                  onCheckedChange={(v) => {
                    setExtraVerifyDirty(true);
                    setExtraVerifyDraft((prev) => ({ ...prev, required: v }));
                  }}
                  data-testid="switch-extra-verification-required"
                />
              </div>

              <div className="space-y-3 text-xs">
                <div className="space-y-1">
                  <label className="text-slate-300">Security Notice Title (shown after password entry)</label>
                  <Input
                    value={extraVerifyDraft.noticeTitle}
                    onChange={(e) => {
                      setExtraVerifyDirty(true);
                      setExtraVerifyDraft((prev) => ({ ...prev, noticeTitle: e.target.value }));
                    }}
                    placeholder="Additional Security Verification Required"
                    className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300">Reason / Instructions Shown to Client</label>
                  <Textarea
                    rows={3}
                    value={extraVerifyDraft.noticeMessage}
                    onChange={(e) => {
                      setExtraVerifyDirty(true);
                      setExtraVerifyDraft((prev) => ({ ...prev, noticeMessage: e.target.value }));
                    }}
                    placeholder="Explain why extra verification is required (e.g. new device location, high-value wire review)."
                    className="bg-slate-900 border-slate-700 text-white text-xs resize-none"
                  />
                </div>

                <div className="space-y-1.5 pt-1">
                  <span className="text-slate-300 block font-medium">Allowed Verification Methods Client Can Choose From</span>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { key: "allowEmailOtp" as const, label: "Email OTP Code" },
                      { key: "allowSmsOtp" as const, label: "SMS OTP Code" },
                      { key: "allowAuthenticator" as const, label: "Authenticator App (TOTP)" },
                      { key: "allowClearanceCode" as const, label: "Admin Clearance Code" },
                    ].map((opt) => (
                      <label key={opt.key} className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/50 px-3 py-2 cursor-pointer">
                        <span className="text-slate-200">{opt.label}</span>
                        <Switch
                          checked={extraVerifyDraft[opt.key]}
                          onCheckedChange={(v) => {
                            setExtraVerifyDirty(true);
                            setExtraVerifyDraft((prev) => ({ ...prev, [opt.key]: v }));
                          }}
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-200">One-Time Admin Clearance Code</span>
                    <div className="flex items-center gap-2">
                      <select
                        value={clearanceTtl}
                        onChange={(e) => setClearanceTtl(Number(e.target.value))}
                        className="h-7 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-white"
                      >
                        <option value={60}>1 hour</option>
                        <option value={360}>6 hours</option>
                        <option value={1440}>24 hours</option>
                        <option value={4320}>3 days</option>
                      </select>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={issueClearanceCodeMutation.isPending}
                        onClick={() => issueClearanceCodeMutation.mutate()}
                        className="h-7 border-amber-500/40 text-amber-300 text-xs"
                      >
                        {issueClearanceCodeMutation.isPending ? "Generating…" : "Generate Code"}
                      </Button>
                    </div>
                  </div>
                  {generatedClearance && (
                    <div className="flex items-center justify-between gap-2 rounded border border-emerald-500/40 bg-emerald-950/30 px-3 py-2">
                      <div>
                        <span className="font-mono text-sm font-semibold text-emerald-300">{generatedClearance.code}</span>
                        <span className="text-[11px] text-slate-400 ml-2">
                          Expires {new Date(generatedClearance.expiresAt).toLocaleString()}
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs border-emerald-500/40 text-emerald-300"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(generatedClearance.code);
                            setCopiedClearance(true);
                          } catch {
                            setCopiedClearance(false);
                          }
                        }}
                      >
                        {copiedClearance ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  )}
                  {extraVerifyDraft.hasActiveClearanceCode && !generatedClearance && extraVerifyDraft.clearanceCodeExpiresAt && (
                    <p className="text-[11px] text-emerald-300">
                      Active clearance code on file until {new Date(extraVerifyDraft.clearanceCodeExpiresAt).toLocaleString()}.
                    </p>
                  )}
                  {extraVerifyDraft.lastClearedAt && (
                    <p className="text-[11px] text-slate-400">
                      Last cleared {new Date(extraVerifyDraft.lastClearedAt).toLocaleString()} via {extraVerifyDraft.lastClearedMethod || "verification"}.
                    </p>
                  )}
                </div>

                <Button
                  type="button"
                  size="sm"
                  disabled={saveExtraVerifyMutation.isPending}
                  onClick={() => saveExtraVerifyMutation.mutate(undefined)}
                  data-testid="button-save-extra-verification"
                  className="w-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                >
                  {saveExtraVerifyMutation.isPending ? "Saving…" : extraVerifyDraft.required ? "Save & Arm Extra Verification" : "Save Extra Verification Settings"}
                </Button>
              </div>
            </section>

            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-4" data-testid="section-2fa-expiration-controls">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Clock className="w-4 h-4 text-emerald-400" />
                    2FA Expiration &amp; Verification Windows
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Adjust how long this client's 6-digit authenticator codes remain valid, extend setup/login expiry, or adjust verified session duration.
                  </p>
                </div>
                <StatusLabel tone={security.usingPlatformDefaults !== false ? "neutral" : "amber"}>
                  {security.usingPlatformDefaults !== false ? "Using Global Platform Defaults" : "Custom Client Override"}
                </StatusLabel>
              </div>

              {security.hasPendingSetup && (
                <div className="rounded-md border border-amber-500/30 bg-amber-950/20 p-3 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-amber-200">Pending Authenticator Setup Detected</span>
                    <span className="font-mono text-[11px] text-amber-300">
                      {security.pendingSetupExpiresAt
                        ? new Date(security.pendingSetupExpiresAt).getTime() > Date.now()
                          ? `Expires ${new Date(security.pendingSetupExpiresAt).toLocaleString()}`
                          : `Expired ${new Date(security.pendingSetupExpiresAt).toLocaleString()}`
                        : "No expiry set"}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: "Extend Setup +30 min", mins: 30 },
                      { label: "+2 hours", mins: 120 },
                      { label: "+24 hours", mins: 1440 },
                    ].map((preset) => (
                      <Button
                        key={preset.mins}
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={extend2faMutation.isPending}
                        onClick={() =>
                          extend2faMutation.mutate({
                            extendPendingSetupMinutes: preset.mins,
                            reason: mfaExpiryReason.trim() || `Extended pending 2FA setup window by ${preset.mins}m`,
                          })
                        }
                        className="h-7 text-[11px] border-amber-500/40 bg-amber-950/40 text-amber-200 hover:bg-amber-500/20"
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid gap-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-slate-200 font-medium block">Authenticator Code Validity Window</span>
                    <span className="text-[11px] text-slate-400">Time tolerance accepted for rotated 6-digit TOTP codes</span>
                  </div>
                  <select
                    value={mfaTotpTolerance}
                    onChange={(e) => setMfaTotpTolerance(Number(e.target.value))}
                    data-testid="select-mfa-totp-tolerance"
                    className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white font-mono shrink-0"
                  >
                    {!(TOTP_TOLERANCE_SECONDS_OPTIONS as readonly number[]).includes(mfaTotpTolerance) && (
                      <option value={mfaTotpTolerance}>±{mfaTotpTolerance}s (Custom)</option>
                    )}
                    <option value={30}>±30s (Strict ±1 step)</option>
                    <option value={60}>±60s (Standard)</option>
                    <option value={90}>±90s</option>
                    <option value={120}>±120s (2 min)</option>
                    <option value={180}>±180s (3 min)</option>
                    <option value={300}>±300s (Max ±5 min)</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-slate-200 font-medium block">Login 2FA Code Window</span>
                    <span className="text-[11px] text-slate-400">Time allowed to submit 6-digit code after password sign-in</span>
                  </div>
                  <select
                    value={mfaChallengeTtl}
                    onChange={(e) => setMfaChallengeTtl(Number(e.target.value))}
                    data-testid="select-mfa-challenge-ttl"
                    className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white font-mono shrink-0"
                  >
                    {![1, 2, 5, 10, 15, 30, 60, 240, 720, 1440].includes(mfaChallengeTtl) && (
                      <option value={mfaChallengeTtl}>{mfaChallengeTtl} min (Custom)</option>
                    )}
                    <option value={1}>1 min (Strict)</option>
                    <option value={2}>2 min</option>
                    <option value={5}>5 min (Default)</option>
                    <option value={10}>10 min</option>
                    <option value={15}>15 min</option>
                    <option value={30}>30 min</option>
                    <option value={60}>1 hour</option>
                    <option value={240}>4 hours</option>
                    <option value={720}>12 hours</option>
                    <option value={1440}>24 hours</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-slate-200 font-medium block">2FA Enrollment Setup Window</span>
                    <span className="text-[11px] text-slate-400">QR scan &amp; confirmation expiry when enabling 2FA</span>
                  </div>
                  <select
                    value={mfaSetupTtl}
                    onChange={(e) => setMfaSetupTtl(Number(e.target.value))}
                    data-testid="select-mfa-setup-ttl"
                    className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white font-mono shrink-0"
                  >
                    {![2, 5, 10, 30, 60, 360, 1440, 4320, 10080].includes(mfaSetupTtl) && (
                      <option value={mfaSetupTtl}>{mfaSetupTtl} min (Custom)</option>
                    )}
                    <option value={2}>2 min (Strict)</option>
                    <option value={5}>5 min</option>
                    <option value={10}>10 min (Default)</option>
                    <option value={30}>30 min</option>
                    <option value={60}>1 hour</option>
                    <option value={360}>6 hours</option>
                    <option value={1440}>24 hours</option>
                    <option value={4320}>72 hours (3 days)</option>
                    <option value={10080}>7 days</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-slate-200 font-medium block">2FA Verified Session Lifetime</span>
                    <span className="text-[11px] text-slate-400">Maximum duration before re-verifying 2FA on active sessions</span>
                  </div>
                  <select
                    value={mfaSessionTtlHours}
                    onChange={(e) => setMfaSessionTtlHours(Number(e.target.value))}
                    data-testid="select-mfa-session-ttl"
                    className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white font-mono shrink-0"
                  >
                    {![1, 4, 8, 12, 24, 72, 168, 336, 720].includes(mfaSessionTtlHours) && (
                      <option value={mfaSessionTtlHours}>{mfaSessionTtlHours} hours (Custom)</option>
                    )}
                    <option value={1}>1 hour (Strict)</option>
                    <option value={4}>4 hours</option>
                    <option value={8}>8 hours (Default)</option>
                    <option value={12}>12 hours</option>
                    <option value={24}>24 hours</option>
                    <option value={72}>72 hours (3 days)</option>
                    <option value={168}>7 days</option>
                    <option value={336}>14 days</option>
                    <option value={720}>30 days</option>
                  </select>
                </div>

                <Input
                  value={mfaExpiryReason}
                  onChange={(e) => setMfaExpiryReason(e.target.value)}
                  placeholder="Optional compliance note (e.g. client travel / hardware token setup)"
                  className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                />

                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    disabled={extend2faMutation.isPending}
                    onClick={() =>
                      extend2faMutation.mutate({
                        challengeTtlMinutes: mfaChallengeTtl,
                        setupTtlMinutes: mfaSetupTtl,
                        sessionTtlHours: mfaSessionTtlHours,
                        totpToleranceSeconds: mfaTotpTolerance,
                        reason: mfaExpiryReason.trim() || undefined,
                      })
                    }
                    data-testid="button-save-2fa-expiration"
                    className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                  >
                    {extend2faMutation.isPending ? "Applying…" : "Save & Apply 2FA Expiration"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={extend2faMutation.isPending}
                    onClick={() =>
                      extend2faMutation.mutate({
                        extendPendingChallengeMinutes: 30,
                        reason: mfaExpiryReason.trim() || "Extended active login 2FA verification window by 30 minutes",
                      })
                    }
                    className="border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs"
                  >
                    Extend Active Login 2FA (+30 min)
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={extend2faMutation.isPending || security.usingPlatformDefaults !== false}
                    onClick={() =>
                      extend2faMutation.mutate({
                        usePlatformDefaults: true,
                        reason: mfaExpiryReason.trim() || "Reverted client 2FA policy to global platform defaults",
                      })
                    }
                    data-testid="button-use-platform-2fa-defaults"
                    className="border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs"
                  >
                    Use Platform Defaults
                  </Button>
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">
                  Active Client Devices &amp; Sessions ({security.sessions?.length ?? 0})
                </h3>
                <span className="text-[11px] font-mono text-slate-400">Live Tracking</span>
              </div>
              <div className="divide-y divide-slate-800/70 text-xs max-h-80 overflow-y-auto">
                {!security.sessions || security.sessions.length === 0 ? (
                  <p className="py-4 text-slate-500 text-center">No active browser sessions recorded.</p>
                ) : (
                  security.sessions.map((s) => {
                    const dt = (s.deviceType || "").toLowerCase();
                    const DeviceIcon =
                      dt === "mobile"
                        ? Smartphone
                        : dt === "tablet"
                          ? Tablet
                          : Laptop;
                    return (
                      <div key={s.sessionPrefix} className="py-3 flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-900 border border-slate-800 text-slate-300">
                            <DeviceIcon className="w-3.5 h-3.5" />
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-white">
                                {s.deviceSummary || `${s.browser} on ${s.os}`}
                              </span>
                              <StatusLabel tone={s.mfaVerified ? "emerald" : "neutral"}>
                                {s.mfaVerified ? "MFA Verified" : "Password Session"}
                              </StatusLabel>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                              {s.ipAddress && (
                                <span className="inline-flex items-center gap-1 font-mono">
                                  <Globe className="w-3 h-3 text-slate-500" />
                                  {s.ipAddress}
                                </span>
                              )}
                              {s.location && (
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3 text-slate-500" />
                                  {s.location}
                                </span>
                              )}
                              <span className="font-mono text-slate-500">#{s.sessionPrefix}</span>
                            </div>
                            <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                              Last seen {new Date(s.lastSeenAt).toLocaleString()} · Expires{" "}
                              {new Date(s.expiresAt).toLocaleString()}
                            </p>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={revokeSingleSessionMutation.isPending}
                          onClick={() => revokeSingleSessionMutation.mutate(s.sessionPrefix)}
                          className="h-7 shrink-0 border-rose-500/30 bg-rose-950/20 text-rose-300 hover:bg-rose-950/40 text-[11px] px-2.5"
                        >
                          Revoke
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>

          <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">
              Security &amp; Compliance Events ({security.events.length})
            </h3>
            <div className="divide-y divide-slate-800/70 text-xs max-h-[34rem] overflow-y-auto">
              {security.events.length === 0 ? (
                <p className="py-4 text-slate-500 text-center">No recent security events logged.</p>
              ) : (
                security.events.map((ev) => {
                  const outcomeTone =
                    ev.outcome === "failed" || ev.outcome === "denied"
                      ? "red"
                      : ev.outcome === "pending_review"
                        ? "amber"
                        : "emerald";
                  const metaEntries = ev.metadata && typeof ev.metadata === "object"
                    ? Object.entries(ev.metadata).filter(([, v]) => v !== null && v !== undefined && v !== "")
                    : [];
                  return (
                    <div key={ev.id} className="py-3 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-slate-100 font-medium">{ev.event}</span>
                          {ev.outcome && (
                            <StatusLabel tone={outcomeTone}>{ev.outcome}</StatusLabel>
                          )}
                          {ev.category && (
                            <span className="rounded bg-slate-900 border border-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                              {ev.category}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] tabular-nums text-slate-400">
                          {new Date(ev.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                        {ev.actorType && (
                          <span>
                            Actor:{" "}
                            <span className="text-slate-200">
                              {ev.actorLabel ? `${ev.actorLabel} (${ev.actorType})` : ev.actorType}
                            </span>
                          </span>
                        )}
                        {ev.deviceSummary && <span>Device: {ev.deviceSummary}</span>}
                        {ev.ipAddress && <span className="font-mono">IP: {ev.ipAddress}</span>}
                        {ev.location && <span>Loc: {ev.location}</span>}
                      </div>
                      {metaEntries.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {metaEntries.slice(0, 6).map(([key, val]) => (
                            <span
                              key={key}
                              className="rounded border border-slate-800 bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-400"
                            >
                              {key}: {typeof val === "object" ? JSON.stringify(val) : String(val)}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}

      {/* ── TAB: KYC & VERIFICATION ───────────────────────────────────────── */}
      {activeTab === "kyc" && (
        <ClientKycReviewWorkspace userId={user.id} adminKey={adminKey} />
      )}

      {/* ── TAB: FIXED TERMS & LOCKED PLANS ──────────────────────────────── */}
      {activeTab === "fixed-terms" && (
        <AdminFixedTermsPanel
          adminKey={adminKey}
          scopedUserId={user.id}
          scopedUser={user}
          scopedAccounts={accounts}
          scopedInvestments={investments}
          onMutationSuccess={invalidateAll}
        />
      )}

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
        holding={earlyReleaseDecisionTarget?.holding ?? null}
        defaultDecision={earlyReleaseDecisionTarget?.decision ?? "approve_unlock"}
        open={Boolean(earlyReleaseDecisionTarget)}
        onOpenChange={(open) => {
          if (!open) setEarlyReleaseDecisionTarget(null);
        }}
        adminKey={adminKey}
        onSaved={invalidateAll}
      />

      {/* ── TAB: FEES & CONTRACTS ───────────────────────────────────────────── */}
      {activeTab === "fees" && (
        <div className="rounded-lg border border-slate-800 bg-[#0E1623] p-5 space-y-4 text-xs">
          <h3 className="text-sm font-semibold text-white">Fee Enrollments, Contracts &amp; Assessments</h3>
          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 space-y-2">
              <p className="font-semibold text-slate-300">Enrollments ({fees.enrollments.length})</p>
              {fees.enrollments.map((e) => (
                <div key={e.id} className="text-slate-400">
                  {e.scheduleName || `Schedule #${e.scheduleId}`} · <span className="text-white">{e.state}</span>
                </div>
              ))}
            </div>
            <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 space-y-2">
              <p className="font-semibold text-slate-300">Management Contracts ({fees.contracts.length})</p>
              {fees.contracts.map((c) => (
                <div key={c.id} className="text-slate-400">
                  {c.annualRatePercent}% · Min {formatCAD(c.annualMinimum)} · <span className="text-white">{c.state}</span>
                </div>
              ))}
            </div>
            <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 space-y-2">
              <p className="font-semibold text-slate-300">Fee Assessments ({fees.assessments.length})</p>
              {fees.assessments.map((a) => (
                <div key={a.id} className="flex justify-between text-slate-400">
                  <span>{a.kind} ({a.period})</span>
                  <span className="font-mono text-white">{formatCAD(a.total)} · {a.status}</span>
                </div>
              ))}
            </div>
          </div>
          {displayCurrencyAudit.length > 0 && (
            <div className="pt-3 border-t border-slate-800 space-y-1">
              <p className="font-semibold text-slate-300">Display Currency Audit Trail</p>
              {displayCurrencyAudit.map((row) => (
                <div key={row.id} className="text-slate-400 font-mono text-[11px]">
                  {row.previousCurrency} → {row.displayCurrency} · {row.actor} · {row.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Edit Client Profile & Address Modal */}
      <Dialog open={editProfileOpen} onOpenChange={setEditProfileOpen}>
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Edit Client Profile &amp; Contact</DialogTitle>
          </DialogHeader>
          {(() => {
            const nameCheck = validatePersonName(profileForm.name, { requireFullName: true, label: "Full legal name" });
            const emailCheck = validateStrictEmail(profileForm.email);
            const phoneCheck = profileForm.phoneNumber.trim()
              ? validatePhoneForCountry(profileForm.phoneNumber, contactForm.country || "CA")
              : { valid: true as const };
            const streetCheck = contactForm.line1.trim()
              ? validateStreetAddress(contactForm.line1, { rejectPoBox: true })
              : { valid: true as const };
            const cityCheck = contactForm.city.trim()
              ? validateCityName(contactForm.city)
              : { valid: true as const };
            const postalCheck = contactForm.postalCode.trim()
              ? validatePostalCodeForCountry(contactForm.postalCode, contactForm.country || "CA")
              : { valid: true as const };
            const hasInvalid =
              !nameCheck.valid ||
              !emailCheck.valid ||
              !phoneCheck.valid ||
              !streetCheck.valid ||
              !cityCheck.valid ||
              !postalCheck.valid;
            return (
              <>
                <div className="space-y-3 py-2 text-xs">
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-slate-300">Full Legal Name</label>
                      <Input value={profileForm.name} onChange={(e) => setProfileForm((p) => ({ ...p, name: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-9" />
                      {profileForm.name.trim() && !nameCheck.valid && <p className="text-[11px] text-rose-400">{nameCheck.message}</p>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300">Client Reference</label>
                      <Input value={profileForm.clientRef} onChange={(e) => setProfileForm((p) => ({ ...p, clientRef: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-9 font-mono" />
                    </div>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-slate-300">Email</label>
                      <Input value={profileForm.email} onChange={(e) => setProfileForm((p) => ({ ...p, email: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-9" />
                      {profileForm.email.trim() && !emailCheck.valid && <p className="text-[11px] text-rose-400">{emailCheck.message}</p>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300">Phone Number</label>
                      <Input
                        value={profileForm.phoneNumber}
                        onChange={(e) => setProfileForm((p) => ({ ...p, phoneNumber: e.target.value }))}
                        placeholder={formatPhoneHint(contactForm.country || "CA")}
                        className="bg-slate-900 border-slate-700 text-white h-9"
                      />
                      {profileForm.phoneNumber.trim() && !phoneCheck.valid ? (
                        <p className="text-[11px] text-rose-400">{phoneCheck.message}</p>
                      ) : (
                        <p className="text-[11px] text-slate-400">{formatPhoneHint(contactForm.country || "CA")}</p>
                      )}
                    </div>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-slate-300">Activation / Initial Deposit Status</label>
                      <select
                        value={profileForm.initialDepositStatus}
                        onChange={(e) => setProfileForm((p) => ({ ...p, initialDepositStatus: e.target.value as any }))}
                        className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-white"
                      >
                        <option value="completed">Completed (Activated)</option>
                        <option value="pending_review">Pending Review</option>
                        <option value="required">Deposit Required</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300">Initial Deposit Tier</label>
                      <Input value={profileForm.selectedInitialDeposit} onChange={(e) => setProfileForm((p) => ({ ...p, selectedInitialDeposit: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-9" />
                    </div>
                  </div>
                  <div className="space-y-2 pt-2 border-t border-slate-800">
                    <label className="text-slate-300 font-medium block">Residential Address</label>
                    <select
                      value={contactForm.country || "CA"}
                      onChange={(e) => setContactForm((c) => ({ ...c, country: e.target.value }))}
                      aria-label="Client country"
                      className="w-full h-8 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-white text-xs"
                    >
                      {DESTINATION_COUNTRIES.map((iso) => (
                        <option key={iso} value={iso}>
                          {destinationCountryName(iso)}
                        </option>
                      ))}
                    </select>
                    <AddressLookupInput
                      variant="admin"
                      value={contactForm.line1}
                      country={contactForm.country || "CA"}
                      existingLine2={contactForm.line2}
                      onChange={(val) => setContactForm((c) => ({ ...c, line1: val }))}
                      onSelectAddress={(parts) =>
                        setContactForm((c) => ({
                          ...c,
                          line1: parts.line1,
                          line2: parts.line2 ?? c.line2,
                          city: parts.city || c.city,
                          region: parts.region ?? c.region,
                          postalCode: parts.postalCode || c.postalCode,
                        }))
                      }
                      placeholder="Paste full address or type street (No P.O. Box)"
                      className="bg-slate-900 border-slate-700 text-white h-8"
                    />
                    {contactForm.line1.trim() && !streetCheck.valid && <p className="text-[11px] text-rose-400">{streetCheck.message}</p>}
                    <div className="grid grid-cols-2 gap-2">
                      <Input placeholder="Suite / Unit (optional)" value={contactForm.line2} onChange={(e) => setContactForm((c) => ({ ...c, line2: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-8 col-span-2" />
                      <div>
                        <Input placeholder="City" value={contactForm.city} onChange={(e) => setContactForm((c) => ({ ...c, city: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-8" />
                        {contactForm.city.trim() && !cityCheck.valid && <p className="text-[11px] text-rose-400 mt-0.5">{cityCheck.message}</p>}
                      </div>
                      <Input placeholder="Region / State" value={contactForm.region} onChange={(e) => setContactForm((c) => ({ ...c, region: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-8" />
                      <div className="col-span-2">
                        <Input placeholder={getPostalHint(contactForm.country || "CA")} value={contactForm.postalCode} onChange={(e) => setContactForm((c) => ({ ...c, postalCode: e.target.value }))} className="bg-slate-900 border-slate-700 text-white h-8 font-mono" />
                        {contactForm.postalCode.trim() && !postalCheck.valid && <p className="text-[11px] text-rose-400 mt-0.5">{postalCheck.message}</p>}
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300">Internal Advisor Notes</label>
                    <Textarea rows={2} value={profileForm.advisorNotes} onChange={(e) => setProfileForm((p) => ({ ...p, advisorNotes: e.target.value }))} className="bg-slate-900 border-slate-700 text-white resize-none" />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" size="sm" onClick={() => setEditProfileOpen(false)} className="border-slate-700 text-slate-300">Cancel</Button>
                  <Button size="sm" onClick={() => saveProfileMutation.mutate()} disabled={hasInvalid || saveProfileMutation.isPending} className="bg-emerald-600 hover:bg-emerald-500 text-white">
                    {saveProfileMutation.isPending ? "Saving…" : "Save Changes"}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Edit Account Modal */}
      <Dialog open={Boolean(editingAccount)} onOpenChange={(open) => !open && setEditingAccount(null)}>
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Edit Account Details</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <label className="text-slate-300">Account Type</label>
              <select
                value={editAccType}
                onChange={(e) => setEditAccType(e.target.value as any)}
                className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-white"
              >
                {ACCOUNT_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-slate-300">Custom Display Name</label>
              <Input
                value={editAccDisplayName}
                onChange={(e) => setEditAccDisplayName(e.target.value)}
                placeholder="Optional display name"
                className="bg-slate-900 border-slate-700 text-white h-9"
              />
            </div>
            <div className="space-y-1">
              <label className="text-slate-300">Account Currency Label</label>
              <select
                value={editAccCurrency}
                onChange={(e) => setEditAccCurrency(e.target.value)}
                aria-label="Account currency label"
                className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-white"
              >
                <option value="">Inherit client default ({currency})</option>
                {BALANCE_CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {code} — {BALANCE_CURRENCY_INFO[code].name}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-400">
                Use &ldquo;Switch Currency…&rdquo; below if you want to convert the balance at an FX rate.
              </p>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-slate-300">Demo Account Flag</span>
              <Switch checked={editAccDemo} onCheckedChange={setEditAccDemo} />
            </div>
          </div>
          <DialogFooter className="gap-2 sm:justify-between flex-wrap">
            {editingAccount ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const target = editingAccount;
                    setEditingAccount(null);
                    openSwitchCurrencyModal(target);
                  }}
                  className="border-amber-500/40 text-amber-200 hover:bg-amber-500/10 whitespace-nowrap"
                >
                  Switch Currency…
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const target = editingAccount;
                    setEditingAccount(null);
                    openAdjustBalanceModal(target, "set");
                  }}
                  className="border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap"
                >
                  Change Balance…
                </Button>
              </div>
            ) : <span />}
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditingAccount(null)} className="border-slate-700 text-slate-300">Cancel</Button>
              <Button size="sm" onClick={() => updateAccountMutation.mutate()} disabled={updateAccountMutation.isPending} className="bg-emerald-600 hover:bg-emerald-500 text-white">
                Save Account
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Switch Individual Account Currency Modal */}
      <Dialog
        open={Boolean(currencySwitchAccount)}
        onOpenChange={(open) => {
          if (!open && !switchAccountCurrencyMutation.isPending) setCurrencySwitchAccount(null);
        }}
      >
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto" data-testid="dialog-switch-account-currency">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold text-white">
              <Globe className="w-4 h-4 text-amber-400" />
              Switch Account Currency
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              {currencySwitchAccount
                ? `${accountLabel(currencySwitchAccount)} · ${currencySwitchAccount.accountNumber}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {currencySwitchAccount && (() => {
            const currentAccCurr = accountCurrency(currencySwitchAccount, user);
            const hasExplicitOverride = accountHasCurrencyOverride(currencySwitchAccount);
            const nextCurrency: BalanceCurrency =
              switchCurrTarget === "__inherit__" ? currency : (switchCurrTarget as BalanceCurrency);
            const currentBalNum = Number(currencySwitchAccount.balance || 0);
            const isSameEffectiveCurrency = currentAccCurr === nextCurrency;
            const rateNum = Number(switchCurrRate);
            const hasValidRate =
              isSameEffectiveCurrency ||
              (switchCurrMode === "relabel") ||
              (switchCurrRate.trim() !== "" && Number.isFinite(rateNum) && rateNum > 0);
            const projectedBalanceNum =
              isSameEffectiveCurrency || switchCurrMode === "relabel"
                ? currentBalNum
                : hasValidRate
                  ? currentBalNum * rateNum
                  : null;
            const accountHoldingsCount = investments.filter(
              (inv) => Number(inv.accountId) === currencySwitchAccount.id,
            ).length;
            const willChangeOverride =
              (switchCurrTarget === "__inherit__" && hasExplicitOverride) ||
              (switchCurrTarget !== "__inherit__" && switchCurrTarget !== (currencySwitchAccount.currency || "")) ||
              !isSameEffectiveCurrency;

            return (
              <div className="space-y-4 py-2 text-xs">
                <div className="grid grid-cols-2 gap-3 rounded-md border border-slate-800 bg-slate-950/60 p-3">
                  <div>
                    <p className="text-[11px] text-slate-400">Current Account Currency</p>
                    <p className="mt-0.5 font-semibold text-white">
                      {currentAccCurr} · {BALANCE_CURRENCY_INFO[currentAccCurr]?.name}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] text-slate-400">Current Cash Balance</p>
                    <p className="mt-0.5 font-mono tabular-nums font-semibold text-white">
                      {formatBalance(currentBalNum, currentAccCurr)}
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="switch-account-target-currency" className="text-slate-300 font-medium block">
                    Target Account Currency
                  </label>
                  <select
                    id="switch-account-target-currency"
                    value={switchCurrTarget}
                    onChange={(e) => setSwitchCurrTarget(e.target.value)}
                    data-testid="select-switch-account-currency"
                    className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
                  >
                    <option value="__inherit__">
                      Use client default ({currency} — {BALANCE_CURRENCY_INFO[currency]?.name})
                    </option>
                    {BALANCE_CURRENCIES.map((code) => (
                      <option key={code} value={code}>
                        {code} ({BALANCE_CURRENCY_INFO[code].symbol}) — {BALANCE_CURRENCY_INFO[code].name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <span className="text-slate-300 font-medium block">Balance Handling</span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setSwitchCurrMode("convert")}
                      data-testid="button-currency-mode-convert"
                      className={`rounded-md border p-2.5 text-left transition-colors ${
                        switchCurrMode === "convert"
                          ? "border-emerald-500/60 bg-emerald-500/10 text-white"
                          : "border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      <p className="font-semibold">Convert Balance via FX Rate</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Converts cash balance &amp; holdings from {currentAccCurr} into {nextCurrency}.
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSwitchCurrMode("relabel")}
                      data-testid="button-currency-mode-relabel"
                      className={`rounded-md border p-2.5 text-left transition-colors ${
                        switchCurrMode === "relabel"
                          ? "border-amber-500/60 bg-amber-500/10 text-white"
                          : "border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      <p className="font-semibold">Switch Currency Label Only</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Keeps exact balance number ({currentBalNum.toFixed(2)}) in {nextCurrency}.
                      </p>
                    </button>
                  </div>
                </div>

                {switchCurrMode === "convert" && !isSameEffectiveCurrency && (
                  <div className="space-y-3 rounded-md border border-slate-800 bg-slate-950/60 p-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="switch-currency-fx-rate" className="text-slate-300 font-medium">
                          FX Rate (1 {currentAccCurr} = ? {nextCurrency})
                        </label>
                        {switchCurrRateFetching && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <RefreshCw className="w-3 h-3 animate-spin" /> Fetching live FX…
                          </span>
                        )}
                      </div>
                      <Input
                        id="switch-currency-fx-rate"
                        type="text"
                        inputMode="decimal"
                        value={switchCurrRate}
                        onChange={(e) => setSwitchCurrRate(e.target.value)}
                        placeholder="e.g. 0.7250"
                        data-testid="input-switch-currency-fx-rate"
                        className="h-9 bg-slate-900 border-slate-700 text-white font-mono tabular-nums"
                      />
                      {switchCurrRateUnavailable && !switchCurrRate.trim() && (
                        <p className="text-[11px] text-amber-300">
                          Live market FX quote unavailable. Enter a custom rate or choose &ldquo;Switch Currency Label Only&rdquo;.
                        </p>
                      )}
                    </div>

                    {accountHoldingsCount > 0 && (
                      <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                        <Checkbox
                          checked={switchCurrConvertHoldings}
                          onCheckedChange={(v) => setSwitchCurrConvertHoldings(v === true)}
                        />
                        <span>
                          Also convert cost basis &amp; market prices for {accountHoldingsCount} holding{accountHoldingsCount === 1 ? "" : "s"} in this account
                        </span>
                      </label>
                    )}
                  </div>
                )}

                <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 font-mono text-[11px]">
                  <div className="flex justify-between text-slate-400">
                    <span>Before ({currentAccCurr})</span>
                    <span className="tabular-nums text-slate-200">{formatBalance(currentBalNum, currentAccCurr)}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-800 pt-1.5 font-semibold text-xs">
                    <span className="text-slate-300">After ({nextCurrency})</span>
                    <span className="tabular-nums text-emerald-300" data-testid="text-switch-currency-preview">
                      {projectedBalanceNum == null ? "Enter valid FX rate" : formatBalance(projectedBalanceNum, nextCurrency)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="switch-currency-reason" className="text-slate-300 font-medium block">
                    Audit Reason / Note <span className="text-slate-500 font-normal">(optional)</span>
                  </label>
                  <Input
                    id="switch-currency-reason"
                    value={switchCurrReason}
                    onChange={(e) => setSwitchCurrReason(e.target.value)}
                    placeholder="e.g. Client requested USD custody settlement account"
                    className="h-9 bg-slate-900 border-slate-700 text-white text-xs"
                  />
                </div>

                <DialogFooter className="gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={switchAccountCurrencyMutation.isPending}
                    onClick={() => setCurrencySwitchAccount(null)}
                    className="border-slate-700 text-slate-300"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      !willChangeOverride ||
                      !hasValidRate ||
                      switchCurrRateFetching ||
                      switchAccountCurrencyMutation.isPending
                    }
                    onClick={() => switchAccountCurrencyMutation.mutate()}
                    data-testid="button-confirm-switch-account-currency"
                    className="bg-amber-600 hover:bg-amber-500 text-white"
                  >
                    {switchAccountCurrencyMutation.isPending ? "Switching…" : `Switch to ${nextCurrency}`}
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Manual Account Balance Adjustment Modal */}
      <Dialog
        open={Boolean(adjustBalanceAccount)}
        onOpenChange={(open) => {
          if (!open && !adjustBalanceMutation.isPending) setAdjustBalanceAccount(null);
        }}
      >
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-md" data-testid="dialog-adjust-account-balance">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold text-white">
              <DollarSign className="w-4 h-4 text-emerald-400" />
              Change Account Balance
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              {adjustBalanceAccount ? `${accountLabel(adjustBalanceAccount)} · ${adjustBalanceAccount.accountNumber}` : ""}
            </DialogDescription>
          </DialogHeader>
          {adjustBalanceAccount && (() => {
            const adjustCurr = accountCurrency(adjustBalanceAccount, user);
            const currentBal = Number(adjustBalanceAccount.balance || 0);
            const cleaned = balanceAmountInput.trim().replace(/[,\s]/g, "");
            const validNumeric = /^-?\d+(\.\d{1,2})?$/.test(cleaned);
            const parsedVal = validNumeric ? Number(cleaned) : NaN;
            const deltaValid =
              validNumeric &&
              Number.isFinite(parsedVal) &&
              ((balanceMode === "set") || parsedVal > 0);
            const projectedBalance = deltaValid
              ? balanceMode === "set"
                ? parsedVal
                : balanceMode === "credit"
                  ? currentBal + parsedVal
                  : currentBal - parsedVal
              : null;
            const projectedDelta = projectedBalance !== null ? projectedBalance - currentBal : null;

            return (
              <div className="space-y-4 py-2 text-xs">
                <div className="grid grid-cols-3 gap-1.5 rounded-md border border-slate-800 bg-slate-950/60 p-1" role="group" aria-label="Balance adjustment mode">
                  {(
                    [
                      { id: "set", label: "Set Balance" },
                      { id: "credit", label: "Add (+)" },
                      { id: "debit", label: "Deduct (-)" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setBalanceMode(opt.id);
                        if (opt.id === "set") {
                          setBalanceAmountInput(currentBal.toFixed(2));
                        } else if (balanceMode === "set") {
                          setBalanceAmountInput("");
                        }
                      }}
                      data-testid={`button-balance-mode-${opt.id}`}
                      className={`py-1.5 px-2 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                        balanceMode === opt.id
                          ? "bg-emerald-600 text-white"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="adjust-balance-amount" className="text-slate-300 font-medium block">
                    {balanceMode === "set"
                      ? `New Cash Balance (${adjustCurr})`
                      : balanceMode === "credit"
                        ? `Amount to Credit (${adjustCurr})`
                        : `Amount to Deduct (${adjustCurr})`}
                  </label>
                  <Input
                    id="adjust-balance-amount"
                    type="text"
                    inputMode="decimal"
                    value={balanceAmountInput}
                    onChange={(e) => setBalanceAmountInput(e.target.value)}
                    placeholder={balanceMode === "set" ? "e.g. 25000.00" : "e.g. 1500.00"}
                    data-testid="input-adjust-balance-amount"
                    className="h-9 bg-slate-900 border-slate-700 text-white font-mono tabular-nums"
                  />
                </div>

                <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 font-mono text-[11px]">
                  <div className="flex justify-between text-slate-400">
                    <span>Current Balance</span>
                    <span className="tabular-nums text-slate-200">{formatBalance(currentBal, adjustCurr)}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Adjustment</span>
                    <span className={`tabular-nums ${projectedDelta == null ? "text-slate-500" : projectedDelta >= 0 ? "text-emerald-300" : "text-rose-400"}`}>
                      {projectedDelta == null
                        ? "—"
                        : `${projectedDelta >= 0 ? "+" : "-"}${formatBalance(Math.abs(projectedDelta), adjustCurr)}`}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-slate-800 pt-1.5 font-semibold text-xs">
                    <span className="text-slate-300">Resulting Balance</span>
                    <span className={`tabular-nums ${projectedBalance == null ? "text-slate-500" : projectedBalance < 0 ? "text-rose-400" : "text-white"}`}>
                      {projectedBalance == null ? "Invalid input" : formatBalance(projectedBalance, adjustCurr)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="adjust-balance-reason" className="text-slate-300 font-medium block">
                    Audit Reason / Note <span className="text-slate-500 font-normal">(optional)</span>
                  </label>
                  <Input
                    id="adjust-balance-reason"
                    value={balanceReasonInput}
                    onChange={(e) => setBalanceReasonInput(e.target.value)}
                    placeholder="e.g. Initial balance correction or wire settlement"
                    data-testid="input-adjust-balance-reason"
                    className="h-9 bg-slate-900 border-slate-700 text-white text-xs"
                  />
                </div>

                <p className="rounded-md border border-slate-800 bg-slate-950/60 p-3 text-[11px] leading-relaxed text-slate-400">
                  Updates the account balance only. Manual balance adjustments stay hidden from client transaction history and recent transfers, and are logged in the internal admin audit log.
                </p>

                <DialogFooter className="gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={adjustBalanceMutation.isPending}
                    onClick={() => setAdjustBalanceAccount(null)}
                    className="border-slate-700 text-slate-300"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!deltaValid || adjustBalanceMutation.isPending}
                    onClick={() => adjustBalanceMutation.mutate()}
                    data-testid="button-confirm-adjust-balance"
                    className="bg-emerald-600 hover:bg-emerald-500 text-white"
                  >
                    {adjustBalanceMutation.isPending ? "Saving…" : "Save Balance"}
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Reject Pending Client Transaction & Notify Client */}
      <Dialog
        open={Boolean(rejectTxnTarget)}
        onOpenChange={(open) => {
          if (!open && !rejectTransactionMutation.isPending) setRejectTxnTarget(null);
        }}
      >
        <DialogContent
          className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto"
          data-testid="dialog-reject-client-txn"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <XCircle className="w-4 h-4 text-rose-400" />
              Reject Transaction #{rejectTxnTarget?.id}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Decline this pending request for {user?.name} and optionally notify them immediately of the reason.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2 text-xs">
            {rejectTxnTarget && (
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-1">
                <p className="text-slate-400">
                  Amount:{" "}
                  <span className="font-mono tabular-nums font-semibold text-white">
                    {formatBalance(
                      rejectTxnTarget.amount,
                      accountCurrency(
                        { currency: rejectTxnTarget.fromAccountCurrency ?? rejectTxnTarget.toAccountCurrency },
                        user,
                      ),
                    )}
                  </span>
                </p>
                <p className="text-slate-400">
                  Type: <span className="text-slate-200">{rejectTxnTarget.transactionType}</span>
                </p>
                {rejectTxnTarget.description && (
                  <p className="text-slate-400">
                    Description: <span className="text-slate-300">{rejectTxnTarget.description}</span>
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-slate-300 font-semibold uppercase tracking-wide block">
                Quick Reason Presets
              </label>
              <div className="flex flex-wrap gap-1.5">
                {TRANSFER_DECLINE_REASON_PRESETS.map((preset) => {
                  const selected = rejectTxnReason.trim() === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setRejectTxnReason(preset);
                        setRejectTxnMsgEdited(false);
                        syncRejectTxnDraft(rejectTxnTarget, preset, true);
                      }}
                      className={`text-[11px] px-2.5 py-1 rounded border text-left transition-colors ${
                        selected
                          ? "border-amber-400 bg-amber-500/20 text-amber-100"
                          : "border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-500/60 hover:text-amber-200"
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-slate-300 font-semibold uppercase tracking-wide block">
                Decline Reason (min 5 chars)
              </label>
              <Textarea
                value={rejectTxnReason}
                onChange={(e) => {
                  const next = e.target.value;
                  setRejectTxnReason(next);
                  syncRejectTxnDraft(rejectTxnTarget, next);
                }}
                placeholder="e.g. Originating bank trace could not be verified before settlement cutoff."
                className="bg-slate-900 border-slate-700 text-white min-h-[84px]"
                data-testid="input-reject-client-txn-reason"
              />
            </div>

            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-3">
              <label
                htmlFor="client-detail-reject-notify-toggle"
                className="flex items-start gap-2.5 cursor-pointer text-slate-100"
              >
                <input
                  id="client-detail-reject-notify-toggle"
                  type="checkbox"
                  checked={rejectTxnNotifyClient}
                  onChange={(e) => setRejectTxnNotifyClient(e.target.checked)}
                  className="mt-0.5"
                  data-testid="checkbox-client-detail-notify-on-reject"
                />
                <span>
                  <span className="font-semibold text-amber-200 flex items-center gap-1.5">
                    <Bell className="w-3.5 h-3.5" />
                    Notify Client of Decline Reason
                  </span>
                  <span className="block text-[11px] text-slate-400 mt-0.5">
                    Automatically features the transfer details, reference, and decline reason for {user?.name}.
                  </span>
                </span>
              </label>

              {rejectTxnNotifyClient && (
                <div className="space-y-3 pt-2 border-t border-amber-500/20">
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                      Delivery Channels
                    </span>
                    <div className="flex flex-wrap gap-3">
                      {CLIENT_DECLINE_CHANNEL_OPTIONS.map((ch) => (
                        <label key={ch.value} className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={rejectTxnChannels.includes(ch.value)}
                            onChange={() => toggleDeclineChannel(setRejectTxnChannels, ch.value)}
                          />
                          <span>{ch.label}</span>
                        </label>
                      ))}
                    </div>
                    {rejectTxnChannels.length === 0 && (
                      <p className="text-[11px] text-rose-400">Select at least one delivery channel.</p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                      Notification Subject <span className="text-slate-400 font-normal">(auto-updated by reason)</span>
                    </label>
                    <Input
                      value={rejectTxnSubject}
                      onChange={(e) => setRejectTxnSubject(e.target.value)}
                      placeholder="Auto-filled from reason & transfer reference"
                      className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                        Client-Facing Message <span className="text-amber-300 font-normal">(auto-features transfer details &amp; ref)</span>
                      </label>
                      {rejectTxnMsgEdited && rejectTxnTarget && rejectTxnReason.trim() && (
                        <button
                          type="button"
                          onClick={() => {
                            setRejectTxnMsgEdited(false);
                            syncRejectTxnDraft(rejectTxnTarget, rejectTxnReason, true);
                          }}
                          className="text-[11px] text-amber-300 hover:underline"
                        >
                          Reset to Auto-Message
                        </button>
                      )}
                    </div>
                    <Textarea
                      value={rejectTxnClientMsg}
                      onChange={(e) => {
                        setRejectTxnClientMsg(e.target.value);
                        setRejectTxnMsgEdited(true);
                      }}
                      placeholder="Select a preset or enter a reason above to auto-generate the message with full transfer details & reference..."
                      className="bg-slate-900 border-slate-700 text-white min-h-[125px] text-xs font-mono"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={rejectTransactionMutation.isPending}
              onClick={() => setRejectTxnTarget(null)}
              className="border-slate-700 text-slate-300"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                rejectTxnReason.trim().length < 5 ||
                (rejectTxnNotifyClient && rejectTxnChannels.length === 0) ||
                rejectTransactionMutation.isPending
              }
              onClick={() =>
                rejectTxnTarget &&
                rejectTransactionMutation.mutate({
                  id: rejectTxnTarget.id,
                  reason: rejectTxnReason.trim(),
                  notifyClient: rejectTxnNotifyClient,
                  clientMessage: rejectTxnClientMsg.trim() || undefined,
                  notificationSubject: rejectTxnSubject.trim() || undefined,
                  channels: rejectTxnChannels,
                })
              }
              data-testid="button-confirm-reject-client-txn"
              className="bg-rose-600 hover:bg-rose-500 text-white"
            >
              {rejectTransactionMutation.isPending
                ? "Processing…"
                : rejectTxnNotifyClient
                  ? "Confirm Rejection & Notify Client"
                  : "Confirm Rejection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Notify Client of Declined Transaction */}
      <Dialog
        open={Boolean(notifyDeclineTxnTarget)}
        onOpenChange={(open) => {
          if (!open && !notifyDeclineMutation.isPending) setNotifyDeclineTxnTarget(null);
        }}
      >
        <DialogContent
          className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto"
          data-testid="dialog-notify-decline-client-txn"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <Bell className="w-4 h-4 text-amber-400" />
              Notify Client of Decline — #{notifyDeclineTxnTarget?.id}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Send the decline explanation for this transaction to {user?.name}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2 text-xs">
            {notifyDeclineTxnTarget && (
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-1">
                <p className="text-slate-400">
                  Amount:{" "}
                  <span className="font-mono tabular-nums font-semibold text-white">
                    {formatBalance(
                      notifyDeclineTxnTarget.amount,
                      accountCurrency(
                        { currency: notifyDeclineTxnTarget.fromAccountCurrency ?? notifyDeclineTxnTarget.toAccountCurrency },
                        user,
                      ),
                    )}
                  </span>
                </p>
                <p className="text-slate-400">
                  Status: <span className="text-rose-300 uppercase font-semibold">{notifyDeclineTxnTarget.status}</span>
                </p>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-slate-300 font-semibold uppercase tracking-wide block">
                Quick Reason Presets
              </label>
              <div className="flex flex-wrap gap-1.5">
                {TRANSFER_DECLINE_REASON_PRESETS.map((preset) => {
                  const selected = notifyDeclineReason.trim() === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setNotifyDeclineReason(preset);
                        setNotifyDeclineMsgEdited(false);
                        syncNotifyDeclineTxnDraft(notifyDeclineTxnTarget, preset, true);
                      }}
                      className={`text-[11px] px-2.5 py-1 rounded border text-left transition-colors ${
                        selected
                          ? "border-amber-400 bg-amber-500/20 text-amber-100"
                          : "border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-500/60 hover:text-amber-200"
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-slate-300 font-semibold uppercase tracking-wide block">
                Decline Reason (min 5 chars)
              </label>
              <Textarea
                value={notifyDeclineReason}
                onChange={(e) => {
                  const next = e.target.value;
                  setNotifyDeclineReason(next);
                  syncNotifyDeclineTxnDraft(notifyDeclineTxnTarget, next);
                }}
                placeholder="Explain why this transaction was declined and any next steps required..."
                className="bg-slate-900 border-slate-700 text-white min-h-[72px]"
                data-testid="input-notify-decline-client-txn-reason"
              />
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                Delivery Channels
              </span>
              <div className="flex flex-wrap gap-3">
                {CLIENT_DECLINE_CHANNEL_OPTIONS.map((ch) => (
                  <label key={ch.value} className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={notifyDeclineChannels.includes(ch.value)}
                      onChange={() => toggleDeclineChannel(setNotifyDeclineChannels, ch.value)}
                    />
                    <span>{ch.label}</span>
                  </label>
                ))}
              </div>
              {notifyDeclineChannels.length === 0 && (
                <p className="text-[11px] text-rose-400">Select at least one delivery channel.</p>
              )}
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                Notification Subject <span className="text-slate-400 font-normal">(auto-updated by reason)</span>
              </label>
              <Input
                value={notifyDeclineSubject}
                onChange={(e) => setNotifyDeclineSubject(e.target.value)}
                placeholder="Auto-filled from reason & transfer reference"
                className="h-8 bg-slate-900 border-slate-700 text-white text-xs"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                  Client-Facing Message <span className="text-amber-300 font-normal">(auto-features transfer details &amp; ref)</span>
                </label>
                {notifyDeclineMsgEdited && notifyDeclineTxnTarget && notifyDeclineReason.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setNotifyDeclineMsgEdited(false);
                      syncNotifyDeclineTxnDraft(notifyDeclineTxnTarget, notifyDeclineReason, true);
                    }}
                    className="text-[11px] text-amber-300 hover:underline"
                  >
                    Reset to Auto-Message
                  </button>
                )}
              </div>
              <Textarea
                value={notifyDeclineMessage}
                onChange={(e) => {
                  setNotifyDeclineMessage(e.target.value);
                  setNotifyDeclineMsgEdited(true);
                }}
                placeholder="Select a preset or enter a reason above to auto-generate the message with full transfer details & reference..."
                className="bg-slate-900 border-slate-700 text-white min-h-[125px] text-xs font-mono"
                data-testid="input-notify-decline-client-txn-message"
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={notifyDeclineMutation.isPending}
              onClick={() => setNotifyDeclineTxnTarget(null)}
              className="border-slate-700 text-slate-300"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                notifyDeclineReason.trim().length < 5 ||
                notifyDeclineChannels.length === 0 ||
                notifyDeclineMutation.isPending
              }
              onClick={() =>
                notifyDeclineTxnTarget &&
                notifyDeclineMutation.mutate({
                  id: notifyDeclineTxnTarget.id,
                  reason: notifyDeclineReason.trim(),
                  clientMessage: notifyDeclineMessage.trim() || undefined,
                  notificationSubject: notifyDeclineSubject.trim() || undefined,
                  channels: notifyDeclineChannels,
                })
              }
              data-testid="button-confirm-notify-decline-client-txn"
              className="bg-amber-600 hover:bg-amber-500 text-white gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              {notifyDeclineMutation.isPending ? "Sending…" : "Send Decline Notification"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Client Transaction Confirmation Dialog */}
      <Dialog
        open={Boolean(deleteTxnTarget)}
        onOpenChange={(open) => {
          if (!open && !deleteTransactionMutation.isPending) setDeleteTxnTarget(null);
        }}
      >
        <DialogContent className="bg-[#0E1623] border-rose-500/40 text-white sm:max-w-md" data-testid="dialog-delete-client-txn">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold text-rose-300">
              <Trash2 className="w-4 h-4" />
              Delete transaction #{deleteTxnTarget?.id}?
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400 leading-relaxed">
              This archives and deletes{" "}
              <span className="text-white font-medium">{deleteTxnTarget?.description}</span> (
              <span className="font-mono text-white">
                {deleteTxnTarget
                  ? formatBalance(
                      deleteTxnTarget.amount,
                      accountCurrency(
                        { currency: deleteTxnTarget.fromAccountCurrency ?? deleteTxnTarget.toAccountCurrency },
                        user,
                      ),
                    )
                  : ""}
              </span>{" "}
              · {deleteTxnTarget?.status}) along with linked audit trail and fee assessment links. You can restore it from the Delete Restore Archive if needed.
            </DialogDescription>
          </DialogHeader>
          {deleteTxnTarget?.status === "completed" && (
            <label
              htmlFor="delete-client-txn-reverse-balance"
              className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-slate-200 cursor-pointer"
            >
              <input
                id="delete-client-txn-reverse-balance"
                name="delete-client-txn-reverse-balance"
                type="checkbox"
                checked={reverseTxnBalance}
                onChange={(e) => setReverseTxnBalance(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Also reverse balance impact on affected client account(s) (recommended so balances match remaining ledger entries).
              </span>
            </label>
          )}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={deleteTransactionMutation.isPending}
              onClick={() => setDeleteTxnTarget(null)}
              className="border-slate-700 text-slate-300"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={deleteTransactionMutation.isPending}
              onClick={() => deleteTxnTarget && deleteTransactionMutation.mutate(deleteTxnTarget)}
              data-testid="button-confirm-delete-client-txn"
              className="bg-rose-600 hover:bg-rose-500 text-white"
            >
              {deleteTransactionMutation.isPending ? "Deleting…" : "Delete Transaction"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AdminBulkConfirmDialog
        open={bulkDeleteTxnsOpen}
        onOpenChange={(open) => {
          if (!bulkDeleteTransactionsMutation.isPending) setBulkDeleteTxnsOpen(open);
        }}
        count={selectedTxnIds.filter((id) => transactions.slice(0, 40).some((t) => t.id === id)).length}
        entityLabel="client transaction(s)"
        showReverseBalanceOption
        reverseBalance={bulkReverseTxnBalance}
        onReverseBalanceChange={setBulkReverseTxnBalance}
        onConfirm={() => {
          const validIds = selectedTxnIds.filter((id) => transactions.slice(0, 40).some((t) => t.id === id));
          if (validIds.length > 0) bulkDeleteTransactionsMutation.mutate(validIds);
        }}
        isPending={bulkDeleteTransactionsMutation.isPending}
      />

      <EditTransactionDialog
        transaction={editingTxn}
        onOpenChange={(open) => {
          if (!open) setEditingTxn(null);
        }}
        adminKey={adminKey}
        accounts={accounts.map((a) => ({ ...a, displayCurrency: currency }))}
        currency={
          editingTxn
            ? accountCurrency(
                { currency: editingTxn.fromAccountCurrency ?? editingTxn.toAccountCurrency },
                user,
              )
            : currency
        }
        onSaved={invalidateAll}
      />

      {/* Edit Wealth Card Dialog */}
      <Dialog open={Boolean(editingCard)} onOpenChange={(open) => !open && setEditingCard(null)}>
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Edit Wealth Card</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Update card label, last 4 digits, expiration, network, or daily spend cap.
            </DialogDescription>
          </DialogHeader>
          {(() => {
            const last4Check = validateLast4Digits(editCardForm.last4);
            const expiryCheck = validateCardExpiry(editCardForm.expiry);
            const limitCheck = validatePositiveAmount(editCardForm.dailyLimit, { min: 100, max: 5000000, label: "Daily limit" });
            const invalid = !editCardForm.label.trim() || !last4Check.valid || !expiryCheck.valid || !limitCheck.valid;
            return (
              <>
                <div className="space-y-3 py-2 text-xs">
                  <div className="space-y-1">
                    <label className="text-slate-300">Card Label</label>
                    <Input value={editCardForm.label} onChange={(e) => setEditCardForm((f) => ({ ...f, label: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white" />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-slate-300">Card Kind</label>
                      <select
                        value={editCardForm.cardKind}
                        onChange={(e) => setEditCardForm((f) => ({ ...f, cardKind: e.target.value as CardKind }))}
                        className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
                      >
                        <option value="physical">Physical</option>
                        <option value="virtual">Virtual</option>
                        <option value="one_time">One-Time</option>
                        <option value="business_platinum">Business Platinum</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300">Network</label>
                      <select
                        value={editCardForm.network}
                        onChange={(e) => setEditCardForm((f) => ({ ...f, network: e.target.value as CardNetwork }))}
                        className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
                      >
                        <option value="Visa">Visa</option>
                        <option value="Mastercard">Mastercard</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="space-y-1">
                      <label className="text-slate-300">Last 4 Digits</label>
                      <Input maxLength={4} value={editCardForm.last4} onChange={(e) => setEditCardForm((f) => ({ ...f, last4: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white font-mono" />
                      {!last4Check.valid && <p className="text-[11px] text-rose-400">{last4Check.message}</p>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300">Expiry (MM/YY)</label>
                      <Input maxLength={5} value={editCardForm.expiry} onChange={(e) => setEditCardForm((f) => ({ ...f, expiry: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white font-mono" />
                      {!expiryCheck.valid && <p className="text-[11px] text-rose-400">{expiryCheck.message}</p>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300">Daily Limit</label>
                      <Input type="number" value={editCardForm.dailyLimit} onChange={(e) => setEditCardForm((f) => ({ ...f, dailyLimit: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white font-mono" />
                      {!limitCheck.valid && <p className="text-[11px] text-rose-400">{limitCheck.message}</p>}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-slate-300">Status</label>
                      <select
                        value={editCardForm.status}
                        onChange={(e) => setEditCardForm((f) => ({ ...f, status: e.target.value as CardStatus }))}
                        className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
                      >
                        <option value="active">Active</option>
                        <option value="locked">Locked</option>
                        <option value="frozen">Frozen</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300">Linked Account</label>
                      <select
                        value={editCardForm.accountId}
                        onChange={(e) => setEditCardForm((f) => ({ ...f, accountId: e.target.value }))}
                        className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
                      >
                        <option value="">Portfolio Default</option>
                        {accounts.map((a) => (
                          <option key={a.id} value={String(a.id)}>{accountLabel(a)}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300">Admin Notes</label>
                    <Input value={editCardForm.adminNotes} onChange={(e) => setEditCardForm((f) => ({ ...f, adminNotes: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white" />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" size="sm" onClick={() => setEditingCard(null)} className="border-slate-700 text-slate-300">Cancel</Button>
                  <Button
                    size="sm"
                    disabled={invalid || updateCardMutation.isPending}
                    onClick={() =>
                      editingCard &&
                      limitCheck.valid &&
                      last4Check.valid &&
                      expiryCheck.valid &&
                      updateCardMutation.mutate({
                        id: editingCard.id,
                        patch: {
                          label: editCardForm.label.trim(),
                          cardKind: editCardForm.cardKind,
                          network: editCardForm.network,
                          status: editCardForm.status,
                          dailyLimit: limitCheck.value,
                          last4: last4Check.normalized,
                          expiry: expiryCheck.normalized,
                          accountId: editCardForm.accountId ? Number(editCardForm.accountId) : null,
                          adminNotes: editCardForm.adminNotes.trim() || null,
                        },
                      })
                    }
                    className="bg-emerald-600 hover:bg-emerald-500 text-white"
                  >
                    {updateCardMutation.isPending ? "Saving…" : "Save Card"}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Edit Beneficiary Dialog */}
      <Dialog open={Boolean(editingPayee)} onOpenChange={(open) => !open && setEditingPayee(null)}>
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Edit Beneficiary &amp; Physical Address</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Verify beneficiary banking details and ISO 20022 physical address before approval.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-slate-300">Type</label>
                <select
                  value={editPayeeForm.type}
                  onChange={(e) => setEditPayeeForm((f) => ({ ...f, type: e.target.value as any }))}
                  className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
                >
                  <option value="individual">Individual</option>
                  <option value="business">Business / Legal Entity</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-slate-300">Approval Status</label>
                <select
                  value={editPayeeForm.status}
                  onChange={(e) => setEditPayeeForm((f) => ({ ...f, status: e.target.value as any }))}
                  className="w-full h-9 rounded border border-slate-700 bg-slate-900 px-2.5 text-white"
                >
                  <option value="approved">Approved</option>
                  <option value="pending_approval">Pending Approval</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-slate-300">Beneficiary Legal Name</label>
                <Input value={editPayeeForm.name} onChange={(e) => setEditPayeeForm((f) => ({ ...f, name: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white" />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300">Receiving Bank</label>
                <Input value={editPayeeForm.bankName} onChange={(e) => setEditPayeeForm((f) => ({ ...f, bankName: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white" />
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-slate-300">Account / IBAN</label>
                <Input value={editPayeeForm.accountNumber} onChange={(e) => setEditPayeeForm((f) => ({ ...f, accountNumber: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white font-mono" />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300">Routing / Transit / SWIFT</label>
                <Input value={editPayeeForm.routingNumber} onChange={(e) => setEditPayeeForm((f) => ({ ...f, routingNumber: e.target.value }))} className="h-9 bg-slate-900 border-slate-700 text-white font-mono" />
              </div>
            </div>
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <label className="text-slate-300 font-medium block">Physical Address (No P.O. Box)</label>
              <select
                value={editPayeeForm.country}
                onChange={(e) => setEditPayeeForm((f) => ({ ...f, country: e.target.value }))}
                aria-label="Beneficiary country"
                className="w-full h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-white text-xs"
              >
                <option value="Domestic">
                  Domestic ({destinationCountryName(currencyToDefaultCountryIso(editingPayee?.currency || currency))})
                </option>
                {DESTINATION_COUNTRIES.map((iso) => (
                  <option key={iso} value={iso}>
                    {destinationCountryName(iso)}
                  </option>
                ))}
              </select>
              <AddressLookupInput
                variant="admin"
                value={editPayeeForm.addressLine1}
                country={editPayeeForm.country === "Domestic" ? null : editPayeeForm.country}
                fallbackCurrency={editingPayee?.currency || currency}
                existingLine2={editPayeeForm.addressLine2}
                onChange={(val) => setEditPayeeForm((f) => ({ ...f, addressLine1: val }))}
                onSelectAddress={(parts) =>
                  setEditPayeeForm((f) => ({
                    ...f,
                    addressLine1: parts.line1,
                    addressLine2: parts.line2 ?? f.addressLine2,
                    city: parts.city || f.city,
                    stateProvince: parts.region ?? f.stateProvince,
                    postalCode: parts.postalCode || f.postalCode,
                  }))
                }
                placeholder="Paste full address or type street address"
                className="h-8 bg-slate-900 border-slate-700 text-white"
              />
              <div className="grid grid-cols-2 gap-2">
                <Input placeholder="Suite / Unit" value={editPayeeForm.addressLine2} onChange={(e) => setEditPayeeForm((f) => ({ ...f, addressLine2: e.target.value }))} className="h-8 bg-slate-900 border-slate-700 text-white" />
                <Input placeholder="City" value={editPayeeForm.city} onChange={(e) => setEditPayeeForm((f) => ({ ...f, city: e.target.value }))} className="h-8 bg-slate-900 border-slate-700 text-white" />
                <Input placeholder="State / Province" value={editPayeeForm.stateProvince} onChange={(e) => setEditPayeeForm((f) => ({ ...f, stateProvince: e.target.value }))} className="h-8 bg-slate-900 border-slate-700 text-white" />
                <Input placeholder="Postal / ZIP Code" value={editPayeeForm.postalCode} onChange={(e) => setEditPayeeForm((f) => ({ ...f, postalCode: e.target.value }))} className="h-8 bg-slate-900 border-slate-700 text-white font-mono" />
              </div>
              {editPayeeForm.type === "business" && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Input placeholder="Business Reg / Tax ID" value={editPayeeForm.businessRegistrationId} onChange={(e) => setEditPayeeForm((f) => ({ ...f, businessRegistrationId: e.target.value }))} className="h-8 bg-slate-900 border-slate-700 text-white font-mono" />
                  <Input placeholder="Authorized Contact Person" value={editPayeeForm.contactPerson} onChange={(e) => setEditPayeeForm((f) => ({ ...f, contactPerson: e.target.value }))} className="h-8 bg-slate-900 border-slate-700 text-white" />
                </div>
              )}
              <Input placeholder="Compliance / Admin Notes" value={editPayeeForm.adminNotes} onChange={(e) => setEditPayeeForm((f) => ({ ...f, adminNotes: e.target.value }))} className="h-8 bg-slate-900 border-slate-700 text-white" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEditingPayee(null)} className="border-slate-700 text-slate-300">Cancel</Button>
            <Button
              size="sm"
              disabled={updatePayeeMutation.isPending}
              onClick={() =>
                editingPayee &&
                updatePayeeMutation.mutate({
                  id: editingPayee.id,
                  patch: {
                    name: editPayeeForm.name.trim(),
                    bankName: editPayeeForm.bankName.trim(),
                    accountNumber: editPayeeForm.accountNumber.trim(),
                    routingNumber: editPayeeForm.routingNumber.trim(),
                    country:
                      editPayeeForm.country === "Domestic"
                        ? "Domestic"
                        : destinationCountryName(editPayeeForm.country),
                    type: editPayeeForm.type,
                    status: editPayeeForm.status,
                    addressLine1: editPayeeForm.addressLine1.trim() || null,
                    addressLine2: editPayeeForm.addressLine2.trim() || null,
                    city: editPayeeForm.city.trim() || null,
                    stateProvince: editPayeeForm.stateProvince.trim() || null,
                    postalCode: editPayeeForm.postalCode.trim() || null,
                    businessRegistrationId: editPayeeForm.businessRegistrationId.trim() || null,
                    contactPerson: editPayeeForm.contactPerson.trim() || null,
                    adminNotes: editPayeeForm.adminNotes.trim() || null,
                  },
                })
              }
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {updatePayeeMutation.isPending ? "Saving…" : "Save Beneficiary"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

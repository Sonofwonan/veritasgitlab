import { useEffect, useMemo, useState, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Users,
  ArrowLeftRight,
  Clock,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  LogOut,
  Wallet,
  Eye,
  EyeOff,
  RefreshCw,
  DollarSign,
  Activity,
  FileText,
  ChevronDown,
  ChevronUp,
  Building2,
  Lock,
  Snowflake,
  Copy,
  Check,
  History,
  UserPlus,
  UserCheck,
  ShieldAlert,
  KeyRound,
  Trash2,
  LayoutDashboard,
  Search,
  ChevronRight,
  Menu,
  X,
  LifeBuoy,
  FolderPlus,
  CreditCard,
  Sliders,
  Plus,
  Settings,
  Palette,
  FileCheck2,
  Mail,
  MessageSquare,
  Unlock,
  ArchiveRestore,
  Landmark,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Dialog as ShadDialog,
  DialogContent as ShadDialogContent,
  DialogHeader as ShadDialogHeader,
  DialogTitle as ShadDialogTitle,
  DialogFooter as ShadDialogFooter,
} from "@/components/ui/dialog";
import { AdminFees } from "@/components/fees/admin-fees";
import { formatCAD } from "@shared/fees";
import { accountCurrency, BALANCE_CURRENCIES, clientBalanceCurrency, formatBalance } from "@shared/balance-currency";
import type { CashPosting } from "@shared/account-display";
import { DEFAULT_PLATFORM_SETTINGS, type PlatformSettings } from "@shared/client-controls";
import {
  buildTransferApprovedMessage,
  buildTransferApprovedSubject,
  buildTransferDeclineMessage,
  buildTransferDeclineSubject,
  TRANSFER_DECLINE_REASON_PRESETS,
  type NotificationChannel,
  type TransferNotificationDetails,
} from "@shared/notifications";

const WIRE_CHANNEL_OPTIONS: Array<{ value: NotificationChannel; label: string }> = [
  { value: "in_app", label: "Portal Inbox" },
  { value: "email", label: "Email" },
  { value: "sms", label: "SMS" },
  { value: "whatsapp", label: "WhatsApp" },
];
import {
  ADMIN_FONT_SIZES,
  ADMIN_SELECTOR_STYLES,
  ADMIN_THEME_IDS,
  DEFAULT_ADMIN_PREFERENCES,
  normalizeAdminPreferences,
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  type AdminFontSize,
  type AdminPreferences,
  type AdminSelectorStyle,
  type AdminThemeId,
  type StaffRole,
} from "@shared/admin-settings";
import {
  ADMIN_THEMES,
  loadStoredAdminPreferences,
  saveStoredAdminPreferences,
} from "@/lib/admin-theme";
import { ClientCurrencyPanel } from "@/components/admin/client-currency-panel";
import { DebtRestrictionPanel } from "@/components/admin/debt-restriction-panel";
import { HistoricalBalances } from "@/components/admin/historical-balances";
import { AdminRecoveryRequests } from "@/components/admin/recovery-requests";
import { ComplianceAuditPanel } from "@/components/admin/compliance-audit-panel";
import { AdminTransactions, type AdminStaff } from "@/components/admin/admin-transactions";
import { ClientDetailView, type ResetLinkResult } from "@/components/admin/client-detail-view";
import { PlatformControlsPanel } from "@/components/admin/platform-controls";
import { AdminSettingsPanel } from "@/components/admin/admin-settings-panel";
import { AdminOperationsHub } from "@/components/admin/admin-operations-hub";
import { HoldingsAndCardsPanel } from "@/components/admin/holdings-cards-panel";
import { AdminFixedTermsPanel } from "@/components/admin/admin-fixed-terms";
import { AdminEarlyReleasePanel } from "@/components/admin/admin-early-release";
import { AdminKycPanel } from "@/components/admin/admin-kyc-panel";
import { NotificationCenterPanel, type NotificationSubTab } from "@/components/admin/notification-center-panel";
import { useAdminChatSocket, useAdminChatThreads } from "@/hooks/use-chat";
import {
  AdminBulkBar,
  AdminBulkConfirmDialog,
  DeletedArchiveModal,
  invalidateAllAdminQueries,
  notifyAdminDeleteSuccess,
} from "@/components/admin/admin-bulk-undo";
import { adminFetch, StatusLabel } from "@/components/admin/admin-status";
import { DESTINATION_COUNTRIES, destinationCountryName } from "@shared/institutional-destination";
import { formatOnboardingLabel } from "@shared/onboarding-options";
import { AddressLookupInput } from "@/components/address-lookup";
import { currencyToDefaultCountryIso } from "@shared/address-lookup";
import {
  formatPhoneHint,
  resolveCountryIso,
  validatePersonName,
  validatePhoneForCountry,
  validateStrictEmail,
} from "@shared/banking-validation";

type AdminAuthSession = {
  token: string;
  staff: AdminStaff | null;
  legacyKeyMode: boolean;
  preferences?: AdminPreferences;
};

type AdminAuthStatus = {
  configured: boolean;
  bootstrapRequired: boolean;
  envPasswordConfigured: boolean;
  staffCount: number;
};

type AdminSection =
  | "overview"
  | "users"
  | "kyc"
  | "applications"
  | "account-requests"
  | "transactions"
  | "inst-transfers"
  | "wire"
  | "holdings-cards"
  | "fixed-terms"
  | "early-release"
  | "fees"
  | "historical-balances"
  | "security"
  | "operations"
  | "notifications"
  | "platform"
  | "admin-settings";

const ACCOUNT_TYPE_OPTIONS = [
  "Brokerage Account",
  "Traditional IRA",
  "Roth IRA",
  "401(k) / 403(b)",
  "529 Savings Plan",
  "Trust Account",
] as const;

function fmt(amount: string | number) {
  return formatCAD(amount);
}

// ─── Login Screen ─────────────────────────────────────────────────────────────
function AdminLogin({
  onLogin,
  theme,
  fontSize,
  selectorStyle,
  onSelectTheme,
}: {
  onLogin: (session: AdminAuthSession) => void;
  theme: AdminThemeId;
  fontSize: AdminFontSize;
  selectorStyle: AdminSelectorStyle;
  onSelectTheme: (theme: AdminThemeId) => void;
}) {
  const [mode, setMode] = useState<"staff" | "legacy" | null>(null);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaServerTime, setMfaServerTime] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const { data: authStatus, isLoading: statusLoading } = useQuery<AdminAuthStatus>({
    queryKey: ["/api/admin/auth/status"],
    queryFn: async () => {
      const res = await fetch("/api/admin/auth/status");
      if (!res.ok) throw new Error("Unable to load administrator status");
      return res.json();
    },
    staleTime: 0,
  });

  const defaultMode: "staff" | "legacy" =
    authStatus && authStatus.staffCount === 0 && authStatus.envPasswordConfigured
      ? "legacy"
      : "staff";

  const effectiveMode: "bootstrap" | "staff" | "legacy" = authStatus?.bootstrapRequired
    ? "bootstrap"
    : mode ?? defaultMode;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      if (effectiveMode === "bootstrap") {
        const res = await fetch("/api/admin/auth/bootstrap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, displayName, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data?.message || "Failed to create initial administrator.");
          return;
        }
        onLogin({ token: data.token, staff: data.staff, legacyKeyMode: false });
        return;
      }

      if (effectiveMode === "legacy") {
        const res = await fetch("/api/admin/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data?.message || "Incorrect admin credential.");
          return;
        }
        onLogin({ token: password, staff: null, legacyKeyMode: true });
        return;
      }

      const res = await fetch("/api/admin/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          password,
          ...(totpCode.trim() ? { totpCode: totpCode.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 202 || data?.mfaRequired) {
        setMfaRequired(true);
        setMfaServerTime(typeof data?.serverTime === "string" ? data.serverTime : null);
        return;
      }
      if (!res.ok) {
        setError(data?.message || "Invalid staff credentials.");
        return;
      }
      onLogin({
        token: data.token,
        staff: data.staff,
        legacyKeyMode: Boolean(data.legacyKeyMode),
        preferences: data.preferences ? normalizeAdminPreferences(data.preferences) : undefined,
      });
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="admin-themed min-h-screen bg-[#080D15] flex items-center justify-center p-4"
      data-admin-theme={theme}
      data-admin-font-size={fontSize}
      data-admin-selector-style={selectorStyle}
    >
      <div className="w-full max-w-md space-y-6" data-admin-main="true">
        <div className="flex justify-end">
          <div
            className="inline-flex items-center gap-1 rounded-md border border-[#1E293B] bg-[#0E1623] p-1"
            role="group"
            aria-label="Admin login theme"
          >
            {ADMIN_THEME_IDS.map((tid) => {
              const def = ADMIN_THEMES[tid];
              const active = theme === tid;
              return (
                <button
                  key={tid}
                  type="button"
                  onClick={() => onSelectTheme(tid)}
                  className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    active ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full border border-white/30"
                    style={{ backgroundColor: def.swatches.primary }}
                  />
                  <span>{tid === "classical" ? "Classical" : tid === "emerald" ? "Emerald" : "Obsidian"}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="text-center space-y-3">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <ShieldCheck className="w-6 h-6 text-emerald-400" />
          </div>
          <div>
            <h1 className="font-sans text-2xl font-semibold tracking-tight text-white">Veritas Wealth Admin</h1>
            <p className="text-slate-400 mt-1 text-sm">Dual-Control Administration &amp; Client Operations</p>
          </div>
        </div>

        <div className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-6 space-y-4">
          {statusLoading ? (
            <div className="flex items-center justify-center py-8 text-slate-400 text-sm">
              <RefreshCw className="w-4 h-4 animate-spin mr-2" /> Checking administrator setup…
            </div>
          ) : (
            <>
              {effectiveMode === "bootstrap" ? (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-1">
                  <p className="font-semibold flex items-center gap-1.5">
                    <UserPlus className="w-3.5 h-3.5" /> Initial Staff Administrator Setup
                  </p>
                  <p className="text-amber-200/80">
                    No admin credential is configured yet. Create the first staff administrator account to lock down the portal. After signing in, add a second staff admin inside Staff Access for dual-control posting approvals.
                  </p>
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5 p-1 rounded-lg bg-[#080D15] border border-[#1E293B]">
                  <button
                    type="button"
                    onClick={() => { setMode("staff"); setError(""); }}
                    className={`flex-1 text-xs font-medium py-1.5 px-2.5 rounded-md transition-colors ${
                      effectiveMode === "staff" ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                    }`}
                  >
                    Staff Sign In
                  </button>
                  {authStatus?.envPasswordConfigured && (
                    <button
                      type="button"
                      onClick={() => { setMode("legacy"); setError(""); }}
                      className={`flex-1 text-xs font-medium py-1.5 px-2.5 rounded-md transition-colors ${
                        effectiveMode === "legacy" ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                      }`}
                    >
                      Admin Key
                    </button>
                  )}
                </div>
              )}

              {effectiveMode === "legacy" && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                  <span>
                    Sign in with the shared Admin Key to manage staff accounts inside Staff Access. Money-movement review and postings require a personal Staff account.
                  </span>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                {effectiveMode === "bootstrap" && (
                  <div className="space-y-1.5">
                    <label htmlFor="admin-staff-display-name" className="text-xs font-medium text-slate-300">
                      Full Name (Audit Display Name)
                    </label>
                    <Input
                      id="admin-staff-display-name"
                      name="displayName"
                      value={displayName}
                      onChange={e => setDisplayName(e.target.value)}
                      placeholder="e.g. Morgan Vance"
                      className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500"
                      data-testid="input-staff-display-name"
                      autoFocus
                    />
                  </div>
                )}

                {effectiveMode !== "legacy" && (
                  <div className="space-y-1.5">
                    <label htmlFor="admin-staff-username" className="text-xs font-medium text-slate-300">
                      Staff Username
                    </label>
                    <Input
                      id="admin-staff-username"
                      name="username"
                      autoComplete="username"
                      value={username}
                      onChange={e => setUsername(e.target.value)}
                      placeholder="e.g. morgan.vance"
                      className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500"
                      data-testid="input-admin-username"
                      autoFocus={effectiveMode === "staff"}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label htmlFor="admin-login-password" className="text-xs font-medium text-slate-300">
                    {effectiveMode === "legacy"
                      ? "Configured Admin Password"
                      : effectiveMode === "staff"
                        ? "Staff Password"
                        : "Personal Staff Password (min 10 chars)"}
                  </label>
                  <div className="relative">
                    <Input
                      id="admin-login-password"
                      name="password"
                      autoComplete="current-password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder={effectiveMode === "legacy" ? "Enter configured admin password" : "Enter password"}
                      className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 pr-10"
                      data-testid="input-admin-password"
                      autoFocus={effectiveMode === "legacy"}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(v => !v)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {mfaRequired && effectiveMode === "staff" && (
                  <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3 space-y-2">
                    <label htmlFor="admin-login-totp" className="text-xs font-medium text-emerald-200 block">
                      Authenticator Code or Recovery Code
                    </label>
                    <Input
                      id="admin-login-totp"
                      value={totpCode}
                      onChange={e => setTotpCode(e.target.value)}
                      placeholder="6-digit code or XXXX-XXXX-XXXX-XXXX"
                      className="bg-[#080D15] border-[#1E293B] text-white font-mono placeholder:text-slate-500"
                      data-testid="input-admin-totp"
                      autoFocus
                    />
                    {mfaServerTime && (
                      <p className="text-[11px] text-slate-400">
                        Server UTC: {new Date(mfaServerTime).toUTCString()}
                      </p>
                    )}
                  </div>
                )}

                {error && (
                  <p className="text-sm text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">{error}</p>
                )}

                <Button
                  type="submit"
                  className="w-full bg-emerald-600 hover:bg-emerald-500 text-white"
                  disabled={
                    loading ||
                    !password ||
                    (effectiveMode !== "legacy" && !username.trim()) ||
                    (effectiveMode === "bootstrap" && !displayName.trim())
                  }
                  data-testid="button-admin-login"
                >
                  {loading ? (
                    <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                  ) : effectiveMode === "bootstrap" ? (
                    <UserPlus className="w-4 h-4 mr-2" />
                  ) : effectiveMode === "legacy" ? (
                    <KeyRound className="w-4 h-4 mr-2" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 mr-2" />
                  )}
                  {effectiveMode === "bootstrap"
                    ? "Create Initial Staff Admin & Sign In"
                    : effectiveMode === "legacy"
                      ? "Sign In with Admin Key"
                      : "Sign In to Admin"}
                </Button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Application Card ──────────────────────────────────────────────────────────
function ApplicationCard({
  app,
  selected,
  onToggleSelect,
  onApprove,
  onReject,
  onDelete,
  onOpenClient,
  isPending,
}: {
  app: any;
  selected?: boolean;
  onToggleSelect?: (checked: boolean) => void;
  onApprove: (id: number) => void;
  onReject: (id: number) => void;
  onDelete: (app: any) => void;
  onOpenClient: (userId: number) => void;
  isPending: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-lg bg-[#080D15]/70 border border-[#1E293B] overflow-hidden" data-testid={`app-card-${app.id}`}>
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3.5 sm:p-4">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            {onToggleSelect && (
              <Checkbox
                checked={Boolean(selected)}
                onCheckedChange={(v) => onToggleSelect(v === true)}
                aria-label={`Select application for ${app.fullName}`}
                data-testid={`checkbox-app-${app.id}`}
              />
            )}
            <span className="text-white font-semibold text-sm">{app.fullName}</span>
            <StatusLabel tone={app.status === "approved" ? "emerald" : app.status === "rejected" ? "red" : "amber"}>
              {app.status}
            </StatusLabel>
            {app.clientRef && (
              <code className="font-mono text-xs text-emerald-300 bg-[#0E1623] border border-[#1E293B] px-2 py-0.5 rounded">
                {app.clientRef}
              </code>
            )}
          </div>
          <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 mt-1 text-xs text-slate-400 break-all sm:break-normal">
            <span>{app.email}</span>
            <span className="text-slate-600">·</span>
            <span>{app.phone}</span>
            <span className="text-slate-600">·</span>
            <span className="font-mono tabular-nums">{new Date(app.createdAt).toLocaleDateString("en-CA")}</span>
          </div>
          {app.notes && <p className="mt-1 text-xs text-slate-400 italic">Note: {app.notes}</p>}
        </div>
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0 sm:flex-wrap sm:justify-end w-full sm:w-auto">
          {app.userId && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpenClient(app.userId)}
              className="h-9 sm:h-8 text-xs border-[#1E293B] text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              View Profile
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setExpanded(v => !v)}
            className="h-9 sm:h-8 text-xs text-slate-300 hover:text-white gap-1 whitespace-nowrap shrink-0 border border-[#1E293B] sm:border-transparent"
          >
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            KYC Details
          </Button>
          {app.status === "pending" && (
            <>
              <Button
                size="sm"
                disabled={isPending}
                onClick={() => onApprove(app.id)}
                className="h-9 sm:h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white gap-1 whitespace-nowrap shrink-0"
                data-testid={`button-approve-app-${app.id}`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={isPending}
                onClick={() => onReject(app.id)}
                className="h-9 sm:h-8 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 whitespace-nowrap shrink-0"
                data-testid={`button-reject-app-${app.id}`}
              >
                <XCircle className="w-3.5 h-3.5" />
                Reject
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() => onDelete(app)}
            className="h-9 sm:h-8 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 whitespace-nowrap shrink-0 col-span-2 sm:col-span-1"
            data-testid={`button-delete-app-${app.id}`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-[#1E293B] p-4 bg-[#080D15]">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-3 text-xs">
            {[
              ["Date of Birth", app.dateOfBirth],
              ["Nationality", app.nationality],
              ["Address", app.address],
              ["City", app.city],
              ["Country", app.country],
              ["Employment", formatOnboardingLabel(app.employmentStatus)],
              ["Annual Income", formatOnboardingLabel(app.annualIncome)],
              ["Inv. Experience", formatOnboardingLabel(app.investmentExperience)],
              ["Risk Tolerance", formatOnboardingLabel(app.riskTolerance)],
              ["Investment Goal", formatOnboardingLabel(app.investmentGoal)],
              ["Initial Deposit", formatOnboardingLabel(app.initialDeposit)],
              ["Preferred Currency", app.preferredCurrency || "CAD"],
              ["Source of Funds", formatOnboardingLabel(app.sourceOfFunds)],
            ].map(
              ([label, value]) =>
                value && (
                  <div key={String(label)}>
                    <span className="text-slate-500 uppercase tracking-wide text-[11px]">{label}</span>
                    <p className="text-slate-200 font-medium mt-0.5">{String(value)}</p>
                  </div>
                ),
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Main Dashboard ───────────────────────────────────────────────────────────
function AdminDashboard({
  adminKey,
  currentStaff,
  legacyKeyMode,
  preferences,
  onUpdatePreferences,
  onStaffUpdated,
  onLogout,
}: {
  adminKey: string;
  currentStaff: AdminStaff | null;
  legacyKeyMode: boolean;
  preferences: AdminPreferences;
  onUpdatePreferences: (next: AdminPreferences) => void;
  onStaffUpdated: (staff: AdminStaff) => void;
  onLogout: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [activeSection, setActiveSection] = useState<AdminSection>(
    preferences.defaultSection || "overview",
  );
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  const [notifyTargetUserId, setNotifyTargetUserId] = useState<number | null>(null);
  const [notifyDefaultTab, setNotifyDefaultTab] = useState<NotificationSubTab>("compose");
  const adminChatThreadsQuery = useAdminChatThreads(adminKey, Boolean(adminKey));
  useAdminChatSocket(adminKey, Boolean(adminKey && activeSection !== "notifications"), null);
  const adminChatUnread = adminChatThreadsQuery.data?.totalUnread ?? 0;
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshIntervalMs =
    preferences.refreshIntervalSeconds > 0 ? preferences.refreshIntervalSeconds * 1000 : false;

  const [clientSearch, setClientSearch] = useState("");
  const [clientStatusFilter, setClientStatusFilter] = useState<
    "all" | "active" | "frozen" | "restricted" | "debt" | "pending_activation" | "no_2fa"
  >("all");
  const [copiedUserRefId, setCopiedUserRefId] = useState<number | null>(null);
  const [directoryResetResult, setDirectoryResetResult] = useState<ResetLinkResult | null>(null);
  const [directoryResetCopied, setDirectoryResetCopied] = useState(false);
  const [directoryResetCopyFailed, setDirectoryResetCopyFailed] = useState(false);

  // Direct Create Client Dialog State
  const [createClientDialogOpen, setCreateClientDialogOpen] = useState(false);
  const [createClientForm, setCreateClientForm] = useState({
    name: "",
    email: "",
    country: "CA",
    phoneNumber: "",
    displayCurrency: "CAD",
    accountType: "Brokerage Account",
    accountDisplayName: "",
    initialDepositStatus: "completed" as "completed" | "pending_review" | "required",
    selectedInitialDeposit: "",
    advisorNotes: "",
    issueSetupLink: true,
    password: "",
  });
  const [createdClientBanner, setCreatedClientBanner] = useState<{
    user: any;
    account: any;
    setupUrl: string | null;
  } | null>(null);
  const [createdSetupCopied, setCreatedSetupCopied] = useState(false);

  // Staff Access Dialog State
  const [staffDialogOpen, setStaffDialogOpen] = useState(false);
  const [newStaffForm, setNewStaffForm] = useState<{
    username: string;
    displayName: string;
    password: string;
    role: StaffRole;
  }>({ username: "", displayName: "", password: "", role: "super_admin" });
  const [resetPwStaffId, setResetPwStaffId] = useState<number | null>(null);
  const [resetPwValue, setResetPwValue] = useState("");
  const isSuperAdmin = !currentStaff || !currentStaff.role || currentStaff.role === "super_admin";

  const adminGet = useCallback(
    (path: string) =>
      adminFetch(path, adminKey).then(async r => {
        const data = await r.json();
        if (!r.ok) throw new Error(data?.message || "Request failed");
        return data;
      }),
    [adminKey],
  );

  const { data: stats, isLoading: statsLoading, refetch: refetchStats } = useQuery({
    queryKey: ["/api/admin/stats"],
    queryFn: () => adminGet("/api/admin/stats"),
    refetchInterval: refreshIntervalMs,
  });

  const { data: allUsers = [], isLoading: usersLoading, refetch: refetchUsers } = useQuery({
    queryKey: ["/api/admin/users"],
    queryFn: () => adminGet("/api/admin/users"),
  });

  const { data: staffList = [], isLoading: staffLoading, refetch: refetchStaff } = useQuery<any[]>({
    queryKey: ["/api/admin/staff"],
    queryFn: () => adminGet("/api/admin/staff"),
  });

  const { data: platformSettings = DEFAULT_PLATFORM_SETTINGS, refetch: refetchPlatformSettings } =
    useQuery<PlatformSettings>({
      queryKey: ["/api/admin/platform-settings"],
      queryFn: () => adminGet("/api/admin/platform-settings"),
    });

  const { data: kycQueue = [] } = useQuery<any[]>({
    queryKey: ["/api/admin/kyc"],
    queryFn: () => adminGet("/api/admin/kyc"),
    refetchInterval: refreshIntervalMs,
  });

  const { data: adminFixedTermPositions = [] } = useQuery({
    queryKey: ["/api/admin/fixed-terms/positions"],
    queryFn: () => adminGet("/api/admin/fixed-terms/positions"),
    refetchInterval: refreshIntervalMs,
  });

  const { data: adminInvestmentsList = [] } = useQuery<any[]>({
    queryKey: ["/api/admin/investments"],
    queryFn: () => adminGet("/api/admin/investments"),
    refetchInterval: refreshIntervalMs,
  });

  const pendingFixedTermExitCount =
    (Array.isArray(adminFixedTermPositions)
      ? adminFixedTermPositions.filter((p: any) => p.status === "early_exit_requested").length
      : 0) +
    (Array.isArray(adminInvestmentsList)
      ? adminInvestmentsList.filter((inv: any) => inv.earlyReleaseStatus === "requested").length
      : 0);

  const toggleKillSwitchMutation = useMutation({
    mutationFn: async (patch: Partial<PlatformSettings>) => {
      const res = await adminFetch("/api/admin/platform-settings", adminKey, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to update platform switch");
      return body;
    },
    onSuccess: (_body, patch) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/platform-settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/client/controls"] });
      const key = Object.keys(patch)[0] || "Setting";
      toast({ title: "Platform switch updated", description: `Updated ${key} globally.` });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const [editingWirePayee, setEditingWirePayee] = useState<any | null>(null);
  const [editWirePayeeForm, setEditWirePayeeForm] = useState({
    name: "",
    bankName: "",
    accountNumber: "",
    routingNumber: "",
    country: "Domestic",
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

  const updateWirePayeeMutation = useMutation({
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
      setEditingWirePayee(null);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/payees"] });
      toast({ title: "Beneficiary updated" });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const createClientMutation = useMutation({
    mutationFn: async () => {
      let normalizedPhone: string | null = null;
      if (createClientForm.phoneNumber.trim()) {
        const phoneCheck = validatePhoneForCountry(createClientForm.phoneNumber, createClientForm.country);
        if (!phoneCheck.valid) {
          throw new Error(phoneCheck.message);
        }
        normalizedPhone = phoneCheck.normalized;
      }
      const payload: Record<string, any> = {
        name: createClientForm.name.trim(),
        email: createClientForm.email.trim(),
        country: createClientForm.country,
        phoneNumber: normalizedPhone,
        displayCurrency: createClientForm.displayCurrency,
        accountType: createClientForm.accountType,
        accountDisplayName: createClientForm.accountDisplayName.trim() || null,
        initialDepositStatus: createClientForm.initialDepositStatus,
        selectedInitialDeposit: createClientForm.selectedInitialDeposit.trim() || null,
        advisorNotes: createClientForm.advisorNotes.trim() || null,
        issueSetupLink: createClientForm.issueSetupLink,
      };
      if (!createClientForm.issueSetupLink && createClientForm.password) {
        payload.password = createClientForm.password;
      }
      const res = await adminFetch("/api/admin/users", adminKey, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to create client");
      return data;
    },
    onSuccess: (data) => {
      const setupUrl = data.setupPath ? new URL(data.setupPath, window.location.origin).toString() : null;
      setCreatedClientBanner({ user: data.user, account: data.account, setupUrl });
      setCreatedSetupCopied(false);
      setCreateClientDialogOpen(false);
      setCreateClientForm({
        name: "",
        email: "",
        country: "CA",
        phoneNumber: "",
        displayCurrency: "CAD",
        accountType: "Brokerage Account",
        accountDisplayName: "",
        initialDepositStatus: "completed",
        selectedInitialDeposit: "",
        advisorNotes: "",
        issueSetupLink: true,
        password: "",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/stats"] });
      toast({
        title: "Client created",
        description: `${data.user?.name} (${data.user?.clientRef || `#${data.user?.id}`}) is now active in the directory.`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Client creation failed", description: err.message, variant: "destructive" });
    },
  });

  const createStaffMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/staff", adminKey, {
        method: "POST",
        body: JSON.stringify(newStaffForm),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || "Failed to add staff administrator");
      return data;
    },
    onSuccess: (created) => {
      toast({
        title: "Staff administrator added",
        description: `${created.displayName} (@${created.username}) can now sign in with role ${STAFF_ROLE_LABELS[created.role as StaffRole]?.label ?? created.role}.`,
      });
      setNewStaffForm({ username: "", displayName: "", password: "", role: "super_admin" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/auth/status"] });
    },
    onError: (err: any) => {
      toast({ title: "Could not add staff admin", description: err.message, variant: "destructive" });
    },
  });

  const toggleStaffActiveMutation = useMutation({
    mutationFn: async ({ id, active }: { id: number; active: boolean }) => {
      const res = await adminFetch(`/api/admin/staff/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ active }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || "Failed to update staff status");
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      toast({ title: "Staff access updated" });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const updateStaffRoleMutation = useMutation({
    mutationFn: async ({ id, role }: { id: number; role: StaffRole }) => {
      const res = await adminFetch(`/api/admin/staff/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update staff role");
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      toast({ title: "Staff role updated" });
    },
    onError: (err: any) => toast({ title: "Role update failed", description: err.message, variant: "destructive" }),
  });

  const resetStaffPasswordMutation = useMutation({
    mutationFn: async ({ id, newPassword }: { id: number; newPassword: string }) => {
      const res = await adminFetch(`/api/admin/staff/${id}/reset-password`, adminKey, {
        method: "POST",
        body: JSON.stringify({ newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to reset password");
      return data;
    },
    onSuccess: () => {
      setResetPwStaffId(null);
      setResetPwValue("");
      toast({ title: "Staff password reset", description: "Active sessions for that staff member were signed out." });
    },
    onError: (err: any) => toast({ title: "Password reset failed", description: err.message, variant: "destructive" }),
  });

  const resetStaff2faMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/staff/${id}/reset-2fa`, adminKey, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to reset staff 2FA");
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      toast({ title: "Staff 2FA reset", description: "That staff member can re-enroll authenticator 2FA in Admin Settings." });
    },
    onError: (err: any) => toast({ title: "2FA reset failed", description: err.message, variant: "destructive" }),
  });

  const handleSignOut = async () => {
    try {
      await adminFetch("/api/admin/logout", adminKey, { method: "POST" });
    } catch {
      // Clear local session regardless of network failure
    }
    queryClient.clear();
    onLogout();
  };

  const handleRefreshAll = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      invalidateAllAdminQueries(queryClient);
      await Promise.allSettled([
        queryClient.refetchQueries({
          type: "active",
          predicate: (q) =>
            typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/admin"),
        }),
        refetchStats(),
        refetchUsers(),
        refetchStaff(),
        refetchApps(),
        refetchAccountRequests(),
        refetchPlatformSettings(),
        adminChatThreadsQuery.refetch(),
      ]);
      toast({ title: "Refreshed", description: "All admin data has been updated." });
    } catch (err: any) {
      toast({
        title: "Refresh Failed",
        description: err?.message || "Could not refresh admin data.",
        variant: "destructive",
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const { data: instTransfers = [], isLoading: instLoading } = useQuery({
    queryKey: ["/api/admin/institutional-transfers"],
    queryFn: () => adminGet("/api/admin/institutional-transfers"),
    refetchInterval: refreshIntervalMs,
  });

  const buildInstTransferDetails = (transfer: any): TransferNotificationDetails => {
    const formattedAmt =
      transfer?.transferScope === "partial" && transfer?.partialAmount
        ? formatBalance(transfer.partialAmount, "CAD")
        : transfer?.transferScope === "full-portfolio"
          ? "Full Portfolio"
          : "Full Account Balance";
    const toAccountLabel = transfer?.institutionAccountNumber
      ? `${transfer.institutionName} (${transfer.institutionAccountNumber})`
      : transfer?.institutionName ?? null;
    return {
      reference: `IT-${transfer?.id ?? ""}`,
      amount: formattedAmt,
      transactionType: transfer?.transferType === "in-kind" ? "in_kind" : transfer?.transferType ?? "cash",
      fromAccountName: transfer?.accountType || "Portfolio Account",
      toAccountName: toAccountLabel,
      description: transfer?.destinationDetails ?? null,
    };
  };

  const computeMonitorNotificationDraft = (transfer: any, status: string, notes: string) => {
    if (!transfer) return { notificationSubject: "", clientMessage: "" };
    const details = buildInstTransferDetails(transfer);
    if (status === "rejected") {
      if (!notes.trim()) return { notificationSubject: "", clientMessage: "" };
      return {
        notificationSubject: buildTransferDeclineSubject({ reason: notes, details }),
        clientMessage: buildTransferDeclineMessage({ reason: notes, details }),
      };
    }
    if (status === "completed" || status === "approved") {
      return {
        notificationSubject: buildTransferApprovedSubject({ details }),
        clientMessage: buildTransferApprovedMessage({
          details,
          confirmationNote: notes.trim() || undefined,
        }),
      };
    }
    return { notificationSubject: "", clientMessage: "" };
  };

  const updateInstMonitorMutation = useMutation({
    mutationFn: ({
      id,
      status,
      estimatedCompletionDate,
      adminNotes,
      notifyClient,
      channels,
      clientMessage,
      notificationSubject,
    }: {
      id: number;
      status: string;
      estimatedCompletionDate?: string;
      adminNotes?: string;
      notifyClient?: boolean;
      channels?: NotificationChannel[];
      clientMessage?: string;
      notificationSubject?: string;
    }) =>
      adminFetch(`/api/admin/institutional-transfers/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          status,
          estimatedCompletionDate: estimatedCompletionDate || null,
          adminNotes,
          notifyClient,
          ...(notifyClient && channels && channels.length > 0 ? { channels } : {}),
          ...(notifyClient && clientMessage ? { clientMessage } : {}),
          ...(notifyClient && notificationSubject ? { notificationSubject } : {}),
        }),
      }).then(r => r.json()),
    onSuccess: (data) => {
      toast({
        title: data?.clientNotified ? "Monitor Updated & Client Notified" : "Monitor Updated",
        description: "Client's transfer status has been updated.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/institutional-transfers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/logs"] });
    },
    onError: () => toast({ title: "Error", description: "Failed to update transfer monitor.", variant: "destructive" }),
  });

  const [monitorDialog, setMonitorDialog] = useState<{ transfer: any } | null>(null);
  const [monitorForm, setMonitorForm] = useState<{
    status: string;
    estimatedCompletionDate: string;
    adminNotes: string;
    notifyClient: boolean;
    channels: NotificationChannel[];
    notificationSubject: string;
    clientMessage: string;
    messageEdited: boolean;
  }>({
    status: "pending",
    estimatedCompletionDate: "",
    adminNotes: "",
    notifyClient: true,
    channels: ["in_app", "email"],
    notificationSubject: "",
    clientMessage: "",
    messageEdited: false,
  });

  const { data: allPayees = [], isLoading: payeesLoading } = useQuery({
    queryKey: ["/api/admin/payees"],
    queryFn: () => adminGet("/api/admin/payees"),
    refetchInterval: refreshIntervalMs,
  });

  const { data: wireTransfers = [], isLoading: wireLoading } = useQuery({
    queryKey: ["/api/admin/wire-transfers"],
    queryFn: () => adminGet("/api/admin/wire-transfers"),
    refetchInterval: refreshIntervalMs,
  });

  const approvePayeeMutation = useMutation({
    mutationFn: (id: number) =>
      adminFetch(`/api/admin/payees/${id}/approve`, adminKey, { method: "POST" }).then(r => r.json()),
    onSuccess: () => {
      toast({ title: "Beneficiary Approved", description: "Client can now wire to this beneficiary." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/payees"] });
    },
    onError: () => toast({ title: "Error", description: "Failed to approve beneficiary.", variant: "destructive" }),
  });

  const rejectPayeeMutation = useMutation({
    mutationFn: (id: number) =>
      adminFetch(`/api/admin/payees/${id}/reject`, adminKey, { method: "POST" }).then(r => r.json()),
    onSuccess: () => {
      toast({ title: "Beneficiary Rejected" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/payees"] });
    },
    onError: () => toast({ title: "Error", description: "Failed to reject beneficiary.", variant: "destructive" }),
  });

  const buildWireTransferDetails = (txn: any): TransferNotificationDetails => {
    const currency = clientBalanceCurrency({ displayCurrency: txn?.displayCurrency });
    const fromAccountName = txn?.fromAccountLabel
      ? `${txn.fromAccountLabel}${txn.fromAccountNumber ? ` (${txn.fromAccountNumber})` : ""}`
      : null;
    return {
      reference: `TXN-${txn?.id ?? ""}`,
      amount: formatBalance(txn?.amount ?? "0", currency),
      transactionType: txn?.transactionType ?? "payment",
      fromAccountName,
      payeeName: txn?.payeeName ?? null,
      description: txn?.description ?? null,
      evidenceRef: txn?.evidenceRef ?? null,
    };
  };

  const computeWireNotificationDraft = (txn: any, status: string, notes: string) => {
    if (!txn) return { notificationSubject: "", clientMessage: "" };
    const details = buildWireTransferDetails(txn);
    if (status === "failed") {
      if (!notes.trim()) return { notificationSubject: "", clientMessage: "" };
      return {
        notificationSubject: buildTransferDeclineSubject({ reason: notes, details }),
        clientMessage: buildTransferDeclineMessage({ reason: notes, details }),
      };
    }
    if (status === "completed") {
      return {
        notificationSubject: buildTransferApprovedSubject({ details }),
        clientMessage: buildTransferApprovedMessage({
          details,
          confirmationNote: notes.trim() || undefined,
        }),
      };
    }
    return { notificationSubject: "", clientMessage: "" };
  };

  const [wireDialog, setWireDialog] = useState<{ txn: any } | null>(null);
  const [wireForm, setWireForm] = useState<{
    status: string;
    adminNotes: string;
    notifyClient: boolean;
    channels: NotificationChannel[];
    notificationSubject: string;
    clientMessage: string;
    messageEdited: boolean;
  }>({
    status: "pending",
    adminNotes: "",
    notifyClient: true,
    channels: ["in_app", "email"],
    notificationSubject: "",
    clientMessage: "",
    messageEdited: false,
  });

  const updateWireMutation = useMutation({
    mutationFn: ({
      id,
      status,
      adminNotes,
      notifyClient,
      channels,
      clientMessage,
      notificationSubject,
    }: {
      id: number;
      status: string;
      adminNotes?: string;
      notifyClient?: boolean;
      channels?: NotificationChannel[];
      clientMessage?: string;
      notificationSubject?: string;
    }) =>
      adminFetch(`/api/admin/wire-transfers/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          status,
          adminNotes,
          notifyClient,
          ...(notifyClient && channels && channels.length > 0 ? { channels } : {}),
          ...(notifyClient && clientMessage ? { clientMessage } : {}),
          ...(notifyClient && notificationSubject ? { notificationSubject } : {}),
        }),
      }).then(r => r.json()),
    onSuccess: (data) => {
      toast({
        title: data?.clientNotified ? "Wire Transfer Updated & Client Notified" : "Wire Transfer Updated",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wire-transfers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/logs"] });
    },
    onError: () => toast({ title: "Error", description: "Failed to update wire transfer.", variant: "destructive" }),
  });

  const { data: allApplications = [], isLoading: appsLoading, isFetching: appsFetching, refetch: refetchApps } = useQuery({
    queryKey: ["/api/admin/applications"],
    queryFn: () => adminGet("/api/admin/applications"),
    refetchInterval: refreshIntervalMs,
  });

  const { data: accountRequests = [], isLoading: accountRequestsLoading, isFetching: accountRequestsFetching, refetch: refetchAccountRequests } = useQuery<any[]>({
    queryKey: ["/api/admin/account-requests"],
    queryFn: () => adminGet("/api/admin/account-requests"),
    refetchInterval: refreshIntervalMs,
  });

  const [approveAccountReqDialog, setApproveAccountReqDialog] = useState<{ request: any } | null>(null);
  const [approveAccountReqForm, setApproveAccountReqForm] = useState({ displayName: "", adminNotes: "" });
  const [rejectAccountReqDialog, setRejectAccountReqDialog] = useState<{ request: any } | null>(null);
  const [rejectAccountReqNotes, setRejectAccountReqNotes] = useState("");

  const approveAccountRequestMutation = useMutation({
    mutationFn: async ({ id, displayName, adminNotes }: { id: number; displayName?: string; adminNotes?: string }) => {
      const res = await adminFetch(`/api/admin/account-requests/${id}/approve`, adminKey, {
        method: "POST",
        body: JSON.stringify({ displayName, adminNotes }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to approve account request");
      return data;
    },
    onSuccess: (data) => {
      toast({
        title: "Account Opening Approved",
        description: `${data.account?.accountType || "Account"} (${data.account?.accountNumber || "opened"}) is now active.`,
      });
      setApproveAccountReqDialog(null);
      setApproveAccountReqForm({ displayName: "", adminNotes: "" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/account-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/stats"] });
      if (data.account?.userId) {
        queryClient.invalidateQueries({ queryKey: ["/api/admin/users", data.account.userId, "details"] });
      }
    },
    onError: (err: any) => {
      toast({ title: "Approval Failed", description: err.message, variant: "destructive" });
    },
  });

  const rejectAccountRequestMutation = useMutation({
    mutationFn: async ({ id, adminNotes }: { id: number; adminNotes?: string }) => {
      const res = await adminFetch(`/api/admin/account-requests/${id}/reject`, adminKey, {
        method: "POST",
        body: JSON.stringify({ adminNotes }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to reject account request");
      return data;
    },
    onSuccess: () => {
      toast({ title: "Account Request Declined" });
      setRejectAccountReqDialog(null);
      setRejectAccountReqNotes("");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/account-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/stats"] });
    },
    onError: (err: any) => {
      toast({ title: "Rejection Failed", description: err.message, variant: "destructive" });
    },
  });

  const [activationResult, setActivationResult] = useState<{
    clientRef: string;
    userName: string;
    activationUrl: string;
    expiresAt: string;
  } | null>(null);
  const [activationCopied, setActivationCopied] = useState(false);
  const [activationCopyError, setActivationCopyError] = useState(false);

  const approveAppMutation = useMutation({
    mutationFn: async ({ id, notes }: { id: number; notes?: string }) => {
      const response = await adminFetch(`/api/admin/applications/${id}/approve`, adminKey, {
        method: "POST",
        body: JSON.stringify({ notes }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message || "Failed to approve application");
      return data;
    },
    onSuccess: (data) => {
      setActivationResult({
        clientRef: data.clientRef,
        userName: data.userName,
        activationUrl: new URL(data.activationPath, window.location.origin).toString(),
        expiresAt: data.activationExpiresAt,
      });
      setActivationCopied(false);
      setActivationCopyError(false);
      toast({ title: "Application approved", description: "The Client ID and one-time setup link are ready." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/applications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/stats"] });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message || "Failed to approve", variant: "destructive" }),
  });

  const rejectAppMutation = useMutation({
    mutationFn: ({ id, notes }: { id: number; notes?: string }) =>
      adminFetch(`/api/admin/applications/${id}/reject`, adminKey, {
        method: "POST",
        body: JSON.stringify({ notes }),
      }).then(r => r.json()),
    onSuccess: () => {
      toast({ title: "Application Rejected", description: "Applicant notified." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/applications"] });
    },
    onError: () => toast({ title: "Error", description: "Failed to reject application", variant: "destructive" }),
  });

  const directoryResetMutation = useMutation({
    mutationFn: async (userId: number) => {
      const res = await adminFetch(`/api/admin/users/${userId}/password-reset-link`, adminKey, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to generate password reset link");
      return data;
    },
    onSuccess: (data) => {
      setDirectoryResetResult({
        userId: data.userId,
        userName: data.userName,
        email: data.email,
        clientRef: data.clientRef ?? null,
        resetUrl: new URL(data.resetPath, window.location.origin).toString(),
        expiresAt: data.expiresAt,
      });
      setDirectoryResetCopied(false);
      setDirectoryResetCopyFailed(false);
      toast({
        title: "Password Reset Link Generated",
        description: `One-time reset link ready for ${data.userName} (${data.clientRef || "Client"}).`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users", data.userId, "details"] });
    },
    onError: (err: any) => {
      toast({ title: "Reset Link Failed", description: err.message, variant: "destructive" });
    },
  });

  const restrictUserMutation = useMutation({
    mutationFn: ({ id, restricted, message }: { id: number; restricted: boolean; message?: string }) =>
      adminFetch(`/api/admin/users/${id}/restrict`, adminKey, {
        method: "POST",
        body: JSON.stringify({ restricted, message }),
      }).then(r => r.json()),
    onSuccess: (_, vars) => {
      toast({
        title: vars.restricted ? "Access Restricted" : "Access Restored",
        description: vars.restricted ? "User can no longer sign in." : "User can now sign in again.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users", vars.id, "details"] });
    },
    onError: () => toast({ title: "Error", description: "Failed to update restriction.", variant: "destructive" }),
  });

  const [restrictDialog, setRestrictDialog] = useState<{ user: any } | null>(null);
  const [restrictMsg, setRestrictMsg] = useState("");
  const [freezeDialog, setFreezeDialog] = useState<{ user: any } | null>(null);
  const [freezeReason, setFreezeReason] = useState("");
  const [currencyClient, setCurrencyClient] = useState<any | null>(null);
  const [debtNoticeClient, setDebtNoticeClient] = useState<any | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: "user" | "application" | "account-request" | "inst-transfer" | "payee" | "wire" | "staff";
    id: number;
    title: string;
    description: string;
    isCompletedTxn?: boolean;
  } | null>(null);
  const [reverseWireBalance, setReverseWireBalance] = useState(true);

  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [selectedAppIds, setSelectedAppIds] = useState<number[]>([]);
  const [selectedAccountReqIds, setSelectedAccountReqIds] = useState<number[]>([]);
  const [selectedInstIds, setSelectedInstIds] = useState<number[]>([]);
  const [selectedPayeeIds, setSelectedPayeeIds] = useState<number[]>([]);
  const [selectedWireIds, setSelectedWireIds] = useState<number[]>([]);
  const [bulkConfirm, setBulkConfirm] = useState<{
    kind: "user" | "application" | "account_request" | "institutional_transfer" | "payee" | "transaction";
    ids: number[];
    label: string;
    showReverseBalance?: boolean;
  } | null>(null);
  const [bulkReverseBalance, setBulkReverseBalance] = useState(true);

  const deleteRecordMutation = useMutation({
    mutationFn: async (target: NonNullable<typeof deleteTarget>) => {
      const path =
        target.kind === "user"
          ? `/api/admin/users/${target.id}`
          : target.kind === "application"
            ? `/api/admin/applications/${target.id}`
            : target.kind === "account-request"
              ? `/api/admin/account-requests/${target.id}`
              : target.kind === "inst-transfer"
                ? `/api/admin/institutional-transfers/${target.id}`
                : target.kind === "payee"
                  ? `/api/admin/payees/${target.id}`
                  : target.kind === "wire"
                    ? `/api/admin/transactions/${target.id}?reverseBalance=${target.isCompletedTxn && reverseWireBalance ? "true" : "false"}`
                    : `/api/admin/staff/${target.id}`;
      const res = await adminFetch(path, adminKey, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || `Failed to delete record (HTTP ${res.status})`);
      return data;
    },
    onSuccess: (data, target) => {
      if (target.kind === "user") {
        setSelectedUserIds((prev) => prev.filter((id) => id !== target.id));
        if (selectedClientId === target.id) setSelectedClientId(null);
      } else if (target.kind === "application") {
        setSelectedAppIds((prev) => prev.filter((id) => id !== target.id));
      } else if (target.kind === "account-request") {
        setSelectedAccountReqIds((prev) => prev.filter((id) => id !== target.id));
      } else if (target.kind === "inst-transfer") {
        setSelectedInstIds((prev) => prev.filter((id) => id !== target.id));
      } else if (target.kind === "payee") {
        setSelectedPayeeIds((prev) => prev.filter((id) => id !== target.id));
      } else if (target.kind === "wire") {
        setSelectedWireIds((prev) => prev.filter((id) => id !== target.id));
      }
      setDeleteTarget(null);
      invalidateAllAdminQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wire-transfers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/auth/status"] });
      notifyAdminDeleteSuccess({
        toast,
        title: "Record Deleted",
        description: data?.message || "Database record removed.",
        adminKey,
        undoId: data?.undoId,
        qc: queryClient,
      });
    },
    onError: (err: any) => toast({ title: "Delete Failed", description: err.message, variant: "destructive" }),
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (target: NonNullable<typeof bulkConfirm>) => {
      const res = await adminFetch("/api/admin/bulk-delete", adminKey, {
        method: "POST",
        body: JSON.stringify({
          kind: target.kind,
          ids: target.ids,
          reverseBalance: target.showReverseBalance ? bulkReverseBalance : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || `Bulk delete failed (HTTP ${res.status})`);
      return data;
    },
    onSuccess: (data, target) => {
      if (target.kind === "user") {
        setSelectedUserIds((prev) => prev.filter((id) => !target.ids.includes(id)));
        if (selectedClientId && target.ids.includes(selectedClientId)) setSelectedClientId(null);
      } else if (target.kind === "application") {
        setSelectedAppIds((prev) => prev.filter((id) => !target.ids.includes(id)));
      } else if (target.kind === "account_request") {
        setSelectedAccountReqIds((prev) => prev.filter((id) => !target.ids.includes(id)));
      } else if (target.kind === "institutional_transfer") {
        setSelectedInstIds((prev) => prev.filter((id) => !target.ids.includes(id)));
      } else if (target.kind === "payee") {
        setSelectedPayeeIds((prev) => prev.filter((id) => !target.ids.includes(id)));
      } else if (target.kind === "transaction") {
        setSelectedWireIds((prev) => prev.filter((id) => !target.ids.includes(id)));
      }
      setBulkConfirm(null);
      invalidateAllAdminQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wire-transfers"] });
      notifyAdminDeleteSuccess({
        toast,
        title: `Deleted ${data?.deletedCount ?? target.ids.length} ${target.label}`,
        description: data?.message || "Selected records archived and removed.",
        adminKey,
        undoId: data?.undoId,
        qc: queryClient,
      });
    },
    onError: (err: any) => toast({ title: "Bulk Delete Failed", description: err.message, variant: "destructive" }),
  });

  const freezeUserMutation = useMutation({
    mutationFn: ({ id, frozen, reason }: { id: number; frozen: boolean; reason?: string }) =>
      adminFetch(`/api/admin/users/${id}/freeze`, adminKey, {
        method: "POST",
        body: JSON.stringify({ frozen, reason }),
      }).then(r => r.json()),
    onSuccess: (_, vars) => {
      toast({
        title: vars.frozen ? "Account Frozen" : "Account Unfrozen",
        description: vars.frozen
          ? "All sessions terminated. Client cannot log in."
          : "Account has been restored to normal access.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users", vars.id, "details"] });
      setFreezeDialog(null);
      setFreezeReason("");
    },
    onError: () => toast({ title: "Error", description: "Failed to update account freeze status.", variant: "destructive" }),
  });

  const pendingAppsCount = useMemo(
    () => (Array.isArray(allApplications) ? allApplications.filter((a: any) => a.status === "pending").length : 0),
    [allApplications],
  );
  const pendingAccountReqCount = useMemo(
    () => (Array.isArray(accountRequests) ? accountRequests.filter((r: any) => r.status === "pending").length : 0),
    [accountRequests],
  );
  const pendingTxCount = (stats?.pendingCount ?? 0) + (stats?.pendingSecondAdminCount ?? 0);
  const pendingInstCount = useMemo(
    () => (Array.isArray(instTransfers) ? instTransfers.filter((t: any) => t.status === "pending").length : 0),
    [instTransfers],
  );
  const pendingPayeeCount = useMemo(
    () => (Array.isArray(allPayees) ? allPayees.filter((p: any) => p.status === "pending_approval").length : 0),
    [allPayees],
  );
  const pendingKycCount = useMemo(
    () =>
      Array.isArray(kycQueue)
        ? kycQueue.filter((item: any) => item.status === "pending_review" || item.status === "action_required").length
        : 0,
    [kycQueue],
  );

  const filteredUsers = useMemo(() => {
    const list = Array.isArray(allUsers) ? allUsers : [];
    const q = clientSearch.trim().toLowerCase();
    return list.filter((u: any) => {
      if (clientStatusFilter === "active" && (u.accountFrozen || u.loginRestricted)) return false;
      if (clientStatusFilter === "frozen" && !u.accountFrozen) return false;
      if (clientStatusFilter === "restricted" && (!u.loginRestricted || u.accountFrozen)) return false;
      if (clientStatusFilter === "debt" && !u.debtClearanceRequired) return false;
      if (
        clientStatusFilter === "pending_activation" &&
        u.initialDepositStatus !== "required" &&
        u.initialDepositStatus !== "pending_review"
      ) {
        return false;
      }
      if (clientStatusFilter === "no_2fa" && u.mfaEnabled) return false;
      if (!q) return true;
      return (
        String(u.name || "").toLowerCase().includes(q) ||
        String(u.email || "").toLowerCase().includes(q) ||
        String(u.clientRef || "").toLowerCase().includes(q) ||
        String(u.phoneNumber || "").toLowerCase().includes(q) ||
        String(u.id) === q
      );
    });
  }, [allUsers, clientSearch, clientStatusFilter]);

  useEffect(() => {
    const valid = new Set(filteredUsers.map((u: any) => u.id));
    setSelectedUserIds((prev) => prev.filter((id) => valid.has(id)));
  }, [filteredUsers]);

  useEffect(() => {
    const valid = new Set((Array.isArray(allApplications) ? allApplications : []).map((a: any) => a.id));
    setSelectedAppIds((prev) => prev.filter((id) => valid.has(id)));
  }, [allApplications]);

  useEffect(() => {
    const valid = new Set((Array.isArray(accountRequests) ? accountRequests : []).map((r: any) => r.id));
    setSelectedAccountReqIds((prev) => prev.filter((id) => valid.has(id)));
  }, [accountRequests]);

  useEffect(() => {
    const valid = new Set((Array.isArray(instTransfers) ? instTransfers : []).map((t: any) => t.id));
    setSelectedInstIds((prev) => prev.filter((id) => valid.has(id)));
  }, [instTransfers]);

  useEffect(() => {
    const valid = new Set((Array.isArray(allPayees) ? allPayees : []).map((p: any) => p.id));
    setSelectedPayeeIds((prev) => prev.filter((id) => valid.has(id)));
  }, [allPayees]);

  useEffect(() => {
    const valid = new Set((Array.isArray(wireTransfers) ? wireTransfers : []).map((w: any) => w.id));
    setSelectedWireIds((prev) => prev.filter((id) => valid.has(id)));
  }, [wireTransfers]);

  const selectedClientSummary = useMemo(
    () => (Array.isArray(allUsers) ? allUsers.find((u: any) => u.id === selectedClientId) : null),
    [allUsers, selectedClientId],
  );

  const openClientProfile = (userId: number) => {
    setSelectedClientId(userId);
    setActiveSection("users");
    setMobileNavOpen(false);
  };

  const navigateSection = (sec: AdminSection) => {
    setActiveSection(sec);
    setSelectedClientId(null);
    setMobileNavOpen(false);
  };

  const navGroups: Array<{
    title: string;
    items: Array<{
      id: AdminSection;
      label: string;
      icon: any;
      badge?: number;
      testId?: string;
      accent?: "emerald" | "sky" | "amber" | "rose" | "indigo";
    }>;
  }> = [
    {
      title: "Operations & Triage",
      items: [
        { id: "overview", label: "Overview", icon: LayoutDashboard, accent: "emerald" },
        {
          id: "notifications",
          label: "Alerts & Live Chat",
          icon: Mail,
          badge: adminChatUnread > 0 ? adminChatUnread : undefined,
          testId: "tab-admin-notifications",
          accent: "sky",
        },
      ],
    },
    {
      title: "Clients & Onboarding",
      items: [
        {
          id: "users",
          label: "Client Directory",
          icon: Users,
          badge: Array.isArray(allUsers) ? allUsers.length : 0,
          accent: "emerald",
        },
        {
          id: "kyc",
          label: "KYC Verification",
          icon: FileCheck2,
          badge: pendingKycCount > 0 ? pendingKycCount : undefined,
          testId: "tab-admin-kyc",
          accent: "amber",
        },
        {
          id: "applications",
          label: "Applications",
          icon: FileText,
          badge: pendingAppsCount > 0 ? pendingAppsCount : undefined,
          accent: "sky",
        },
        {
          id: "account-requests",
          label: "Account Requests",
          icon: FolderPlus,
          badge: pendingAccountReqCount > 0 ? pendingAccountReqCount : undefined,
          testId: "tab-admin-account-requests",
          accent: "emerald",
        },
      ],
    },
    {
      title: "Treasury, Custody & Billing",
      items: [
        {
          id: "transactions",
          label: "Transactions & Ledger",
          icon: ArrowLeftRight,
          badge: pendingTxCount > 0 ? pendingTxCount : undefined,
          testId: "tab-admin-transactions",
          accent: "amber",
        },
        {
          id: "inst-transfers",
          label: "Institutional Transfers",
          icon: Building2,
          badge: pendingInstCount > 0 ? pendingInstCount : undefined,
          accent: "sky",
        },
        {
          id: "wire",
          label: "Wire & Beneficiaries",
          icon: Wallet,
          badge: pendingPayeeCount > 0 ? pendingPayeeCount : undefined,
          accent: "amber",
        },
        {
          id: "holdings-cards",
          label: "Holdings & Cards",
          icon: CreditCard,
          testId: "tab-admin-holdings-cards",
          accent: "indigo",
        },
        {
          id: "fixed-terms",
          label: "Fixed Terms (7M+)",
          icon: Landmark,
          badge: pendingFixedTermExitCount > 0 ? pendingFixedTermExitCount : undefined,
          testId: "tab-admin-fixed-terms",
          accent: "emerald",
        },
        {
          id: "early-release",
          label: "Early Release Controls",
          icon: Unlock,
          badge: pendingFixedTermExitCount > 0 ? pendingFixedTermExitCount : undefined,
          testId: "tab-admin-early-release",
          accent: "amber",
        },
        { id: "fees", label: "Service & Mgmt Fees", icon: DollarSign, accent: "amber" },
        { id: "historical-balances", label: "Historical Balances", icon: History, accent: "sky" },
      ],
    },
    {
      title: "Security & Platform",
      items: [
        { id: "operations", label: "Operations & Vault Hub", icon: ShieldCheck, testId: "tab-admin-operations", accent: "sky" },
        { id: "security", label: "Security, Recovery & Audit", icon: LifeBuoy, accent: "rose" },
        { id: "platform", label: "Platform & UI Controls", icon: Sliders, testId: "tab-admin-platform", accent: "indigo" },
        { id: "admin-settings", label: "Admin Settings", icon: Settings, testId: "tab-admin-settings", accent: "emerald" },
      ],
    },
  ];

  const sectionLabels: Record<AdminSection, string> = {
    overview: "Operations Command Center",
    users: "Client Directory",
    kyc: "Self-Hosted KYC & Identity Verification",
    applications: "Account Applications",
    "account-requests": "Client Account Opening Requests",
    transactions: "Transactions & Dual-Control Postings",
    "inst-transfers": "Institutional Transfers",
    wire: "Wire Disbursements & Beneficiaries",
    "holdings-cards": "Holdings & Cards Control",
    "fixed-terms": "Fixed-Term & Locked Investments (7M–30Y+)",
    "early-release": "Early Release Controls, Exit Penalties & Queue",
    fees: "Service & Management Fees",
    "historical-balances": "Historical Balances",
    operations: "Compliance, Automation & Fulfillment Hub",
    security: "Security, Compliance Audit & 2FA Recovery",
    notifications: "Alerts, Live Client Chat & Notifications",
    platform: "Platform & Client UI Controls",
    "admin-settings": "Administrator Settings & Themes",
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col justify-between">
      <div className="space-y-5">
        <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#1E293B]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white truncate">Veritas Wealth</p>
              <p className="text-[11px] text-[#C6A15B] font-medium truncate">Control Plane</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden text-slate-400 hover:text-white p-1"
            aria-label="Close navigation menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="space-y-5 px-2" aria-label="Admin sections">
          {navGroups.map(group => (
            <div key={group.title} className="space-y-1">
              <p className="px-3 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                {group.title}
              </p>
              <div className="space-y-0.5">
                {group.items.map(item => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  const iconColor = active
                    ? "text-emerald-400"
                    : item.accent === "amber"
                      ? "text-amber-300"
                      : item.accent === "sky"
                        ? "text-sky-300"
                        : item.accent === "rose"
                          ? "text-rose-300"
                          : item.accent === "indigo"
                            ? "text-indigo-300"
                            : "text-emerald-300";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateSection(item.id)}
                      data-testid={item.testId}
                      className={`w-full flex items-center justify-between gap-2 rounded-md px-3 py-2.5 lg:py-2 min-h-[42px] lg:min-h-0 text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? "bg-emerald-500/10 text-white border border-emerald-500/30"
                          : "text-slate-300 hover:bg-[#0E1623] hover:text-white border border-transparent"
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge !== undefined && (
                        <span
                          className={`font-mono text-[11px] tabular-nums px-1.5 py-0.5 rounded ${
                            active
                              ? "bg-emerald-500/20 text-emerald-300"
                              : item.accent === "amber"
                                ? "bg-amber-500/20 text-amber-200 border border-amber-500/30"
                                : item.accent === "sky"
                                  ? "bg-sky-500/20 text-sky-200 border border-sky-500/30"
                                  : "bg-[#0E1623] text-slate-200 border border-[#1E293B]"
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      <div className="border-t border-[#1E293B] p-3 space-y-2.5">
        <div className="lg:hidden rounded-md border border-[#1E293B] bg-[#0E1623] p-2.5 space-y-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-medium uppercase tracking-wider">Theme</span>
            <span className="text-emerald-300 font-medium">{ADMIN_THEMES[preferences.theme].name}</span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {ADMIN_THEME_IDS.map((tid) => {
              const def = ADMIN_THEMES[tid];
              const active = preferences.theme === tid;
              return (
                <button
                  key={tid}
                  type="button"
                  onClick={() => {
                    const next = { ...preferences, theme: tid };
                    onUpdatePreferences(next);
                    if (currentStaff) {
                      void adminFetch("/api/admin/me/preferences", adminKey, {
                        method: "PATCH",
                        body: JSON.stringify({ theme: tid }),
                      });
                    }
                  }}
                  className={`flex items-center justify-center gap-1 rounded px-1.5 py-1.5 text-[11px] font-medium border transition-colors ${
                    active ? "border-emerald-500 bg-emerald-600 text-white" : "border-[#1E293B] bg-[#080D15] text-slate-300"
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full border border-white/40 shrink-0"
                    style={{ backgroundColor: def.swatches.primary }}
                  />
                  <span>{tid === "classical" ? "Classic" : tid === "emerald" ? "Emerald" : "Obsidian"}</span>
                </button>
              );
            })}
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigateSection("admin-settings")}
          className="w-full text-left rounded-md border border-[#1E293B] bg-[#0E1623] px-3 py-2 text-xs hover:opacity-90 transition-opacity flex items-center justify-between gap-2"
          title="Open personal administrator settings & themes"
        >
          {currentStaff ? (
            <div className="min-w-0">
              <p className="font-medium text-white truncate">{currentStaff.displayName}</p>
              <p className="font-mono text-[11px] text-emerald-400 truncate">
                @{currentStaff.username} · {STAFF_ROLE_LABELS[currentStaff.role ?? "super_admin"].label}
              </p>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-amber-300 min-w-0">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Shared Key Mode</span>
            </div>
          )}
          <Settings className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        </button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setStaffDialogOpen(true);
            refetchStaff();
          }}
          className="w-full justify-start border-[#1E293B] bg-[#080D15] text-slate-200 hover:bg-[#0E1623] text-xs h-9 lg:h-8 whitespace-nowrap"
          data-testid="button-manage-staff"
        >
          <UserPlus className="w-3.5 h-3.5 mr-2 shrink-0 text-emerald-400" />
          Staff Access ({Array.isArray(staffList) ? staffList.filter((s: any) => s.active).length : 0})
        </Button>
      </div>
    </div>
  );

  return (
    <div
      className="admin-themed min-h-screen bg-[#080D15] text-slate-100 flex overflow-x-clip"
      data-admin-theme={preferences.theme}
      data-admin-font-size={preferences.fontSize}
      data-admin-selector-style={preferences.selectorStyle}
      data-admin-compact={preferences.compactTables ? "true" : "false"}
    >
      {/* Desktop Left Sidebar */}
      <aside
        data-admin-sidebar="true"
        className="hidden lg:block w-64 shrink-0 border-r border-[#1E293B] bg-[#080D15] sticky top-0 h-screen overflow-y-auto p-3"
      >
        {renderSidebarContent()}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/75" onClick={() => setMobileNavOpen(false)} />
          <aside
            data-admin-sidebar="true"
            className="relative z-10 w-72 max-w-[85vw] bg-[#080D15] border-r border-[#1E293B] h-full overflow-y-auto p-3"
          >
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col" data-admin-main="true">
        {/* Mobile Compact Sticky Top Bar + Scrollable Quick Jump; Desktop 3-Zone Sticky Header */}
        <header className="lg:sticky lg:top-0 lg:z-20 lg:border-b lg:border-[#1E293B] lg:bg-[#0E1623]/95 lg:backdrop-blur lg:px-7 lg:py-3 lg:flex lg:items-center lg:justify-between lg:gap-3">
          <div className="sticky top-0 z-20 border-b border-[#1E293B] bg-[#0E1623]/95 backdrop-blur px-3 py-2 flex items-center justify-between gap-2 min-h-[52px] lg:contents">
            {/* Left: Mobile drawer + Breadcrumb */}
            <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 lg:flex-initial lg:order-1">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="lg:hidden rounded-md border border-[#1E293B] h-9 w-9 flex items-center justify-center text-slate-300 hover:text-white hover:bg-slate-800 shrink-0"
                aria-label="Open navigation menu"
              >
                <Menu className="h-4 w-4" />
              </button>
              <div className="flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm min-w-0">
                <button
                  type="button"
                  onClick={() => navigateSection("overview")}
                  className="text-slate-400 hover:text-white transition-colors hidden sm:inline whitespace-nowrap"
                >
                  Admin
                </button>
                <span className="text-slate-600 hidden sm:inline">/</span>
                <button
                  type="button"
                  onClick={() => {
                    if (activeSection === "users" && selectedClientId !== null) {
                      setSelectedClientId(null);
                    }
                  }}
                  className={`font-semibold truncate ${
                    activeSection === "users" && selectedClientId !== null
                      ? "text-slate-300 hover:text-white"
                      : "text-white"
                  }`}
                >
                  {sectionLabels[activeSection]}
                </button>
                {activeSection === "users" && selectedClientId !== null && (
                  <>
                    <span className="text-slate-600 shrink-0">/</span>
                    <span className="text-emerald-300 font-medium truncate">
                      {selectedClientSummary
                        ? `${selectedClientSummary.name}${selectedClientSummary.clientRef ? ` (${selectedClientSummary.clientRef})` : ""}`
                        : `Client #${selectedClientId}`}
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Right: Quick Theme Switch + Platform posture + Settings + Refresh + Sign Out */}
            <div className="flex items-center gap-1 sm:gap-2 shrink-0 lg:order-3">
              <div
                className="hidden sm:inline-flex items-center gap-0.5 rounded-md border border-[#1E293B] bg-[#080D15] p-0.5"
                role="group"
                aria-label="Admin console theme"
                data-testid="admin-theme-switcher"
              >
                <Palette className="w-3.5 h-3.5 text-slate-400 mx-1.5 shrink-0" />
                {ADMIN_THEME_IDS.map((tid) => {
                  const def = ADMIN_THEMES[tid];
                  const active = preferences.theme === tid;
                  return (
                    <button
                      key={tid}
                      type="button"
                      data-testid={`button-header-theme-${tid}`}
                      onClick={() => {
                        const next = { ...preferences, theme: tid };
                        onUpdatePreferences(next);
                        if (currentStaff) {
                          void adminFetch("/api/admin/me/preferences", adminKey, {
                            method: "PATCH",
                            body: JSON.stringify({ theme: tid }),
                          });
                        }
                      }}
                      title={`${def.name} (${def.subtitle})`}
                      className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                        active ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full border border-white/40 shrink-0"
                        style={{ backgroundColor: def.swatches.primary }}
                      />
                      <span className="hidden md:inline">
                        {tid === "classical" ? "Classical" : tid === "emerald" ? "Emerald" : "Obsidian"}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="hidden xl:flex items-center gap-1.5">
                <select
                  value={preferences.fontSize}
                  onChange={(e) => {
                    const fontSize = e.target.value as AdminFontSize;
                    onUpdatePreferences({ ...preferences, fontSize });
                    if (currentStaff) {
                      void adminFetch("/api/admin/me/preferences", adminKey, {
                        method: "PATCH",
                        body: JSON.stringify({ fontSize }),
                      });
                    }
                  }}
                  aria-label="Admin console font size"
                  data-testid="select-header-admin-fontsize"
                  className="h-8 rounded-md border border-[#1E293B] bg-[#080D15] px-2 text-[11px] text-slate-200 focus:outline-none"
                  title="Admin console font size"
                >
                  {ADMIN_FONT_SIZES.map((sz) => (
                    <option key={sz} value={sz}>
                      Text: {sz.charAt(0).toUpperCase() + sz.slice(1)}
                    </option>
                  ))}
                </select>
                <select
                  value={preferences.selectorStyle}
                  onChange={(e) => {
                    const selectorStyle = e.target.value as AdminSelectorStyle;
                    onUpdatePreferences({ ...preferences, selectorStyle });
                    if (currentStaff) {
                      void adminFetch("/api/admin/me/preferences", adminKey, {
                        method: "PATCH",
                        body: JSON.stringify({ selectorStyle }),
                      });
                    }
                  }}
                  aria-label="Admin selector density"
                  data-testid="select-header-admin-selector"
                  className="h-8 rounded-md border border-[#1E293B] bg-[#080D15] px-2 text-[11px] text-slate-200 focus:outline-none"
                  title="Selector & input density"
                >
                  {ADMIN_SELECTOR_STYLES.map((st) => (
                    <option key={st} value={st}>
                      Controls: {st.charAt(0).toUpperCase() + st.slice(1)}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setArchiveModalOpen(true)}
                data-testid="button-open-deleted-archive"
                title="Restore recently deleted records"
                className="h-9 sm:h-8 px-2 sm:px-2.5 text-xs border-[#1E293B] bg-[#080D15] text-slate-200 hover:border-emerald-500/40 whitespace-nowrap shrink-0"
              >
                <ArchiveRestore className="w-3.5 h-3.5 md:mr-1.5 text-emerald-400" />
                <span className="hidden md:inline">Restore Archive</span>
              </Button>
              <button
                type="button"
                onClick={() => navigateSection("platform")}
                className="hidden xl:flex items-center gap-2 rounded-md border border-[#1E293B] bg-[#080D15] px-2.5 h-8 text-xs text-slate-300 hover:border-emerald-500/40 transition-colors"
                title="Open Platform & Client UI Controls"
              >
                <StatusLabel tone={platformSettings.maintenanceMode ? "red" : "emerald"}>
                  {platformSettings.maintenanceMode ? "Maintenance On" : "Portal Live"}
                </StatusLabel>
              </button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigateSection("admin-settings")}
                data-testid="button-admin-settings-shortcut"
                title="Admin Settings & Themes"
                className={`h-9 sm:h-8 px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0 ${
                  activeSection === "admin-settings"
                    ? "text-emerald-400 bg-emerald-500/10"
                    : "text-slate-400 hover:text-white hover:bg-slate-800"
                }`}
              >
                <Settings className="w-3.5 h-3.5 sm:mr-1.5" />
                <span className="hidden sm:inline">Settings</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={isRefreshing}
                onClick={() => void handleRefreshAll()}
                data-testid="button-admin-refresh"
                title={isRefreshing ? "Refreshing…" : "Refresh"}
                className="text-slate-400 hover:text-white hover:bg-slate-800 h-9 sm:h-8 px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 sm:mr-1.5 ${isRefreshing ? "animate-spin text-emerald-400" : ""}`} />
                <span className="hidden sm:inline">{isRefreshing ? "Refreshing…" : "Refresh"}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleSignOut}
                title="Sign Out"
                className="text-slate-400 hover:text-white hover:bg-slate-800 h-9 sm:h-8 px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0"
                data-testid="button-admin-logout"
              >
                <LogOut className="w-3.5 h-3.5 sm:mr-1.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </Button>
            </div>
          </div>

          {/* Center / Mobile Quick Jump Sub-bar */}
          <div className="px-3 py-2 border-b border-[#1E293B] bg-[#0B121D] lg:contents">
            <div className="flex items-center gap-2 w-full lg:flex-1 lg:max-w-xs lg:min-w-[200px] lg:order-2">
              <label htmlFor="quick-client-jump" className="sr-only">
                Jump directly to client control center
              </label>
              <select
                id="quick-client-jump"
                data-testid="select-quick-client-jump"
                value={selectedClientId ? String(selectedClientId) : ""}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (val > 0) openClientProfile(val);
                }}
                className="w-full h-9 lg:h-8 rounded-md border border-[#1E293B] bg-[#080D15] px-2.5 text-xs text-slate-200 focus:outline-none focus:border-emerald-500/60"
              >
                <option value="">Quick jump to client…</option>
                {(Array.isArray(allUsers) ? allUsers : []).map((u: any) => (
                  <option key={u.id} value={u.id}>
                    {u.name} {u.clientRef ? `(${u.clientRef})` : `#${u.id}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </header>

        {/* Main Workspace Container */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-3 sm:px-7 py-4 sm:py-6 space-y-4 sm:space-y-6">
          {legacyKeyMode && !currentStaff && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
              <span>
                You signed in with the shared Admin Key. To create, approve, or reverse money movements, add a staff administrator under <strong>Staff Access</strong> and sign in with your personal staff credentials.
              </span>
            </div>
          )}

          {/* Shared Modals for Client Operations */}
          <DebtRestrictionPanel user={debtNoticeClient} adminKey={adminKey} onClose={() => setDebtNoticeClient(null)} />
          <ClientCurrencyPanel
            user={currencyClient}
            adminKey={adminKey}
            open={!!currencyClient}
            onOpenChange={open => { if (!open) setCurrencyClient(null); }}
          />

          {/* Create New Client Directly Dialog */}
          <ShadDialog open={createClientDialogOpen} onOpenChange={setCreateClientDialogOpen}>
            <ShadDialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-lg max-h-[90vh] overflow-y-auto">
              <ShadDialogHeader>
                <ShadDialogTitle className="flex items-center gap-2 text-white">
                  <UserPlus className="w-4 h-4 text-emerald-400" />
                  Create Client Profile &amp; Primary Account
                </ShadDialogTitle>
              </ShadDialogHeader>
              <div className="space-y-3.5 py-2 text-xs">
                {(() => {
                  const nameCheck = createClientForm.name.trim()
                    ? validatePersonName(createClientForm.name, { requireFullName: true, label: "Full name" })
                    : null;
                  const emailCheck = createClientForm.email.trim()
                    ? validateStrictEmail(createClientForm.email)
                    : null;
                  const phoneCheck = createClientForm.phoneNumber.trim()
                    ? validatePhoneForCountry(createClientForm.phoneNumber, createClientForm.country)
                    : null;
                  return (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="create-client-name" className="text-slate-300 block mb-1">Full Name *</label>
                    <Input
                      id="create-client-name"
                      data-testid="input-create-client-name"
                      value={createClientForm.name}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, name: e.target.value }))}
                      placeholder="e.g. Claire Beaumont"
                      className="bg-[#080D15] border-[#1E293B] text-white"
                    />
                    {nameCheck && !nameCheck.valid && <p className="text-[11px] text-rose-400 mt-1">{nameCheck.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="create-client-email" className="text-slate-300 block mb-1">Email Address *</label>
                    <Input
                      id="create-client-email"
                      data-testid="input-create-client-email"
                      type="email"
                      value={createClientForm.email}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, email: e.target.value }))}
                      placeholder="claire@example.com"
                      className="bg-[#080D15] border-[#1E293B] text-white"
                    />
                    {emailCheck && !emailCheck.valid && <p className="text-[11px] text-rose-400 mt-1">{emailCheck.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="create-client-country" className="text-slate-300 block mb-1">Country of Residence</label>
                    <select
                      id="create-client-country"
                      value={createClientForm.country}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, country: e.target.value }))}
                      className="w-full h-9 rounded-md border border-[#1E293B] bg-[#080D15] px-2.5 text-xs text-white"
                      data-testid="select-create-client-country"
                    >
                      {DESTINATION_COUNTRIES.map((iso) => (
                        <option key={iso} value={iso}>
                          {destinationCountryName(iso)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="create-client-phone" className="text-slate-300 block mb-1">Phone Number</label>
                    <Input
                      id="create-client-phone"
                      value={createClientForm.phoneNumber}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, phoneNumber: e.target.value }))}
                      placeholder={formatPhoneHint(createClientForm.country)}
                      className="bg-[#080D15] border-[#1E293B] text-white"
                    />
                    {phoneCheck && !phoneCheck.valid ? (
                      <p className="text-[11px] text-rose-400 mt-1">{phoneCheck.message}</p>
                    ) : (
                      <p className="text-[11px] text-slate-400 mt-1">{formatPhoneHint(createClientForm.country)}</p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="create-client-currency" className="text-slate-300 block mb-1">Display Currency</label>
                    <select
                      id="create-client-currency"
                      value={createClientForm.displayCurrency}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, displayCurrency: e.target.value }))}
                      className="w-full h-9 rounded-md border border-[#1E293B] bg-[#080D15] px-2.5 text-xs text-white"
                    >
                      {BALANCE_CURRENCIES.map(cur => (
                        <option key={cur} value={cur}>{cur}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="create-client-acct-type" className="text-slate-300 block mb-1">Primary Account Type</label>
                    <select
                      id="create-client-acct-type"
                      value={createClientForm.accountType}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, accountType: e.target.value }))}
                      className="w-full h-9 rounded-md border border-[#1E293B] bg-[#080D15] px-2.5 text-xs text-white"
                    >
                      {ACCOUNT_TYPE_OPTIONS.map(t => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="create-client-acct-label" className="text-slate-300 block mb-1">Account Label (optional)</label>
                    <Input
                      id="create-client-acct-label"
                      value={createClientForm.accountDisplayName}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, accountDisplayName: e.target.value }))}
                      placeholder="e.g. Private Custody"
                      className="bg-[#080D15] border-[#1E293B] text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="create-client-deposit-status" className="text-slate-300 block mb-1">Initial Deposit Status</label>
                    <select
                      id="create-client-deposit-status"
                      value={createClientForm.initialDepositStatus}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, initialDepositStatus: e.target.value as any }))}
                      className="w-full h-9 rounded-md border border-[#1E293B] bg-[#080D15] px-2.5 text-xs text-white"
                    >
                      <option value="completed">Completed (Full Access)</option>
                      <option value="pending_review">Pending Review</option>
                      <option value="required">Deposit Required</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="create-client-deposit-tier" className="text-slate-300 block mb-1">Initial Deposit Note (optional)</label>
                    <Input
                      id="create-client-deposit-tier"
                      value={createClientForm.selectedInitialDeposit}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, selectedInitialDeposit: e.target.value }))}
                      placeholder="e.g. $250,000 CAD"
                      className="bg-[#080D15] border-[#1E293B] text-white"
                    />
                  </div>
                </div>
                  );
                })()}

                <div className="rounded-lg border border-[#1E293B] bg-[#080D15] p-3 space-y-2">
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createClientForm.issueSetupLink}
                      onChange={(e) => setCreateClientForm(f => ({ ...f, issueSetupLink: e.target.checked }))}
                    />
                    <span>Issue a one-time onboarding activation link (recommended)</span>
                  </label>
                  {!createClientForm.issueSetupLink && (
                    <div>
                      <label htmlFor="create-client-password" className="text-slate-300 block mb-1">
                        Initial Password (min 12 chars)
                      </label>
                      <Input
                        id="create-client-password"
                        type="password"
                        value={createClientForm.password}
                        onChange={(e) => setCreateClientForm(f => ({ ...f, password: e.target.value }))}
                        placeholder="Minimum 12 characters"
                        className="bg-[#0E1623] border-[#1E293B] text-white"
                      />
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="create-client-advisor-notes" className="text-slate-300 block mb-1">Internal Advisor Notes</label>
                  <Textarea
                    id="create-client-advisor-notes"
                    value={createClientForm.advisorNotes}
                    onChange={(e) => setCreateClientForm(f => ({ ...f, advisorNotes: e.target.value }))}
                    placeholder="Optional compliance/onboarding remarks…"
                    className="bg-[#080D15] border-[#1E293B] text-white min-h-[70px] resize-none"
                  />
                </div>
              </div>
              <ShadDialogFooter>
                <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => setCreateClientDialogOpen(false)}>
                  Cancel
                </Button>
                <Button
                  data-testid="button-submit-create-client"
                  className="bg-emerald-600 hover:bg-emerald-500 text-white"
                  disabled={
                    createClientMutation.isPending ||
                    !validatePersonName(createClientForm.name, { requireFullName: true }).valid ||
                    !validateStrictEmail(createClientForm.email).valid ||
                    (Boolean(createClientForm.phoneNumber.trim()) &&
                      !validatePhoneForCountry(createClientForm.phoneNumber, createClientForm.country).valid) ||
                    (!createClientForm.issueSetupLink && createClientForm.password.length < 12)
                  }
                  onClick={() => createClientMutation.mutate()}
                >
                  {createClientMutation.isPending ? "Creating…" : "Create Client"}
                </Button>
              </ShadDialogFooter>
            </ShadDialogContent>
          </ShadDialog>

          {/* Freeze & Restrict Modals */}
          <ShadDialog open={!!freezeDialog} onOpenChange={(o) => { if (!o) { setFreezeDialog(null); setFreezeReason(""); } }}>
            <ShadDialogContent className="bg-[#0E1623] border-sky-500/35 text-white">
              <ShadDialogHeader>
                <ShadDialogTitle className="flex items-center gap-2">
                  <Snowflake className="w-4 h-4 text-sky-400" />
                  Freeze Account — {freezeDialog?.user?.name}
                </ShadDialogTitle>
              </ShadDialogHeader>
              <div className="space-y-3 py-2">
                <div className="bg-sky-500/10 border border-sky-500/25 rounded-lg px-3 py-2.5 text-xs text-sky-200">
                  Freezing this account terminates all active sessions and prevents the client from signing in. API access is blocked with a compliance hold notice.
                </div>
                <label htmlFor="admin-freeze-reason" className="text-xs font-medium text-slate-300 block">
                  Compliance freeze reason
                </label>
                <Textarea
                  id="admin-freeze-reason"
                  name="freezeReason"
                  value={freezeReason}
                  onChange={e => setFreezeReason(e.target.value)}
                  placeholder="e.g. Account suspended pending fraud investigation — Reference: FRD-2025-0142."
                  className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 min-h-[100px] resize-none"
                />
                <p className="text-slate-500 text-xs">Freeze reason is required and retained in client records.</p>
              </div>
              <ShadDialogFooter>
                <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => { setFreezeDialog(null); setFreezeReason(""); }}>
                  Cancel
                </Button>
                <Button
                  className="bg-sky-600 hover:bg-sky-500 text-white"
                  disabled={!freezeReason.trim() || freezeUserMutation.isPending}
                  onClick={() => freezeUserMutation.mutate({ id: freezeDialog!.user.id, frozen: true, reason: freezeReason.trim() })}
                >
                  <Snowflake className="w-3.5 h-3.5 mr-1.5" />
                  Freeze Account
                </Button>
              </ShadDialogFooter>
            </ShadDialogContent>
          </ShadDialog>

          <ShadDialog open={!!restrictDialog} onOpenChange={(o) => { if (!o) { setRestrictDialog(null); setRestrictMsg(""); } }}>
            <ShadDialogContent className="bg-[#0E1623] border-[#1E293B] text-white">
              <ShadDialogHeader>
                <ShadDialogTitle className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-rose-400" />
                  Restrict Login — {restrictDialog?.user?.name}
                </ShadDialogTitle>
              </ShadDialogHeader>
              <div className="space-y-3 py-2">
                <p className="text-slate-400 text-sm">
                  This client will be blocked from signing in. Optionally provide a notice displayed on sign-in attempts.
                </p>
                <label htmlFor="admin-restrict-message" className="text-xs font-medium text-slate-300 block">
                  Client-facing restriction message (optional)
                </label>
                <Textarea
                  id="admin-restrict-message"
                  name="restrictMessage"
                  value={restrictMsg}
                  onChange={e => setRestrictMsg(e.target.value)}
                  placeholder="e.g. Your account is temporarily restricted pending KYC review."
                  className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 min-h-[100px] resize-none"
                />
              </div>
              <ShadDialogFooter>
                <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => { setRestrictDialog(null); setRestrictMsg(""); }}>
                  Cancel
                </Button>
                <Button
                  className="bg-rose-600 hover:bg-rose-500 text-white"
                  disabled={restrictUserMutation.isPending}
                  onClick={() => {
                    restrictUserMutation.mutate(
                      { id: restrictDialog!.user.id, restricted: true, message: restrictMsg || undefined },
                      { onSuccess: () => { setRestrictDialog(null); setRestrictMsg(""); } },
                    );
                  }}
                >
                  <Lock className="w-3.5 h-3.5 mr-1.5" />
                  Restrict Access
                </Button>
              </ShadDialogFooter>
            </ShadDialogContent>
          </ShadDialog>

          {/* ── VIEW 1: OPERATIONS COMMAND CENTER OVERVIEW ── */}
          {activeSection === "overview" && (() => {
            const usersList = Array.isArray(allUsers) ? allUsers : [];
            const frozenClientsCount = usersList.filter((u: any) => Boolean(u.accountFrozen)).length;
            const restrictedClientsCount = usersList.filter((u: any) => Boolean(u.loginRestricted && !u.accountFrozen)).length;
            const debtHoldCount = usersList.filter((u: any) => Boolean(u.debtClearanceRequired)).length;
            const awaitingActivationCount = usersList.filter(
              (u: any) => u.initialDepositStatus === "required" || u.initialDepositStatus === "pending_review",
            ).length;
            const noMfaCount = usersList.filter((u: any) => !u.mfaEnabled).length;
            const frozenOrRestrictedCount = frozenClientsCount + restrictedClientsCount;
            const totalPendingReviews =
              pendingKycCount + pendingAppsCount + pendingAccountReqCount + pendingTxCount + pendingInstCount + pendingPayeeCount;
            const mfaProtectedCount = usersList.filter((u: any) => Boolean(u.mfaEnabled)).length;

            const pendingKycItems = Array.isArray(kycQueue)
              ? kycQueue.filter((item: any) => item.status === "pending_review" || item.status === "action_required")
              : [];
            const pendingAppItems = Array.isArray(allApplications)
              ? allApplications.filter((a: any) => a.status === "pending")
              : [];
            const pendingAccReqItems = Array.isArray(accountRequests)
              ? accountRequests.filter((r: any) => r.status === "pending")
              : [];
            const pendingPayeeItems = Array.isArray(allPayees)
              ? allPayees.filter((p: any) => p.status === "pending_approval")
              : [];
            const pendingInstItems = Array.isArray(instTransfers)
              ? instTransfers.filter((t: any) => t.status === "pending")
              : [];

            return (
            <div className="space-y-4 sm:space-y-6">
              {/* Instant Global Kill-Switches Bar */}
              <div className="rounded-xl border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Command Center — Live Platform Controls</h2>
                    <p className="text-xs text-slate-400">Toggle global client portal services in real time across every active session.</p>
                  </div>
                  <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0 w-full sm:w-auto">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => navigateSection("platform")}
                      className="h-9 sm:h-8 text-xs border-[#1E293B] bg-[#080D15] text-slate-200 hover:border-emerald-500/40"
                    >
                      <Sliders className="w-3.5 h-3.5 mr-1.5 text-emerald-400 shrink-0" />
                      <span className="truncate">Platform Studio</span>
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => { setActiveSection("users"); setCreateClientDialogOpen(true); }}
                      className="h-9 sm:h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1 shrink-0" />
                      New Client
                    </Button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-2 sm:gap-2.5 text-xs">
                  {(
                    [
                      { key: "maintenanceMode" as const, label: "Maintenance Lock", invertTone: true },
                      { key: "marketTradingEnabled" as const, label: "Live Market Trading", invertTone: false },
                      { key: "liveMarketValuationEnabled" as const, label: "Live Market Pricing", invertTone: false },
                      { key: "wiresFeatureEnabled" as const, label: "External Wires", invertTone: false },
                      { key: "applicationsOpen" as const, label: "Public Applications", invertTone: false },
                    ]
                  ).map((item) => {
                    const active = Boolean(platformSettings[item.key]);
                    const dangerState = item.invertTone ? active : !active;
                    return (
                      <label
                        key={item.key}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#1E293B] bg-[#080D15] px-3 py-2.5 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-white block truncate">{item.label}</span>
                          <span className={`text-[11px] font-mono ${dangerState ? "text-amber-300" : "text-emerald-300"}`}>
                            {active ? "Enabled" : "Disabled"}
                          </span>
                        </div>
                        <Switch
                          checked={active}
                          disabled={toggleKillSwitchMutation.isPending}
                          onCheckedChange={(v) => toggleKillSwitchMutation.mutate({ [item.key]: v })}
                          data-testid={`switch-overview-${item.key}`}
                        />
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Top Operations & Risk KPI Strip (6 Multi-Colored Cards) */}
              <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2.5 sm:gap-3">
                {[
                  {
                    label: "Total Clients",
                    value: statsLoading ? "—" : stats?.userCount ?? usersList.length,
                    icon: Users,
                    tone: "text-white",
                    iconTone: "text-indigo-400",
                    borderAccent: "border-t-2 border-t-indigo-500/70",
                  },
                  {
                    label: "Total Cash (CAD)",
                    value: statsLoading ? "—" : fmt(stats?.totalAssets ?? 0),
                    icon: Wallet,
                    tone: "text-sky-300",
                    iconTone: "text-sky-400",
                    borderAccent: "border-t-2 border-t-sky-500/70",
                  },
                  {
                    label: "Completed Volume",
                    value: statsLoading ? "—" : fmt(stats?.totalVolume ?? 0),
                    icon: DollarSign,
                    tone: "text-emerald-300",
                    iconTone: "text-emerald-400",
                    borderAccent: "border-t-2 border-t-emerald-500/70",
                  },
                  {
                    label: "Pending Review",
                    value: totalPendingReviews,
                    icon: Clock,
                    tone: totalPendingReviews > 0 ? "text-amber-300" : "text-white",
                    iconTone: "text-amber-400",
                    borderAccent: "border-t-2 border-t-amber-500/70",
                  },
                  {
                    label: "Frozen / Restricted",
                    value: frozenOrRestrictedCount,
                    icon: ShieldAlert,
                    tone: frozenOrRestrictedCount > 0 ? "text-rose-400" : "text-white",
                    iconTone: "text-rose-400",
                    borderAccent: "border-t-2 border-t-rose-500/70",
                  },
                  {
                    label: "2FA Enrolled",
                    value: `${mfaProtectedCount}/${usersList.length || 0}`,
                    icon: ShieldCheck,
                    tone: "text-emerald-300",
                    iconTone: "text-emerald-400",
                    borderAccent: "border-t-2 border-t-emerald-500/70",
                  },
                ].map(metric => {
                  const Icon = metric.icon;
                  return (
                    <div key={metric.label} className={`rounded-lg border border-[#1E293B] bg-[#0E1623] p-3 sm:p-4 ${metric.borderAccent}`}>
                      <div className="flex items-center justify-between gap-1 text-slate-400">
                        <span className="text-[10px] sm:text-[11px] font-medium uppercase tracking-wider truncate">{metric.label}</span>
                        <Icon className={`h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0 ${metric.iconTone}`} />
                      </div>
                      <p className={`mt-1.5 sm:mt-2 font-mono text-lg sm:text-xl font-semibold tabular-nums truncate ${metric.tone}`}>{metric.value}</p>
                    </div>
                  );
                })}
              </div>

              {/* Client Risk & Operational Triage Shortcuts */}
              <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:px-4 sm:py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
                <div className="flex items-center gap-2 text-xs">
                  <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
                  <span className="font-semibold text-white">Client Risk &amp; Onboarding Triage</span>
                  <span className="text-slate-400 hidden sm:inline">— jump straight to filtered client cohorts:</span>
                </div>
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 text-xs w-full sm:w-auto">
                  {(
                    [
                      { id: "frozen" as const, label: "Frozen", count: frozenClientsCount, cls: "border-sky-500/40 bg-sky-950/20 text-sky-300 hover:bg-sky-900/30" },
                      { id: "restricted" as const, label: "Restricted Login", count: restrictedClientsCount, cls: "border-rose-500/40 bg-rose-950/20 text-rose-300 hover:bg-rose-900/30" },
                      { id: "debt" as const, label: "Debt Hold", count: debtHoldCount, cls: "border-amber-500/40 bg-amber-950/20 text-amber-300 hover:bg-amber-900/30" },
                      { id: "pending_activation" as const, label: "Awaiting Activation", count: awaitingActivationCount, cls: "border-violet-500/40 bg-violet-950/20 text-violet-300 hover:bg-violet-900/30" },
                      { id: "no_2fa" as const, label: "2FA Not Enrolled", count: noMfaCount, cls: "border-slate-700 bg-slate-900/60 text-slate-300 hover:text-white" },
                    ]
                  ).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => {
                        setClientStatusFilter(pill.id);
                        navigateSection("users");
                      }}
                      data-testid={`triage-shortcut-${pill.id}`}
                      className={`inline-flex items-center justify-between sm:justify-start gap-1.5 rounded-md border px-2.5 py-2 sm:py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${pill.cls}`}
                    >
                      <span className="truncate">{pill.label}</span>
                      <span className="font-mono font-semibold tabular-nums">{pill.count}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Unified Pending Approvals Queue + Summary Breakdown */}
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 sm:gap-6">
                <div className="xl:col-span-2 rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-white">Unified Pending Approvals Queue</h2>
                      <p className="text-xs text-slate-400">Review KYC profiles, onboarding applications, account openings, beneficiaries, and institutional rollovers directly.</p>
                    </div>
                    <StatusLabel tone={totalPendingReviews > 0 ? "amber" : "emerald"}>
                      {totalPendingReviews} Action Items
                    </StatusLabel>
                  </div>

                  {pendingKycItems.length === 0 &&
                  pendingAppItems.length === 0 &&
                  pendingAccReqItems.length === 0 &&
                  pendingPayeeItems.length === 0 &&
                  pendingInstItems.length === 0 ? (
                    <div className="rounded-lg border border-[#1E293B] bg-[#080D15] py-8 text-center text-xs text-slate-400">
                      All approval queues are clear right now.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#1E293B] text-xs max-h-[380px] overflow-y-auto pr-1">
                      {pendingKycItems.slice(0, 6).map((k: any) => (
                        <div key={`kyc-${k.userId}`} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-amber-300 font-medium mr-2">[KYC]</span>
                            <span className="text-white font-medium">{k.userName || k.legalFullName || `Client #${k.userId}`}</span>
                            <span className="text-slate-400 ml-2">· {k.status} ({k.documentCount ?? 0} docs)</span>
                          </div>
                          <Button size="sm" variant="outline" className="h-8 sm:h-7 text-[11px] border-[#1E293B] text-slate-200 w-full sm:w-auto" onClick={() => openClientProfile(k.userId)}>
                            Review KYC
                          </Button>
                        </div>
                      ))}

                      {pendingAppItems.slice(0, 6).map((a: any) => (
                        <div key={`app-${a.id}`} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-sky-300 font-medium mr-2">[Application]</span>
                            <span className="text-white font-medium">{a.fullName}</span>
                            <span className="text-slate-400 ml-2 break-all sm:break-normal">· {a.email}</span>
                          </div>
                          <div className="flex items-center gap-1.5 w-full sm:w-auto">
                            <Button
                              size="sm"
                              disabled={approveAppMutation.isPending}
                              onClick={() => approveAppMutation.mutate({ id: a.id })}
                              className="h-7 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white"
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={rejectAppMutation.isPending}
                              onClick={() => rejectAppMutation.mutate({ id: a.id })}
                              className="h-7 text-[11px] border-rose-500/40 text-rose-400"
                            >
                              Reject
                            </Button>
                          </div>
                        </div>
                      ))}

                      {pendingAccReqItems.slice(0, 6).map((r: any) => (
                        <div key={`accreq-${r.id}`} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-emerald-300 font-medium mr-2">[Account Request]</span>
                            <span className="text-white font-medium">{r.userName || `Client #${r.userId}`}</span>
                            <span className="text-slate-400 ml-2">· {r.requestedDisplayName || r.accountType} ({r.jurisdiction})</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              onClick={() => {
                                setApproveAccountReqDialog({ request: r });
                                setApproveAccountReqForm({ displayName: r.requestedDisplayName || "", adminNotes: "" });
                              }}
                              className="h-7 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white"
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setRejectAccountReqDialog({ request: r });
                                setRejectAccountReqNotes("");
                              }}
                              className="h-7 text-[11px] border-rose-500/40 text-rose-400"
                            >
                              Reject
                            </Button>
                          </div>
                        </div>
                      ))}

                      {pendingPayeeItems.slice(0, 6).map((p: any) => (
                        <div key={`payee-${p.id}`} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-amber-300 font-medium mr-2">[Beneficiary]</span>
                            <span className="text-white font-medium">{p.name}</span>
                            <span className="text-slate-400 ml-2">· {p.bankName} ({p.userName})</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              disabled={approvePayeeMutation.isPending}
                              onClick={() => approvePayeeMutation.mutate(p.id)}
                              className="h-7 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white"
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={rejectPayeeMutation.isPending}
                              onClick={() => rejectPayeeMutation.mutate(p.id)}
                              className="h-7 text-[11px] border-rose-500/40 text-rose-400"
                            >
                              Reject
                            </Button>
                          </div>
                        </div>
                      ))}

                      {pendingInstItems.slice(0, 6).map((t: any) => (
                        <div key={`inst-${t.id}`} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-sky-300 font-medium mr-2">[Rollover]</span>
                            <span className="text-white font-medium">{t.institutionName || `Transfer #${t.id}`}</span>
                            <span className="text-slate-400 ml-2">· {t.userName || `Client #${t.userId}`} · {t.transferScope}</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              disabled={updateInstMonitorMutation.isPending}
                              onClick={() => updateInstMonitorMutation.mutate({ id: t.id, status: "in_progress" })}
                              className="h-7 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white"
                            >
                              Start Review
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={updateInstMonitorMutation.isPending}
                              onClick={() => updateInstMonitorMutation.mutate({ id: t.id, status: "rejected" })}
                              className="h-7 text-[11px] border-rose-500/40 text-rose-400"
                            >
                              Reject
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Department Navigation Breakdown */}
                <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-5 space-y-3 sm:space-y-4">
                  <h2 className="text-sm font-semibold text-white">Department Queues</h2>
                  <div className="divide-y divide-[#1E293B] text-xs">
                    {[
                      { label: "KYC Verification Queue", count: pendingKycCount, target: "kyc" as AdminSection },
                      { label: "Onboarding Applications", count: pendingAppsCount, target: "applications" as AdminSection },
                      { label: "Account Opening Requests", count: pendingAccountReqCount, target: "account-requests" as AdminSection },
                      { label: "Transactions & Dual-Control", count: pendingTxCount, target: "transactions" as AdminSection },
                      { label: "Institutional Transfers", count: pendingInstCount, target: "inst-transfers" as AdminSection },
                      { label: "Beneficiary Approvals", count: pendingPayeeCount, target: "wire" as AdminSection },
                    ].map(row => (
                      <button
                        key={row.label}
                        type="button"
                        onClick={() => navigateSection(row.target)}
                        className="w-full py-3 flex items-center justify-between gap-2 text-left hover:text-white transition-colors group"
                      >
                        <span className="text-slate-300 group-hover:text-white">{row.label}</span>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className={`font-mono font-semibold tabular-nums ${row.count > 0 ? "text-amber-300" : "text-slate-500"}`}>
                            {row.count}
                          </span>
                          <ChevronRight className="h-3.5 w-3.5 text-slate-500 group-hover:text-white" />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Quick Client Directory */}
              <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] overflow-hidden">
                <div className="px-3.5 sm:px-5 py-3.5 border-b border-[#1E293B] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Recent Clients &amp; References</h2>
                    <p className="text-xs text-slate-400">Open any client&apos;s 8-tab Control Center to configure feature locks, extra sign-in verification, cards, or KYC.</p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigateSection("users")}
                    className="h-9 sm:h-8 text-xs border-[#1E293B] bg-[#080D15] text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 w-full sm:w-auto"
                  >
                    All Clients ({usersList.length})
                  </Button>
                </div>

                {/* Mobile Card Stack */}
                <div className="md:hidden divide-y divide-[#1E293B] text-xs">
                  {usersList.length === 0 ? (
                    <div className="px-4 py-8 text-center text-slate-400">
                      No registered clients yet. Click &quot;New Client&quot; above to add one directly.
                    </div>
                  ) : (
                    usersList.slice(0, 8).map((u: any) => (
                      <div key={u.id} className="p-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => openClientProfile(u.id)}
                              className="text-left text-sm font-semibold text-white hover:text-emerald-300 truncate block max-w-full"
                            >
                              {u.name}
                            </button>
                            <p className="text-[11px] text-slate-400 truncate">{u.email}</p>
                            <span className="font-mono text-[11px] text-emerald-300">{u.clientRef || "Unassigned"}</span>
                          </div>
                          <div className="text-right shrink-0 space-y-1">
                            <p className="font-mono font-semibold tabular-nums text-white text-sm">
                              {formatBalance(u.totalBalance ?? 0, clientBalanceCurrency(u))}
                            </p>
                            <div>
                              {u.accountFrozen ? (
                                <StatusLabel tone="sky">Frozen</StatusLabel>
                              ) : u.loginRestricted ? (
                                <StatusLabel tone="red">Restricted</StatusLabel>
                              ) : (
                                <StatusLabel tone="emerald">Active</StatusLabel>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setNotifyTargetUserId(u.id);
                              setNotifyDefaultTab("chat");
                              setSelectedClientId(null);
                              setActiveSection("notifications");
                            }}
                            className="h-8 text-xs border-sky-500/35 bg-sky-950/20 text-sky-300 hover:text-sky-200"
                          >
                            <MessageSquare className="h-3.5 w-3.5 mr-1.5" /> Chat
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => openClientProfile(u.id)}
                            className="h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white"
                          >
                            Control Center <ChevronRight className="ml-1 h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#1E293B] bg-[#080D15] text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5">Client Ref</th>
                        <th className="px-4 py-2.5">Client</th>
                        <th className="px-4 py-2.5 text-right">Cash Balance</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E293B]">
                      {usersList.slice(0, 8).map((u: any) => (
                        <tr key={u.id} className="hover:bg-slate-800/30">
                          <td className="px-4 py-3 font-mono text-emerald-300 font-medium whitespace-nowrap">
                            {u.clientRef || "Unassigned"}
                          </td>
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => openClientProfile(u.id)}
                              className="text-left font-medium text-white hover:text-emerald-300 transition-colors"
                            >
                              {u.name}
                            </button>
                            <p className="text-slate-400 text-[11px]">{u.email}</p>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                            {formatBalance(u.totalBalance ?? 0, clientBalanceCurrency(u))}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {u.accountFrozen ? (
                              <StatusLabel tone="sky">Frozen</StatusLabel>
                            ) : u.loginRestricted ? (
                              <StatusLabel tone="red">Restricted</StatusLabel>
                            ) : (
                              <StatusLabel tone="emerald">Active</StatusLabel>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setNotifyTargetUserId(u.id);
                                  setNotifyDefaultTab("chat");
                                  setSelectedClientId(null);
                                  setActiveSection("notifications");
                                }}
                                className="h-7 px-2 text-xs text-sky-300 hover:text-sky-200"
                              >
                                <MessageSquare className="h-3.5 w-3.5 mr-1" /> Chat
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => openClientProfile(u.id)}
                                className="h-7 text-xs text-slate-300 hover:text-white"
                              >
                                Control Center <ChevronRight className="ml-1 h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {usersList.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                            No registered clients yet. Click &quot;New Client&quot; above to add one directly.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            );
          })()}

          {/* ── VIEW 2: CLIENT DIRECTORY OR DEDICATED CLIENT CONTROL CENTER ── */}
          {activeSection === "users" && selectedClientId !== null && (
            <ClientDetailView
              userId={selectedClientId}
              adminKey={adminKey}
              onBack={() => setSelectedClientId(null)}
              onOpenCurrency={u => setCurrencyClient(u)}
              onOpenDebtNotice={u => setDebtNoticeClient(u)}
              onNotifyClient={uid => {
                setNotifyTargetUserId(uid);
                setNotifyDefaultTab("compose");
                setSelectedClientId(null);
                setActiveSection("notifications");
              }}
              onChatClient={uid => {
                setNotifyTargetUserId(uid);
                setNotifyDefaultTab("chat");
                setSelectedClientId(null);
                setActiveSection("notifications");
              }}
              onFreeze={u => {
                setFreezeDialog({ user: u });
                setFreezeReason("");
              }}
              onUnfreeze={u => freezeUserMutation.mutate({ id: u.id, frozen: false })}
              onRestrict={u => {
                setRestrictDialog({ user: u });
                setRestrictMsg("");
              }}
              onUnrestrict={u => restrictUserMutation.mutate({ id: u.id, restricted: false })}
              onDeleteProfile={u =>
                setDeleteTarget({
                  kind: "user",
                  id: u.id,
                  title: `Delete client profile "${u.name}" (${u.clientRef || `#${u.id}`})?`,
                  description: `This permanently deletes ${u.name} (${u.email}) and ALL of their accounts, balances, transactions, holdings, institutional transfers, beneficiaries, fee schedules/assessments, historical balance imports, security/2FA records, and active sessions.`,
                })
              }
              freezePending={freezeUserMutation.isPending}
              restrictPending={restrictUserMutation.isPending}
            />
          )}

          {activeSection === "users" && selectedClientId === null && (
            <div className="space-y-5">
              {/* Newly Created Client Setup Banner */}
              {createdClientBanner && (
                <div
                  className="rounded-lg border border-emerald-500/40 bg-emerald-950/25 p-4 space-y-3"
                  data-testid="created-client-result"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-emerald-300 flex items-center gap-2">
                        <UserCheck className="h-4 w-4" />
                        Client Created: {createdClientBanner.user?.name} ({createdClientBanner.user?.clientRef || `#${createdClientBanner.user?.id}`})
                      </h3>
                      <p className="text-xs text-slate-300 mt-0.5">
                        Primary Account: <span className="font-mono text-white">{createdClientBanner.account?.accountNumber}</span> ({createdClientBanner.account?.accountType})
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        className="h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white"
                        onClick={() => openClientProfile(createdClientBanner.user.id)}
                      >
                        Open Client Controls
                      </Button>
                      <button
                        type="button"
                        onClick={() => setCreatedClientBanner(null)}
                        className="text-slate-400 hover:text-white p-1"
                        aria-label="Dismiss created client banner"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  {createdClientBanner.setupUrl && (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <Input
                        readOnly
                        value={createdClientBanner.setupUrl}
                        aria-label="Client activation setup link"
                        onFocus={e => e.currentTarget.select()}
                        className="border-[#1E293B] bg-[#080D15] font-mono text-xs text-slate-100"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(createdClientBanner.setupUrl!);
                            setCreatedSetupCopied(true);
                          } catch {
                            setCreatedSetupCopied(false);
                          }
                        }}
                      >
                        <Copy className="mr-1.5 h-3.5 w-3.5" />
                        {createdSetupCopied ? "Copied" : "Copy Setup Link"}
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* Generated Password Reset Link Banner from Directory */}
              {directoryResetResult && (
                <div
                  className="rounded-lg border border-emerald-500/40 bg-emerald-950/25 p-4 space-y-3"
                  data-testid="directory-password-reset-result"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-emerald-300 flex items-center gap-2">
                        <KeyRound className="h-4 w-4" />
                        One-Time Password Reset Link Ready
                      </h3>
                      <p className="text-xs text-slate-300 mt-0.5">
                        {directoryResetResult.userName} · Client Ref:{" "}
                        <strong className="font-mono text-white">{directoryResetResult.clientRef || "Unassigned"}</strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-slate-400 font-mono">
                        Expires {new Date(directoryResetResult.expiresAt).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => setDirectoryResetResult(null)}
                        className="text-slate-400 hover:text-white"
                        aria-label="Dismiss reset link notice"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      readOnly
                      value={directoryResetResult.resetUrl}
                      aria-label="One-time password reset link"
                      onFocus={e => e.currentTarget.select()}
                      className="border-[#1E293B] bg-[#080D15] font-mono text-xs text-slate-100"
                      data-testid="input-directory-reset-link"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(directoryResetResult.resetUrl);
                          setDirectoryResetCopied(true);
                          setDirectoryResetCopyFailed(false);
                        } catch {
                          setDirectoryResetCopied(false);
                          setDirectoryResetCopyFailed(true);
                        }
                      }}
                    >
                      <Copy className="mr-1.5 h-3.5 w-3.5" />
                      {directoryResetCopied ? "Copied" : "Copy Reset Link"}
                    </Button>
                  </div>
                  {directoryResetCopyFailed && (
                    <p className="text-xs text-amber-300">Copy was blocked by the browser. Select the URL above and copy manually.</p>
                  )}
                </div>
              )}

              {/* Search, Filter & Create Toolbar */}
              <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="relative flex-1 w-full lg:max-w-md">
                  <label htmlFor="admin-client-search" className="sr-only">
                    Search clients by name, Client Reference, email, or ID
                  </label>
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    id="admin-client-search"
                    name="clientSearch"
                    value={clientSearch}
                    onChange={e => setClientSearch(e.target.value)}
                    placeholder="Search Client Ref, name, email, or phone…"
                    className="pl-9 bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 text-sm h-9"
                    data-testid="input-admin-client-search"
                  />
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 w-full lg:w-auto">
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 sm:flex-wrap">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "active", label: "Active" },
                        { id: "frozen", label: "Frozen" },
                        { id: "restricted", label: "Restricted" },
                        { id: "debt", label: "Debt Hold" },
                        { id: "pending_activation", label: "Awaiting Activation" },
                        { id: "no_2fa", label: "2FA Off" },
                      ] as const
                    ).map(filter => (
                      <button
                        key={filter.id}
                        type="button"
                        onClick={() => setClientStatusFilter(filter.id)}
                        className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                          clientStatusFilter === filter.id
                            ? "bg-emerald-500/15 border-emerald-500/40 text-white"
                            : "bg-[#080D15] border-[#1E293B] text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {filter.label}
                      </button>
                    ))}
                  </div>
                  <Button
                    size="sm"
                    onClick={() => setCreateClientDialogOpen(true)}
                    className="h-9 sm:h-8 text-xs bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0 w-full sm:w-auto"
                    data-testid="button-open-create-client"
                  >
                    <UserPlus className="w-3.5 h-3.5 mr-1.5" />
                    Create Client
                  </Button>
                </div>
              </div>

              {/* Client Table / Directory */}
              <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] overflow-hidden">
                <div className="px-3.5 sm:px-5 py-3.5 border-b border-[#1E293B] flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Users className="w-4 h-4 text-emerald-400" />
                    Registered Clients ({filteredUsers.length})
                  </h2>
                  <span className="text-xs text-slate-400">Open any profile to configure features, cards, balances &amp; KYC</span>
                </div>

                {usersLoading ? (
                  <div className="flex items-center justify-center py-12 text-slate-400 text-sm">
                    <RefreshCw className="w-5 h-5 animate-spin mr-2" /> Loading clients…
                  </div>
                ) : filteredUsers.length === 0 ? (
                  <div className="text-center py-12 text-slate-400 text-sm">No matching client profiles found.</div>
                ) : (
                  <div className="divide-y divide-[#1E293B]">
                    <div className="p-3 bg-[#080D15]/40">
                      <AdminBulkBar
                        totalCount={filteredUsers.length}
                        selectedCount={selectedUserIds.length}
                        allSelected={
                          filteredUsers.length > 0 &&
                          filteredUsers.every((u: any) => selectedUserIds.includes(u.id))
                        }
                        onToggleAll={() => {
                          const allIds = filteredUsers.map((u: any) => u.id);
                          const allSelected = allIds.length > 0 && allIds.every((id: number) => selectedUserIds.includes(id));
                          setSelectedUserIds(allSelected ? [] : allIds);
                        }}
                        onClear={() => setSelectedUserIds([])}
                        onDeleteSelected={() =>
                          setBulkConfirm({
                            kind: "user",
                            ids: selectedUserIds,
                            label: "client profile(s)",
                          })
                        }
                        isDeleting={bulkDeleteMutation.isPending}
                        label="client(s)"
                        testIdPrefix="users"
                      />
                    </div>
                    {filteredUsers.map((u: any) => (
                      <div
                        key={u.id}
                        className={`p-3.5 sm:p-4 transition-colors hover:bg-slate-800/25 ${
                          u.accountFrozen ? "bg-sky-950/15" : u.loginRestricted ? "bg-rose-950/10" : ""
                        }`}
                        data-testid={`user-row-${u.id}`}
                      >
                        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-3">
                              <Checkbox
                                checked={selectedUserIds.includes(u.id)}
                                onCheckedChange={(v) =>
                                  setSelectedUserIds((prev) =>
                                    v ? Array.from(new Set([...prev, u.id])) : prev.filter((id) => id !== u.id),
                                  )
                                }
                                aria-label={`Select client ${u.name}`}
                                data-testid={`checkbox-user-${u.id}`}
                              />
                              <button
                                type="button"
                                onClick={() => openClientProfile(u.id)}
                                className="text-left text-sm font-semibold text-white hover:text-emerald-300 transition-colors"
                                data-testid={`button-open-client-${u.id}`}
                              >
                                {u.name}
                              </button>
                              <span className="inline-flex items-center gap-1 rounded border border-[#1E293B] bg-[#080D15] px-2 py-0.5 font-mono text-xs text-emerald-300">
                                {u.clientRef || "Unassigned"}
                                {u.clientRef && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        await navigator.clipboard.writeText(u.clientRef);
                                        setCopiedUserRefId(u.id);
                                        setTimeout(() => setCopiedUserRefId(null), 1600);
                                      } catch {
                                        setCopiedUserRefId(null);
                                      }
                                    }}
                                    className="text-slate-400 hover:text-white ml-0.5"
                                    title="Copy Client Reference"
                                  >
                                    {copiedUserRefId === u.id ? (
                                      <Check className="h-3 w-3 text-emerald-400" />
                                    ) : (
                                      <Copy className="h-3 w-3" />
                                    )}
                                  </button>
                                )}
                              </span>
                              <span className="font-mono text-xs text-slate-500">#{u.id}</span>
                              {u.accountFrozen && <StatusLabel tone="sky">Frozen</StatusLabel>}
                              {u.loginRestricted && !u.accountFrozen && <StatusLabel tone="red">Restricted</StatusLabel>}
                              {!u.accountFrozen && !u.loginRestricted && <StatusLabel tone="emerald">Active</StatusLabel>}
                              {u.debtClearanceRequired && <StatusLabel tone="amber">Debt Hold</StatusLabel>}
                              <StatusLabel tone={u.mfaEnabled ? "emerald" : "neutral"}>
                                {u.mfaEnabled ? "2FA On" : "2FA Off"}
                              </StatusLabel>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                              <span>{u.email}</span>
                              <span className="text-slate-600">·</span>
                              <span>{u.phoneNumber || "No phone"}</span>
                              <span className="text-slate-600">·</span>
                              <span className="font-mono text-slate-300">
                                {u.accountCount} acct{u.accountCount !== 1 ? "s" : ""}
                              </span>
                              <span className="text-slate-600">·</span>
                              <span className="font-mono font-semibold text-emerald-300 tabular-nums">
                                {u.totalBalance === null || u.totalBalance === undefined
                                  ? "Unavailable"
                                  : formatBalance(u.totalBalance, clientBalanceCurrency(u))}
                                <span className="ml-1 font-sans text-slate-500 font-normal">({clientBalanceCurrency(u)})</span>
                              </span>
                              <span className="text-slate-600">·</span>
                              <span className="font-mono tabular-nums">Joined {new Date(u.createdAt).toLocaleDateString("en-CA")}</span>
                            </div>

                            {u.accountFrozen && u.freezeReason && (
                              <p className="text-xs text-sky-300/80 italic">Freeze reason: "{u.freezeReason}"</p>
                            )}
                            {u.loginRestricted && !u.accountFrozen && u.loginRestrictionMessage && (
                              <p className="text-xs text-rose-300/80 italic">Restriction: "{u.loginRestrictionMessage}"</p>
                            )}
                          </div>

                          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 shrink-0 w-full xl:w-auto">
                            <Button
                              size="sm"
                              onClick={() => openClientProfile(u.id)}
                              className="h-9 sm:h-8 col-span-2 sm:col-span-1 bg-emerald-600 hover:bg-emerald-500 text-white text-xs whitespace-nowrap shrink-0"
                              data-testid={`button-view-profile-${u.id}`}
                            >
                              Full Profile
                              <ChevronRight className="ml-1 h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={directoryResetMutation.isPending}
                              onClick={() => directoryResetMutation.mutate(u.id)}
                              className="h-9 sm:h-8 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 text-xs whitespace-nowrap shrink-0"
                              data-testid={`button-reset-link-${u.id}`}
                            >
                              <KeyRound className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">Reset Link</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-9 sm:h-8 border-[#1E293B] bg-[#080D15] text-slate-200 hover:bg-slate-800 text-xs whitespace-nowrap shrink-0"
                              onClick={() => setCurrencyClient(u)}
                            >
                              <span className="truncate">Display &amp; Accts</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={freezeUserMutation.isPending}
                              onClick={() => {
                                if (u.accountFrozen) {
                                  freezeUserMutation.mutate({ id: u.id, frozen: false });
                                } else {
                                  setFreezeDialog({ user: u });
                                  setFreezeReason("");
                                }
                              }}
                              className="h-9 sm:h-8 border-sky-500/40 text-sky-300 hover:bg-sky-500/10 text-xs whitespace-nowrap shrink-0"
                            >
                              {u.accountFrozen ? <Unlock className="mr-1.5 h-3.5 w-3.5" /> : <Snowflake className="mr-1.5 h-3.5 w-3.5" />}
                              {u.accountFrozen ? "Unfreeze" : "Freeze"}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setNotifyTargetUserId(u.id);
                                setNotifyDefaultTab("chat");
                                setSelectedClientId(null);
                                setActiveSection("notifications");
                              }}
                              className="h-9 sm:h-8 border-indigo-500/40 text-indigo-300 hover:bg-indigo-500/10 text-xs whitespace-nowrap shrink-0"
                            >
                              <MessageSquare className="mr-1.5 h-3.5 w-3.5" />
                              Chat
                            </Button>
                            {u.debtClearanceRequired && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-9 sm:h-8 border-amber-500/40 text-amber-300 hover:bg-amber-500/10 text-xs whitespace-nowrap shrink-0"
                                data-testid={`debt-notice-admin-${u.id}`}
                                onClick={() => setDebtNoticeClient(u)}
                              >
                                Debt Notice
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-9 sm:h-8 border-rose-500/40 text-rose-400 hover:bg-rose-500/10 text-xs whitespace-nowrap shrink-0"
                              data-testid={`button-delete-user-${u.id}`}
                              onClick={() =>
                                setDeleteTarget({
                                  kind: "user",
                                  id: u.id,
                                  title: `Delete client profile "${u.name}" (${u.clientRef || `#${u.id}`})?`,
                                  description: `This permanently deletes ${u.name} (${u.email}) and ALL of their accounts, balances, transactions, holdings, institutional transfers, beneficiaries, fee schedules/assessments, historical balance imports, security/2FA records, and active sessions.`,
                                })
                              }
                            >
                              <Trash2 className="w-3.5 h-3.5 mr-1" /> Delete
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── VIEW 3: ACCOUNT APPLICATIONS ── */}
          {activeSection === "applications" && (
            <div className="rounded-xl border border-[#1E293B] bg-[#0E1623]">
              <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-[#1E293B] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <FileText className="w-4 h-4 text-emerald-400" />
                  Account Applications
                </h2>
                <Button size="sm" variant="ghost" onClick={() => void refetchApps()} className="text-slate-400 hover:text-white h-8" title="Refresh applications">
                  <RefreshCw className={`w-3.5 h-3.5 ${appsFetching ? "animate-spin text-emerald-400" : ""}`} />
                </Button>
              </div>
              <div className="p-3.5 sm:p-5">
                {activationResult && (
                  <div className="mb-5 rounded-lg border border-emerald-500/35 bg-emerald-950/25 p-4" data-testid="application-activation-result">
                    <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
                      <h3 className="text-sm font-semibold text-emerald-300">Approved: {activationResult.userName}</h3>
                      <span className="font-mono text-sm text-white">Client ID: {activationResult.clientRef}</span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-slate-300">
                      Verify the recipient through an established contact method before sharing. This setup link expires{" "}
                      {new Date(activationResult.expiresAt).toLocaleString()} and can be used once.
                    </p>
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                      <Input
                        readOnly
                        value={activationResult.activationUrl}
                        aria-label="One-time account setup link"
                        className="min-w-0 border-[#1E293B] bg-[#080D15] font-mono text-xs text-slate-200"
                        onFocus={event => event.currentTarget.select()}
                        data-testid="input-activation-link"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="shrink-0 border-[#1E293B] text-slate-200 whitespace-nowrap"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(activationResult.activationUrl);
                            setActivationCopied(true);
                            setActivationCopyError(false);
                          } catch {
                            setActivationCopied(false);
                            setActivationCopyError(true);
                          }
                        }}
                        data-testid="button-copy-activation-link"
                      >
                        <Copy className="mr-2 h-3.5 w-3.5" />
                        {activationCopied ? "Copied" : "Copy link"}
                      </Button>
                    </div>
                    {activationCopyError && (
                      <p className="mt-2 text-xs text-amber-300">
                        Copy was blocked by the browser. Select the link above and copy it manually.
                      </p>
                    )}
                  </div>
                )}
                {appsLoading ? (
                  <div className="flex items-center justify-center py-12 text-slate-400">
                    <RefreshCw className="w-5 h-5 animate-spin mr-2" /> Loading…
                  </div>
                ) : !Array.isArray(allApplications) || allApplications.length === 0 ? (
                  <div className="text-center py-12">
                    <FileText className="w-10 h-10 text-slate-600 mx-auto mb-3" />
                    <p className="text-slate-400 text-sm">No applications yet</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <AdminBulkBar
                      totalCount={allApplications.length}
                      selectedCount={selectedAppIds.length}
                      allSelected={
                        allApplications.length > 0 &&
                        allApplications.every((a: any) => selectedAppIds.includes(a.id))
                      }
                      onToggleAll={() => {
                        const allIds = allApplications.map((a: any) => a.id);
                        const allSelected = allIds.length > 0 && allIds.every((id: number) => selectedAppIds.includes(id));
                        setSelectedAppIds(allSelected ? [] : allIds);
                      }}
                      onClear={() => setSelectedAppIds([])}
                      onDeleteSelected={() =>
                        setBulkConfirm({
                          kind: "application",
                          ids: selectedAppIds,
                          label: "application(s)",
                        })
                      }
                      isDeleting={bulkDeleteMutation.isPending}
                      label="application(s)"
                      testIdPrefix="applications"
                    />
                    {allApplications.map((app: any) => (
                      <ApplicationCard
                        key={app.id}
                        app={app}
                        selected={selectedAppIds.includes(app.id)}
                        onToggleSelect={(checked) =>
                          setSelectedAppIds((prev) =>
                            checked ? Array.from(new Set([...prev, app.id])) : prev.filter((id) => id !== app.id),
                          )
                        }
                        onApprove={id => approveAppMutation.mutate({ id })}
                        onReject={id => rejectAppMutation.mutate({ id })}
                        onOpenClient={uid => openClientProfile(uid)}
                        onDelete={targetApp =>
                          setDeleteTarget({
                            kind: "application",
                            id: targetApp.id,
                            title: `Delete application #${targetApp.id}?`,
                            description: `Permanently remove the onboarding application for ${targetApp.fullName} (${targetApp.email}) from the database.`,
                          })
                        }
                        isPending={approveAppMutation.isPending || rejectAppMutation.isPending || deleteRecordMutation.isPending}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── VIEW 3B: CLIENT ACCOUNT OPENING REQUESTS ── */}
          {activeSection === "account-requests" && (
            <div className="space-y-4">
              {/* Approve Account Request Dialog */}
              <ShadDialog open={!!approveAccountReqDialog} onOpenChange={o => { if (!o) setApproveAccountReqDialog(null); }}>
                <ShadDialogContent className="bg-[#0E1623] border-emerald-500/35 text-white max-w-md">
                  <ShadDialogHeader>
                    <ShadDialogTitle className="flex items-center gap-2 text-white">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      Approve &amp; Open Account — AR-{approveAccountReqDialog?.request?.id}
                    </ShadDialogTitle>
                  </ShadDialogHeader>
                  <div className="space-y-4 py-2 text-xs">
                    <div className="rounded-lg border border-[#1E293B] bg-[#080D15] p-3 space-y-1">
                      <p className="text-slate-200 font-semibold">
                        {approveAccountReqDialog?.request?.accountType} · {approveAccountReqDialog?.request?.userName}
                      </p>
                      <p className="text-slate-400">
                        {approveAccountReqDialog?.request?.ownershipStructure} · {approveAccountReqDialog?.request?.expectedInitialFunding} ·{" "}
                        {approveAccountReqDialog?.request?.jurisdiction}
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="approve-account-display-name" className="text-xs font-medium text-slate-300 block">
                        Account Label / Display Name <span className="text-slate-500">(optional)</span>
                      </label>
                      <Input
                        id="approve-account-display-name"
                        value={approveAccountReqForm.displayName}
                        onChange={e => setApproveAccountReqForm(f => ({ ...f, displayName: e.target.value }))}
                        placeholder="Leave blank to use default account type name"
                        className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 text-sm"
                        data-testid="input-approve-account-display-name"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="approve-account-notes" className="text-xs font-medium text-slate-300 block">
                        Compliance / Advisor Note <span className="text-slate-500">(optional)</span>
                      </label>
                      <Textarea
                        id="approve-account-notes"
                        value={approveAccountReqForm.adminNotes}
                        onChange={e => setApproveAccountReqForm(f => ({ ...f, adminNotes: e.target.value }))}
                        placeholder="e.g. Mandate and funding source verified. Account opened."
                        className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 min-h-[80px] resize-none"
                        data-testid="input-approve-account-notes"
                      />
                    </div>
                  </div>
                  <ShadDialogFooter>
                    <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => setApproveAccountReqDialog(null)}>
                      Cancel
                    </Button>
                    <Button
                      className="bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0"
                      disabled={approveAccountRequestMutation.isPending}
                      onClick={() =>
                        approveAccountRequestMutation.mutate({
                          id: approveAccountReqDialog!.request.id,
                          displayName: approveAccountReqForm.displayName.trim() || undefined,
                          adminNotes: approveAccountReqForm.adminNotes.trim() || undefined,
                        })
                      }
                      data-testid="button-confirm-approve-account-request"
                    >
                      {approveAccountRequestMutation.isPending ? "Opening Account…" : "Approve & Open Account"}
                    </Button>
                  </ShadDialogFooter>
                </ShadDialogContent>
              </ShadDialog>

              {/* Reject Account Request Dialog */}
              <ShadDialog open={!!rejectAccountReqDialog} onOpenChange={o => { if (!o) setRejectAccountReqDialog(null); }}>
                <ShadDialogContent className="bg-[#0E1623] border-rose-500/35 text-white max-w-md">
                  <ShadDialogHeader>
                    <ShadDialogTitle className="flex items-center gap-2 text-white">
                      <XCircle className="w-4 h-4 text-rose-400" />
                      Decline Account Request — AR-{rejectAccountReqDialog?.request?.id}
                    </ShadDialogTitle>
                  </ShadDialogHeader>
                  <div className="space-y-3 py-2 text-xs">
                    <p className="text-slate-300">
                      Decline {rejectAccountReqDialog?.request?.userName}'s request to open a{" "}
                      <strong className="text-white">{rejectAccountReqDialog?.request?.accountType}</strong>.
                    </p>
                    <div className="space-y-1.5">
                      <label htmlFor="reject-account-notes" className="text-xs font-medium text-slate-300 block">
                        Decline Reason / Client Note
                      </label>
                      <Textarea
                        id="reject-account-notes"
                        value={rejectAccountReqNotes}
                        onChange={e => setRejectAccountReqNotes(e.target.value)}
                        placeholder="Provide the reason shown to the client on their request tracker."
                        className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 min-h-[90px] resize-none"
                        data-testid="input-reject-account-notes"
                      />
                    </div>
                  </div>
                  <ShadDialogFooter>
                    <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => setRejectAccountReqDialog(null)}>
                      Cancel
                    </Button>
                    <Button
                      className="bg-rose-600 hover:bg-rose-500 text-white whitespace-nowrap shrink-0"
                      disabled={rejectAccountRequestMutation.isPending}
                      onClick={() =>
                        rejectAccountRequestMutation.mutate({
                          id: rejectAccountReqDialog!.request.id,
                          adminNotes: rejectAccountReqNotes.trim() || undefined,
                        })
                      }
                      data-testid="button-confirm-reject-account-request"
                    >
                      {rejectAccountRequestMutation.isPending ? "Declining…" : "Confirm Decline"}
                    </Button>
                  </ShadDialogFooter>
                </ShadDialogContent>
              </ShadDialog>

              <div className="rounded-xl border border-[#1E293B] bg-[#0E1623]">
                <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-[#1E293B] flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <FolderPlus className="w-4 h-4 text-emerald-400 shrink-0" />
                    <h2 className="text-sm font-semibold text-white truncate">Client Account Opening Requests</h2>
                    {pendingAccountReqCount > 0 && <StatusLabel tone="amber">{pendingAccountReqCount} pending</StatusLabel>}
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => void refetchAccountRequests()} className="text-slate-400 hover:text-white h-8 shrink-0" title="Refresh account requests">
                    <RefreshCw className={`w-3.5 h-3.5 ${accountRequestsFetching ? "animate-spin text-emerald-400" : ""}`} />
                  </Button>
                </div>
                <div className="p-3.5 sm:p-5">
                  {accountRequestsLoading ? (
                    <div className="flex items-center justify-center py-12 text-slate-400 text-sm">
                      <RefreshCw className="w-5 h-5 animate-spin mr-2" /> Loading account requests…
                    </div>
                  ) : !Array.isArray(accountRequests) || accountRequests.length === 0 ? (
                    <div className="text-center py-12">
                      <FolderPlus className="w-10 h-10 text-slate-600 mx-auto mb-3" />
                      <p className="text-slate-400 text-sm">No account opening requests submitted yet</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <AdminBulkBar
                        totalCount={accountRequests.length}
                        selectedCount={selectedAccountReqIds.length}
                        allSelected={
                          accountRequests.length > 0 &&
                          accountRequests.every((r: any) => selectedAccountReqIds.includes(r.id))
                        }
                        onToggleAll={() => {
                          const allIds = accountRequests.map((r: any) => r.id);
                          const allSelected = allIds.length > 0 && allIds.every((id: number) => selectedAccountReqIds.includes(id));
                          setSelectedAccountReqIds(allSelected ? [] : allIds);
                        }}
                        onClear={() => setSelectedAccountReqIds([])}
                        onDeleteSelected={() =>
                          setBulkConfirm({
                            kind: "account_request",
                            ids: selectedAccountReqIds,
                            label: "account request(s)",
                          })
                        }
                        isDeleting={bulkDeleteMutation.isPending}
                        label="request(s)"
                        testIdPrefix="account-requests"
                      />
                      {accountRequests.map((reqItem: any) => (
                        <div
                          key={reqItem.id}
                          className="rounded-lg border border-[#1E293B] bg-[#080D15]/70 p-4 space-y-3"
                          data-testid={`admin-account-request-${reqItem.id}`}
                        >
                          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                            <div className="space-y-1.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-3">
                                <Checkbox
                                  checked={selectedAccountReqIds.includes(reqItem.id)}
                                  onCheckedChange={(v) =>
                                    setSelectedAccountReqIds((prev) =>
                                      v ? Array.from(new Set([...prev, reqItem.id])) : prev.filter((id) => id !== reqItem.id),
                                    )
                                  }
                                  aria-label={`Select account request AR-${reqItem.id}`}
                                  data-testid={`checkbox-account-request-${reqItem.id}`}
                                />
                                <span className="font-mono text-xs text-slate-400">AR-{reqItem.id}</span>
                                <span className="text-sm font-semibold text-white">
                                  {reqItem.requestedDisplayName || reqItem.accountType}
                                </span>
                                {reqItem.requestedDisplayName && (
                                  <span className="text-xs text-slate-400">({reqItem.accountType})</span>
                                )}
                                <StatusLabel
                                  tone={
                                    reqItem.status === "approved"
                                      ? "emerald"
                                      : reqItem.status === "rejected"
                                        ? "red"
                                        : "amber"
                                  }
                                >
                                  {reqItem.status}
                                </StatusLabel>
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                                <span>
                                  Client:{" "}
                                  <button
                                    type="button"
                                    onClick={() => openClientProfile(reqItem.userId)}
                                    className="text-slate-200 font-medium hover:text-emerald-300"
                                  >
                                    {reqItem.userName || `Client #${reqItem.userId}`}
                                  </button>
                                </span>
                                {reqItem.userClientRef && (
                                  <code className="font-mono text-emerald-300 bg-[#0E1623] border border-[#1E293B] px-1.5 py-0.5 rounded">
                                    {reqItem.userClientRef}
                                  </code>
                                )}
                                {reqItem.userEmail && <span>{reqItem.userEmail}</span>}
                                <span className="font-mono tabular-nums">
                                  · Submitted {new Date(reqItem.createdAt).toLocaleDateString("en-CA")}
                                </span>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 shrink-0 w-full lg:w-auto">
                              {reqItem.status === "pending" && (
                                <>
                                  <Button
                                    size="sm"
                                    className="h-9 sm:h-8 col-span-2 sm:col-span-1 text-xs bg-emerald-600 hover:bg-emerald-500 text-white gap-1 whitespace-nowrap shrink-0"
                                    disabled={approveAccountRequestMutation.isPending || rejectAccountRequestMutation.isPending}
                                    onClick={() => {
                                      setApproveAccountReqForm({
                                        displayName: reqItem.requestedDisplayName || "",
                                        adminNotes: "",
                                      });
                                      setApproveAccountReqDialog({ request: reqItem });
                                    }}
                                    data-testid={`button-approve-account-request-${reqItem.id}`}
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Approve &amp; Open
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-9 sm:h-8 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 whitespace-nowrap shrink-0"
                                    disabled={approveAccountRequestMutation.isPending || rejectAccountRequestMutation.isPending}
                                    onClick={() => {
                                      setRejectAccountReqNotes("");
                                      setRejectAccountReqDialog({ request: reqItem });
                                    }}
                                    data-testid={`button-reject-account-request-${reqItem.id}`}
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    Reject
                                  </Button>
                                </>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-9 sm:h-8 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 whitespace-nowrap shrink-0"
                                data-testid={`button-delete-account-request-${reqItem.id}`}
                                onClick={() =>
                                  setDeleteTarget({
                                    kind: "account-request",
                                    id: reqItem.id,
                                    title: `Delete account request AR-${reqItem.id}?`,
                                    description: `Permanently delete ${reqItem.userName || "client"}'s ${reqItem.accountType} opening request from the database.`,
                                  })
                                }
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Delete
                              </Button>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-[#1E293B] text-xs">
                            <div>
                              <span className="text-[11px] uppercase tracking-wider text-slate-500 block">Ownership</span>
                              <span className="text-slate-200">{reqItem.ownershipStructure}</span>
                            </div>
                            <div>
                              <span className="text-[11px] uppercase tracking-wider text-slate-500 block">Objective</span>
                              <span className="text-slate-200">{reqItem.investmentObjective}</span>
                            </div>
                            <div>
                              <span className="text-[11px] uppercase tracking-wider text-slate-500 block">Risk Profile</span>
                              <span className="text-slate-200">{reqItem.riskTolerance}</span>
                            </div>
                            <div>
                              <span className="text-[11px] uppercase tracking-wider text-slate-500 block">Funding Source</span>
                              <span className="text-slate-200">{reqItem.fundingSource}</span>
                            </div>
                            <div>
                              <span className="text-[11px] uppercase tracking-wider text-slate-500 block">Expected Funding</span>
                              <span className="text-slate-200 font-mono">{reqItem.expectedInitialFunding}</span>
                            </div>
                            <div>
                              <span className="text-[11px] uppercase tracking-wider text-slate-500 block">Jurisdiction</span>
                              <span className="text-slate-200">{reqItem.jurisdiction}</span>
                            </div>
                          </div>

                          {reqItem.additionalNotes && (
                            <p className="text-xs text-slate-300 bg-[#0E1623] border border-[#1E293B] rounded px-3 py-2">
                              <span className="text-slate-400 font-medium">Client notes:</span> {reqItem.additionalNotes}
                            </p>
                          )}

                          {(reqItem.createdAccountNumber || reqItem.adminNotes || reqItem.reviewedByStaffName) && (
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs pt-1 text-slate-400">
                              {reqItem.createdAccountNumber && (
                                <span className="font-mono text-emerald-300">Opened Account: {reqItem.createdAccountNumber}</span>
                              )}
                              {reqItem.adminNotes && <span className="italic text-slate-300">Review note: {reqItem.adminNotes}</span>}
                              {reqItem.reviewedByStaffName && (
                                <span>
                                  Reviewed by {reqItem.reviewedByStaffName}
                                  {reqItem.reviewedAt ? ` on ${new Date(reqItem.reviewedAt).toLocaleDateString("en-CA")}` : ""}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ── VIEW 4: TRANSACTIONS & DUAL CONTROL ── */}
          {activeSection === "transactions" && (
            <AdminTransactions
              adminKey={adminKey}
              currentStaff={currentStaff}
              allUsers={Array.isArray(allUsers) ? allUsers : []}
            />
          )}

          {/* ── VIEW 5: INSTITUTIONAL TRANSFERS ── */}
          {activeSection === "inst-transfers" && (
            <div className="rounded-xl border border-[#1E293B] bg-[#0E1623]">
              <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-[#1E293B] flex items-center gap-2">
                <Building2 className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-white">Institutional Transfer Requests</h2>
              </div>
              <div className="p-3.5 sm:p-5">
                {instLoading ? (
                  <div className="flex items-center justify-center py-12 text-slate-400">
                    <RefreshCw className="w-5 h-5 animate-spin mr-2" /> Loading…
                  </div>
                ) : !Array.isArray(instTransfers) || instTransfers.length === 0 ? (
                  <div className="text-center py-12">
                    <Building2 className="w-10 h-10 text-slate-600 mx-auto mb-3" />
                    <p className="text-slate-400 text-sm">No institutional transfer requests</p>
                  </div>
                ) : (
                  <>
                    <ShadDialog open={!!monitorDialog} onOpenChange={o => { if (!o) setMonitorDialog(null); }}>
                      <ShadDialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-lg max-h-[90vh] overflow-y-auto">
                        <ShadDialogHeader>
                          <ShadDialogTitle className="flex items-center gap-2 text-white">
                            <Activity className="w-4 h-4 text-emerald-400" />
                            Update Transfer Monitor — IT-{monitorDialog?.transfer?.id}
                          </ShadDialogTitle>
                          <p className="text-slate-400 text-xs mt-1">
                            {monitorDialog?.transfer?.institutionName} · {monitorDialog?.transfer?.userName}
                            {monitorDialog?.transfer?.userClientRef ? ` (${monitorDialog.transfer.userClientRef})` : ""}
                          </p>
                        </ShadDialogHeader>

                        <div className="space-y-5 py-2">
                          <div className="space-y-2">
                            <p className="text-xs uppercase tracking-widest text-slate-400 font-semibold">Status Stage</p>
                            <div className="grid grid-cols-2 gap-2">
                              {[
                                { value: "pending", label: "Pending", desc: "Awaiting advisor review", color: "border-amber-500/40 text-amber-400" },
                                { value: "under_review", label: "Under Review", desc: "Advisor actively reviewing", color: "border-sky-500/40 text-sky-400" },
                                { value: "liquidating", label: "Liquidating", desc: "Investments being liquidated", color: "border-orange-500/40 text-orange-400" },
                                { value: "transfer_out", label: "Transfer Out", desc: "Portfolio transmitting", color: "border-violet-500/40 text-violet-400" },
                                { value: "completed", label: "Completed", desc: "Confirmed by receiving institution", color: "border-emerald-500/40 text-emerald-400" },
                                { value: "rejected", label: "Rejected", desc: "Request declined", color: "border-rose-500/40 text-rose-400" },
                              ].map(opt => (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() =>
                                    setMonitorForm(f => {
                                      const draft = computeMonitorNotificationDraft(monitorDialog?.transfer, opt.value, f.adminNotes);
                                      return {
                                        ...f,
                                        status: opt.value,
                                        messageEdited: false,
                                        ...draft,
                                      };
                                    })
                                  }
                                  className={`text-left rounded-lg border p-3 transition-all ${
                                    monitorForm.status === opt.value
                                      ? `${opt.color} bg-white/5`
                                      : "border-[#1E293B] text-slate-400 hover:border-slate-500"
                                  }`}
                                >
                                  <p className="text-sm font-semibold">{opt.label}</p>
                                  <p className="text-xs opacity-70 mt-0.5">{opt.desc}</p>
                                </button>
                              ))}
                            </div>
                          </div>

                          {(monitorForm.status === "approved" || monitorForm.status === "under_review") && (
                            <div className="space-y-1.5">
                              <label htmlFor="monitor-est-completion" className="text-xs uppercase tracking-widest text-slate-400 font-semibold block">
                                Estimated Completion Date
                              </label>
                              <input
                                id="monitor-est-completion"
                                type="date"
                                value={monitorForm.estimatedCompletionDate}
                                onChange={e => setMonitorForm(f => ({ ...f, estimatedCompletionDate: e.target.value }))}
                                className="w-full bg-[#080D15] border border-[#1E293B] rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                              />
                            </div>
                          )}

                          {monitorForm.status === "rejected" && (
                            <div className="space-y-1.5">
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                                Quick Decline Presets
                              </span>
                              <div className="flex flex-wrap gap-1.5">
                                {TRANSFER_DECLINE_REASON_PRESETS.map((preset) => {
                                  const selected = monitorForm.adminNotes.trim() === preset;
                                  return (
                                    <button
                                      key={preset}
                                      type="button"
                                      onClick={() =>
                                        setMonitorForm(f => {
                                          const draft = computeMonitorNotificationDraft(monitorDialog?.transfer, f.status, preset);
                                          return {
                                            ...f,
                                            adminNotes: preset,
                                            messageEdited: false,
                                            ...draft,
                                          };
                                        })
                                      }
                                      className={`text-[11px] px-2.5 py-1 rounded border text-left transition-colors ${
                                        selected
                                          ? "border-amber-400 bg-amber-500/20 text-amber-100"
                                          : "border-slate-700 bg-[#080D15] text-slate-200 hover:border-amber-500/60 hover:text-amber-200"
                                      }`}
                                    >
                                      {preset}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <label htmlFor="monitor-advisor-note" className="text-xs uppercase tracking-widest text-slate-400 font-semibold">
                                Advisor Note <span className="normal-case text-slate-500">(optional)</span>
                              </label>
                              {monitorForm.adminNotes && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMonitorForm(f => {
                                      const draft = !f.messageEdited
                                        ? computeMonitorNotificationDraft(monitorDialog?.transfer, f.status, "")
                                        : {};
                                      return { ...f, adminNotes: "", ...draft };
                                    })
                                  }
                                  className="text-[11px] text-slate-500 hover:text-rose-400 underline"
                                >
                                  Clear
                                </button>
                              )}
                            </div>
                            <Textarea
                              id="monitor-advisor-note"
                              value={monitorForm.adminNotes}
                              onChange={e => {
                                const next = e.target.value;
                                setMonitorForm(f => {
                                  const draft = !f.messageEdited
                                    ? computeMonitorNotificationDraft(monitorDialog?.transfer, f.status, next)
                                    : {};
                                  return { ...f, adminNotes: next, ...draft };
                                });
                              }}
                              placeholder="Optional — leave blank if no special message."
                              className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 resize-none min-h-[80px]"
                            />
                          </div>

                          {["approved", "completed", "rejected"].includes(monitorForm.status) && (
                            <div className="rounded-lg border border-[#1E293B] bg-[#080D15]/80 p-3 space-y-3 text-xs">
                              <label className="flex items-center gap-2 text-slate-200 cursor-pointer font-medium">
                                <input
                                  type="checkbox"
                                  checked={monitorForm.notifyClient}
                                  onChange={e => setMonitorForm(f => ({ ...f, notifyClient: e.target.checked }))}
                                />
                                <span>Notify client with IT-{monitorDialog?.transfer?.id} transfer details</span>
                              </label>
                              {monitorForm.notifyClient && (
                                <div className="space-y-2.5 pt-1">
                                  <div className="flex flex-wrap gap-3">
                                    {WIRE_CHANNEL_OPTIONS.map((ch) => (
                                      <label key={ch.value} className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={monitorForm.channels.includes(ch.value)}
                                          onChange={() =>
                                            setMonitorForm(f => ({
                                              ...f,
                                              channels: f.channels.includes(ch.value)
                                                ? f.channels.filter(c => c !== ch.value)
                                                : [...f.channels, ch.value],
                                            }))
                                          }
                                        />
                                        <span>{ch.label}</span>
                                      </label>
                                    ))}
                                  </div>
                                  <div className="space-y-1">
                                    <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 block">
                                      Notification Subject <span className="text-slate-500 font-normal">(auto-updated by status/reason)</span>
                                    </label>
                                    <Input
                                      value={monitorForm.notificationSubject}
                                      onChange={e => setMonitorForm(f => ({ ...f, notificationSubject: e.target.value }))}
                                      placeholder="Auto-generated transfer subject"
                                      className="h-8 bg-[#0E1623] border-[#1E293B] text-white text-xs"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <div className="flex items-center justify-between">
                                      <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 block">
                                        Client-Facing Message <span className="text-amber-300 font-normal">(auto-features transfer details &amp; ref)</span>
                                      </label>
                                      {monitorForm.messageEdited && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setMonitorForm(f => ({
                                              ...f,
                                              messageEdited: false,
                                              ...computeMonitorNotificationDraft(monitorDialog?.transfer, f.status, f.adminNotes),
                                            }))
                                          }
                                          className="text-[11px] text-amber-300 hover:underline"
                                        >
                                          Reset to Auto-Message
                                        </button>
                                      )}
                                    </div>
                                    <Textarea
                                      value={monitorForm.clientMessage}
                                      onChange={e =>
                                        setMonitorForm(f => ({
                                          ...f,
                                          clientMessage: e.target.value,
                                          messageEdited: true,
                                        }))
                                      }
                                      placeholder="Select a preset or reason above to auto-generate message with transfer details..."
                                      className="bg-[#0E1623] border-[#1E293B] text-white min-h-[120px] text-xs font-mono"
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        <ShadDialogFooter>
                          <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => setMonitorDialog(null)}>
                            Cancel
                          </Button>
                          <Button
                            className="bg-emerald-600 hover:bg-emerald-500 text-white"
                            disabled={updateInstMonitorMutation.isPending || (monitorForm.notifyClient && ["approved", "completed", "rejected"].includes(monitorForm.status) && monitorForm.channels.length === 0)}
                            onClick={() => {
                              updateInstMonitorMutation.mutate(
                                {
                                  id: monitorDialog!.transfer.id,
                                  status: monitorForm.status,
                                  estimatedCompletionDate: monitorForm.estimatedCompletionDate || undefined,
                                  adminNotes: monitorForm.adminNotes,
                                  notifyClient: monitorForm.notifyClient,
                                  channels: monitorForm.channels,
                                  clientMessage: monitorForm.clientMessage.trim() || undefined,
                                  notificationSubject: monitorForm.notificationSubject.trim() || undefined,
                                },
                                { onSuccess: () => setMonitorDialog(null) },
                              );
                            }}
                          >
                            <Activity className="w-3.5 h-3.5 mr-1.5" />
                            Save Monitor Update
                          </Button>
                        </ShadDialogFooter>
                      </ShadDialogContent>
                    </ShadDialog>

                    <div className="space-y-3">
                      <AdminBulkBar
                        totalCount={instTransfers.length}
                        selectedCount={selectedInstIds.length}
                        allSelected={
                          instTransfers.length > 0 &&
                          instTransfers.every((t: any) => selectedInstIds.includes(t.id))
                        }
                        onToggleAll={() => {
                          const allIds = instTransfers.map((t: any) => t.id);
                          const allSelected = allIds.length > 0 && allIds.every((id: number) => selectedInstIds.includes(id));
                          setSelectedInstIds(allSelected ? [] : allIds);
                        }}
                        onClear={() => setSelectedInstIds([])}
                        onDeleteSelected={() =>
                          setBulkConfirm({
                            kind: "institutional_transfer",
                            ids: selectedInstIds,
                            label: "institutional transfer(s)",
                          })
                        }
                        isDeleting={bulkDeleteMutation.isPending}
                        label="transfer(s)"
                        testIdPrefix="inst-transfers"
                      />
                      {instTransfers.map((t: any) => {
                        const statusLabel: Record<string, string> = {
                          pending: "Pending",
                          under_review: "Under Review",
                          approved: "Liquidating",
                          liquidating: "Liquidating",
                          transfer_out: "Transfer Out",
                          completed: "Completed",
                          rejected: "Rejected",
                        };
                        const tone =
                          t.status === "completed" || t.status === "approved"
                            ? "emerald"
                            : t.status === "rejected"
                              ? "red"
                              : t.status === "under_review"
                                ? "sky"
                                : "amber";
                        return (
                          <div
                            key={t.id}
                            className="rounded-lg bg-[#080D15]/70 border border-[#1E293B] p-3.5 sm:p-4"
                            data-testid={`inst-transfer-admin-${t.id}`}
                          >
                            <div className="flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-4">
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2.5 flex-wrap">
                                  <Checkbox
                                    checked={selectedInstIds.includes(t.id)}
                                    onCheckedChange={(v) =>
                                      setSelectedInstIds((prev) =>
                                        v ? Array.from(new Set([...prev, t.id])) : prev.filter((id) => id !== t.id),
                                      )
                                    }
                                    aria-label={`Select institutional transfer IT-${t.id}`}
                                    data-testid={`checkbox-inst-transfer-${t.id}`}
                                  />
                                  <span className="text-white font-semibold font-mono text-sm">IT-{t.id}</span>
                                  <StatusLabel tone={tone}>{statusLabel[t.status] || t.status}</StatusLabel>
                                  <span className="text-xs text-slate-400">
                                    {t.transferType === "in-kind" ? "In-Kind" : "Cash"} ·{" "}
                                    {t.transferScope === "full" ? "Full" : `Partial CAD $${Number(t.partialAmount).toLocaleString()}`}
                                  </span>
                                </div>
                                <p className="text-slate-200 font-medium text-sm mt-1">{t.institutionName}</p>
                                <div className="text-xs text-slate-300 mt-1 space-y-0.5 break-words">
                                  <p>Destination: {t.institutionCountry ? destinationCountryName(t.institutionCountry) : "Country not supplied"}</p>
                                  <p>
                                    Receiving account / portfolio ID:{" "}
                                    <span className="font-mono break-all">{t.institutionAccountNumber}</span>
                                  </p>
                                  {t.destinationDetails && <p className="whitespace-pre-wrap text-slate-400">{t.destinationDetails}</p>}
                                </div>
                                <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 mt-1.5 text-xs text-slate-400">
                                  <span>
                                    Client:{" "}
                                    <button
                                      type="button"
                                      onClick={() => openClientProfile(t.userId)}
                                      className="text-slate-200 font-medium hover:text-emerald-300"
                                    >
                                      {t.userName}
                                    </button>
                                  </span>
                                  {t.userClientRef && <span className="font-mono text-emerald-300">[{t.userClientRef}]</span>}
                                  <span className="break-all sm:break-normal">{t.userEmail}</span>
                                  <span className="font-mono">· Acct #{t.accountId ?? "Full"}</span>
                                  <span className="font-mono tabular-nums">· {new Date(t.createdAt).toLocaleDateString("en-CA")}</span>
                                </div>
                                {t.estimatedCompletionDate && (
                                  <p className="text-xs text-emerald-400 mt-1 flex items-center gap-1">
                                    <Clock className="w-3 h-3" />
                                    Est. completion:{" "}
                                    {new Date(t.estimatedCompletionDate).toLocaleDateString("en-CA", {
                                      year: "numeric",
                                      month: "long",
                                      day: "numeric",
                                    })}
                                  </p>
                                )}
                                {t.adminNotes && <p className="text-xs text-slate-500 mt-1 italic">Note: {t.adminNotes}</p>}
                              </div>
                              <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 shrink-0 w-full sm:w-auto">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 gap-1.5 shrink-0 h-9 sm:h-8 text-xs whitespace-nowrap"
                                  data-testid={`button-update-monitor-${t.id}`}
                                  onClick={() => {
                                    const initialNotes = t.adminNotes || "";
                                    const draft = computeMonitorNotificationDraft(t, t.status, initialNotes);
                                    setMonitorForm({
                                      status: t.status,
                                      estimatedCompletionDate: t.estimatedCompletionDate
                                        ? new Date(t.estimatedCompletionDate).toISOString().split("T")[0]
                                        : "",
                                      adminNotes: initialNotes,
                                      notifyClient: true,
                                      channels: ["in_app", "email"],
                                      messageEdited: false,
                                      ...draft,
                                    });
                                    setMonitorDialog({ transfer: t });
                                  }}
                                >
                                  <Activity className="w-3.5 h-3.5" />
                                  Update Monitor
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 shrink-0 h-9 sm:h-8 text-xs whitespace-nowrap"
                                  data-testid={`button-delete-inst-transfer-${t.id}`}
                                  onClick={() =>
                                    setDeleteTarget({
                                      kind: "inst-transfer",
                                      id: t.id,
                                      title: `Delete institutional transfer IT-${t.id}?`,
                                      description: `Permanently delete institutional transfer request IT-${t.id} (${t.institutionName} · ${t.userName}) from the database.`,
                                    })
                                  }
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  Delete
                                </Button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* ── VIEW 6: WIRE & BENEFICIARIES ── */}
          {activeSection === "wire" && (
            <div className="space-y-6">
              <ShadDialog open={!!wireDialog} onOpenChange={o => { if (!o) setWireDialog(null); }}>
                <ShadDialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-lg max-h-[90vh] overflow-y-auto">
                  <ShadDialogHeader>
                    <ShadDialogTitle className="flex items-center gap-2 text-white">
                      <ArrowLeftRight className="w-4 h-4 text-emerald-400" />
                      Update Wire Transfer TXN-{wireDialog?.txn?.id}
                    </ShadDialogTitle>
                    <p className="text-slate-400 text-xs mt-1">
                      {wireDialog?.txn?.payeeName} · {wireDialog?.txn?.userName}
                    </p>
                  </ShadDialogHeader>
                  <div className="space-y-4 py-2">
                    <div className="space-y-2">
                      <p className="text-xs uppercase tracking-widest text-slate-400 font-semibold">Status</p>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { value: "pending", label: "Pending", color: "border-amber-500/40 text-amber-400" },
                          { value: "completed", label: "Completed", color: "border-emerald-500/40 text-emerald-400" },
                          { value: "failed", label: "Rejected", color: "border-rose-500/40 text-rose-400" },
                        ].map(opt => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setWireForm(f => {
                                const draft = computeWireNotificationDraft(wireDialog?.txn, opt.value, f.adminNotes);
                                return {
                                  ...f,
                                  status: opt.value,
                                  messageEdited: false,
                                  ...draft,
                                };
                              })
                            }
                            className={`rounded-lg border p-2.5 text-sm font-semibold transition-all ${
                              wireForm.status === opt.value
                                ? `${opt.color} bg-white/5`
                                : "border-[#1E293B] text-slate-400 hover:border-slate-500"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {wireForm.status === "failed" && (
                      <div className="space-y-1.5">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-300 block">
                          Quick Decline Presets
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {TRANSFER_DECLINE_REASON_PRESETS.map((preset) => {
                            const selected = wireForm.adminNotes.trim() === preset;
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() =>
                                  setWireForm(f => {
                                    const draft = computeWireNotificationDraft(wireDialog?.txn, f.status, preset);
                                    return {
                                      ...f,
                                      adminNotes: preset,
                                      messageEdited: false,
                                      ...draft,
                                    };
                                  })
                                }
                                className={`text-[11px] px-2.5 py-1 rounded border text-left transition-colors ${
                                  selected
                                    ? "border-amber-400 bg-amber-500/20 text-amber-100"
                                    : "border-slate-700 bg-[#080D15] text-slate-200 hover:border-amber-500/60 hover:text-amber-200"
                                }`}
                              >
                                {preset}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <label htmlFor="wire-admin-note" className="text-xs uppercase tracking-widest text-slate-400 font-semibold block">
                        {wireForm.status === "failed" ? "Decline Reason / Note" : "Confirmation Note"} <span className="normal-case text-slate-500">(optional)</span>
                      </label>
                      <Textarea
                        id="wire-admin-note"
                        value={wireForm.adminNotes}
                        onChange={e => {
                          const next = e.target.value;
                          setWireForm(f => {
                            const draft = !f.messageEdited
                              ? computeWireNotificationDraft(wireDialog?.txn, f.status, next)
                              : {};
                            return { ...f, adminNotes: next, ...draft };
                          });
                        }}
                        placeholder="e.g. Wire confirmed by compliance. Funds dispatched via SWIFT."
                        className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 resize-none min-h-[72px]"
                      />
                    </div>
                    {(wireForm.status === "completed" || wireForm.status === "failed") && (
                      <div className="rounded-lg border border-[#1E293B] bg-[#080D15]/80 p-3 space-y-3 text-xs">
                        <label className="flex items-center gap-2 text-slate-200 cursor-pointer font-medium">
                          <input
                            type="checkbox"
                            checked={wireForm.notifyClient}
                            onChange={e => setWireForm(f => ({ ...f, notifyClient: e.target.checked }))}
                          />
                          <span>Notify client with transfer details &amp; TXN-{wireDialog?.txn?.id}</span>
                        </label>
                        {wireForm.notifyClient && (
                          <div className="space-y-2.5 pt-1">
                            <div className="flex flex-wrap gap-3">
                              {WIRE_CHANNEL_OPTIONS.map((ch) => (
                                <label key={ch.value} className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={wireForm.channels.includes(ch.value)}
                                    onChange={() =>
                                      setWireForm(f => ({
                                        ...f,
                                        channels: f.channels.includes(ch.value)
                                          ? f.channels.filter(c => c !== ch.value)
                                          : [...f.channels, ch.value],
                                      }))
                                    }
                                  />
                                  <span>{ch.label}</span>
                                </label>
                              ))}
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 block">
                                Notification Subject <span className="text-slate-500 font-normal">(auto-updated by status/reason)</span>
                              </label>
                              <Input
                                value={wireForm.notificationSubject}
                                onChange={e => setWireForm(f => ({ ...f, notificationSubject: e.target.value }))}
                                placeholder="Auto-generated transfer subject"
                                className="h-8 bg-[#0E1623] border-[#1E293B] text-white text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <div className="flex items-center justify-between">
                                <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 block">
                                  Client-Facing Message <span className="text-amber-300 font-normal">(auto-features transfer details &amp; ref)</span>
                                </label>
                                {wireForm.messageEdited && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setWireForm(f => ({
                                        ...f,
                                        messageEdited: false,
                                        ...computeWireNotificationDraft(wireDialog?.txn, f.status, f.adminNotes),
                                      }))
                                    }
                                    className="text-[11px] text-amber-300 hover:underline"
                                  >
                                    Reset to Auto-Message
                                  </button>
                                )}
                              </div>
                              <Textarea
                                value={wireForm.clientMessage}
                                onChange={e =>
                                  setWireForm(f => ({
                                    ...f,
                                    clientMessage: e.target.value,
                                    messageEdited: true,
                                  }))
                                }
                                placeholder="Select a preset or status above to auto-generate message with transfer details..."
                                className="bg-[#0E1623] border-[#1E293B] text-white min-h-[120px] text-xs font-mono"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <ShadDialogFooter>
                    <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => setWireDialog(null)}>
                      Cancel
                    </Button>
                    <Button
                      className="bg-emerald-600 hover:bg-emerald-500 text-white"
                      disabled={updateWireMutation.isPending || (wireForm.notifyClient && (wireForm.status === "completed" || wireForm.status === "failed") && wireForm.channels.length === 0)}
                      onClick={() => {
                        updateWireMutation.mutate(
                          {
                            id: wireDialog!.txn.id,
                            status: wireForm.status,
                            adminNotes: wireForm.adminNotes,
                            notifyClient: wireForm.notifyClient,
                            channels: wireForm.channels,
                            clientMessage: wireForm.clientMessage.trim() || undefined,
                            notificationSubject: wireForm.notificationSubject.trim() || undefined,
                          },
                          { onSuccess: () => setWireDialog(null) },
                        );
                      }}
                    >
                      Save Update
                    </Button>
                  </ShadDialogFooter>
                </ShadDialogContent>
              </ShadDialog>

              <div className="rounded-xl border border-[#1E293B] bg-[#0E1623]">
                <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-[#1E293B] flex flex-wrap items-center gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <h2 className="text-sm font-semibold text-white">Beneficiary Approvals</h2>
                  {pendingPayeeCount > 0 && <StatusLabel tone="amber">{pendingPayeeCount} pending</StatusLabel>}
                </div>
                <div className="p-3.5 sm:p-5">
                  {payeesLoading ? (
                    <div className="flex items-center justify-center py-8 text-slate-400">
                      <RefreshCw className="w-4 h-4 animate-spin mr-2" />Loading…
                    </div>
                  ) : !Array.isArray(allPayees) || allPayees.length === 0 ? (
                    <p className="text-center text-slate-400 py-8 text-sm">No beneficiaries registered yet</p>
                  ) : (
                    <div className="space-y-2">
                      <AdminBulkBar
                        totalCount={allPayees.length}
                        selectedCount={selectedPayeeIds.length}
                        allSelected={
                          allPayees.length > 0 &&
                          allPayees.every((p: any) => selectedPayeeIds.includes(p.id))
                        }
                        onToggleAll={() => {
                          const allIds = allPayees.map((p: any) => p.id);
                          const allSelected = allIds.length > 0 && allIds.every((id: number) => selectedPayeeIds.includes(id));
                          setSelectedPayeeIds(allSelected ? [] : allIds);
                        }}
                        onClear={() => setSelectedPayeeIds([])}
                        onDeleteSelected={() =>
                          setBulkConfirm({
                            kind: "payee",
                            ids: selectedPayeeIds,
                            label: "beneficiary(ies)",
                          })
                        }
                        isDeleting={bulkDeleteMutation.isPending}
                        label="beneficiary(ies)"
                        testIdPrefix="payees"
                      />
                      {allPayees.map((p: any) => {
                        const isPending = p.status === "pending_approval";
                        const isApproved = p.status === "approved";
                        return (
                          <div
                            key={p.id}
                            className="rounded-lg border border-[#1E293B] bg-[#080D15]/70 p-3.5 flex flex-col sm:flex-row sm:items-center gap-3"
                            data-testid={`payee-admin-${p.id}`}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2.5 flex-wrap">
                                <Checkbox
                                  checked={selectedPayeeIds.includes(p.id)}
                                  onCheckedChange={(v) =>
                                    setSelectedPayeeIds((prev) =>
                                      v ? Array.from(new Set([...prev, p.id])) : prev.filter((id) => id !== p.id),
                                    )
                                  }
                                  aria-label={`Select beneficiary ${p.name}`}
                                  data-testid={`checkbox-payee-${p.id}`}
                                />
                                <span className="text-white font-semibold text-sm">{p.name}</span>
                                <StatusLabel tone="neutral">
                                  {p.type === "business" ? "Business" : "Individual"}
                                </StatusLabel>
                                <StatusLabel tone={isPending ? "amber" : isApproved ? "emerald" : "red"}>
                                  {isPending ? "Pending" : isApproved ? "Approved" : "Rejected"}
                                </StatusLabel>
                              </div>
                              <p className="text-slate-400 text-xs mt-0.5 font-mono break-all sm:break-normal">
                                {p.bankName || "—"} · IBAN ****{p.accountNumber?.slice(-4)} · SWIFT {p.routingNumber || "—"}
                              </p>
                              {(p.addressLine1 || p.city) && (
                                <p className="text-slate-300 text-xs mt-0.5">
                                  Address: {[p.addressLine1, p.addressLine2, p.city, p.stateProvince, p.postalCode].filter(Boolean).join(", ")}
                                </p>
                              )}
                              {p.type === "business" && (p.businessRegistrationId || p.contactPerson) && (
                                <p className="text-slate-400 text-[11px] mt-0.5">
                                  {p.businessRegistrationId ? `Reg ID: ${p.businessRegistrationId}` : ""}
                                  {p.businessRegistrationId && p.contactPerson ? " · " : ""}
                                  {p.contactPerson ? `Contact: ${p.contactPerson}` : ""}
                                </p>
                              )}
                              <p className="text-slate-400 text-xs mt-0.5">
                                Client:{" "}
                                <button
                                  type="button"
                                  onClick={() => openClientProfile(p.userId)}
                                  className="text-slate-200 hover:text-emerald-300"
                                >
                                  {p.userName}
                                </button>
                                {p.userClientRef && <span className="font-mono text-emerald-300 ml-1.5">[{p.userClientRef}]</span>}
                                <span className="ml-2 text-slate-500 font-mono">· {new Date(p.createdAt).toLocaleDateString("en-CA")}</span>
                              </p>
                            </div>
                            <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0 sm:flex-wrap w-full sm:w-auto">
                              {isPending ? (
                                <>
                                  <Button
                                    size="sm"
                                    className="bg-emerald-600 hover:bg-emerald-500 text-white gap-1 h-9 sm:h-8 text-xs whitespace-nowrap"
                                    disabled={approvePayeeMutation.isPending || rejectPayeeMutation.isPending}
                                    onClick={() => approvePayeeMutation.mutate(p.id)}
                                    data-testid={`button-approve-payee-${p.id}`}
                                  >
                                    <CheckCircle2 className="w-3 h-3" /> Approve
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 h-9 sm:h-8 text-xs whitespace-nowrap"
                                    disabled={approvePayeeMutation.isPending || rejectPayeeMutation.isPending}
                                    onClick={() => rejectPayeeMutation.mutate(p.id)}
                                    data-testid={`button-reject-payee-${p.id}`}
                                  >
                                    <XCircle className="w-3 h-3" /> Reject
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-slate-400 hover:text-white h-9 sm:h-8 text-xs shrink-0 whitespace-nowrap border border-[#1E293B] sm:border-transparent"
                                  onClick={() => approvePayeeMutation.mutate(p.id)}
                                >
                                  {isApproved ? "Re-approve" : "Approve"}
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-[#1E293B] text-slate-200 hover:bg-slate-800 h-9 sm:h-8 text-xs whitespace-nowrap"
                                onClick={() => {
                                  setEditingWirePayee(p);
                                  setEditWirePayeeForm({
                                    name: p.name || "",
                                    bankName: p.bankName || "",
                                    accountNumber: p.accountNumber || "",
                                    routingNumber: p.routingNumber || "",
                                    country:
                                      !p.country || p.country === "Domestic"
                                        ? "Domestic"
                                        : (resolveCountryIso(p.country) || "CA"),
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
                                }}
                              >
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 h-9 sm:h-8 text-xs whitespace-nowrap"
                                data-testid={`button-delete-payee-${p.id}`}
                                onClick={() =>
                                  setDeleteTarget({
                                    kind: "payee",
                                    id: p.id,
                                    title: `Delete beneficiary "${p.name}"?`,
                                    description: `Permanently delete saved beneficiary "${p.name}" (${p.bankName || "External"}) for ${p.userName}. Existing transactions keep their record with beneficiary link cleared.`,
                                  })
                                }
                              >
                                <Trash2 className="w-3 h-3" /> Delete
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-[#1E293B] bg-[#0E1623]">
                <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-[#1E293B] flex items-center gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-emerald-400" />
                  <h2 className="text-sm font-semibold text-white">Wire Disbursements</h2>
                </div>
                <div className="p-3.5 sm:p-5">
                  {wireLoading ? (
                    <div className="flex items-center justify-center py-8 text-slate-400">
                      <RefreshCw className="w-4 h-4 animate-spin mr-2" />Loading…
                    </div>
                  ) : !Array.isArray(wireTransfers) || wireTransfers.length === 0 ? (
                    <p className="text-center text-slate-400 py-8 text-sm">No wire disbursements submitted yet</p>
                  ) : (
                    <div className="space-y-2">
                      <AdminBulkBar
                        totalCount={wireTransfers.length}
                        selectedCount={selectedWireIds.length}
                        allSelected={
                          wireTransfers.length > 0 &&
                          wireTransfers.every((w: any) => selectedWireIds.includes(w.id))
                        }
                        onToggleAll={() => {
                          const allIds = wireTransfers.map((w: any) => w.id);
                          const allSelected = allIds.length > 0 && allIds.every((id: number) => selectedWireIds.includes(id));
                          setSelectedWireIds(allSelected ? [] : allIds);
                        }}
                        onClear={() => setSelectedWireIds([])}
                        onDeleteSelected={() => {
                          setBulkReverseBalance(true);
                          setBulkConfirm({
                            kind: "transaction",
                            ids: selectedWireIds,
                            label: "wire transfer(s)",
                            showReverseBalance: true,
                          });
                        }}
                        isDeleting={bulkDeleteMutation.isPending}
                        label="wire(s)"
                        testIdPrefix="wires"
                      />
                      {wireTransfers.map((t: any) => {
                        const wireDisplayCurrency = clientBalanceCurrency({ displayCurrency: t.displayCurrency });
                        return (
                          <div
                            key={t.id}
                            className="rounded-lg border border-[#1E293B] bg-[#080D15]/70 p-3.5 flex flex-col sm:flex-row sm:items-start gap-3"
                            data-testid={`wire-txn-admin-${t.id}`}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2.5 flex-wrap">
                                <Checkbox
                                  checked={selectedWireIds.includes(t.id)}
                                  onCheckedChange={(v) =>
                                    setSelectedWireIds((prev) =>
                                      v ? Array.from(new Set([...prev, t.id])) : prev.filter((id) => id !== t.id),
                                    )
                                  }
                                  aria-label={`Select wire WT-${t.id}`}
                                  data-testid={`checkbox-wire-${t.id}`}
                                />
                                <span className="text-white font-semibold text-sm font-mono">WT-{t.id}</span>
                                <StatusLabel tone={t.status === "completed" ? "emerald" : t.status === "failed" ? "red" : "amber"}>
                                  {t.status === "failed" ? "Rejected" : t.status}
                                </StatusLabel>
                              </div>
                              <p className="text-slate-200 text-sm mt-0.5">
                                To: {t.payeeName || "Beneficiary"}
                                {t.payeeCountry ? ` · ${t.payeeCountry}` : ""}
                                {t.payeeCurrency ? ` (${t.payeeCurrency})` : ""}
                              </p>
                              {t.description && <p className="text-slate-400 text-xs mt-0.5">{t.description}</p>}
                              <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs text-slate-400 mt-0.5">
                                <span>
                                  Client: <span className="text-slate-200">{t.userName}</span>
                                  {t.userClientRef && <span className="font-mono text-emerald-300 ml-1.5">[{t.userClientRef}]</span>}
                                </span>
                                <span className="font-mono tabular-nums">
                                  <strong className="text-white">{formatBalance(t.amount, wireDisplayCurrency)}</strong>
                                </span>
                                {t.status === "completed" && Array.isArray(t.cashPostings) && t.cashPostings.length > 0 && (
                                  (t.cashPostings as CashPosting[]).map((posting) => (
                                    <span
                                      key={posting.accountId}
                                      data-admin-balance-after={posting.accountId}
                                      className="font-mono tabular-nums text-slate-300"
                                    >
                                      Bal. after ({posting.accountName}):{" "}
                                      <strong className="text-emerald-300">
                                        {formatBalance(
                                          posting.balanceAfter,
                                          accountCurrency(
                                            { currency: posting.currency },
                                            { displayCurrency: wireDisplayCurrency },
                                          ),
                                        )}
                                      </strong>
                                    </span>
                                  ))
                                )}
                                {t.payeeRoutingNumber && (
                                  <span className="font-mono text-slate-300">SWIFT: {t.payeeRoutingNumber}</span>
                                )}
                                <span className="font-mono">{new Date(t.createdAt).toLocaleDateString("en-CA")}</span>
                              </div>
                              {t.adminNotes && <p className="text-slate-500 text-xs mt-1 italic">Note: {t.adminNotes}</p>}
                            </div>
                            <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0 w-full sm:w-auto">
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 gap-1.5 shrink-0 h-9 sm:h-8 text-xs whitespace-nowrap"
                                data-testid={`button-update-wire-${t.id}`}
                                onClick={() => {
                                  const initialNotes = t.adminNotes || "";
                                  const draft = computeWireNotificationDraft(t, t.status, initialNotes);
                                  setWireForm({
                                    status: t.status,
                                    adminNotes: initialNotes,
                                    notifyClient: true,
                                    channels: ["in_app", "email"],
                                    messageEdited: false,
                                    ...draft,
                                  });
                                  setWireDialog({ txn: t });
                                }}
                              >
                                <Activity className="w-3 h-3" /> Update
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-rose-500/40 text-rose-400 hover:bg-rose-500/10 gap-1 shrink-0 h-9 sm:h-8 text-xs whitespace-nowrap"
                                data-testid={`button-delete-wire-${t.id}`}
                                onClick={() => {
                                  setReverseWireBalance(t.status === "completed");
                                  setDeleteTarget({
                                    kind: "wire",
                                    id: t.id,
                                    title: `Delete wire disbursement WT-${t.id}?`,
                                    description: `Permanently delete wire transfer WT-${t.id} (${formatBalance(t.amount, wireDisplayCurrency)} to ${t.payeeName || "recipient"}) and linked audit entries.`,
                                    isCompletedTxn: t.status === "completed",
                                  });
                                }}
                              >
                                <Trash2 className="w-3 h-3" /> Delete
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ── VIEW 6B: HOLDINGS & CARDS CONTROL ── */}
          {activeSection === "holdings-cards" && (
            <HoldingsAndCardsPanel
              adminKey={adminKey}
              allUsers={Array.isArray(allUsers) ? allUsers : []}
              onOpenClient={openClientProfile}
            />
          )}

          {/* ── VIEW 6C: FIXED-TERM & LOCKED INVESTMENTS (7M+) ── */}
          {activeSection === "fixed-terms" && (
            <AdminFixedTermsPanel
              adminKey={adminKey}
              allUsers={Array.isArray(allUsers) ? allUsers : []}
              onOpenClient={openClientProfile}
            />
          )}

          {/* ── VIEW 6D: EARLY RELEASE GOVERNANCE & EXIT PENALTIES ── */}
          {activeSection === "early-release" && (
            <AdminEarlyReleasePanel
              adminKey={adminKey}
              allUsers={Array.isArray(allUsers) ? allUsers : []}
              onOpenClient={openClientProfile}
            />
          )}

          {/* ── VIEW 7: SERVICE & MANAGEMENT FEES ── */}
          {activeSection === "fees" && <AdminFees adminKey={adminKey} />}

          {/* ── VIEW 8: HISTORICAL BALANCES ── */}
          {activeSection === "historical-balances" && (
            <HistoricalBalances
              adminKey={adminKey}
              users={(Array.isArray(allUsers) ? allUsers : []).map((user: any) => ({
                id: user.id,
                name: user.clientRef ? `${user.name} [${user.clientRef}]` : user.name,
                email: user.email,
              }))}
            />
          )}

          {/* ── VIEW 2B: SELF-HOSTED KYC VERIFICATION QUEUE ── */}
          {activeSection === "kyc" && (
            <AdminKycPanel adminKey={adminKey} onOpenClientProfile={openClientProfile} />
          )}

          {/* ── VIEW 9: SECURITY, COMPLIANCE AUDIT & RECOVERY REQUESTS ── */}
          {activeSection === "security" && (
            <div className="space-y-6">
              <ComplianceAuditPanel adminKey={adminKey} />
              <AdminRecoveryRequests adminKey={adminKey} />
            </div>
          )}

          {/* ── VIEW 9B: SELF-HOSTED EMAIL, SMS & IN-APP NOTIFICATION CENTER ── */}
          {activeSection === "notifications" && (
            <NotificationCenterPanel
              adminKey={adminKey}
              users={(Array.isArray(allUsers) ? allUsers : []).map((user: any) => ({
                id: user.id,
                name: user.name,
                email: user.email,
                phoneNumber: user.phoneNumber ?? null,
                clientRef: user.clientRef ?? null,
              }))}
              defaultUserId={notifyTargetUserId}
              defaultSubTab={notifyDefaultTab}
            />
          )}

          {/* ── VIEW 9B: COMPLIANCE, AUTOMATION & FULFILLMENT HUB ── */}
          {activeSection === "operations" && (
            <AdminOperationsHub adminKey={adminKey} allUsers={allUsers} currentStaff={currentStaff} />
          )}

          {/* ── VIEW 10: PLATFORM & CLIENT UI CONTROLS ── */}
          {activeSection === "platform" && (
            <PlatformControlsPanel
              adminKey={adminKey}
              currentStaffId={currentStaff?.id ?? null}
              onDeleteStaff={s =>
                setDeleteTarget({
                  kind: "staff",
                  id: s.id,
                  title: `Delete staff administrator @${s.username}?`,
                  description: `Permanently delete staff account ${s.displayName} (@${s.username}) and terminate their active admin sessions. Historical posting text logs are preserved.`,
                })
              }
            />
          )}

          {/* ── VIEW 11: DEDICATED ADMIN SETTINGS & THEMES ── */}
          {activeSection === "admin-settings" && (
            <AdminSettingsPanel
              adminKey={adminKey}
              currentStaff={currentStaff}
              legacyKeyMode={legacyKeyMode}
              preferences={preferences}
              onUpdatePreferences={onUpdatePreferences}
              onStaffUpdated={onStaffUpdated}
              onNavigateSection={(sec) => navigateSection(sec)}
              onOpenStaffAccess={() => {
                setStaffDialogOpen(true);
                refetchStaff();
              }}
            />
          )}
        </main>
      </div>

      {/* Staff Access Dialog */}
      <ShadDialog open={staffDialogOpen} onOpenChange={setStaffDialogOpen}>
        <ShadDialogContent className="bg-[#0E1623] border-[#1E293B] text-white max-w-2xl max-h-[90dvh] overflow-y-auto">
          <ShadDialogHeader>
            <ShadDialogTitle className="flex items-center gap-2 text-white">
              <UserCheck className="w-4 h-4 text-emerald-400" />
              Staff Administrators, RBAC &amp; Security
            </ShadDialogTitle>
          </ShadDialogHeader>
          <div className="space-y-5 py-2">
            <p className="text-xs text-slate-400 leading-relaxed">
              Manage staff roles (Super Admin, Operations Maker, Compliance Approver, Read-Only Auditor), password resets, and authenticator 2FA resets. Direct postings require approval from a different active staff administrator.
            </p>

            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {staffLoading ? (
                <div className="flex items-center justify-center py-6 text-slate-400 text-xs">
                  <RefreshCw className="w-4 h-4 animate-spin mr-2" /> Loading staff…
                </div>
              ) : (Array.isArray(staffList) ? staffList : []).length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">No staff accounts created yet.</p>
              ) : (
                staffList.map((s: any) => {
                  const sRole = (s.role || "super_admin") as StaffRole;
                  return (
                    <div
                      key={s.id}
                      className="rounded-lg border border-[#1E293B] bg-[#080D15] px-3 py-2.5 space-y-2"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-white truncate">{s.displayName}</span>
                            <span className="text-xs font-mono text-slate-400">@{s.username}</span>
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                              {STAFF_ROLE_LABELS[sRole]?.label ?? sRole}
                            </span>
                            <span
                              className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                                s.twoFactorEnabled
                                  ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                                  : "bg-slate-800 text-slate-400 border-slate-700"
                              }`}
                            >
                              {s.twoFactorEnabled ? "2FA On" : "2FA Off"}
                            </span>
                            {currentStaff?.id === s.id && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">You</span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {s.active ? "Active" : "Deactivated"} · Added {new Date(s.createdAt).toLocaleDateString()}
                          </p>
                        </div>

                        {isSuperAdmin && (!currentStaff || currentStaff.id !== s.id) && (
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <select
                              value={sRole}
                              onChange={(e) =>
                                updateStaffRoleMutation.mutate({ id: s.id, role: e.target.value as StaffRole })
                              }
                              aria-label={`Role for ${s.username}`}
                              className="h-7 rounded border border-[#1E293B] bg-[#0E1623] px-2 text-[11px] text-slate-200"
                            >
                              {STAFF_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {STAFF_ROLE_LABELS[r].label}
                                </option>
                              ))}
                            </select>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setResetPwStaffId(resetPwStaffId === s.id ? null : s.id);
                                setResetPwValue("");
                              }}
                              className="h-7 text-[11px] border-[#1E293B] text-slate-300 hover:bg-slate-800"
                            >
                              Reset PW
                            </Button>
                            {s.twoFactorEnabled && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={resetStaff2faMutation.isPending}
                                onClick={() => resetStaff2faMutation.mutate(s.id)}
                                className="h-7 text-[11px] border-amber-500/40 text-amber-300 hover:bg-amber-500/10"
                              >
                                Reset 2FA
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={toggleStaffActiveMutation.isPending}
                              onClick={() => toggleStaffActiveMutation.mutate({ id: s.id, active: !s.active })}
                              className="h-7 text-[11px] border-[#1E293B] text-slate-300 hover:bg-slate-800"
                            >
                              {s.active ? "Deactivate" : "Reactivate"}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={deleteRecordMutation.isPending}
                              onClick={() =>
                                setDeleteTarget({
                                  kind: "staff",
                                  id: s.id,
                                  title: `Delete staff administrator @${s.username}?`,
                                  description: `Permanently delete staff account ${s.displayName} (@${s.username}) and terminate their active admin sessions. Historical posting text logs are preserved.`,
                                })
                              }
                              className="h-7 px-2 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10"
                              data-testid={`button-delete-staff-${s.id}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>

                      {resetPwStaffId === s.id && (
                        <div className="flex items-center gap-2 pt-1.5 border-t border-[#1E293B]">
                          <Input
                            type="password"
                            value={resetPwValue}
                            onChange={(e) => setResetPwValue(e.target.value)}
                            placeholder="New password (min 10 characters)"
                            className="h-8 bg-[#0E1623] border-[#1E293B] text-xs text-white flex-1"
                          />
                          <Button
                            size="sm"
                            disabled={resetPwValue.length < 10 || resetStaffPasswordMutation.isPending}
                            onClick={() =>
                              resetStaffPasswordMutation.mutate({ id: s.id, newPassword: resetPwValue })
                            }
                            className="h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                          >
                            {resetStaffPasswordMutation.isPending ? "Saving…" : "Set Password"}
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {isSuperAdmin && (
              <div className="border-t border-[#1E293B] pt-4 space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-300">Create Staff Administrator</p>
                {(() => {
                  const staffNameCheck = newStaffForm.displayName.trim()
                    ? validatePersonName(newStaffForm.displayName, { requireFullName: true, label: "Full name" })
                    : null;
                  const staffUserOk = !newStaffForm.username.trim() || /^[a-z0-9][a-z0-9._-]{2,31}$/i.test(newStaffForm.username.trim());
                  return (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label htmlFor="new-staff-display-name" className="sr-only">Full name</label>
                          <Input
                            id="new-staff-display-name"
                            name="displayName"
                            value={newStaffForm.displayName}
                            onChange={e => setNewStaffForm(f => ({ ...f, displayName: e.target.value }))}
                            placeholder="Full name (e.g. Alex Chen)"
                            className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 text-sm"
                            data-testid="input-new-staff-name"
                          />
                          {staffNameCheck && !staffNameCheck.valid && (
                            <p className="text-[11px] text-rose-400 mt-1">{staffNameCheck.message}</p>
                          )}
                        </div>
                        <div>
                          <label htmlFor="new-staff-username" className="sr-only">Username</label>
                          <Input
                            id="new-staff-username"
                            name="username"
                            value={newStaffForm.username}
                            onChange={e => setNewStaffForm(f => ({ ...f, username: e.target.value }))}
                            placeholder="Username (e.g. alex.chen)"
                            className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 text-sm"
                            data-testid="input-new-staff-username"
                          />
                          {!staffUserOk && (
                            <p className="text-[11px] text-rose-400 mt-1">3-32 letters, digits, dots, underscores, or hyphens.</p>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label htmlFor="new-staff-password" className="sr-only">Initial password</label>
                          <Input
                            id="new-staff-password"
                            name="password"
                            type="password"
                            value={newStaffForm.password}
                            onChange={e => setNewStaffForm(f => ({ ...f, password: e.target.value }))}
                            placeholder="Initial password (min 10 characters)"
                            className="bg-[#080D15] border-[#1E293B] text-white placeholder:text-slate-500 text-sm"
                            data-testid="input-new-staff-password"
                          />
                        </div>
                        <div>
                          <label htmlFor="new-staff-role" className="sr-only">Staff Role</label>
                          <select
                            id="new-staff-role"
                            value={newStaffForm.role}
                            onChange={(e) => setNewStaffForm(f => ({ ...f, role: e.target.value as StaffRole }))}
                            className="w-full h-9 rounded-md border border-[#1E293B] bg-[#080D15] px-2.5 text-sm text-white"
                            data-testid="select-new-staff-role"
                          >
                            {STAFF_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {STAFF_ROLE_LABELS[r].label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <Button
                        type="button"
                        disabled={
                          createStaffMutation.isPending ||
                          !validatePersonName(newStaffForm.displayName, { requireFullName: true }).valid ||
                          !/^[a-z0-9][a-z0-9._-]{2,31}$/i.test(newStaffForm.username.trim()) ||
                          newStaffForm.password.length < 10
                        }
                        onClick={() => createStaffMutation.mutate()}
                        className="w-full bg-emerald-600 hover:bg-emerald-500 text-white"
                        data-testid="button-create-staff"
                      >
                        {createStaffMutation.isPending ? (
                          <RefreshCw className="w-3.5 h-3.5 mr-2 animate-spin" />
                        ) : (
                          <UserPlus className="w-3.5 h-3.5 mr-2" />
                        )}
                        Create Staff Administrator
                      </Button>
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        </ShadDialogContent>
      </ShadDialog>

      {/* Reusable Permanent Delete Confirmation Dialog */}
      <ShadDialog open={!!deleteTarget} onOpenChange={o => { if (!o && !deleteRecordMutation.isPending) setDeleteTarget(null); }}>
        <ShadDialogContent className="bg-[#0E1623] border-rose-500/40 text-white max-w-md">
          <ShadDialogHeader>
            <ShadDialogTitle className="flex items-center gap-2 text-rose-300">
              <Trash2 className="w-4 h-4" />
              {deleteTarget?.title}
            </ShadDialogTitle>
          </ShadDialogHeader>
          <div className="space-y-4 py-2 text-xs">
            <p className="text-slate-300 leading-relaxed">{deleteTarget?.description}</p>
            {deleteTarget?.kind === "wire" && deleteTarget.isCompletedTxn && (
              <label
                htmlFor="delete-wire-reverse-balance"
                className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-slate-200 cursor-pointer"
              >
                <input
                  id="delete-wire-reverse-balance"
                  name="delete-wire-reverse-balance"
                  type="checkbox"
                  checked={reverseWireBalance}
                  onChange={e => setReverseWireBalance(e.target.checked)}
                  className="mt-0.5"
                />
                <span>Also reverse balance impact on affected account(s) if completed.</span>
              </label>
            )}
          </div>
          <ShadDialogFooter>
            <Button
              variant="ghost"
              className="text-slate-400 hover:text-white"
              disabled={deleteRecordMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              className="bg-rose-600 hover:bg-rose-500 text-white"
              disabled={deleteRecordMutation.isPending}
              data-testid="button-confirm-admin-delete"
              onClick={() => deleteTarget && deleteRecordMutation.mutate(deleteTarget)}
            >
              {deleteRecordMutation.isPending ? "Deleting…" : "Delete Permanently"}
            </Button>
          </ShadDialogFooter>
        </ShadDialogContent>
      </ShadDialog>

      <AdminBulkConfirmDialog
        open={Boolean(bulkConfirm)}
        onOpenChange={(open) => {
          if (!open) setBulkConfirm(null);
        }}
        count={bulkConfirm?.ids.length ?? 0}
        entityLabel={bulkConfirm?.label ?? "record(s)"}
        showReverseBalanceOption={Boolean(bulkConfirm?.showReverseBalance)}
        reverseBalance={bulkReverseBalance}
        onReverseBalanceChange={setBulkReverseBalance}
        onConfirm={() => bulkConfirm && bulkDeleteMutation.mutate(bulkConfirm)}
        isPending={bulkDeleteMutation.isPending}
      />

      <DeletedArchiveModal
        open={archiveModalOpen}
        onOpenChange={setArchiveModalOpen}
        adminKey={adminKey}
        toast={toast}
      />

      {/* Edit Beneficiary Dialog (Wire & Compliance View) */}
      <ShadDialog open={Boolean(editingWirePayee)} onOpenChange={(o) => !o && setEditingWirePayee(null)}>
        <ShadDialogContent className="bg-[#0E1623] border-[#1E293B] text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <ShadDialogHeader>
            <ShadDialogTitle className="text-base font-semibold">Edit Beneficiary Details &amp; Address</ShadDialogTitle>
          </ShadDialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-slate-300">Entity Type</label>
                <select
                  value={editWirePayeeForm.type}
                  onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, type: e.target.value as any }))}
                  className="w-full h-9 rounded border border-[#1E293B] bg-[#080D15] px-2.5 text-white"
                >
                  <option value="individual">Individual</option>
                  <option value="business">Business</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-slate-300">Status</label>
                <select
                  value={editWirePayeeForm.status}
                  onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, status: e.target.value as any }))}
                  className="w-full h-9 rounded border border-[#1E293B] bg-[#080D15] px-2.5 text-white"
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
                <Input value={editWirePayeeForm.name} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, name: e.target.value }))} className="h-9 bg-[#080D15] border-[#1E293B] text-white" />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300">Receiving Bank</label>
                <Input value={editWirePayeeForm.bankName} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, bankName: e.target.value }))} className="h-9 bg-[#080D15] border-[#1E293B] text-white" />
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-slate-300">Account / IBAN</label>
                <Input value={editWirePayeeForm.accountNumber} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, accountNumber: e.target.value }))} className="h-9 bg-[#080D15] border-[#1E293B] text-white font-mono" />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300">Routing / SWIFT</label>
                <Input value={editWirePayeeForm.routingNumber} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, routingNumber: e.target.value }))} className="h-9 bg-[#080D15] border-[#1E293B] text-white font-mono" />
              </div>
            </div>
            <div className="space-y-2 pt-2 border-t border-[#1E293B]">
              <label className="text-slate-300 font-medium block">Physical Street Address (No P.O. Box)</label>
              <select
                value={editWirePayeeForm.country}
                onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, country: e.target.value }))}
                aria-label="Beneficiary country"
                className="w-full h-8 rounded border border-[#1E293B] bg-[#080D15] px-2.5 text-white text-xs"
              >
                <option value="Domestic">
                  Domestic ({destinationCountryName(currencyToDefaultCountryIso(editingWirePayee?.currency || "CAD"))})
                </option>
                {DESTINATION_COUNTRIES.map((iso) => (
                  <option key={iso} value={iso}>
                    {destinationCountryName(iso)}
                  </option>
                ))}
              </select>
              <AddressLookupInput
                variant="admin"
                value={editWirePayeeForm.addressLine1}
                country={editWirePayeeForm.country === "Domestic" ? null : editWirePayeeForm.country}
                fallbackCurrency={editingWirePayee?.currency || "CAD"}
                existingLine2={editWirePayeeForm.addressLine2}
                onChange={(val) => setEditWirePayeeForm((f) => ({ ...f, addressLine1: val }))}
                onSelectAddress={(parts) =>
                  setEditWirePayeeForm((f) => ({
                    ...f,
                    addressLine1: parts.line1,
                    addressLine2: parts.line2 ?? f.addressLine2,
                    city: parts.city || f.city,
                    stateProvince: parts.region ?? f.stateProvince,
                    postalCode: parts.postalCode || f.postalCode,
                  }))
                }
                placeholder="Paste full address or type street address"
                className="h-8 bg-[#080D15] border-[#1E293B] text-white"
              />
              <div className="grid grid-cols-2 gap-2">
                <Input placeholder="Suite / Unit" value={editWirePayeeForm.addressLine2} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, addressLine2: e.target.value }))} className="h-8 bg-[#080D15] border-[#1E293B] text-white" />
                <Input placeholder="City" value={editWirePayeeForm.city} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, city: e.target.value }))} className="h-8 bg-[#080D15] border-[#1E293B] text-white" />
                <Input placeholder="State / Province" value={editWirePayeeForm.stateProvince} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, stateProvince: e.target.value }))} className="h-8 bg-[#080D15] border-[#1E293B] text-white" />
                <Input placeholder="Postal / ZIP Code" value={editWirePayeeForm.postalCode} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, postalCode: e.target.value }))} className="h-8 bg-[#080D15] border-[#1E293B] text-white font-mono" />
              </div>
              {editWirePayeeForm.type === "business" && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Input placeholder="Business Reg / Tax ID" value={editWirePayeeForm.businessRegistrationId} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, businessRegistrationId: e.target.value }))} className="h-8 bg-[#080D15] border-[#1E293B] text-white font-mono" />
                  <Input placeholder="Contact Person" value={editWirePayeeForm.contactPerson} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, contactPerson: e.target.value }))} className="h-8 bg-[#080D15] border-[#1E293B] text-white" />
                </div>
              )}
              <Input placeholder="Admin compliance notes" value={editWirePayeeForm.adminNotes} onChange={(e) => setEditWirePayeeForm((f) => ({ ...f, adminNotes: e.target.value }))} className="h-8 bg-[#080D15] border-[#1E293B] text-white" />
            </div>
          </div>
          <ShadDialogFooter>
            <Button variant="ghost" className="text-slate-400 hover:text-white" onClick={() => setEditingWirePayee(null)}>Cancel</Button>
            <Button
              disabled={updateWirePayeeMutation.isPending}
              onClick={() =>
                editingWirePayee &&
                updateWirePayeeMutation.mutate({
                  id: editingWirePayee.id,
                  patch: {
                    name: editWirePayeeForm.name.trim(),
                    bankName: editWirePayeeForm.bankName.trim(),
                    accountNumber: editWirePayeeForm.accountNumber.trim(),
                    routingNumber: editWirePayeeForm.routingNumber.trim(),
                    country:
                      editWirePayeeForm.country === "Domestic"
                        ? "Domestic"
                        : destinationCountryName(editWirePayeeForm.country),
                    type: editWirePayeeForm.type,
                    status: editWirePayeeForm.status,
                    addressLine1: editWirePayeeForm.addressLine1.trim() || null,
                    addressLine2: editWirePayeeForm.addressLine2.trim() || null,
                    city: editWirePayeeForm.city.trim() || null,
                    stateProvince: editWirePayeeForm.stateProvince.trim() || null,
                    postalCode: editWirePayeeForm.postalCode.trim() || null,
                    businessRegistrationId: editWirePayeeForm.businessRegistrationId.trim() || null,
                    contactPerson: editWirePayeeForm.contactPerson.trim() || null,
                    adminNotes: editWirePayeeForm.adminNotes.trim() || null,
                  },
                })
              }
              className="bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {updateWirePayeeMutation.isPending ? "Saving…" : "Save Beneficiary"}
            </Button>
          </ShadDialogFooter>
        </ShadDialogContent>
      </ShadDialog>
    </div>
  );
}

// ─── Admin Page (entry point) ─────────────────────────────────────────────────
export default function AdminPage() {
  const [session, setSession] = useState<AdminAuthSession | null>(null);
  const [preferences, setPreferences] = useState<AdminPreferences>(() => loadStoredAdminPreferences());

  useEffect(() => {
    document.documentElement.setAttribute("data-admin-portal-theme", preferences.theme);
    document.documentElement.setAttribute("data-admin-portal-fontsize", preferences.fontSize);
    document.documentElement.setAttribute("data-admin-portal-selector", preferences.selectorStyle);
    return () => {
      document.documentElement.removeAttribute("data-admin-portal-theme");
      document.documentElement.removeAttribute("data-admin-portal-fontsize");
      document.documentElement.removeAttribute("data-admin-portal-selector");
    };
  }, [preferences.theme, preferences.fontSize, preferences.selectorStyle]);

  const handleUpdatePreferences = useCallback((next: AdminPreferences) => {
    const normalized = normalizeAdminPreferences(next);
    setPreferences(normalized);
    saveStoredAdminPreferences(normalized);
  }, []);

  const handleLogin = (nextSession: AdminAuthSession) => {
    if (nextSession.preferences) {
      handleUpdatePreferences(nextSession.preferences);
    }
    setSession(nextSession);
  };

  const handleStaffUpdated = useCallback((updated: AdminStaff) => {
    setSession(prev => (prev ? { ...prev, staff: updated } : prev));
  }, []);

  const handleLogout = () => {
    setSession(null);
  };

  if (!session) {
    return (
      <AdminLogin
        onLogin={handleLogin}
        theme={preferences.theme}
        fontSize={preferences.fontSize}
        selectorStyle={preferences.selectorStyle}
        onSelectTheme={(theme) => handleUpdatePreferences({ ...preferences, theme })}
      />
    );
  }

  return (
    <AdminDashboard
      adminKey={session.token}
      currentStaff={session.staff}
      legacyKeyMode={session.legacyKeyMode}
      preferences={preferences}
      onUpdatePreferences={handleUpdatePreferences}
      onStaffUpdated={handleStaffUpdated}
      onLogout={handleLogout}
    />
  );
}

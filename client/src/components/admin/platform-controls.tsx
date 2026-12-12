import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CLIENT_FONT_SIZES,
  DEFAULT_PLATFORM_SETTINGS,
  SITE_THEMES,
  TOTP_TOLERANCE_SECONDS_OPTIONS,
  type ClientFontSize,
  type NoticeSeverity,
  type PlatformSettings,
  type SiteThemeId,
} from "@shared/client-controls";
import { applySiteTheme, SITE_THEME_DEFINITIONS } from "@/lib/site-theme";
import { VeritasLogo } from "@/components/veritas-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { adminFetch, StatusLabel } from "./admin-status";
import { validateEntityName, validatePersonName, validateStrictEmail } from "@shared/banking-validation";
import {
  Building2,
  Check,
  Clock,
  Megaphone,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Trash2,
  UserPlus,
  Wrench,
} from "lucide-react";

type StaffMember = {
  id: number;
  username: string;
  displayName: string;
  active: boolean;
  createdAt: string;
};

type PlatformControlsProps = {
  adminKey: string;
  currentStaffId: number | null;
  onDeleteStaff?: (staff: StaffMember) => void;
};

export function PlatformControlsPanel({
  adminKey,
  currentStaffId,
  onDeleteStaff,
}: PlatformControlsProps) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const settingsQuery = useQuery<PlatformSettings>({
    queryKey: ["/api/admin/platform-settings"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/platform-settings", adminKey);
      if (!res.ok) throw new Error("Failed to load platform settings");
      return res.json();
    },
  });

  const staffQuery = useQuery<StaffMember[]>({
    queryKey: ["/api/admin/staff"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/staff", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const [draft, setDraft] = useState<PlatformSettings>(DEFAULT_PLATFORM_SETTINGS);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (settingsQuery.data && !dirty) {
      setDraft(settingsQuery.data);
      applySiteTheme(settingsQuery.data.siteTheme, true);
    }
  }, [settingsQuery.data, dirty]);

  const updateDraft = <K extends keyof PlatformSettings>(key: K, value: PlatformSettings[K]) => {
    setDirty(true);
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleSelectSiteTheme = (themeId: SiteThemeId) => {
    updateDraft("siteTheme", themeId);
    applySiteTheme(themeId, true);
  };

  const saveMutation = useMutation({
    mutationFn: async (payload: PlatformSettings) => {
      const res = await adminFetch("/api/admin/platform-settings", adminKey, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to save platform settings");
      return data;
    },
    onSuccess: (data) => {
      setDirty(false);
      if (data?.settings) {
        setDraft(data.settings);
        if (data.settings.siteTheme) {
          applySiteTheme(data.settings.siteTheme, true);
        }
      }
      qc.invalidateQueries({ queryKey: ["/api/admin/platform-settings"] });
      qc.invalidateQueries({ queryKey: ["/api/client/controls"] });
      toast({
        title: "Platform controls saved",
        description: "Global client portal palette, 2FA expiration policy, and feature switches updated.",
      });
    },
    onError: (err: any) => {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    },
  });

  // Inline Staff Creation & Toggle
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const advisorEmailCheck = validateStrictEmail(draft.advisorEmail || "");
  const portalNameCheck = validateEntityName(draft.portalName || "", "Portal brand name");
  const staffNameCheck = newDisplayName.trim()
    ? validatePersonName(newDisplayName, { requireFullName: true, label: "Staff display name" })
    : null;
  const staffUsernameValid = !newUsername.trim() || /^[a-z0-9][a-z0-9._-]{2,31}$/i.test(newUsername.trim());

  const createStaffMutation = useMutation({
    mutationFn: async () => {
      const nameRes = validatePersonName(newDisplayName, { requireFullName: true, label: "Staff display name" });
      if (!nameRes.valid) throw new Error(nameRes.message);
      if (!/^[a-z0-9][a-z0-9._-]{2,31}$/i.test(newUsername.trim())) {
        throw new Error("Username must be 3–32 characters (letters, digits, dot, underscore, or hyphen).");
      }
      if (newPassword.length < 10) {
        throw new Error("Staff password must be at least 10 characters.");
      }
      const res = await adminFetch("/api/admin/staff", adminKey, {
        method: "POST",
        body: JSON.stringify({
          username: newUsername.trim().toLowerCase(),
          displayName: nameRes.normalized,
          password: newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to create staff admin");
      return data;
    },
    onSuccess: (created) => {
      setNewUsername("");
      setNewDisplayName("");
      setNewPassword("");
      qc.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/auth/status"] });
      toast({
        title: "Administrator created",
        description: `${created.displayName} (@${created.username}) can now sign in.`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Could not add staff", description: err.message, variant: "destructive" });
    },
  });

  const toggleStaffMutation = useMutation({
    mutationFn: async ({ id, active }: { id: number; active: boolean }) => {
      const res = await adminFetch(`/api/admin/staff/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({ active }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update staff status");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/staff"] });
    },
    onError: (err: any) => {
      toast({ title: "Update failed", description: err.message, variant: "destructive" });
    },
  });

  const globalModules: Array<{
    key: keyof PlatformSettings;
    title: string;
    description: string;
  }> = [
    {
      key: "applicationsOpen",
      title: "Public Client Applications",
      description: "Allow prospective clients to submit new onboarding applications.",
    },
    {
      key: "accountOpeningEnabled",
      title: "New Account Opening Requests",
      description: "Allow clients to apply for additional Brokerage, IRA, or Trust accounts.",
    },
    {
      key: "wiresFeatureEnabled",
      title: "Domestic & International Wires",
      description: "Enable wire transfers and beneficiary management across the client portal.",
    },
    {
      key: "institutionalTransfersEnabled",
      title: "Institutional Custody Transfers",
      description: "Enable ACAT / rollover transfer submissions on the Transfers page.",
    },
    {
      key: "cardsFeatureEnabled",
      title: "Wealth Cards Module",
      description: "Expose the Cards navigation section and card management workspace.",
    },
    {
      key: "investmentsFeatureEnabled",
      title: "Investments & Portfolio Custody",
      description: "Expose the Investments route and holdings tables in client navigation.",
    },
    {
      key: "fixedTermsFeatureEnabled",
      title: "Fixed-Term & Locked Investments (7M+)",
      description: "Expose the Fixed Terms & Locked Investments catalog and client positions workspace.",
    },
    {
      key: "fixedTermSubscriptionsEnabled",
      title: "Client Fixed-Term Subscriptions",
      description: "Allow clients to lock funds into 7M–30Y fixed-term agreements directly from the portal.",
    },
    {
      key: "marketTradingEnabled",
      title: "Live Equity & ETF Order Execution",
      description: "Permit live buy/sell orders when enabled on both platform and client level.",
    },
    {
      key: "liveMarketValuationEnabled",
      title: "Live Mark-to-Market Portfolio Valuation",
      description: "Continuously revalue listed equity & ETF holdings using live market prices and FX rates while leaving private/custom holdings and cash ledgers untouched.",
    },
    {
      key: "clientSecurityActivityEnabled",
      title: "Client Recent Security Activity Feed",
      description: "Allow clients to view their own sign-in and 2FA history in Security Settings (admin logs are always excluded).",
    },
    {
      key: "clientSecurityActivityShowDeviceMeta",
      title: "Show IP & Device Metadata in Client Security Activity",
      description: "Include browser, device summary, IP address, and approximate region on client-visible security events.",
    },
  ];

  return (
    <div className="space-y-6" data-testid="admin-platform-controls">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0E1623] px-3.5 sm:px-5 py-3.5 sm:py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-white">Global Platform &amp; Feature Controls</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Master kill-switches, maintenance mode, global client banners, portal branding, and staff administrators.
          </p>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 w-full sm:w-auto shrink-0">
          {dirty && (
            <div className="col-span-2 sm:col-span-1">
              <StatusLabel tone="amber">Unsaved changes</StatusLabel>
            </div>
          )}
          <Button
            size="sm"
            variant="outline"
            className="border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs w-full sm:w-auto"
            onClick={() => {
              setDirty(false);
              if (settingsQuery.data) {
                setDraft(settingsQuery.data);
                applySiteTheme(settingsQuery.data.siteTheme, true);
              }
            }}
            disabled={!dirty || saveMutation.isPending}
          >
            Reset
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (!portalNameCheck.valid) {
                toast({ title: "Invalid Portal Name", description: portalNameCheck.message, variant: "destructive" });
                return;
              }
              if (!advisorEmailCheck.valid) {
                toast({ title: "Invalid Advisor Email", description: advisorEmailCheck.message, variant: "destructive" });
                return;
              }
              saveMutation.mutate({
                ...draft,
                portalName: portalNameCheck.normalized,
                advisorEmail: advisorEmailCheck.normalized,
              });
            }}
            disabled={saveMutation.isPending || !portalNameCheck.valid || !advisorEmailCheck.valid}
            data-testid="button-save-platform-settings"
            className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium gap-1.5 w-full sm:w-auto"
          >
            {saveMutation.isPending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            Save Settings
          </Button>
        </div>
      </div>

      {/* Site-Wide Banking Color Palette Switcher */}
      <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden" data-testid="section-site-theme-switcher">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 sm:px-5 py-3.5 border-b border-slate-800">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <Palette className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-white">Site-Wide Banking Color Palette</h3>
              <p className="text-[11px] text-slate-400">
                Applies live across Homepage, Company, Sign-In, Sidebar Navigation, and the entire Client Wealth Portal.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
            {settingsQuery.data?.siteTheme && settingsQuery.data.siteTheme !== draft.siteTheme && (
              <StatusLabel tone="amber">Live preview (unsaved)</StatusLabel>
            )}
            <Button
              size="sm"
              type="button"
              onClick={() => saveMutation.mutate(draft)}
              disabled={saveMutation.isPending}
              data-testid="button-apply-save-theme"
              className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs h-8 gap-1.5 w-full sm:w-auto"
            >
              {saveMutation.isPending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              Apply &amp; Save Theme
            </Button>
          </div>
        </div>
        <div className="p-3.5 sm:p-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {SITE_THEMES.map((themeId) => {
            const def = SITE_THEME_DEFINITIONS[themeId];
            const selected = draft.siteTheme === themeId;
            return (
              <button
                key={themeId}
                type="button"
                onClick={() => handleSelectSiteTheme(themeId)}
                data-testid={`button-site-theme-${themeId}`}
                className={`text-left rounded-lg border p-3.5 transition-all flex flex-col justify-between gap-3 ${
                  selected
                    ? "border-emerald-500 bg-emerald-950/25 ring-1 ring-emerald-500/40"
                    : "border-slate-800 bg-slate-950/50 hover:border-slate-700 hover:bg-slate-900/50"
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                      {def.numberLabel}
                    </span>
                    {selected && (
                      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-600 text-white">
                        <Check className="w-2.5 h-2.5" /> Active
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div
                      className="h-9 w-9 rounded-md flex items-center justify-center border border-white/10 shrink-0"
                      style={{ backgroundColor: def.swatches.brand }}
                      title={`${def.label} — Dark surface logo`}
                    >
                      <VeritasLogo themeOverride={themeId} tone="on-dark" decorative className="w-6 h-6" />
                    </div>
                    <div
                      className="h-9 w-9 rounded-md flex items-center justify-center border border-slate-300/60 shrink-0"
                      style={{ backgroundColor: def.swatches.canvas }}
                      title={`${def.label} — Light canvas logo`}
                    >
                      <VeritasLogo themeOverride={themeId} tone="on-light" decorative className="w-6 h-6" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white leading-snug">{def.label}</div>
                      <div className="text-[11px] font-medium text-slate-300 truncate">{def.subtitle}</div>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">{def.description}</p>
                </div>
                <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5" aria-label={`${def.label} color swatches`}>
                    {(["brand", "canvas", "card", "accent", "muted"] as const).map((swatchKey) => (
                      <span
                        key={swatchKey}
                        title={`${swatchKey}: ${def.swatches[swatchKey]}`}
                        className="h-4 w-4 rounded-sm border border-slate-600/60 shadow-xs"
                        style={{ backgroundColor: def.swatches[swatchKey] }}
                      />
                    ))}
                  </div>
                  <span className="font-mono text-[10px] text-slate-400">{def.swatches.brand}</span>
                </div>
              </button>
            );
          })}
        </div>
        <div className="px-3.5 sm:px-5 py-4 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-950/40">
          <div>
            <p className="text-xs font-semibold text-white">Client Portal Default Font Size &amp; Readability</p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Sets the default text scale across the Client Wealth Portal for clearer, more visible banking screens.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Client portal default font size">
            {CLIENT_FONT_SIZES.map((sz: ClientFontSize) => {
              const isSelected = draft.clientFontSize === sz;
              return (
                <button
                  key={sz}
                  type="button"
                  onClick={() => updateDraft("clientFontSize", sz)}
                  data-testid={`button-client-font-size-${sz}`}
                  className={`rounded-md border px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                    isSelected
                      ? "border-emerald-500 bg-emerald-600 text-white"
                      : "border-slate-700 bg-slate-900/70 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  {sz}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Global Two-Factor Authentication (2FA) Code Expiration Policy */}
      <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden" data-testid="section-global-2fa-policy">
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 sm:px-5 py-3.5 border-b border-slate-800">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <Clock className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-white">Global 2FA Code Expiration &amp; Verification Policy</h3>
              <p className="text-[11px] text-slate-400">
                Platform-wide defaults for authenticator code validity windows, login code expiry, setup expiry, and verified session lifetime.
              </p>
            </div>
          </div>
          <span className="font-mono text-xs text-slate-400">
            Active TOTP window: ±{draft.twoFactorCodeToleranceSeconds}s
          </span>
        </div>
        <div className="p-3.5 sm:p-5 space-y-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <label className="text-xs font-medium text-white block">
                  Authenticator 6-Digit Code Validity Window (TOTP Tolerance)
                </label>
                <p className="text-[11px] text-slate-400">
                  Controls how long a rotated 6-digit authenticator code remains accepted during sign-in &amp; 2FA confirmation (30s strict – 300s max).
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-emerald-400">
                ±{draft.twoFactorCodeToleranceSeconds} seconds
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {TOTP_TOLERANCE_SECONDS_OPTIONS.map((seconds) => {
                const isSelected = draft.twoFactorCodeToleranceSeconds === seconds;
                const label =
                  seconds === 30
                    ? "30s (Strict ±1 step)"
                    : seconds === 60
                      ? "60s (Standard)"
                      : seconds === 300
                        ? "300s (Max ±5 min)"
                        : `${seconds}s`;
                return (
                  <button
                    key={seconds}
                    type="button"
                    onClick={() => updateDraft("twoFactorCodeToleranceSeconds", seconds)}
                    data-testid={`button-totp-tolerance-${seconds}`}
                    className={`rounded-md border px-3 py-1.5 text-xs font-mono transition-colors ${
                      isSelected
                        ? "border-emerald-500 bg-emerald-600 text-white font-semibold"
                        : "border-slate-700 bg-slate-900/70 text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3 pt-4 border-t border-slate-800">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300 block">Default Login 2FA Challenge Expiry</label>
              <select
                value={draft.defaultMfaChallengeTtlMinutes}
                onChange={(e) => updateDraft("defaultMfaChallengeTtlMinutes", Number(e.target.value))}
                data-testid="select-global-mfa-challenge-ttl"
                className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white font-mono"
              >
                {![1, 2, 5, 10, 15, 30, 60, 120, 240, 720, 1440].includes(draft.defaultMfaChallengeTtlMinutes) && (
                  <option value={draft.defaultMfaChallengeTtlMinutes}>
                    {draft.defaultMfaChallengeTtlMinutes} min (Custom)
                  </option>
                )}
                <option value={1}>1 min (High Security)</option>
                <option value={2}>2 min</option>
                <option value={5}>5 min (Standard)</option>
                <option value={10}>10 min</option>
                <option value={15}>15 min</option>
                <option value={30}>30 min</option>
                <option value={60}>1 hour</option>
                <option value={120}>2 hours</option>
                <option value={240}>4 hours</option>
                <option value={720}>12 hours</option>
                <option value={1440}>24 hours</option>
              </select>
              <p className="text-[11px] text-slate-400">Time to submit 2FA code after password login.</p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300 block">Default 2FA Enrollment Setup Expiry</label>
              <select
                value={draft.defaultMfaSetupTtlMinutes}
                onChange={(e) => updateDraft("defaultMfaSetupTtlMinutes", Number(e.target.value))}
                data-testid="select-global-mfa-setup-ttl"
                className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white font-mono"
              >
                {![2, 5, 10, 30, 60, 360, 1440, 4320, 10080].includes(draft.defaultMfaSetupTtlMinutes) && (
                  <option value={draft.defaultMfaSetupTtlMinutes}>
                    {draft.defaultMfaSetupTtlMinutes} min (Custom)
                  </option>
                )}
                <option value={2}>2 min (Strict)</option>
                <option value={5}>5 min</option>
                <option value={10}>10 min (Standard)</option>
                <option value={30}>30 min</option>
                <option value={60}>1 hour</option>
                <option value={360}>6 hours</option>
                <option value={1440}>24 hours</option>
                <option value={4320}>72 hours (3 days)</option>
                <option value={10080}>7 days</option>
              </select>
              <p className="text-[11px] text-slate-400">QR scan &amp; confirmation expiry window.</p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300 block">Default Verified 2FA Session Lifetime</label>
              <select
                value={draft.defaultMfaSessionTtlHours}
                onChange={(e) => updateDraft("defaultMfaSessionTtlHours", Number(e.target.value))}
                data-testid="select-global-mfa-session-ttl"
                className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white font-mono"
              >
                {![1, 4, 8, 12, 24, 72, 168, 336, 720].includes(draft.defaultMfaSessionTtlHours) && (
                  <option value={draft.defaultMfaSessionTtlHours}>
                    {draft.defaultMfaSessionTtlHours} hours (Custom)
                  </option>
                )}
                <option value={1}>1 hour (Strict)</option>
                <option value={4}>4 hours</option>
                <option value={8}>8 hours (Standard)</option>
                <option value={12}>12 hours</option>
                <option value={24}>24 hours</option>
                <option value={72}>72 hours (3 days)</option>
                <option value={168}>7 days</option>
                <option value={336}>14 days</option>
                <option value={720}>30 days</option>
              </select>
              <p className="text-[11px] text-slate-400">Maximum verified session duration before re-auth.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Master Module Switches */}
      <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
        <div className="flex items-center gap-2.5 px-3.5 sm:px-5 py-3.5 border-b border-slate-800">
          <Sliders className="w-4 h-4 text-emerald-400 shrink-0" />
          <h3 className="text-sm font-semibold text-white">Master Client UI Modules</h3>
        </div>
        <div className="divide-y divide-slate-800/80">
          {globalModules.map((mod) => {
            const enabled = Boolean(draft[mod.key]);
            return (
              <div
                key={String(mod.key)}
                className="flex items-start sm:items-center justify-between gap-3 sm:gap-4 px-3.5 sm:px-5 py-3.5 hover:bg-slate-900/40 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-white">{mod.title}</span>
                    <StatusLabel tone={enabled ? "emerald" : "neutral"}>
                      {enabled ? "Enabled" : "Disabled"}
                    </StatusLabel>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">{mod.description}</p>
                </div>
                <Switch
                  checked={enabled}
                  onCheckedChange={(val) => updateDraft(mod.key, val as any)}
                  data-testid={`switch-platform-${String(mod.key)}`}
                  className="shrink-0 mt-0.5 sm:mt-0"
                />
              </div>
            );
          })}
        </div>
        {!draft.marketTradingEnabled && (
          <div className="px-3.5 sm:px-5 py-3.5 bg-slate-950/60 border-t border-slate-800 space-y-1.5">
            <label className="text-xs font-medium text-slate-300">Trading Paused Message (Shown to Clients)</label>
            <Input
              value={draft.marketPausedMessage}
              onChange={(e) => updateDraft("marketPausedMessage", e.target.value)}
              className="bg-slate-900 border-slate-700 text-white text-xs"
            />
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Maintenance Mode & Global Notice */}
        <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
          <div className="flex items-center gap-2.5 px-3.5 sm:px-5 py-3.5 border-b border-slate-800">
            <Wrench className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-white">Maintenance &amp; Global Announcement</h3>
          </div>
          <div className="p-3.5 sm:p-5 space-y-5">
            <div className="flex items-start justify-between gap-3 sm:gap-4 pb-4 border-b border-slate-800">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-white">Portal Maintenance Mode</span>
                  <StatusLabel tone={draft.maintenanceMode ? "red" : "emerald"}>
                    {draft.maintenanceMode ? "Active Lockout" : "Operational"}
                  </StatusLabel>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Blocks all client portal pages with an institutional maintenance screen (admin remains accessible).
                </p>
              </div>
              <Switch
                checked={draft.maintenanceMode}
                onCheckedChange={(val) => updateDraft("maintenanceMode", val)}
                data-testid="switch-maintenance-mode"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">Maintenance Notice Text</label>
              <Textarea
                rows={2}
                value={draft.maintenanceMessage}
                onChange={(e) => updateDraft("maintenanceMessage", e.target.value)}
                className="bg-slate-900 border-slate-700 text-white text-xs resize-none"
              />
            </div>

            <div className="pt-2 border-t border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-sky-400" />
                  <span className="text-sm font-medium text-white">Global Client Banner</span>
                </div>
                <Switch
                  checked={draft.globalNoticeEnabled}
                  onCheckedChange={(val) => updateDraft("globalNoticeEnabled", val)}
                  data-testid="switch-global-notice"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-slate-400">Severity</label>
                  <select
                    value={draft.globalNoticeSeverity}
                    onChange={(e) => updateDraft("globalNoticeSeverity", e.target.value as NoticeSeverity)}
                    className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
                  >
                    <option value="info">Information</option>
                    <option value="warning">Advisory Warning</option>
                    <option value="critical">Critical Notice</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-slate-400">Banner Title</label>
                  <Input
                    value={draft.globalNoticeTitle}
                    onChange={(e) => updateDraft("globalNoticeTitle", e.target.value)}
                    placeholder="e.g. Quarterly Custody Window"
                    className="bg-slate-900 border-slate-700 text-white text-xs h-9"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs text-slate-400">Banner Message</label>
                <Textarea
                  rows={2}
                  value={draft.globalNoticeMessage}
                  onChange={(e) => updateDraft("globalNoticeMessage", e.target.value)}
                  placeholder="Displayed across the top of all client portal screens when enabled."
                  className="bg-slate-900 border-slate-700 text-white text-xs resize-none"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Portal Identity & Advisor Desk */}
        <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
          <div className="flex items-center gap-2.5 px-3.5 sm:px-5 py-3.5 border-b border-slate-800">
            <Building2 className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-white">Portal Identity &amp; Private Advisor Desk</h3>
          </div>
          <div className="p-3.5 sm:p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">Portal Brand Name</label>
                <Input
                  value={draft.portalName}
                  onChange={(e) => updateDraft("portalName", e.target.value)}
                  className="bg-slate-900 border-slate-700 text-white text-xs"
                />
                {!portalNameCheck.valid && (
                  <p className="text-[11px] text-rose-400">{portalNameCheck.message}</p>
                )}
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">Brand Tagline</label>
                <Input
                  value={draft.portalTagline}
                  onChange={(e) => updateDraft("portalTagline", e.target.value)}
                  className="bg-slate-900 border-slate-700 text-white text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">Primary Advisor Label</label>
                <Input
                  value={draft.advisorName}
                  onChange={(e) => updateDraft("advisorName", e.target.value)}
                  className="bg-slate-900 border-slate-700 text-white text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">Advisor Contact Email</label>
                <Input
                  type="email"
                  value={draft.advisorEmail}
                  onChange={(e) => updateDraft("advisorEmail", e.target.value)}
                  className="bg-slate-900 border-slate-700 text-white text-xs"
                />
                {!advisorEmailCheck.valid && (
                  <p className="text-[11px] text-rose-400">{advisorEmailCheck.message}</p>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">Default Client Inactivity Timeout</label>
              <select
                value={draft.defaultSessionTimeoutMinutes}
                onChange={(e) =>
                  updateDraft("defaultSessionTimeoutMinutes", Number(e.target.value) as 5 | 10 | 15 | 25)
                }
                className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
              >
                <option value={5}>5 minutes</option>
                <option value={10}>10 minutes</option>
                <option value={15}>15 minutes</option>
                <option value={25}>25 minutes (Standard)</option>
              </select>
            </div>
          </div>
        </section>
      </div>

      {/* Staff Administrators Management */}
      <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 sm:px-5 py-3.5 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <h3 className="text-sm font-semibold text-white">Staff Administrators &amp; Dual-Control Access</h3>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            {(staffQuery.data ?? []).length} staff accounts
          </span>
        </div>

        <div className="p-3.5 sm:p-5 grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <div>
            {/* Mobile Staff Cards */}
            <div className="md:hidden divide-y divide-slate-800/80 border border-slate-800 rounded-md overflow-hidden">
              {(staffQuery.data ?? []).length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">
                  No staff administrator profiles created yet.
                </div>
              ) : (
                (staffQuery.data ?? []).map((member) => {
                  const isSelf = currentStaffId === member.id;
                  return (
                    <div key={member.id} className="p-3 space-y-2.5 bg-slate-950/30">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-xs text-white truncate">
                            {member.displayName} {isSelf && <span className="text-emerald-400">(You)</span>}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400 break-all">@{member.username}</div>
                        </div>
                        <StatusLabel tone={member.active ? "emerald" : "red"}>
                          {member.active ? "Active" : "Disabled"}
                        </StatusLabel>
                      </div>
                      {!isSelf && (
                        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800/60">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-[11px] border-slate-700 text-slate-200 hover:bg-slate-800"
                            disabled={toggleStaffMutation.isPending}
                            onClick={() => toggleStaffMutation.mutate({ id: member.id, active: !member.active })}
                          >
                            {member.active ? "Disable" : "Enable"}
                          </Button>
                          {onDeleteStaff && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-950/30 text-[11px]"
                              onClick={() => onDeleteStaff(member)}
                            >
                              <Trash2 className="w-3.5 h-3.5 mr-1" />
                              Delete
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop Staff Table */}
            <div className="hidden md:block overflow-x-auto border border-slate-800 rounded-md">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900/80 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Staff Member</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(staffQuery.data ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-6 text-center text-slate-500">
                        No staff administrator profiles created yet.
                      </td>
                    </tr>
                  ) : (
                    (staffQuery.data ?? []).map((member) => {
                      const isSelf = currentStaffId === member.id;
                      return (
                        <tr key={member.id} className="hover:bg-slate-900/30">
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-white">
                              {member.displayName} {isSelf && <span className="text-emerald-400">(You)</span>}
                            </div>
                            <div className="font-mono text-[11px] text-slate-400">@{member.username}</div>
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusLabel tone={member.active ? "emerald" : "red"}>
                              {member.active ? "Active" : "Disabled"}
                            </StatusLabel>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              {!isSelf && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2.5 text-[11px] border-slate-700 text-slate-200 hover:bg-slate-800"
                                  disabled={toggleStaffMutation.isPending}
                                  onClick={() => toggleStaffMutation.mutate({ id: member.id, active: !member.active })}
                                >
                                  {member.active ? "Disable" : "Enable"}
                                </Button>
                              )}
                              {!isSelf && onDeleteStaff && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-950/30"
                                  onClick={() => onDeleteStaff(member)}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              createStaffMutation.mutate();
            }}
            className="rounded-md border border-slate-800 bg-slate-950/50 p-4 space-y-3"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <UserPlus className="w-4 h-4 text-emerald-400" />
              Add Staff Administrator
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-slate-400">Display Name (Full Legal Name)</label>
              <Input
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="e.g. Jordan Mercer"
                className="bg-slate-900 border-slate-700 text-white text-xs h-8"
                required
              />
              {staffNameCheck && !staffNameCheck.valid && (
                <p className="text-[11px] text-rose-400">{staffNameCheck.message}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-slate-400">Username</label>
              <Input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="e.g. jmercer"
                className="bg-slate-900 border-slate-700 text-white text-xs h-8 font-mono"
                required
              />
              {!staffUsernameValid && (
                <p className="text-[11px] text-rose-400">3–32 alphanumeric, dot, underscore, or hyphen characters.</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-slate-400">Password (min 10 chars)</label>
              <Input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="bg-slate-900 border-slate-700 text-white text-xs h-8"
                required
                minLength={10}
              />
              {newPassword.length > 0 && newPassword.length < 10 && (
                <p className="text-[11px] text-rose-400">{10 - newPassword.length} more character(s) required.</p>
              )}
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={
                createStaffMutation.isPending ||
                !staffNameCheck?.valid ||
                !newUsername.trim() ||
                !staffUsernameValid ||
                newPassword.length < 10
              }
              className="w-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
            >
              {createStaffMutation.isPending ? "Creating…" : "Create Staff Admin"}
            </Button>
          </form>
        </div>
      </section>
    </div>
  );
}

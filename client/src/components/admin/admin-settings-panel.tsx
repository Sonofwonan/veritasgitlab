import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ADMIN_FONT_SIZES,
  ADMIN_LANDING_SECTIONS,
  ADMIN_REFRESH_OPTIONS,
  ADMIN_SELECTOR_STYLES,
  STAFF_ROLE_LABELS,
  type AdminFontSize,
  type AdminLandingSection,
  type AdminPreferences,
  type AdminRefreshSeconds,
  type AdminSelectorStyle,
  type AdminThemeId,
} from "@shared/admin-settings";
import { ADMIN_THEMES } from "@/lib/admin-theme";
import { adminFetch, StatusLabel } from "./admin-status";
import type { AdminStaff } from "./admin-transactions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import {
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  LogOut,
  Monitor,
  Palette,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  UserCheck,
} from "lucide-react";

type AdminSessionRow = {
  sessionRef: string;
  isCurrent: boolean;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
};

const LANDING_LABELS: Record<AdminLandingSection, string> = {
  overview: "Operations Overview",
  users: "Client Directory",
  applications: "Account Applications",
  transactions: "Transactions & Approvals",
  wire: "Wire & Beneficiaries",
  platform: "Platform & UI Controls",
  "admin-settings": "Admin Settings",
};

function summarizeUserAgent(ua: string | null): string {
  if (!ua) return "Browser session";
  if (ua.includes("Edg/")) return "Microsoft Edge";
  if (ua.includes("Chrome/") && !ua.includes("Edg/")) return "Google Chrome";
  if (ua.includes("Firefox/")) return "Mozilla Firefox";
  if (ua.includes("Safari/") && !ua.includes("Chrome/")) return "Apple Safari";
  if (ua.includes("curl/")) return "CLI / API client";
  return ua.slice(0, 48);
}

export function AdminSettingsPanel({
  adminKey,
  currentStaff,
  legacyKeyMode,
  preferences,
  onUpdatePreferences,
  onStaffUpdated,
  onNavigateSection,
  onOpenStaffAccess,
}: {
  adminKey: string;
  currentStaff: AdminStaff | null;
  legacyKeyMode: boolean;
  preferences: AdminPreferences;
  onUpdatePreferences: (next: AdminPreferences) => void;
  onStaffUpdated: (staff: AdminStaff) => void;
  onNavigateSection: (section: "platform" | "security") => void;
  onOpenStaffAccess: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  // ── Profile state ──
  const [displayName, setDisplayName] = useState(currentStaff?.displayName ?? "");
  useEffect(() => {
    setDisplayName(currentStaff?.displayName ?? "");
  }, [currentStaff?.displayName]);

  // ── Password state ──
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOthersOnPassword, setRevokeOthersOnPassword] = useState(true);
  const [showPasswords, setShowPasswords] = useState(false);

  // ── Staff TOTP 2FA state ──
  const [twoFaSetupPassword, setTwoFaSetupPassword] = useState("");
  const [twoFaSetupData, setTwoFaSetupData] = useState<{
    secret: string;
    qrCodeDataUrl: string;
    expiresAt: string;
    serverTime?: string;
  } | null>(null);
  const [twoFaConfirmCode, setTwoFaConfirmCode] = useState("");
  const [twoFaRecoveryCodes, setTwoFaRecoveryCodes] = useState<string[] | null>(null);
  const [twoFaDisablePassword, setTwoFaDisablePassword] = useState("");
  const [twoFaDisableCode, setTwoFaDisableCode] = useState("");

  // ── Queries ──
  const meQuery = useQuery<{
    staff: AdminStaff | null;
    createdAt?: string | null;
    preferences?: AdminPreferences;
    legacyKeyMode: boolean;
    recoveryCodesRemaining?: number;
  }>({
    queryKey: ["/api/admin/me"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/me", adminKey);
      if (!res.ok) throw new Error("Failed to load administrator profile");
      return res.json();
    },
  });

  const sessionsQuery = useQuery<AdminSessionRow[]>({
    queryKey: ["/api/admin/me/sessions"],
    enabled: Boolean(currentStaff),
    queryFn: async () => {
      const res = await adminFetch("/api/admin/me/sessions", adminKey);
      if (!res.ok) throw new Error("Failed to load active sessions");
      return res.json();
    },
  });

  // ── Mutations ──
  const savePreferencesMutation = useMutation({
    mutationFn: async (next: AdminPreferences) => {
      if (!currentStaff) return next;
      const res = await adminFetch("/api/admin/me/preferences", adminKey, {
        method: "PATCH",
        body: JSON.stringify(next),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to save preferences");
      return (data?.preferences ?? next) as AdminPreferences;
    },
    onSuccess: (saved) => {
      onUpdatePreferences(saved);
      qc.invalidateQueries({ queryKey: ["/api/admin/me"] });
    },
    onError: (err: any) => {
      toast({ title: "Preference sync failed", description: err.message, variant: "destructive" });
    },
  });

  const applyPrefs = (partial: Partial<AdminPreferences>, notify = false) => {
    const merged: AdminPreferences = { ...preferences, ...partial };
    onUpdatePreferences(merged);
    if (currentStaff) {
      savePreferencesMutation.mutate(merged, {
        onSuccess: () => {
          if (notify) {
            toast({ title: "Preferences updated", description: "Saved to your staff administrator profile." });
          }
        },
      });
    } else if (notify) {
      toast({ title: "Preferences updated", description: "Saved locally in this browser." });
    }
  };

  const updateProfileMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/me", adminKey, {
        method: "PATCH",
        body: JSON.stringify({ displayName: displayName.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update display name");
      return data;
    },
    onSuccess: (data) => {
      if (data?.staff) onStaffUpdated(data.staff);
      qc.invalidateQueries({ queryKey: ["/api/admin/me"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      toast({ title: "Profile updated", description: "Your staff display name has been updated." });
    },
    onError: (err: any) => {
      toast({ title: "Profile update failed", description: err.message, variant: "destructive" });
    },
  });

  const changePasswordMutation = useMutation({
    mutationFn: async () => {
      if (newPassword !== confirmPassword) {
        throw new Error("New password and confirmation do not match.");
      }
      const res = await adminFetch("/api/admin/me/password", adminKey, {
        method: "POST",
        body: JSON.stringify({
          currentPassword,
          newPassword,
          revokeOtherSessions: revokeOthersOnPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to change password");
      return data;
    },
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      qc.invalidateQueries({ queryKey: ["/api/admin/me/sessions"] });
      toast({
        title: "Password updated",
        description: revokeOthersOnPassword
          ? "Your staff password was changed and other active sessions were signed out."
          : "Your staff password has been updated.",
      });
    },
    onError: (err: any) => {
      toast({ title: "Password change failed", description: err.message, variant: "destructive" });
    },
  });

  const revokeSessionMutation = useMutation({
    mutationFn: async (sessionRef: string) => {
      const res = await adminFetch(`/api/admin/me/sessions/${encodeURIComponent(sessionRef)}`, adminKey, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to revoke session");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/me/sessions"] });
      toast({ title: "Session revoked" });
    },
    onError: (err: any) => {
      toast({ title: "Could not revoke session", description: err.message, variant: "destructive" });
    },
  });

  const revokeOthersMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/me/sessions/revoke-others", adminKey, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to sign out other sessions");
      return data as { revokedCount: number };
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/me/sessions"] });
      toast({
        title: "Other sessions signed out",
        description: data.revokedCount
          ? `${data.revokedCount} other session${data.revokedCount === 1 ? "" : "s"} revoked.`
          : "No other active sessions were found.",
      });
    },
    onError: (err: any) => {
      toast({ title: "Action failed", description: err.message, variant: "destructive" });
    },
  });

  const startTwoFaSetupMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/me/two-factor/setup", adminKey, {
        method: "POST",
        body: JSON.stringify({ currentPassword: twoFaSetupPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to start 2FA enrollment");
      return data as { secret: string; qrCodeDataUrl: string; expiresAt: string; serverTime?: string };
    },
    onSuccess: (data) => {
      setTwoFaSetupData(data);
      setTwoFaSetupPassword("");
      setTwoFaRecoveryCodes(null);
      toast({ title: "Authenticator QR ready", description: "Scan the QR code and enter a 6-digit code to finish." });
    },
    onError: (err: any) => toast({ title: "2FA setup failed", description: err.message, variant: "destructive" }),
  });

  const confirmTwoFaMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/me/two-factor/confirm", adminKey, {
        method: "POST",
        body: JSON.stringify({ code: twoFaConfirmCode.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Verification failed");
      return data as { ok: boolean; twoFactorEnabled: boolean; recoveryCodes: string[] };
    },
    onSuccess: (data) => {
      setTwoFaSetupData(null);
      setTwoFaConfirmCode("");
      setTwoFaRecoveryCodes(data.recoveryCodes ?? []);
      if (currentStaff) {
        onStaffUpdated({ ...currentStaff, twoFactorEnabled: true });
      }
      qc.invalidateQueries({ queryKey: ["/api/admin/me"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      toast({ title: "Staff 2FA Enabled", description: "Save your one-time recovery codes in a secure vault." });
    },
    onError: (err: any) => toast({ title: "Confirmation failed", description: err.message, variant: "destructive" }),
  });

  const disableTwoFaMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/me/two-factor/disable", adminKey, {
        method: "POST",
        body: JSON.stringify({
          currentPassword: twoFaDisablePassword,
          totpCode: twoFaDisableCode.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to disable 2FA");
      return data;
    },
    onSuccess: () => {
      setTwoFaDisablePassword("");
      setTwoFaDisableCode("");
      setTwoFaRecoveryCodes(null);
      if (currentStaff) {
        onStaffUpdated({ ...currentStaff, twoFactorEnabled: false });
      }
      qc.invalidateQueries({ queryKey: ["/api/admin/me"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/staff"] });
      toast({ title: "Staff 2FA Disabled" });
    },
    onError: (err: any) => toast({ title: "Disable failed", description: err.message, variant: "destructive" }),
  });

  const themeList = (Object.keys(ADMIN_THEMES) as AdminThemeId[]).map(id => ADMIN_THEMES[id]);

  return (
    <div className="space-y-6" data-testid="admin-settings-panel">
      {/* Header Summary Card */}
      <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-3.5 sm:p-5 sm:px-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="h-10 w-10 rounded-lg border border-emerald-500/30 bg-emerald-500/10 flex items-center justify-center shrink-0">
            <UserCheck className="h-5 w-5 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold text-white truncate">
                {currentStaff ? currentStaff.displayName : "Shared Admin Key Session"}
              </h2>
              {currentStaff ? (
                <>
                  <StatusLabel tone="emerald">@{currentStaff.username}</StatusLabel>
                  <StatusLabel tone="sky">
                    {STAFF_ROLE_LABELS[currentStaff.role ?? "super_admin"].label}
                  </StatusLabel>
                  <StatusLabel tone={currentStaff.twoFactorEnabled ? "emerald" : "amber"}>
                    {currentStaff.twoFactorEnabled ? "2FA Active" : "2FA Off"}
                  </StatusLabel>
                </>
              ) : (
                <StatusLabel tone="amber">Legacy Key Mode</StatusLabel>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Manage your admin console theme, personal credentials, active sessions, and workspace defaults.
              {meQuery.data?.createdAt && (
                <> · Staff since {new Date(meQuery.data.createdAt).toLocaleDateString()}</>
              )}
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onNavigateSection("platform")}
            className="border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs w-full sm:w-auto"
          >
            <Sliders className="w-3.5 h-3.5 mr-1.5" />
            Platform Controls
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onNavigateSection("security")}
            className="border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs w-full sm:w-auto"
          >
            <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
            Audit Log
          </Button>
        </div>
      </section>

      <Tabs defaultValue="appearance" className="space-y-5">
        <TabsList className="w-full sm:w-auto bg-[#0E1623] border border-[#1E293B] p-1 h-auto flex items-center justify-start gap-1 overflow-x-auto">
          <TabsTrigger
            value="appearance"
            className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white data-[state=active]:shadow-none"
            data-testid="admin-settings-tab-appearance"
          >
            <Palette className="w-3.5 h-3.5 mr-1.5" />
            Themes &amp; Display
          </TabsTrigger>
          <TabsTrigger
            value="account"
            className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white data-[state=active]:shadow-none"
            data-testid="admin-settings-tab-account"
          >
            <KeyRound className="w-3.5 h-3.5 mr-1.5" />
            Profile &amp; Password
          </TabsTrigger>
          <TabsTrigger
            value="sessions"
            className="text-xs px-3 py-1.5 whitespace-nowrap shrink-0 text-slate-400 data-[state=active]:bg-[#080D15] data-[state=active]:text-white data-[state=active]:shadow-none"
            data-testid="admin-settings-tab-sessions"
          >
            <Laptop className="w-3.5 h-3.5 mr-1.5" />
            Active Sessions
          </TabsTrigger>
        </TabsList>

        {/* ── TAB 1: THEMES & CONSOLE PREFERENCES ─────────────────────────────── */}
        <TabsContent value="appearance" className="m-0 space-y-6">
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Admin Console Theme</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Choose between three dedicated admin visual themes. Changes apply immediately across all admin views.
                </p>
              </div>
              <StatusLabel tone="emerald">{ADMIN_THEMES[preferences.theme].name}</StatusLabel>
            </div>

            <div className="p-3.5 sm:p-5 grid gap-4 md:grid-cols-3">
              {themeList.map((t) => {
                const active = preferences.theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`admin-theme-card-${t.id}`}
                    onClick={() => applyPrefs({ theme: t.id }, true)}
                    className={`group text-left rounded-lg border p-4 transition-all flex flex-col justify-between gap-3 ${
                      active
                        ? "border-emerald-500 ring-1 ring-emerald-500/40 bg-slate-900/40"
                        : "border-slate-800 hover:border-slate-600 bg-[#080D15]/40"
                    }`}
                  >
                    <div className="space-y-3 w-full">
                      {/* Mini UI Preview */}
                      <div
                        className="h-24 w-full rounded-md overflow-hidden border flex"
                        style={{
                          backgroundColor: t.swatches.canvas,
                          borderColor: t.id === "obsidian" ? "#1E293B" : "#D6D1C4",
                        }}
                      >
                        {/* Mini sidebar */}
                        <div
                          className="w-10 h-full p-1.5 flex flex-col gap-1.5 shrink-0"
                          style={{ backgroundColor: t.swatches.sidebar }}
                        >
                          <div className="h-2 w-5 rounded-sm opacity-90" style={{ backgroundColor: t.swatches.accent }} />
                          <div className="h-1.5 w-6 rounded-sm bg-white/30" />
                          <div className="h-1.5 w-4 rounded-sm bg-white/20" />
                          <div className="h-1.5 w-6 rounded-sm bg-white/20" />
                        </div>
                        {/* Mini body */}
                        <div className="flex-1 p-2 flex flex-col justify-between">
                          <div
                            className="h-3.5 w-full rounded-sm px-1.5 flex items-center justify-between border"
                            style={{
                              backgroundColor: t.swatches.surface,
                              borderColor: t.id === "obsidian" ? "#1E293B" : "#E5E0D5",
                            }}
                          >
                            <div
                              className="h-1.5 w-10 rounded-sm"
                              style={{ backgroundColor: t.id === "obsidian" ? "#CBD5E1" : t.swatches.sidebar }}
                            />
                            <div
                              className="h-2 w-6 rounded-sm"
                              style={{ backgroundColor: t.swatches.primary }}
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <div
                              className="h-9 rounded-sm p-1.5 border flex flex-col justify-between"
                              style={{
                                backgroundColor: t.swatches.surface,
                                borderColor: t.id === "obsidian" ? "#1E293B" : "#E5E0D5",
                              }}
                            >
                              <div
                                className="h-1 w-7 rounded-sm"
                                style={{ backgroundColor: t.swatches.accent }}
                              />
                              <div
                                className="h-2 w-10 rounded-sm"
                                style={{ backgroundColor: t.id === "obsidian" ? "#F8FAFC" : t.swatches.sidebar }}
                              />
                            </div>
                            <div
                              className="h-9 rounded-sm p-1.5 border flex flex-col justify-between"
                              style={{
                                backgroundColor: t.swatches.surface,
                                borderColor: t.id === "obsidian" ? "#1E293B" : "#E5E0D5",
                              }}
                            >
                              <div
                                className="h-1 w-6 rounded-sm"
                                style={{ backgroundColor: t.swatches.primary }}
                              />
                              <div
                                className="h-2 w-9 rounded-sm"
                                style={{ backgroundColor: t.swatches.primary }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-white">{t.name}</span>
                          {active && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                              <Check className="w-3.5 h-3.5" /> Active
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-medium text-slate-400 mt-0.5">{t.subtitle}</p>
                        <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">{t.description}</p>
                      </div>
                    </div>

                    {/* Color Swatches */}
                    <div className="flex items-center gap-1.5 pt-2 border-t border-slate-800/70 w-full">
                      {Object.entries(t.swatches).map(([label, hex]) => (
                        <span
                          key={label}
                          title={`${label}: ${hex}`}
                          className="h-4 w-4 rounded-sm border border-slate-500/40"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                      <span className="ml-auto font-mono text-[10px] text-slate-400">
                        {t.swatches.primary}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Workspace Preferences */}
          <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-800">
              <h3 className="text-sm font-semibold text-white">Workspace &amp; Polling Preferences</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Customize refresh cadence, table row density, and your default opening view.
              </p>
            </div>
            <div className="divide-y divide-slate-800/80">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 sm:px-5 py-3.5 sm:py-4">
                <div>
                  <p className="text-sm font-medium text-white">Live Queue Auto-Refresh</p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    How often overview KPIs, applications, wires, and posting queues poll for updates.
                  </p>
                </div>
                <select
                  aria-label="Live queue auto-refresh interval"
                  data-testid="select-admin-refresh-interval"
                  value={preferences.refreshIntervalSeconds}
                  onChange={(e) =>
                    applyPrefs({ refreshIntervalSeconds: Number(e.target.value) as AdminRefreshSeconds }, true)
                  }
                  className="h-9 w-full sm:w-48 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
                >
                  {ADMIN_REFRESH_OPTIONS.map((sec) => (
                    <option key={sec} value={sec}>
                      {sec === 0 ? "Manual refresh only" : `Every ${sec} seconds`}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 sm:px-5 py-3.5 sm:py-4">
                <div>
                  <p className="text-sm font-medium text-white">Default Landing Section</p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    First workspace section opened when signing into the admin console.
                  </p>
                </div>
                <select
                  aria-label="Default landing section"
                  data-testid="select-admin-default-section"
                  value={preferences.defaultSection}
                  onChange={(e) =>
                    applyPrefs({ defaultSection: e.target.value as AdminLandingSection }, true)
                  }
                  className="h-9 w-full sm:w-56 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
                >
                  {ADMIN_LANDING_SECTIONS.map((sec) => (
                    <option key={sec} value={sec}>
                      {LANDING_LABELS[sec]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 sm:px-5 py-3.5 sm:py-4">
                <div>
                  <p className="text-sm font-medium text-white">Admin Console Font Size</p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Scale admin typography, tables, and modal text across all operations workspaces.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Admin console font size">
                  {ADMIN_FONT_SIZES.map((sz: AdminFontSize) => {
                    const active = preferences.fontSize === sz;
                    return (
                      <button
                        key={sz}
                        type="button"
                        data-testid={`button-admin-font-size-${sz}`}
                        onClick={() => applyPrefs({ fontSize: sz }, true)}
                        className={`rounded-md border px-2.5 py-1.5 text-xs font-medium capitalize transition-colors ${
                          active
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

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 sm:px-5 py-3.5 sm:py-4">
                <div>
                  <p className="text-sm font-medium text-white">Selector &amp; Input Control Density</p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Adjust dropdown selector height, spacing, and readability for admin forms and filters.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Admin selector density">
                  {ADMIN_SELECTOR_STYLES.map((style: AdminSelectorStyle) => {
                    const active = preferences.selectorStyle === style;
                    return (
                      <button
                        key={style}
                        type="button"
                        data-testid={`button-admin-selector-style-${style}`}
                        onClick={() => applyPrefs({ selectorStyle: style }, true)}
                        className={`rounded-md border px-2.5 py-1.5 text-xs font-medium capitalize transition-colors ${
                          active
                            ? "border-emerald-500 bg-emerald-600 text-white"
                            : "border-slate-700 bg-slate-900/70 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {style}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-start sm:items-center justify-between gap-3 sm:gap-4 px-3.5 sm:px-5 py-3.5 sm:py-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white">Compact Ledger &amp; Directory Density</p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Tighten table cell padding across client directories, wires, and audit logs.
                  </p>
                </div>
                <Switch
                  checked={preferences.compactTables}
                  onCheckedChange={(val) => applyPrefs({ compactTables: val }, true)}
                  data-testid="switch-admin-compact-tables"
                  className="shrink-0 mt-0.5 sm:mt-0"
                />
              </div>
            </div>
          </section>
        </TabsContent>

        {/* ── TAB 2: PERSONAL PROFILE & PASSWORD ─────────────────────────────── */}
        <TabsContent value="account" className="m-0 space-y-6">
          {legacyKeyMode && !currentStaff ? (
            <section className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-4 sm:p-6 space-y-3">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h3 className="text-sm font-semibold text-white">Signed In with Shared Admin Key</h3>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Personal display name updates, password rotation, and individual session controls apply to named staff administrator accounts. Create or sign in with your personal staff credentials to manage individual security settings.
                  </p>
                </div>
              </div>
              <div>
                <Button size="sm" onClick={onOpenStaffAccess} className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs">
                  Manage Staff Accounts
                </Button>
              </div>
            </section>
          ) : (
            <>
            <div className="grid gap-6 lg:grid-cols-2">
              {/* Profile Details */}
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
                <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-800">
                  <h3 className="text-sm font-semibold text-white">Administrator Profile</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Your display name appears on transaction approvals, audit logs, and client posting trails.
                  </p>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    updateProfileMutation.mutate();
                  }}
                  className="p-3.5 sm:p-5 space-y-4"
                >
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-300">Staff Username</label>
                    <Input
                      value={currentStaff ? `@${currentStaff.username}` : ""}
                      readOnly
                      disabled
                      className="bg-[#080D15] border-[#1E293B] text-slate-400 font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="admin-display-name" className="text-xs font-medium text-slate-300">
                      Display Name
                    </label>
                    <Input
                      id="admin-display-name"
                      data-testid="input-admin-display-name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      minLength={2}
                      maxLength={100}
                      required
                      className="bg-[#080D15] border-[#1E293B] text-white text-sm"
                    />
                  </div>
                  <div className="pt-1 flex justify-end">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        updateProfileMutation.isPending ||
                        displayName.trim().length < 2 ||
                        displayName.trim() === currentStaff?.displayName
                      }
                      data-testid="button-save-admin-profile"
                      className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                    >
                      {updateProfileMutation.isPending ? "Saving…" : "Save Display Name"}
                    </Button>
                  </div>
                </form>
              </section>

              {/* Change Staff Password */}
              <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
                <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-800 flex items-start sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-white">Change Staff Password</h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Use at least 10 characters with a strong unique passphrase.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPasswords((v) => !v)}
                    className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1 shrink-0"
                  >
                    {showPasswords ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    {showPasswords ? "Hide" : "Show"}
                  </button>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    changePasswordMutation.mutate();
                  }}
                  className="p-3.5 sm:p-5 space-y-3.5"
                >
                  <div className="space-y-1.5">
                    <label htmlFor="admin-current-pw" className="text-xs font-medium text-slate-300">
                      Current Password
                    </label>
                    <Input
                      id="admin-current-pw"
                      data-testid="input-admin-current-password"
                      type={showPasswords ? "text" : "password"}
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      required
                      className="bg-[#080D15] border-[#1E293B] text-white text-sm"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="admin-new-pw" className="text-xs font-medium text-slate-300">
                      New Password (min 10 characters)
                    </label>
                    <Input
                      id="admin-new-pw"
                      data-testid="input-admin-new-password"
                      type={showPasswords ? "text" : "password"}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      minLength={10}
                      required
                      className="bg-[#080D15] border-[#1E293B] text-white text-sm"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="admin-confirm-pw" className="text-xs font-medium text-slate-300">
                      Confirm New Password
                    </label>
                    <Input
                      id="admin-confirm-pw"
                      data-testid="input-admin-confirm-password"
                      type={showPasswords ? "text" : "password"}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      minLength={10}
                      required
                      className="bg-[#080D15] border-[#1E293B] text-white text-sm"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-300 pt-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={revokeOthersOnPassword}
                      onChange={(e) => setRevokeOthersOnPassword(e.target.checked)}
                    />
                    <span>Sign out all other active admin sessions</span>
                  </label>
                  <div className="pt-1 flex justify-end">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        changePasswordMutation.isPending ||
                        !currentPassword ||
                        newPassword.length < 10 ||
                        newPassword !== confirmPassword
                      }
                      data-testid="button-change-admin-password"
                      className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                    >
                      {changePasswordMutation.isPending ? "Updating…" : "Update Password"}
                    </Button>
                  </div>
                </form>
              </section>
            </div>

            {/* Staff TOTP Two-Factor Authentication */}
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
              <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Staff Authenticator 2FA (TOTP)</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Protect administrator sign-in and dual-control approvals with an authenticator app and one-time recovery codes.
                  </p>
                </div>
                <StatusLabel tone={currentStaff?.twoFactorEnabled ? "emerald" : "amber"}>
                  {currentStaff?.twoFactorEnabled ? "Authenticator Enabled" : "Not Enrolled"}
                </StatusLabel>
              </div>
              <div className="p-3.5 sm:p-5 space-y-4 text-xs">
                {twoFaRecoveryCodes && twoFaRecoveryCodes.length > 0 && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3.5 space-y-2">
                    <p className="font-semibold text-emerald-300">
                      Save your one-time Staff Recovery Codes now (shown once):
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] text-white">
                      {twoFaRecoveryCodes.map((rc) => (
                        <code key={rc} className="rounded bg-[#080D15] border border-slate-800 px-2 py-1 text-center">
                          {rc}
                        </code>
                      ))}
                    </div>
                  </div>
                )}

                {!currentStaff?.twoFactorEnabled ? (
                  twoFaSetupData ? (
                    <div className="grid gap-5 md:grid-cols-[auto_1fr] items-start">
                      <div className="rounded-lg bg-white p-2.5 w-fit">
                        <img src={twoFaSetupData.qrCodeDataUrl} alt="Staff 2FA QR Code" className="w-36 h-36" />
                      </div>
                      <div className="space-y-3">
                        <div>
                          <p className="font-medium text-white">Scan with Google Authenticator, 1Password, or Authy</p>
                          <p className="text-slate-400 mt-1">
                            Manual secret key: <code className="font-mono text-emerald-300 select-all">{twoFaSetupData.secret}</code>
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            value={twoFaConfirmCode}
                            onChange={(e) => setTwoFaConfirmCode(e.target.value)}
                            placeholder="Enter 6-digit code"
                            maxLength={10}
                            className="w-44 h-9 bg-[#080D15] border-[#1E293B] text-white font-mono"
                            data-testid="input-admin-2fa-confirm-code"
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={confirmTwoFaMutation.isPending || twoFaConfirmCode.trim().length < 6}
                            onClick={() => confirmTwoFaMutation.mutate()}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white h-9"
                            data-testid="button-admin-2fa-confirm"
                          >
                            {confirmTwoFaMutation.isPending ? "Verifying…" : "Verify & Enable 2FA"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setTwoFaSetupData(null)}
                            className="text-slate-400 h-9"
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                      <Input
                        type="password"
                        value={twoFaSetupPassword}
                        onChange={(e) => setTwoFaSetupPassword(e.target.value)}
                        placeholder="Confirm your staff password to generate QR…"
                        className="sm:max-w-xs h-9 bg-[#080D15] border-[#1E293B] text-white"
                        data-testid="input-admin-2fa-setup-password"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={!twoFaSetupPassword || startTwoFaSetupMutation.isPending}
                        onClick={() => startTwoFaSetupMutation.mutate()}
                        className="bg-emerald-600 hover:bg-emerald-500 text-white h-9"
                        data-testid="button-admin-2fa-start"
                      >
                        {startTwoFaSetupMutation.isPending ? "Generating QR…" : "Enable Staff 2FA"}
                      </Button>
                    </div>
                  )
                ) : (
                  <div className="space-y-3">
                    <p className="text-slate-300">
                      Two-factor authentication is active on your staff account.
                      {typeof meQuery.data?.recoveryCodesRemaining === "number" && (
                        <> Recovery codes remaining: <strong className="text-white">{meQuery.data.recoveryCodesRemaining}</strong>.</>
                      )}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Input
                        type="password"
                        value={twoFaDisablePassword}
                        onChange={(e) => setTwoFaDisablePassword(e.target.value)}
                        placeholder="Current password"
                        className="w-48 h-9 bg-[#080D15] border-[#1E293B] text-white"
                      />
                      <Input
                        value={twoFaDisableCode}
                        onChange={(e) => setTwoFaDisableCode(e.target.value)}
                        placeholder="6-digit or recovery code"
                        className="w-48 h-9 bg-[#080D15] border-[#1E293B] text-white font-mono"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!twoFaDisablePassword || twoFaDisableCode.trim().length < 6 || disableTwoFaMutation.isPending}
                        onClick={() => disableTwoFaMutation.mutate()}
                        className="h-9 border-rose-500/40 text-rose-300 hover:bg-rose-500/10"
                      >
                        {disableTwoFaMutation.isPending ? "Disabling…" : "Disable 2FA"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </>
          )}
        </TabsContent>

        {/* ── TAB 3: ACTIVE ADMIN SESSIONS ───────────────────────────────────── */}
        <TabsContent value="sessions" className="m-0 space-y-5">
          {!currentStaff ? (
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] p-6 text-xs text-slate-400">
              Individual session tracking is available when signed in with a named staff administrator account.
            </section>
          ) : (
            <section className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
              <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Active Staff Sessions</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Review active browsers and revoke unrecognized administrator sessions immediately.
                  </p>
                </div>
                <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => sessionsQuery.refetch()}
                    className="border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800 text-xs w-full sm:w-auto"
                  >
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                    Refresh
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={revokeOthersMutation.isPending || (sessionsQuery.data?.length ?? 0) <= 1}
                    onClick={() => revokeOthersMutation.mutate()}
                    data-testid="button-revoke-other-admin-sessions"
                    className="border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs w-full sm:w-auto"
                  >
                    <LogOut className="w-3.5 h-3.5 mr-1.5" />
                    Sign Out Others
                  </Button>
                </div>
              </div>

              <div className="divide-y divide-slate-800/80">
                {sessionsQuery.isLoading ? (
                  <div className="p-4 sm:p-6 text-xs text-slate-400 flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin" /> Loading active sessions…
                  </div>
                ) : (sessionsQuery.data ?? []).length === 0 ? (
                  <div className="p-4 sm:p-6 text-xs text-slate-400">No active sessions recorded.</div>
                ) : (
                  (sessionsQuery.data ?? []).map((sess) => (
                    <div
                      key={sess.sessionRef}
                      data-testid={`admin-session-row-${sess.sessionRef}`}
                      className="px-3.5 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="h-8 w-8 rounded-md border border-slate-800 bg-[#080D15] flex items-center justify-center shrink-0 mt-0.5">
                          <Monitor className="w-4 h-4 text-slate-400" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-white">
                              {summarizeUserAgent(sess.userAgent)}
                            </span>
                            {sess.isCurrent && <StatusLabel tone="emerald">Current session</StatusLabel>}
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5 font-mono break-all sm:break-normal">
                            {sess.ipAddress ? `IP ${sess.ipAddress} · ` : ""}
                            Signed in {new Date(sess.createdAt).toLocaleString()} · Expires{" "}
                            {new Date(sess.expiresAt).toLocaleString()}
                          </p>
                        </div>
                      </div>
                      {!sess.isCurrent && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={revokeSessionMutation.isPending}
                          onClick={() => revokeSessionMutation.mutate(sess.sessionRef)}
                          className="text-rose-400 hover:text-rose-300 hover:bg-rose-950/30 text-xs self-start sm:self-center shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                          Revoke
                        </Button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

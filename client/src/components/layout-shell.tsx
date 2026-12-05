import { useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useInactivityLogout } from "@/hooks/use-inactivity-logout";
import { useActiveLiquidation } from "@/hooks/use-liquidation-status";
import { useFundsAccess } from "@/hooks/use-funds-access";
import { useClientControls, CLIENT_CONTROLS_QUERY_KEY } from "@/hooks/use-client-controls";
import { fundsActionFeedback } from "@shared/funds-access";
import { LIQUIDATION_STATUS_UNAVAILABLE } from "@shared/liquidation";
import { FundsActionDialog } from "@/components/fees/funds-action-dialog";
import { ShieldAlert, Snowflake, AlertTriangle, Info, Wrench, Check, KeyRound, ShieldCheck } from "lucide-react";
import { SlideOutNavigation, DesktopSidebar } from "@/components/navigation/slide-out-navigation";
import { FloatingAdvisorChat } from "@/components/floating-advisor-chat";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useState, useCallback, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { bankingPreferencesPath, DEFAULT_BANKING_PREFERENCES, type BankingPreferences } from "@shared/client-settings";
import { apiRequest } from "@/lib/queryClient";

function noticeBannerStyles(severity: "info" | "warning" | "critical") {
  if (severity === "critical") {
    return "bg-rose-950/90 text-rose-50 border-b border-rose-800";
  }
  if (severity === "warning") {
    return "bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-100 border-b border-amber-200 dark:border-amber-800/40";
  }
  return "bg-[var(--site-brand)] text-white border-b border-[var(--site-brand-border)]";
}

export function LayoutShell({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const { user, logout } = useAuth();
  const { platform, features, notice } = useClientControls();
  const queryClient = useQueryClient();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [mainScrolled, setMainScrolled] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setMainScrolled(false);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0 });
    }
  }, [location]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onScroll = () => {
      setMainScrolled(window.scrollY > 48);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const acknowledgeNotice = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/client/notice/acknowledge");
      return res.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: CLIENT_CONTROLS_QUERY_KEY });
    },
  });
  const access = useFundsAccess();
  const { isUnderLiquidation, statusUnavailable, isError: liquidationError, refetch: refetchLiquidation } = useActiveLiquidation();
  const [fundsDialogOpen, setFundsDialogOpen] = useState(false);
  const fundsActionOrigin = useRef<HTMLElement | null>(null);
  const preferencesQuery = useQuery<BankingPreferences>({
    queryKey: [bankingPreferencesPath],
    queryFn: async () => (await apiRequest("GET", bankingPreferencesPath)).json(),
    enabled: Boolean(user),
    staleTime: 60_000,
    retry: false,
  });
  const feedback = statusUnavailable
    ? { title: "Portfolio transfer status unavailable", message: LIQUIDATION_STATUS_UNAVAILABLE.message, retry: true }
    : fundsActionFeedback(access.blocked, access.data, access.isError);

  const guardFundsAction = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-funds-action]") : null;
    if (!target || (!access.blocked && !statusUnavailable)) return;
    event.preventDefault();
    event.stopPropagation();
    fundsActionOrigin.current = target;
    setFundsDialogOpen(true);
  };

  const handleAutoLogout = useCallback(() => {
    logout.mutate();
  }, [logout]);

  const sessionMinutes = preferencesQuery.data?.sessionTimeoutMinutes ?? platform.defaultSessionTimeoutMinutes ?? DEFAULT_BANKING_PREFERENCES.sessionTimeoutMinutes;
  const { showWarning, secondsLeft, dismiss } = useInactivityLogout(handleAutoLogout, sessionMinutes);

  if (platform.maintenanceMode && !features.bypassMaintenance) {
    return (
      <div className="min-h-[100dvh] bg-[var(--site-brand)] text-white flex items-center justify-center p-6" data-testid="maintenance-mode-gate">
        <div className="max-w-lg w-full border border-[var(--site-brand-border)] bg-[var(--site-brand-hover)] rounded-xl p-8 space-y-4 shadow-xl">
          <div className="flex items-center gap-3 text-[var(--site-accent-on-dark)]">
            <Wrench className="w-6 h-6 shrink-0" />
            <span className="text-xs uppercase tracking-[0.16em] font-semibold">
              {platform.portalName} · Scheduled Maintenance
            </span>
          </div>
          <h1 className="font-sans text-3xl font-semibold text-white">Portal Temporarily Paused</h1>
          <p className="text-sm text-white/80 leading-relaxed">
            {platform.maintenanceMessage}
          </p>
          <p className="text-xs text-white/70 pt-2 border-t border-white/15">
            For urgent assistance, contact <span className="underline">{platform.advisorEmail}</span>.
          </p>
          <div className="pt-2">
            <Button variant="outline" size="sm" className="border-white/25 text-white hover:bg-white/10" onClick={() => logout.mutate()}>
              Sign out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div onClickCapture={guardFundsAction} className="flex min-h-[100dvh] w-full overflow-x-clip bg-[#F6F7F8] dark:bg-background">
        <DesktopSidebar location={location} onNavigate={setLocation} onLogout={() => logout.mutate()} />
        <div className="flex-1 flex flex-col min-w-0">
          <SlideOutNavigation location={location} userName={user?.name}
            open={sidebarOpen} onOpenChange={setSidebarOpen} onNavigate={setLocation} onLogout={() => logout.mutate()} />

          {platform.globalNoticeEnabled && (platform.globalNoticeMessage || platform.globalNoticeTitle) && (
            <div data-testid="global-admin-notice" className={`${noticeBannerStyles(platform.globalNoticeSeverity)} px-6 py-3 flex items-start gap-3`}>
              <Info className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                {platform.globalNoticeTitle && <p className="text-sm font-semibold">{platform.globalNoticeTitle}</p>}
                {platform.globalNoticeMessage && <p className="text-xs opacity-90 mt-0.5">{platform.globalNoticeMessage}</p>}
              </div>
            </div>
          )}

          {notice.enabled && (notice.message || notice.title) && (
            <div data-testid="client-advisor-notice" className={`${noticeBannerStyles(notice.severity)} px-6 py-3 flex flex-wrap items-center justify-between gap-3`}>
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <div className="min-w-0">
                  {notice.title && <p className="text-sm font-semibold">{notice.title}</p>}
                  {notice.message && <p className="text-xs opacity-90 mt-0.5">{notice.message}</p>}
                </div>
              </div>
              {notice.requireAcknowledge && (
                notice.acknowledgedAt ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded border border-current/25 opacity-90 shrink-0 whitespace-nowrap">
                    <Check className="w-3 h-3" /> Acknowledged
                  </span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={acknowledgeNotice.isPending}
                    onClick={() => acknowledgeNotice.mutate()}
                    data-testid="button-acknowledge-notice"
                    className="h-8 text-xs font-semibold border-current/35 bg-white/15 hover:bg-white/25 text-current shrink-0 whitespace-nowrap"
                  >
                    {acknowledgeNotice.isPending ? "Confirming..." : "Acknowledge notice"}
                  </Button>
                )
              )}
            </div>
          )}

          {features.forcePasswordChange && (
            <div data-testid="force-password-change-banner" className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800/50 px-6 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <KeyRound className="w-4 h-4 text-amber-700 dark:text-amber-300 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">Password update requested</p>
                  <p className="text-xs text-amber-900/80 dark:text-amber-200/85 mt-0.5">
                    Your security policy requests updating your portal password before continuing sensitive operations.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => setLocation("/settings?tab=security")}
                className="h-8 text-xs font-medium bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white whitespace-nowrap shrink-0"
              >
                Update password
              </Button>
            </div>
          )}

          {features.require2faEnrollment && !(user as any)?.twoFactorEnabled && (
            <div data-testid="require-2fa-banner" className="bg-slate-900 text-white border-b border-slate-800 px-6 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold">Two-factor authentication enrollment required</p>
                  <p className="text-xs text-slate-300 mt-0.5">
                    Please bind an authenticator app in Security settings to satisfy your account protection policy.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setLocation("/settings?tab=security")}
                className="h-8 text-xs font-medium border-white/25 text-white hover:bg-white/10 whitespace-nowrap shrink-0"
              >
                Enroll 2FA
              </Button>
            </div>
          )}

          {(user as any)?.accountFrozen && (
            <div className="bg-slate-900 text-white border-b border-slate-800 px-6 py-3 flex items-start gap-3">
              <Snowflake className="w-4 h-4 text-sky-300 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-semibold">Account on hold</p>
                <p className="text-slate-300 text-xs mt-0.5">
                  Transfers and account changes are paused. Please contact your advisor at <span className="underline">{platform.advisorEmail}</span> for help.
                </p>
              </div>
            </div>
          )}
          {statusUnavailable && (
            <div role="alert" data-testid="liquidation-status-unavailable" className="bg-white dark:bg-card border-b border-border px-6 py-3 space-y-1">
              <p className="text-sm font-semibold">{liquidationError ? "Portfolio transfer status unavailable" : "Checking portfolio transfer status"}</p>
              <p className="text-sm text-muted-foreground">
                {liquidationError ? LIQUIDATION_STATUS_UNAVAILABLE.message : "Please wait before making transfers, trading or protected account changes."}
              </p>
              {liquidationError && <Button variant="outline" size="sm" onClick={() => void refetchLiquidation()}>Retry status check</Button>}
            </div>
          )}
          {isUnderLiquidation && !(user as any)?.accountFrozen && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/40 px-6 py-3 flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-amber-950 dark:text-amber-200 text-sm font-semibold">Portfolio transfer in progress</p>
                <p className="text-amber-900/80 dark:text-amber-300/80 text-xs mt-0.5">
                  Your portfolio transfer is in progress. Transfers, investing and account changes are paused until it is complete. Contact your advisor at{" "}
                  <span className="underline">{platform.advisorEmail}</span> for updates.
                </p>
              </div>
            </div>
          )}
          <main
            ref={mainRef}
            className="w-full px-4 pt-4 pb-6 sm:px-6 sm:pt-5 sm:pb-6 lg:px-8 lg:pt-6 lg:pb-6 bg-[#F6F7F8] dark:bg-background"
          >
            <div className="w-full max-w-6xl mx-auto min-w-0 space-y-5 animate-in fade-in duration-200">
              {children}
            </div>
          </main>
        </div>
      </div>
      <FloatingAdvisorChat scrolled={mainScrolled} />

      <FundsActionDialog open={fundsDialogOpen} onOpenChange={setFundsDialogOpen}
        title={feedback?.title ?? "Access updated"}
        message={feedback?.message ?? "Your access has changed. Close this message and try again."}
        retry={feedback?.retry ? () => void (statusUnavailable ? refetchLiquidation() : access.refetch()) : undefined}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (fundsActionOrigin.current?.isConnected) fundsActionOrigin.current.focus();
        }} />

      {/* Inactivity warning dialog */}
      <Dialog open={showWarning} onOpenChange={(open) => { if (!open) dismiss(); }}>
        <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-sm border-slate-200 dark:border-border bg-white dark:bg-card text-slate-900 dark:text-foreground">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-sans font-semibold text-xl text-slate-900 dark:text-foreground">
              <ShieldAlert className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              Session Expiring
            </DialogTitle>
            <DialogDescription className="text-slate-600 dark:text-muted-foreground">
              For your security, you will be signed out due to inactivity.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center py-4 gap-1.5">
            <div className="text-5xl font-semibold font-sans text-slate-900 dark:text-foreground tabular-nums">
              {secondsLeft}
            </div>
            <p className="text-xs text-slate-500 dark:text-muted-foreground">seconds remaining</p>
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" className="border-slate-200 dark:border-border" onClick={() => logout.mutate()}>
              Sign out now
            </Button>
            <Button className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white" onClick={dismiss}>
              Stay signed in
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

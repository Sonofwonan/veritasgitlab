import { Switch, Route, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import { useEffect } from "react";
import { BrandedLoader } from "@/components/branded-loader";
import { SessionLoadError } from "@/components/session-load-error";
import { applyThemeMode, normalizeThemeMode, readStoredThemeMode } from "@/lib/theme";
import { useClientControls } from "@/hooks/use-client-controls";
import { applySiteTheme, normalizeSiteThemeId } from "@/lib/site-theme";
import { FloatingGuestSupport } from "@/components/floating-guest-support";
import { LanguageProvider, normalizeLanguage, useLanguage } from "@/lib/i18n";
import { OfflineIndicator } from "@/lib/pwa";
import { bankingPreferencesPath } from "@shared/client-settings";

import NotFound from "@/pages/not-found";
import HomePage from "@/pages/home";
import AuthPage from "@/pages/auth-page";
import DashboardPage from "@/pages/dashboard";
import AccountsPage from "@/pages/accounts-page";
import AccountDetailPage from "@/pages/account-detail";
import InvestmentsPage from "@/pages/investments-page";
import TransfersPage from "@/pages/transfers-page";
import TransactionsPage from "@/pages/transactions-page";
import CardsPage from "@/pages/cards-page";
import SettingsPage from "@/pages/settings-page";
import CompanyPage from "@/pages/company-page";
import AdminPage from "@/pages/admin-page";
import AccountActivationPage from "@/pages/account-activation";

function ProtectedRoute({ component: Component, ...rest }: any) {
  const { user, isLoading, hasSessionError, retrySession } = useAuth();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (!isLoading && !hasSessionError && !user) {
      setLocation("/auth");
    }
  }, [user, isLoading, hasSessionError, setLocation]);

  if (isLoading) {
    return <BrandedLoader />;
  }

  if (hasSessionError) return <SessionLoadError onRetry={retrySession} />;

  if (!user) return null;

  return <Component {...rest} />;
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={HomePage} />
      <Route path="/company" component={CompanyPage} />
      <Route path="/auth" component={AuthPage} />
      <Route path="/activate" component={AccountActivationPage} />

      {/* Protected Routes */}
      <Route path="/dashboard">
        {() => <ProtectedRoute component={DashboardPage} />}
      </Route>
      <Route path="/accounts">
        {() => <ProtectedRoute component={AccountsPage} />}
      </Route>
      <Route path="/accounts/:id">
        {() => <ProtectedRoute component={AccountDetailPage} />}
      </Route>
      <Route path="/investments">
        {() => <ProtectedRoute component={InvestmentsPage} />}
      </Route>
      <Route path="/transfers">
        {() => <ProtectedRoute component={TransfersPage} />}
      </Route>
      <Route path="/transactions">
        {() => <ProtectedRoute component={TransactionsPage} />}
      </Route>
      <Route path="/cards">
        {() => <ProtectedRoute component={CardsPage} />}
      </Route>
      <Route path="/settings">
        {() => <ProtectedRoute component={SettingsPage} />}
      </Route>
      <Route path="/profile">
        {() => <ProtectedRoute component={SettingsPage} profile />}
      </Route>

      <Route path="/admin" component={AdminPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function ThemeSync() {
  const { user } = useAuth();
  const { platform, features, isLoading } = useClientControls();
  const mode = user ? normalizeThemeMode(user.theme) : readStoredThemeMode();

  useEffect(() => {
    applyThemeMode(mode);
    if (mode !== "system" || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => applyThemeMode("system");
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, [mode]);

  useEffect(() => {
    if (isLoading) return;
    applySiteTheme(normalizeSiteThemeId(platform.siteTheme), true);
  }, [isLoading, platform.siteTheme]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const applyClientSize = () => {
      const canCustomizeFontSize = features.canEditPreferences && !features.lockClientThemeAndFont;
      const stored =
        canCustomizeFontSize && typeof window !== "undefined"
          ? window.localStorage.getItem("vw-client-font-size")
          : null;
      const valid = new Set(["compact", "standard", "comfortable", "large"]);
      const resolved =
        stored && valid.has(stored)
          ? stored
          : platform.clientFontSize && valid.has(platform.clientFontSize)
            ? platform.clientFontSize
            : "comfortable";
      document.documentElement.dataset.clientFontSize = resolved;
    };
    applyClientSize();
    window.addEventListener("vw-client-font-size-change", applyClientSize);
    return () => window.removeEventListener("vw-client-font-size-change", applyClientSize);
  }, [features.canEditPreferences, features.lockClientThemeAndFont, platform.clientFontSize]);

  return null;
}

function LanguageSync() {
  const { user } = useAuth();
  const { setLanguage } = useLanguage();

  useEffect(() => {
    if (!user) return;
    let active = true;
    fetch(bankingPreferencesPath, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((prefs) => {
        if (active && prefs?.preferredLanguage) {
          setLanguage(normalizeLanguage(prefs.preferredLanguage));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user, setLanguage]);

  return null;
}

function PublicGuestSupport() {
  const { user, isLoading } = useAuth();
  const [location] = useLocation();
  const isAdminRoute = location === "/admin" || location.startsWith("/admin/");
  const enabled = !isLoading && !user && !isAdminRoute;
  return <FloatingGuestSupport enabled={enabled} />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <TooltipProvider>
          <ThemeSync />
          <LanguageSync />
          <Toaster />
          <OfflineIndicator />
          <Router />
          <PublicGuestSupport />
        </TooltipProvider>
      </LanguageProvider>
    </QueryClientProvider>
  );
}

export default App;

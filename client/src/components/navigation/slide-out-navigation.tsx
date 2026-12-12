import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  ArrowLeftRight, Bell, ChartNoAxesCombined, ChevronRight, CircleHelp, Clock3, CreditCard,
  LayoutDashboard, Lock, LogOut, Mail, Menu, Settings, Wallet, X,
} from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useClientUnreadCounts } from "@/hooks/use-chat";
import { useClientControls } from "@/hooks/use-client-controls";
import { VeritasLogo } from "@/components/veritas-logo";
import "./slide-out-navigation.css";

export const accountRoutes = [
  { icon: LayoutDashboard, label: "Dashboard", href: "/dashboard" },
  { icon: Wallet, label: "Accounts", href: "/accounts" },
  { icon: ChartNoAxesCombined, label: "Investments", href: "/investments" },
  { icon: Lock, label: "Fixed Terms", href: "/fixed-terms" },
  { icon: ArrowLeftRight, label: "Transfers", href: "/transfers" },
  { icon: CreditCard, label: "Cards", href: "/cards" },
  { icon: Clock3, label: "Transaction history", href: "/transactions" },
];
export const personalRoutes = [
  { icon: Settings, label: "Settings", href: "/settings" },
];

type Props = {
  location: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (href: string) => void;
  onLogout?: () => void;
  userName?: string | null;
};

function initialsFor(name?: string | null) {
  if (!name?.trim()) return "VW";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function useVisibleRoutes() {
  const { platform, features } = useClientControls();
  const visibleAccountRoutes = useMemo(() => {
    return accountRoutes.filter((route) => {
      if (route.href === "/accounts") return features.canViewAccounts;
      if (route.href === "/investments") return features.canViewInvestments;
      if (route.href === "/fixed-terms") return features.canViewFixedTerms;
      if (route.href === "/transfers") {
        return features.canTransferInternal || features.canWireExternal || features.canInstitutionalTransfer;
      }
      if (route.href === "/cards") return features.canAccessCards;
      if (route.href === "/transactions") return features.canViewTransactions;
      return true;
    });
  }, [features]);

  return {
    visibleAccountRoutes,
    portalName: platform.portalName || "Veritas Wealth",
    portalTagline: platform.portalTagline || "Private Banking",
    advisorName: platform.advisorName || "Private Advisor",
    advisorEmail: platform.advisorEmail || "veritaswealth@accountant.com",
    showAdvisorContactCard: features.showAdvisorContactCard,
    showQuickMoveFunds:
      features.showQuickMoveFunds &&
      (features.canTransferInternal || features.canWireExternal || features.canInstitutionalTransfer),
  };
}

export function DesktopSidebar({
  location,
  onNavigate,
  onLogout,
}: {
  location: string;
  onNavigate: (href: string) => void;
  onLogout?: () => void;
}) {
  const { visibleAccountRoutes, portalName, portalTagline, advisorName, advisorEmail, showAdvisorContactCard } = useVisibleRoutes();

  const renderLinks = (routes: typeof accountRoutes) =>
    routes.map(item => {
      const active = location === item.href || location.startsWith(item.href + "/");
      return (
        <button
          key={item.href}
          type="button"
          className={`qd-link${active ? " qd-link-active" : ""}`}
          aria-current={active ? "page" : undefined}
          onClick={() => onNavigate(item.href)}
          data-funds-action={["/transfers", "/investments"].includes(item.href) ? "" : undefined}
        >
          <item.icon size={17} strokeWidth={1.8} aria-hidden="true" />
          <span className="whitespace-nowrap">{item.label}</span>
        </button>
      );
    });

  return (
    <aside
      aria-label="Primary navigation"
      className="hidden lg:flex lg:sticky lg:top-0 lg:h-[100dvh] lg:self-start lg:w-64 lg:shrink-0 lg:flex-col bg-[var(--site-brand)] text-white border-r border-[var(--site-brand-border)] px-4 py-0 select-none"
    >
      <div className="min-h-[64px] flex items-center gap-3 px-2 border-b border-white/10 shrink-0">
        <span className="qd-brand-mark shrink-0">
          <VeritasLogo tone="on-dark" decorative className="w-[34px] h-[34px]" />
        </span>
        <span className="qd-brand-copy">
          <strong>{portalName}</strong>
          <small>{portalTagline}</small>
        </span>
      </div>

      <nav className="qd-nav flex-1 overflow-y-auto" aria-label="Account navigation">
        <p className="qd-section-label">Portfolio</p>
        <div className="qd-link-list">{renderLinks(visibleAccountRoutes)}</div>
        <div className="qd-nav-divider" />
        <p className="qd-section-label">Personal</p>
        <div className="qd-link-list">{renderLinks(personalRoutes)}</div>
      </nav>

      <div className="qd-sidebar-footer">
        {showAdvisorContactCard && (
          <section className="qd-advisor" aria-label="Advisor contact">
            <div className="qd-advisor-icon">
              <CircleHelp size={16} aria-hidden="true" />
            </div>
            <div className="qd-advisor-copy">
              <span className="qd-advisor-eyebrow">{advisorName}</span>
              <a href={`mailto:${advisorEmail}`}>Contact your advisor</a>
              <span className="qd-advisor-email">{advisorEmail}</span>
            </div>
          </section>
        )}
        {onLogout && (
          <button
            type="button"
            className="qd-signout"
            onClick={onLogout}
            data-testid="sidebar-signout"
          >
            <LogOut size={15} aria-hidden="true" />
            <span>Sign out</span>
          </button>
        )}
      </div>
    </aside>
  );
}

export function SlideOutNavigation({ location, open, onOpenChange, onNavigate, onLogout, userName }: Props) {
  const previousLocation = useRef(location);
  const { user } = useAuth();
  const { features } = useClientControls();
  const { visibleAccountRoutes, portalName, portalTagline, advisorName, advisorEmail, showAdvisorContactCard, showQuickMoveFunds } = useVisibleRoutes();
  const canOpenAlertsInbox = features.canViewInboxTab || features.canEditPreferences;
  const { totalUnread } = useClientUnreadCounts(Boolean(user && canOpenAlertsInbox));

  useEffect(() => {
    if (previousLocation.current !== location) {
      previousLocation.current = location;
      onOpenChange(false);
    }
  }, [location, onOpenChange]);

  const navigate = (href: string) => {
    onOpenChange(false);
    onNavigate(href);
  };
  const links = (routes: typeof accountRoutes) => routes.map(item => {
    const active = location === item.href || location.startsWith(item.href + "/");
    return (
      <button key={item.href} type="button" className={`qd-link${active ? " qd-link-active" : ""}`}
        aria-current={active ? "page" : undefined} onClick={() => navigate(item.href)}
        data-funds-action={["/transfers", "/investments"].includes(item.href) ? "" : undefined}>
        <item.icon size={17} strokeWidth={1.8} aria-hidden="true" />
        <span>{item.label}</span>
      </button>
    );
  });
  const pageLabel = location === "/profile" ? "Profile" : [...accountRoutes, ...personalRoutes].find(item =>
    location === item.href || location.startsWith(item.href + "/"))?.label ?? "Client portal";

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <header className="qd-topbar">
        <div className="qd-topbar-left">
          <DialogPrimitive.Trigger asChild>
            <button type="button" className="qd-icon-button lg:hidden" data-testid="sidebar-toggle"
              aria-label="Open menu" aria-controls="veritas-side-navigation">
              <Menu size={19} aria-hidden="true" />
            </button>
          </DialogPrimitive.Trigger>
          <div className="qd-breadcrumb" aria-label={`Current page: ${pageLabel}`}>
            <span className="qd-breadcrumb-label lg:hidden">{portalName.toUpperCase()}</span>
            <ChevronRight size={14} className="lg:hidden" aria-hidden="true" />
            <span className="qd-breadcrumb-current" aria-current="page">{pageLabel}</span>
          </div>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          {showQuickMoveFunds && (
            <button
              type="button"
              onClick={() => navigate("/transfers")}
              data-funds-action=""
              className="hidden sm:inline-flex items-center gap-1.5 h-9 px-3.5 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-card hover:bg-slate-50 dark:hover:bg-muted text-slate-800 dark:text-foreground text-xs font-medium transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              <span>Move funds</span>
            </button>
          )}
          {canOpenAlertsInbox && (
            <button
              type="button"
              onClick={() => navigate("/settings?tab=notifications")}
              data-testid="topbar-notifications-button"
              aria-label={totalUnread > 0 ? `Alerts and inbox (${totalUnread} unread)` : "Alerts and inbox"}
              title="Alerts & Inbox"
              className="relative inline-flex items-center justify-center h-9 w-9 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-card hover:bg-slate-50 dark:hover:bg-muted text-slate-700 dark:text-foreground transition-colors shrink-0"
            >
              <Bell size={16} aria-hidden="true" />
              {totalUnread > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--site-brand)] dark:bg-primary text-white text-[10px] font-semibold tabular-nums grid place-items-center border border-white dark:border-card">
                  {totalUnread > 99 ? "99+" : totalUnread}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            className="inline-flex items-center gap-2.5 h-9 px-2.5 sm:px-3 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-card hover:bg-slate-50 dark:hover:bg-muted text-slate-800 dark:text-foreground text-xs font-medium transition-colors shrink-0"
            data-testid="profile-button"
            aria-label="Open profile"
            onClick={() => navigate("/profile")}
          >
            <span className="w-6 h-6 rounded-full bg-[var(--site-brand)] text-[var(--site-accent-on-dark)] dark:bg-primary/25 dark:text-foreground text-[10px] font-semibold tracking-tight grid place-items-center shrink-0">
              {initialsFor(userName)}
            </span>
            {userName && <span className="hidden sm:inline whitespace-nowrap">{userName}</span>}
          </button>
        </div>
      </header>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="qd-scrim" data-testid="drawer-scrim" />
        <DialogPrimitive.Content id="veritas-side-navigation" className="qd-drawer"
          data-testid="sidebar-panel" aria-describedby={undefined}>
          <div className="qd-drawer-head">
            <div className="qd-brand">
              <span className="qd-brand-mark">
                <VeritasLogo tone="on-dark" decorative className="w-[34px] h-[34px]" />
              </span>
              <span className="qd-brand-copy">
                <DialogPrimitive.Title asChild><strong>{portalName}</strong></DialogPrimitive.Title>
                <small>{portalTagline}</small>
              </span>
            </div>
            <DialogPrimitive.Close asChild>
              <button type="button" className="qd-close-button" data-testid="sidebar-close"
                aria-label="Close menu"><X size={18} aria-hidden="true" /></button>
            </DialogPrimitive.Close>
          </div>
          <nav className="qd-nav" aria-label="Account navigation">
            <p className="qd-section-label">Portfolio</p>
            <div className="qd-link-list">{links(visibleAccountRoutes)}</div>
            <div className="qd-nav-divider" />
            <p className="qd-section-label">Personal</p>
            <div className="qd-link-list">{links(personalRoutes)}</div>
          </nav>
          <div className="qd-sidebar-footer">
            {showAdvisorContactCard && (
              <section className="qd-advisor" aria-label="Advisor contact">
                <div className="qd-advisor-icon"><CircleHelp size={16} aria-hidden="true" /></div>
                <div className="qd-advisor-copy">
                  <span className="qd-advisor-eyebrow">{advisorName}</span>
                  <a href={`mailto:${advisorEmail}`}>Contact your advisor</a>
                  <span className="qd-advisor-email">{advisorEmail}</span>
                </div>
                <a className="qd-email-action" href={`mailto:${advisorEmail}`}
                  aria-label="Email your advisor"><Mail size={16} aria-hidden="true" /></a>
              </section>
            )}
            {onLogout && (
              <button
                type="button"
                className="qd-signout"
                onClick={() => {
                  onOpenChange(false);
                  onLogout();
                }}
                data-testid="drawer-signout"
              >
                <LogOut size={15} aria-hidden="true" />
                <span>Sign out</span>
              </button>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

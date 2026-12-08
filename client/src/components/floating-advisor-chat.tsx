import { useState } from "react";
import { MessageSquare, X } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useClientControls } from "@/hooks/use-client-controls";
import { useClientUnreadCounts } from "@/hooks/use-chat";
import { ClientAdvisorChat } from "@/components/client-advisor-chat";
import { cn } from "@/lib/utils";

export function FloatingAdvisorChat({ scrolled }: { scrolled: boolean }) {
  const { user } = useAuth();
  const { features } = useClientControls();
  const [location, setLocation] = useLocation();
  const searchString = useSearch();
  const [open, setOpen] = useState(false);

  const canUseChat = Boolean(
    user &&
    features.canUseLiveChat &&
    (features.canViewSupportTab || features.canViewInboxTab),
  );
  const { unreadChat } = useClientUnreadCounts(canUseChat);

  const onDedicatedChatPage =
    (location === "/settings" || location === "/profile") &&
    new URLSearchParams(searchString).get("tab") === "chat";

  if (!canUseChat || onDedicatedChatPage) {
    return null;
  }

  const collapsed = scrolled && !open;

  return (
    <div
      data-testid="floating-advisor-chat-root"
      className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40 flex flex-col items-end gap-3 pointer-events-none"
    >
      {open && (
        <div className="pointer-events-auto animate-in fade-in slide-in-from-bottom-2 duration-150">
          <ClientAdvisorChat
            compact
            onClose={() => setOpen(false)}
            onExpand={() => {
              setOpen(false);
              setLocation("/settings?tab=chat");
            }}
          />
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="floating-chat-button"
        data-collapsed={collapsed ? "true" : "false"}
        aria-label={
          open
            ? "Close live support chat"
            : unreadChat > 0
              ? `Support (${unreadChat} unread)`
              : "Support"
        }
        aria-expanded={open}
        title="Live Support"
        className={cn(
          "pointer-events-auto group relative inline-flex items-center justify-center rounded-lg border border-white/15 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white shadow-lg transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--site-accent)] focus-visible:ring-offset-2",
          collapsed ? "h-11 w-11 px-0" : "h-11 px-4 gap-2",
        )}
      >
        {open ? (
          <X className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
        )}

        <span
          className={cn(
            "text-xs font-semibold whitespace-nowrap overflow-hidden transition-all duration-200",
            collapsed ? "max-w-0 opacity-0" : "max-w-[130px] opacity-100",
          )}
        >
          {open ? "Close Support" : "Support"}
        </span>

        {!open && unreadChat > 0 && (
          <span
            data-testid="floating-chat-unread-count"
            className={cn(
              "inline-flex items-center justify-center rounded bg-emerald-500 text-white font-semibold tabular-nums",
              collapsed
                ? "absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 text-[10px] border-2 border-[#F6F7F8] dark:border-background"
                : "min-w-5 h-5 px-1.5 text-[11px]",
            )}
          >
            {unreadChat > 99 ? "99+" : unreadChat}
          </span>
        )}
      </button>
    </div>
  );
}

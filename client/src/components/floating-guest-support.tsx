import { useEffect, useState } from "react";
import { MessageSquare, X } from "lucide-react";
import { GUEST_SUPPORT_TOPICS, type GuestSupportTopic } from "@shared/chat";
import { OPEN_GUEST_SUPPORT_EVENT, useGuestSupportChat } from "@/hooks/use-guest-chat";
import { GuestSupportChat } from "@/components/guest-support-chat";
import { cn } from "@/lib/utils";

export function FloatingGuestSupport({ enabled }: { enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [initialTopic, setInitialTopic] = useState<GuestSupportTopic>("password_reset");
  const chat = useGuestSupportChat(enabled);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onOpen = (ev: Event) => {
      const detailTopic = (ev as CustomEvent<{ topic?: GuestSupportTopic }>).detail?.topic;
      if (detailTopic && GUEST_SUPPORT_TOPICS.includes(detailTopic)) {
        setInitialTopic(detailTopic);
      }
      setOpen(true);
    };
    window.addEventListener(OPEN_GUEST_SUPPORT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_GUEST_SUPPORT_EVENT, onOpen);
  }, [enabled]);

  if (!enabled) {
    return null;
  }

  const unread = chat.unreadCount;

  return (
    <div
      data-testid="floating-guest-support-root"
      className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-50 flex flex-col items-end gap-3 pointer-events-none"
    >
      {open && (
        <div className="pointer-events-auto animate-in fade-in slide-in-from-bottom-2 duration-150">
          <GuestSupportChat
            chat={chat}
            initialTopic={initialTopic}
            onClose={() => setOpen(false)}
          />
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="floating-guest-support-button"
        aria-label={
          open
            ? "Close pre-login support chat"
            : unread > 0
              ? `Live Support (${unread} unread)`
              : "Live Support"
        }
        aria-expanded={open}
        className={cn(
          "pointer-events-auto group relative inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-white/15 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] px-4 text-white shadow-lg transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--site-accent)] focus-visible:ring-offset-2 whitespace-nowrap shrink-0",
        )}
      >
        {open ? (
          <X className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
        )}
        <span className="text-xs font-semibold">
          {open ? "Close Support" : "Support · Help"}
        </span>
        {!open && unread > 0 && (
          <span
            data-testid="floating-guest-unread-count"
            className="inline-flex items-center justify-center rounded bg-emerald-500 px-1.5 min-w-5 h-5 text-[11px] font-semibold text-white tabular-nums"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
    </div>
  );
}

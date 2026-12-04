import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, CheckCheck, Maximize2, MessageSquare, Send, X } from "lucide-react";
import { CHAT_RETENTION_DAYS } from "@shared/chat";
import { useClientAdvisorChat } from "@/hooks/use-chat";
import { useClientControls } from "@/hooks/use-client-controls";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type ClientAdvisorChatProps = {
  compact?: boolean;
  onExpand?: () => void;
  onClose?: () => void;
};

export function ClientAdvisorChat({ compact = false, onExpand, onClose }: ClientAdvisorChatProps) {
  const { platform } = useClientControls();
  const advisorName = platform.advisorName || "Private Advisor";

  const {
    messages,
    unreadCount,
    isLoading,
    isError,
    refetch,
    wsConnected,
    sendMessage,
    sending,
    sendError,
    markRead,
  } = useClientAdvisorChat(true);

  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (unreadCount > 0) {
      markRead();
    }
  }, [unreadCount, markRead]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    try {
      await sendMessage(trimmed);
      setDraft("");
    } catch {
      // sendError rendered inline
    }
  };

  return (
    <section
      data-testid={compact ? "floating-chat-panel" : "client-advisor-chat"}
      aria-label="Live advisor chat"
      className={cn(
        "rounded-lg border border-slate-200 dark:border-border bg-white dark:bg-card overflow-hidden flex flex-col",
        compact
          ? "w-[min(calc(100vw-2rem),380px)] shadow-2xl border-[var(--site-brand)]/25 dark:border-primary/30"
          : "border-t-2 border-t-[var(--site-brand)] dark:border-t-primary shadow-sm",
      )}
    >
      <div
        className={cn(
          "flex items-start justify-between gap-3 border-b border-white/10 bg-[var(--site-brand)] text-white",
          compact ? "px-4 py-3" : "px-5 py-4 sm:px-6",
        )}
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-white/12 text-white">
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span
              aria-hidden="true"
              className={cn(
                "absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--site-brand)]",
                wsConnected ? "bg-emerald-400" : "bg-amber-300",
              )}
            />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white">
                Live Chat
              </span>
              <h2 className="text-sm font-semibold text-white truncate">
                {advisorName}
              </h2>
            </div>
            <p className="mt-1 text-[11px] text-white/80 leading-relaxed">
              {wsConnected ? "Real-time connection active" : "Encrypted direct portal chat"} · Messages auto-delete after {CHAT_RETENTION_DAYS} days.
            </p>
          </div>
        </div>

        {(onExpand || onClose) && (
          <div className="flex items-center gap-1 shrink-0">
            {onExpand && (
              <button
                type="button"
                onClick={onExpand}
                data-testid="floating-chat-expand"
                aria-label="Open full Live Chat in Settings"
                title="Open full Live Chat"
                className="inline-flex h-7 w-7 items-center justify-center rounded text-white/80 hover:bg-white/15 hover:text-white transition-colors"
              >
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                data-testid="floating-chat-close"
                aria-label="Close Live Chat drawer"
                className="inline-flex h-7 w-7 items-center justify-center rounded text-white/80 hover:bg-white/15 hover:text-white transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        className={cn(
          "overflow-y-auto space-y-3 bg-slate-50/70 dark:bg-muted/15 custom-scrollbar",
          compact ? "h-[280px] px-4 py-3.5" : "h-[380px] px-5 py-4 sm:px-6",
        )}
      >
        {isLoading ? (
          <p className="py-12 text-center text-xs text-slate-500 dark:text-muted-foreground">
            Loading conversation…
          </p>
        ) : isError ? (
          <div className="py-10 text-center space-y-2">
            <p className="text-xs text-destructive">Unable to load your conversation right now.</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        ) : messages.length === 0 ? (
          <div className="py-12 text-center space-y-1.5">
            <MessageSquare className="h-5 w-5 mx-auto text-slate-300 dark:text-muted-foreground" />
            <p className="text-xs font-medium text-slate-700 dark:text-foreground">No direct messages yet</p>
            <p className="text-xs text-slate-500 dark:text-muted-foreground max-w-md mx-auto">
              Send a message below to chat directly with your administrator or advisor. Replies appear here live.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isClient = msg.senderRole === "client";
            return (
              <div
                key={msg.id}
                data-testid={`client-chat-msg-${msg.id}`}
                className={cn("flex flex-col", isClient ? "items-end" : "items-start")}
              >
                <div
                  className={cn(
                    "max-w-[85%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed border",
                    isClient
                      ? "bg-[var(--site-brand)] text-white border-[var(--site-brand)] dark:bg-primary dark:text-primary-foreground dark:border-primary"
                      : "bg-white dark:bg-card text-slate-800 dark:text-foreground border-slate-200 dark:border-border shadow-2xs",
                  )}
                >
                  <div
                    className={cn(
                      "flex items-center justify-between gap-3 text-[10px] mb-1",
                      isClient ? "text-white/75 dark:text-primary-foreground/75" : "text-slate-400 dark:text-muted-foreground",
                    )}
                  >
                    <span className="font-semibold">
                      {isClient ? "You" : msg.senderName}
                    </span>
                    <span className="tabular-nums">
                      {new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                  {isClient && (
                    <div className="mt-1 flex justify-end text-[10px] text-white/70 dark:text-primary-foreground/70">
                      {msg.readByAdminAt ? (
                        <span className="inline-flex items-center gap-0.5">
                          <CheckCheck className="h-3 w-3" /> Read
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5">
                          <Check className="h-3 w-3" /> Sent
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      <form
        onSubmit={handleSend}
        className={cn(
          "border-t border-slate-100 dark:border-border bg-white dark:bg-card space-y-2",
          compact ? "px-3.5 py-3" : "px-5 py-3.5 sm:px-6",
        )}
      >
        {sendError && (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {sendError}
          </p>
        )}
        <div className={cn("flex gap-2", compact ? "items-end" : "flex-col sm:flex-row sm:items-end")}>
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={compact ? "Message your advisor…" : "Write a direct message to your advisor or administrator…"}
            rows={compact ? 1 : 2}
            maxLength={4000}
            data-testid={compact ? "floating-chat-input" : "client-chat-input"}
            className={cn(
              "flex-1 resize-none border-slate-200 dark:border-border bg-white dark:bg-background text-xs sm:text-sm",
              compact ? "min-h-[40px] max-h-[96px]" : "min-h-[56px]",
            )}
          />
          <Button
            type="submit"
            size="sm"
            disabled={!draft.trim() || sending}
            data-testid={compact ? "floating-chat-send" : "client-chat-send"}
            className="h-10 px-4 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white whitespace-nowrap shrink-0 gap-1.5"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {!compact && <span>{sending ? "Sending…" : "Send message"}</span>}
          </Button>
        </div>
      </form>
    </section>
  );
}

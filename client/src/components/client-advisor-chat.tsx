import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, CheckCheck, MessageSquare, Send } from "lucide-react";
import { CHAT_RETENTION_DAYS } from "@shared/chat";
import { useClientAdvisorChat } from "@/hooks/use-chat";
import { useClientControls } from "@/hooks/use-client-controls";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export function ClientAdvisorChat() {
  const { platform } = useClientControls();
  const advisorTitle = platform.advisorName
    ? `${platform.advisorName} — Direct Portal Chat`
    : "Private Advisor — Direct Portal Chat";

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
      data-testid="client-advisor-chat"
      className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--site-soft-tint)] dark:bg-primary/15 text-[var(--site-brand)] dark:text-primary">
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                {advisorTitle}
              </h2>
              <span className="text-[11px] font-medium text-slate-500 dark:text-muted-foreground">
                {wsConnected ? "Live connection active" : "Encrypted portal messaging"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
              Message your private banking administrator directly inside the portal with real-time replies. Messages auto-delete after {CHAT_RETENTION_DAYS} days.
            </p>
          </div>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="max-h-[360px] min-h-[220px] overflow-y-auto px-5 py-4 sm:px-6 space-y-3 bg-slate-50/40 dark:bg-muted/10"
      >
        {isLoading ? (
          <p className="py-10 text-center text-xs text-slate-500 dark:text-muted-foreground">
            Loading conversation…
          </p>
        ) : isError ? (
          <div className="py-8 text-center space-y-2">
            <p className="text-xs text-destructive">Unable to load your conversation right now.</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        ) : messages.length === 0 ? (
          <div className="py-10 text-center space-y-1.5">
            <MessageSquare className="h-5 w-5 mx-auto text-slate-300 dark:text-muted-foreground" />
            <p className="text-xs font-medium text-slate-700 dark:text-foreground">No direct messages yet</p>
            <p className="text-xs text-slate-500 dark:text-muted-foreground max-w-md mx-auto">
              Send a message below to reach your administrator or advisor directly. Replies appear here live.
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
                      : "bg-white dark:bg-card text-slate-800 dark:text-foreground border-slate-200 dark:border-border",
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
        className="border-t border-slate-100 dark:border-border bg-white dark:bg-card px-5 py-3.5 sm:px-6 space-y-2.5"
      >
        {sendError && (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {sendError}
          </p>
        )}
        <div className="flex flex-col sm:flex-row gap-2.5 sm:items-end">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder="Write a direct message to your advisor or administrator…"
            rows={2}
            maxLength={4000}
            data-testid="client-chat-input"
            className="min-h-[56px] flex-1 resize-none border-slate-200 dark:border-border bg-white dark:bg-background text-xs sm:text-sm"
          />
          <Button
            type="submit"
            size="sm"
            disabled={!draft.trim() || sending}
            data-testid="client-chat-send"
            className="h-10 px-4 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white whitespace-nowrap shrink-0 gap-1.5"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {sending ? "Sending…" : "Send message"}
          </Button>
        </div>
      </form>
    </section>
  );
}

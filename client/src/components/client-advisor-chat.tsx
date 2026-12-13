import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCheck,
  Headphones,
  Maximize2,
  MessageSquare,
  Send,
  Sparkles,
  X,
} from "lucide-react";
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

const QUICK_AI_PROMPTS = [
  "Explain my fixed-term holdings",
  "Why is my transfer pending?",
  "What's on my screen right now?",
  "How do I enable 2FA security?",
];

function sanitizeSupportTitle(rawName?: string | null): string {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (!name || /admin|private advisor/i.test(name)) {
    return "Veritas Support";
  }
  return name;
}

function isSafeInternalRoute(route: string): boolean {
  return typeof route === "string" && route.startsWith("/") && !route.startsWith("//");
}

export function ClientAdvisorChat({ compact = false, onExpand, onClose }: ClientAdvisorChatProps) {
  const { platform, features } = useClientControls();
  const [, setLocation] = useLocation();
  const supportName = sanitizeSupportTitle(platform.advisorName);

  const {
    messages,
    unreadCount,
    mode,
    aiAvailable,
    aiUnavailableError,
    isLoading,
    isError,
    refetch,
    wsConnected,
    remoteTyping,
    isAiResponding,
    sendTyping,
    sendMessage,
    sending,
    sendError,
    retryAi,
    retryingAi,
    escalateToSupport,
    escalating,
    switchToAiMode,
    switchingToAi,
    markRead,
  } = useClientAdvisorChat(true);

  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const typingSentRef = useRef(false);

  const stopTypingSignal = () => {
    if (typeof window !== "undefined" && typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (typingSentRef.current) {
      typingSentRef.current = false;
      sendTyping(false);
    }
  };

  useEffect(() => {
    return () => {
      stopTypingSignal();
    };
  }, []);

  useEffect(() => {
    if (unreadCount > 0) {
      markRead();
    }
  }, [unreadCount, markRead]);

  const showTypingIndicator = Boolean(isAiResponding || remoteTyping);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, mode, showTypingIndicator]);

  const handleDraftChange = (nextValue: string) => {
    setDraft(nextValue);
    if (typeof window === "undefined") return;
    if (nextValue.trim().length > 0) {
      if (!typingSentRef.current) {
        typingSentRef.current = true;
        sendTyping(true);
      }
      if (typingTimerRef.current !== null) {
        window.clearTimeout(typingTimerRef.current);
      }
      typingTimerRef.current = window.setTimeout(() => {
        typingTimerRef.current = null;
        typingSentRef.current = false;
        sendTyping(false);
      }, 2_500);
    } else {
      stopTypingSignal();
    }
  };

  const handleSendText = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending || isLoading) return;
    stopTypingSignal();
    const clearedDraft = text === draft;
    if (clearedDraft) setDraft("");
    try {
      await sendMessage({ message: trimmed, mode });
    } catch (err: any) {
      if (clearedDraft && !err?.code?.startsWith?.("AI_")) {
        setDraft(trimmed);
      }
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await handleSendText(draft);
  };

  const handleNavigate = (route: string) => {
    if (!isSafeInternalRoute(route)) return;
    if (compact && onClose) onClose();
    setLocation(route);
  };

  const aiPermitted = features.canUseAiAssistant;
  const isAiMode = aiPermitted && mode === "ai";
  const typingIsAssistant = isAiResponding || remoteTyping?.senderRole === "assistant";
  const typingLabel = typingIsAssistant
    ? "Veritas Bot is typing…"
    : `${remoteTyping?.senderName || supportName} is typing…`;

  if (!features.canUseLiveChat) {
    return (
      <section className="rounded-lg border border-slate-200 dark:border-border bg-white dark:bg-card p-6 text-center text-xs text-slate-500 dark:text-muted-foreground">
        Live support chat is currently disabled for your profile.
      </section>
    );
  }

  return (
    <section
      data-testid={compact ? "floating-chat-panel" : "client-advisor-chat"}
      aria-label="Live support chat"
      className={cn(
        "rounded-lg border border-slate-200 dark:border-border bg-white dark:bg-card overflow-hidden flex flex-col",
        compact
          ? "w-[min(calc(100vw-2rem),396px)] shadow-2xl border-[var(--site-brand)]/25 dark:border-primary/30"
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
            {isAiMode ? (
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Headphones className="h-4 w-4" aria-hidden="true" />
            )}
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
                {isAiMode ? "Concierge Bot" : "Live Support"}
              </span>
              <h2 className="text-sm font-semibold text-white truncate">
                {isAiMode ? "Veritas Bot" : supportName}
              </h2>
            </div>
            <p className="mt-1 text-[11px] text-white/80 leading-relaxed">
              {isAiMode
                ? "Quick help for portal & settings · Switch to Support anytime"
                : wsConnected
                  ? "Connected directly to Veritas Support"
                  : "Encrypted live support channel"}{" "}
              · Conversation auto-deletes when your session expires.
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
                aria-label="Open full Live Support in Settings"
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
                aria-label="Close Live Support drawer"
                className="inline-flex h-7 w-7 items-center justify-center rounded text-white/80 hover:bg-white/15 hover:text-white transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Mode status & handoff strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-border bg-slate-50/90 dark:bg-muted/25 px-4 py-2 text-[11px]">
        <div className="flex items-center gap-1.5 text-slate-600 dark:text-muted-foreground min-w-0">
          {isAiMode ? (
            <>
              <Sparkles className="h-3.5 w-3.5 text-[var(--site-brand)] dark:text-primary shrink-0" />
              <span className="truncate font-medium text-slate-700 dark:text-foreground">
                Veritas Bot active — portfolio, fixed terms &amp; portal help
              </span>
            </>
          ) : (
            <>
              <Headphones className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="truncate font-medium text-emerald-700 dark:text-emerald-300">
                Connected to Veritas Support Desk
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isAiMode ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={escalating}
              onClick={() => void escalateToSupport(undefined)}
              data-testid="button-connect-support"
              className="h-7 px-2.5 text-[11px] font-medium border-slate-200 dark:border-border bg-white dark:bg-card gap-1"
            >
              <Headphones className="h-3 w-3" />
              {escalating ? "Connecting…" : "Connect to Support"}
            </Button>
          ) : aiPermitted && aiAvailable ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={switchingToAi}
              onClick={() => void switchToAiMode()}
              data-testid="button-switch-ai"
              className="h-7 px-2.5 text-[11px] font-medium border-slate-200 dark:border-border bg-white dark:bg-card gap-1"
            >
              <Sparkles className="h-3 w-3" />
              {switchingToAi ? "Switching…" : "Ask Veritas Bot"}
            </Button>
          ) : aiPermitted ? (
            <span
              data-testid="badge-ai-offline"
              className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200"
            >
              <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
              Veritas Bot offline · Support active
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/80 dark:bg-emerald-950/30 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200">
              <Headphones className="h-3 w-3 shrink-0" aria-hidden="true" />
              Direct Support active
            </span>
          )}
        </div>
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
        ) : messages.length === 0 && !showTypingIndicator ? (
          <div className="py-6 text-center space-y-3">
            <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-md bg-[var(--site-soft-tint)] dark:bg-primary/15 text-[var(--site-brand)] dark:text-primary">
              {isAiMode ? <Sparkles className="h-4 w-4" /> : <MessageSquare className="h-4 w-4" />}
            </div>
            <div className="space-y-1">
              <p className="text-xs font-semibold text-slate-800 dark:text-foreground">
                {isAiMode ? "How can Veritas Bot help today?" : "Direct message with Veritas Support"}
              </p>
              <p className="text-xs text-slate-500 dark:text-muted-foreground max-w-md mx-auto">
                {isAiMode
                  ? "Ask anything about your accounts, fixed terms, investments, cards, fees, or transfers — or tap Connect to Support anytime."
                  : "Send a message below to chat directly with Veritas Support. Replies appear here live."}
              </p>
            </div>
            {isAiMode && (
              <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                {QUICK_AI_PROMPTS.slice(0, compact ? 2 : 4).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => void handleSendText(prompt)}
                    className="rounded-md border border-slate-200 dark:border-border bg-white dark:bg-card px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-foreground hover:border-[var(--site-brand)]/40 hover:bg-slate-50 dark:hover:bg-muted/40 transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const isClient = msg.senderRole === "client";
              const isAssistant = msg.senderRole === "assistant";
              const isPendingOptimistic = msg.id < 0;
              const suggestedRoutes = Array.isArray(msg.metadata?.suggestedRoutes)
                ? msg.metadata.suggestedRoutes.filter((r) => r && isSafeInternalRoute(r.route))
                : [];

              return (
                <div
                  key={msg.id}
                  data-testid={`client-chat-msg-${msg.id}`}
                  className={cn("flex flex-col", isClient ? "items-end" : "items-start")}
                >
                  <div
                    className={cn(
                      "max-w-[88%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed border",
                      isClient
                        ? "bg-[var(--site-brand)] text-white border-[var(--site-brand)] dark:bg-primary dark:text-primary-foreground dark:border-primary"
                        : isAssistant
                          ? "bg-white dark:bg-card text-slate-800 dark:text-foreground border-slate-200 dark:border-border shadow-2xs"
                          : "bg-emerald-50/70 dark:bg-emerald-950/30 text-slate-900 dark:text-foreground border-emerald-200 dark:border-emerald-800/60 shadow-2xs",
                    )}
                  >
                    <div
                      className={cn(
                        "flex items-center justify-between gap-3 text-[10px] mb-1",
                        isClient
                          ? "text-white/75 dark:text-primary-foreground/75"
                          : isAssistant
                            ? "text-[var(--site-brand)] dark:text-primary"
                            : "text-emerald-700 dark:text-emerald-300",
                      )}
                    >
                      <span className="inline-flex items-center gap-1 font-semibold">
                        {isAssistant && <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />}
                        {isClient ? "You" : msg.senderName}
                      </span>
                      <span className="tabular-nums opacity-80">
                        {new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap break-words">{msg.body}</p>

                    {suggestedRoutes.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-border flex flex-wrap gap-1.5">
                        {suggestedRoutes.map((action) => (
                          <button
                            key={`${action.route}-${action.label}`}
                            type="button"
                            onClick={() => handleNavigate(action.route)}
                            data-testid="chat-suggested-route"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-border bg-slate-50 dark:bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-[var(--site-brand)] dark:text-primary hover:bg-slate-100 dark:hover:bg-muted transition-colors"
                          >
                            <span>{action.label}</span>
                            <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    )}

                    {isAssistant && msg.metadata?.offerSupport && isAiMode && (
                      <div className="mt-2 pt-2 border-t border-slate-100 dark:border-border flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-500 dark:text-muted-foreground">
                          Need human review?
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={escalating}
                          onClick={() => void escalateToSupport(undefined)}
                          className="h-6 px-2 text-[11px] border-slate-200 dark:border-border gap-1"
                        >
                          <Headphones className="h-3 w-3" />
                          Connect to Support
                        </Button>
                      </div>
                    )}

                    {isClient && (
                      <div className="mt-1 flex justify-end text-[10px] text-white/70 dark:text-primary-foreground/70">
                        {isPendingOptimistic ? (
                          <span className="opacity-85">Sending…</span>
                        ) : msg.readByAdminAt ? (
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
            })}

            {showTypingIndicator && (
              <div
                data-testid="chat-typing-indicator"
                role="status"
                aria-live="polite"
                className="flex flex-col items-start"
              >
                <div
                  className={cn(
                    "inline-flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-2xs",
                    typingIsAssistant
                      ? "bg-white dark:bg-card text-slate-700 dark:text-foreground border-slate-200 dark:border-border"
                      : "bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800/60",
                  )}
                >
                  {typingIsAssistant ? (
                    <Sparkles className="h-3.5 w-3.5 text-[var(--site-brand)] dark:text-primary shrink-0 animate-pulse" aria-hidden="true" />
                  ) : (
                    <Headphones className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 animate-pulse" aria-hidden="true" />
                  )}
                  <span className="font-medium">{typingLabel}</span>
                  <span className="inline-flex items-center gap-1" aria-hidden="true">
                    <span className="h-1.5 w-1.5 rounded-full bg-current opacity-75 animate-bounce [animation-delay:-0.3s]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-current opacity-75 animate-bounce [animation-delay:-0.15s]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-current opacity-75 animate-bounce" />
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <form
        onSubmit={handleSend}
        className={cn(
          "border-t border-slate-100 dark:border-border bg-white dark:bg-card space-y-2",
          compact ? "px-3.5 py-3" : "px-5 py-3.5 sm:px-6",
        )}
      >
        {(sendError || aiUnavailableError) && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-900 dark:text-amber-200"
          >
            <span className="flex items-center gap-1.5 min-w-0 flex-1">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{sendError || "Veritas Bot is temporarily unavailable."}</span>
            </span>
            {isAiMode && (
              <div className="flex items-center gap-1.5 shrink-0">
                {aiAvailable && messages.some((m) => m.senderRole === "client") && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={retryingAi || escalating}
                    onClick={() => void retryAi().catch(() => {})}
                    data-testid="button-retry-ai"
                    className="h-6 px-2 text-[11px] border-amber-300 dark:border-amber-700 bg-white dark:bg-card whitespace-nowrap"
                  >
                    {retryingAi ? "Retrying…" : "Retry"}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={escalating || retryingAi}
                  onClick={() => void escalateToSupport(undefined)}
                  className="h-6 px-2 text-[11px] border-amber-300 dark:border-amber-700 bg-white dark:bg-card whitespace-nowrap"
                >
                  Connect to Support
                </Button>
              </div>
            )}
          </div>
        )}
        <div className={cn("flex gap-2", compact ? "items-end" : "flex-col sm:flex-row sm:items-end")}>
          <Textarea
            value={draft}
            onChange={(e) => handleDraftChange(e.target.value)}
            onBlur={stopTypingSignal}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              isAiMode
                ? compact
                  ? "Ask Veritas Bot about this page…"
                  : "Ask Veritas Bot about fixed terms, holdings, cards, fees, transfers, or settings…"
                : compact
                  ? "Message Veritas Support…"
                  : "Write a message to Veritas Support…"
            }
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
            disabled={!draft.trim() || sending || isLoading}
            data-testid={compact ? "floating-chat-send" : "client-chat-send"}
            className="h-10 px-4 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white whitespace-nowrap shrink-0 gap-1.5"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {!compact && <span>{sending ? "Sending…" : "Send"}</span>}
          </Button>
        </div>
      </form>
    </section>
  );
}

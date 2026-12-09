import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCheck,
  Headphones,
  LogOut,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  GUEST_SUPPORT_TOPICS,
  GUEST_SUPPORT_TOPIC_LABELS,
  type GuestSupportTopic,
} from "@shared/chat";
import type { useGuestSupportChat } from "@/hooks/use-guest-chat";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type GuestSupportChatProps = {
  chat: ReturnType<typeof useGuestSupportChat>;
  initialTopic?: GuestSupportTopic;
  onClose?: () => void;
};

function isSafePublicRoute(route: string): boolean {
  return route === "/auth" || route === "/activate" || route === "/company" || route === "/";
}

export function GuestSupportChat({ chat, initialTopic, onClose }: GuestSupportChatProps) {
  const [, setLocation] = useLocation();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [clientRef, setClientRef] = useState("");
  const [topic, setTopic] = useState<GuestSupportTopic>(initialTopic ?? "password_reset");
  const [initialMessage, setInitialMessage] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const typingSentRef = useRef(false);

  useEffect(() => {
    if (initialTopic) {
      setTopic(initialTopic);
    }
  }, [initialTopic]);

  const stopTypingSignal = () => {
    if (typeof window !== "undefined" && typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (typingSentRef.current) {
      typingSentRef.current = false;
      chat.sendTyping(false);
    }
  };

  useEffect(() => {
    return () => {
      stopTypingSignal();
    };
  }, []);

  useEffect(() => {
    if (chat.active && chat.unreadCount > 0) {
      chat.markRead();
    }
  }, [chat.active, chat.unreadCount]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [chat.messages.length, chat.remoteTyping, chat.mode]);

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!name.trim() || !email.trim() || !initialMessage.trim()) {
      setFormError("Please enter your name, email address, and how we can assist.");
      return;
    }
    try {
      await chat.startSession({
        name: name.trim(),
        email: email.trim(),
        clientRef: clientRef.trim() ? clientRef.trim() : undefined,
        topic,
        initialMessage: initialMessage.trim(),
      });
      setInitialMessage("");
    } catch (err: any) {
      setFormError(err?.message || "Unable to connect to Veritas Support.");
    }
  };

  const handleDraftChange = (val: string) => {
    setDraft(val);
    if (typeof window === "undefined") return;
    if (val.trim().length > 0) {
      if (!typingSentRef.current) {
        typingSentRef.current = true;
        chat.sendTyping(true);
      }
      if (typingTimerRef.current !== null) {
        window.clearTimeout(typingTimerRef.current);
      }
      typingTimerRef.current = window.setTimeout(() => {
        typingTimerRef.current = null;
        typingSentRef.current = false;
        chat.sendTyping(false);
      }, 2_500);
    } else {
      stopTypingSignal();
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || chat.sending) return;
    stopTypingSignal();
    setDraft("");
    try {
      await chat.sendMessage({ message: trimmed, mode: chat.mode });
    } catch {
      setDraft(trimmed);
    }
  };

  const isAiMode = chat.aiAvailable && chat.mode === "ai";
  const typingIsAssistant = chat.remoteTyping?.senderRole === "assistant";
  const typingLabel = typingIsAssistant
    ? "Veritas Bot is typing…"
    : `${chat.remoteTyping?.senderName || "Veritas Support"} is typing…`;

  return (
    <section
      data-testid="floating-guest-support-panel"
      aria-label="Pre-login live support chat"
      className="w-[min(calc(100vw-2rem),400px)] rounded-lg border border-[var(--site-brand)]/25 dark:border-primary/30 bg-white dark:bg-card overflow-hidden flex flex-col shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-white/10 bg-[var(--site-brand)] text-white px-4 py-3">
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
                !chat.active ? "bg-emerald-400" : chat.wsConnected ? "bg-emerald-400" : "bg-amber-300",
              )}
            />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white">
                {isAiMode ? "Help Desk Bot" : "Pre-Login Support"}
              </span>
              <h2 className="text-sm font-semibold text-white truncate">
                {isAiMode ? "Veritas Bot" : "Veritas Support"}
              </h2>
            </div>
            <p className="mt-1 text-[11px] text-white/80 leading-relaxed">
              {chat.active
                ? `${GUEST_SUPPORT_TOPIC_LABELS[chat.session?.topic || "general"]} · Live help without sign-in`
                : "Password resets, lockouts, KYC, or 2FA help — no login required"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {chat.active && (
            <button
              type="button"
              onClick={() => void chat.closeSession()}
              disabled={chat.closing}
              title="End and clear support chat"
              aria-label="End and clear support chat"
              data-testid="guest-chat-end"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-white/80 hover:bg-white/15 hover:text-white transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              data-testid="guest-chat-close"
              aria-label="Close Live Support drawer"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-white/80 hover:bg-white/15 hover:text-white transition-colors"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {!chat.active ? (
        <form onSubmit={handleStart} className="p-4 space-y-3 bg-white dark:bg-card text-xs">
          <div className="flex items-start gap-2 rounded-md border border-slate-200 dark:border-border bg-slate-50 dark:bg-muted/30 p-2.5 text-[11px] text-slate-600 dark:text-muted-foreground">
            <ShieldCheck className="w-4 h-4 shrink-0 text-[var(--site-brand)] dark:text-primary mt-0.5" />
            <span>
              Connect directly with Veritas Support if you are locked out, need a password reset link, or have KYC/2FA questions. Never share your password or authenticator secret.
            </span>
          </div>

          <div className="space-y-1">
            <label htmlFor="guest-support-topic" className="text-[11px] font-semibold text-slate-700 dark:text-foreground">
              What do you need help with?
            </label>
            <select
              id="guest-support-topic"
              value={topic}
              onChange={(e) => setTopic(e.target.value as GuestSupportTopic)}
              data-testid="guest-support-topic"
              className="w-full h-9 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-2.5 text-xs text-slate-900 dark:text-foreground"
            >
              {GUEST_SUPPORT_TOPICS.map((t) => (
                <option key={t} value={t}>
                  {GUEST_SUPPORT_TOPIC_LABELS[t]}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label htmlFor="guest-support-name" className="text-[11px] font-semibold text-slate-700 dark:text-foreground">
                Full Name
              </label>
              <Input
                id="guest-support-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                maxLength={80}
                data-testid="guest-support-name"
                className="h-8 text-xs"
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="guest-support-ref" className="text-[11px] font-semibold text-slate-700 dark:text-foreground">
                Client Ref <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <Input
                id="guest-support-ref"
                value={clientRef}
                onChange={(e) => setClientRef(e.target.value)}
                placeholder="e.g. VW-440FR"
                maxLength={40}
                data-testid="guest-support-ref"
                className="h-8 text-xs font-mono"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="guest-support-email" className="text-[11px] font-semibold text-slate-700 dark:text-foreground">
              Email Address
            </label>
            <Input
              id="guest-support-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              maxLength={120}
              data-testid="guest-support-email"
              className="h-8 text-xs"
              required
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="guest-support-message" className="text-[11px] font-semibold text-slate-700 dark:text-foreground">
              How can we assist?
            </label>
            <Textarea
              id="guest-support-message"
              value={initialMessage}
              onChange={(e) => setInitialMessage(e.target.value)}
              placeholder="Describe the issue (e.g. Need password reset link, locked out on 2FA, KYC verification question)…"
              rows={3}
              maxLength={4000}
              data-testid="guest-support-initial-message"
              className="resize-none text-xs min-h-[72px]"
              required
            />
          </div>

          {(formError || chat.startError) && (
            <div
              role="alert"
              className="flex items-center gap-1.5 rounded border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-[11px] text-destructive"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{formError || chat.startError}</span>
            </div>
          )}

          <Button
            type="submit"
            disabled={chat.starting}
            data-testid="guest-support-start-button"
            className="w-full h-9 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white text-xs font-semibold whitespace-nowrap shrink-0 gap-1.5"
          >
            <Headphones className="w-3.5 h-3.5" />
            {chat.starting ? "Connecting to Support…" : "Start Live Support Chat"}
          </Button>
        </form>
      ) : (
        <>
          {/* Mode bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-border bg-slate-50/90 dark:bg-muted/25 px-4 py-2 text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0">
              {isAiMode ? (
                <>
                  <Sparkles className="h-3.5 w-3.5 text-[var(--site-brand)] dark:text-primary shrink-0" />
                  <span className="truncate font-medium text-slate-700 dark:text-foreground">
                    Veritas Bot active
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
            {chat.aiAvailable && (
              <div className="flex items-center gap-1.5 shrink-0">
                {isAiMode ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={chat.escalating}
                    onClick={() => void chat.escalateToSupport()}
                    className="h-7 px-2.5 text-[11px] whitespace-nowrap shrink-0 gap-1"
                  >
                    <Headphones className="h-3 w-3" />
                    {chat.escalating ? "Connecting…" : "Connect to Support"}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={chat.switchingToAi}
                    onClick={() => void chat.switchToAiMode()}
                    className="h-7 px-2.5 text-[11px] whitespace-nowrap shrink-0 gap-1"
                  >
                    <Sparkles className="h-3 w-3" />
                    {chat.switchingToAi ? "Switching…" : "Ask Veritas Bot"}
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Messages */}
          <div
            ref={scrollRef}
            className="h-[270px] overflow-y-auto space-y-3 bg-slate-50/70 dark:bg-muted/15 px-4 py-3.5 custom-scrollbar"
          >
            {chat.messages.map((msg) => {
              const isGuest = msg.senderRole === "guest";
              const isAssistant = msg.senderRole === "assistant";
              const isPendingOptimistic = msg.id < 0;
              const suggestedRoutes = Array.isArray(msg.metadata?.suggestedRoutes)
                ? msg.metadata.suggestedRoutes.filter((r) => r && isSafePublicRoute(r.route))
                : [];
              return (
                <div
                  key={msg.id}
                  data-testid={`guest-chat-msg-${msg.id}`}
                  className={cn("flex flex-col", isGuest ? "items-end" : "items-start")}
                >
                  <div
                    className={cn(
                      "max-w-[88%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed border",
                      isGuest
                        ? "bg-[var(--site-brand)] text-white border-[var(--site-brand)] dark:bg-primary dark:text-primary-foreground dark:border-primary"
                        : isAssistant
                          ? "bg-white dark:bg-card text-slate-800 dark:text-foreground border-slate-200 dark:border-border shadow-2xs"
                          : "bg-emerald-50/70 dark:bg-emerald-950/30 text-slate-900 dark:text-foreground border-emerald-200 dark:border-emerald-800/60 shadow-2xs",
                    )}
                  >
                    <div
                      className={cn(
                        "flex items-center justify-between gap-3 text-[10px] mb-1",
                        isGuest
                          ? "text-white/75"
                          : isAssistant
                            ? "text-[var(--site-brand)] dark:text-primary"
                            : "text-emerald-700 dark:text-emerald-300",
                      )}
                    >
                      <span className="inline-flex items-center gap-1 font-semibold">
                        {isAssistant && <Sparkles className="h-3 w-3 shrink-0" />}
                        {isGuest ? "You" : msg.senderName}
                      </span>
                      <span className="tabular-nums opacity-80">
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap break-words">{msg.body}</p>

                    {suggestedRoutes.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-slate-100 dark:border-border flex flex-wrap gap-1.5">
                        {suggestedRoutes.map((action) => (
                          <button
                            key={`${action.route}-${action.label}`}
                            type="button"
                            onClick={() => {
                              onClose?.();
                              setLocation(action.route);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-border bg-slate-50 dark:bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-[var(--site-brand)] dark:text-primary hover:bg-slate-100"
                          >
                            <span>{action.label}</span>
                            <ArrowUpRight className="h-3 w-3 shrink-0" />
                          </button>
                        ))}
                      </div>
                    )}

                    {isGuest && (
                      <div className="mt-1 flex justify-end text-[10px] text-white/70">
                        {isPendingOptimistic ? (
                          <span>Sending…</span>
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

            {chat.remoteTyping && (
              <div className="flex flex-col items-start" role="status" aria-live="polite">
                <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">
                  <Headphones className="h-3.5 w-3.5 shrink-0 animate-pulse" />
                  <span className="font-medium">{typingLabel}</span>
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={handleSend}
            className="border-t border-slate-100 dark:border-border bg-white dark:bg-card px-3.5 py-3 space-y-2"
          >
            {chat.sendError && (
              <div
                role="alert"
                className="flex items-center gap-1.5 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{chat.sendError}</span>
              </div>
            )}
            <div className="flex items-end gap-2">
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
                  isAiMode ? "Ask Veritas Bot…" : "Reply to Veritas Support…"
                }
                rows={1}
                maxLength={4000}
                data-testid="guest-chat-input"
                className="min-h-[40px] max-h-[96px] flex-1 resize-none border-slate-200 dark:border-border bg-white dark:bg-background text-xs"
              />
              <Button
                type="submit"
                size="sm"
                disabled={!draft.trim() || chat.sending}
                data-testid="guest-chat-send"
                className="h-10 px-4 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white whitespace-nowrap shrink-0 gap-1.5"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}

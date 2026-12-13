import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ChatWebSocketEvent,
  GuestChatMessageRecord,
  GuestChatSenderRole,
  GuestChatSessionResponse,
  GuestSupportTopic,
  StartGuestChatInput,
} from "@shared/chat";
import { getChatWsUrl } from "./use-chat";

// Ephemeral in-memory fallback token alongside the HttpOnly cookie (never persisted to web storage)
let memoryGuestToken: string | null = null;

export type GuestTypingIndicator = {
  senderRole: GuestChatSenderRole;
  senderName: string;
};

export const OPEN_GUEST_SUPPORT_EVENT = "vw-open-support-chat";

export function openGuestSupportChat(topic?: GuestSupportTopic) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_GUEST_SUPPORT_EVENT, { detail: { topic } }));
}

function mergeGuestMessage(
  list: GuestChatMessageRecord[],
  nextMsg: GuestChatMessageRecord,
): GuestChatMessageRecord[] {
  const idx = list.findIndex((m) => m.id === nextMsg.id);
  if (idx >= 0) {
    const copy = list.slice();
    copy[idx] = nextMsg;
    return copy;
  }
  return [...list, nextMsg].sort((a, b) =>
    a.createdAt === b.createdAt ? a.id - b.id : a.createdAt.localeCompare(b.createdAt),
  );
}

async function guestFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (memoryGuestToken) {
    headers.set("X-Guest-Chat-Token", memoryGuestToken);
  }
  return fetch(`${apiBase}${path.replace(/^\/api/, "")}`, {
    ...init,
    headers,
    credentials: "include",
  });
}

const GUEST_SESSION_QUERY_KEY = ["/api/public/chat/session"];

export function useGuestSupportChat(enabled: boolean) {
  const queryClient = useQueryClient();
  const [wsConnected, setWsConnected] = useState(false);
  const [remoteTyping, setRemoteTyping] = useState<GuestTypingIndicator | null>(null);
  const [pendingGuestMessage, setPendingGuestMessage] = useState<GuestChatMessageRecord | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const typingClearTimerRef = useRef<number | null>(null);

  const sessionQuery = useQuery<GuestChatSessionResponse>({
    queryKey: GUEST_SESSION_QUERY_KEY,
    queryFn: async () => {
      const res = await guestFetch("/api/public/chat/session", { method: "GET" });
      if (!res.ok) throw new Error("Unable to load support session");
      return res.json();
    },
    enabled,
    staleTime: 20_000,
    retry: false,
  });

  const activeSessionId = sessionQuery.data?.active ? sessionQuery.data.session?.id ?? null : null;

  const setRemoteTypingWithTimeout = useCallback((next: GuestTypingIndicator | null) => {
    if (typeof window !== "undefined" && typingClearTimerRef.current !== null) {
      window.clearTimeout(typingClearTimerRef.current);
      typingClearTimerRef.current = null;
    }
    setRemoteTyping(next);
    if (next && typeof window !== "undefined") {
      typingClearTimerRef.current = window.setTimeout(() => {
        typingClearTimerRef.current = null;
        setRemoteTyping(null);
      }, 6_000);
    }
  }, []);

  const sendTyping = useCallback(
    (isTyping: boolean) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || !activeSessionId) return;
      try {
        ws.send(JSON.stringify({ type: "guest-chat:typing", sessionId: activeSessionId, isTyping }));
      } catch {
        // Ignore transient write failures
      }
    },
    [activeSessionId],
  );

  useEffect(() => {
    if (!enabled || !activeSessionId || typeof window === "undefined" || typeof WebSocket === "undefined") {
      setWsConnected(false);
      setRemoteTyping(null);
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = async () => {
      if (disposed) return;
      try {
        const res = await guestFetch("/api/public/chat/ws-ticket", { method: "POST" });
        if (!res.ok) throw new Error("Guest WebSocket ticket unavailable");
        const { ticket } = (await res.json()) as { ticket?: string };
        if (!ticket || disposed) return;
        const url = getChatWsUrl(ticket);
        if (!url) return;

        ws = new WebSocket(url);
        wsRef.current = ws;

        ws.onopen = () => {
          attempt = 0;
          if (!disposed) setWsConnected(true);
        };

        ws.onmessage = (ev) => {
          try {
            const event = JSON.parse(String(ev.data)) as ChatWebSocketEvent;
            if (event.type === "chat:connected") {
              void queryClient.invalidateQueries({ queryKey: GUEST_SESSION_QUERY_KEY });
              return;
            }
            if (event.type === "guest-chat:typing" && event.sessionId === activeSessionId) {
              if (event.senderRole === "admin" || event.senderRole === "assistant") {
                setRemoteTypingWithTimeout(
                  event.isTyping
                    ? { senderRole: event.senderRole, senderName: event.senderName }
                    : null,
                );
              }
              return;
            }
            if (event.type === "guest-chat:message" && event.message.sessionId === activeSessionId) {
              if (event.message.senderRole !== "guest") {
                setRemoteTypingWithTimeout(null);
              }
              queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => {
                if (!prev || !prev.active) return prev;
                const messages = mergeGuestMessage(prev.messages, event.message);
                const unreadCount = messages.filter(
                  (m) => m.senderRole === "admin" && !m.readByGuestAt,
                ).length;
                return { ...prev, messages, unreadCount };
              });
              return;
            }
            if (event.type === "guest-chat:mode" && event.sessionId === activeSessionId) {
              setRemoteTypingWithTimeout(null);
              queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) =>
                prev
                  ? {
                      ...prev,
                      mode: event.mode,
                      escalatedAt: event.escalatedAt ?? null,
                      session: prev.session
                        ? { ...prev.session, mode: event.mode, escalatedAt: event.escalatedAt ?? null }
                        : prev.session,
                    }
                  : prev,
              );
              return;
            }
            if (event.type === "guest-chat:read" && event.sessionId === activeSessionId) {
              queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => {
                if (!prev) return prev;
                const messages = prev.messages.map((m) => {
                  if (
                    event.readerRole === "guest" &&
                    (m.senderRole === "admin" || m.senderRole === "assistant") &&
                    !m.readByGuestAt
                  ) {
                    return { ...m, readByGuestAt: event.readAt };
                  }
                  if (event.readerRole === "admin" && m.senderRole === "guest" && !m.readByAdminAt) {
                    return { ...m, readByAdminAt: event.readAt };
                  }
                  return m;
                });
                const unreadCount = messages.filter(
                  (m) => m.senderRole === "admin" && !m.readByGuestAt,
                ).length;
                return { ...prev, messages, unreadCount };
              });
              return;
            }
            if (event.type === "guest-chat:deleted" && event.sessionId === activeSessionId) {
              memoryGuestToken = null;
              setRemoteTypingWithTimeout(null);
              queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => ({
                active: false,
                session: null,
                messages: [],
                unreadCount: 0,
                mode: "support",
                escalatedAt: null,
                aiAvailable: prev?.aiAvailable ?? false,
              }));
            }
          } catch {
            // ignore malformed frame
          }
        };

        ws.onclose = () => {
          if (wsRef.current === ws) wsRef.current = null;
          setWsConnected(false);
          setRemoteTypingWithTimeout(null);
          if (disposed) return;
          const delay = Math.min(15_000, 1000 * Math.pow(2, attempt));
          attempt++;
          reconnectTimer = window.setTimeout(() => void connect(), delay);
        };

        ws.onerror = () => {
          // handled by onclose
        };
      } catch {
        setWsConnected(false);
        if (!disposed) {
          const delay = Math.min(15_000, 2000 * Math.pow(2, attempt));
          attempt++;
          reconnectTimer = window.setTimeout(() => void connect(), delay);
        }
      }
    };

    void connect();

    return () => {
      disposed = true;
      if (wsRef.current === ws) wsRef.current = null;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (typingClearTimerRef.current !== null) {
        window.clearTimeout(typingClearTimerRef.current);
        typingClearTimerRef.current = null;
      }
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      setWsConnected(false);
      setRemoteTyping(null);
    };
  }, [enabled, activeSessionId, queryClient, setRemoteTypingWithTimeout]);

  const startSessionMutation = useMutation({
    mutationFn: async (input: StartGuestChatInput) => {
      const res = await guestFetch("/api/public/chat/session", {
        method: "POST",
        body: JSON.stringify(input),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Unable to start support chat");
      return data as GuestChatSessionResponse;
    },
    onSuccess: (data) => {
      if (data.token) memoryGuestToken = data.token;
      const { token: _t, ...cleanData } = data;
      queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, cleanData);
    },
  });

  const sendMessageMutation = useMutation({
    onMutate: (input) => {
      const body = (typeof input === "string" ? input : input.message).trim();
      if (body && activeSessionId) {
        const now = new Date().toISOString();
        setPendingGuestMessage({
          id: -Date.now(),
          sessionId: activeSessionId,
          senderRole: "guest",
          senderStaffId: null,
          senderName: "You",
          body,
          readByGuestAt: now,
          readByAdminAt: null,
          createdAt: now,
        });
      }
      sendTyping(false);
    },
    mutationFn: async (input: string | { message: string; mode?: "ai" | "support"; currentRoute?: string }) => {
      const currentRoute =
        typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : undefined;
      const base = typeof input === "string" ? { message: input } : input;
      const payload = { ...base, ...(base.currentRoute ? {} : currentRoute ? { currentRoute } : {}) };
      const res = await guestFetch("/api/public/chat/messages", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 503 && data?.guestMessage) {
          queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => {
            if (!prev) return prev;
            const messages = mergeGuestMessage(prev.messages, data.guestMessage);
            const unreadCount = messages.filter(
              (m) => m.senderRole === "admin" && !m.readByGuestAt,
            ).length;
            return { ...prev, messages, unreadCount };
          });
        }
        throw new Error(data?.message || "Failed to send support message");
      }
      return data as {
        message: GuestChatMessageRecord;
        assistantMessage?: GuestChatMessageRecord | null;
        mode: "ai" | "support";
        escalatedAt: string | null;
        aiAvailable: boolean;
      };
    },
    onSuccess: (data) => {
      setPendingGuestMessage(null);
      queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => {
        if (!prev) return prev;
        let messages = mergeGuestMessage(prev.messages, data.message);
        if (data.assistantMessage) {
          messages = mergeGuestMessage(messages, data.assistantMessage);
        }
        const unreadCount = messages.filter(
          (m) => m.senderRole === "admin" && !m.readByGuestAt,
        ).length;
        return {
          ...prev,
          messages,
          unreadCount,
          mode: data.mode,
          escalatedAt: data.escalatedAt,
          aiAvailable: data.aiAvailable,
        };
      });
    },
    onSettled: () => {
      setPendingGuestMessage(null);
    },
  });

  const escalateMutation = useMutation({
    mutationFn: async () => {
      const res = await guestFetch("/api/public/chat/escalate", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to connect to Support");
      return data as { ok: boolean; mode: "support"; escalatedAt: string | null; message: GuestChatMessageRecord };
    },
    onSuccess: (data) => {
      queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => {
        if (!prev) return prev;
        const messages = data.message ? mergeGuestMessage(prev.messages, data.message) : prev.messages;
        return { ...prev, messages, mode: "support", escalatedAt: data.escalatedAt };
      });
    },
  });

  const switchToAiMutation = useMutation({
    mutationFn: async () => {
      const res = await guestFetch("/api/public/chat/ai-mode", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Veritas Bot unavailable");
      return data as { ok: boolean; mode: "ai"; escalatedAt: null };
    },
    onSuccess: () => {
      queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) =>
        prev ? { ...prev, mode: "ai", escalatedAt: null } : prev,
      );
    },
  });

  const markReadMutation = useMutation({
    mutationFn: async () => {
      const res = await guestFetch("/api/public/chat/read", { method: "POST" });
      return (await res.json()) as { ok: boolean; readAt: string };
    },
    onSuccess: ({ readAt }) => {
      queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => {
        if (!prev) return prev;
        const messages = prev.messages.map((m) =>
          (m.senderRole === "admin" || m.senderRole === "assistant") && !m.readByGuestAt
            ? { ...m, readByGuestAt: readAt }
            : m,
        );
        return { ...prev, messages, unreadCount: 0 };
      });
    },
  });

  const closeSessionMutation = useMutation({
    mutationFn: async () => {
      await guestFetch("/api/public/chat/close", { method: "POST" });
    },
    onSuccess: () => {
      memoryGuestToken = null;
      queryClient.setQueryData<GuestChatSessionResponse>(GUEST_SESSION_QUERY_KEY, (prev) => ({
        active: false,
        session: null,
        messages: [],
        unreadCount: 0,
        mode: "support",
        escalatedAt: null,
        aiAvailable: prev?.aiAvailable ?? false,
      }));
    },
  });

  const baseMessages = sessionQuery.data?.messages ?? [];
  const hasOptimisticMatch =
    pendingGuestMessage &&
    baseMessages.some(
      (m) =>
        m.senderRole === "guest" &&
        m.body === pendingGuestMessage.body &&
        Math.abs(Date.parse(m.createdAt) - Date.parse(pendingGuestMessage.createdAt)) < 15_000,
    );

  const messages =
    pendingGuestMessage && !hasOptimisticMatch
      ? [...baseMessages, pendingGuestMessage]
      : baseMessages;

  return {
    active: Boolean(sessionQuery.data?.active && sessionQuery.data.session),
    session: sessionQuery.data?.session ?? null,
    messages,
    unreadCount: sessionQuery.data?.unreadCount ?? 0,
    mode: sessionQuery.data?.mode ?? "support",
    aiAvailable: sessionQuery.data?.aiAvailable ?? false,
    isLoading: sessionQuery.isLoading,
    wsConnected,
    remoteTyping,
    sendTyping,
    startSession: startSessionMutation.mutateAsync,
    starting: startSessionMutation.isPending,
    startError:
      startSessionMutation.error instanceof Error
        ? startSessionMutation.error.message
        : null,
    sendMessage: sendMessageMutation.mutateAsync,
    sending: sendMessageMutation.isPending,
    sendError:
      sendMessageMutation.error instanceof Error ? sendMessageMutation.error.message : null,
    escalateToSupport: escalateMutation.mutateAsync,
    escalating: escalateMutation.isPending,
    switchToAiMode: switchToAiMutation.mutateAsync,
    switchingToAi: switchToAiMutation.isPending,
    markRead: markReadMutation.mutate,
    closeSession: closeSessionMutation.mutateAsync,
    closing: closeSessionMutation.isPending,
  };
}

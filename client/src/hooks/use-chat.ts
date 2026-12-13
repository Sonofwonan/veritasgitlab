import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminChatThreadDetailResponse,
  AdminChatThreadsResponse,
  AdminGuestChatThreadDetailResponse,
  ChatMessageRecord,
  ChatSenderRole,
  ChatWebSocketEvent,
  ClientChatInboxResponse,
  GuestChatMessageRecord,
  GuestChatSenderRole,
} from "@shared/chat";
import type { ClientNotificationRecord } from "@shared/notifications";
import { apiRequest } from "@/lib/queryClient";
import { adminFetch } from "@/components/admin/admin-status";

export type ChatTypingIndicator = {
  senderRole: ChatSenderRole;
  senderName: string;
};

export type GuestChatTypingIndicator = {
  senderRole: GuestChatSenderRole;
  senderName: string;
};

type NotificationsApiShape =
  | { items?: ClientNotificationRecord[]; unreadCount?: number }
  | ClientNotificationRecord[];

export function extractNotificationUnreadCount(data: NotificationsApiShape | undefined): number {
  if (!data) return 0;
  if (Array.isArray(data)) {
    return data.filter((item) => !item?.readAt).length;
  }
  if (typeof data.unreadCount === "number") return data.unreadCount;
  if (Array.isArray(data.items)) {
    return data.items.filter((item) => !item?.readAt).length;
  }
  return 0;
}

export function getChatWsUrl(ticket?: string): string | null {
  if (typeof window === "undefined" || typeof WebSocket === "undefined") return null;
  const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
  let originWs: string;
  if (/^https?:\/\//i.test(apiBase)) {
    try {
      const u = new URL(apiBase);
      originWs = `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`;
    } catch {
      originWs = `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;
    }
  } else {
    originWs = `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;
  }
  return ticket ? `${originWs}/ws/chat?ticket=${encodeURIComponent(ticket)}` : `${originWs}/ws/chat`;
}

function mergeChatMessage(list: ChatMessageRecord[], nextMsg: ChatMessageRecord): ChatMessageRecord[] {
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

function mergeAdminGuestChatMessage(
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

// Shared browser-tab WebSocket subscription manager for authenticated client views
type WsListener = (event: ChatWebSocketEvent) => void;
const clientListeners = new Set<WsListener>();
const statusListeners = new Set<(connected: boolean) => void>();
const typingListeners = new Set<(typing: ChatTypingIndicator | null) => void>();
let sharedClientWs: WebSocket | null = null;
let sharedClientConnected = false;
let sharedClientRemoteTyping: ChatTypingIndicator | null = null;
let sharedClientTypingTimer: number | null = null;
let clientReconnectTimer: number | null = null;
let clientReconnectAttempt = 0;

function setClientWsStatus(connected: boolean) {
  sharedClientConnected = connected;
  for (const fn of statusListeners) fn(connected);
}

function setClientRemoteTyping(next: ChatTypingIndicator | null) {
  if (typeof window !== "undefined" && sharedClientTypingTimer !== null) {
    window.clearTimeout(sharedClientTypingTimer);
    sharedClientTypingTimer = null;
  }
  sharedClientRemoteTyping = next;
  for (const fn of typingListeners) fn(next);
  if (next && typeof window !== "undefined") {
    sharedClientTypingTimer = window.setTimeout(() => {
      sharedClientTypingTimer = null;
      sharedClientRemoteTyping = null;
      for (const fn of typingListeners) fn(null);
    }, 6_000);
  }
}

export function sendClientChatTyping(isTyping: boolean) {
  if (!sharedClientWs || sharedClientWs.readyState !== WebSocket.OPEN) return;
  try {
    sharedClientWs.send(JSON.stringify({ type: "chat:typing", isTyping }));
  } catch {
    // Ignore transient socket write failures
  }
}

function ensureClientWsConnected() {
  if (typeof window === "undefined" || typeof WebSocket === "undefined") return;
  if (clientListeners.size === 0) return;
  if (sharedClientWs && (sharedClientWs.readyState === WebSocket.OPEN || sharedClientWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const url = getChatWsUrl();
  if (!url) return;

  try {
    const ws = new WebSocket(url);
    sharedClientWs = ws;

    ws.onopen = () => {
      clientReconnectAttempt = 0;
      setClientWsStatus(true);
    };

    ws.onmessage = (ev) => {
      try {
        const event = JSON.parse(String(ev.data)) as ChatWebSocketEvent;
        for (const fn of clientListeners) fn(event);
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (sharedClientWs === ws) sharedClientWs = null;
      setClientWsStatus(false);
      setClientRemoteTyping(null);
      if (clientListeners.size === 0) return;
      const delay = Math.min(15_000, 1000 * Math.pow(2, clientReconnectAttempt));
      clientReconnectAttempt++;
      if (clientReconnectTimer) window.clearTimeout(clientReconnectTimer);
      clientReconnectTimer = window.setTimeout(() => {
        clientReconnectTimer = null;
        ensureClientWsConnected();
      }, delay);
    };

    ws.onerror = () => {
      // onclose handles cleanup & backoff reconnect
    };
  } catch {
    setClientWsStatus(false);
  }
}

function teardownClientWsIfIdle() {
  if (clientListeners.size > 0) return;
  if (clientReconnectTimer) {
    window.clearTimeout(clientReconnectTimer);
    clientReconnectTimer = null;
  }
  if (sharedClientWs) {
    try {
      sharedClientWs.close();
    } catch {
      // ignore
    }
    sharedClientWs = null;
  }
  setClientRemoteTyping(null);
  setClientWsStatus(false);
}

export function useClientLiveEvents(enabled: boolean): boolean {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState<boolean>(sharedClientConnected);

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof WebSocket === "undefined") {
      return;
    }

    const onEvent: WsListener = (event) => {
      if (event.type === "chat:connected") {
        void queryClient.invalidateQueries({ queryKey: ["/api/chat/messages"] });
        void queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
        return;
      }
      if (event.type === "chat:typing") {
        if (event.senderRole === "assistant" || event.senderRole === "admin") {
          setClientRemoteTyping(
            event.isTyping
              ? { senderRole: event.senderRole, senderName: event.senderName }
              : null,
          );
        }
        return;
      }
      if (event.type === "chat:message") {
        if (event.message.senderRole === "assistant" || event.message.senderRole === "admin") {
          setClientRemoteTyping(null);
        }
        queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => {
          const prevList = prev?.messages ?? [];
          const messages = mergeChatMessage(prevList, event.message);
          const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
          return {
            messages,
            unreadCount,
            mode: prev?.mode,
            escalatedAt: prev?.escalatedAt ?? null,
            aiAvailable: prev?.aiAvailable,
          };
        });
        return;
      }
      if (event.type === "chat:mode") {
        setClientRemoteTyping(null);
        queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => ({
          messages: prev?.messages ?? [],
          unreadCount: prev?.unreadCount ?? 0,
          mode: event.mode,
          escalatedAt: event.escalatedAt ?? null,
          aiAvailable: prev?.aiAvailable,
        }));
        return;
      }
      if (event.type === "chat:read") {
        queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => {
          if (!prev) return prev;
          const messages = prev.messages.map((m) => {
            if (event.readerRole === "client" && (m.senderRole === "admin" || m.senderRole === "assistant") && !m.readByClientAt) {
              return { ...m, readByClientAt: event.readAt };
            }
            if (event.readerRole === "admin" && m.senderRole === "client" && !m.readByAdminAt) {
              return { ...m, readByAdminAt: event.readAt };
            }
            return m;
          });
          const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
          return { ...prev, messages, unreadCount };
        });
        return;
      }
      if (event.type === "chat:deleted") {
        setClientRemoteTyping(null);
        queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => ({
          messages: [],
          unreadCount: 0,
          mode: prev?.aiAvailable ? "ai" : "support",
          escalatedAt: null,
          aiAvailable: prev?.aiAvailable,
        }));
        return;
      }
      if (event.type === "notification:new") {
        void queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      }
    };

    const onStatus = (next: boolean) => setConnected(next);
    clientListeners.add(onEvent);
    statusListeners.add(onStatus);
    setConnected(sharedClientConnected);
    ensureClientWsConnected();

    return () => {
      clientListeners.delete(onEvent);
      statusListeners.delete(onStatus);
      teardownClientWsIfIdle();
    };
  }, [enabled, queryClient]);

  return connected;
}

export function useClientChatTyping(enabled: boolean): ChatTypingIndicator | null {
  const [typing, setTyping] = useState<ChatTypingIndicator | null>(sharedClientRemoteTyping);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setTyping(null);
      return;
    }
    const listener = (next: ChatTypingIndicator | null) => setTyping(next);
    typingListeners.add(listener);
    setTyping(sharedClientRemoteTyping);
    return () => {
      typingListeners.delete(listener);
    };
  }, [enabled]);

  return typing;
}

export function useClientUnreadCounts(enabled: boolean) {
  useClientLiveEvents(enabled);

  const notificationsQuery = useQuery<NotificationsApiShape>({
    queryKey: ["/api/notifications"],
    queryFn: async () => (await apiRequest("GET", "/api/notifications")).json(),
    enabled,
    staleTime: 30_000,
    retry: false,
  });

  const chatQuery = useQuery<ClientChatInboxResponse>({
    queryKey: ["/api/chat/messages"],
    queryFn: async () => (await apiRequest("GET", "/api/chat/messages")).json(),
    enabled,
    staleTime: 30_000,
    retry: false,
  });

  const unreadNotifications = extractNotificationUnreadCount(notificationsQuery.data);
  const unreadChat = chatQuery.data?.unreadCount ?? 0;
  return {
    unreadNotifications,
    unreadChat,
    totalUnread: unreadNotifications + unreadChat,
    notificationsQuery,
    chatQuery,
  };
}

export function useClientAdvisorChat(enabled: boolean) {
  const queryClient = useQueryClient();
  const wsConnected = useClientLiveEvents(enabled);
  const remoteTyping = useClientChatTyping(enabled);
  const [aiUnavailableError, setAiUnavailableError] = useState(false);
  const [pendingClientMessage, setPendingClientMessage] = useState<ChatMessageRecord | null>(null);

  const chatQuery = useQuery<ClientChatInboxResponse>({
    queryKey: ["/api/chat/messages"],
    queryFn: async () => (await apiRequest("GET", "/api/chat/messages")).json(),
    enabled,
    staleTime: 15_000,
  });

  const sendMutation = useMutation({
    onMutate: (input) => {
      setAiUnavailableError(false);
      retryAiMutation.reset();
      const body = (typeof input === "string" ? input : input.message).trim();
      if (body) {
        const now = new Date().toISOString();
        setPendingClientMessage({
          id: -Date.now(),
          userId: 0,
          senderRole: "client",
          senderStaffId: null,
          senderName: "You",
          body,
          readByClientAt: now,
          readByAdminAt: null,
          createdAt: now,
        });
      }
      sendClientChatTyping(false);
    },
    mutationFn: async (input: string | { message: string; mode?: "ai" | "support"; currentRoute?: string }) => {
      const currentRoute =
        typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : undefined;
      const base = typeof input === "string" ? { message: input } : input;
      const payload = { ...base, ...(base.currentRoute ? {} : currentRoute ? { currentRoute } : {}) };
      const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
      const res = await fetch(`${apiBase}/chat/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 503 && data?.clientMessage) {
          queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => {
            const messages = mergeChatMessage(prev?.messages ?? [], data.clientMessage);
            const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
            return {
              messages,
              unreadCount,
              mode: data.mode ?? prev?.mode,
              escalatedAt: data.escalatedAt ?? prev?.escalatedAt ?? null,
              aiAvailable: typeof data.aiAvailable === "boolean" ? data.aiAvailable : prev?.aiAvailable,
            };
          });
        }
        const err = new Error(data?.message || `Failed to send message (${res.status})`) as Error & { code?: string };
        err.code = data?.code;
        throw err;
      }
      return data as {
        message: ChatMessageRecord;
        assistantMessage?: ChatMessageRecord | null;
        mode?: "ai" | "support";
        escalatedAt?: string | null;
        aiAvailable?: boolean;
      };
    },
    onSuccess: (data) => {
      setAiUnavailableError(false);
      setPendingClientMessage(null);
      queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => {
        let messages = mergeChatMessage(prev?.messages ?? [], data.message);
        if (data.assistantMessage) {
          messages = mergeChatMessage(messages, data.assistantMessage);
        }
        const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
        return {
          messages,
          unreadCount,
          mode: data.mode ?? prev?.mode,
          escalatedAt: data.escalatedAt !== undefined ? data.escalatedAt : (prev?.escalatedAt ?? null),
          aiAvailable: typeof data.aiAvailable === "boolean" ? data.aiAvailable : prev?.aiAvailable,
        };
      });
    },
    onError: (err: any) => {
      setPendingClientMessage(null);
      if (
        err?.code === "AI_UNAVAILABLE" ||
        err?.code === "AI_KEY_MISSING" ||
        err?.code === "AI_AUTH_ERROR" ||
        err?.code === "AI_QUOTA_EXCEEDED" ||
        err?.code === "AI_MODEL_ERROR" ||
        /temporarily unavailable|currently offline|rate limits/i.test(String(err?.message || ""))
      ) {
        setAiUnavailableError(true);
      }
    },
    onSettled: () => {
      setPendingClientMessage(null);
    },
  });

  const escalateMutation = useMutation({
    mutationFn: async (note?: string) => {
      const res = await apiRequest("POST", "/api/chat/escalate", note ? { note } : {});
      return (await res.json()) as {
        ok: boolean;
        mode: "support";
        escalatedAt: string | null;
        message: ChatMessageRecord;
      };
    },
    onSuccess: (data) => {
      setAiUnavailableError(false);
      sendMutation.reset();
      retryAiMutation.reset();
      queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => {
        const messages = data.message ? mergeChatMessage(prev?.messages ?? [], data.message) : (prev?.messages ?? []);
        const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
        return {
          messages,
          unreadCount,
          mode: data.mode,
          escalatedAt: data.escalatedAt ?? null,
          aiAvailable: prev?.aiAvailable,
        };
      });
    },
  });

  const switchToAiMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/chat/ai-mode");
      return (await res.json()) as { ok: boolean; mode: "ai"; escalatedAt: null };
    },
    onSuccess: (data) => {
      setAiUnavailableError(false);
      sendMutation.reset();
      retryAiMutation.reset();
      queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => ({
        messages: prev?.messages ?? [],
        unreadCount: prev?.unreadCount ?? 0,
        mode: data.mode,
        escalatedAt: null,
        aiAvailable: true,
      }));
    },
  });

  const retryAiMutation = useMutation({
    mutationFn: async () => {
      const currentRoute =
        typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : undefined;
      const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
      const res = await fetch(`${apiBase}/chat/retry-ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(currentRoute ? { currentRoute } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data?.message || `Failed to retry (${res.status})`) as Error & { code?: string };
        err.code = data?.code;
        throw err;
      }
      return data as {
        message: ChatMessageRecord;
        assistantMessage?: ChatMessageRecord | null;
        mode?: "ai" | "support";
        escalatedAt?: string | null;
        aiAvailable?: boolean;
      };
    },
    onSuccess: (data) => {
      setAiUnavailableError(false);
      sendMutation.reset();
      queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => {
        let messages = prev?.messages ?? [];
        if (data.assistantMessage) {
          messages = mergeChatMessage(messages, data.assistantMessage);
        }
        const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
        return {
          messages,
          unreadCount,
          mode: data.mode ?? prev?.mode,
          escalatedAt: data.escalatedAt !== undefined ? data.escalatedAt : (prev?.escalatedAt ?? null),
          aiAvailable: typeof data.aiAvailable === "boolean" ? data.aiAvailable : prev?.aiAvailable,
        };
      });
    },
    onError: () => {
      setAiUnavailableError(true);
    },
  });

  const markReadMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/chat/read");
      return (await res.json()) as { ok: boolean; readAt: string };
    },
    onSuccess: ({ readAt }) => {
      queryClient.setQueryData<ClientChatInboxResponse>(["/api/chat/messages"], (prev) => {
        if (!prev) return prev;
        const messages = prev.messages.map((m) =>
          (m.senderRole === "admin" || m.senderRole === "assistant") && !m.readByClientAt
            ? { ...m, readByClientAt: readAt }
            : m,
        );
        return { ...prev, messages, unreadCount: 0 };
      });
    },
  });

  const aiAvailable = chatQuery.data?.aiAvailable ?? true;
  const mode = chatQuery.data?.mode ?? (aiAvailable ? "ai" : "support");
  const baseMessages = chatQuery.data?.messages ?? [];
  const hasOptimisticMatch =
    pendingClientMessage &&
    baseMessages.some(
      (m) =>
        m.senderRole === "client" &&
        m.body === pendingClientMessage.body &&
        Math.abs(Date.parse(m.createdAt) - Date.parse(pendingClientMessage.createdAt)) < 15_000,
    );
  const messages =
    pendingClientMessage && !hasOptimisticMatch
      ? [...baseMessages, pendingClientMessage]
      : baseMessages;
  const isAiResponding = Boolean(
    ((sendMutation.isPending && mode === "ai") || retryAiMutation.isPending || remoteTyping?.senderRole === "assistant"),
  );
  const activeError = retryAiMutation.error ?? sendMutation.error;

  return {
    messages,
    unreadCount: chatQuery.data?.unreadCount ?? 0,
    mode,
    escalatedAt: chatQuery.data?.escalatedAt ?? null,
    aiAvailable,
    aiUnavailableError,
    isLoading: chatQuery.isLoading,
    isError: chatQuery.isError,
    refetch: chatQuery.refetch,
    wsConnected,
    remoteTyping,
    isAiResponding,
    sendTyping: sendClientChatTyping,
    sendMessage: sendMutation.mutateAsync,
    sending: sendMutation.isPending,
    sendError: activeError instanceof Error ? activeError.message.replace(/^\d+:\s*/, "") : null,
    retryAi: retryAiMutation.mutateAsync,
    retryingAi: retryAiMutation.isPending,
    escalateToSupport: escalateMutation.mutateAsync,
    escalating: escalateMutation.isPending,
    switchToAiMode: switchToAiMutation.mutateAsync,
    switchingToAi: switchToAiMutation.isPending,
    markRead: markReadMutation.mutate,
  };
}

export function useAdminChatThreads(adminKey: string, enabled: boolean) {
  return useQuery<AdminChatThreadsResponse>({
    queryKey: ["/api/admin/chat/threads"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/chat/threads", adminKey);
      if (!res.ok) throw new Error("Failed to load client chat threads");
      return res.json();
    },
    enabled: Boolean(adminKey && enabled),
    staleTime: 15_000,
  });
}

export function useAdminChatThreadDetail(adminKey: string, userId: number | null, enabled: boolean) {
  return useQuery<AdminChatThreadDetailResponse>({
    queryKey: ["/api/admin/chat", userId, "messages"],
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/chat/${userId}/messages`, adminKey);
      if (!res.ok) throw new Error("Failed to load client conversation");
      return res.json();
    },
    enabled: Boolean(adminKey && userId && enabled),
    staleTime: 10_000,
  });
}

export function useAdminGuestChatThreadDetail(
  adminKey: string,
  sessionId: number | null,
  enabled: boolean,
) {
  return useQuery<AdminGuestChatThreadDetailResponse>({
    queryKey: ["/api/admin/guest-chat", sessionId, "messages"],
    queryFn: async () => {
      const res = await adminFetch(`/api/admin/guest-chat/${sessionId}/messages`, adminKey);
      if (!res.ok) throw new Error("Failed to load guest support conversation");
      return res.json();
    },
    enabled: Boolean(adminKey && sessionId && enabled),
    staleTime: 10_000,
  });
}

export function useAdminChatSocket(
  adminKey: string,
  enabled: boolean,
  activeUserId: number | null,
  activeGuestSessionId: number | null = null,
) {
  const queryClient = useQueryClient();
  const [wsConnected, setWsConnected] = useState(false);
  const [typingByUser, setTypingByUser] = useState<Record<number, ChatTypingIndicator>>({});
  const [typingByGuest, setTypingByGuest] = useState<Record<number, GuestChatTypingIndicator>>({});
  const wsRef = useRef<WebSocket | null>(null);
  const typingTimersRef = useRef<Record<number, number>>({});
  const guestTypingTimersRef = useRef<Record<number, number>>({});

  const clearUserTyping = useCallback((userId: number) => {
    if (typeof window !== "undefined" && typingTimersRef.current[userId] !== undefined) {
      window.clearTimeout(typingTimersRef.current[userId]);
      delete typingTimersRef.current[userId];
    }
    setTypingByUser((prev) => {
      if (!(userId in prev)) return prev;
      const copy = { ...prev };
      delete copy[userId];
      return copy;
    });
  }, []);

  const clearGuestTyping = useCallback((sessionId: number) => {
    if (typeof window !== "undefined" && guestTypingTimersRef.current[sessionId] !== undefined) {
      window.clearTimeout(guestTypingTimersRef.current[sessionId]);
      delete guestTypingTimersRef.current[sessionId];
    }
    setTypingByGuest((prev) => {
      if (!(sessionId in prev)) return prev;
      const copy = { ...prev };
      delete copy[sessionId];
      return copy;
    });
  }, []);

  const sendAdminTyping = useCallback((userId: number, isTyping: boolean) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !userId) return;
    try {
      ws.send(JSON.stringify({ type: "chat:typing", userId, isTyping }));
    } catch {
      // Ignore transient socket write failures
    }
  }, []);

  const sendAdminGuestTyping = useCallback((sessionId: number, isTyping: boolean) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !sessionId) return;
    try {
      ws.send(JSON.stringify({ type: "guest-chat:typing", sessionId, isTyping }));
    } catch {
      // Ignore transient socket write failures
    }
  }, []);

  useEffect(() => {
    if (!enabled || !adminKey || typeof window === "undefined" || typeof WebSocket === "undefined") {
      setWsConnected(false);
      setTypingByUser({});
      setTypingByGuest({});
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = async () => {
      if (disposed) return;
      try {
        const res = await adminFetch("/api/admin/chat/ws-ticket", adminKey, { method: "POST" });
        if (!res.ok) throw new Error("WS ticket unavailable");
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
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              if (activeUserId) {
                void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat", activeUserId, "messages"] });
              }
              if (activeGuestSessionId) {
                void queryClient.invalidateQueries({
                  queryKey: ["/api/admin/guest-chat", activeGuestSessionId, "messages"],
                });
              }
              return;
            }
            if (event.type === "chat:typing") {
              if (event.senderRole === "client" || event.senderRole === "assistant") {
                const targetId = event.userId;
                if (event.isTyping) {
                  if (typingTimersRef.current[targetId] !== undefined) {
                    window.clearTimeout(typingTimersRef.current[targetId]);
                  }
                  setTypingByUser((prev) => ({
                    ...prev,
                    [targetId]: { senderRole: event.senderRole, senderName: event.senderName },
                  }));
                  typingTimersRef.current[targetId] = window.setTimeout(() => {
                    clearUserTyping(targetId);
                  }, 6_000);
                } else {
                  clearUserTyping(targetId);
                }
              }
              return;
            }
            if (event.type === "chat:message") {
              const targetId = event.message.userId;
              clearUserTyping(targetId);
              queryClient.setQueryData<AdminChatThreadDetailResponse>(
                ["/api/admin/chat", targetId, "messages"],
                (prev) => {
                  if (!prev) return prev;
                  const messages = mergeChatMessage(prev.messages, event.message);
                  const unreadCount = messages.filter((m) => m.senderRole === "client" && !m.readByAdminAt).length;
                  return { ...prev, messages, unreadCount };
                },
              );
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              return;
            }
            if (event.type === "chat:mode") {
              queryClient.setQueryData<AdminChatThreadDetailResponse>(
                ["/api/admin/chat", event.userId, "messages"],
                (prev) =>
                  prev
                    ? { ...prev, chatMode: event.mode, escalatedAt: event.escalatedAt ?? null }
                    : prev,
              );
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              return;
            }
            if (event.type === "chat:read") {
              queryClient.setQueryData<AdminChatThreadDetailResponse>(
                ["/api/admin/chat", event.userId, "messages"],
                (prev) => {
                  if (!prev) return prev;
                  const messages = prev.messages.map((m) => {
                    if (event.readerRole === "admin" && m.senderRole === "client" && !m.readByAdminAt) {
                      return { ...m, readByAdminAt: event.readAt };
                    }
                    if (event.readerRole === "client" && (m.senderRole === "admin" || m.senderRole === "assistant") && !m.readByClientAt) {
                      return { ...m, readByClientAt: event.readAt };
                    }
                    return m;
                  });
                  const unreadCount = messages.filter((m) => m.senderRole === "client" && !m.readByAdminAt).length;
                  return { ...prev, messages, unreadCount };
                },
              );
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              return;
            }
            if (event.type === "chat:deleted") {
              clearUserTyping(event.userId);
              queryClient.setQueryData<AdminChatThreadDetailResponse>(
                ["/api/admin/chat", event.userId, "messages"],
                (prev) => (prev ? { ...prev, messages: [], unreadCount: 0, chatMode: "ai", escalatedAt: null } : prev),
              );
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              return;
            }

            // Pre-login Guest Support Events
            if (event.type === "guest-chat:typing") {
              if (event.senderRole === "guest" || event.senderRole === "assistant") {
                const sid = event.sessionId;
                if (event.isTyping) {
                  if (guestTypingTimersRef.current[sid] !== undefined) {
                    window.clearTimeout(guestTypingTimersRef.current[sid]);
                  }
                  setTypingByGuest((prev) => ({
                    ...prev,
                    [sid]: { senderRole: event.senderRole, senderName: event.senderName },
                  }));
                  guestTypingTimersRef.current[sid] = window.setTimeout(() => {
                    clearGuestTyping(sid);
                  }, 6_000);
                } else {
                  clearGuestTyping(sid);
                }
              }
              return;
            }
            if (event.type === "guest-chat:message") {
              const sid = event.message.sessionId;
              clearGuestTyping(sid);
              queryClient.setQueryData<AdminGuestChatThreadDetailResponse>(
                ["/api/admin/guest-chat", sid, "messages"],
                (prev) => {
                  if (!prev) return prev;
                  const messages = mergeAdminGuestChatMessage(prev.messages, event.message);
                  const unreadCount = messages.filter((m) => m.senderRole === "guest" && !m.readByAdminAt).length;
                  return { ...prev, messages, unreadCount };
                },
              );
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              return;
            }
            if (event.type === "guest-chat:mode") {
              queryClient.setQueryData<AdminGuestChatThreadDetailResponse>(
                ["/api/admin/guest-chat", event.sessionId, "messages"],
                (prev) =>
                  prev
                    ? {
                        ...prev,
                        session: {
                          ...prev.session,
                          mode: event.mode,
                          escalatedAt: event.escalatedAt ?? null,
                        },
                      }
                    : prev,
              );
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              return;
            }
            if (event.type === "guest-chat:read") {
              queryClient.setQueryData<AdminGuestChatThreadDetailResponse>(
                ["/api/admin/guest-chat", event.sessionId, "messages"],
                (prev) => {
                  if (!prev) return prev;
                  const messages = prev.messages.map((m) => {
                    if (event.readerRole === "admin" && m.senderRole === "guest" && !m.readByAdminAt) {
                      return { ...m, readByAdminAt: event.readAt };
                    }
                    if (
                      event.readerRole === "guest" &&
                      (m.senderRole === "admin" || m.senderRole === "assistant") &&
                      !m.readByGuestAt
                    ) {
                      return { ...m, readByGuestAt: event.readAt };
                    }
                    return m;
                  });
                  const unreadCount = messages.filter((m) => m.senderRole === "guest" && !m.readByAdminAt).length;
                  return { ...prev, messages, unreadCount };
                },
              );
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
              return;
            }
            if (event.type === "guest-chat:deleted") {
              clearGuestTyping(event.sessionId);
              queryClient.removeQueries({ queryKey: ["/api/admin/guest-chat", event.sessionId, "messages"] });
              void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
            }
          } catch {
            // ignore malformed frame
          }
        };
        ws.onclose = () => {
          if (wsRef.current === ws) wsRef.current = null;
          setWsConnected(false);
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
      for (const timer of Object.values(typingTimersRef.current)) {
        window.clearTimeout(timer);
      }
      for (const timer of Object.values(guestTypingTimersRef.current)) {
        window.clearTimeout(timer);
      }
      typingTimersRef.current = {};
      guestTypingTimersRef.current = {};
      setTypingByUser({});
      setTypingByGuest({});
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      setWsConnected(false);
    };
  }, [adminKey, enabled, activeUserId, activeGuestSessionId, queryClient, clearUserTyping, clearGuestTyping]);

  return { wsConnected, typingByUser, typingByGuest, sendAdminTyping, sendAdminGuestTyping };
}

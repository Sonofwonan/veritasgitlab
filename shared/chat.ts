import { z } from "zod";

export const CHAT_RETENTION_DAYS = 3;
export const CHAT_RETENTION_MS = CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export type ChatSenderRole = "client" | "admin" | "assistant";
export type ChatSessionMode = "ai" | "support";

export interface ChatSuggestedAction {
  label: string;
  route: string;
}

export interface ChatMessageMetadata {
  suggestedRoutes?: ChatSuggestedAction[];
  offerSupport?: boolean;
  escalatedToSupport?: boolean;
}

export const ALLOWED_CLIENT_HELP_ROUTES = [
  "/dashboard",
  "/accounts",
  "/investments",
  "/transfers",
  "/transfers?tab=deposit",
  "/cards",
  "/transactions",
  "/settings",
  "/settings?tab=contact",
  "/settings?tab=kyc",
  "/settings?tab=security",
  "/settings?tab=chat",
  "/settings?tab=notifications",
  "/settings?tab=preferences",
  "/settings?tab=support",
] as const;

export const sendChatMessageSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, "Message cannot be empty")
      .max(4000, "Message must be 4,000 characters or fewer"),
    mode: z.enum(["ai", "support"]).optional(),
  })
  .strict();

export type SendChatMessageInput = z.infer<typeof sendChatMessageSchema>;

export const escalateChatSchema = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export interface ChatMessageRecord {
  id: number;
  userId: number;
  senderRole: ChatSenderRole;
  senderStaffId: number | null;
  senderName: string;
  body: string;
  metadata?: ChatMessageMetadata | null;
  readByClientAt: string | null;
  readByAdminAt: string | null;
  createdAt: string;
}

export interface ClientChatInboxResponse {
  messages: ChatMessageRecord[];
  unreadCount: number;
  mode?: ChatSessionMode;
  escalatedAt?: string | null;
  aiAvailable?: boolean;
}

export interface AdminChatThreadSummary {
  userId: number;
  clientRef: string | null;
  userName: string;
  userEmail: string;
  accountFrozen: boolean;
  unreadCount: number;
  totalMessages: number;
  lastMessage: string | null;
  lastSenderRole: ChatSenderRole | null;
  lastMessageAt: string | null;
  chatMode?: ChatSessionMode;
  escalatedAt?: string | null;
}

export interface AdminChatThreadsResponse {
  threads: AdminChatThreadSummary[];
  totalUnread: number;
}

export interface AdminChatThreadDetailResponse {
  client: {
    id: number;
    name: string;
    email: string;
    clientRef: string | null;
    accountFrozen: boolean;
  };
  messages: ChatMessageRecord[];
  unreadCount: number;
  chatMode?: ChatSessionMode;
  escalatedAt?: string | null;
}

export type ChatWebSocketEvent =
  | { type: "chat:connected"; role: "client" | "admin"; userId?: number }
  | { type: "chat:message"; message: ChatMessageRecord }
  | { type: "chat:read"; userId: number; readerRole: "client" | "admin"; readAt: string }
  | { type: "chat:deleted"; userId: number; deletedAt: string }
  | { type: "chat:mode"; userId: number; mode: ChatSessionMode; escalatedAt: string | null }
  | {
      type: "chat:typing";
      userId: number;
      senderRole: ChatSenderRole;
      senderName: string;
      isTyping: boolean;
    }
  | {
      type: "notification:new";
      notification: {
        id: number;
        subject: string;
        category: string;
        priority: string;
        createdAt: string;
      };
    };

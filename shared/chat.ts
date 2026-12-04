import { z } from "zod";

export const CHAT_RETENTION_DAYS = 3;
export const CHAT_RETENTION_MS = CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export type ChatSenderRole = "client" | "admin";

export const sendChatMessageSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, "Message cannot be empty")
      .max(4000, "Message must be 4,000 characters or fewer"),
  })
  .strict();

export type SendChatMessageInput = z.infer<typeof sendChatMessageSchema>;

export interface ChatMessageRecord {
  id: number;
  userId: number;
  senderRole: ChatSenderRole;
  senderStaffId: number | null;
  senderName: string;
  body: string;
  readByClientAt: string | null;
  readByAdminAt: string | null;
  createdAt: string;
}

export interface ClientChatInboxResponse {
  messages: ChatMessageRecord[];
  unreadCount: number;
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
}

export type ChatWebSocketEvent =
  | { type: "chat:connected"; role: ChatSenderRole; userId?: number }
  | { type: "chat:message"; message: ChatMessageRecord }
  | { type: "chat:read"; userId: number; readerRole: ChatSenderRole; readAt: string }
  | { type: "chat:deleted"; userId: number; deletedAt: string }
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

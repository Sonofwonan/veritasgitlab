import { z } from "zod";

export const CHAT_RETENTION_DAYS = 3;
export const CHAT_RETENTION_MS = CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export type ChatSenderRole = "client" | "admin" | "assistant";
export type GuestChatSenderRole = "guest" | "admin" | "assistant";
export type ChatSessionMode = "ai" | "support";

export const GUEST_SUPPORT_TOPICS = [
  "password_reset",
  "account_locked",
  "kyc_verification",
  "two_factor_help",
  "onboarding_application",
  "general",
] as const;

export type GuestSupportTopic = (typeof GUEST_SUPPORT_TOPICS)[number];

export const GUEST_SUPPORT_TOPIC_LABELS: Record<GuestSupportTopic, string> = {
  password_reset: "Password Reset",
  account_locked: "Locked Out / Account Hold",
  kyc_verification: "KYC Verification",
  two_factor_help: "2FA / Login Verification",
  onboarding_application: "Activation & Onboarding",
  general: "General Support",
};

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

export const ALLOWED_PUBLIC_HELP_ROUTES = [
  "/auth",
  "/activate",
  "/company",
  "/",
] as const;

export const sendChatMessageSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, "Message cannot be empty")
      .max(4000, "Message must be 4,000 characters or fewer"),
    mode: z.enum(["ai", "support"]).optional(),
    currentRoute: z.string().trim().max(200).optional(),
  })
  .strict();

export type SendChatMessageInput = z.infer<typeof sendChatMessageSchema>;

export const escalateChatSchema = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const startGuestChatSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Please enter your full name")
      .max(80, "Name must be 80 characters or fewer"),
    email: z
      .string()
      .trim()
      .email("Please enter a valid email address")
      .max(120, "Email must be 120 characters or fewer"),
    clientRef: z
      .string()
      .trim()
      .max(40, "Client Reference must be 40 characters or fewer")
      .optional(),
    topic: z.enum(GUEST_SUPPORT_TOPICS).default("general"),
    initialMessage: z
      .string()
      .trim()
      .min(1, "Please describe how we can help")
      .max(4000, "Message must be 4,000 characters or fewer")
      .optional(),
  })
  .strict();

export type StartGuestChatInput = z.infer<typeof startGuestChatSchema>;

export const sendGuestChatMessageSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, "Message cannot be empty")
      .max(4000, "Message must be 4,000 characters or fewer"),
    mode: z.enum(["ai", "support"]).optional(),
    currentRoute: z.string().trim().max(200).optional(),
  })
  .strict();

export type SendGuestChatMessageInput = z.infer<typeof sendGuestChatMessageSchema>;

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

export interface GuestChatSessionInfo {
  id: number;
  guestName: string;
  guestEmail: string;
  clientRef: string | null;
  topic: GuestSupportTopic;
  mode: ChatSessionMode;
  escalatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GuestChatMessageRecord {
  id: number;
  sessionId: number;
  senderRole: GuestChatSenderRole;
  senderStaffId: number | null;
  senderName: string;
  body: string;
  metadata?: ChatMessageMetadata | null;
  readByGuestAt: string | null;
  readByAdminAt: string | null;
  createdAt: string;
}

export interface GuestChatSessionResponse {
  active: boolean;
  session: GuestChatSessionInfo | null;
  messages: GuestChatMessageRecord[];
  unreadCount: number;
  mode: ChatSessionMode;
  escalatedAt: string | null;
  aiAvailable: boolean;
  token?: string;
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

export interface AdminGuestChatThreadSummary {
  sessionId: number;
  guestName: string;
  guestEmail: string;
  clientRef: string | null;
  topic: GuestSupportTopic;
  unreadCount: number;
  totalMessages: number;
  lastMessage: string | null;
  lastSenderRole: GuestChatSenderRole | null;
  lastMessageAt: string | null;
  chatMode: ChatSessionMode;
  escalatedAt: string | null;
  createdAt: string;
}

export interface AdminChatThreadsResponse {
  threads: AdminChatThreadSummary[];
  guestThreads?: AdminGuestChatThreadSummary[];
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

export interface AdminGuestChatThreadDetailResponse {
  session: GuestChatSessionInfo;
  messages: GuestChatMessageRecord[];
  unreadCount: number;
}

export type ChatWebSocketEvent =
  | { type: "chat:connected"; role: "client" | "admin" | "guest"; userId?: number; sessionId?: number }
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
  | { type: "guest-chat:message"; message: GuestChatMessageRecord }
  | { type: "guest-chat:read"; sessionId: number; readerRole: "guest" | "admin"; readAt: string }
  | { type: "guest-chat:deleted"; sessionId: number; deletedAt: string }
  | { type: "guest-chat:mode"; sessionId: number; mode: ChatSessionMode; escalatedAt: string | null }
  | {
      type: "guest-chat:typing";
      sessionId: number;
      senderRole: GuestChatSenderRole;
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

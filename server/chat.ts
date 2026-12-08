import type { Express, Request, RequestHandler } from "express";
import type { Server } from "http";
import type { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import {
  CHAT_RETENTION_MS,
  escalateChatSchema,
  sendChatMessageSchema,
  type AdminChatThreadSummary,
  type ChatMessageMetadata,
  type ChatMessageRecord,
  type ChatSenderRole,
  type ChatSessionMode,
  type ChatWebSocketEvent,
} from "@shared/chat";
import { users, type User } from "@shared/schema";
import { eq } from "drizzle-orm";
import { db, hasDatabaseConfig } from "./db";
import { digest } from "./security/crypto";
import { isTrustedOrigin } from "./security/origins";
import { audit, recordComplianceAudit } from "./security/store";
import { getEffectiveClientControls, getMemoryUsersForAdmin } from "./admin-controls";
import {
  ChatAiUnavailableError,
  generateClientChatAiReply,
  isChatAiConfigured,
} from "./chat-ai";

type AdminWsTicket = {
  staffId: number | null;
  staffName: string;
  expiresAt: number;
};

type WsClientMeta =
  | { role: "client"; userId: number; clientName: string }
  | { role: "admin"; staffId: number | null; staffName: string };

const wsTickets = new Map<string, AdminWsTicket>();
const clientSockets = new Map<number, Set<WebSocket>>();
const adminSockets = new Set<WebSocket>();

const memoryChatMessages: ChatMessageRecord[] = [];
const memoryChatSessions = new Map<number, { mode: ChatSessionMode; escalatedAt: string | null }>();
let memoryChatNextId = 1;

function defaultChatMode(): ChatSessionMode {
  return isChatAiConfigured() ? "ai" : "support";
}

function normalizeSenderRole(raw: unknown): ChatSenderRole {
  if (raw === "admin") return "admin";
  if (raw === "assistant") return "assistant";
  return "client";
}

function normalizeClientFacingStaffName(role: ChatSenderRole, rawName: unknown): string {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (role === "client") return name || "Client";
  if (role === "assistant") return name || "Veritas Bot";
  if (!name || /configured administrator|private client advisory desk|\badmin\b/i.test(name)) {
    return "Veritas Support";
  }
  return name;
}

function parseMetadata(raw: unknown): ChatMessageMetadata | null {
  if (!raw) return null;
  if (typeof raw === "object") return raw as ChatMessageMetadata;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as ChatMessageMetadata) : null;
    } catch {
      return null;
    }
  }
  return null;
}

function sendWsPayload(ws: WebSocket, event: ChatWebSocketEvent) {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(event));
  } catch {
    // Ignore closed/broken socket write errors
  }
}

export function broadcastChatEvent(userId: number, event: ChatWebSocketEvent) {
  const userConns = clientSockets.get(userId);
  if (userConns) {
    for (const ws of userConns) sendWsPayload(ws, event);
  }
  for (const ws of adminSockets) sendWsPayload(ws, event);
}

export function broadcastNotificationToClient(
  userId: number,
  notification: {
    id: number;
    subject: string;
    category: string;
    priority: string;
    createdAt: string;
  },
) {
  const userConns = clientSockets.get(userId);
  if (!userConns) return;
  for (const ws of userConns) {
    sendWsPayload(ws, { type: "notification:new", notification });
  }
}

export async function purgeExpiredChatMessages(
  pool: Pool,
  nowMs: number = Date.now(),
): Promise<number> {
  if (!hasDatabaseConfig) {
    const cutoffMs = nowMs - CHAT_RETENTION_MS;
    let removed = 0;
    for (let i = memoryChatMessages.length - 1; i >= 0; i--) {
      const ts = new Date(memoryChatMessages[i].createdAt).getTime();
      if (!Number.isFinite(ts) || ts < cutoffMs) {
        memoryChatMessages.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }
  const { rowCount } = await pool.query(
    `DELETE FROM client_advisor_messages
     WHERE created_at < NOW() - INTERVAL '3 days'`,
  );
  return rowCount ?? 0;
}

export async function ensureChatTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) {
    await purgeExpiredChatMessages(pool);
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS client_advisor_messages (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sender_role TEXT NOT NULL CHECK (sender_role IN ('client', 'admin', 'assistant')),
      sender_staff_id INTEGER,
      sender_name TEXT NOT NULL,
      body TEXT NOT NULL,
      metadata JSONB,
      read_by_client_at TIMESTAMPTZ,
      read_by_admin_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE client_advisor_messages ADD COLUMN IF NOT EXISTS metadata JSONB;
    DO $$
    DECLARE
      c RECORD;
    BEGIN
      FOR c IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'client_advisor_messages'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%sender_role%'
      LOOP
        EXECUTE format('ALTER TABLE client_advisor_messages DROP CONSTRAINT IF EXISTS %I', c.conname);
      END LOOP;
      ALTER TABLE client_advisor_messages
        ADD CONSTRAINT client_advisor_messages_sender_role_check
        CHECK (sender_role IN ('client', 'admin', 'assistant'));
    END $$;

    CREATE TABLE IF NOT EXISTS client_chat_sessions (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      mode TEXT NOT NULL DEFAULT 'ai' CHECK (mode IN ('ai', 'support')),
      escalated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS client_advisor_messages_user_idx
      ON client_advisor_messages(user_id, created_at ASC, id ASC);
    CREATE INDEX IF NOT EXISTS client_advisor_messages_unread_admin_idx
      ON client_advisor_messages(user_id)
      WHERE sender_role = 'client' AND read_by_admin_at IS NULL;
    CREATE INDEX IF NOT EXISTS client_advisor_messages_created_idx
      ON client_advisor_messages(created_at);
  `);
  await purgeExpiredChatMessages(pool);
}

function mapRow(r: any): ChatMessageRecord {
  const senderRole = normalizeSenderRole(r.senderRole);
  return {
    id: Number(r.id),
    userId: Number(r.userId),
    senderRole,
    senderStaffId: r.senderStaffId != null ? Number(r.senderStaffId) : null,
    senderName: normalizeClientFacingStaffName(senderRole, r.senderName),
    body: String(r.body || ""),
    metadata: parseMetadata(r.metadata),
    readByClientAt: r.readByClientAt ? new Date(r.readByClientAt).toISOString() : null,
    readByAdminAt: r.readByAdminAt ? new Date(r.readByAdminAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
  };
}

export async function getChatSession(
  pool: Pool,
  userId: number,
): Promise<{ mode: ChatSessionMode; escalatedAt: string | null }> {
  if (!hasDatabaseConfig) {
    const existing = memoryChatSessions.get(userId);
    if (existing) {
      if (existing.mode === "ai" && !isChatAiConfigured()) {
        return { mode: "support", escalatedAt: existing.escalatedAt };
      }
      return existing;
    }
    return { mode: defaultChatMode(), escalatedAt: null };
  }
  const { rows } = await pool.query(
    `SELECT mode, escalated_at AS "escalatedAt"
     FROM client_chat_sessions
     WHERE user_id = $1`,
    [userId],
  );
  if (!rows[0]) {
    return { mode: defaultChatMode(), escalatedAt: null };
  }
  const mode: ChatSessionMode = rows[0].mode === "support" ? "support" : defaultChatMode();
  return {
    mode,
    escalatedAt: rows[0].escalatedAt ? new Date(rows[0].escalatedAt).toISOString() : null,
  };
}

export async function setChatSessionMode(
  pool: Pool,
  userId: number,
  mode: ChatSessionMode,
  escalatedAt: string | null,
): Promise<{ mode: ChatSessionMode; escalatedAt: string | null }> {
  if (!hasDatabaseConfig) {
    const next = { mode, escalatedAt };
    memoryChatSessions.set(userId, next);
    return next;
  }
  const { rows: [row] } = await pool.query(
    `INSERT INTO client_chat_sessions (user_id, mode, escalated_at, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET mode = EXCLUDED.mode,
           escalated_at = EXCLUDED.escalated_at,
           updated_at = NOW()
     RETURNING mode, escalated_at AS "escalatedAt"`,
    [userId, mode, escalatedAt],
  );
  return {
    mode: row?.mode === "support" ? "support" : "ai",
    escalatedAt: row?.escalatedAt ? new Date(row.escalatedAt).toISOString() : null,
  };
}

async function resetChatSession(pool: Pool, userId: number): Promise<void> {
  if (!hasDatabaseConfig) {
    memoryChatSessions.delete(userId);
    return;
  }
  await pool.query(`DELETE FROM client_chat_sessions WHERE user_id = $1`, [userId]);
}

async function listMessagesForUser(pool: Pool, userId: number, limit = 200): Promise<ChatMessageRecord[]> {
  await purgeExpiredChatMessages(pool);
  if (!hasDatabaseConfig) {
    return memoryChatMessages
      .filter((m) => m.userId === userId)
      .sort((a, b) => (a.createdAt === b.createdAt ? a.id - b.id : a.createdAt.localeCompare(b.createdAt)))
      .slice(-limit);
  }
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT id, user_id AS "userId", sender_role AS "senderRole",
              sender_staff_id AS "senderStaffId", sender_name AS "senderName",
              body, metadata, read_by_client_at AS "readByClientAt",
              read_by_admin_at AS "readByAdminAt", created_at AS "createdAt"
       FROM client_advisor_messages
       WHERE user_id = $1 AND created_at >= NOW() - INTERVAL '3 days'
       ORDER BY created_at DESC, id DESC
       LIMIT $2
     ) sub
     ORDER BY "createdAt" ASC, id ASC`,
    [userId, limit],
  );
  return rows.map(mapRow);
}

export async function clearChatForUser(
  pool: Pool,
  userId: number,
  createdAtOrBefore?: Date | string,
): Promise<number> {
  const cutoffDate =
    createdAtOrBefore === undefined
      ? null
      : createdAtOrBefore instanceof Date
        ? createdAtOrBefore
        : new Date(createdAtOrBefore);
  const hasCutoff = Boolean(cutoffDate && !Number.isNaN(cutoffDate.getTime()));

  let deletedCount = 0;
  let hasRemainingMessages = false;

  if (!hasDatabaseConfig) {
    const cutoffMs = hasCutoff && cutoffDate ? cutoffDate.getTime() : Infinity;
    for (let i = memoryChatMessages.length - 1; i >= 0; i--) {
      const m = memoryChatMessages[i];
      if (m.userId !== userId) continue;
      if (!hasCutoff || new Date(m.createdAt).getTime() <= cutoffMs) {
        memoryChatMessages.splice(i, 1);
        deletedCount++;
      } else {
        hasRemainingMessages = true;
      }
    }
    if (!hasCutoff || !hasRemainingMessages) {
      await resetChatSession(pool, userId);
    }
  } else {
    if (hasCutoff && cutoffDate) {
      const { rowCount } = await pool.query(
        `DELETE FROM client_advisor_messages WHERE user_id = $1 AND created_at <= $2`,
        [userId, cutoffDate],
      );
      deletedCount = rowCount ?? 0;
      const { rows } = await pool.query(
        `SELECT 1 FROM client_advisor_messages WHERE user_id = $1 LIMIT 1`,
        [userId],
      );
      hasRemainingMessages = rows.length > 0;
    } else {
      const { rowCount } = await pool.query(
        `DELETE FROM client_advisor_messages WHERE user_id = $1`,
        [userId],
      );
      deletedCount = rowCount ?? 0;
    }
    if (!hasCutoff || !hasRemainingMessages) {
      await resetChatSession(pool, userId);
    }
  }

  if (deletedCount > 0 || !hasCutoff) {
    const deletedAt = new Date().toISOString();
    broadcastChatEvent(userId, { type: "chat:deleted", userId, deletedAt });
    if (!hasCutoff || !hasRemainingMessages) {
      broadcastChatEvent(userId, {
        type: "chat:mode",
        userId,
        mode: defaultChatMode(),
        escalatedAt: null,
      });
    }
  }

  return deletedCount;
}

async function deleteConversationForUser(pool: Pool, userId: number): Promise<number> {
  return clearChatForUser(pool, userId);
}

async function insertChatMessage(
  pool: Pool,
  input: {
    userId: number;
    senderRole: ChatSenderRole;
    senderStaffId: number | null;
    senderName: string;
    body: string;
    metadata?: ChatMessageMetadata | null;
    readByClient?: boolean;
    readByAdmin?: boolean;
  },
): Promise<ChatMessageRecord> {
  const nowIso = new Date().toISOString();
  const readByClientAt =
    input.senderRole === "client" || (input.senderRole === "assistant" && input.readByClient !== false)
      ? nowIso
      : null;
  const readByAdminAt =
    input.senderRole === "admin" || input.senderRole === "assistant" || input.readByAdmin
      ? nowIso
      : null;

  if (!hasDatabaseConfig) {
    const rec: ChatMessageRecord = {
      id: memoryChatNextId++,
      userId: input.userId,
      senderRole: input.senderRole,
      senderStaffId: input.senderStaffId,
      senderName: input.senderName,
      body: input.body,
      metadata: input.metadata ?? null,
      readByClientAt,
      readByAdminAt,
      createdAt: nowIso,
    };
    memoryChatMessages.push(rec);
    if (memoryChatMessages.length > 5000) memoryChatMessages.splice(0, memoryChatMessages.length - 5000);
    return rec;
  }

  const { rows: [row] } = await pool.query(
    `INSERT INTO client_advisor_messages
       (user_id, sender_role, sender_staff_id, sender_name, body, metadata, read_by_client_at, read_by_admin_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     RETURNING id, user_id AS "userId", sender_role AS "senderRole",
               sender_staff_id AS "senderStaffId", sender_name AS "senderName",
               body, metadata, read_by_client_at AS "readByClientAt",
               read_by_admin_at AS "readByAdminAt", created_at AS "createdAt"`,
    [
      input.userId,
      input.senderRole,
      input.senderStaffId,
      input.senderName,
      input.body,
      input.metadata ? JSON.stringify(input.metadata) : null,
      readByClientAt,
      readByAdminAt,
    ],
  );
  return mapRow(row);
}

async function markThreadRead(
  pool: Pool,
  userId: number,
  readerRole: "client" | "admin",
): Promise<string> {
  const nowIso = new Date().toISOString();
  if (!hasDatabaseConfig) {
    for (const msg of memoryChatMessages) {
      if (msg.userId !== userId) continue;
      if (readerRole === "client" && (msg.senderRole === "admin" || msg.senderRole === "assistant") && !msg.readByClientAt) {
        msg.readByClientAt = nowIso;
      } else if (readerRole === "admin" && msg.senderRole === "client" && !msg.readByAdminAt) {
        msg.readByAdminAt = nowIso;
      }
    }
    return nowIso;
  }
  if (readerRole === "client") {
    await pool.query(
      `UPDATE client_advisor_messages
       SET read_by_client_at = COALESCE(read_by_client_at, NOW())
       WHERE user_id = $1 AND sender_role IN ('admin', 'assistant') AND read_by_client_at IS NULL`,
      [userId],
    );
  } else {
    await pool.query(
      `UPDATE client_advisor_messages
       SET read_by_admin_at = COALESCE(read_by_admin_at, NOW())
       WHERE user_id = $1 AND sender_role = 'client' AND read_by_admin_at IS NULL`,
      [userId],
    );
  }
  return nowIso;
}

async function findClientById(
  pool: Pool,
  userId: number,
): Promise<{ id: number; name: string; email: string; clientRef: string | null; accountFrozen: boolean } | null> {
  if (!hasDatabaseConfig) {
    const u = getMemoryUsersForAdmin().find((item) => item.id === userId);
    if (!u) return null;
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      clientRef: u.clientRef ?? null,
      accountFrozen: Boolean(u.accountFrozen),
    };
  }
  const [u] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      clientRef: users.clientRef,
      accountFrozen: users.accountFrozen,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    clientRef: u.clientRef ?? null,
    accountFrozen: Boolean(u.accountFrozen),
  };
}

let chatRetentionTimer: ReturnType<typeof setInterval> | null = null;

export function registerChatRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireAuth: RequestHandler,
  onPurgeExpiredSessions?: () => Promise<void>,
) {
  if (!chatRetentionTimer) {
    chatRetentionTimer = setInterval(() => {
      void purgeExpiredChatMessages(pool).catch(() => {});
      if (onPurgeExpiredSessions) {
        void onPurgeExpiredSessions().catch(() => {});
      }
    }, 5 * 60 * 1000);
    chatRetentionTimer.unref?.();
  }

  const staffLabel = (req: any) =>
    req.adminStaff?.displayName ? `${req.adminStaff.displayName}` : "Veritas Support";

  // ── Client Live Chat Routes ─────────────────────────────────────────────────
  app.get("/api/chat/messages", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const userId = (req.user as User).id;
    try {
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canUseLiveChat) {
        return res.status(403).json({ message: "Live support chat is disabled for your profile." });
      }
      const [messages, session] = await Promise.all([
        listMessagesForUser(pool, userId),
        getChatSession(pool, userId),
      ]);
      const aiAllowed = Boolean(controls.effective.canUseAiAssistant && isChatAiConfigured());
      const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
      return res.json({
        messages,
        unreadCount,
        mode: controls.effective.canUseAiAssistant ? session.mode : "support",
        escalatedAt: session.escalatedAt,
        aiAvailable: aiAllowed,
      });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load chat messages" });
    }
  });

  app.post("/api/chat/messages", requireAuth, async (req, res) => {
    try {
      const user = req.user as User;
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canUseLiveChat) {
        return res.status(403).json({ message: "Live support chat is disabled for your profile." });
      }
      const aiAllowed = Boolean(controls.effective.canUseAiAssistant && isChatAiConfigured());
      const { message, mode: requestedMode } = sendChatMessageSchema.parse(req.body);
      let session = await getChatSession(pool, user.id);

      const safeRequestedMode: ChatSessionMode | undefined =
        !controls.effective.canUseAiAssistant && requestedMode === "ai" ? "support" : requestedMode;
      const effectiveMode: ChatSessionMode = controls.effective.canUseAiAssistant
        ? (safeRequestedMode ?? session.mode)
        : "support";
      if (safeRequestedMode && safeRequestedMode !== session.mode && (safeRequestedMode !== "ai" || aiAllowed)) {
        const nextEscalatedAt =
          safeRequestedMode === "support" ? session.escalatedAt || new Date().toISOString() : null;
        session = await setChatSessionMode(pool, user.id, safeRequestedMode, nextEscalatedAt);
        broadcastChatEvent(user.id, {
          type: "chat:mode",
          userId: user.id,
          mode: session.mode,
          escalatedAt: session.escalatedAt,
        });
      }

      const historyBefore = await listMessagesForUser(pool, user.id, 30);

      const clientRecord = await insertChatMessage(pool, {
        userId: user.id,
        senderRole: "client",
        senderStaffId: null,
        senderName: user.name || "Client",
        body: message,
        readByAdmin: false,
      });

      broadcastChatEvent(user.id, { type: "chat:message", message: clientRecord });

      await audit(pool, user.id, "client_advisor_chat_sent", {
        req,
        category: "admin_action",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { messageId: clientRecord.id, length: message.length, mode: effectiveMode },
      });

      if (effectiveMode === "ai") {
        broadcastChatEvent(user.id, {
          type: "chat:typing",
          userId: user.id,
          senderRole: "assistant",
          senderName: "Veritas Bot",
          isTyping: true,
        });
        try {
          const aiResult = await generateClientChatAiReply({
            pool,
            user,
            userMessage: message,
            history: historyBefore,
          });

          // Mark the client prompt as handled by AI only after AI succeeds
          if (!aiResult.handoffRequested) {
            if (!hasDatabaseConfig) {
              const memMsg = memoryChatMessages.find((m) => m.id === clientRecord.id);
              if (memMsg) memMsg.readByAdminAt = new Date().toISOString();
            } else {
              await pool.query(
                `UPDATE client_advisor_messages
                 SET read_by_admin_at = COALESCE(read_by_admin_at, NOW())
                 WHERE id = $1`,
                [clientRecord.id],
              );
            }
          }

          const assistantRecord = await insertChatMessage(pool, {
            userId: user.id,
            senderRole: "assistant",
            senderStaffId: null,
            senderName: "Veritas Bot",
            body: aiResult.reply,
            metadata: {
              suggestedRoutes: aiResult.suggestedRoutes,
              offerSupport: aiResult.offerSupport,
              escalatedToSupport: aiResult.handoffRequested,
            },
            readByClient: true,
          });

          broadcastChatEvent(user.id, { type: "chat:message", message: assistantRecord });

          let nextMode: ChatSessionMode = session.mode;
          let nextEscalatedAt: string | null = session.escalatedAt;
          if (aiResult.handoffRequested) {
            const escalated = await setChatSessionMode(
              pool,
              user.id,
              "support",
              new Date().toISOString(),
            );
            nextMode = escalated.mode;
            nextEscalatedAt = escalated.escalatedAt;
            broadcastChatEvent(user.id, {
              type: "chat:mode",
              userId: user.id,
              mode: nextMode,
              escalatedAt: nextEscalatedAt,
            });
          }

          return res.status(201).json({
            message: clientRecord,
            assistantMessage: assistantRecord,
            mode: nextMode,
            escalatedAt: nextEscalatedAt,
            aiAvailable: isChatAiConfigured(),
          });
        } catch (aiErr) {
          if (aiErr instanceof ChatAiUnavailableError) {
            return res.status(503).json({
              message: aiErr.message,
              code: aiErr.code,
              clientMessage: clientRecord,
              mode: session.mode,
              escalatedAt: session.escalatedAt,
              aiAvailable: isChatAiConfigured(),
            });
          }
          throw aiErr;
        } finally {
          broadcastChatEvent(user.id, {
            type: "chat:typing",
            userId: user.id,
            senderRole: "assistant",
            senderName: "Veritas Bot",
            isTyping: false,
          });
        }
      }

      return res.status(201).json({
        message: clientRecord,
        assistantMessage: null,
        mode: controls.effective.canUseAiAssistant ? session.mode : "support",
        escalatedAt: session.escalatedAt,
        aiAvailable: aiAllowed,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid chat message" });
      }
      return res.status(500).json({ message: err?.message || "Failed to send message" });
    }
  });

  app.post("/api/chat/retry-ai", requireAuth, async (req, res) => {
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canUseLiveChat || !controls.effective.canUseAiAssistant) {
        return res.status(403).json({
          message: "AI assistant is disabled for your profile. Continue chatting directly with Veritas Support.",
        });
      }
      let session = await getChatSession(pool, user.id);
      if (session.mode !== "ai" && isChatAiConfigured()) {
        session = await setChatSessionMode(pool, user.id, "ai", null);
        broadcastChatEvent(user.id, {
          type: "chat:mode",
          userId: user.id,
          mode: session.mode,
          escalatedAt: null,
        });
      }

      const messages = await listMessagesForUser(pool, user.id, 30);
      const lastClientIndex = [...messages].reverse().findIndex((m) => m.senderRole === "client");
      if (lastClientIndex < 0) {
        return res.status(400).json({ message: "No client message found to retry." });
      }
      const actualIdx = messages.length - 1 - lastClientIndex;
      const targetMsg = messages[actualIdx];
      const historyBefore = messages.slice(0, actualIdx);

      broadcastChatEvent(user.id, {
        type: "chat:typing",
        userId: user.id,
        senderRole: "assistant",
        senderName: "Veritas Bot",
        isTyping: true,
      });

      try {
        const aiResult = await generateClientChatAiReply({
          pool,
          user,
          userMessage: targetMsg.body,
          history: historyBefore,
        });

        if (!aiResult.handoffRequested) {
          if (!hasDatabaseConfig) {
            const memMsg = memoryChatMessages.find((m) => m.id === targetMsg.id);
            if (memMsg) memMsg.readByAdminAt = new Date().toISOString();
          } else {
            await pool.query(
              `UPDATE client_advisor_messages
               SET read_by_admin_at = COALESCE(read_by_admin_at, NOW())
               WHERE id = $1`,
              [targetMsg.id],
            );
          }
        }

        const assistantRecord = await insertChatMessage(pool, {
          userId: user.id,
          senderRole: "assistant",
          senderStaffId: null,
          senderName: "Veritas Bot",
          body: aiResult.reply,
          metadata: {
            suggestedRoutes: aiResult.suggestedRoutes,
            offerSupport: aiResult.offerSupport,
            escalatedToSupport: aiResult.handoffRequested,
          },
          readByClient: true,
        });

        broadcastChatEvent(user.id, { type: "chat:message", message: assistantRecord });

        let nextMode: ChatSessionMode = session.mode;
        let nextEscalatedAt: string | null = session.escalatedAt;
        if (aiResult.handoffRequested) {
          const escalated = await setChatSessionMode(
            pool,
            user.id,
            "support",
            new Date().toISOString(),
          );
          nextMode = escalated.mode;
          nextEscalatedAt = escalated.escalatedAt;
          broadcastChatEvent(user.id, {
            type: "chat:mode",
            userId: user.id,
            mode: nextMode,
            escalatedAt: nextEscalatedAt,
          });
        }

        return res.status(201).json({
          message: targetMsg,
          assistantMessage: assistantRecord,
          mode: nextMode,
          escalatedAt: nextEscalatedAt,
          aiAvailable: isChatAiConfigured(),
        });
      } catch (aiErr) {
        if (aiErr instanceof ChatAiUnavailableError) {
          return res.status(503).json({
            message: aiErr.message,
            code: aiErr.code,
            mode: session.mode,
            escalatedAt: session.escalatedAt,
            aiAvailable: isChatAiConfigured(),
          });
        }
        throw aiErr;
      } finally {
        broadcastChatEvent(user.id, {
          type: "chat:typing",
          userId: user.id,
          senderRole: "assistant",
          senderName: "Veritas Bot",
          isTyping: false,
        });
      }
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to retry AI assistant" });
    }
  });

  app.post("/api/chat/escalate", requireAuth, async (req, res) => {
    try {
      const user = req.user as User;
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canUseLiveChat) {
        return res.status(403).json({ message: "Live support chat is disabled for your profile." });
      }
      const { note } = escalateChatSchema.parse(req.body ?? {});
      const nowIso = new Date().toISOString();
      const session = await setChatSessionMode(pool, user.id, "support", nowIso);

      const handoffBody = note
        ? `Connected to Veritas Support (${note}). Our Support team can see your conversation and will reply here shortly.`
        : "You are now connected with Veritas Support. Your earlier conversation is visible to our Support team, and a specialist will reply here shortly.";

      const handoffMessage = await insertChatMessage(pool, {
        userId: user.id,
        senderRole: "assistant",
        senderStaffId: null,
        senderName: "Veritas Support Desk",
        body: handoffBody,
        metadata: { escalatedToSupport: true },
        readByClient: true,
      });

      broadcastChatEvent(user.id, {
        type: "chat:mode",
        userId: user.id,
        mode: session.mode,
        escalatedAt: session.escalatedAt,
      });
      broadcastChatEvent(user.id, { type: "chat:message", message: handoffMessage });

      await audit(pool, user.id, "client_chat_escalated_to_support", {
        req,
        category: "admin_action",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { note: note ?? null },
      });

      return res.json({
        ok: true,
        mode: session.mode,
        escalatedAt: session.escalatedAt,
        message: handoffMessage,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid support escalation request" });
      }
      return res.status(500).json({ message: err?.message || "Failed to connect to Support" });
    }
  });

  app.post("/api/chat/ai-mode", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canUseLiveChat || !controls.effective.canUseAiAssistant) {
        return res.status(403).json({
          message: "Veritas Bot is disabled for your profile. Continue chatting directly with Veritas Support.",
        });
      }
      if (!isChatAiConfigured()) {
        return res.status(503).json({
          message: "Veritas Bot is temporarily unavailable. Continue chatting directly with Veritas Support.",
        });
      }
      const session = await setChatSessionMode(pool, userId, "ai", null);
      broadcastChatEvent(userId, {
        type: "chat:mode",
        userId,
        mode: session.mode,
        escalatedAt: null,
      });
      return res.json({ ok: true, mode: session.mode, escalatedAt: null });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to switch to Veritas Bot" });
    }
  });

  app.post("/api/chat/read", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canUseLiveChat) {
        return res.status(403).json({ message: "Live support chat is disabled for your profile." });
      }
      const readAt = await markThreadRead(pool, userId, "client");
      broadcastChatEvent(userId, { type: "chat:read", userId, readerRole: "client", readAt });
      return res.json({ ok: true, readAt });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to mark messages read" });
    }
  });

  // ── Admin / Support Live Chat Routes ────────────────────────────────────────
  app.post("/api/admin/chat/ws-ticket", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const now = Date.now();
    for (const [k, ticket] of wsTickets.entries()) {
      if (ticket.expiresAt <= now) wsTickets.delete(k);
    }
    const rawTicket = randomBytes(32).toString("hex");
    const ticketDigest = digest(rawTicket);
    wsTickets.set(ticketDigest, {
      staffId: req.adminStaff?.id ?? null,
      staffName: staffLabel(req),
      expiresAt: now + 30_000,
    });
    return res.json({ ticket: rawTicket, expiresInMs: 30_000 });
  });

  app.get("/api/admin/chat/threads", requireAdmin, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (onPurgeExpiredSessions) {
        await onPurgeExpiredSessions().catch(() => {});
      }
      await purgeExpiredChatMessages(pool);
      let threads: AdminChatThreadSummary[] = [];

      if (!hasDatabaseConfig) {
        const memUsers = getMemoryUsersForAdmin();
        threads = memUsers.map((u) => {
          const msgs = memoryChatMessages.filter((m) => m.userId === u.id);
          const unreadCount = msgs.filter((m) => m.senderRole === "client" && !m.readByAdminAt).length;
          const last = msgs[msgs.length - 1] ?? null;
          const session = memoryChatSessions.get(u.id);
          return {
            userId: u.id,
            clientRef: u.clientRef ?? null,
            userName: u.name,
            userEmail: u.email,
            accountFrozen: Boolean(u.accountFrozen),
            unreadCount,
            totalMessages: msgs.length,
            lastMessage: last ? last.body : null,
            lastSenderRole: last ? last.senderRole : null,
            lastMessageAt: last ? last.createdAt : null,
            chatMode: session?.mode ?? defaultChatMode(),
            escalatedAt: session?.escalatedAt ?? null,
          };
        });
      } else {
        const { rows } = await pool.query(
          `SELECT u.id AS "userId",
                  u.client_ref AS "clientRef",
                  u.name AS "userName",
                  u.email AS "userEmail",
                  COALESCE(u.account_frozen, FALSE) AS "accountFrozen",
                  COALESCE(agg.unread_count, 0)::int AS "unreadCount",
                  COALESCE(agg.total_messages, 0)::int AS "totalMessages",
                  last_msg.body AS "lastMessage",
                  last_msg.sender_role AS "lastSenderRole",
                  last_msg.created_at AS "lastMessageAt",
                  sess.mode AS "chatMode",
                  sess.escalated_at AS "escalatedAt"
           FROM users u
           LEFT JOIN (
             SELECT user_id,
                    COUNT(*)::int AS total_messages,
                    COUNT(*) FILTER (WHERE sender_role = 'client' AND read_by_admin_at IS NULL)::int AS unread_count
             FROM client_advisor_messages
             GROUP BY user_id
           ) agg ON agg.user_id = u.id
           LEFT JOIN LATERAL (
             SELECT body, sender_role, created_at
             FROM client_advisor_messages m
             WHERE m.user_id = u.id
             ORDER BY m.created_at DESC, m.id DESC
             LIMIT 1
           ) last_msg ON TRUE
           LEFT JOIN client_chat_sessions sess ON sess.user_id = u.id`,
        );
        threads = rows.map((r: any) => ({
          userId: Number(r.userId),
          clientRef: r.clientRef ?? null,
          userName: String(r.userName || "Client"),
          userEmail: String(r.userEmail || ""),
          accountFrozen: Boolean(r.accountFrozen),
          unreadCount: Number(r.unreadCount || 0),
          totalMessages: Number(r.totalMessages || 0),
          lastMessage: r.lastMessage ?? null,
          lastSenderRole:
            r.lastSenderRole === "admin" || r.lastSenderRole === "client" || r.lastSenderRole === "assistant"
              ? r.lastSenderRole
              : null,
          lastMessageAt: r.lastMessageAt ? new Date(r.lastMessageAt).toISOString() : null,
          chatMode: r.chatMode === "support" ? "support" : defaultChatMode(),
          escalatedAt: r.escalatedAt ? new Date(r.escalatedAt).toISOString() : null,
        }));
      }

      threads.sort((a, b) => {
        if (b.unreadCount !== a.unreadCount) return b.unreadCount - a.unreadCount;
        const aEsc = a.chatMode === "support" ? 1 : 0;
        const bEsc = b.chatMode === "support" ? 1 : 0;
        if (bEsc !== aEsc) return bEsc - aEsc;
        if (a.lastMessageAt && b.lastMessageAt) return b.lastMessageAt.localeCompare(a.lastMessageAt);
        if (b.lastMessageAt) return 1;
        if (a.lastMessageAt) return -1;
        return a.userId - b.userId;
      });

      const totalUnread = threads.reduce((sum, t) => sum + t.unreadCount, 0);
      return res.json({ threads, totalUnread });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load client chat threads" });
    }
  });

  app.get("/api/admin/chat/:userId/messages", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.userId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client user ID" });

    try {
      if (onPurgeExpiredSessions) {
        await onPurgeExpiredSessions().catch(() => {});
      }
      const client = await findClientById(pool, parsedId.data);
      if (!client) return res.status(404).json({ message: "Client not found" });
      const [messages, session] = await Promise.all([
        listMessagesForUser(pool, parsedId.data),
        getChatSession(pool, parsedId.data),
      ]);
      const unreadCount = messages.filter((m) => m.senderRole === "client" && !m.readByAdminAt).length;
      return res.json({
        client,
        messages,
        unreadCount,
        chatMode: session.mode,
        escalatedAt: session.escalatedAt,
      });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load client conversation" });
    }
  });

  app.post("/api/admin/chat/:userId/messages", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.userId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client user ID" });

    try {
      const client = await findClientById(pool, parsedId.data);
      if (!client) return res.status(404).json({ message: "Client not found" });

      const { message } = sendChatMessageSchema.parse(req.body);
      const staffName = staffLabel(req);
      const existingSession = await getChatSession(pool, client.id);
      if (existingSession.mode !== "support") {
        const updatedSession = await setChatSessionMode(
          pool,
          client.id,
          "support",
          existingSession.escalatedAt || new Date().toISOString(),
        );
        broadcastChatEvent(client.id, {
          type: "chat:mode",
          userId: client.id,
          mode: updatedSession.mode,
          escalatedAt: updatedSession.escalatedAt,
        });
      }

      const record = await insertChatMessage(pool, {
        userId: client.id,
        senderRole: "admin",
        senderStaffId: req.adminStaff?.id ?? null,
        senderName: staffName,
        body: message,
      });

      broadcastChatEvent(client.id, { type: "chat:message", message: record });

      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_chat_message_sent",
        severity: "info",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: staffName,
        targetClientRef: client.clientRef,
        metadata: { userId: client.id, messageId: record.id, length: message.length },
      });

      return res.status(201).json({ message: record });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid chat message" });
      }
      return res.status(500).json({ message: err?.message || "Failed to send support reply" });
    }
  });

  app.post("/api/admin/chat/:userId/read", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.userId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client user ID" });
    try {
      const readAt = await markThreadRead(pool, parsedId.data, "admin");
      broadcastChatEvent(parsedId.data, { type: "chat:read", userId: parsedId.data, readerRole: "admin", readAt });
      return res.json({ ok: true, readAt });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to mark messages read" });
    }
  });

  app.delete("/api/admin/chat/:userId", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.userId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client user ID" });
    try {
      const client = await findClientById(pool, parsedId.data);
      if (!client) return res.status(404).json({ message: "Client not found" });
      const deletedCount = await deleteConversationForUser(pool, client.id);
      const deletedAt = new Date().toISOString();
      broadcastChatEvent(client.id, { type: "chat:deleted", userId: client.id, deletedAt });
      broadcastChatEvent(client.id, {
        type: "chat:mode",
        userId: client.id,
        mode: defaultChatMode(),
        escalatedAt: null,
      });

      const staffName = staffLabel(req);
      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_chat_conversation_deleted",
        severity: "warning",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: staffName,
        targetClientRef: client.clientRef,
        metadata: { userId: client.id, deletedCount },
      });

      return res.json({ ok: true, deletedCount, deletedAt });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to delete conversation" });
    }
  });
}

export function setupChatWebSocket(
  httpServer: Server,
  authenticateWsClient: (req: Request) => Promise<User | null>,
) {
  const wss = new WebSocketServer({ noServer: true });
  const socketMeta = new WeakMap<WebSocket, WsClientMeta>();
  const aliveMap = new WeakMap<WebSocket, boolean>();

  httpServer.on("upgrade", async (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      return;
    }
    if (url.pathname !== "/ws/chat") {
      return;
    }

    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const reqShim = {
      get: (headerName: string) => {
        const val = req.headers[headerName.toLowerCase()];
        return Array.isArray(val) ? val[0] : val;
      },
    } as Pick<Request, "get">;
    if (!isTrustedOrigin(origin, reqShim)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const ticketParam = url.searchParams.get("ticket");
    let meta: WsClientMeta | null = null;

    if (ticketParam) {
      const ticketDigest = digest(ticketParam);
      const entry = wsTickets.get(ticketDigest);
      wsTickets.delete(ticketDigest);
      if (entry && entry.expiresAt > Date.now()) {
        meta = { role: "admin", staffId: entry.staffId, staffName: entry.staffName };
      }
    } else {
      const clientUser = await authenticateWsClient(req as unknown as Request);
      if (clientUser) {
        meta = {
          role: "client",
          userId: clientUser.id,
          clientName: clientUser.name || clientUser.clientRef || "Client",
        };
      }
    }

    if (!meta) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    const resolvedMeta = meta;
    wss.handleUpgrade(req, socket, head, (ws) => {
      socketMeta.set(ws, resolvedMeta);
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    const meta = socketMeta.get(ws);
    if (!meta) {
      ws.close();
      return;
    }
    aliveMap.set(ws, true);
    ws.on("pong", () => {
      aliveMap.set(ws, true);
    });

    if (meta.role === "admin") {
      adminSockets.add(ws);
      sendWsPayload(ws, { type: "chat:connected", role: "admin" });
    } else {
      let set = clientSockets.get(meta.userId);
      if (!set) {
        set = new Set<WebSocket>();
        clientSockets.set(meta.userId, set);
      }
      set.add(ws);
      sendWsPayload(ws, { type: "chat:connected", role: "client", userId: meta.userId });
    }

    ws.on("message", (rawData) => {
      try {
        const text = typeof rawData === "string" ? rawData : rawData.toString("utf8");
        if (text.length > 1024) return;
        const parsed = JSON.parse(text);
        if (!parsed || parsed.type !== "chat:typing") return;
        const isTyping = Boolean(parsed.isTyping);
        if (meta.role === "client") {
          for (const adminWs of adminSockets) {
            sendWsPayload(adminWs, {
              type: "chat:typing",
              userId: meta.userId,
              senderRole: "client",
              senderName: meta.clientName,
              isTyping,
            });
          }
        } else {
          const targetUserId = Number(parsed.userId);
          if (!Number.isInteger(targetUserId) || targetUserId <= 0) return;
          const userConns = clientSockets.get(targetUserId);
          if (userConns) {
            for (const clientWs of userConns) {
              sendWsPayload(clientWs, {
                type: "chat:typing",
                userId: targetUserId,
                senderRole: "admin",
                senderName: normalizeClientFacingStaffName("admin", meta.staffName),
                isTyping,
              });
            }
          }
        }
      } catch {
        // Ignore malformed client/admin WebSocket frames
      }
    });

    ws.on("close", () => {
      if (meta.role === "admin") {
        adminSockets.delete(ws);
      } else {
        for (const adminWs of adminSockets) {
          sendWsPayload(adminWs, {
            type: "chat:typing",
            userId: meta.userId,
            senderRole: "client",
            senderName: meta.clientName,
            isTyping: false,
          });
        }
        const set = clientSockets.get(meta.userId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) clientSockets.delete(meta.userId);
        }
      }
    });

    ws.on("error", () => {
      // Errors are followed by close; suppress unhandled errors
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (aliveMap.get(ws) === false) {
        ws.terminate();
        continue;
      }
      aliveMap.set(ws, false);
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, 25_000);
  heartbeat.unref?.();
}

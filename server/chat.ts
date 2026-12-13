import type { Express, Request, RequestHandler } from "express";
import type { Server } from "http";
import type { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import {
  CHAT_RETENTION_MS,
  GUEST_SUPPORT_TOPICS,
  escalateChatSchema,
  sendChatMessageSchema,
  sendGuestChatMessageSchema,
  startGuestChatSchema,
  type AdminChatThreadSummary,
  type AdminGuestChatThreadSummary,
  type ChatMessageMetadata,
  type ChatMessageRecord,
  type ChatSenderRole,
  type ChatSessionMode,
  type ChatWebSocketEvent,
  type GuestChatMessageRecord,
  type GuestChatSenderRole,
  type GuestChatSessionInfo,
  type GuestSupportTopic,
} from "@shared/chat";
import { users, type User } from "@shared/schema";
import { eq } from "drizzle-orm";
import { db, hasDatabaseConfig } from "./db";
import { digest } from "./security/crypto";
import { isTrustedOrigin } from "./security/origins";
import { audit, rateLimit, recordComplianceAudit } from "./security/store";
import { getEffectiveClientControls, getMemoryUsersForAdmin } from "./admin-controls";
import {
  ChatAiUnavailableError,
  generateClientChatAiReply,
  generatePublicSupportAiReply,
  isChatAiConfigured,
} from "./chat-ai";

const GUEST_CHAT_COOKIE = "vw_guest_chat";

type AdminWsTicket = {
  staffId: number | null;
  staffName: string;
  expiresAt: number;
};

type GuestWsTicket = {
  sessionId: number;
  guestName: string;
  expiresAt: number;
};

type WsClientMeta =
  | { role: "client"; userId: number; clientName: string }
  | { role: "guest"; sessionId: number; guestName: string }
  | { role: "admin"; staffId: number | null; staffName: string };

const wsTickets = new Map<string, AdminWsTicket>();
const guestWsTickets = new Map<string, GuestWsTicket>();
const clientSockets = new Map<number, Set<WebSocket>>();
const guestSockets = new Map<number, Set<WebSocket>>();
const adminSockets = new Set<WebSocket>();

const memoryChatMessages: ChatMessageRecord[] = [];
const memoryChatSessions = new Map<number, { mode: ChatSessionMode; escalatedAt: string | null }>();
let memoryChatNextId = 1;

type MemoryGuestSessionRow = GuestChatSessionInfo & { tokenDigest: string };
const memoryGuestSessions = new Map<number, MemoryGuestSessionRow>();
const memoryGuestMessages: GuestChatMessageRecord[] = [];
let memoryGuestSessionNextId = 1;
let memoryGuestMessageNextId = 1;
const memoryPublicRateBuckets = new Map<string, { count: number; resetAt: number }>();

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

export function broadcastGuestChatEvent(sessionId: number, event: ChatWebSocketEvent) {
  const conns = guestSockets.get(sessionId);
  if (conns) {
    for (const ws of conns) sendWsPayload(ws, event);
  }
  for (const ws of adminSockets) sendWsPayload(ws, event);
}

function normalizeGuestSenderRole(raw: unknown): GuestChatSenderRole {
  if (raw === "admin") return "admin";
  if (raw === "assistant") return "assistant";
  return "guest";
}

function normalizeGuestTopic(raw: unknown): GuestSupportTopic {
  return GUEST_SUPPORT_TOPICS.includes(raw as GuestSupportTopic)
    ? (raw as GuestSupportTopic)
    : "general";
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function extractGuestChatToken(req: Pick<Request, "headers">): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    const candidate = auth.slice(7).trim();
    if (/^[a-f0-9]{64}$/i.test(candidate)) return candidate;
  }
  const headerToken = req.headers["x-guest-chat-token"];
  if (typeof headerToken === "string" && /^[a-f0-9]{64}$/i.test(headerToken.trim())) {
    return headerToken.trim();
  }
  const cookieHeader = typeof req.headers.cookie === "string" ? req.headers.cookie : undefined;
  const cookies = parseCookieHeader(cookieHeader);
  const cookieToken = cookies[GUEST_CHAT_COOKIE];
  if (typeof cookieToken === "string" && /^[a-f0-9]{64}$/i.test(cookieToken.trim())) {
    return cookieToken.trim();
  }
  return null;
}

function guestCookieOptions(req: Request, maxAge?: number) {
  const isHttps = Boolean(
    req.secure ||
    req.get("x-forwarded-proto") === "https" ||
    process.env.NODE_ENV === "production",
  );
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? "none" : "lax") as "none" | "lax",
    path: "/",
    ...(isHttps ? { partitioned: true } : {}),
    ...(maxAge !== undefined ? { maxAge } : {}),
  };
}

class PublicChatRateLimitError extends Error {
  readonly status: number;
  constructor(status = 429, message = "Too many support chat requests. Please wait a few minutes and try again.") {
    super(message);
    this.name = "PublicChatRateLimitError";
    this.status = status;
  }
}

function getGuestRequestIp(req: Request): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

async function enforcePublicChatRateLimit(req: Request, scope: string, max: number) {
  const ip = getGuestRequestIp(req);
  const key = `${scope}:${ip}`;
  if (hasDatabaseConfig) {
    await rateLimit(key, max);
    return;
  }
  const now = Date.now();
  const existing = memoryPublicRateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    memoryPublicRateBuckets.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return;
  }
  existing.count += 1;
  if (existing.count > max) {
    throw new PublicChatRateLimitError(429, "Too many support chat requests. Please wait a few minutes and try again.");
  }
}

export async function purgeExpiredGuestChats(
  pool: Pool,
  nowMs: number = Date.now(),
): Promise<number> {
  if (!hasDatabaseConfig) {
    const cutoffMs = nowMs - CHAT_RETENTION_MS;
    const expiredSessionIds = new Set<number>();
    for (const [id, sess] of memoryGuestSessions.entries()) {
      const ts = new Date(sess.updatedAt).getTime();
      if (!Number.isFinite(ts) || ts < cutoffMs) {
        expiredSessionIds.add(id);
        memoryGuestSessions.delete(id);
      }
    }
    let removed = 0;
    for (let i = memoryGuestMessages.length - 1; i >= 0; i--) {
      const msg = memoryGuestMessages[i];
      const ts = new Date(msg.createdAt).getTime();
      if (expiredSessionIds.has(msg.sessionId) || !Number.isFinite(ts) || ts < cutoffMs) {
        memoryGuestMessages.splice(i, 1);
        removed++;
      }
    }
    return removed + expiredSessionIds.size;
  }
  const { rowCount: msgCount } = await pool.query(
    `DELETE FROM guest_support_messages WHERE created_at < NOW() - INTERVAL '3 days'`,
  );
  const { rowCount: sessCount } = await pool.query(
    `DELETE FROM guest_support_sessions WHERE updated_at < NOW() - INTERVAL '3 days'`,
  );
  return (msgCount ?? 0) + (sessCount ?? 0);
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
    await purgeExpiredGuestChats(pool, nowMs);
    return removed;
  }
  const { rowCount } = await pool.query(
    `DELETE FROM client_advisor_messages
     WHERE created_at < NOW() - INTERVAL '3 days'`,
  );
  await purgeExpiredGuestChats(pool, nowMs);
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

    CREATE TABLE IF NOT EXISTS guest_support_sessions (
      id SERIAL PRIMARY KEY,
      token_digest TEXT UNIQUE NOT NULL,
      guest_name TEXT NOT NULL,
      guest_email TEXT NOT NULL,
      client_ref TEXT,
      topic TEXT NOT NULL DEFAULT 'general',
      mode TEXT NOT NULL DEFAULT 'support' CHECK (mode IN ('ai', 'support')),
      escalated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS guest_support_messages (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES guest_support_sessions(id) ON DELETE CASCADE,
      sender_role TEXT NOT NULL CHECK (sender_role IN ('guest', 'admin', 'assistant')),
      sender_staff_id INTEGER,
      sender_name TEXT NOT NULL,
      body TEXT NOT NULL,
      metadata JSONB,
      read_by_guest_at TIMESTAMPTZ,
      read_by_admin_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS guest_support_sessions_updated_idx
      ON guest_support_sessions(updated_at DESC);
    CREATE INDEX IF NOT EXISTS guest_support_messages_session_idx
      ON guest_support_messages(session_id, created_at ASC, id ASC);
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

function mapGuestSessionRow(r: any): GuestChatSessionInfo {
  return {
    id: Number(r.id),
    guestName: String(r.guestName || "Guest"),
    guestEmail: String(r.guestEmail || ""),
    clientRef: r.clientRef ? String(r.clientRef) : null,
    topic: normalizeGuestTopic(r.topic),
    mode: r.mode === "ai" && isChatAiConfigured() ? "ai" : "support",
    escalatedAt: r.escalatedAt ? new Date(r.escalatedAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
  };
}

function mapGuestMessageRow(r: any): GuestChatMessageRecord {
  const senderRole = normalizeGuestSenderRole(r.senderRole);
  return {
    id: Number(r.id),
    sessionId: Number(r.sessionId),
    senderRole,
    senderStaffId: r.senderStaffId != null ? Number(r.senderStaffId) : null,
    senderName:
      senderRole === "guest"
        ? String(r.senderName || "Visitor")
        : normalizeClientFacingStaffName(senderRole, r.senderName),
    body: String(r.body || ""),
    metadata: parseMetadata(r.metadata),
    readByGuestAt: r.readByGuestAt ? new Date(r.readByGuestAt).toISOString() : null,
    readByAdminAt: r.readByAdminAt ? new Date(r.readByAdminAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
  };
}

async function resolveGuestSessionByToken(
  pool: Pool,
  rawToken: string | null,
): Promise<GuestChatSessionInfo | null> {
  if (!rawToken) return null;
  await purgeExpiredGuestChats(pool);
  const tokenDigest = digest(rawToken);
  if (!hasDatabaseConfig) {
    for (const s of memoryGuestSessions.values()) {
      if (s.tokenDigest === tokenDigest) {
        const { tokenDigest: _td, ...info } = s;
        return info;
      }
    }
    return null;
  }
  const { rows } = await pool.query(
    `SELECT id, guest_name AS "guestName", guest_email AS "guestEmail",
            client_ref AS "clientRef", topic, mode, escalated_at AS "escalatedAt",
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM guest_support_sessions
     WHERE token_digest = $1 AND updated_at >= NOW() - INTERVAL '3 days'
     LIMIT 1`,
    [tokenDigest],
  );
  return rows[0] ? mapGuestSessionRow(rows[0]) : null;
}

async function findGuestSessionById(
  pool: Pool,
  sessionId: number,
): Promise<GuestChatSessionInfo | null> {
  await purgeExpiredGuestChats(pool);
  if (!hasDatabaseConfig) {
    const s = memoryGuestSessions.get(sessionId);
    if (!s) return null;
    const { tokenDigest: _td, ...info } = s;
    return info;
  }
  const { rows } = await pool.query(
    `SELECT id, guest_name AS "guestName", guest_email AS "guestEmail",
            client_ref AS "clientRef", topic, mode, escalated_at AS "escalatedAt",
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM guest_support_sessions
     WHERE id = $1
     LIMIT 1`,
    [sessionId],
  );
  return rows[0] ? mapGuestSessionRow(rows[0]) : null;
}

async function createGuestSession(
  pool: Pool,
  input: {
    guestName: string;
    guestEmail: string;
    clientRef: string | null;
    topic: GuestSupportTopic;
  },
): Promise<{ rawToken: string; session: GuestChatSessionInfo }> {
  const rawToken = randomBytes(32).toString("hex");
  const tokenDigest = digest(rawToken);
  const nowIso = new Date().toISOString();

  if (!hasDatabaseConfig) {
    const row: MemoryGuestSessionRow = {
      id: memoryGuestSessionNextId++,
      tokenDigest,
      guestName: input.guestName,
      guestEmail: input.guestEmail,
      clientRef: input.clientRef,
      topic: input.topic,
      mode: "support",
      escalatedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    memoryGuestSessions.set(row.id, row);
    const { tokenDigest: _td, ...info } = row;
    return { rawToken, session: info };
  }

  const { rows: [row] } = await pool.query(
    `INSERT INTO guest_support_sessions
       (token_digest, guest_name, guest_email, client_ref, topic, mode, escalated_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'support', NOW(), NOW(), NOW())
     RETURNING id, guest_name AS "guestName", guest_email AS "guestEmail",
               client_ref AS "clientRef", topic, mode, escalated_at AS "escalatedAt",
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    [tokenDigest, input.guestName, input.guestEmail, input.clientRef, input.topic],
  );
  return { rawToken, session: mapGuestSessionRow(row) };
}

async function setGuestSessionMode(
  pool: Pool,
  sessionId: number,
  mode: ChatSessionMode,
  escalatedAt: string | null,
): Promise<{ mode: ChatSessionMode; escalatedAt: string | null }> {
  if (!hasDatabaseConfig) {
    const existing = memoryGuestSessions.get(sessionId);
    if (existing) {
      existing.mode = mode;
      existing.escalatedAt = escalatedAt;
      existing.updatedAt = new Date().toISOString();
    }
    return { mode, escalatedAt };
  }
  const { rows: [row] } = await pool.query(
    `UPDATE guest_support_sessions
     SET mode = $2, escalated_at = $3, updated_at = NOW()
     WHERE id = $1
     RETURNING mode, escalated_at AS "escalatedAt"`,
    [sessionId, mode, escalatedAt],
  );
  return {
    mode: row?.mode === "ai" && isChatAiConfigured() ? "ai" : "support",
    escalatedAt: row?.escalatedAt ? new Date(row.escalatedAt).toISOString() : null,
  };
}

async function listGuestMessages(
  pool: Pool,
  sessionId: number,
  limit = 200,
): Promise<GuestChatMessageRecord[]> {
  await purgeExpiredGuestChats(pool);
  if (!hasDatabaseConfig) {
    return memoryGuestMessages
      .filter((m) => m.sessionId === sessionId)
      .sort((a, b) => (a.createdAt === b.createdAt ? a.id - b.id : a.createdAt.localeCompare(b.createdAt)))
      .slice(-limit);
  }
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT id, session_id AS "sessionId", sender_role AS "senderRole",
              sender_staff_id AS "senderStaffId", sender_name AS "senderName",
              body, metadata, read_by_guest_at AS "readByGuestAt",
              read_by_admin_at AS "readByAdminAt", created_at AS "createdAt"
       FROM guest_support_messages
       WHERE session_id = $1 AND created_at >= NOW() - INTERVAL '3 days'
       ORDER BY created_at DESC, id DESC
       LIMIT $2
     ) sub
     ORDER BY "createdAt" ASC, id ASC`,
    [sessionId, limit],
  );
  return rows.map(mapGuestMessageRow);
}

async function insertGuestMessage(
  pool: Pool,
  input: {
    sessionId: number;
    senderRole: GuestChatSenderRole;
    senderStaffId: number | null;
    senderName: string;
    body: string;
    metadata?: ChatMessageMetadata | null;
    readByGuest?: boolean;
    readByAdmin?: boolean;
  },
): Promise<GuestChatMessageRecord> {
  const nowIso = new Date().toISOString();
  const readByGuestAt =
    input.senderRole === "guest" || (input.senderRole === "assistant" && input.readByGuest !== false)
      ? nowIso
      : null;
  const readByAdminAt =
    input.senderRole === "admin" || input.senderRole === "assistant" || input.readByAdmin
      ? nowIso
      : null;

  if (!hasDatabaseConfig) {
    const sess = memoryGuestSessions.get(input.sessionId);
    if (sess) sess.updatedAt = nowIso;
    const rec: GuestChatMessageRecord = {
      id: memoryGuestMessageNextId++,
      sessionId: input.sessionId,
      senderRole: input.senderRole,
      senderStaffId: input.senderStaffId,
      senderName:
        input.senderRole === "guest"
          ? input.senderName
          : normalizeClientFacingStaffName(input.senderRole, input.senderName),
      body: input.body,
      metadata: input.metadata ?? null,
      readByGuestAt,
      readByAdminAt,
      createdAt: nowIso,
    };
    memoryGuestMessages.push(rec);
    if (memoryGuestMessages.length > 5000) memoryGuestMessages.splice(0, memoryGuestMessages.length - 5000);
    return rec;
  }

  await pool.query(`UPDATE guest_support_sessions SET updated_at = NOW() WHERE id = $1`, [input.sessionId]);
  const { rows: [row] } = await pool.query(
    `INSERT INTO guest_support_messages
       (session_id, sender_role, sender_staff_id, sender_name, body, metadata, read_by_guest_at, read_by_admin_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     RETURNING id, session_id AS "sessionId", sender_role AS "senderRole",
               sender_staff_id AS "senderStaffId", sender_name AS "senderName",
               body, metadata, read_by_guest_at AS "readByGuestAt",
               read_by_admin_at AS "readByAdminAt", created_at AS "createdAt"`,
    [
      input.sessionId,
      input.senderRole,
      input.senderStaffId,
      input.senderName,
      input.body,
      input.metadata ? JSON.stringify(input.metadata) : null,
      readByGuestAt,
      readByAdminAt,
    ],
  );
  return mapGuestMessageRow(row);
}

async function markGuestThreadRead(
  pool: Pool,
  sessionId: number,
  readerRole: "guest" | "admin",
): Promise<string> {
  const nowIso = new Date().toISOString();
  if (!hasDatabaseConfig) {
    for (const msg of memoryGuestMessages) {
      if (msg.sessionId !== sessionId) continue;
      if (readerRole === "guest" && (msg.senderRole === "admin" || msg.senderRole === "assistant") && !msg.readByGuestAt) {
        msg.readByGuestAt = nowIso;
      } else if (readerRole === "admin" && msg.senderRole === "guest" && !msg.readByAdminAt) {
        msg.readByAdminAt = nowIso;
      }
    }
    return nowIso;
  }
  if (readerRole === "guest") {
    await pool.query(
      `UPDATE guest_support_messages
       SET read_by_guest_at = COALESCE(read_by_guest_at, NOW())
       WHERE session_id = $1 AND sender_role IN ('admin', 'assistant') AND read_by_guest_at IS NULL`,
      [sessionId],
    );
  } else {
    await pool.query(
      `UPDATE guest_support_messages
       SET read_by_admin_at = COALESCE(read_by_admin_at, NOW())
       WHERE session_id = $1 AND sender_role = 'guest' AND read_by_admin_at IS NULL`,
      [sessionId],
    );
  }
  return nowIso;
}

async function deleteGuestSession(pool: Pool, sessionId: number): Promise<number> {
  let deletedMessages = 0;
  if (!hasDatabaseConfig) {
    for (let i = memoryGuestMessages.length - 1; i >= 0; i--) {
      if (memoryGuestMessages[i].sessionId === sessionId) {
        memoryGuestMessages.splice(i, 1);
        deletedMessages++;
      }
    }
    memoryGuestSessions.delete(sessionId);
  } else {
    const { rowCount: mCount } = await pool.query(
      `DELETE FROM guest_support_messages WHERE session_id = $1`,
      [sessionId],
    );
    deletedMessages = mCount ?? 0;
    await pool.query(`DELETE FROM guest_support_sessions WHERE id = $1`, [sessionId]);
  }
  const deletedAt = new Date().toISOString();
  broadcastGuestChatEvent(sessionId, { type: "guest-chat:deleted", sessionId, deletedAt });
  const conns = guestSockets.get(sessionId);
  if (conns) {
    for (const ws of conns) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    guestSockets.delete(sessionId);
  }
  return deletedMessages;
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
      const { message, mode: requestedMode, currentRoute } = sendChatMessageSchema.parse(req.body);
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
            currentRoute,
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
        const retryRoute = typeof (req.body as any)?.currentRoute === "string" ? (req.body as any).currentRoute : undefined;
        const aiResult = await generateClientChatAiReply({
          pool,
          user,
          userMessage: targetMsg.body,
          history: historyBefore,
          currentRoute: retryRoute,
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

  // ── Public Pre-Login Support Chat Routes (No login required) ───────────────
  app.get("/api/public/chat/session", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const rawToken = extractGuestChatToken(req);
      const session = await resolveGuestSessionByToken(pool, rawToken);
      if (!session) {
        return res.json({
          active: false,
          session: null,
          messages: [],
          unreadCount: 0,
          mode: "support",
          escalatedAt: null,
          aiAvailable: isChatAiConfigured(),
        });
      }
      const messages = await listGuestMessages(pool, session.id);
      const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByGuestAt).length;
      return res.json({
        active: true,
        session,
        messages,
        unreadCount,
        mode: session.mode,
        escalatedAt: session.escalatedAt,
        aiAvailable: isChatAiConfigured(),
      });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load support session" });
    }
  });

  app.post("/api/public/chat/session", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({ message: "Origin not permitted" });
    }
    try {
      await enforcePublicChatRateLimit(req, "guest_chat_start", 15);
      const parsed = startGuestChatSchema.parse(req.body ?? {});
      const clientRef = parsed.clientRef?.trim() ? parsed.clientRef.trim() : null;
      const { rawToken, session } = await createGuestSession(pool, {
        guestName: parsed.name,
        guestEmail: parsed.email.toLowerCase(),
        clientRef,
        topic: parsed.topic,
      });

      const messages: GuestChatMessageRecord[] = [];
      if (parsed.initialMessage) {
        const firstMsg = await insertGuestMessage(pool, {
          sessionId: session.id,
          senderRole: "guest",
          senderStaffId: null,
          senderName: session.guestName,
          body: parsed.initialMessage,
          readByAdmin: false,
        });
        messages.push(firstMsg);
        broadcastGuestChatEvent(session.id, { type: "guest-chat:message", message: firstMsg });
      }

      broadcastGuestChatEvent(session.id, {
        type: "guest-chat:mode",
        sessionId: session.id,
        mode: session.mode,
        escalatedAt: session.escalatedAt,
      });

      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "guest_support_chat_started",
        severity: "info",
        actorType: "client",
        actorLabel: clientRef || session.guestName,
        targetClientRef: clientRef,
        metadata: { sessionId: session.id, topic: session.topic, hasInitialMessage: Boolean(parsed.initialMessage) },
      });

      res.cookie(GUEST_CHAT_COOKIE, rawToken, guestCookieOptions(req, CHAT_RETENTION_MS));
      return res.status(201).json({
        active: true,
        session,
        messages,
        unreadCount: 0,
        mode: session.mode,
        escalatedAt: session.escalatedAt,
        aiAvailable: isChatAiConfigured(),
        token: rawToken,
      });
    } catch (err: any) {
      if (err instanceof PublicChatRateLimitError || (typeof err?.status === "number" && err.status >= 400 && err.status < 500)) {
        return res.status(err.status).json({ message: err.message });
      }
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid support chat details" });
      }
      return res.status(500).json({ message: err?.message || "Failed to start support chat" });
    }
  });

  app.post("/api/public/chat/ws-ticket", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({ message: "Origin not permitted" });
    }
    try {
      const session = await resolveGuestSessionByToken(pool, extractGuestChatToken(req));
      if (!session) {
        return res.status(401).json({ message: "Start a support chat first." });
      }
      const now = Date.now();
      for (const [k, ticket] of guestWsTickets.entries()) {
        if (ticket.expiresAt <= now) guestWsTickets.delete(k);
      }
      const rawTicket = randomBytes(32).toString("hex");
      guestWsTickets.set(digest(rawTicket), {
        sessionId: session.id,
        guestName: session.guestName,
        expiresAt: now + 30_000,
      });
      return res.json({ ticket: rawTicket, expiresInMs: 30_000 });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to issue live chat ticket" });
    }
  });

  app.post("/api/public/chat/messages", async (req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({ message: "Origin not permitted" });
    }
    try {
      await enforcePublicChatRateLimit(req, "guest_chat_msg", 40);
      const session = await resolveGuestSessionByToken(pool, extractGuestChatToken(req));
      if (!session) {
        return res.status(401).json({ message: "Your support session has expired. Start a new chat." });
      }

      const { message, mode: requestedMode, currentRoute } = sendGuestChatMessageSchema.parse(req.body);
      const aiAllowed = isChatAiConfigured();
      let effectiveMode: ChatSessionMode = session.mode;
      let escalatedAt = session.escalatedAt;

      if (requestedMode && requestedMode !== session.mode && (requestedMode !== "ai" || aiAllowed)) {
        const nextEscalatedAt = requestedMode === "support" ? escalatedAt || new Date().toISOString() : null;
        const updated = await setGuestSessionMode(pool, session.id, requestedMode, nextEscalatedAt);
        effectiveMode = updated.mode;
        escalatedAt = updated.escalatedAt;
        broadcastGuestChatEvent(session.id, {
          type: "guest-chat:mode",
          sessionId: session.id,
          mode: effectiveMode,
          escalatedAt,
        });
      }

      const historyBefore = await listGuestMessages(pool, session.id, 25);
      const guestRecord = await insertGuestMessage(pool, {
        sessionId: session.id,
        senderRole: "guest",
        senderStaffId: null,
        senderName: session.guestName,
        body: message,
        readByAdmin: false,
      });
      broadcastGuestChatEvent(session.id, { type: "guest-chat:message", message: guestRecord });

      if (effectiveMode === "ai" && aiAllowed) {
        broadcastGuestChatEvent(session.id, {
          type: "guest-chat:typing",
          sessionId: session.id,
          senderRole: "assistant",
          senderName: "Veritas Bot",
          isTyping: true,
        });
        try {
          const aiResult = await generatePublicSupportAiReply({
            guestName: session.guestName,
            topic: session.topic,
            userMessage: message,
            history: historyBefore,
            currentRoute,
          });

          if (!aiResult.handoffRequested) {
            if (!hasDatabaseConfig) {
              const memMsg = memoryGuestMessages.find((m) => m.id === guestRecord.id);
              if (memMsg) memMsg.readByAdminAt = new Date().toISOString();
            } else {
              await pool.query(
                `UPDATE guest_support_messages
                 SET read_by_admin_at = COALESCE(read_by_admin_at, NOW())
                 WHERE id = $1`,
                [guestRecord.id],
              );
            }
          }

          const assistantRecord = await insertGuestMessage(pool, {
            sessionId: session.id,
            senderRole: "assistant",
            senderStaffId: null,
            senderName: "Veritas Bot",
            body: aiResult.reply,
            metadata: {
              suggestedRoutes: aiResult.suggestedRoutes,
              offerSupport: aiResult.offerSupport,
              escalatedToSupport: aiResult.handoffRequested,
            },
            readByGuest: true,
          });
          broadcastGuestChatEvent(session.id, { type: "guest-chat:message", message: assistantRecord });

          if (aiResult.handoffRequested) {
            const escalated = await setGuestSessionMode(pool, session.id, "support", new Date().toISOString());
            effectiveMode = escalated.mode;
            escalatedAt = escalated.escalatedAt;
            broadcastGuestChatEvent(session.id, {
              type: "guest-chat:mode",
              sessionId: session.id,
              mode: effectiveMode,
              escalatedAt,
            });
          }

          return res.status(201).json({
            message: guestRecord,
            assistantMessage: assistantRecord,
            mode: effectiveMode,
            escalatedAt,
            aiAvailable: aiAllowed,
          });
        } catch (aiErr) {
          if (aiErr instanceof ChatAiUnavailableError) {
            return res.status(503).json({
              message: aiErr.message,
              code: aiErr.code,
              guestMessage: guestRecord,
              mode: effectiveMode,
              escalatedAt,
              aiAvailable: aiAllowed,
            });
          }
          throw aiErr;
        } finally {
          broadcastGuestChatEvent(session.id, {
            type: "guest-chat:typing",
            sessionId: session.id,
            senderRole: "assistant",
            senderName: "Veritas Bot",
            isTyping: false,
          });
        }
      }

      return res.status(201).json({
        message: guestRecord,
        assistantMessage: null,
        mode: effectiveMode,
        escalatedAt,
        aiAvailable: aiAllowed,
      });
    } catch (err: any) {
      if (err instanceof PublicChatRateLimitError || (typeof err?.status === "number" && err.status >= 400 && err.status < 500)) {
        return res.status(err.status).json({ message: err.message });
      }
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid support message" });
      }
      return res.status(500).json({ message: err?.message || "Failed to send support message" });
    }
  });

  app.post("/api/public/chat/escalate", async (req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({ message: "Origin not permitted" });
    }
    try {
      const session = await resolveGuestSessionByToken(pool, extractGuestChatToken(req));
      if (!session) {
        return res.status(401).json({ message: "Start a support chat first." });
      }
      const { note } = escalateChatSchema.parse(req.body ?? {});
      const updated = await setGuestSessionMode(pool, session.id, "support", new Date().toISOString());
      const handoffBody = note
        ? `Connected to Veritas Support (${note}). Our Support team can see your request and will reply here shortly.`
        : "You are connected with Veritas Support. Our Support team can see your details and will reply here shortly.";
      const handoffMessage = await insertGuestMessage(pool, {
        sessionId: session.id,
        senderRole: "assistant",
        senderStaffId: null,
        senderName: "Veritas Support Desk",
        body: handoffBody,
        metadata: { escalatedToSupport: true },
        readByGuest: true,
      });
      broadcastGuestChatEvent(session.id, {
        type: "guest-chat:mode",
        sessionId: session.id,
        mode: updated.mode,
        escalatedAt: updated.escalatedAt,
      });
      broadcastGuestChatEvent(session.id, { type: "guest-chat:message", message: handoffMessage });
      return res.json({ ok: true, mode: updated.mode, escalatedAt: updated.escalatedAt, message: handoffMessage });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to connect to Support" });
    }
  });

  app.post("/api/public/chat/ai-mode", async (req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({ message: "Origin not permitted" });
    }
    try {
      const session = await resolveGuestSessionByToken(pool, extractGuestChatToken(req));
      if (!session) {
        return res.status(401).json({ message: "Start a support chat first." });
      }
      if (!isChatAiConfigured()) {
        return res.status(503).json({
          message: "Veritas Bot is temporarily unavailable. Continue chatting directly with Veritas Support.",
        });
      }
      const updated = await setGuestSessionMode(pool, session.id, "ai", null);
      broadcastGuestChatEvent(session.id, {
        type: "guest-chat:mode",
        sessionId: session.id,
        mode: updated.mode,
        escalatedAt: null,
      });
      return res.json({ ok: true, mode: updated.mode, escalatedAt: null });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to switch to Veritas Bot" });
    }
  });

  app.post("/api/public/chat/read", async (req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({ message: "Origin not permitted" });
    }
    try {
      const session = await resolveGuestSessionByToken(pool, extractGuestChatToken(req));
      if (!session) {
        return res.status(401).json({ message: "No active support session." });
      }
      const readAt = await markGuestThreadRead(pool, session.id, "guest");
      broadcastGuestChatEvent(session.id, {
        type: "guest-chat:read",
        sessionId: session.id,
        readerRole: "guest",
        readAt,
      });
      return res.json({ ok: true, readAt });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to mark messages read" });
    }
  });

  app.post("/api/public/chat/close", async (req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({ message: "Origin not permitted" });
    }
    try {
      const session = await resolveGuestSessionByToken(pool, extractGuestChatToken(req));
      if (session) {
        await deleteGuestSession(pool, session.id);
      }
      res.clearCookie(GUEST_CHAT_COOKIE, guestCookieOptions(req));
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to close support chat" });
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

      let guestThreads: AdminGuestChatThreadSummary[] = [];
      if (!hasDatabaseConfig) {
        guestThreads = Array.from(memoryGuestSessions.values()).map((s) => {
          const msgs = memoryGuestMessages
            .filter((m) => m.sessionId === s.id)
            .sort((a, b) => (a.createdAt === b.createdAt ? a.id - b.id : a.createdAt.localeCompare(b.createdAt)));
          const unreadCount = msgs.filter((m) => m.senderRole === "guest" && !m.readByAdminAt).length;
          const last = msgs[msgs.length - 1] ?? null;
          return {
            sessionId: s.id,
            guestName: s.guestName,
            guestEmail: s.guestEmail,
            clientRef: s.clientRef,
            topic: s.topic,
            unreadCount,
            totalMessages: msgs.length,
            lastMessage: last ? last.body : null,
            lastSenderRole: last ? last.senderRole : null,
            lastMessageAt: last ? last.createdAt : s.updatedAt,
            chatMode: s.mode,
            escalatedAt: s.escalatedAt,
            createdAt: s.createdAt,
          };
        });
      } else {
        const { rows: guestRows } = await pool.query(
          `SELECT s.id AS "sessionId",
                  s.guest_name AS "guestName",
                  s.guest_email AS "guestEmail",
                  s.client_ref AS "clientRef",
                  s.topic,
                  s.mode AS "chatMode",
                  s.escalated_at AS "escalatedAt",
                  s.created_at AS "createdAt",
                  s.updated_at AS "updatedAt",
                  COALESCE(agg.unread_count, 0)::int AS "unreadCount",
                  COALESCE(agg.total_messages, 0)::int AS "totalMessages",
                  last_msg.body AS "lastMessage",
                  last_msg.sender_role AS "lastSenderRole",
                  last_msg.created_at AS "lastMessageAt"
           FROM guest_support_sessions s
           LEFT JOIN (
             SELECT session_id,
                    COUNT(*)::int AS total_messages,
                    COUNT(*) FILTER (WHERE sender_role = 'guest' AND read_by_admin_at IS NULL)::int AS unread_count
             FROM guest_support_messages
             GROUP BY session_id
           ) agg ON agg.session_id = s.id
           LEFT JOIN LATERAL (
             SELECT body, sender_role, created_at
             FROM guest_support_messages m
             WHERE m.session_id = s.id
             ORDER BY m.created_at DESC, m.id DESC
             LIMIT 1
           ) last_msg ON TRUE`,
        );
        guestThreads = guestRows.map((r: any) => ({
          sessionId: Number(r.sessionId),
          guestName: String(r.guestName || "Guest"),
          guestEmail: String(r.guestEmail || ""),
          clientRef: r.clientRef ?? null,
          topic: normalizeGuestTopic(r.topic),
          unreadCount: Number(r.unreadCount || 0),
          totalMessages: Number(r.totalMessages || 0),
          lastMessage: r.lastMessage ?? null,
          lastSenderRole:
            r.lastSenderRole === "admin" || r.lastSenderRole === "guest" || r.lastSenderRole === "assistant"
              ? r.lastSenderRole
              : null,
          lastMessageAt: r.lastMessageAt
            ? new Date(r.lastMessageAt).toISOString()
            : r.updatedAt
              ? new Date(r.updatedAt).toISOString()
              : null,
          chatMode: r.chatMode === "ai" && isChatAiConfigured() ? "ai" : "support",
          escalatedAt: r.escalatedAt ? new Date(r.escalatedAt).toISOString() : null,
          createdAt: new Date(r.createdAt).toISOString(),
        }));
      }

      guestThreads.sort((a, b) => {
        if (b.unreadCount !== a.unreadCount) return b.unreadCount - a.unreadCount;
        const aTime = a.lastMessageAt || a.createdAt;
        const bTime = b.lastMessageAt || b.createdAt;
        if (aTime !== bTime) return bTime.localeCompare(aTime);
        return b.sessionId - a.sessionId;
      });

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

      const totalUnread =
        threads.reduce((sum, t) => sum + t.unreadCount, 0) +
        guestThreads.reduce((sum, t) => sum + t.unreadCount, 0);
      return res.json({ threads, guestThreads, totalUnread });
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

  // ── Admin / Support Pre-Login Guest Chat Routes ─────────────────────────────
  app.get("/api/admin/guest-chat/:sessionId/messages", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.sessionId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid support session ID" });

    try {
      const session = await findGuestSessionById(pool, parsedId.data);
      if (!session) return res.status(404).json({ message: "Guest support thread not found" });
      const messages = await listGuestMessages(pool, session.id);
      const unreadCount = messages.filter((m) => m.senderRole === "guest" && !m.readByAdminAt).length;
      return res.json({ session, messages, unreadCount });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load guest support thread" });
    }
  });

  app.post("/api/admin/guest-chat/:sessionId/messages", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.sessionId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid support session ID" });

    try {
      const session = await findGuestSessionById(pool, parsedId.data);
      if (!session) return res.status(404).json({ message: "Guest support thread not found" });

      const { message } = sendGuestChatMessageSchema.parse(req.body);
      const staffName = staffLabel(req);
      if (session.mode !== "support") {
        const updated = await setGuestSessionMode(
          pool,
          session.id,
          "support",
          session.escalatedAt || new Date().toISOString(),
        );
        broadcastGuestChatEvent(session.id, {
          type: "guest-chat:mode",
          sessionId: session.id,
          mode: updated.mode,
          escalatedAt: updated.escalatedAt,
        });
      }

      const record = await insertGuestMessage(pool, {
        sessionId: session.id,
        senderRole: "admin",
        senderStaffId: req.adminStaff?.id ?? null,
        senderName: staffName,
        body: message,
      });

      broadcastGuestChatEvent(session.id, { type: "guest-chat:message", message: record });

      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_guest_chat_message_sent",
        severity: "info",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: staffName,
        targetClientRef: session.clientRef,
        metadata: { sessionId: session.id, messageId: record.id, length: message.length },
      });

      return res.status(201).json({ message: record });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid support reply" });
      }
      return res.status(500).json({ message: err?.message || "Failed to send support reply" });
    }
  });

  app.post("/api/admin/guest-chat/:sessionId/read", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.sessionId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid support session ID" });
    try {
      const readAt = await markGuestThreadRead(pool, parsedId.data, "admin");
      broadcastGuestChatEvent(parsedId.data, {
        type: "guest-chat:read",
        sessionId: parsedId.data,
        readerRole: "admin",
        readAt,
      });
      return res.json({ ok: true, readAt });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to mark guest messages read" });
    }
  });

  app.delete("/api/admin/guest-chat/:sessionId", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.sessionId);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid support session ID" });
    try {
      const session = await findGuestSessionById(pool, parsedId.data);
      if (!session) return res.status(404).json({ message: "Guest support thread not found" });
      const deletedCount = await deleteGuestSession(pool, session.id);
      const deletedAt = new Date().toISOString();

      const staffName = staffLabel(req);
      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_guest_chat_conversation_deleted",
        severity: "warning",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: staffName,
        targetClientRef: session.clientRef,
        metadata: { sessionId: session.id, deletedCount },
      });

      return res.json({ ok: true, deletedCount, deletedAt });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to delete guest conversation" });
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
      const adminEntry = wsTickets.get(ticketDigest);
      wsTickets.delete(ticketDigest);
      if (adminEntry && adminEntry.expiresAt > Date.now()) {
        meta = { role: "admin", staffId: adminEntry.staffId, staffName: adminEntry.staffName };
      } else {
        const guestEntry = guestWsTickets.get(ticketDigest);
        guestWsTickets.delete(ticketDigest);
        if (guestEntry && guestEntry.expiresAt > Date.now()) {
          meta = { role: "guest", sessionId: guestEntry.sessionId, guestName: guestEntry.guestName };
        }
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
    } else if (meta.role === "guest") {
      let set = guestSockets.get(meta.sessionId);
      if (!set) {
        set = new Set<WebSocket>();
        guestSockets.set(meta.sessionId, set);
      }
      set.add(ws);
      sendWsPayload(ws, { type: "chat:connected", role: "guest", sessionId: meta.sessionId });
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
        if (!parsed || (parsed.type !== "chat:typing" && parsed.type !== "guest-chat:typing")) return;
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
        } else if (meta.role === "guest") {
          for (const adminWs of adminSockets) {
            sendWsPayload(adminWs, {
              type: "guest-chat:typing",
              sessionId: meta.sessionId,
              senderRole: "guest",
              senderName: meta.guestName,
              isTyping,
            });
          }
        } else if (parsed.type === "guest-chat:typing") {
          const targetSessionId = Number(parsed.sessionId);
          if (!Number.isInteger(targetSessionId) || targetSessionId <= 0) return;
          const guestConns = guestSockets.get(targetSessionId);
          if (guestConns) {
            for (const gWs of guestConns) {
              sendWsPayload(gWs, {
                type: "guest-chat:typing",
                sessionId: targetSessionId,
                senderRole: "admin",
                senderName: normalizeClientFacingStaffName("admin", meta.staffName),
                isTyping,
              });
            }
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
      } else if (meta.role === "guest") {
        for (const adminWs of adminSockets) {
          sendWsPayload(adminWs, {
            type: "guest-chat:typing",
            sessionId: meta.sessionId,
            senderRole: "guest",
            senderName: meta.guestName,
            isTyping: false,
          });
        }
        const set = guestSockets.get(meta.sessionId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) guestSockets.delete(meta.sessionId);
        }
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

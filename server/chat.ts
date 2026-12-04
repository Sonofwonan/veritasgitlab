import type { Express, Request, RequestHandler } from "express";
import type { Server } from "http";
import type { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import {
  CHAT_RETENTION_MS,
  sendChatMessageSchema,
  type AdminChatThreadSummary,
  type ChatMessageRecord,
  type ChatSenderRole,
  type ChatWebSocketEvent,
} from "@shared/chat";
import { users, type User } from "@shared/schema";
import { eq } from "drizzle-orm";
import { db, hasDatabaseConfig } from "./db";
import { digest } from "./security/crypto";
import { isTrustedOrigin } from "./security/origins";
import { audit, recordComplianceAudit } from "./security/store";
import { getMemoryUsersForAdmin } from "./admin-controls";

type AdminWsTicket = {
  staffId: number | null;
  staffName: string;
  expiresAt: number;
};

type WsClientMeta =
  | { role: "client"; userId: number }
  | { role: "admin"; staffId: number | null; staffName: string };

const wsTickets = new Map<string, AdminWsTicket>();
const clientSockets = new Map<number, Set<WebSocket>>();
const adminSockets = new Set<WebSocket>();

const memoryChatMessages: ChatMessageRecord[] = [];
let memoryChatNextId = 1;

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
      sender_role TEXT NOT NULL CHECK (sender_role IN ('client', 'admin')),
      sender_staff_id INTEGER,
      sender_name TEXT NOT NULL,
      body TEXT NOT NULL,
      read_by_client_at TIMESTAMPTZ,
      read_by_admin_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
  return {
    id: Number(r.id),
    userId: Number(r.userId),
    senderRole: r.senderRole === "admin" ? "admin" : "client",
    senderStaffId: r.senderStaffId != null ? Number(r.senderStaffId) : null,
    senderName: String(r.senderName || (r.senderRole === "admin" ? "Advisory Desk" : "Client")),
    body: String(r.body || ""),
    readByClientAt: r.readByClientAt ? new Date(r.readByClientAt).toISOString() : null,
    readByAdminAt: r.readByAdminAt ? new Date(r.readByAdminAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
  };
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
              body, read_by_client_at AS "readByClientAt",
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

async function deleteConversationForUser(pool: Pool, userId: number): Promise<number> {
  if (!hasDatabaseConfig) {
    let removed = 0;
    for (let i = memoryChatMessages.length - 1; i >= 0; i--) {
      if (memoryChatMessages[i].userId === userId) {
        memoryChatMessages.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }
  const { rowCount } = await pool.query(
    `DELETE FROM client_advisor_messages WHERE user_id = $1`,
    [userId],
  );
  return rowCount ?? 0;
}

async function insertChatMessage(
  pool: Pool,
  input: {
    userId: number;
    senderRole: ChatSenderRole;
    senderStaffId: number | null;
    senderName: string;
    body: string;
  },
): Promise<ChatMessageRecord> {
  const nowIso = new Date().toISOString();
  const readByClientAt = input.senderRole === "client" ? nowIso : null;
  const readByAdminAt = input.senderRole === "admin" ? nowIso : null;

  if (!hasDatabaseConfig) {
    const rec: ChatMessageRecord = {
      id: memoryChatNextId++,
      userId: input.userId,
      senderRole: input.senderRole,
      senderStaffId: input.senderStaffId,
      senderName: input.senderName,
      body: input.body,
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
       (user_id, sender_role, sender_staff_id, sender_name, body, read_by_client_at, read_by_admin_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, user_id AS "userId", sender_role AS "senderRole",
               sender_staff_id AS "senderStaffId", sender_name AS "senderName",
               body, read_by_client_at AS "readByClientAt",
               read_by_admin_at AS "readByAdminAt", created_at AS "createdAt"`,
    [
      input.userId,
      input.senderRole,
      input.senderStaffId,
      input.senderName,
      input.body,
      readByClientAt,
      readByAdminAt,
    ],
  );
  return mapRow(row);
}

async function markThreadRead(
  pool: Pool,
  userId: number,
  readerRole: ChatSenderRole,
): Promise<string> {
  const nowIso = new Date().toISOString();
  if (!hasDatabaseConfig) {
    for (const msg of memoryChatMessages) {
      if (msg.userId !== userId) continue;
      if (readerRole === "client" && msg.senderRole === "admin" && !msg.readByClientAt) {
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
       WHERE user_id = $1 AND sender_role = 'admin' AND read_by_client_at IS NULL`,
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
) {
  if (!chatRetentionTimer) {
    chatRetentionTimer = setInterval(() => {
      void purgeExpiredChatMessages(pool).catch(() => {});
    }, 30 * 60 * 1000);
    chatRetentionTimer.unref?.();
  }

  const staffLabel = (req: any) =>
    req.adminStaff ? `${req.adminStaff.displayName}` : "Private Client Advisory Desk";

  // ── Client Live Chat Routes ─────────────────────────────────────────────────
  app.get("/api/chat/messages", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const userId = (req.user as User).id;
    try {
      const messages = await listMessagesForUser(pool, userId);
      const unreadCount = messages.filter((m) => m.senderRole === "admin" && !m.readByClientAt).length;
      return res.json({ messages, unreadCount });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load advisor messages" });
    }
  });

  app.post("/api/chat/messages", requireAuth, async (req, res) => {
    try {
      const user = req.user as User;
      const { message } = sendChatMessageSchema.parse(req.body);
      const record = await insertChatMessage(pool, {
        userId: user.id,
        senderRole: "client",
        senderStaffId: null,
        senderName: user.name || user.clientRef || "Client",
        body: message,
      });

      broadcastChatEvent(user.id, { type: "chat:message", message: record });

      await audit(pool, user.id, "client_advisor_chat_sent", {
        req,
        category: "admin_action",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { messageId: record.id, length: message.length },
      });

      return res.status(201).json({ message: record });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid chat message" });
      }
      return res.status(500).json({ message: err?.message || "Failed to send message" });
    }
  });

  app.post("/api/chat/read", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      const readAt = await markThreadRead(pool, userId, "client");
      broadcastChatEvent(userId, { type: "chat:read", userId, readerRole: "client", readAt });
      return res.json({ ok: true, readAt });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to mark messages read" });
    }
  });

  // ── Admin Live Chat Routes ──────────────────────────────────────────────────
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
      await purgeExpiredChatMessages(pool);
      let threads: AdminChatThreadSummary[] = [];

      if (!hasDatabaseConfig) {
        const memUsers = getMemoryUsersForAdmin();
        threads = memUsers.map((u) => {
          const msgs = memoryChatMessages.filter((m) => m.userId === u.id);
          const unreadCount = msgs.filter((m) => m.senderRole === "client" && !m.readByAdminAt).length;
          const last = msgs[msgs.length - 1] ?? null;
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
                  last_msg.created_at AS "lastMessageAt"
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
           ) last_msg ON TRUE`,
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
          lastSenderRole: r.lastSenderRole === "admin" || r.lastSenderRole === "client" ? r.lastSenderRole : null,
          lastMessageAt: r.lastMessageAt ? new Date(r.lastMessageAt).toISOString() : null,
        }));
      }

      threads.sort((a, b) => {
        if (b.unreadCount !== a.unreadCount) return b.unreadCount - a.unreadCount;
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
      const client = await findClientById(pool, parsedId.data);
      if (!client) return res.status(404).json({ message: "Client not found" });
      const messages = await listMessagesForUser(pool, parsedId.data);
      const unreadCount = messages.filter((m) => m.senderRole === "client" && !m.readByAdminAt).length;
      return res.json({ client, messages, unreadCount });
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
      return res.status(500).json({ message: err?.message || "Failed to send advisor reply" });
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
      // Leave Vite HMR (/vite-hmr) and any other upgrade endpoints untouched.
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
        meta = { role: "client", userId: clientUser.id };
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

    ws.on("close", () => {
      if (meta.role === "admin") {
        adminSockets.delete(ws);
      } else {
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

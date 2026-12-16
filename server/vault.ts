import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { z } from "zod";
import { db, hasDatabaseConfig } from "./db";
import { accounts, transactions, users, type User } from "@shared/schema";
import { eq, desc } from "drizzle-orm";
import { audit, recordComplianceAudit } from "./security/store";
import { dispatchNotificationToClient } from "./notifications";
import { getEffectiveClientControls, getMemoryFallbackStores, getMemoryUsersForAdmin } from "./admin-controls";
import { storage } from "./storage";

export const VAULT_DOCUMENT_CATEGORIES = [
  "monthly_statement",
  "tax_slip",
  "custody_agreement",
  "audit_letter",
  "wire_confirmation",
  "other",
] as const;
export type VaultDocumentCategory = (typeof VAULT_DOCUMENT_CATEGORIES)[number];

export const VAULT_ALLOWED_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;
export type VaultAllowedMimeType = (typeof VAULT_ALLOWED_MIME_TYPES)[number];

export const MAX_VAULT_FILE_BYTES = 5 * 1024 * 1024;

export type ClientVaultDocumentRecord = {
  id: number;
  userId: number;
  category: VaultDocumentCategory;
  title: string;
  taxYear: string | null;
  referenceCode: string | null;
  fileName: string;
  mimeType: VaultAllowedMimeType;
  fileSizeBytes: number;
  sha256Digest: string;
  uploadedByStaffName: string;
  requireAcknowledgement: boolean;
  acknowledgedAt: string | null;
  createdAt: string;
  userName?: string;
  userEmail?: string;
  userClientRef?: string | null;
};

export type TransactionDisputeRecord = {
  id: number;
  transactionId: number;
  userId: number;
  reason: string;
  category: "unauthorized" | "incorrect_amount" | "duplicate" | "settlement_delay" | "other";
  status: "submitted" | "investigating" | "resolved" | "dismissed";
  adminNotes: string | null;
  reviewedByStaffName: string | null;
  reviewedAt: string | null;
  createdAt: string;
  userName?: string;
  userClientRef?: string | null;
  transactionAmount?: string | null;
  transactionDescription?: string | null;
};

type MemoryVaultDoc = ClientVaultDocumentRecord & { base64Data: string };
const memoryVaultDocs = new Map<number, MemoryVaultDoc>();
let memoryVaultNextId = 1;

const memoryDisputes = new Map<number, TransactionDisputeRecord>();
let memoryDisputeNextId = 1;

export function resetMemoryVaultAndDisputes() {
  memoryVaultDocs.clear();
  memoryVaultNextId = 1;
  memoryDisputes.clear();
  memoryDisputeNextId = 1;
}

function sanitizeFileName(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^_+/, "");
  return cleaned.slice(0, 120) || "document";
}

function stripDataUrlPrefix(input: string): string {
  const idx = input.indexOf(",");
  if (input.startsWith("data:") && idx !== -1) {
    return input.slice(idx + 1).replace(/\s+/g, "");
  }
  return input.replace(/\s+/g, "");
}

function validateMagicBytes(buf: Buffer, mimeType: VaultAllowedMimeType): boolean {
  if (buf.length < 4) return false;
  if (mimeType === "image/jpeg") return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mimeType === "image/png") return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (mimeType === "image/webp") {
    return buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  }
  if (mimeType === "application/pdf") return buf.subarray(0, 5).toString("ascii") === "%PDF-";
  return false;
}

function formatVaultRow(r: any): ClientVaultDocumentRecord {
  return {
    id: Number(r.id),
    userId: Number(r.userId ?? r.user_id),
    category: r.category,
    title: r.title,
    taxYear: r.taxYear ?? r.tax_year ?? null,
    referenceCode: r.referenceCode ?? r.reference_code ?? null,
    fileName: r.fileName ?? r.file_name,
    mimeType: r.mimeType ?? r.mime_type,
    fileSizeBytes: Number(r.fileSizeBytes ?? r.file_size_bytes),
    sha256Digest: r.sha256Digest ?? r.sha256_digest,
    uploadedByStaffName: r.uploadedByStaffName ?? r.uploaded_by_staff_name ?? "Veritas Support",
    requireAcknowledgement: Boolean(r.requireAcknowledgement ?? r.require_acknowledgement),
    acknowledgedAt: r.acknowledgedAt || r.acknowledged_at ? new Date(r.acknowledgedAt ?? r.acknowledged_at).toISOString() : null,
    createdAt: new Date(r.createdAt ?? r.created_at).toISOString(),
    ...(r.userName !== undefined ? { userName: r.userName } : {}),
    ...(r.userEmail !== undefined ? { userEmail: r.userEmail } : {}),
    ...(r.userClientRef !== undefined ? { userClientRef: r.userClientRef } : {}),
  };
}

function formatDisputeRow(r: any): TransactionDisputeRecord {
  return {
    id: Number(r.id),
    transactionId: Number(r.transactionId ?? r.transaction_id),
    userId: Number(r.userId ?? r.user_id),
    reason: r.reason,
    category: r.category,
    status: r.status,
    adminNotes: r.adminNotes ?? r.admin_notes ?? null,
    reviewedByStaffName: r.reviewedByStaffName ?? r.reviewed_by_staff_name ?? null,
    reviewedAt: r.reviewedAt || r.reviewed_at ? new Date(r.reviewedAt ?? r.reviewed_at).toISOString() : null,
    createdAt: new Date(r.createdAt ?? r.created_at).toISOString(),
    ...(r.userName !== undefined ? { userName: r.userName } : {}),
    ...(r.userClientRef !== undefined ? { userClientRef: r.userClientRef } : {}),
    ...(r.transactionAmount !== undefined ? { transactionAmount: r.transactionAmount } : {}),
    ...(r.transactionDescription !== undefined ? { transactionDescription: r.transactionDescription } : {}),
  };
}

export async function ensureVaultAndDisputeTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS client_vault_documents (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      tax_year TEXT,
      reference_code TEXT,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL,
      sha256_digest TEXT NOT NULL,
      file_data_base64 TEXT NOT NULL,
      uploaded_by_staff_name TEXT NOT NULL DEFAULT 'Veritas Support',
      require_acknowledgement BOOLEAN NOT NULL DEFAULT FALSE,
      acknowledged_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS client_vault_documents_user_idx ON client_vault_documents(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS transaction_disputes (
      id SERIAL PRIMARY KEY,
      transaction_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT 'other',
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'submitted',
      admin_notes TEXT,
      reviewed_by_staff_name TEXT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS transaction_disputes_user_idx ON transaction_disputes(user_id, created_at DESC);
  `);
}

const vaultUploadSchema = z
  .object({
    category: z.enum(VAULT_DOCUMENT_CATEGORIES),
    title: z.string().trim().min(2, "Enter a document title.").max(180),
    taxYear: z.string().trim().max(16).optional().nullable(),
    referenceCode: z.string().trim().max(64).optional().nullable(),
    fileName: z.string().trim().min(1).max(180),
    mimeType: z.enum(VAULT_ALLOWED_MIME_TYPES),
    base64Data: z.string().min(16).max(8_000_000),
    requireAcknowledgement: z.boolean().default(false),
    notifyClient: z.boolean().default(true),
  })
  .strict();

export function registerVaultAndDisputeRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireAuth: RequestHandler,
) {
  const staffLabel = (req: any) =>
    req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Configured Administrator";

  // ── Client Document Vault ──────────────────────────────────────────────────
  app.get("/api/vault/documents", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const userId = (req.user as User).id;
    try {
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canViewDocumentVault) {
        return res.json([]);
      }
      if (!hasDatabaseConfig) {
        const docs = Array.from(memoryVaultDocs.values())
          .filter((d) => d.userId === userId)
          .sort((a, b) => b.id - a.id)
          .map(({ base64Data: _blob, ...meta }) => meta);
        return res.json(docs);
      }
      const { rows } = await pool.query(
        `SELECT id, user_id, category, title, tax_year, reference_code, file_name, mime_type,
                file_size_bytes, sha256_digest, uploaded_by_staff_name, require_acknowledgement,
                acknowledged_at, created_at
         FROM client_vault_documents
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [userId],
      );
      return res.json(rows.map(formatVaultRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load document vault" });
    }
  });

  app.get("/api/vault/documents/:id/file", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid document ID" });
    const userId = (req.user as User).id;
    try {
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canViewDocumentVault) {
        return res.status(403).json({ message: "Document vault access is disabled by your administrator." });
      }
      let fileRow: { fileName: string; mimeType: string; base64Data: string } | null = null;
      if (!hasDatabaseConfig) {
        const doc = memoryVaultDocs.get(parsedId.data);
        if (doc && doc.userId === userId) {
          fileRow = { fileName: doc.fileName, mimeType: doc.mimeType, base64Data: doc.base64Data };
        }
      } else {
        const { rows: [doc] } = await pool.query(
          `SELECT file_name AS "fileName", mime_type AS "mimeType", file_data_base64 AS "base64Data"
           FROM client_vault_documents WHERE id = $1 AND user_id = $2`,
          [parsedId.data, userId],
        );
        if (doc) fileRow = doc;
      }
      if (!fileRow) return res.status(404).json({ message: "Document not found" });
      const buffer = Buffer.from(fileRow.base64Data, "base64");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.setHeader("Content-Type", fileRow.mimeType);
      res.setHeader("Content-Disposition", `attachment; filename="${sanitizeFileName(fileRow.fileName)}"`);
      return res.send(buffer);
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to download document" });
    }
  });

  app.post("/api/vault/documents/:id/acknowledge", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid document ID" });
    const user = req.user as User;
    try {
      if (!hasDatabaseConfig) {
        const doc = memoryVaultDocs.get(parsedId.data);
        if (!doc || doc.userId !== user.id) return res.status(404).json({ message: "Document not found" });
        if (!doc.acknowledgedAt) doc.acknowledgedAt = new Date().toISOString();
        const { base64Data: _blob, ...meta } = doc;
        return res.json({ ok: true, document: meta });
      }
      const { rows: [updated] } = await pool.query(
        `UPDATE client_vault_documents
         SET acknowledged_at = COALESCE(acknowledged_at, NOW())
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id, category, title, tax_year, reference_code, file_name, mime_type,
                   file_size_bytes, sha256_digest, uploaded_by_staff_name, require_acknowledgement,
                   acknowledged_at, created_at`,
        [parsedId.data, user.id],
      );
      if (!updated) return res.status(404).json({ message: "Document not found" });
      await audit(pool, user.id, "vault_document_acknowledged", {
        req,
        category: "kyc_profile",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { documentId: updated.id, title: updated.title },
      });
      return res.json({ ok: true, document: formatVaultRow(updated) });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to acknowledge document" });
    }
  });

  // ── Admin Vault Management ─────────────────────────────────────────────────
  app.get("/api/admin/vault/documents", requireAdmin, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!hasDatabaseConfig) {
        const usersById = new Map(getMemoryUsersForAdmin().map((u) => [u.id, u]));
        const list = Array.from(memoryVaultDocs.values())
          .sort((a, b) => b.id - a.id)
          .map(({ base64Data: _blob, ...meta }) => {
            const owner = usersById.get(meta.userId);
            return {
              ...meta,
              userName: owner?.name || "Client",
              userEmail: owner?.email || "",
              userClientRef: owner?.clientRef ?? null,
            };
          });
        return res.json(list);
      }
      const { rows } = await pool.query(`
        SELECT d.id, d.user_id, d.category, d.title, d.tax_year, d.reference_code,
               d.file_name, d.mime_type, d.file_size_bytes, d.sha256_digest,
               d.uploaded_by_staff_name, d.require_acknowledgement, d.acknowledged_at, d.created_at,
               u.name AS "userName", u.email AS "userEmail", u.client_ref AS "userClientRef"
        FROM client_vault_documents d
        JOIN users u ON u.id = d.user_id
        ORDER BY d.created_at DESC, d.id DESC
      `);
      return res.json(rows.map(formatVaultRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to list vault documents" });
    }
  });

  app.get("/api/admin/users/:id/vault/documents", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client ID" });
    try {
      if (!hasDatabaseConfig) {
        const docs = Array.from(memoryVaultDocs.values())
          .filter((d) => d.userId === parsedId.data)
          .sort((a, b) => b.id - a.id)
          .map(({ base64Data: _blob, ...meta }) => meta);
        return res.json(docs);
      }
      const { rows } = await pool.query(
        `SELECT id, user_id, category, title, tax_year, reference_code, file_name, mime_type,
                file_size_bytes, sha256_digest, uploaded_by_staff_name, require_acknowledgement,
                acknowledged_at, created_at
         FROM client_vault_documents
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [parsedId.data],
      );
      return res.json(rows.map(formatVaultRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load client vault documents" });
    }
  });

  app.post("/api/admin/users/:id/vault/documents", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client ID" });
    const userId = parsedId.data;
    try {
      const input = vaultUploadSchema.parse(req.body);
      const rawBase64 = stripDataUrlPrefix(input.base64Data);
      const buffer = Buffer.from(rawBase64, "base64");
      if (buffer.length === 0 || buffer.length > MAX_VAULT_FILE_BYTES) {
        return res.status(400).json({ message: "Document must be non-empty and under 5 MB." });
      }
      if (!validateMagicBytes(buffer, input.mimeType)) {
        return res.status(400).json({ message: "File contents do not match the declared PDF or image type." });
      }

      const staff = staffLabel(req);
      const safeName = sanitizeFileName(input.fileName);
      const sha256Digest = createHash("sha256").update(buffer).digest("hex");

      let clientUser: any;
      if (!hasDatabaseConfig) {
        clientUser = getMemoryUsersForAdmin().find((u) => u.id === userId);
        if (!clientUser) return res.status(404).json({ message: "Client not found" });
        const created: MemoryVaultDoc = {
          id: memoryVaultNextId++,
          userId,
          category: input.category,
          title: input.title,
          taxYear: input.taxYear || null,
          referenceCode: input.referenceCode || null,
          fileName: safeName,
          mimeType: input.mimeType,
          fileSizeBytes: buffer.length,
          sha256Digest,
          base64Data: buffer.toString("base64"),
          uploadedByStaffName: staff,
          requireAcknowledgement: input.requireAcknowledgement,
          acknowledgedAt: null,
          createdAt: new Date().toISOString(),
        };
        memoryVaultDocs.set(created.id, created);
        const { base64Data: _blob, ...meta } = created;
        if (input.notifyClient) {
          void dispatchNotificationToClient(pool, clientUser, {
            channels: ["in_app", "email"],
            category: "account",
            priority: "normal",
            subject: `New Document Published · ${input.title}`,
            body: `Your Veritas Wealth advisor uploaded "${input.title}" to your Document Vault. Sign in to Settings → Statements & Vault to download a verified copy.`,
            reference: input.referenceCode || `DOC-${created.id}`,
            sentByStaffName: staff,
          }).catch(() => {});
        }
        return res.status(201).json({ ok: true, document: meta });
      }

      const [uRow] = await db.select().from(users).where(eq(users.id, userId));
      if (!uRow) return res.status(404).json({ message: "Client not found" });

      const { rows: [saved] } = await pool.query(
        `INSERT INTO client_vault_documents (
           user_id, category, title, tax_year, reference_code, file_name, mime_type,
           file_size_bytes, sha256_digest, file_data_base64, uploaded_by_staff_name, require_acknowledgement
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id, user_id, category, title, tax_year, reference_code, file_name, mime_type,
                   file_size_bytes, sha256_digest, uploaded_by_staff_name, require_acknowledgement,
                   acknowledged_at, created_at`,
        [
          userId,
          input.category,
          input.title,
          input.taxYear || null,
          input.referenceCode || null,
          safeName,
          input.mimeType,
          buffer.length,
          sha256Digest,
          buffer.toString("base64"),
          staff,
          input.requireAcknowledgement,
        ],
      );

      await audit(pool, userId, "admin_vault_document_published", {
        req,
        category: "admin_action",
        actorType: "admin",
        actorLabel: staff,
        targetClientRef: uRow.clientRef ?? null,
        metadata: { documentId: saved.id, category: input.category, title: input.title },
      });

      if (input.notifyClient) {
        void dispatchNotificationToClient(pool, uRow, {
          channels: ["in_app", "email"],
          category: "account",
          priority: "normal",
          subject: `New Document Published · ${input.title}`,
          body: `Your Veritas Wealth advisor uploaded "${input.title}" to your Document Vault. Sign in to Settings → Statements & Vault to view or download it.`,
          reference: input.referenceCode || `DOC-${saved.id}`,
          sentByStaffName: staff,
        }).catch(() => {});
      }

      return res.status(201).json({ ok: true, document: formatVaultRow(saved) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid vault document upload" });
      }
      return res.status(500).json({ message: err?.message || "Failed to publish vault document" });
    }
  });

  app.delete("/api/admin/vault/documents/:id", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid document ID" });
    try {
      if (!hasDatabaseConfig) {
        if (!memoryVaultDocs.delete(parsedId.data)) {
          return res.status(404).json({ message: "Document not found" });
        }
        return res.json({ ok: true });
      }
      const { rowCount } = await pool.query(`DELETE FROM client_vault_documents WHERE id = $1`, [parsedId.data]);
      if (!rowCount) return res.status(404).json({ message: "Document not found" });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to remove document" });
    }
  });

  // ── Client Transaction Cancellation & Dispute Flagging ─────────────────────
  app.post("/api/transactions/:id/cancel", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid transaction ID" });
    const user = req.user as User;
    try {
      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        const txn = stores.transactions.get(parsedId.data);
        if (!txn) return res.status(404).json({ message: "Transaction not found" });
        const fromAcc = txn.fromAccountId ? stores.accounts.get(txn.fromAccountId) : null;
        if (!fromAcc || fromAcc.userId !== user.id) {
          return res.status(403).json({ message: "You can only cancel your own outgoing transfers." });
        }
        if (txn.status !== "pending") {
          return res.status(400).json({ message: "Only pending transactions can be cancelled." });
        }
        const updated = {
          ...txn,
          status: "failed",
          auditReason: "Cancelled by client prior to settlement",
        };
        stores.transactions.set(parsedId.data, updated);
        return res.json({ ok: true, transaction: updated });
      }

      const [txn] = await db.select().from(transactions).where(eq(transactions.id, parsedId.data));
      if (!txn) return res.status(404).json({ message: "Transaction not found" });
      if (!txn.fromAccountId) {
        return res.status(403).json({ message: "Only client-initiated outgoing pending transfers can be cancelled." });
      }
      const fromAcc = await storage.getAccount(txn.fromAccountId);
      if (!fromAcc || fromAcc.userId !== user.id) {
        return res.status(403).json({ message: "Unauthorized transaction cancellation." });
      }
      if (txn.status !== "pending") {
        return res.status(400).json({ message: "Only pending transfers can be cancelled prior to settlement." });
      }

      const [updated] = await db
        .update(transactions)
        .set({
          status: "failed",
          auditReason: "Cancelled by client prior to settlement",
        })
        .where(eq(transactions.id, parsedId.data))
        .returning();

      await audit(pool, user.id, "client_pending_transfer_cancelled", {
        req,
        category: "money_movement",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { transactionId: parsedId.data, amount: String(txn.amount) },
      });

      return res.json({ ok: true, transaction: updated });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to cancel pending transaction" });
    }
  });

  app.get("/api/transactions/disputes", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        return res.json(
          Array.from(memoryDisputes.values())
            .filter((d) => d.userId === userId)
            .sort((a, b) => b.id - a.id),
        );
      }
      const { rows } = await pool.query(
        `SELECT * FROM transaction_disputes WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
        [userId],
      );
      return res.json(rows.map(formatDisputeRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load disputes" });
    }
  });

  app.post("/api/transactions/:id/dispute", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid transaction ID" });
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canDisputeTransactions) {
        return res.status(403).json({ message: "Transaction disputes are disabled for your profile." });
      }
      const input = z
        .object({
          category: z.enum(["unauthorized", "incorrect_amount", "duplicate", "settlement_delay", "other"]).default("other"),
          reason: z.string().trim().min(10, "Describe the issue in at least 10 characters.").max(1000),
        })
        .strict()
        .parse(req.body);

      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        const txn = stores.transactions.get(parsedId.data);
        if (!txn) return res.status(404).json({ message: "Transaction not found" });
        const ownsFrom = txn.fromAccountId && stores.accounts.get(txn.fromAccountId)?.userId === user.id;
        const ownsTo = txn.toAccountId && stores.accounts.get(txn.toAccountId)?.userId === user.id;
        if (!ownsFrom && !ownsTo) return res.status(403).json({ message: "Unauthorized transaction" });
        const created: TransactionDisputeRecord = {
          id: memoryDisputeNextId++,
          transactionId: parsedId.data,
          userId: user.id,
          category: input.category,
          reason: input.reason,
          status: "submitted",
          adminNotes: null,
          reviewedByStaffName: null,
          reviewedAt: null,
          createdAt: new Date().toISOString(),
        };
        memoryDisputes.set(created.id, created);
        return res.status(201).json({ ok: true, dispute: created });
      }

      const [txn] = await db.select().from(transactions).where(eq(transactions.id, parsedId.data));
      if (!txn) return res.status(404).json({ message: "Transaction not found" });
      const ownedIds = new Set((await storage.getAccounts(user.id)).map((a) => a.id));
      if (
        !(txn.fromAccountId && ownedIds.has(txn.fromAccountId)) &&
        !(txn.toAccountId && ownedIds.has(txn.toAccountId))
      ) {
        return res.status(403).json({ message: "Unauthorized transaction" });
      }

      const { rows: [saved] } = await pool.query(
        `INSERT INTO transaction_disputes (transaction_id, user_id, category, reason, status)
         VALUES ($1,$2,$3,$4,'submitted')
         RETURNING *`,
        [parsedId.data, user.id, input.category, input.reason],
      );

      await audit(pool, user.id, "transaction_dispute_submitted", {
        req,
        category: "money_movement",
        severity: "warning",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { transactionId: parsedId.data, disputeId: saved.id, category: input.category },
      });

      return res.status(201).json({ ok: true, dispute: formatDisputeRow(saved) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid dispute payload" });
      }
      return res.status(500).json({ message: err?.message || "Failed to submit dispute" });
    }
  });

  app.get("/api/admin/disputes", requireAdmin, async (_req, res) => {
    try {
      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        const usersById = new Map(getMemoryUsersForAdmin().map((u) => [u.id, u]));
        return res.json(
          Array.from(memoryDisputes.values())
            .sort((a, b) => b.id - a.id)
            .map((d) => {
              const owner = usersById.get(d.userId);
              const txn = stores.transactions.get(d.transactionId);
              return {
                ...d,
                userName: owner?.name || "Client",
                userClientRef: owner?.clientRef ?? null,
                transactionAmount: txn ? String(txn.amount) : null,
                transactionDescription: txn?.description ?? null,
              };
            }),
        );
      }
      const { rows } = await pool.query(`
        SELECT d.*, u.name AS "userName", u.client_ref AS "userClientRef",
               t.amount::text AS "transactionAmount", t.description AS "transactionDescription"
        FROM transaction_disputes d
        JOIN users u ON u.id = d.user_id
        LEFT JOIN transactions t ON t.id = d.transaction_id
        ORDER BY CASE WHEN d.status IN ('submitted','investigating') THEN 0 ELSE 1 END, d.created_at DESC
      `);
      return res.json(rows.map(formatDisputeRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load transaction disputes" });
    }
  });

  app.patch("/api/admin/disputes/:id", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid dispute ID" });
    try {
      const input = z
        .object({
          status: z.enum(["investigating", "resolved", "dismissed"]),
          adminNotes: z.string().trim().max(1000).optional().nullable(),
          notifyClient: z.boolean().default(true),
        })
        .strict()
        .parse(req.body);
      const staff = staffLabel(req);

      if (!hasDatabaseConfig) {
        const cur = memoryDisputes.get(parsedId.data);
        if (!cur) return res.status(404).json({ message: "Dispute not found" });
        const updated: TransactionDisputeRecord = {
          ...cur,
          status: input.status,
          adminNotes: input.adminNotes ?? cur.adminNotes,
          reviewedByStaffName: staff,
          reviewedAt: new Date().toISOString(),
        };
        memoryDisputes.set(parsedId.data, updated);
        return res.json({ ok: true, dispute: updated });
      }

      const { rows: [updated] } = await pool.query(
        `UPDATE transaction_disputes
         SET status = $2,
             admin_notes = COALESCE($3, admin_notes),
             reviewed_by_staff_name = $4,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [parsedId.data, input.status, input.adminNotes ?? null, staff],
      );
      if (!updated) return res.status(404).json({ message: "Dispute not found" });

      await recordComplianceAudit({
        req,
        targetUserId: Number(updated.user_id),
        category: "admin_action",
        action: "admin_transaction_dispute_reviewed",
        severity: "info",
        actorType: "admin",
        actorLabel: staff,
        metadata: { disputeId: updated.id, transactionId: updated.transaction_id, status: input.status },
      });

      if (input.notifyClient) {
        const [uRow] = await db.select().from(users).where(eq(users.id, Number(updated.user_id)));
        if (uRow) {
          void dispatchNotificationToClient(pool, uRow, {
            channels: ["in_app", "email"],
            category: "transfer",
            priority: "normal",
            subject: `Transaction Inquiry Update · TXN-${updated.transaction_id}`,
            body: `Your inquiry on transaction TXN-${updated.transaction_id} has been updated to "${input.status}".${input.adminNotes ? ` Note: ${input.adminNotes}` : ""}`,
            reference: `DSP-${updated.id}`,
            sentByStaffName: staff,
          }).catch(() => {});
        }
      }

      return res.json({ ok: true, dispute: formatDisputeRow(updated) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid dispute update" });
      }
      return res.status(500).json({ message: err?.message || "Failed to update dispute" });
    }
  });
}

import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  MAX_KYC_DOCUMENT_BYTES,
  adminKycDocumentReviewSchema,
  adminKycReviewSchema,
  kycDocumentUploadSchema,
  kycProfileSubmissionSchema,
  type AdminKycQueueItem,
  type ClientKycBundle,
  type KycAllowedMimeType,
  type KycDocumentRecord,
  type KycProfileRecord,
  type KycStatus,
} from "@shared/kyc";
import { users, type User } from "@shared/schema";
import { db, hasDatabaseConfig } from "./db";
import { eq } from "drizzle-orm";
import { audit, registerMemoryKycStatusResolver } from "./security/store";
import { sendTemplatedNotification } from "./notifications";
import { getEffectiveClientControls, getMemoryUsersForAdmin } from "./admin-controls";

type MemoryStoredDoc = KycDocumentRecord & { base64Data: string };
const memoryKycProfiles = new Map<number, KycProfileRecord>();
const memoryKycDocuments = new Map<number, MemoryStoredDoc>();
let memoryKycDocNextId = 1;

function blankKycProfile(userId: number): KycProfileRecord {
  return {
    userId,
    status: "unverified",
    riskTier: "standard",
    legalFullName: null,
    dateOfBirth: null,
    nationality: null,
    taxResidencyCountry: null,
    idDocumentType: null,
    idNumberLast4: null,
    occupation: null,
    sourceOfWealth: null,
    expectedAnnualVolume: null,
    isPep: false,
    idVerified: false,
    addressVerified: false,
    sourceOfWealthVerified: false,
    pepSanctionsCleared: false,
    reviewerNotes: null,
    clientMessage: null,
    reviewedByStaffName: null,
    submittedAt: null,
    reviewedAt: null,
    expiresAt: null,
    updatedAt: null,
  };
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

function validateDocumentMagicBytes(buf: Buffer, mimeType: KycAllowedMimeType): boolean {
  if (buf.length < 4) return false;
  if (mimeType === "image/jpeg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mimeType === "image/webp") {
    return buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  }
  if (mimeType === "application/pdf") {
    return buf.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  return false;
}

function formatProfileRow(row: any, userId: number): KycProfileRecord {
  if (!row) return blankKycProfile(userId);
  const rawStatus = (row.status || "unverified") as KycStatus;
  const expiresIso = row.expiresAt ? new Date(row.expiresAt).toISOString() : null;
  const effectiveStatus: KycStatus =
    rawStatus === "verified" && expiresIso && new Date(expiresIso).getTime() <= Date.now()
      ? "expired"
      : rawStatus;

  return {
    userId: Number(row.userId ?? userId),
    status: effectiveStatus,
    riskTier: row.riskTier || "standard",
    legalFullName: row.legalFullName ?? null,
    dateOfBirth: row.dateOfBirth ?? null,
    nationality: row.nationality ?? null,
    taxResidencyCountry: row.taxResidencyCountry ?? null,
    idDocumentType: row.idDocumentType ?? null,
    idNumberLast4: row.idNumberLast4 ?? null,
    occupation: row.occupation ?? null,
    sourceOfWealth: row.sourceOfWealth ?? null,
    expectedAnnualVolume: row.expectedAnnualVolume ?? null,
    isPep: Boolean(row.isPep),
    idVerified: Boolean(row.idVerified),
    addressVerified: Boolean(row.addressVerified),
    sourceOfWealthVerified: Boolean(row.sourceOfWealthVerified),
    pepSanctionsCleared: Boolean(row.pepSanctionsCleared),
    reviewerNotes: row.reviewerNotes ?? null,
    clientMessage: row.clientMessage ?? null,
    reviewedByStaffName: row.reviewedByStaffName ?? null,
    submittedAt: row.submittedAt ? new Date(row.submittedAt).toISOString() : null,
    reviewedAt: row.reviewedAt ? new Date(row.reviewedAt).toISOString() : null,
    expiresAt: expiresIso,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  };
}

function formatDocRow(row: any): KycDocumentRecord {
  return {
    id: Number(row.id),
    userId: Number(row.userId),
    documentType: row.documentType,
    fileName: row.fileName,
    mimeType: row.mimeType,
    fileSizeBytes: Number(row.fileSizeBytes),
    sha256Digest: row.sha256Digest,
    issuingCountry: row.issuingCountry ?? null,
    documentExpiryDate: row.documentExpiryDate ?? null,
    reviewStatus: row.reviewStatus || "pending",
    rejectionReason: row.rejectionReason ?? null,
    reviewedByStaffName: row.reviewedByStaffName ?? null,
    reviewedAt: row.reviewedAt ? new Date(row.reviewedAt).toISOString() : null,
    uploadedAt: new Date(row.uploadedAt).toISOString(),
  };
}

function getMemoryEffectiveKycStatus(userId: number): KycStatus {
  const rec = memoryKycProfiles.get(userId);
  if (!rec) return "unverified";
  if (rec.status === "verified" && rec.expiresAt && new Date(rec.expiresAt).getTime() <= Date.now()) {
    return "expired";
  }
  return rec.status;
}

registerMemoryKycStatusResolver(getMemoryEffectiveKycStatus);

export function seedMemoryKycProfile(userId: number, initial: Partial<KycProfileRecord> = {}): KycProfileRecord {
  const existing = memoryKycProfiles.get(userId);
  if (existing) return existing;
  const seeded: KycProfileRecord = {
    ...blankKycProfile(userId),
    ...initial,
    userId,
    updatedAt: new Date().toISOString(),
  };
  memoryKycProfiles.set(userId, seeded);
  return seeded;
}

export function verifyMemoryKycProfile(userId: number, staffName: string): KycProfileRecord {
  const cur = memoryKycProfiles.get(userId) ?? blankKycProfile(userId);
  const now = new Date();
  const next: KycProfileRecord = {
    ...cur,
    status: "verified",
    idVerified: true,
    addressVerified: true,
    sourceOfWealthVerified: true,
    pepSanctionsCleared: true,
    reviewedByStaffName: staffName,
    reviewedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString(),
    updatedAt: now.toISOString(),
  };
  memoryKycProfiles.set(userId, next);
  return next;
}

export async function getEffectiveKycStatus(pool: Pool, userId: number): Promise<KycStatus> {
  if (!hasDatabaseConfig) {
    return getMemoryEffectiveKycStatus(userId);
  }
  try {
    const { rows: [row] } = await pool.query(
      `SELECT status, expires_at AS "expiresAt" FROM client_kyc_profiles WHERE user_id = $1 LIMIT 1`,
      [userId],
    );
    if (!row) return "unverified";
    const raw = (row.status || "unverified") as KycStatus;
    if (raw === "verified" && row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
      return "expired";
    }
    return raw;
  } catch {
    return "unverified";
  }
}

export async function ensureKycTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS client_kyc_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'unverified',
      risk_tier TEXT NOT NULL DEFAULT 'standard',
      legal_full_name TEXT,
      date_of_birth TEXT,
      nationality TEXT,
      tax_residency_country TEXT,
      id_document_type TEXT,
      id_number_last4 TEXT,
      occupation TEXT,
      source_of_wealth TEXT,
      expected_annual_volume TEXT,
      is_pep BOOLEAN NOT NULL DEFAULT FALSE,
      id_verified BOOLEAN NOT NULL DEFAULT FALSE,
      address_verified BOOLEAN NOT NULL DEFAULT FALSE,
      source_of_wealth_verified BOOLEAN NOT NULL DEFAULT FALSE,
      pep_sanctions_cleared BOOLEAN NOT NULL DEFAULT FALSE,
      reviewer_notes TEXT,
      client_message TEXT,
      reviewed_by_staff_name TEXT,
      submitted_at TIMESTAMPTZ,
      reviewed_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS client_kyc_documents (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      document_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL,
      sha256_digest TEXT NOT NULL,
      file_data_base64 TEXT NOT NULL,
      issuing_country TEXT,
      document_expiry_date TEXT,
      review_status TEXT NOT NULL DEFAULT 'pending',
      rejection_reason TEXT,
      reviewed_by_staff_name TEXT,
      reviewed_at TIMESTAMPTZ,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS client_kyc_documents_user_idx ON client_kyc_documents(user_id, uploaded_at DESC);
  `);
}

export async function getClientKycBundle(pool: Pool, userId: number): Promise<ClientKycBundle> {
  if (!hasDatabaseConfig) {
    const profile = memoryKycProfiles.get(userId) ?? blankKycProfile(userId);
    const docs = Array.from(memoryKycDocuments.values())
      .filter((d) => d.userId === userId)
      .sort((a, b) => b.id - a.id)
      .map(({ base64Data: _blob, ...meta }) => meta);
    return { profile, documents: docs };
  }

  const [profRes, docRes] = await Promise.all([
    pool.query(
      `SELECT user_id AS "userId", status, risk_tier AS "riskTier",
              legal_full_name AS "legalFullName", date_of_birth AS "dateOfBirth",
              nationality, tax_residency_country AS "taxResidencyCountry",
              id_document_type AS "idDocumentType", id_number_last4 AS "idNumberLast4",
              occupation, source_of_wealth AS "sourceOfWealth",
              expected_annual_volume AS "expectedAnnualVolume", is_pep AS "isPep",
              id_verified AS "idVerified", address_verified AS "addressVerified",
              source_of_wealth_verified AS "sourceOfWealthVerified",
              pep_sanctions_cleared AS "pepSanctionsCleared",
              reviewer_notes AS "reviewerNotes", client_message AS "clientMessage",
              reviewed_by_staff_name AS "reviewedByStaffName",
              submitted_at AS "submittedAt", reviewed_at AS "reviewedAt",
              expires_at AS "expiresAt", updated_at AS "updatedAt"
       FROM client_kyc_profiles WHERE user_id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT id, user_id AS "userId", document_type AS "documentType", file_name AS "fileName",
              mime_type AS "mimeType", file_size_bytes AS "fileSizeBytes", sha256_digest AS "sha256Digest",
              issuing_country AS "issuingCountry", document_expiry_date AS "documentExpiryDate",
              review_status AS "reviewStatus", rejection_reason AS "rejectionReason",
              reviewed_by_staff_name AS "reviewedByStaffName", reviewed_at AS "reviewedAt",
              uploaded_at AS "uploadedAt"
       FROM client_kyc_documents
       WHERE user_id = $1
       ORDER BY id DESC`,
      [userId],
    ),
  ]);

  return {
    profile: formatProfileRow(profRes.rows[0], userId),
    documents: docRes.rows.map(formatDocRow),
  };
}

export function registerKycRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireAuth: RequestHandler,
) {
  const staffLabel = (req: any) =>
    req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Configured Administrator";

  // ── Client Self-Hosted KYC Routes ───────────────────────────────────────────
  app.get("/api/kyc", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const userId = (req.user as User).id;
    try {
      const bundle = await getClientKycBundle(pool, userId);
      // Omit internal reviewer notes from client response
      res.json({
        profile: { ...bundle.profile, reviewerNotes: null },
        documents: bundle.documents,
      });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load KYC status" });
    }
  });

  app.put("/api/kyc/profile", requireAuth, async (req, res) => {
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canEditKyc) {
        return res.status(403).json({ message: "KYC submissions are currently locked by your administrator." });
      }
      const input = kycProfileSubmissionSchema.parse(req.body);
      const nextStatus: KycStatus = input.submitForReview ? "pending_review" : "unverified";

      if (!hasDatabaseConfig) {
        const current = memoryKycProfiles.get(user.id) ?? blankKycProfile(user.id);
        const now = new Date().toISOString();
        const updated: KycProfileRecord = {
          ...current,
          status: current.status === "verified" ? "pending_review" : nextStatus,
          legalFullName: input.legalFullName,
          dateOfBirth: input.dateOfBirth,
          nationality: input.nationality,
          taxResidencyCountry: input.taxResidencyCountry,
          idDocumentType: input.idDocumentType,
          idNumberLast4: input.idNumberLast4.toUpperCase(),
          occupation: input.occupation,
          sourceOfWealth: input.sourceOfWealth,
          expectedAnnualVolume: input.expectedAnnualVolume,
          isPep: input.isPep,
          submittedAt: input.submitForReview ? now : current.submittedAt,
          updatedAt: now,
        };
        memoryKycProfiles.set(user.id, updated);
        return res.json({ ok: true, profile: { ...updated, reviewerNotes: null } });
      }

      const { rows: [saved] } = await pool.query(
        `INSERT INTO client_kyc_profiles (
           user_id, status, legal_full_name, date_of_birth, nationality,
           tax_residency_country, id_document_type, id_number_last4,
           occupation, source_of_wealth, expected_annual_volume, is_pep,
           submitted_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
           CASE WHEN $13 THEN NOW() ELSE NULL END, NOW()
         )
         ON CONFLICT (user_id) DO UPDATE SET
           status = CASE WHEN $13 THEN 'pending_review' ELSE client_kyc_profiles.status END,
           legal_full_name = $3,
           date_of_birth = $4,
           nationality = $5,
           tax_residency_country = $6,
           id_document_type = $7,
           id_number_last4 = $8,
           occupation = $9,
           source_of_wealth = $10,
           expected_annual_volume = $11,
           is_pep = $12,
           submitted_at = CASE WHEN $13 THEN NOW() ELSE client_kyc_profiles.submitted_at END,
           updated_at = NOW()
         RETURNING user_id AS "userId", status, risk_tier AS "riskTier",
                   legal_full_name AS "legalFullName", date_of_birth AS "dateOfBirth",
                   nationality, tax_residency_country AS "taxResidencyCountry",
                   id_document_type AS "idDocumentType", id_number_last4 AS "idNumberLast4",
                   occupation, source_of_wealth AS "sourceOfWealth",
                   expected_annual_volume AS "expectedAnnualVolume", is_pep AS "isPep",
                   id_verified AS "idVerified", address_verified AS "addressVerified",
                   source_of_wealth_verified AS "sourceOfWealthVerified",
                   pep_sanctions_cleared AS "pepSanctionsCleared",
                   client_message AS "clientMessage",
                   reviewed_by_staff_name AS "reviewedByStaffName",
                   submitted_at AS "submittedAt", reviewed_at AS "reviewedAt",
                   expires_at AS "expiresAt", updated_at AS "updatedAt"`,
        [
          user.id,
          nextStatus,
          input.legalFullName,
          input.dateOfBirth,
          input.nationality,
          input.taxResidencyCountry,
          input.idDocumentType,
          input.idNumberLast4.toUpperCase(),
          input.occupation,
          input.sourceOfWealth,
          input.expectedAnnualVolume,
          input.isPep,
          input.submitForReview,
        ],
      );

      await audit(pool, user.id, "kyc_profile_submitted", {
        req,
        category: "kyc_profile",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { idDocumentType: input.idDocumentType, submitForReview: input.submitForReview },
      });

      if (input.submitForReview) {
        void sendTemplatedNotification(pool, user.id, "kyc_submitted", "Compliance review queued.", "Veritas KYC System");
      }

      return res.json({ ok: true, profile: { ...formatProfileRow(saved, user.id), reviewerNotes: null } });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid KYC profile fields" });
      }
      return res.status(500).json({ message: err?.message || "Failed to save KYC profile" });
    }
  });

  app.post("/api/kyc/documents", requireAuth, async (req, res) => {
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canUploadKycDocuments) {
        return res.status(403).json({ message: "KYC document uploads are currently locked by your administrator." });
      }
      const input = kycDocumentUploadSchema.parse(req.body);
      const rawBase64 = stripDataUrlPrefix(input.base64Data);
      const buffer = Buffer.from(rawBase64, "base64");

      if (buffer.length === 0 || buffer.length > MAX_KYC_DOCUMENT_BYTES) {
        return res.status(400).json({ message: "Document must be non-empty and no larger than 5 MB." });
      }
      if (!validateDocumentMagicBytes(buffer, input.mimeType)) {
        return res.status(400).json({ message: "File contents do not match the selected PDF/image format." });
      }

      const safeFileName = sanitizeFileName(input.fileName);
      const sha256Digest = createHash("sha256").update(buffer).digest("hex");

      if (!hasDatabaseConfig) {
        const now = new Date().toISOString();
        const created: MemoryStoredDoc = {
          id: memoryKycDocNextId++,
          userId: user.id,
          documentType: input.documentType,
          fileName: safeFileName,
          mimeType: input.mimeType,
          fileSizeBytes: buffer.length,
          sha256Digest,
          base64Data: buffer.toString("base64"),
          issuingCountry: input.issuingCountry || null,
          documentExpiryDate: input.documentExpiryDate || null,
          reviewStatus: "pending",
          rejectionReason: null,
          reviewedByStaffName: null,
          reviewedAt: null,
          uploadedAt: now,
        };
        memoryKycDocuments.set(created.id, created);
        const currentProf = memoryKycProfiles.get(user.id) ?? blankKycProfile(user.id);
        if (currentProf.status === "unverified" || currentProf.status === "action_required") {
          memoryKycProfiles.set(user.id, { ...currentProf, status: "pending_review", updatedAt: now });
        }
        const { base64Data: _blob, ...meta } = created;
        return res.status(201).json({ ok: true, document: meta });
      }

      const { rows: [doc] } = await pool.query(
        `INSERT INTO client_kyc_documents (
           user_id, document_type, file_name, mime_type, file_size_bytes,
           sha256_digest, file_data_base64, issuing_country, document_expiry_date
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, user_id AS "userId", document_type AS "documentType", file_name AS "fileName",
                   mime_type AS "mimeType", file_size_bytes AS "fileSizeBytes", sha256_digest AS "sha256Digest",
                   issuing_country AS "issuingCountry", document_expiry_date AS "documentExpiryDate",
                   review_status AS "reviewStatus", rejection_reason AS "rejectionReason",
                   reviewed_by_staff_name AS "reviewedByStaffName", reviewed_at AS "reviewedAt",
                   uploaded_at AS "uploadedAt"`,
        [
          user.id,
          input.documentType,
          safeFileName,
          input.mimeType,
          buffer.length,
          sha256Digest,
          buffer.toString("base64"),
          input.issuingCountry || null,
          input.documentExpiryDate || null,
        ],
      );

      await pool.query(
        `INSERT INTO client_kyc_profiles (user_id, status, submitted_at, updated_at)
         VALUES ($1, 'pending_review', NOW(), NOW())
         ON CONFLICT (user_id) DO UPDATE
           SET status = CASE WHEN client_kyc_profiles.status IN ('unverified', 'action_required', 'rejected', 'expired') THEN 'pending_review' ELSE client_kyc_profiles.status END,
               submitted_at = COALESCE(client_kyc_profiles.submitted_at, NOW()),
               updated_at = NOW()`,
        [user.id],
      );

      await audit(pool, user.id, "kyc_document_uploaded", {
        req,
        category: "kyc_profile",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { documentType: input.documentType, fileSizeBytes: buffer.length, sha256Prefix: sha256Digest.slice(0, 12) },
      });

      return res.status(201).json({ ok: true, document: formatDocRow(doc) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid KYC document upload" });
      }
      return res.status(500).json({ message: err?.message || "Failed to upload KYC document" });
    }
  });

  app.delete("/api/kyc/documents/:id", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid document ID" });
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canUploadKycDocuments) {
        return res.status(403).json({ message: "KYC document changes are currently locked by your administrator." });
      }
      if (!hasDatabaseConfig) {
        const doc = memoryKycDocuments.get(parsedId.data);
        if (!doc || doc.userId !== user.id) return res.status(404).json({ message: "Document not found" });
        if (doc.reviewStatus === "approved") {
          return res.status(403).json({ message: "Approved compliance documents cannot be deleted." });
        }
        memoryKycDocuments.delete(parsedId.data);
        return res.json({ ok: true });
      }
      const { rows: [existing] } = await pool.query(
        `SELECT id, user_id AS "userId", review_status AS "reviewStatus" FROM client_kyc_documents WHERE id = $1`,
        [parsedId.data],
      );
      if (!existing || Number(existing.userId) !== user.id) {
        return res.status(404).json({ message: "Document not found" });
      }
      if (existing.reviewStatus === "approved") {
        return res.status(403).json({ message: "Approved compliance documents cannot be deleted." });
      }
      await pool.query(`DELETE FROM client_kyc_documents WHERE id = $1 AND user_id = $2`, [parsedId.data, user.id]);
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to delete document" });
    }
  });

  app.get("/api/kyc/documents/:id/file", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid document ID" });
    const userId = (req.user as User).id;
    try {
      let fileRow: { fileName: string; mimeType: string; base64Data: string } | null = null;
      if (!hasDatabaseConfig) {
        const doc = memoryKycDocuments.get(parsedId.data);
        if (doc && doc.userId === userId) {
          fileRow = { fileName: doc.fileName, mimeType: doc.mimeType, base64Data: doc.base64Data };
        }
      } else {
        const { rows: [doc] } = await pool.query(
          `SELECT file_name AS "fileName", mime_type AS "mimeType", file_data_base64 AS "base64Data"
           FROM client_kyc_documents WHERE id = $1 AND user_id = $2`,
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
      res.setHeader("Content-Disposition", `inline; filename="${sanitizeFileName(fileRow.fileName)}"`);
      return res.send(buffer);
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to retrieve document" });
    }
  });

  // ── Admin KYC Compliance & Review Routes ────────────────────────────────────
  app.get("/api/admin/kyc", requireAdmin, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!hasDatabaseConfig) {
        const memUsers = getMemoryUsersForAdmin();
        const items: AdminKycQueueItem[] = memUsers.map((u) => {
          const prof = memoryKycProfiles.get(u.id) ?? blankKycProfile(u.id);
          const docs = Array.from(memoryKycDocuments.values()).filter((d) => d.userId === u.id);
          return {
            ...prof,
            userName: u.name,
            userEmail: u.email,
            userPhone: u.phoneNumber ?? null,
            userClientRef: u.clientRef ?? null,
            documentCount: docs.length,
            pendingDocumentCount: docs.filter((d) => d.reviewStatus === "pending").length,
            approvedDocumentCount: docs.filter((d) => d.reviewStatus === "approved").length,
          };
        });
        return res.json(items);
      }

      const { rows } = await pool.query(`
        SELECT u.id AS "userId",
               u.name AS "userName",
               u.email AS "userEmail",
               u.phone_number AS "userPhone",
               u.client_ref AS "userClientRef",
               COALESCE(k.status, 'unverified') AS status,
               COALESCE(k.risk_tier, 'standard') AS "riskTier",
               k.legal_full_name AS "legalFullName",
               k.date_of_birth AS "dateOfBirth",
               k.nationality,
               k.tax_residency_country AS "taxResidencyCountry",
               k.id_document_type AS "idDocumentType",
               k.id_number_last4 AS "idNumberLast4",
               k.occupation,
               k.source_of_wealth AS "sourceOfWealth",
               k.expected_annual_volume AS "expectedAnnualVolume",
               COALESCE(k.is_pep, FALSE) AS "isPep",
               COALESCE(k.id_verified, FALSE) AS "idVerified",
               COALESCE(k.address_verified, FALSE) AS "addressVerified",
               COALESCE(k.source_of_wealth_verified, FALSE) AS "sourceOfWealthVerified",
               COALESCE(k.pep_sanctions_cleared, FALSE) AS "pepSanctionsCleared",
               k.reviewer_notes AS "reviewerNotes",
               k.client_message AS "clientMessage",
               k.reviewed_by_staff_name AS "reviewedByStaffName",
               k.submitted_at AS "submittedAt",
               k.reviewed_at AS "reviewedAt",
               k.expires_at AS "expiresAt",
               k.updated_at AS "updatedAt",
               COUNT(d.id)::int AS "documentCount",
               COUNT(d.id) FILTER (WHERE d.review_status = 'pending')::int AS "pendingDocumentCount",
               COUNT(d.id) FILTER (WHERE d.review_status = 'approved')::int AS "approvedDocumentCount"
        FROM users u
        LEFT JOIN client_kyc_profiles k ON k.user_id = u.id
        LEFT JOIN client_kyc_documents d ON d.user_id = u.id
        GROUP BY u.id, k.user_id
        ORDER BY
          CASE COALESCE(k.status, 'unverified')
            WHEN 'pending_review' THEN 1
            WHEN 'action_required' THEN 2
            WHEN 'expired' THEN 3
            WHEN 'unverified' THEN 4
            WHEN 'rejected' THEN 5
            ELSE 6
          END,
          k.submitted_at DESC NULLS LAST,
          u.id DESC
      `);

      return res.json(
        rows.map((r: any) => ({
          ...formatProfileRow(r, Number(r.userId)),
          userName: r.userName,
          userEmail: r.userEmail,
          userPhone: r.userPhone ?? null,
          userClientRef: r.userClientRef ?? null,
          documentCount: Number(r.documentCount || 0),
          pendingDocumentCount: Number(r.pendingDocumentCount || 0),
          approvedDocumentCount: Number(r.approvedDocumentCount || 0),
        })),
      );
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load KYC queue" });
    }
  });

  app.get("/api/admin/users/:id/kyc", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client ID" });
    try {
      res.json(await getClientKycBundle(pool, parsedId.data));
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load client KYC record" });
    }
  });

  app.get("/api/admin/kyc/documents/:id/file", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid document ID" });
    try {
      let fileRow: { fileName: string; mimeType: string; base64Data: string } | null = null;
      if (!hasDatabaseConfig) {
        const doc = memoryKycDocuments.get(parsedId.data);
        if (doc) fileRow = { fileName: doc.fileName, mimeType: doc.mimeType, base64Data: doc.base64Data };
      } else {
        const { rows: [doc] } = await pool.query(
          `SELECT file_name AS "fileName", mime_type AS "mimeType", file_data_base64 AS "base64Data"
           FROM client_kyc_documents WHERE id = $1`,
          [parsedId.data],
        );
        if (doc) fileRow = doc;
      }
      if (!fileRow) return res.status(404).json({ message: "Document not found" });

      const buffer = Buffer.from(fileRow.base64Data, "base64");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.setHeader("Content-Type", fileRow.mimeType);
      res.setHeader("Content-Disposition", `inline; filename="${sanitizeFileName(fileRow.fileName)}"`);
      return res.send(buffer);
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load KYC document" });
    }
  });

  app.patch("/api/admin/kyc/documents/:id", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid document ID" });
    try {
      const input = adminKycDocumentReviewSchema.parse(req.body);
      const staff = staffLabel(req);
      if (!hasDatabaseConfig) {
        const doc = memoryKycDocuments.get(parsedId.data);
        if (!doc) return res.status(404).json({ message: "Document not found" });
        doc.reviewStatus = input.reviewStatus;
        doc.rejectionReason = input.rejectionReason ?? null;
        doc.reviewedByStaffName = staff;
        doc.reviewedAt = new Date().toISOString();
        const { base64Data: _blob, ...meta } = doc;
        return res.json({ ok: true, document: meta });
      }
      const { rows: [updated] } = await pool.query(
        `UPDATE client_kyc_documents
         SET review_status = $2,
             rejection_reason = $3,
             reviewed_by_staff_name = $4,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING id, user_id AS "userId", document_type AS "documentType", file_name AS "fileName",
                   mime_type AS "mimeType", file_size_bytes AS "fileSizeBytes", sha256_digest AS "sha256Digest",
                   issuing_country AS "issuingCountry", document_expiry_date AS "documentExpiryDate",
                   review_status AS "reviewStatus", rejection_reason AS "rejectionReason",
                   reviewed_by_staff_name AS "reviewedByStaffName", reviewed_at AS "reviewedAt",
                   uploaded_at AS "uploadedAt"`,
        [parsedId.data, input.reviewStatus, input.rejectionReason ?? null, staff],
      );
      if (!updated) return res.status(404).json({ message: "Document not found" });
      await audit(pool, Number(updated.userId), "admin_kyc_document_reviewed", {
        req,
        category: "kyc_profile",
        actorType: "admin",
        actorLabel: staff,
        metadata: { documentId: updated.id, documentType: updated.documentType, reviewStatus: input.reviewStatus },
      });
      return res.json({ ok: true, document: formatDocRow(updated) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid document review payload" });
      }
      return res.status(500).json({ message: err?.message || "Failed to review document" });
    }
  });

  app.post("/api/admin/users/:id/kyc/review", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid client ID" });
    const userId = parsedId.data;
    try {
      const input = adminKycReviewSchema.parse(req.body);
      const staff = staffLabel(req);
      let expiresAtDate: Date | null = null;
      if (input.expiresAt) {
        const d = new Date(input.expiresAt);
        if (Number.isNaN(d.getTime())) {
          return res.status(400).json({ message: "Invalid KYC expiration date." });
        }
        expiresAtDate = d;
      } else if (input.status === "verified") {
        expiresAtDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
      }

      if (!hasDatabaseConfig) {
        const existingUser = getMemoryUsersForAdmin().find((u) => u.id === userId);
        if (!existingUser) return res.status(404).json({ message: "Client not found" });
        const cur = memoryKycProfiles.get(userId) ?? blankKycProfile(userId);
        const now = new Date().toISOString();
        const updated: KycProfileRecord = {
          ...cur,
          status: input.status,
          riskTier: input.riskTier,
          idVerified: input.idVerified,
          addressVerified: input.addressVerified,
          sourceOfWealthVerified: input.sourceOfWealthVerified,
          pepSanctionsCleared: input.pepSanctionsCleared,
          reviewerNotes: input.reviewerNotes ?? cur.reviewerNotes,
          clientMessage: input.clientMessage ?? null,
          reviewedByStaffName: staff,
          reviewedAt: now,
          expiresAt: expiresAtDate ? expiresAtDate.toISOString() : cur.expiresAt,
          updatedAt: now,
        };
        memoryKycProfiles.set(userId, updated);
        if (input.notifyClient) {
          const tplKey =
            input.status === "verified"
              ? "kyc_verified"
              : input.status === "action_required"
                ? "kyc_action_required"
                : input.status === "rejected"
                  ? "kyc_rejected"
                  : input.status === "expired"
                    ? "kyc_expiring_soon"
                    : null;
          if (tplKey) {
            const detailText =
              input.clientMessage?.trim() ||
              (input.status === "verified" && expiresAtDate
                ? `Verification valid through ${expiresAtDate.toLocaleDateString()}.`
                : `Status set to ${input.status.replace(/_/g, " ")}.`);
            void sendTemplatedNotification(pool, userId, tplKey, detailText, staff);
          }
        }
        return res.json({ ok: true, profile: updated });
      }

      const [userRow] = await db.select({ id: users.id, clientRef: users.clientRef }).from(users).where(eq(users.id, userId));
      if (!userRow) return res.status(404).json({ message: "Client not found" });

      const { rows: [saved] } = await pool.query(
        `INSERT INTO client_kyc_profiles (
           user_id, status, risk_tier, id_verified, address_verified,
           source_of_wealth_verified, pep_sanctions_cleared,
           reviewer_notes, client_message, reviewed_by_staff_name,
           reviewed_at, expires_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11,NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           status = $2,
           risk_tier = $3,
           id_verified = $4,
           address_verified = $5,
           source_of_wealth_verified = $6,
           pep_sanctions_cleared = $7,
           reviewer_notes = $8,
           client_message = $9,
           reviewed_by_staff_name = $10,
           reviewed_at = NOW(),
           expires_at = COALESCE($11, client_kyc_profiles.expires_at),
           updated_at = NOW()
         RETURNING user_id AS "userId", status, risk_tier AS "riskTier",
                   legal_full_name AS "legalFullName", date_of_birth AS "dateOfBirth",
                   nationality, tax_residency_country AS "taxResidencyCountry",
                   id_document_type AS "idDocumentType", id_number_last4 AS "idNumberLast4",
                   occupation, source_of_wealth AS "sourceOfWealth",
                   expected_annual_volume AS "expectedAnnualVolume", is_pep AS "isPep",
                   id_verified AS "idVerified", address_verified AS "addressVerified",
                   source_of_wealth_verified AS "sourceOfWealthVerified",
                   pep_sanctions_cleared AS "pepSanctionsCleared",
                   reviewer_notes AS "reviewerNotes", client_message AS "clientMessage",
                   reviewed_by_staff_name AS "reviewedByStaffName",
                   submitted_at AS "submittedAt", reviewed_at AS "reviewedAt",
                   expires_at AS "expiresAt", updated_at AS "updatedAt"`,
        [
          userId,
          input.status,
          input.riskTier,
          input.idVerified,
          input.addressVerified,
          input.sourceOfWealthVerified,
          input.pepSanctionsCleared,
          input.reviewerNotes ?? null,
          input.clientMessage ?? null,
          staff,
          expiresAtDate,
        ],
      );

      await audit(pool, userId, "admin_kyc_reviewed", {
        req,
        category: "kyc_profile",
        severity: input.status === "rejected" ? "warning" : "info",
        actorType: "admin",
        actorLabel: staff,
        targetClientRef: userRow.clientRef ?? null,
        metadata: {
          status: input.status,
          riskTier: input.riskTier,
          idVerified: input.idVerified,
          addressVerified: input.addressVerified,
          sourceOfWealthVerified: input.sourceOfWealthVerified,
          pepSanctionsCleared: input.pepSanctionsCleared,
          expiresAt: expiresAtDate ? expiresAtDate.toISOString() : null,
        },
      });

      if (input.notifyClient) {
        const tplKey =
          input.status === "verified"
            ? "kyc_verified"
            : input.status === "action_required"
              ? "kyc_action_required"
              : input.status === "rejected"
                ? "kyc_rejected"
                : input.status === "expired"
                  ? "kyc_expiring_soon"
                  : null;
        if (tplKey) {
          const detailText =
            input.clientMessage?.trim() ||
            (input.status === "verified" && expiresAtDate
              ? `Verification valid through ${expiresAtDate.toLocaleDateString()}.`
              : `Status set to ${input.status.replace(/_/g, " ")}.`);
          void sendTemplatedNotification(pool, userId, tplKey, detailText, staff);
        }
      }

      return res.json({ ok: true, profile: formatProfileRow(saved, userId) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid KYC review payload" });
      }
      return res.status(500).json({ message: err?.message || "Failed to submit KYC review" });
    }
  });
}

import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { db, hasDatabaseConfig } from "./db";
import { users, type User } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import { validatePhoneForCountry, validateStrictEmail } from "@shared/banking-validation";
import { centsToMoney, moneyToCents } from "@shared/fees";
import { approvePayment } from "./funds-access";
import { getMemoryFallbackStores, getMemoryUsersForAdmin } from "./admin-controls";
import { verifyMemoryKycProfile } from "./kyc";
import { dispatchNotificationToClient, dispatchSecurityVerificationOtp } from "./notifications";
import { hashPassword, SecurityError } from "./security/crypto";
import {
  audit,
  consumeFactor,
  rateLimit,
  recordComplianceAudit,
  revokeSessions,
  withSecurity,
} from "./security/store";

export const GOVERNANCE_ACTION_TYPES = [
  "kyc_verify",
  "large_wire_approve",
  "unfreeze_client",
  "reset_client_2fa",
] as const;
export type GovernanceActionType = (typeof GOVERNANCE_ACTION_TYPES)[number];

export type GovernanceRequestRecord = {
  id: number;
  actionType: GovernanceActionType;
  targetUserId: number;
  targetEntityId: number | null;
  payload: Record<string, unknown>;
  reason: string;
  status: "pending" | "approved" | "rejected";
  createdByStaffId: number;
  createdByStaffName: string;
  reviewedByStaffId: number | null;
  reviewedByStaffName: string | null;
  rejectionReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
  userName?: string;
  userClientRef?: string | null;
};

type MemoryPasswordResetToken = {
  userId: number;
  tokenHash: string;
  expiresAt: number;
  consumedAt: number | null;
};

type MemoryContactOtp = {
  userId: number;
  channel: "email" | "sms";
  target: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
  verifiedAt: number | null;
};

const memoryResetTokens = new Map<string, MemoryPasswordResetToken>();
const memoryContactOtps = new Map<string, MemoryContactOtp>();
const memoryVerifiedContacts = new Map<string, { target: string; verifiedAt: string }>();
const memoryGovernanceRequests = new Map<number, GovernanceRequestRecord>();
let memoryGovernanceNextId = 1;

export function resetMemoryRecoveryAndGovernance() {
  memoryResetTokens.clear();
  memoryContactOtps.clear();
  memoryVerifiedContacts.clear();
  memoryGovernanceRequests.clear();
  memoryGovernanceNextId = 1;
}

export function issueMemoryResetTokenForTest(userId: number, rawToken: string, ttlMs = 30 * 60 * 1000) {
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  memoryResetTokens.set(tokenHash, {
    userId,
    tokenHash,
    expiresAt: Date.now() + ttlMs,
    consumedAt: null,
  });
}

export function issueMemoryContactOtpForTest(userId: number, channel: "email" | "sms", target: string, rawCode: string) {
  const codeHash = createHash("sha256").update(`${userId}:${channel}:${target}:${rawCode}`).digest("hex");
  memoryContactOtps.set(`${userId}:${channel}`, {
    userId,
    channel,
    target,
    codeHash,
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
    verifiedAt: null,
  });
}

export async function ensureGovernanceTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS contact_verification_otps (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      target TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      verified_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, channel)
    );

    CREATE TABLE IF NOT EXISTS admin_governance_requests (
      id SERIAL PRIMARY KEY,
      action_type TEXT NOT NULL,
      target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_entity_id INTEGER,
      payload_json TEXT NOT NULL DEFAULT '{}',
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_by_staff_id INTEGER NOT NULL,
      created_by_staff_name TEXT NOT NULL,
      reviewed_by_staff_id INTEGER,
      reviewed_by_staff_name TEXT,
      rejection_reason TEXT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS admin_governance_status_idx ON admin_governance_requests(status, created_at DESC);
  `);
}

function formatGovernanceRow(r: any): GovernanceRequestRecord {
  let payload: Record<string, unknown> = {};
  try {
    payload = r.payload_json ? JSON.parse(r.payload_json) : {};
  } catch {
    payload = {};
  }
  return {
    id: Number(r.id),
    actionType: r.actionType ?? r.action_type,
    targetUserId: Number(r.targetUserId ?? r.target_user_id),
    targetEntityId: r.targetEntityId != null ? Number(r.targetEntityId) : r.target_entity_id != null ? Number(r.target_entity_id) : null,
    payload,
    reason: r.reason,
    status: r.status,
    createdByStaffId: Number(r.createdByStaffId ?? r.created_by_staff_id),
    createdByStaffName: r.createdByStaffName ?? r.created_by_staff_name,
    reviewedByStaffId:
      r.reviewedByStaffId != null
        ? Number(r.reviewedByStaffId)
        : r.reviewed_by_staff_id != null
          ? Number(r.reviewed_by_staff_id)
          : null,
    reviewedByStaffName: r.reviewedByStaffName ?? r.reviewed_by_staff_name ?? null,
    rejectionReason: r.rejectionReason ?? r.rejection_reason ?? null,
    reviewedAt: r.reviewedAt || r.reviewed_at ? new Date(r.reviewedAt ?? r.reviewed_at).toISOString() : null,
    createdAt: new Date(r.createdAt ?? r.created_at).toISOString(),
    ...(r.userName !== undefined ? { userName: r.userName } : {}),
    ...(r.userClientRef !== undefined ? { userClientRef: r.userClientRef } : {}),
  };
}

export function registerRecoveryAndGovernanceRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireIdentifiedStaff: RequestHandler,
  requireAuth: RequestHandler,
) {
  const staffLabel = (req: any) =>
    req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Configured Administrator";

  // ── 1. Self-Service Password Reset ─────────────────────────────────────────
  app.post("/api/auth/forgot-password", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const genericOk = {
      ok: true,
      message: "If an eligible account matches that identifier, password reset instructions have been sent.",
    };
    try {
      const { identifier } = z
        .object({
          identifier: z.string().trim().min(3).max(254),
        })
        .strict()
        .parse(req.body);

      await rateLimit(`forgot-pass-ip:${req.ip}`, 25);
      await rateLimit(`forgot-pass-id:${identifier.toLowerCase()}`, 8);

      const cleanId = identifier.trim();
      const lowerId = cleanId.toLowerCase();
      let targetUser: any = null;

      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        targetUser = Array.from(stores.users.values()).find(
          (u) =>
            String(u.email || "").toLowerCase() === lowerId ||
            String(u.clientRef || "").toLowerCase() === lowerId,
        );
      } else {
        const { rows } = await pool.query(
          `SELECT * FROM users WHERE LOWER(email) = $1 OR LOWER(client_ref) = $1 LIMIT 1`,
          [lowerId],
        );
        targetUser = rows[0] ?? null;
      }

      if (!targetUser || targetUser.accountFrozen || targetUser.loginRestricted) {
        return res.json(genericOk);
      }

      const rawToken = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(rawToken).digest("hex");
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

      if (!hasDatabaseConfig) {
        memoryResetTokens.set(tokenHash, {
          userId: targetUser.id,
          tokenHash,
          expiresAt: expiresAt.getTime(),
          consumedAt: null,
        });
      } else {
        await pool.query(
          `INSERT INTO account_setup_tokens (user_id, token_hash, purpose, expires_at)
           VALUES ($1, $2, 'password_reset', $3)`,
          [targetUser.id, tokenHash, expiresAt],
        );
        await audit(pool, targetUser.id, "password_reset_requested", {
          req,
          category: "auth",
          actorType: "client",
          actorLabel: targetUser.client_ref || targetUser.clientRef || targetUser.name,
          targetClientRef: targetUser.client_ref || targetUser.clientRef || null,
        });
      }

      const baseUrl = (process.env.APP_URL || process.env.PUBLIC_APP_URL || "https://veritaswealth.local").replace(/\/$/, "");
      const resetLink = `${baseUrl}/auth?resetToken=${encodeURIComponent(rawToken)}`;

      void dispatchNotificationToClient(pool, {
        id: targetUser.id,
        name: targetUser.name,
        email: targetUser.email,
        phoneNumber: targetUser.phone_number ?? targetUser.phoneNumber ?? null,
        clientRef: targetUser.client_ref ?? targetUser.clientRef ?? null,
      }, {
        channels: ["email"],
        suppressInApp: true,
        category: "security",
        priority: "high",
        subject: "Veritas Wealth · Password Reset Request",
        body: `We received a request to reset your Veritas Wealth sign-in password.\n\nUse this single-use verification link within 30 minutes:\n${resetLink}\n\nReset code (for manual entry): ${rawToken}\n\nIf you did not request this reset, contact your Private Client Advisory Desk immediately.`,
        sentByStaffName: "Veritas Account Security",
      }).catch(() => {});

      return res.json(genericOk);
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Enter your email address or Client ID." });
      return res.json(genericOk);
    }
  });

  app.post("/api/auth/reset-password", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const input = z
        .object({
          token: z.string().trim().min(20).max(256),
          newPassword: z
            .string()
            .min(12, "Password must be at least 12 characters")
            .max(128, "Password must be no more than 128 characters")
            .regex(/[a-z]/, "Password must include a lowercase letter")
            .regex(/[A-Z]/, "Password must include an uppercase letter")
            .regex(/[0-9]/, "Password must include a number")
            .regex(/[^A-Za-z0-9]/, "Password must include a symbol"),
          code: z.string().trim().max(128).optional(),
        })
        .strict()
        .parse(req.body);

      await rateLimit(`reset-pass-ip:${req.ip}`, 20);
      const tokenHash = createHash("sha256").update(input.token).digest("hex");
      const newHash = await hashPassword(input.newPassword);

      if (!hasDatabaseConfig) {
        const record = memoryResetTokens.get(tokenHash);
        if (!record || record.consumedAt !== null || record.expiresAt <= Date.now()) {
          return res.status(400).json({ message: "This password reset link is invalid or has expired." });
        }
        await withSecurity(record.userId, async (dbClient, state) => {
          if (state.mfa_enabled) {
            await consumeFactor(dbClient, state, input.code || "");
          }
          await dbClient.query("UPDATE users SET password=$2 WHERE id=$1", [record.userId, newHash]);
          await dbClient.query(
            "UPDATE client_security SET version=version+1,pending_secret=NULL,pending_expires=NULL,pending_session=NULL WHERE user_id=$1",
            [record.userId],
          );
        });
        record.consumedAt = Date.now();
        return res.json({ ok: true, message: "Password updated. You may now sign in with your new password." });
      }

      const c = await pool.connect();
      let targetUserId = 0;
      try {
        await c.query("BEGIN");
        const { rows } = await c.query(
          `SELECT id, user_id
           FROM account_setup_tokens
           WHERE token_hash = $1 AND purpose = 'password_reset' AND consumed_at IS NULL AND expires_at > NOW()
           FOR UPDATE`,
          [tokenHash],
        );
        if (rows.length !== 1) {
          await c.query("ROLLBACK");
          return res.status(400).json({ message: "This password reset link is invalid, already used, or expired." });
        }
        targetUserId = Number(rows[0].user_id);

        await c.query(`INSERT INTO client_security(user_id) VALUES($1) ON CONFLICT DO NOTHING`, [targetUserId]);
        const { rows: [secState] } = await c.query(
          `SELECT * FROM client_security WHERE user_id = $1 FOR UPDATE`,
          [targetUserId],
        );
        if (secState.mfa_enabled) {
          await consumeFactor(c, secState, input.code || "");
        }

        await c.query(`UPDATE users SET password = $2 WHERE id = $1`, [targetUserId, newHash]);
        await c.query(
          `UPDATE client_security SET version = version + 1, pending_secret = NULL, pending_expires = NULL, pending_session = NULL WHERE user_id = $1`,
          [targetUserId],
        );
        await c.query(
          `UPDATE account_setup_tokens SET consumed_at = NOW() WHERE user_id = $1 AND purpose = 'password_reset' AND consumed_at IS NULL`,
          [targetUserId],
        );
        await revokeSessions(c, targetUserId);
        await audit(c, targetUserId, "password_reset_self_service", {
          req,
          category: "auth",
          actorType: "client",
        });
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }

      return res.json({ ok: true, message: "Password updated. Please sign in with your new password." });
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid reset request" });
      return res.status(500).json({ message: err?.message || "Failed to reset password" });
    }
  });

  // ── 2. Contact Channel OTP Verification ────────────────────────────────────
  app.get("/api/client/contact-details/verification-status", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        const emailRec = memoryVerifiedContacts.get(`${userId}:email`) ?? null;
        const smsRec = memoryVerifiedContacts.get(`${userId}:sms`) ?? null;
        return res.json({ emailVerified: emailRec, phoneVerified: smsRec });
      }
      const { rows } = await pool.query(
        `SELECT channel, target, verified_at AS "verifiedAt"
         FROM contact_verification_otps
         WHERE user_id = $1 AND verified_at IS NOT NULL`,
        [userId],
      );
      const emailRow = rows.find((r: any) => r.channel === "email");
      const smsRow = rows.find((r: any) => r.channel === "sms");
      return res.json({
        emailVerified: emailRow ? { target: emailRow.target, verifiedAt: new Date(emailRow.verifiedAt).toISOString() } : null,
        phoneVerified: smsRow ? { target: smsRow.target, verifiedAt: new Date(smsRow.verifiedAt).toISOString() } : null,
      });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load verification status" });
    }
  });

  app.post("/api/client/contact-details/send-verification", requireAuth, async (req, res) => {
    const user = req.user as User;
    try {
      const input = z
        .object({
          channel: z.enum(["email", "sms"]),
          target: z.string().trim().min(4).max(254),
        })
        .strict()
        .parse(req.body);

      let normalizedTarget = input.target.trim();
      if (input.channel === "email") {
        const check = validateStrictEmail(normalizedTarget);
        if (!check.valid) return res.status(400).json({ message: check.message });
        normalizedTarget = check.normalized;
      } else {
        const check = validatePhoneForCountry(normalizedTarget);
        if (!check.valid) return res.status(400).json({ message: check.message });
        normalizedTarget = check.normalized;
      }

      await rateLimit(`contact-otp-send:${user.id}:${input.channel}`, 8);
      const otp = String(randomInt(100000, 1000000));
      const codeHash = createHash("sha256")
        .update(`${user.id}:${input.channel}:${normalizedTarget}:${otp}`)
        .digest("hex");
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

      if (!hasDatabaseConfig) {
        memoryContactOtps.set(`${user.id}:${input.channel}`, {
          userId: user.id,
          channel: input.channel,
          target: normalizedTarget,
          codeHash,
          expiresAt: expiresAt.getTime(),
          attempts: 0,
          verifiedAt: null,
        });
      } else {
        await pool.query(
          `INSERT INTO contact_verification_otps (user_id, channel, target, code_hash, attempts, expires_at, verified_at, updated_at)
           VALUES ($1,$2,$3,$4,0,$5,NULL,NOW())
           ON CONFLICT (user_id, channel) DO UPDATE
             SET target = EXCLUDED.target,
                 code_hash = EXCLUDED.code_hash,
                 attempts = 0,
                 expires_at = EXCLUDED.expires_at,
                 verified_at = NULL,
                 updated_at = NOW()`,
          [user.id, input.channel, normalizedTarget, codeHash, expiresAt],
        );
      }

      const delivery = await dispatchSecurityVerificationOtp(
        pool,
        {
          id: user.id,
          name: user.name,
          email: input.channel === "email" ? normalizedTarget : user.email,
          phoneNumber: input.channel === "sms" ? normalizedTarget : user.phoneNumber,
          clientRef: user.clientRef,
        },
        input.channel,
        otp,
        `Confirm your ${input.channel === "email" ? "email address" : "mobile phone number"} (${normalizedTarget})`,
      );

      return res.json({
        ok: true,
        target: normalizedTarget,
        deliveryStatus: delivery.status,
        detail:
          delivery.status === "sent"
            ? `Verification code sent to ${normalizedTarget}.`
            : delivery.status === "not_configured"
              ? "Verification code generated (SMS/SMTP relay is not configured in this sandbox)."
              : delivery.detail,
      });
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid input" });
      return res.status(500).json({ message: err?.message || "Failed to send verification code" });
    }
  });

  app.post("/api/client/contact-details/confirm-verification", requireAuth, async (req, res) => {
    const user = req.user as User;
    try {
      const input = z
        .object({
          channel: z.enum(["email", "sms"]),
          target: z.string().trim().min(4).max(254),
          code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit verification code."),
        })
        .strict()
        .parse(req.body);

      let normalizedTarget = input.target.trim();
      if (input.channel === "email") {
        const check = validateStrictEmail(normalizedTarget);
        if (check.valid) normalizedTarget = check.normalized;
      } else {
        const check = validatePhoneForCountry(normalizedTarget);
        if (check.valid) normalizedTarget = check.normalized;
      }

      const suppliedHash = createHash("sha256")
        .update(`${user.id}:${input.channel}:${normalizedTarget}:${input.code}`)
        .digest("hex");

      if (!hasDatabaseConfig) {
        const rec = memoryContactOtps.get(`${user.id}:${input.channel}`);
        if (!rec || rec.expiresAt <= Date.now()) {
          return res.status(400).json({ message: "Verification code expired or not requested." });
        }
        if (rec.attempts >= 5) {
          return res.status(429).json({ message: "Too many incorrect attempts. Request a new code." });
        }
        rec.attempts += 1;
        if (rec.codeHash !== suppliedHash || rec.target !== normalizedTarget) {
          return res.status(400).json({ message: "Incorrect verification code." });
        }
        const nowIso = new Date().toISOString();
        rec.verifiedAt = Date.now();
        memoryVerifiedContacts.set(`${user.id}:${input.channel}`, { target: normalizedTarget, verifiedAt: nowIso });
        return res.json({ ok: true, verified: true, target: normalizedTarget, verifiedAt: nowIso });
      }

      const { rows: [rec] } = await pool.query(
        `SELECT * FROM contact_verification_otps WHERE user_id = $1 AND channel = $2`,
        [user.id, input.channel],
      );
      if (!rec || new Date(rec.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ message: "Verification code expired or not requested." });
      }
      if (Number(rec.attempts) >= 5) {
        return res.status(429).json({ message: "Too many incorrect attempts. Request a new code." });
      }
      await pool.query(
        `UPDATE contact_verification_otps SET attempts = attempts + 1 WHERE user_id = $1 AND channel = $2`,
        [user.id, input.channel],
      );
      if (rec.code_hash !== suppliedHash || rec.target !== normalizedTarget) {
        return res.status(400).json({ message: "Incorrect verification code." });
      }

      const { rows: [verifiedRow] } = await pool.query(
        `UPDATE contact_verification_otps
         SET verified_at = NOW(), updated_at = NOW()
         WHERE user_id = $1 AND channel = $2
         RETURNING verified_at AS "verifiedAt"`,
        [user.id, input.channel],
      );

      await audit(pool, user.id, "contact_channel_verified", {
        req,
        category: "kyc_profile",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { channel: input.channel, target: normalizedTarget },
      });

      return res.json({
        ok: true,
        verified: true,
        target: normalizedTarget,
        verifiedAt: new Date(verifiedRow.verifiedAt).toISOString(),
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid code" });
      return res.status(500).json({ message: err?.message || "Failed to verify code" });
    }
  });

  // ── 3. Dual-Admin Governance ("Maker-Checker") Queue ───────────────────────
  app.get("/api/admin/governance/requests", requireAdmin, async (_req, res) => {
    try {
      if (!hasDatabaseConfig) {
        const usersById = new Map(getMemoryUsersForAdmin().map((u) => [u.id, u]));
        return res.json(
          Array.from(memoryGovernanceRequests.values())
            .sort((a, b) => b.id - a.id)
            .map((r) => {
              const owner = usersById.get(r.targetUserId);
              return { ...r, userName: owner?.name || "Client", userClientRef: owner?.clientRef ?? null };
            }),
        );
      }
      const { rows } = await pool.query(`
        SELECT g.*, u.name AS "userName", u.client_ref AS "userClientRef"
        FROM admin_governance_requests g
        JOIN users u ON u.id = g.target_user_id
        ORDER BY CASE WHEN g.status = 'pending' THEN 0 ELSE 1 END, g.created_at DESC
      `);
      return res.json(rows.map(formatGovernanceRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load governance queue" });
    }
  });

  app.post("/api/admin/governance/requests", requireAdmin, requireIdentifiedStaff, async (req, res) => {
    try {
      const input = z
        .object({
          actionType: z.enum(GOVERNANCE_ACTION_TYPES),
          targetUserId: z.coerce.number().int().positive(),
          targetEntityId: z.coerce.number().int().positive().optional().nullable(),
          payload: z.record(z.unknown()).optional().default({}),
          reason: z.string().trim().min(5, "Provide a clear justification (at least 5 characters).").max(500),
        })
        .strict()
        .parse(req.body);

      const maker = req.adminStaff!;
      const makerLabel = staffLabel(req);

      if (!hasDatabaseConfig) {
        const target = getMemoryUsersForAdmin().find((u) => u.id === input.targetUserId);
        if (!target) return res.status(404).json({ message: "Target client not found" });
        const created: GovernanceRequestRecord = {
          id: memoryGovernanceNextId++,
          actionType: input.actionType,
          targetUserId: input.targetUserId,
          targetEntityId: input.targetEntityId ?? null,
          payload: input.payload,
          reason: input.reason,
          status: "pending",
          createdByStaffId: maker.id,
          createdByStaffName: makerLabel,
          reviewedByStaffId: null,
          reviewedByStaffName: null,
          rejectionReason: null,
          reviewedAt: null,
          createdAt: new Date().toISOString(),
          userName: target.name,
          userClientRef: target.clientRef ?? null,
        };
        memoryGovernanceRequests.set(created.id, created);
        return res.status(201).json({ ok: true, request: created });
      }

      const [targetUser] = await db.select().from(users).where(eq(users.id, input.targetUserId));
      if (!targetUser) return res.status(404).json({ message: "Target client not found" });

      const { rows: [saved] } = await pool.query(
        `INSERT INTO admin_governance_requests (
           action_type, target_user_id, target_entity_id, payload_json, reason, status,
           created_by_staff_id, created_by_staff_name
         ) VALUES ($1,$2,$3,$4,$5,'pending',$6,$7)
         RETURNING *`,
        [
          input.actionType,
          input.targetUserId,
          input.targetEntityId ?? null,
          JSON.stringify(input.payload),
          input.reason,
          maker.id,
          makerLabel,
        ],
      );

      await recordComplianceAudit({
        req,
        targetUserId: input.targetUserId,
        targetClientRef: targetUser.clientRef ?? null,
        category: "admin_action",
        action: "admin_governance_request_created",
        severity: "warning",
        actorType: "admin",
        actorId: String(maker.id),
        actorLabel: makerLabel,
        metadata: { requestId: saved.id, actionType: input.actionType, targetEntityId: input.targetEntityId ?? null },
      });

      return res.status(201).json({
        ok: true,
        request: {
          ...formatGovernanceRow(saved),
          userName: targetUser.name,
          userClientRef: targetUser.clientRef ?? null,
        },
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid request" });
      return res.status(500).json({ message: err?.message || "Failed to queue governance request" });
    }
  });

  app.post("/api/admin/governance/requests/:id/approve", requireAdmin, requireIdentifiedStaff, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid governance request ID" });

    const checker = req.adminStaff!;
    const checkerLabel = staffLabel(req);

    try {
      if (!hasDatabaseConfig) {
        const cur = memoryGovernanceRequests.get(parsedId.data);
        if (!cur) return res.status(404).json({ message: "Governance request not found" });
        if (cur.status !== "pending") return res.status(400).json({ message: "Request already reviewed" });
        if (cur.createdByStaffId === checker.id) {
          return res.status(403).json({
            message: "Self-approval is prohibited by dual-admin governance policy. A second administrator must approve this action.",
          });
        }

        const stores = getMemoryFallbackStores();
        const targetUser = stores.users.get(cur.targetUserId);
        if (!targetUser) return res.status(404).json({ message: "Target client not found" });

        if (cur.actionType === "kyc_verify") {
          verifyMemoryKycProfile(cur.targetUserId, checkerLabel);
        } else if (cur.actionType === "unfreeze_client") {
          stores.users.set(cur.targetUserId, { ...targetUser, accountFrozen: false, freezeReason: null, frozenAt: null });
        } else if (cur.actionType === "reset_client_2fa") {
          stores.users.set(cur.targetUserId, { ...targetUser, twoFactorEnabled: false });
          await withSecurity(cur.targetUserId, async (dbClient) => {
            await dbClient.query(
              "UPDATE client_security SET mfa_enabled=FALSE,secret=NULL,last_totp_step=-1,version=version+1,pending_secret=NULL,pending_expires=NULL,pending_session=NULL WHERE user_id=$1",
              [cur.targetUserId],
            );
          }).catch(() => {});
        } else if (cur.actionType === "large_wire_approve" && cur.targetEntityId) {
          const txn = stores.transactions.get(cur.targetEntityId);
          if (!txn || txn.status !== "pending") {
            return res.status(400).json({ message: "Referenced pending wire transaction was not found." });
          }
          const fromAcc = txn.fromAccountId ? stores.accounts.get(txn.fromAccountId) : null;
          if (!fromAcc) return res.status(400).json({ message: "Wire funding account not found" });
          const balCents = moneyToCents(String(fromAcc.balance ?? "0"));
          const amtCents = moneyToCents(String(txn.amount ?? "0"));
          if (balCents < amtCents) return res.status(400).json({ message: "Insufficient account cash balance for wire settlement." });
          stores.accounts.set(fromAcc.id, { ...fromAcc, balance: centsToMoney(balCents - amtCents) });
          stores.transactions.set(txn.id, { ...txn, status: "completed" });
        }

        const updated: GovernanceRequestRecord = {
          ...cur,
          status: "approved",
          reviewedByStaffId: checker.id,
          reviewedByStaffName: checkerLabel,
          reviewedAt: new Date().toISOString(),
        };
        memoryGovernanceRequests.set(cur.id, updated);
        return res.json({ ok: true, request: updated });
      }

      const { rows: [curRow] } = await pool.query(
        `SELECT * FROM admin_governance_requests WHERE id = $1`,
        [parsedId.data],
      );
      if (!curRow) return res.status(404).json({ message: "Governance request not found" });
      if (curRow.status !== "pending") return res.status(400).json({ message: "Request has already been reviewed." });
      if (Number(curRow.created_by_staff_id) === checker.id) {
        return res.status(403).json({
          message: "Self-approval is prohibited by dual-admin governance policy. A second administrator must approve this action.",
        });
      }

      const targetUserId = Number(curRow.target_user_id);
      const actionType = curRow.action_type as GovernanceActionType;

      if (actionType === "kyc_verify") {
        const exp = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
        await pool.query(
          `INSERT INTO client_kyc_profiles (
             user_id, status, id_verified, address_verified, source_of_wealth_verified, pep_sanctions_cleared,
             reviewed_by_staff_name, reviewed_at, expires_at, updated_at
           ) VALUES ($1,'verified',TRUE,TRUE,TRUE,TRUE,$2,NOW(),$3,NOW())
           ON CONFLICT (user_id) DO UPDATE SET
             status='verified', id_verified=TRUE, address_verified=TRUE,
             source_of_wealth_verified=TRUE, pep_sanctions_cleared=TRUE,
             reviewed_by_staff_name=$2, reviewed_at=NOW(), expires_at=COALESCE(client_kyc_profiles.expires_at, $3), updated_at=NOW()`,
          [targetUserId, checkerLabel, exp],
        );
      } else if (actionType === "unfreeze_client") {
        await pool.query(
          `UPDATE users SET account_frozen = FALSE, freeze_reason = NULL, frozen_at = NULL WHERE id = $1`,
          [targetUserId],
        );
      } else if (actionType === "reset_client_2fa") {
        await db.transaction(async (tx) => {
          await tx.execute(sql`UPDATE users SET two_factor_enabled = FALSE WHERE id = ${targetUserId}`);
          await tx.execute(
            sql`UPDATE client_security SET mfa_enabled=FALSE,secret=NULL,last_totp_step=-1,version=version+1,pending_secret=NULL,pending_expires=NULL,pending_session=NULL WHERE user_id=${targetUserId}`,
          );
        });
      } else if (actionType === "large_wire_approve" && curRow.target_entity_id) {
        await approvePayment(pool, Number(curRow.target_entity_id));
      }

      const { rows: [updated] } = await pool.query(
        `UPDATE admin_governance_requests
         SET status = 'approved', reviewed_by_staff_id = $2, reviewed_by_staff_name = $3, reviewed_at = NOW()
         WHERE id = $1 AND status = 'pending'
         RETURNING *`,
        [parsedId.data, checker.id, checkerLabel],
      );

      await recordComplianceAudit({
        req,
        targetUserId,
        category: "admin_action",
        action: "admin_governance_request_approved",
        severity: "warning",
        actorType: "admin",
        actorId: String(checker.id),
        actorLabel: checkerLabel,
        metadata: { requestId: parsedId.data, actionType, makerStaffId: curRow.created_by_staff_id },
      });

      return res.json({ ok: true, request: formatGovernanceRow(updated) });
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      return res.status(err?.status || 500).json({ message: err?.message || "Failed to approve governance request" });
    }
  });

  app.post("/api/admin/governance/requests/:id/reject", requireAdmin, requireIdentifiedStaff, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid governance request ID" });
    const checker = req.adminStaff!;
    const checkerLabel = staffLabel(req);
    try {
      const { rejectionReason } = z
        .object({
          rejectionReason: z.string().trim().max(500).optional().nullable(),
        })
        .strict()
        .parse(req.body ?? {});

      if (!hasDatabaseConfig) {
        const cur = memoryGovernanceRequests.get(parsedId.data);
        if (!cur) return res.status(404).json({ message: "Governance request not found" });
        if (cur.status !== "pending") return res.status(400).json({ message: "Request already reviewed" });
        const updated: GovernanceRequestRecord = {
          ...cur,
          status: "rejected",
          reviewedByStaffId: checker.id,
          reviewedByStaffName: checkerLabel,
          rejectionReason: rejectionReason || null,
          reviewedAt: new Date().toISOString(),
        };
        memoryGovernanceRequests.set(cur.id, updated);
        return res.json({ ok: true, request: updated });
      }

      const { rows: [updated] } = await pool.query(
        `UPDATE admin_governance_requests
         SET status = 'rejected', reviewed_by_staff_id = $2, reviewed_by_staff_name = $3, rejection_reason = $4, reviewed_at = NOW()
         WHERE id = $1 AND status = 'pending'
         RETURNING *`,
        [parsedId.data, checker.id, checkerLabel, rejectionReason || null],
      );
      if (!updated) return res.status(404).json({ message: "Pending governance request not found" });

      await recordComplianceAudit({
        req,
        targetUserId: Number(updated.target_user_id),
        category: "admin_action",
        action: "admin_governance_request_rejected",
        severity: "info",
        actorType: "admin",
        actorId: String(checker.id),
        actorLabel: checkerLabel,
        metadata: { requestId: parsedId.data, actionType: updated.action_type, rejectionReason: rejectionReason || null },
      });

      return res.json({ ok: true, request: formatGovernanceRow(updated) });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to reject governance request" });
    }
  });
}

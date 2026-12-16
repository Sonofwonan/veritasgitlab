import type { Express, RequestHandler } from "express";
import { z } from "zod";
import type { User } from "@shared/schema";
import {
  bankingPreferencesPath,
  bankingPreferencesSchema,
  contactDetailsPath,
  contactDetailsSchema,
  DEFAULT_BANKING_PREFERENCES,
  SUPPORTED_LANGUAGES,
} from "@shared/client-settings";
import { hasDatabaseConfig, pool } from "./db";
import { securityHandler, securityOrigin } from "./security/routes";
import { audit, consumeFactor, generateNumericOtp6, rateLimit, withSecurity } from "./security/store";
import { comparePasswords, digest, SecurityError } from "./security/crypto";
import { getEffectiveClientControls } from "./admin-controls";
import { dispatchSecurityVerificationOtp } from "./notifications";
import { validatePhoneForCountry } from "@shared/banking-validation";
import { queuePaperStatementForUser } from "./wealth-automation";

const pendingContactOtps = new Map<number, { hash: string; targetEmail: string; expiresAt: number }>();

export async function registerClientSettings(app: Express, authenticated: RequestHandler) {
  if (hasDatabaseConfig) {
    await pool.query(`CREATE TABLE IF NOT EXISTS client_contact_details (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      residential_address JSONB,
      mailing_address JSONB,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS client_banking_preferences (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      statement_delivery TEXT NOT NULL DEFAULT 'electronic',
      transaction_alerts BOOLEAN NOT NULL DEFAULT TRUE,
      login_alerts BOOLEAN NOT NULL DEFAULT TRUE,
      session_timeout_minutes INTEGER NOT NULL DEFAULT 25,
      preferred_language TEXT NOT NULL DEFAULT 'en',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`ALTER TABLE client_banking_preferences ADD COLUMN IF NOT EXISTS preferred_language TEXT NOT NULL DEFAULT 'en'`);
  }

  app.get(contactDetailsPath, authenticated, securityHandler(async (req, res) => {
    const { rows: [row] } = await pool.query(`SELECT u.email,u.phone_number,
      c.residential_address,c.mailing_address FROM users u
      LEFT JOIN client_contact_details c ON c.user_id=u.id WHERE u.id=$1`, [(req.user as User).id]);
    res.json({ email: row.email, phoneNumber: row.phone_number || "",
      residentialAddress: row.residential_address || null, mailingAddress: row.mailing_address || null });
  }));

  app.post("/api/client/contact-details/send-otp", authenticated, securityOrigin, securityHandler(async (req, res) => {
    const user = req.user as User;
    const { newEmail } = z.object({ newEmail: z.string().trim().email().max(254).optional() }).parse(req.body || {});
    await rateLimit(`contact-otp:${user.id}`, 8);
    const targetEmail = (newEmail || user.email || "").trim().toLowerCase();
    const otp = generateNumericOtp6();
    pendingContactOtps.set(user.id, {
      hash: digest(`contact-otp:${user.id}:${targetEmail}:${otp}`),
      targetEmail,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const delivered = await dispatchSecurityVerificationOtp(
      pool,
      { id: user.id, name: user.name, email: targetEmail, phoneNumber: user.phoneNumber ?? null },
      "email",
      otp,
      "Contact Details Change Confirmation",
    ).catch(() => null);
    res.json({
      ok: true,
      targetEmail,
      sent: delivered?.status === "sent",
      detail: delivered?.detail ?? "Verification code dispatched if SMTP is configured.",
    });
  }));

  app.patch(contactDetailsPath, authenticated, securityOrigin, securityHandler(async (req, res) => {
    const userId = (req.user as User).id;
    const controls = await getEffectiveClientControls(pool, userId);
    if (!controls.effective.canEditContactDetails) {
      throw new SecurityError(403, "Contact details updates are locked by your administrator.");
    }
    const rawBody = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const { currentPassword: rawPassword, code: rawCode, contactOtp: rawContactOtp, ...contactBody } = rawBody;
    const contactInput = contactDetailsSchema.parse(contactBody);
    const authInput = z
      .object({
        currentPassword: z.string().min(1, "Enter your current password.").max(128),
        code: z.string().trim().max(128).optional(),
        contactOtp: z.string().trim().max(16).optional(),
      })
      .strict()
      .parse({ currentPassword: rawPassword, code: rawCode, contactOtp: rawContactOtp });
    const input = { ...contactInput, ...authInput };
    if (input.contactOtp) {
      const pending = pendingContactOtps.get(userId);
      const targetEmail = input.email.trim().toLowerCase();
      if (!pending || pending.expiresAt <= Date.now()) {
        throw new SecurityError(400, "Your email confirmation code has expired. Request a new code.");
      }
      const expected = digest(`contact-otp:${userId}:${targetEmail}:${input.contactOtp.trim()}`);
      if (pending.targetEmail !== targetEmail || pending.hash !== expected) {
        throw new SecurityError(400, "Invalid email confirmation code.");
      }
      pendingContactOtps.delete(userId);
    }
    let normalizedPhone = input.phoneNumber.trim();
    if (normalizedPhone) {
      const countryHint = input.phoneCountry?.trim() || input.residentialAddress?.country?.trim() || "Canada";
      const phoneCheck = validatePhoneForCountry(normalizedPhone, countryHint);
      if (!phoneCheck.valid) {
        throw new SecurityError(400, phoneCheck.message);
      }
      normalizedPhone = phoneCheck.normalized;
    }
    await rateLimit(`contact-details:${userId}`);
    try {
      await withSecurity(userId, async (db, state, user) => {
        if (!await comparePasswords(input.currentPassword, user.password)) throw new SecurityError(400, "Your current password is incorrect.");
        if (state.mfa_enabled) await consumeFactor(db, state, input.code || "");
        await db.query("UPDATE users SET email=$2,phone_number=$3 WHERE id=$1", [userId, input.email, normalizedPhone]);
        await db.query(`INSERT INTO client_contact_details(user_id,residential_address,mailing_address)
          VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET residential_address=$2,mailing_address=$3,updated_at=NOW()`,
          [userId, input.residentialAddress, input.mailingAddress]);
        await audit(db, userId, "contact_details_updated", {
          req,
          category: "kyc_profile",
          actorType: "client",
          metadata: { emailUpdated: true, emailOtpVerified: Boolean(input.contactOtp), residentialCountry: input.residentialAddress?.country ?? null },
        });
      });
    } catch (error) {
      if ((error as {code?: string}).code === "23505") throw new SecurityError(409, "This email address is already in use.");
      throw error;
    }
    const { currentPassword: _password, code: _code, contactOtp: _otp, phoneCountry: _phoneCountry, ...details } = input;
    res.json({ ...details, phoneNumber: normalizedPhone });
  }));

  app.get(bankingPreferencesPath, authenticated, securityHandler(async (req, res) => {
    const userId = (req.user as User).id;
    const { rows: [row] } = await pool.query(
      `SELECT statement_delivery, transaction_alerts, login_alerts, session_timeout_minutes, preferred_language
       FROM client_banking_preferences WHERE user_id=$1`,
      [userId],
    );
    if (!row) {
      return void res.json(DEFAULT_BANKING_PREFERENCES);
    }
    res.json(bankingPreferencesSchema.parse({
      statementDelivery: row.statement_delivery,
      transactionAlerts: Boolean(row.transaction_alerts),
      loginAlerts: Boolean(row.login_alerts),
      sessionTimeoutMinutes: Number(row.session_timeout_minutes),
      preferredLanguage: SUPPORTED_LANGUAGES.includes(row.preferred_language) ? row.preferred_language : "en",
    }));
  }));

  app.patch(bankingPreferencesPath, authenticated, securityOrigin, securityHandler(async (req, res) => {
    const userId = (req.user as User).id;
    const controls = await getEffectiveClientControls(pool, userId);
    if (!controls.effective.canEditPreferences) {
      throw new SecurityError(403, "Banking preferences are locked by your administrator.");
    }
    const input = bankingPreferencesSchema.parse(req.body);
    if (controls.effective.lockSecurityPreferences) {
      const { rows: [cur] } = await pool.query(
        `SELECT statement_delivery, transaction_alerts, login_alerts, session_timeout_minutes
         FROM client_banking_preferences WHERE user_id=$1`,
        [userId],
      );
      const curAlerts = cur ? Boolean(cur.transaction_alerts) : DEFAULT_BANKING_PREFERENCES.transactionAlerts;
      const curLoginAlerts = cur ? Boolean(cur.login_alerts) : DEFAULT_BANKING_PREFERENCES.loginAlerts;
      const curTimeout = cur ? Number(cur.session_timeout_minutes) : DEFAULT_BANKING_PREFERENCES.sessionTimeoutMinutes;
      if (
        input.transactionAlerts !== curAlerts ||
        input.loginAlerts !== curLoginAlerts ||
        input.sessionTimeoutMinutes !== curTimeout
      ) {
        throw new SecurityError(403, "Security alert and session timeout preferences are locked by your administrator.");
      }
    }
    await withSecurity(userId, async (db) => {
      await db.query(
        `INSERT INTO client_banking_preferences(user_id, statement_delivery, transaction_alerts, login_alerts, session_timeout_minutes, preferred_language)
         VALUES($1, $2, $3, $4, $5, $6)
         ON CONFLICT(user_id) DO UPDATE SET
           statement_delivery=$2,
           transaction_alerts=$3,
           login_alerts=$4,
           session_timeout_minutes=$5,
           preferred_language=$6,
           updated_at=NOW()`,
        [userId, input.statementDelivery, input.transactionAlerts, input.loginAlerts, input.sessionTimeoutMinutes, input.preferredLanguage],
      );
      await audit(db, userId, "banking_preferences_updated", {
        req,
        category: "kyc_profile",
        actorType: "client",
        metadata: {
          statementDelivery: input.statementDelivery,
          transactionAlerts: input.transactionAlerts,
          loginAlerts: input.loginAlerts,
          sessionTimeoutMinutes: input.sessionTimeoutMinutes,
          preferredLanguage: input.preferredLanguage,
        },
      });
    });
    if (input.statementDelivery === "electronic_and_mail") {
      await queuePaperStatementForUser(pool, userId).catch(() => {});
    }
    res.json(input);
  }));
}

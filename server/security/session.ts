import type { Request } from "express";
import type { User } from "@shared/schema";
import { pool } from "../db";
import { cleanupIfUserSessionExpired } from "../session-cleanup";
import { markSessionRevoked, resolveEffective2faPolicy, upsertClientActiveSession } from "./store";

declare module "express-session" {
  interface SessionData {
    authVersion?: number;
    mfaVerified?: boolean;
    pendingMfa?: { userId: number; version: number; passwordStamp: string; expiresAt: number; attempts: number };
    pendingExtraVerification?: {
      userId: number;
      version: number;
      passwordStamp: string;
      expiresAt: number;
      attempts: number;
      mfaAlsoRequired: boolean;
    };
    lastActivity?: number;
  }
}

export function saveSession(req: Request) {
  return new Promise<void>((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
}
export async function destroySession(req: Request) {
  const sid = req.sessionID;
  await new Promise<void>((resolve, reject) => req.session.destroy(error => error ? reject(error) : resolve()));
  await markSessionRevoked(sid);
}
export function regenerateSession(req: Request) {
  return new Promise<void>((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
}
import { getClientBankingPreferences } from "../admin-controls";
import { dispatchNotificationToClient } from "../notifications";

export async function finishLogin(req: Request, user: User, version: number, mfaVerified: boolean) {
  await cleanupIfUserSessionExpired(pool, user.id).catch(() => {});
  await regenerateSession(req);
  await new Promise<void>((resolve, reject) => req.logIn(user, { session: true, keepSessionInfo: true }, error => error ? reject(error) : resolve()));
  delete req.session.pendingMfa;
  delete req.session.pendingExtraVerification;
  req.session.authVersion = version;
  req.session.mfaVerified = mfaVerified;
  req.session.lastActivity = Date.now();
  let sessionTtlHours: number | undefined;
  if (mfaVerified) {
    const policy = await resolveEffective2faPolicy(user.id).catch(() => null);
    sessionTtlHours = policy?.sessionTtlHours ?? 8;
    req.session.cookie.maxAge = Math.max(1, sessionTtlHours) * 60 * 60 * 1000;
  }
  await saveSession(req);
  await upsertClientActiveSession(req, user.id, mfaVerified, sessionTtlHours);

  // Automatic dispatch of loginAlerts when enabled in client banking preferences (non-blocking)
  void (async () => {
    try {
      const prefs = await getClientBankingPreferences(pool, user.id);
      if (prefs.loginAlerts && user.securityAlerts !== false) {
        const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 120) : "Web Browser";
        const forwarded = req.headers["x-forwarded-for"];
        const ip = (typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : req.ip) || "Unknown IP";
        await dispatchNotificationToClient(pool, {
          id: user.id,
          name: user.name,
          email: user.email,
          phoneNumber: user.phoneNumber ?? null,
          clientRef: null, // Never expose clientRef in client-facing alert
        }, {
          channels: ["in_app", "email"],
          category: "security",
          priority: "normal",
          templateKey: "security_alert",
          subject: "New Sign-In to Your Veritas Wealth Portal",
          body: `A new sign-in was completed on your portal (${mfaVerified ? "2FA verified" : "password verified"}) from IP ${ip} (${ua}) at ${new Date().toISOString()}. If this was not you, sign out other devices in Security Settings immediately.`,
          sentByStaffName: "Veritas Security",
        });
      }
    } catch {
      // Never block sign-in if login alert dispatch fails
    }
  })();
}

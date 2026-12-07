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
}

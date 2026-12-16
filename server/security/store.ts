import type { Request } from "express";
import type { PoolClient } from "pg";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { hasDatabaseConfig, pool } from "../db";
import type { User } from "@shared/schema";
import type {
  ClientExtraVerificationConfig,
  ClientSessionItem,
  ComplianceAuditItem,
  ComplianceAuditSummary,
  ExtraVerificationMethod,
  SecurityActorType,
  SecurityOutcome,
  SecuritySeverity,
} from "@shared/security";
import { decryptSecret, digest, normalizeTotpCodeCandidate, recoveryDigest, SecurityError, verifyTotp } from "./crypto";
import { extractRequestAuditContext, sanitizeAuditMetadata } from "./audit-context";

export type SecurityState = {
  user_id: number; version: number; mfa_enabled: boolean; secret: string | null;
  last_totp_step: string; pending_secret: string | null; pending_expires: Date | null;
  pending_session: string | null;
  mfa_challenge_ttl_minutes: number;
  mfa_setup_ttl_minutes: number;
  mfa_session_ttl_hours: number;
  mfa_challenge_ttl_override?: number | null;
  mfa_setup_ttl_override?: number | null;
  mfa_session_ttl_override?: number | null;
  mfa_totp_tolerance_override?: number | null;
};

export type GlobalMfaDefaults = {
  totpToleranceSeconds: number;
  challengeTtlMinutes: number;
  setupTtlMinutes: number;
  sessionTtlHours: number;
};

export type Effective2faPolicy = GlobalMfaDefaults & {
  usingPlatformDefaults: boolean;
  overrides: {
    challengeTtlMinutes: number | null;
    setupTtlMinutes: number | null;
    sessionTtlHours: number | null;
    totpToleranceSeconds: number | null;
  };
};

export type AuditOptions = {
  req?: Request | null;
  category?: string;
  outcome?: SecurityOutcome;
  severity?: SecuritySeverity;
  actorType?: SecurityActorType;
  actorId?: string | null;
  actorLabel?: string | null;
  targetClientRef?: string | null;
  metadata?: Record<string, unknown> | null;
  skipComplianceLog?: boolean;
};

export type ComplianceAuditInput = {
  req?: Request | null;
  category: string;
  action: string;
  outcome?: SecurityOutcome;
  severity?: SecuritySeverity;
  actorType: SecurityActorType;
  actorId?: string | null;
  actorLabel?: string | null;
  targetUserId?: number | null;
  targetClientRef?: string | null;
  metadata?: Record<string, unknown> | null;
};

type MemoryActiveSession = ClientSessionItem & {
  sessionDigest: string;
  userId: number;
  revokedAt: number | null;
};

const memoryComplianceLogs: ComplianceAuditItem[] = [];
let memoryComplianceNextId = 1;
const memoryActiveSessions = new Map<string, MemoryActiveSession>();
const memoryRevokedSessionDigests = new Map<string, number>();
const lastTouchBySession = new Map<string, number>();
const memorySecurityPolicies = new Map<number, {
  challengeTtlMinutes: number | null;
  setupTtlMinutes: number | null;
  sessionTtlHours: number | null;
  totpToleranceSeconds: number | null;
  pendingSetupExpiresAt: string | null;
}>();
const memorySecurityStates = new Map<number, SecurityState>();
const memoryRecoveryCodes = new Map<number, Array<{ id: number; digest: string; consumedAt: string | null }>>();
let memoryRecoveryNextId = 1;
const memoryRateLimits = new Map<string, { attempts: number; expiresAt: number }>();
const memorySecurityEvents: Array<{
  id: number;
  userId: number;
  event: string;
  category: string;
  outcome: SecurityOutcome;
  actorType: SecurityActorType;
  actorLabel: string | null;
  ipAddress: string | null;
  location: string | null;
  deviceSummary: string | null;
  browser: string | null;
  os: string | null;
  deviceType: string | null;
  sessionPrefix: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}> = [];
let memorySecurityEventNextId = 1;

export type MemorySecurityUserAdapter = {
  getUser: (userId: number) => Promise<Partial<User> | undefined> | Partial<User> | undefined;
  updateUser: (userId: number, patch: Partial<User>) => Promise<void> | void;
};

let memorySecurityUserAdapter: MemorySecurityUserAdapter | null = null;

export function registerMemorySecurityUserAdapter(adapter: MemorySecurityUserAdapter | null) {
  memorySecurityUserAdapter = adapter;
}

export function getMemoryRecoveryCodeCount(userId: number): number {
  const rows = memoryRecoveryCodes.get(userId) ?? [];
  return rows.filter((r) => r.consumedAt === null).length;
}

export function listMemoryClientSecurityEvents(userId: number, limit = 25) {
  return memorySecurityEvents
    .filter((e) => e.userId === userId && e.actorType === "client" && !e.event.startsWith("admin_"))
    .slice(0, limit);
}

export function resetMemorySecurityState() {
  memoryComplianceLogs.length = 0;
  memoryComplianceNextId = 1;
  memoryActiveSessions.clear();
  memoryRevokedSessionDigests.clear();
  lastTouchBySession.clear();
  memorySecurityPolicies.clear();
  memorySecurityStates.clear();
  memoryRecoveryCodes.clear();
  memoryRecoveryNextId = 1;
  memoryRateLimits.clear();
  memorySecurityEvents.length = 0;
  memorySecurityEventNextId = 1;
  memoryLoginVerifications.clear();
}

let globalMfaDefaultsCache: GlobalMfaDefaults = {
  totpToleranceSeconds: 60,
  challengeTtlMinutes: 5,
  setupTtlMinutes: 10,
  sessionTtlHours: 8,
};

export function syncGlobalMfaDefaults(next: Partial<GlobalMfaDefaults>) {
  globalMfaDefaultsCache = {
    totpToleranceSeconds: Math.min(300, Math.max(30, Math.floor(Number(next.totpToleranceSeconds ?? globalMfaDefaultsCache.totpToleranceSeconds) || 60))),
    challengeTtlMinutes: Math.min(1440, Math.max(1, Math.floor(Number(next.challengeTtlMinutes ?? globalMfaDefaultsCache.challengeTtlMinutes) || 5))),
    setupTtlMinutes: Math.min(10080, Math.max(2, Math.floor(Number(next.setupTtlMinutes ?? globalMfaDefaultsCache.setupTtlMinutes) || 10))),
    sessionTtlHours: Math.min(720, Math.max(1, Math.floor(Number(next.sessionTtlHours ?? globalMfaDefaultsCache.sessionTtlHours) || 8))),
  };
}

export async function getGlobalMfaDefaults(): Promise<GlobalMfaDefaults> {
  if (!hasDatabaseConfig) return { ...globalMfaDefaultsCache };
  try {
    const { rows } = await pool.query(`SELECT settings_json FROM platform_settings WHERE id = 1`);
    if (rows[0]?.settings_json) {
      const parsed = JSON.parse(rows[0].settings_json);
      syncGlobalMfaDefaults({
        totpToleranceSeconds: parsed?.twoFactorCodeToleranceSeconds,
        challengeTtlMinutes: parsed?.defaultMfaChallengeTtlMinutes,
        setupTtlMinutes: parsed?.defaultMfaSetupTtlMinutes,
        sessionTtlHours: parsed?.defaultMfaSessionTtlHours,
      });
    }
  } catch {
    // Ignore when platform_settings is not yet initialized; fall back to cached defaults.
  }
  return { ...globalMfaDefaultsCache };
}

const CLIENT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;

function inferCategoryFromEvent(event: string): string {
  if (/sign_in|login|logout|password_verified/i.test(event)) return "auth";
  if (/mfa|recovery/i.test(event)) return "mfa";
  if (/session/i.test(event)) return "session";
  if (/wire|transfer|deposit|payee|beneficiary|investment|trade/i.test(event)) return "money_movement";
  if (/card/i.test(event)) return "card_control";
  if (/contact|preference|profile|account_opening|application/i.test(event)) return "kyc_profile";
  if (/admin/i.test(event)) return "admin_action";
  return "security";
}

function inferSeverityFromEvent(event: string, outcome: SecurityOutcome): SecuritySeverity {
  if (outcome === "failed" || outcome === "denied") {
    return /admin|mfa|password/i.test(event) ? "critical" : "warning";
  }
  if (/disabled|revoked|deleted|frozen|reset|issued/i.test(event)) return "warning";
  return "info";
}

export async function initializeSecurity() {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS client_security (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 0,
      mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      secret TEXT,
      last_totp_step BIGINT NOT NULL DEFAULT -1,
      pending_secret TEXT,
      pending_expires TIMESTAMPTZ,
      pending_session TEXT,
      mfa_challenge_ttl_minutes INTEGER NOT NULL DEFAULT 5,
      mfa_setup_ttl_minutes INTEGER NOT NULL DEFAULT 10,
      mfa_session_ttl_hours INTEGER NOT NULL DEFAULT 8,
      CHECK (NOT mfa_enabled OR secret IS NOT NULL)
    );
    ALTER TABLE client_security ADD COLUMN IF NOT EXISTS mfa_challenge_ttl_minutes INTEGER NOT NULL DEFAULT 5;
    ALTER TABLE client_security ADD COLUMN IF NOT EXISTS mfa_setup_ttl_minutes INTEGER NOT NULL DEFAULT 10;
    ALTER TABLE client_security ADD COLUMN IF NOT EXISTS mfa_session_ttl_hours INTEGER NOT NULL DEFAULT 8;
    ALTER TABLE client_security ADD COLUMN IF NOT EXISTS mfa_challenge_ttl_override INTEGER;
    ALTER TABLE client_security ADD COLUMN IF NOT EXISTS mfa_setup_ttl_override INTEGER;
    ALTER TABLE client_security ADD COLUMN IF NOT EXISTS mfa_session_ttl_override INTEGER;
    ALTER TABLE client_security ADD COLUMN IF NOT EXISTS mfa_totp_tolerance_override INTEGER;
    CREATE TABLE IF NOT EXISTS client_security_recovery (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE,
      consumed_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS client_security_events (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'security';
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS outcome TEXT NOT NULL DEFAULT 'success';
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS actor_type TEXT NOT NULL DEFAULT 'client';
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS actor_label TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS ip_address TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS location TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS device_summary TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS os TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS browser TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS device_type TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS user_agent TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS session_prefix TEXT;
    ALTER TABLE client_security_events ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
    CREATE INDEX IF NOT EXISTS client_security_events_user_idx ON client_security_events(user_id, id DESC);

    CREATE TABLE IF NOT EXISTS client_active_sessions (
      session_digest TEXT PRIMARY KEY,
      session_prefix TEXT NOT NULL,
      session_sid TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ip_address TEXT,
      location TEXT,
      device_type TEXT NOT NULL DEFAULT 'Desktop',
      os TEXT NOT NULL DEFAULT 'Unknown OS',
      browser TEXT NOT NULL DEFAULT 'Unknown Browser',
      device_summary TEXT NOT NULL DEFAULT 'Unknown Client',
      user_agent TEXT,
      mfa_verified BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS client_active_sessions_user_idx ON client_active_sessions(user_id, last_seen_at DESC);

    CREATE TABLE IF NOT EXISTS compliance_audit_logs (
      id BIGSERIAL PRIMARY KEY,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      outcome TEXT NOT NULL DEFAULT 'success',
      severity TEXT NOT NULL DEFAULT 'info',
      actor_type TEXT NOT NULL,
      actor_id TEXT,
      actor_label TEXT,
      target_user_id INTEGER,
      target_client_ref TEXT,
      ip_address TEXT,
      location TEXT,
      device_summary TEXT,
      user_agent TEXT,
      request_method TEXT,
      request_path TEXT,
      session_prefix TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS compliance_audit_logs_created_idx ON compliance_audit_logs(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS compliance_audit_logs_category_idx ON compliance_audit_logs(category, created_at DESC);
    CREATE INDEX IF NOT EXISTS compliance_audit_logs_target_user_idx ON compliance_audit_logs(target_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS client_auth_limits (
      bucket TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS client_login_verifications (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      required BOOLEAN NOT NULL DEFAULT FALSE,
      notice_title TEXT NOT NULL DEFAULT 'Additional Security Verification Required',
      notice_message TEXT NOT NULL DEFAULT 'For your account protection, your private advisor requires an additional verification step before granting portal access.',
      allow_email_otp BOOLEAN NOT NULL DEFAULT TRUE,
      allow_sms_otp BOOLEAN NOT NULL DEFAULT TRUE,
      allow_authenticator BOOLEAN NOT NULL DEFAULT TRUE,
      allow_clearance_code BOOLEAN NOT NULL DEFAULT TRUE,
      clearance_code_hash TEXT,
      clearance_code_expires_at TIMESTAMPTZ,
      otp_hash TEXT,
      otp_channel TEXT,
      otp_expires_at TIMESTAMPTZ,
      otp_attempts INTEGER NOT NULL DEFAULT 0,
      updated_by_staff_name TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_cleared_at TIMESTAMPTZ,
      last_cleared_method TEXT
    );
    CREATE TABLE IF NOT EXISTS session (
      sid VARCHAR PRIMARY KEY, sess JSON NOT NULL, expire TIMESTAMP NOT NULL
    );
    CREATE INDEX IF NOT EXISTS client_session_expire ON session(expire);
  `);
}

export async function getSecurity(userId: number): Promise<SecurityState> {
  const mem = memorySecurityPolicies.get(userId);
  const memState = memorySecurityStates.get(userId);
  const globalDefaults = await getGlobalMfaDefaults();
  const defaults: SecurityState = {
    user_id: userId,
    version: memState?.version ?? 0,
    mfa_enabled: memState?.mfa_enabled ?? false,
    secret: memState?.secret ?? null,
    last_totp_step: memState?.last_totp_step ?? "-1",
    pending_secret: memState?.pending_secret ?? null,
    pending_expires:
      memState?.pending_expires ??
      (mem?.pendingSetupExpiresAt ? new Date(mem.pendingSetupExpiresAt) : null),
    pending_session: memState?.pending_session ?? null,
    mfa_challenge_ttl_minutes: mem?.challengeTtlMinutes ?? globalDefaults.challengeTtlMinutes,
    mfa_setup_ttl_minutes: mem?.setupTtlMinutes ?? globalDefaults.setupTtlMinutes,
    mfa_session_ttl_hours: mem?.sessionTtlHours ?? globalDefaults.sessionTtlHours,
    mfa_challenge_ttl_override: mem?.challengeTtlMinutes ?? null,
    mfa_setup_ttl_override: mem?.setupTtlMinutes ?? null,
    mfa_session_ttl_override: mem?.sessionTtlHours ?? null,
    mfa_totp_tolerance_override: mem?.totpToleranceSeconds ?? null,
  };
  if (!hasDatabaseConfig) {
    return defaults;
  }
  const result = await pool.query("SELECT * FROM client_security WHERE user_id=$1", [userId]);
  const row = result.rows[0];
  if (!row) return defaults;
  const challengeOverride = row.mfa_challenge_ttl_override != null ? Number(row.mfa_challenge_ttl_override) : null;
  const setupOverride = row.mfa_setup_ttl_override != null ? Number(row.mfa_setup_ttl_override) : null;
  const sessionOverride = row.mfa_session_ttl_override != null ? Number(row.mfa_session_ttl_override) : null;
  const totpOverride = row.mfa_totp_tolerance_override != null ? Number(row.mfa_totp_tolerance_override) : null;
  return {
    ...row,
    mfa_challenge_ttl_minutes: challengeOverride ?? globalDefaults.challengeTtlMinutes,
    mfa_setup_ttl_minutes: setupOverride ?? globalDefaults.setupTtlMinutes,
    mfa_session_ttl_hours: sessionOverride ?? globalDefaults.sessionTtlHours,
    mfa_challenge_ttl_override: challengeOverride,
    mfa_setup_ttl_override: setupOverride,
    mfa_session_ttl_override: sessionOverride,
    mfa_totp_tolerance_override: totpOverride,
  };
}

export async function resolveEffective2faPolicy(userId: number): Promise<Effective2faPolicy> {
  const [globalDefaults, state] = await Promise.all([getGlobalMfaDefaults(), getSecurity(userId)]);
  const overrides = {
    challengeTtlMinutes: state.mfa_challenge_ttl_override ?? null,
    setupTtlMinutes: state.mfa_setup_ttl_override ?? null,
    sessionTtlHours: state.mfa_session_ttl_override ?? null,
    totpToleranceSeconds: state.mfa_totp_tolerance_override ?? null,
  };
  const usingPlatformDefaults =
    overrides.challengeTtlMinutes === null &&
    overrides.setupTtlMinutes === null &&
    overrides.sessionTtlHours === null &&
    overrides.totpToleranceSeconds === null;
  return {
    challengeTtlMinutes: overrides.challengeTtlMinutes ?? globalDefaults.challengeTtlMinutes,
    setupTtlMinutes: overrides.setupTtlMinutes ?? globalDefaults.setupTtlMinutes,
    sessionTtlHours: overrides.sessionTtlHours ?? globalDefaults.sessionTtlHours,
    totpToleranceSeconds: overrides.totpToleranceSeconds ?? globalDefaults.totpToleranceSeconds,
    usingPlatformDefaults,
    overrides,
  };
}

export async function extendClient2faExpiration(
  userId: number,
  options: {
    challengeTtlMinutes?: number;
    setupTtlMinutes?: number;
    sessionTtlHours?: number;
    totpToleranceSeconds?: number | null;
    usePlatformDefaults?: boolean;
    extendPendingSetupMinutes?: number;
    extendPendingChallengeMinutes?: number;
  },
): Promise<{
  challengeTtlMinutes: number;
  setupTtlMinutes: number;
  sessionTtlHours: number;
  totpToleranceSeconds: number;
  usingPlatformDefaults: boolean;
  overrides: Effective2faPolicy["overrides"];
  pendingSetupExpiresAt: string | null;
  hasPendingSetup: boolean;
  extendedPendingChallenges: number;
  extendedActiveSessions: number;
}> {
  const globalDefaults = await getGlobalMfaDefaults();

  if (!hasDatabaseConfig) {
    const existing = memorySecurityPolicies.get(userId) ?? {
      challengeTtlMinutes: null,
      setupTtlMinutes: null,
      sessionTtlHours: null,
      totpToleranceSeconds: null,
      pendingSetupExpiresAt: null,
    };
    const nextOverrides = options.usePlatformDefaults
      ? {
          challengeTtlMinutes: null,
          setupTtlMinutes: null,
          sessionTtlHours: null,
          totpToleranceSeconds: null,
          pendingSetupExpiresAt: existing.pendingSetupExpiresAt,
        }
      : {
          challengeTtlMinutes: options.challengeTtlMinutes !== undefined ? options.challengeTtlMinutes : existing.challengeTtlMinutes,
          setupTtlMinutes: options.setupTtlMinutes !== undefined ? options.setupTtlMinutes : existing.setupTtlMinutes,
          sessionTtlHours: options.sessionTtlHours !== undefined ? options.sessionTtlHours : existing.sessionTtlHours,
          totpToleranceSeconds: options.totpToleranceSeconds !== undefined ? options.totpToleranceSeconds : existing.totpToleranceSeconds,
          pendingSetupExpiresAt: existing.pendingSetupExpiresAt,
        };
    if (options.extendPendingSetupMinutes && existing.pendingSetupExpiresAt) {
      const base = Math.max(Date.now(), new Date(existing.pendingSetupExpiresAt).getTime());
      nextOverrides.pendingSetupExpiresAt = new Date(base + options.extendPendingSetupMinutes * 60 * 1000).toISOString();
    }
    memorySecurityPolicies.set(userId, nextOverrides);
    const resolvedSessionHours = nextOverrides.sessionTtlHours ?? globalDefaults.sessionTtlHours;
    let extendedActiveSessions = 0;
    if (options.sessionTtlHours !== undefined || options.usePlatformDefaults) {
      const targetIso = new Date(Date.now() + resolvedSessionHours * 60 * 60 * 1000).toISOString();
      for (const sess of Array.from(memoryActiveSessions.values())) {
        if (sess.userId === userId && !sess.revokedAt && sess.mfaVerified) {
          sess.expiresAt = targetIso;
          extendedActiveSessions += 1;
        }
      }
    }
    return {
      challengeTtlMinutes: nextOverrides.challengeTtlMinutes ?? globalDefaults.challengeTtlMinutes,
      setupTtlMinutes: nextOverrides.setupTtlMinutes ?? globalDefaults.setupTtlMinutes,
      sessionTtlHours: resolvedSessionHours,
      totpToleranceSeconds: nextOverrides.totpToleranceSeconds ?? globalDefaults.totpToleranceSeconds,
      usingPlatformDefaults:
        nextOverrides.challengeTtlMinutes === null &&
        nextOverrides.setupTtlMinutes === null &&
        nextOverrides.sessionTtlHours === null &&
        nextOverrides.totpToleranceSeconds === null,
      overrides: {
        challengeTtlMinutes: nextOverrides.challengeTtlMinutes,
        setupTtlMinutes: nextOverrides.setupTtlMinutes,
        sessionTtlHours: nextOverrides.sessionTtlHours,
        totpToleranceSeconds: nextOverrides.totpToleranceSeconds,
      },
      pendingSetupExpiresAt: nextOverrides.pendingSetupExpiresAt,
      hasPendingSetup: Boolean(nextOverrides.pendingSetupExpiresAt),
      extendedPendingChallenges: 0,
      extendedActiveSessions,
    };
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO client_security(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
    const { rows: [current] } = await client.query(
      "SELECT * FROM client_security WHERE user_id=$1 FOR UPDATE",
      [userId],
    );

    const nextChallengeOverride = options.usePlatformDefaults
      ? null
      : options.challengeTtlMinutes !== undefined
        ? options.challengeTtlMinutes
        : (current.mfa_challenge_ttl_override != null ? Number(current.mfa_challenge_ttl_override) : null);
    const nextSetupOverride = options.usePlatformDefaults
      ? null
      : options.setupTtlMinutes !== undefined
        ? options.setupTtlMinutes
        : (current.mfa_setup_ttl_override != null ? Number(current.mfa_setup_ttl_override) : null);
    const nextSessionOverride = options.usePlatformDefaults
      ? null
      : options.sessionTtlHours !== undefined
        ? options.sessionTtlHours
        : (current.mfa_session_ttl_override != null ? Number(current.mfa_session_ttl_override) : null);
    const nextTotpOverride = options.usePlatformDefaults
      ? null
      : options.totpToleranceSeconds !== undefined
        ? options.totpToleranceSeconds
        : (current.mfa_totp_tolerance_override != null ? Number(current.mfa_totp_tolerance_override) : null);

    const challengeTtlMinutes = nextChallengeOverride ?? globalDefaults.challengeTtlMinutes;
    const setupTtlMinutes = nextSetupOverride ?? globalDefaults.setupTtlMinutes;
    const sessionTtlHours = nextSessionOverride ?? globalDefaults.sessionTtlHours;
    const totpToleranceSeconds = nextTotpOverride ?? globalDefaults.totpToleranceSeconds;

    let nextPendingExpires: Date | null = current.pending_expires ? new Date(current.pending_expires) : null;
    if (options.extendPendingSetupMinutes && current.pending_secret) {
      const baseMs = Math.max(Date.now(), nextPendingExpires ? nextPendingExpires.getTime() : Date.now());
      nextPendingExpires = new Date(baseMs + options.extendPendingSetupMinutes * 60 * 1000);
    }

    await client.query(
      `UPDATE client_security
       SET mfa_challenge_ttl_minutes = $2,
           mfa_setup_ttl_minutes = $3,
           mfa_session_ttl_hours = $4,
           mfa_challenge_ttl_override = $5,
           mfa_setup_ttl_override = $6,
           mfa_session_ttl_override = $7,
           mfa_totp_tolerance_override = $8,
           pending_expires = $9
       WHERE user_id = $1`,
      [
        userId,
        challengeTtlMinutes,
        setupTtlMinutes,
        sessionTtlHours,
        nextChallengeOverride,
        nextSetupOverride,
        nextSessionOverride,
        nextTotpOverride,
        nextPendingExpires,
      ],
    );

    let extendedPendingChallenges = 0;
    const addChallengeMinutes = options.extendPendingChallengeMinutes ?? options.challengeTtlMinutes;
    if (addChallengeMinutes) {
      const targetExpiresMs = Date.now() + addChallengeMinutes * 60 * 1000;
      const targetExpireDate = new Date(Math.max(targetExpiresMs, Date.now() + 60 * 60 * 1000));
      const { rowCount } = await client.query(
        `UPDATE session
         SET sess = jsonb_set(
               sess::jsonb,
               '{pendingMfa,expiresAt}',
               to_jsonb(
                 GREATEST(
                   COALESCE((sess::jsonb->'pendingMfa'->>'expiresAt')::bigint, 0),
                   $2::bigint
                 )
               )
             )::json,
             expire = GREATEST(expire, $3::timestamp)
         WHERE sess::jsonb->'pendingMfa'->>'userId' = $1`,
        [String(userId), targetExpiresMs, targetExpireDate],
      ).catch(() => ({ rowCount: 0 }));
      extendedPendingChallenges = Number(rowCount || 0);
    }

    let extendedActiveSessions = 0;
    if (options.sessionTtlHours !== undefined) {
      const targetExpire = new Date(Date.now() + sessionTtlHours * 60 * 60 * 1000);
      const { rowCount } = await client.query(
        `UPDATE client_active_sessions
         SET expires_at = GREATEST(expires_at, $2)
         WHERE user_id = $1 AND revoked_at IS NULL AND mfa_verified = TRUE`,
        [userId, targetExpire],
      ).catch(() => ({ rowCount: 0 }));
      extendedActiveSessions = Number(rowCount || 0);

      await client.query(
        `UPDATE session
         SET expire = GREATEST(expire, $2::timestamp)
         WHERE sess::jsonb->'passport'->>'user' = $1`,
        [String(userId), targetExpire],
      ).catch(() => {});
    }

    await client.query("COMMIT");
    return {
      challengeTtlMinutes,
      setupTtlMinutes,
      sessionTtlHours,
      totpToleranceSeconds,
      usingPlatformDefaults:
        nextChallengeOverride === null &&
        nextSetupOverride === null &&
        nextSessionOverride === null &&
        nextTotpOverride === null,
      overrides: {
        challengeTtlMinutes: nextChallengeOverride,
        setupTtlMinutes: nextSetupOverride,
        sessionTtlHours: nextSessionOverride,
        totpToleranceSeconds: nextTotpOverride,
      },
      pendingSetupExpiresAt: nextPendingExpires ? nextPendingExpires.toISOString() : null,
      hasPendingSetup: Boolean(current.pending_secret),
      extendedPendingChallenges,
      extendedActiveSessions,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

let memoryKycStatusResolver: ((userId: number) => KycStatus) | null = null;

export type KycStatusResolver = (userId: number) => "unverified" | "pending_review" | "action_required" | "verified" | "rejected" | "expired";
type KycStatus = ReturnType<KycStatusResolver>;

export function registerMemoryKycStatusResolver(resolver: KycStatusResolver) {
  memoryKycStatusResolver = resolver;
}

async function resolveUserKycStatus(userId: number): Promise<KycStatus> {
  if (!hasDatabaseConfig) {
    return memoryKycStatusResolver ? memoryKycStatusResolver(userId) : "unverified";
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

export async function safeUser(user: User) {
  const { password: _password, clientRef: _clientRef, ...publicUser } = user;
  const [state, kycStatus] = await Promise.all([
    getSecurity(user.id),
    resolveUserKycStatus(user.id),
  ]);
  return { ...publicUser, twoFactorEnabled: state.mfa_enabled, kycStatus };
}

export async function withSecurity<T>(userId: number, action: (db: PoolClient, state: SecurityState, user: User) => Promise<T>) {
  if (!hasDatabaseConfig) {
    const rawUser = memorySecurityUserAdapter ? await memorySecurityUserAdapter.getUser(userId) : undefined;
    if (!rawUser || (rawUser as any).accountFrozen || (rawUser as any).loginRestricted) {
      throw new SecurityError(403, "Account access is restricted. Please contact your advisor.");
    }
    const baseState = await getSecurity(userId);
    const workingState: SecurityState = {
      ...baseState,
      pending_expires: baseState.pending_expires ? new Date(baseState.pending_expires) : null,
    };
    const workingCodes = (memoryRecoveryCodes.get(userId) ?? []).map((r) => ({ ...r }));
    const userPatch: Partial<User> = {};
    const workingUser = { ...rawUser, id: userId, password: String(rawUser.password || "") } as User;

    const memoryDb = {
      query: async (sqlText: string, params: any[] = []) => {
        const sql = sqlText.replace(/\s+/g, " ").trim();
        if (/^UPDATE users SET password=\$2 WHERE id=\$1/i.test(sql)) {
          userPatch.password = String(params[1]);
          workingUser.password = String(params[1]);
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE users SET two_factor_enabled=(TRUE|FALSE) WHERE id=\$1/i.test(sql)) {
          const enabled = /two_factor_enabled=TRUE/i.test(sql);
          userPatch.twoFactorEnabled = enabled;
          (workingUser as any).twoFactorEnabled = enabled;
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE client_security SET last_totp_step=\$2 WHERE user_id=\$1/i.test(sql)) {
          workingState.last_totp_step = String(params[1]);
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE client_security SET pending_secret=\$2,pending_expires=\$3,pending_session=\$4 WHERE user_id=\$1/i.test(sql)) {
          workingState.pending_secret = params[1] ?? null;
          workingState.pending_expires = params[2] ? new Date(params[2]) : null;
          workingState.pending_session = params[3] ?? null;
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE client_security SET mfa_enabled=TRUE,secret=pending_secret,last_totp_step=\$2,version=version\+1,pending_secret=NULL,pending_expires=NULL,pending_session=NULL WHERE user_id=\$1/i.test(sql)) {
          workingState.mfa_enabled = true;
          workingState.secret = workingState.pending_secret;
          workingState.last_totp_step = String(params[1]);
          workingState.version += 1;
          workingState.pending_secret = null;
          workingState.pending_expires = null;
          workingState.pending_session = null;
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE client_security SET mfa_enabled=FALSE,secret=NULL,last_totp_step=-1,version=version\+1,pending_secret=NULL,pending_expires=NULL,pending_session=NULL WHERE user_id=\$1/i.test(sql)) {
          workingState.mfa_enabled = false;
          workingState.secret = null;
          workingState.last_totp_step = "-1";
          workingState.version += 1;
          workingState.pending_secret = null;
          workingState.pending_expires = null;
          workingState.pending_session = null;
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE client_security SET version=version\+1,pending_secret=NULL,pending_expires=NULL,pending_session=NULL WHERE user_id=\$1/i.test(sql)) {
          workingState.version += 1;
          workingState.pending_secret = null;
          workingState.pending_expires = null;
          workingState.pending_session = null;
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE client_security SET version=version\+1 WHERE user_id=\$1/i.test(sql)) {
          workingState.version += 1;
          return { rows: [], rowCount: 1 };
        }
        if (/^DELETE FROM client_security_recovery WHERE user_id=\$1/i.test(sql)) {
          workingCodes.length = 0;
          return { rows: [], rowCount: 0 };
        }
        if (/^INSERT INTO client_security_recovery\(user_id,digest\) VALUES\(\$1,\$2\)/i.test(sql)) {
          workingCodes.push({ id: memoryRecoveryNextId++, digest: String(params[1]), consumedAt: null });
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE client_security_recovery SET consumed_at=NOW\(\) WHERE user_id=\$1 AND digest=\$2 AND consumed_at IS NULL RETURNING id/i.test(sql)) {
          const match = workingCodes.find((r) => r.digest === String(params[1]) && r.consumedAt === null);
          if (!match) return { rows: [], rowCount: 0 };
          match.consumedAt = new Date().toISOString();
          return { rows: [{ id: match.id }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    } as unknown as PoolClient;

    const result = await action(memoryDb, workingState, workingUser);
    memorySecurityStates.set(userId, workingState);
    memoryRecoveryCodes.set(userId, workingCodes);
    if (Object.keys(userPatch).length > 0 && memorySecurityUserAdapter) {
      await memorySecurityUserAdapter.updateUser(userId, userPatch);
    }
    return result;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO client_security(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
    const { rows: [state] } = await client.query("SELECT * FROM client_security WHERE user_id=$1 FOR UPDATE", [userId]);
    // Consistent lock order protects credential changes and one-time code consumption.
    const { rows: [raw] } = await client.query("SELECT password, account_frozen, login_restricted FROM users WHERE id=$1 FOR UPDATE", [userId]);
    if (!raw || raw.account_frozen || raw.login_restricted) throw new SecurityError(403, "Account access is restricted. Please contact your advisor.");
    const user = { id: userId, password: raw.password } as User;
    const result = await action(client, state, user);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

// Persistent, atomic limits also apply across workers and server restarts.
export async function rateLimit(bucket: string, max = 12) {
  if (!hasDatabaseConfig) {
    const key = digest(bucket);
    const now = Date.now();
    const existing = memoryRateLimits.get(key);
    const nextAttempts = !existing || existing.expiresAt <= now ? 1 : existing.attempts + 1;
    const nextExpiresAt = !existing || existing.expiresAt <= now ? now + 15 * 60 * 1000 : existing.expiresAt;
    memoryRateLimits.set(key, { attempts: nextAttempts, expiresAt: nextExpiresAt });
    if (nextAttempts > max) {
      throw new SecurityError(429, "Too many attempts. Please try again in 15 minutes.");
    }
    if (memoryRateLimits.size > 2000) {
      for (const [k, v] of memoryRateLimits.entries()) {
        if (v.expiresAt <= now) memoryRateLimits.delete(k);
      }
    }
    return;
  }
  const { rows: [row] } = await pool.query(`
    INSERT INTO client_auth_limits(bucket,attempts,expires_at) VALUES($1,1,NOW()+INTERVAL '15 minutes')
    ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN client_auth_limits.expires_at<=NOW() THEN 1 ELSE client_auth_limits.attempts+1 END,
      expires_at=CASE WHEN client_auth_limits.expires_at<=NOW() THEN NOW()+INTERVAL '15 minutes' ELSE client_auth_limits.expires_at END
    RETURNING attempts`, [digest(bucket)]);
  if (row.attempts > max) throw new SecurityError(429, "Too many attempts. Please try again in 15 minutes.");
  // Expired buckets contain no identity data and need not accumulate indefinitely.
  await pool.query("DELETE FROM client_auth_limits WHERE expires_at < NOW()-INTERVAL '1 day'");
}

export async function consumeFactor(
  db: PoolClient,
  state: SecurityState,
  code: string,
  toleranceSeconds?: number,
) {
  if (!state.mfa_enabled || !state.secret) throw new SecurityError(409, "Two-factor authentication is not set up.");
  const normalizedCode = normalizeTotpCodeCandidate(code);
  if (/^\d{6}$/.test(normalizedCode)) {
    const effectiveTolerance = toleranceSeconds ?? (await resolveEffective2faPolicy(state.user_id)).totpToleranceSeconds;
    const step = await verifyTotp(
      decryptSecret(state.secret, state.user_id),
      normalizedCode,
      Number(state.last_totp_step),
      Math.floor(Date.now() / 1000),
      effectiveTolerance,
    );
    if (step === null) throw new SecurityError(400, "Enter a new code from your authenticator app.");
    await db.query("UPDATE client_security SET last_totp_step=$2 WHERE user_id=$1", [state.user_id, step]);
  } else {
    if (!/^[a-f0-9]{20}$/i.test(normalizedCode.replace(/-/g, ""))) throw new SecurityError(400, "Enter a valid security or recovery code.");
    const result = await db.query(
      "UPDATE client_security_recovery SET consumed_at=NOW() WHERE user_id=$1 AND digest=$2 AND consumed_at IS NULL RETURNING id",
      [state.user_id, recoveryDigest(state.user_id, normalizedCode)],
    );
    if (result.rowCount !== 1) throw new SecurityError(400, "This recovery code is invalid or has already been used.");
  }
}

export async function upsertClientActiveSession(req: Request, userId: number, mfaVerified: boolean, sessionTtlHours?: number) {
  if (!req.sessionID) return;
  const ctx = extractRequestAuditContext(req);
  const sessionDigest = digest(req.sessionID);
  const sessionPrefix = sessionDigest.slice(0, 12);
  let ttlMs = CLIENT_SESSION_TTL_MS;
  if (mfaVerified) {
    const hours = sessionTtlHours ?? (await getSecurity(userId)).mfa_session_ttl_hours ?? 8;
    ttlMs = Math.max(1, hours) * 60 * 60 * 1000;
  }
  const expiresAt = new Date(Date.now() + ttlMs);

  memoryRevokedSessionDigests.delete(sessionDigest);
  lastTouchBySession.set(sessionDigest, Date.now());

  if (!hasDatabaseConfig) {
    const nowIso = new Date().toISOString();
    memoryActiveSessions.set(sessionDigest, {
      sessionDigest,
      sessionPrefix,
      userId,
      deviceSummary: ctx.deviceSummary,
      deviceType: ctx.deviceType,
      os: ctx.os,
      browser: ctx.browser,
      ipAddress: ctx.ipAddress,
      location: ctx.location,
      mfaVerified,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      expiresAt: expiresAt.toISOString(),
      revokedAt: null,
    });
    return;
  }

  await pool.query(
    `INSERT INTO client_active_sessions (
       session_digest, session_prefix, session_sid, user_id,
       ip_address, location, device_type, os, browser, device_summary,
       user_agent, mfa_verified, created_at, last_seen_at, expires_at, revoked_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW(),NOW(),$13,NULL)
     ON CONFLICT (session_digest) DO UPDATE SET
       session_sid = EXCLUDED.session_sid,
       ip_address = COALESCE(EXCLUDED.ip_address, client_active_sessions.ip_address),
       location = COALESCE(EXCLUDED.location, client_active_sessions.location),
       device_type = EXCLUDED.device_type,
       os = EXCLUDED.os,
       browser = EXCLUDED.browser,
       device_summary = EXCLUDED.device_summary,
       user_agent = COALESCE(EXCLUDED.user_agent, client_active_sessions.user_agent),
       mfa_verified = EXCLUDED.mfa_verified,
       last_seen_at = NOW(),
       expires_at = EXCLUDED.expires_at,
       revoked_at = NULL`,
    [
      sessionDigest,
      sessionPrefix,
      req.sessionID,
      userId,
      ctx.ipAddress,
      ctx.location,
      ctx.deviceType,
      ctx.os,
      ctx.browser,
      ctx.deviceSummary,
      ctx.userAgent,
      mfaVerified,
      expiresAt,
    ],
  ).catch(() => {});
}

export async function touchClientActiveSession(req: Request, userId: number, mfaVerified?: boolean) {
  if (!req.sessionID) return;
  const sessionDigest = digest(req.sessionID);
  const lastTouch = lastTouchBySession.get(sessionDigest) || 0;
  if (Date.now() - lastTouch < SESSION_TOUCH_INTERVAL_MS) return;
  lastTouchBySession.set(sessionDigest, Date.now());

  const ctx = extractRequestAuditContext(req);
  if (!hasDatabaseConfig) {
    const existing = memoryActiveSessions.get(sessionDigest);
    if (existing && !existing.revokedAt) {
      existing.lastSeenAt = new Date().toISOString();
      if (ctx.ipAddress) existing.ipAddress = ctx.ipAddress;
      if (ctx.location) existing.location = ctx.location;
      if (typeof mfaVerified === "boolean") existing.mfaVerified = mfaVerified;
    } else if (!existing) {
      await upsertClientActiveSession(req, userId, Boolean(mfaVerified));
    }
    return;
  }

  const { rowCount } = await pool.query(
    `UPDATE client_active_sessions
     SET last_seen_at = NOW(),
         ip_address = COALESCE($2, ip_address),
         location = COALESCE($3, location)
     WHERE session_digest = $1 AND user_id = $4 AND revoked_at IS NULL`,
    [sessionDigest, ctx.ipAddress, ctx.location, userId],
  ).catch(() => ({ rowCount: 0 }));

  if (!rowCount) {
    await upsertClientActiveSession(req, userId, Boolean(mfaVerified));
  }
}

export async function isClientSessionRevoked(sessionId?: string | null): Promise<boolean> {
  if (!sessionId) return false;
  const sessionDigest = digest(sessionId);
  const memRevoked = memoryRevokedSessionDigests.get(sessionDigest);
  if (memRevoked && Date.now() - memRevoked < CLIENT_SESSION_TTL_MS) {
    return true;
  }
  if (!hasDatabaseConfig) {
    const memSess = memoryActiveSessions.get(sessionDigest);
    return Boolean(memSess?.revokedAt);
  }
  const { rows } = await pool.query(
    `SELECT revoked_at FROM client_active_sessions WHERE session_digest = $1 LIMIT 1`,
    [sessionDigest],
  ).catch(() => ({ rows: [] as any[] }));
  return Boolean(rows[0]?.revoked_at);
}

export async function markSessionRevoked(sessionId?: string | null) {
  if (!sessionId) return;
  const sessionDigest = digest(sessionId);
  memoryRevokedSessionDigests.set(sessionDigest, Date.now());
  lastTouchBySession.delete(sessionDigest);
  if (!hasDatabaseConfig) {
    const mem = memoryActiveSessions.get(sessionDigest);
    if (mem) mem.revokedAt = Date.now();
    return;
  }
  await pool.query(
    `UPDATE client_active_sessions SET revoked_at = NOW() WHERE session_digest = $1`,
    [sessionDigest],
  ).catch(() => {});
}

export async function listClientActiveSessions(userId: number, currentSessionId?: string | null): Promise<ClientSessionItem[]> {
  const currentDigest = currentSessionId ? digest(currentSessionId) : null;
  if (!hasDatabaseConfig) {
    const now = Date.now();
    return Array.from(memoryActiveSessions.values())
      .filter((s) => s.userId === userId && !s.revokedAt && new Date(s.expiresAt).getTime() > now)
      .sort((a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime())
      .map(({ sessionDigest, userId: _uid, revokedAt: _revoked, ...item }) => ({
        ...item,
        current: currentDigest ? sessionDigest === currentDigest : false,
      }));
  }

  const { rows } = await pool.query(
    `SELECT session_digest AS "sessionDigest",
            session_prefix AS "sessionPrefix",
            device_summary AS "deviceSummary",
            device_type AS "deviceType",
            os,
            browser,
            ip_address AS "ipAddress",
            location,
            mfa_verified AS "mfaVerified",
            created_at AS "createdAt",
            last_seen_at AS "lastSeenAt",
            expires_at AS "expiresAt"
     FROM client_active_sessions
     WHERE user_id = $1
       AND revoked_at IS NULL
       AND expires_at > NOW()
     ORDER BY last_seen_at DESC
     LIMIT 25`,
    [userId],
  ).catch(() => ({ rows: [] as any[] }));

  return rows.map((row) => ({
    sessionPrefix: row.sessionPrefix,
    deviceSummary: row.deviceSummary,
    deviceType: row.deviceType,
    os: row.os,
    browser: row.browser,
    ipAddress: row.ipAddress ?? null,
    location: row.location ?? null,
    mfaVerified: Boolean(row.mfaVerified),
    createdAt: new Date(row.createdAt).toISOString(),
    lastSeenAt: new Date(row.lastSeenAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
    current: currentDigest ? row.sessionDigest === currentDigest : false,
  }));
}

export async function revokeSingleClientSession(db: PoolClient | null, userId: number, sessionPrefix: string): Promise<boolean> {
  if (!/^[a-f0-9]{12}$/i.test(sessionPrefix)) return false;

  if (!hasDatabaseConfig || !db) {
    let found = false;
    for (const [key, sess] of Array.from(memoryActiveSessions.entries())) {
      if (sess.userId === userId && sess.sessionPrefix.toLowerCase() === sessionPrefix.toLowerCase() && !sess.revokedAt) {
        sess.revokedAt = Date.now();
        memoryRevokedSessionDigests.set(key, Date.now());
        found = true;
      }
    }
    return found;
  }

  const { rows } = await db.query(
    `UPDATE client_active_sessions
     SET revoked_at = NOW()
     WHERE user_id = $1
       AND session_prefix = $2
       AND revoked_at IS NULL
     RETURNING session_digest AS "sessionDigest", session_sid AS "sessionSid"`,
    [userId, sessionPrefix.toLowerCase()],
  );
  if (rows.length === 0) return false;
  for (const row of rows) {
    memoryRevokedSessionDigests.set(row.sessionDigest, Date.now());
    await db.query(`DELETE FROM session WHERE sid = $1`, [row.sessionSid]).catch(() => {});
  }
  return true;
}

export async function revokeSessions(db: PoolClient, userId: number, keepSid?: string) {
  const keepDigest = keepSid ? digest(keepSid) : null;
  if (!hasDatabaseConfig) {
    for (const [key, sess] of Array.from(memoryActiveSessions.entries())) {
      if (sess.userId === userId && (!keepDigest || key !== keepDigest)) {
        sess.revokedAt = Date.now();
        memoryRevokedSessionDigests.set(key, Date.now());
      }
    }
    return;
  }
  await db.query(`DELETE FROM session WHERE
    (sess::jsonb->'passport'->>'user'=$1 OR sess::jsonb->'pendingMfa'->>'userId'=$1 OR sess::jsonb->'pendingExtraVerification'->>'userId'=$1)
    AND ($2::TEXT IS NULL OR sid<>$2)`, [String(userId), keepSid || null]);
  const { rows: revokedRows } = await db.query(
    `UPDATE client_active_sessions
     SET revoked_at = NOW()
     WHERE user_id = $1
       AND revoked_at IS NULL
       AND ($2::TEXT IS NULL OR session_digest <> $2)
     RETURNING session_digest AS "sessionDigest"`,
    [userId, keepDigest],
  ).catch(() => ({ rows: [] as any[] }));
  for (const row of revokedRows) {
    memoryRevokedSessionDigests.set(row.sessionDigest, Date.now());
  }
}

const SESSION_INACTIVITY_LIMIT_MS = 25 * 60 * 1000;

export async function getExpiredSessionCutoffForUser(userId: number, nowMs: number = Date.now()): Promise<Date | null> {
  if (!hasDatabaseConfig) {
    let hasActive = false;
    let latestExpiredMs: number | null = null;
    for (const sess of memoryActiveSessions.values()) {
      if (sess.userId !== userId) continue;
      const lastSeenMs = new Date(sess.lastSeenAt).getTime();
      const expiresMs = new Date(sess.expiresAt).getTime();
      const revokedMs = typeof sess.revokedAt === "number" ? sess.revokedAt : Infinity;
      const effectiveExpiryMs = Math.min(expiresMs, lastSeenMs + SESSION_INACTIVITY_LIMIT_MS, revokedMs);
      if (Number.isFinite(effectiveExpiryMs) && effectiveExpiryMs > nowMs && !sess.revokedAt) {
        hasActive = true;
        break;
      }
      if (Number.isFinite(effectiveExpiryMs) && effectiveExpiryMs <= nowMs) {
        if (latestExpiredMs === null || effectiveExpiryMs > latestExpiredMs) {
          latestExpiredMs = effectiveExpiryMs;
        }
      }
    }
    if (hasActive || latestExpiredMs === null) return null;
    return new Date(latestExpiredMs);
  }

  const { rows } = await pool.query(
    `SELECT
       BOOL_OR(revoked_at IS NULL AND expires_at > NOW() AND last_seen_at > NOW() - INTERVAL '25 minutes') AS "hasActive",
       MAX(
         LEAST(
           expires_at,
           last_seen_at + INTERVAL '25 minutes',
           COALESCE(revoked_at, expires_at)
         )
       ) FILTER (
         WHERE revoked_at IS NOT NULL
            OR expires_at <= NOW()
            OR last_seen_at <= NOW() - INTERVAL '25 minutes'
       ) AS "latestExpiredAt"
     FROM client_active_sessions
     WHERE user_id = $1`,
    [userId],
  ).catch(() => ({ rows: [] as any[] }));

  const row = rows[0];
  if (!row || row.hasActive || !row.latestExpiredAt) return null;
  const dt = new Date(row.latestExpiredAt);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export async function getExpiredSessionCutoffsForAllUsers(nowMs: number = Date.now()): Promise<Map<number, Date>> {
  const out = new Map<number, Date>();
  if (!hasDatabaseConfig) {
    const activeUsers = new Set<number>();
    const latestExpiredByUser = new Map<number, number>();
    for (const sess of memoryActiveSessions.values()) {
      const lastSeenMs = new Date(sess.lastSeenAt).getTime();
      const expiresMs = new Date(sess.expiresAt).getTime();
      const revokedMs = typeof sess.revokedAt === "number" ? sess.revokedAt : Infinity;
      const effectiveExpiryMs = Math.min(expiresMs, lastSeenMs + SESSION_INACTIVITY_LIMIT_MS, revokedMs);
      if (Number.isFinite(effectiveExpiryMs) && effectiveExpiryMs > nowMs && !sess.revokedAt) {
        activeUsers.add(sess.userId);
      } else if (Number.isFinite(effectiveExpiryMs) && effectiveExpiryMs <= nowMs) {
        const prev = latestExpiredByUser.get(sess.userId);
        if (prev === undefined || effectiveExpiryMs > prev) {
          latestExpiredByUser.set(sess.userId, effectiveExpiryMs);
        }
      }
    }
    for (const [uid, ms] of latestExpiredByUser.entries()) {
      if (!activeUsers.has(uid)) {
        out.set(uid, new Date(ms));
      }
    }
    return out;
  }

  const { rows } = await pool.query(
    `SELECT
       user_id AS "userId",
       BOOL_OR(revoked_at IS NULL AND expires_at > NOW() AND last_seen_at > NOW() - INTERVAL '25 minutes') AS "hasActive",
       MAX(
         LEAST(
           expires_at,
           last_seen_at + INTERVAL '25 minutes',
           COALESCE(revoked_at, expires_at)
         )
       ) FILTER (
         WHERE revoked_at IS NOT NULL
            OR expires_at <= NOW()
            OR last_seen_at <= NOW() - INTERVAL '25 minutes'
       ) AS "latestExpiredAt"
     FROM client_active_sessions
     GROUP BY user_id`,
  ).catch(() => ({ rows: [] as any[] }));

  for (const row of rows) {
    if (row.hasActive || !row.latestExpiredAt) continue;
    const dt = new Date(row.latestExpiredAt);
    if (!Number.isNaN(dt.getTime())) {
      out.set(Number(row.userId), dt);
    }
  }
  return out;
}

export async function recordComplianceAudit(input: ComplianceAuditInput) {
  const ctx = extractRequestAuditContext(input.req);
  const outcome: SecurityOutcome = input.outcome || "success";
  const severity: SecuritySeverity = input.severity || inferSeverityFromEvent(input.action, outcome);
  const metadata = sanitizeAuditMetadata(input.metadata);

  if (!hasDatabaseConfig) {
    memoryComplianceLogs.unshift({
      id: memoryComplianceNextId++,
      category: input.category,
      action: input.action,
      outcome,
      severity,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      actorLabel: input.actorLabel ?? null,
      targetUserId: input.targetUserId ?? null,
      targetClientRef: input.targetClientRef ?? null,
      ipAddress: ctx.ipAddress,
      location: ctx.location,
      deviceSummary: ctx.deviceSummary,
      userAgent: ctx.userAgent,
      requestMethod: ctx.requestMethod,
      requestPath: ctx.requestPath,
      sessionPrefix: ctx.sessionPrefix,
      metadata,
      createdAt: new Date().toISOString(),
    });
    if (memoryComplianceLogs.length > 1000) {
      memoryComplianceLogs.length = 1000;
    }
    return;
  }

  await pool.query(
    `INSERT INTO compliance_audit_logs (
       category, action, outcome, severity,
       actor_type, actor_id, actor_label,
       target_user_id, target_client_ref,
       ip_address, location, device_summary, user_agent,
       request_method, request_path, session_prefix, metadata
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb)`,
    [
      input.category,
      input.action,
      outcome,
      severity,
      input.actorType,
      input.actorId ?? null,
      input.actorLabel ?? null,
      input.targetUserId ?? null,
      input.targetClientRef ?? null,
      ctx.ipAddress,
      ctx.location,
      ctx.deviceSummary,
      ctx.userAgent,
      ctx.requestMethod,
      ctx.requestPath,
      ctx.sessionPrefix,
      JSON.stringify(metadata),
    ],
  ).catch(() => {});
}

export async function audit(db: PoolClient | typeof pool, userId: number, event: string, opts?: AuditOptions) {
  const ctx = extractRequestAuditContext(opts?.req);
  const category = opts?.category || inferCategoryFromEvent(event);
  const outcome: SecurityOutcome = opts?.outcome || "success";
  const severity: SecuritySeverity = opts?.severity || inferSeverityFromEvent(event, outcome);
  const actorType: SecurityActorType = opts?.actorType || (event.startsWith("admin_") ? "admin" : "client");
  const actorLabel = opts?.actorLabel ?? (opts?.req?.adminStaff ? `${opts.req.adminStaff.displayName} (@${opts.req.adminStaff.username})` : null);
  const metadata = sanitizeAuditMetadata(opts?.metadata);

  if (!hasDatabaseConfig) {
    memorySecurityEvents.unshift({
      id: memorySecurityEventNextId++,
      userId,
      event,
      category,
      outcome,
      actorType,
      actorLabel,
      ipAddress: ctx.ipAddress,
      location: ctx.location,
      deviceSummary: ctx.deviceSummary,
      browser: ctx.browser,
      os: ctx.os,
      deviceType: ctx.deviceType,
      sessionPrefix: ctx.sessionPrefix,
      metadata,
      createdAt: new Date().toISOString(),
    });
    if (memorySecurityEvents.length > 1000) {
      memorySecurityEvents.length = 1000;
    }
  } else {
    await db.query(
      `INSERT INTO client_security_events (
         user_id, event, category, outcome, actor_type, actor_label,
         ip_address, location, device_summary, os, browser, device_type,
         user_agent, session_prefix, metadata
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb)`,
      [
        userId,
        event,
        category,
        outcome,
        actorType,
        actorLabel,
        ctx.ipAddress,
        ctx.location,
        ctx.deviceSummary,
        ctx.os,
        ctx.browser,
        ctx.deviceType,
        ctx.userAgent,
        ctx.sessionPrefix,
        JSON.stringify(metadata),
      ],
    ).catch(() => {});
  }

  if (!opts?.skipComplianceLog) {
    await recordComplianceAudit({
      req: opts?.req,
      category,
      action: event,
      outcome,
      severity,
      actorType,
      actorId: opts?.actorId ?? (actorType === "client" ? String(userId) : opts?.req?.adminStaff ? String(opts.req.adminStaff.id) : null),
      actorLabel,
      targetUserId: userId,
      targetClientRef: opts?.targetClientRef ?? null,
      metadata,
    });
  }
}

export async function queryComplianceAuditLogs(filters: {
  category?: string;
  outcome?: string;
  severity?: string;
  search?: string;
  userId?: number;
  limit?: number;
}): Promise<{ logs: ComplianceAuditItem[]; summary: ComplianceAuditSummary }> {
  const limit = Math.min(Math.max(filters.limit || 150, 1), 500);
  const searchTerm = (filters.search || "").trim().toLowerCase();

  if (!hasDatabaseConfig) {
    const filtered = memoryComplianceLogs.filter((row) => {
      if (filters.category && filters.category !== "all" && row.category !== filters.category) return false;
      if (filters.outcome && filters.outcome !== "all" && row.outcome !== filters.outcome) return false;
      if (filters.severity && filters.severity !== "all" && row.severity !== filters.severity) return false;
      if (filters.userId && row.targetUserId !== filters.userId) return false;
      if (searchTerm) {
        const hay = `${row.action} ${row.actorLabel || ""} ${row.targetClientRef || ""} ${row.ipAddress || ""} ${row.deviceSummary || ""} ${row.location || ""} ${JSON.stringify(row.metadata)}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    }).slice(0, limit);

    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const recent = memoryComplianceLogs.filter((r) => new Date(r.createdAt).getTime() >= cutoff);
    const activeClientSessions = Array.from(memoryActiveSessions.values())
      .filter((s) => !s.revokedAt && new Date(s.expiresAt).getTime() > Date.now()).length;

    return {
      logs: filtered,
      summary: {
        total24h: recent.length,
        failedLogins24h: recent.filter((r) => /login_failed|mfa_challenge_failed|admin_login_failed/.test(r.action)).length,
        activeClientSessions,
        criticalEvents24h: recent.filter((r) => r.severity === "critical" || r.outcome === "denied").length,
      },
    };
  }

  const conditions: string[] = [];
  const params: any[] = [];

  if (filters.category && filters.category !== "all") {
    params.push(filters.category);
    conditions.push(`l.category = $${params.length}`);
  }
  if (filters.outcome && filters.outcome !== "all") {
    params.push(filters.outcome);
    conditions.push(`l.outcome = $${params.length}`);
  }
  if (filters.severity && filters.severity !== "all") {
    params.push(filters.severity);
    conditions.push(`l.severity = $${params.length}`);
  }
  if (filters.userId) {
    params.push(filters.userId);
    conditions.push(`l.target_user_id = $${params.length}`);
  }
  if (searchTerm) {
    params.push(`%${searchTerm}%`);
    const idx = params.length;
    conditions.push(`(
      LOWER(l.action) LIKE $${idx}
      OR LOWER(COALESCE(l.actor_label, '')) LIKE $${idx}
      OR LOWER(COALESCE(l.target_client_ref, u.client_ref, '')) LIKE $${idx}
      OR LOWER(COALESCE(l.ip_address, '')) LIKE $${idx}
      OR LOWER(COALESCE(l.device_summary, '')) LIKE $${idx}
      OR LOWER(COALESCE(l.location, '')) LIKE $${idx}
      OR LOWER(COALESCE(l.metadata::text, '')) LIKE $${idx}
    )`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  params.push(limit);

  const { rows } = await pool.query(
    `SELECT l.id,
            l.category,
            l.action,
            l.outcome,
            l.severity,
            l.actor_type AS "actorType",
            l.actor_id AS "actorId",
            COALESCE(l.actor_label, u.name) AS "actorLabel",
            l.target_user_id AS "targetUserId",
            COALESCE(l.target_client_ref, u.client_ref) AS "targetClientRef",
            l.ip_address AS "ipAddress",
            l.location,
            l.device_summary AS "deviceSummary",
            l.user_agent AS "userAgent",
            l.request_method AS "requestMethod",
            l.request_path AS "requestPath",
            l.session_prefix AS "sessionPrefix",
            l.metadata,
            l.created_at AS "createdAt"
     FROM compliance_audit_logs l
     LEFT JOIN users u ON u.id = l.target_user_id
     ${whereClause}
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT $${params.length}`,
    params,
  );

  const [sumRes, sessRes] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS "total24h",
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours' AND action IN ('login_failed', 'mfa_challenge_failed', 'admin_login_failed'))::int AS "failedLogins24h",
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours' AND (severity = 'critical' OR outcome = 'denied'))::int AS "criticalEvents24h"
      FROM compliance_audit_logs
    `),
    pool.query(`
      SELECT COUNT(*)::int AS "activeClientSessions"
      FROM client_active_sessions
      WHERE revoked_at IS NULL AND expires_at > NOW()
    `),
  ]);

  return {
    logs: rows.map((r) => ({
      id: Number(r.id),
      category: r.category,
      action: r.action,
      outcome: r.outcome,
      severity: r.severity,
      actorType: r.actorType,
      actorId: r.actorId ?? null,
      actorLabel: r.actorLabel ?? null,
      targetUserId: r.targetUserId ? Number(r.targetUserId) : null,
      targetClientRef: r.targetClientRef ?? null,
      ipAddress: r.ipAddress ?? null,
      location: r.location ?? null,
      deviceSummary: r.deviceSummary ?? null,
      userAgent: r.userAgent ?? null,
      requestMethod: r.requestMethod ?? null,
      requestPath: r.requestPath ?? null,
      sessionPrefix: r.sessionPrefix ?? null,
      metadata: r.metadata && typeof r.metadata === "object" ? r.metadata : {},
      createdAt: new Date(r.createdAt).toISOString(),
    })),
    summary: {
      total24h: Number(sumRes.rows[0]?.total24h ?? 0),
      failedLogins24h: Number(sumRes.rows[0]?.failedLogins24h ?? 0),
      activeClientSessions: Number(sessRes.rows[0]?.activeClientSessions ?? 0),
      criticalEvents24h: Number(sumRes.rows[0]?.criticalEvents24h ?? 0),
    },
  };
}

// ─── Extra Login Security Verification (Admin-Triggered Step-Up) ──────────────

const DEFAULT_EXTRA_VERIFICATION_TITLE = "Additional Security Verification Required";
const DEFAULT_EXTRA_VERIFICATION_MESSAGE =
  "For your account protection, our security desk requires an additional one-time verification check before signing in.";

type MemoryExtraVerificationRecord = ClientExtraVerificationConfig & {
  clearanceCodeHash: string | null;
  otpHash: string | null;
  otpChannel: string | null;
  otpExpiresAt: string | null;
  otpAttempts: number;
};

const memoryLoginVerifications = new Map<number, MemoryExtraVerificationRecord>();

function defaultExtraVerificationRecord(): MemoryExtraVerificationRecord {
  return {
    required: false,
    noticeTitle: DEFAULT_EXTRA_VERIFICATION_TITLE,
    noticeMessage: DEFAULT_EXTRA_VERIFICATION_MESSAGE,
    allowEmailOtp: true,
    allowSmsOtp: true,
    allowAuthenticator: true,
    allowClearanceCode: true,
    hasActiveClearanceCode: false,
    clearanceCodeExpiresAt: null,
    updatedByStaffName: null,
    updatedAt: null,
    lastClearedAt: null,
    lastClearedMethod: null,
    clearanceCodeHash: null,
    otpHash: null,
    otpChannel: null,
    otpExpiresAt: null,
    otpAttempts: 0,
  };
}

function toPublicExtraConfig(rec: MemoryExtraVerificationRecord): ClientExtraVerificationConfig {
  const clearanceValid =
    Boolean(rec.clearanceCodeHash) &&
    Boolean(rec.clearanceCodeExpiresAt) &&
    new Date(rec.clearanceCodeExpiresAt!).getTime() > Date.now();
  return {
    required: Boolean(rec.required),
    noticeTitle: rec.noticeTitle || DEFAULT_EXTRA_VERIFICATION_TITLE,
    noticeMessage: rec.noticeMessage || DEFAULT_EXTRA_VERIFICATION_MESSAGE,
    allowEmailOtp: Boolean(rec.allowEmailOtp),
    allowSmsOtp: Boolean(rec.allowSmsOtp),
    allowAuthenticator: Boolean(rec.allowAuthenticator),
    allowClearanceCode: Boolean(rec.allowClearanceCode),
    hasActiveClearanceCode: clearanceValid,
    clearanceCodeExpiresAt: clearanceValid ? rec.clearanceCodeExpiresAt : null,
    updatedByStaffName: rec.updatedByStaffName ?? null,
    updatedAt: rec.updatedAt ?? null,
    lastClearedAt: rec.lastClearedAt ?? null,
    lastClearedMethod: rec.lastClearedMethod ?? null,
  };
}

function safeDigestMatch(expectedHex: string | null | undefined, actualHex: string): boolean {
  if (!expectedHex || expectedHex.length !== actualHex.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(actualHex, "hex"));
  } catch {
    return false;
  }
}

export async function getClientExtraVerificationConfig(userId: number): Promise<ClientExtraVerificationConfig> {
  if (!hasDatabaseConfig) {
    return toPublicExtraConfig(memoryLoginVerifications.get(userId) ?? defaultExtraVerificationRecord());
  }
  try {
    const { rows: [row] } = await pool.query(
      `SELECT required, notice_title AS "noticeTitle", notice_message AS "noticeMessage",
              allow_email_otp AS "allowEmailOtp", allow_sms_otp AS "allowSmsOtp",
              allow_authenticator AS "allowAuthenticator", allow_clearance_code AS "allowClearanceCode",
              clearance_code_hash AS "clearanceCodeHash", clearance_code_expires_at AS "clearanceCodeExpiresAt",
              updated_by_staff_name AS "updatedByStaffName", updated_at AS "updatedAt",
              last_cleared_at AS "lastClearedAt", last_cleared_method AS "lastClearedMethod"
       FROM client_login_verifications WHERE user_id = $1`,
      [userId],
    );
    if (!row) return toPublicExtraConfig(defaultExtraVerificationRecord());
    const clearanceValid =
      Boolean(row.clearanceCodeHash) &&
      Boolean(row.clearanceCodeExpiresAt) &&
      new Date(row.clearanceCodeExpiresAt).getTime() > Date.now();
    return {
      required: Boolean(row.required),
      noticeTitle: row.noticeTitle || DEFAULT_EXTRA_VERIFICATION_TITLE,
      noticeMessage: row.noticeMessage || DEFAULT_EXTRA_VERIFICATION_MESSAGE,
      allowEmailOtp: Boolean(row.allowEmailOtp),
      allowSmsOtp: Boolean(row.allowSmsOtp),
      allowAuthenticator: Boolean(row.allowAuthenticator),
      allowClearanceCode: Boolean(row.allowClearanceCode),
      hasActiveClearanceCode: clearanceValid,
      clearanceCodeExpiresAt: clearanceValid ? new Date(row.clearanceCodeExpiresAt).toISOString() : null,
      updatedByStaffName: row.updatedByStaffName ?? null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      lastClearedAt: row.lastClearedAt ? new Date(row.lastClearedAt).toISOString() : null,
      lastClearedMethod: (row.lastClearedMethod as ExtraVerificationMethod) ?? null,
    };
  } catch {
    return toPublicExtraConfig(memoryLoginVerifications.get(userId) ?? defaultExtraVerificationRecord());
  }
}

export async function updateClientExtraVerificationConfig(
  userId: number,
  patch: Partial<{
    required: boolean;
    noticeTitle: string;
    noticeMessage: string;
    allowEmailOtp: boolean;
    allowSmsOtp: boolean;
    allowAuthenticator: boolean;
    allowClearanceCode: boolean;
  }>,
  staffName: string,
): Promise<ClientExtraVerificationConfig> {
  const current = await getClientExtraVerificationConfig(userId);
  const next = {
    required: patch.required ?? current.required,
    noticeTitle: (patch.noticeTitle ?? current.noticeTitle).trim() || DEFAULT_EXTRA_VERIFICATION_TITLE,
    noticeMessage: (patch.noticeMessage ?? current.noticeMessage).trim() || DEFAULT_EXTRA_VERIFICATION_MESSAGE,
    allowEmailOtp: patch.allowEmailOtp ?? current.allowEmailOtp,
    allowSmsOtp: patch.allowSmsOtp ?? current.allowSmsOtp,
    allowAuthenticator: patch.allowAuthenticator ?? current.allowAuthenticator,
    allowClearanceCode: patch.allowClearanceCode ?? current.allowClearanceCode,
  };
  if (next.required && !next.allowEmailOtp && !next.allowSmsOtp && !next.allowAuthenticator && !next.allowClearanceCode) {
    next.allowClearanceCode = true;
  }

  if (!hasDatabaseConfig) {
    const existing = memoryLoginVerifications.get(userId) ?? defaultExtraVerificationRecord();
    const updated: MemoryExtraVerificationRecord = {
      ...existing,
      ...next,
      updatedByStaffName: staffName,
      updatedAt: new Date().toISOString(),
    };
    memoryLoginVerifications.set(userId, updated);
    return toPublicExtraConfig(updated);
  }

  await pool.query(
    `INSERT INTO client_login_verifications (
       user_id, required, notice_title, notice_message,
       allow_email_otp, allow_sms_otp, allow_authenticator, allow_clearance_code,
       updated_by_staff_name, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       required = $2,
       notice_title = $3,
       notice_message = $4,
       allow_email_otp = $5,
       allow_sms_otp = $6,
       allow_authenticator = $7,
       allow_clearance_code = $8,
       updated_by_staff_name = $9,
       updated_at = NOW()`,
    [
      userId,
      next.required,
      next.noticeTitle,
      next.noticeMessage,
      next.allowEmailOtp,
      next.allowSmsOtp,
      next.allowAuthenticator,
      next.allowClearanceCode,
      staffName,
    ],
  );
  return getClientExtraVerificationConfig(userId);
}

export async function issueAdminClearanceCode(
  userId: number,
  ttlMinutes: number,
  staffName: string,
): Promise<{ code: string; expiresAt: string; config: ClientExtraVerificationConfig }> {
  const rawHex = randomBytes(4).toString("hex").toUpperCase();
  const formattedCode = `VW-${rawHex.slice(0, 4)}-${rawHex.slice(4, 8)}`;
  const normalizedForDigest = formattedCode.replace(/[^A-Z0-9]/g, "").toUpperCase();
  const codeHash = digest(`${userId}:clearance:${normalizedForDigest}`);
  const expiresAt = new Date(Date.now() + Math.min(Math.max(ttlMinutes, 5), 10080) * 60 * 1000);

  if (!hasDatabaseConfig) {
    const existing = memoryLoginVerifications.get(userId) ?? defaultExtraVerificationRecord();
    const updated: MemoryExtraVerificationRecord = {
      ...existing,
      required: true,
      allowClearanceCode: true,
      clearanceCodeHash: codeHash,
      clearanceCodeExpiresAt: expiresAt.toISOString(),
      updatedByStaffName: staffName,
      updatedAt: new Date().toISOString(),
    };
    memoryLoginVerifications.set(userId, updated);
    return { code: formattedCode, expiresAt: expiresAt.toISOString(), config: toPublicExtraConfig(updated) };
  }

  await pool.query(
    `INSERT INTO client_login_verifications (
       user_id, required, allow_clearance_code, clearance_code_hash, clearance_code_expires_at,
       updated_by_staff_name, updated_at
     ) VALUES ($1, TRUE, TRUE, $2, $3, $4, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       required = TRUE,
       allow_clearance_code = TRUE,
       clearance_code_hash = $2,
       clearance_code_expires_at = $3,
       updated_by_staff_name = $4,
       updated_at = NOW()`,
    [userId, codeHash, expiresAt, staffName],
  );
  return {
    code: formattedCode,
    expiresAt: expiresAt.toISOString(),
    config: await getClientExtraVerificationConfig(userId),
  };
}

export function generateNumericOtp6(): string {
  return String(randomInt(100000, 1000000));
}

export async function storeClientLoginOtp(
  userId: number,
  code: string,
  channel: "email" | "sms" | "whatsapp",
  ttlMinutes = 10,
): Promise<void> {
  const otpHash = digest(`${userId}:login-otp:${code.trim()}`);
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

  if (!hasDatabaseConfig) {
    const existing = memoryLoginVerifications.get(userId) ?? defaultExtraVerificationRecord();
    memoryLoginVerifications.set(userId, {
      ...existing,
      otpHash,
      otpChannel: channel,
      otpExpiresAt: expiresAt.toISOString(),
      otpAttempts: 0,
    });
    return;
  }

  await pool.query(
    `INSERT INTO client_login_verifications (user_id, otp_hash, otp_channel, otp_expires_at, otp_attempts)
     VALUES ($1, $2, $3, $4, 0)
     ON CONFLICT (user_id) DO UPDATE SET
       otp_hash = $2,
       otp_channel = $3,
       otp_expires_at = $4,
       otp_attempts = 0`,
    [userId, otpHash, channel, expiresAt],
  );
}

export async function verifyAndClearExtraVerification(
  userId: number,
  method: ExtraVerificationMethod,
  code: string,
  toleranceSeconds = 60,
): Promise<void> {
  const trimmed = (code || "").trim();
  if (!trimmed) {
    throw new SecurityError(400, "Enter your verification code.");
  }

  if (!hasDatabaseConfig) {
    const rec = memoryLoginVerifications.get(userId);
    if (!rec || !rec.required) {
      throw new SecurityError(400, "No pending verification requirement found.");
    }
    if (method === "email_otp" || method === "sms_otp") {
      if ((method === "email_otp" && !rec.allowEmailOtp) || (method === "sms_otp" && !rec.allowSmsOtp)) {
        throw new SecurityError(403, "This verification method is not enabled for your account.");
      }
      if (!rec.otpHash || !rec.otpExpiresAt || new Date(rec.otpExpiresAt).getTime() <= Date.now()) {
        throw new SecurityError(400, "Your one-time code has expired. Request a new code.");
      }
      if (rec.otpAttempts >= 5) {
        throw new SecurityError(429, "Too many verification attempts. Request a new code.");
      }
      const actual = digest(`${userId}:login-otp:${trimmed}`);
      if (!safeDigestMatch(rec.otpHash, actual)) {
        rec.otpAttempts += 1;
        throw new SecurityError(400, "The verification code is incorrect.");
      }
      rec.otpHash = null;
      rec.otpExpiresAt = null;
      rec.otpAttempts = 0;
    } else if (method === "clearance_code") {
      if (!rec.allowClearanceCode) {
        throw new SecurityError(403, "Admin clearance code verification is disabled.");
      }
      if (!rec.clearanceCodeHash || !rec.clearanceCodeExpiresAt || new Date(rec.clearanceCodeExpiresAt).getTime() <= Date.now()) {
        throw new SecurityError(400, "No valid advisor clearance code is active or it has expired.");
      }
      const norm = trimmed.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      const actual = digest(`${userId}:clearance:${norm}`);
      if (!safeDigestMatch(rec.clearanceCodeHash, actual)) {
        throw new SecurityError(400, "Invalid advisor clearance code.");
      }
      rec.clearanceCodeHash = null;
      rec.clearanceCodeExpiresAt = null;
    } else if (method === "authenticator") {
      if (!rec.allowAuthenticator) {
        throw new SecurityError(403, "Authenticator verification is disabled for this step-up check.");
      }
      const secState = await getSecurity(userId);
      if (!secState.mfa_enabled || !secState.secret) {
        throw new SecurityError(409, "Two-factor authenticator app is not enrolled on this profile.");
      }
      const normalizedAuthenticatorCode = normalizeTotpCodeCandidate(trimmed);
      if (/^\d{6}$/.test(normalizedAuthenticatorCode)) {
        const step = await verifyTotp(
          decryptSecret(secState.secret, userId),
          normalizedAuthenticatorCode,
          Number(secState.last_totp_step),
          Math.floor(Date.now() / 1000),
          toleranceSeconds,
        );
        if (step === null) {
          throw new SecurityError(400, "Enter a fresh 6-digit code from your authenticator app.");
        }
        memorySecurityStates.set(userId, { ...secState, last_totp_step: String(step) });
      } else {
        if (!/^[a-f0-9]{20}$/i.test(normalizedAuthenticatorCode.replace(/-/g, ""))) {
          throw new SecurityError(400, "Enter a valid security or recovery code.");
        }
        const codes = memoryRecoveryCodes.get(userId) ?? [];
        const match = codes.find(
          (c) => c.consumedAt === null && c.digest === recoveryDigest(userId, normalizedAuthenticatorCode),
        );
        if (!match) {
          throw new SecurityError(400, "This recovery code is invalid or has already been used.");
        }
        match.consumedAt = new Date().toISOString();
      }
    } else {
      throw new SecurityError(400, "Unsupported verification method.");
    }
    rec.required = false;
    rec.lastClearedAt = new Date().toISOString();
    rec.lastClearedMethod = method;
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [row] } = await client.query(
      `SELECT * FROM client_login_verifications WHERE user_id = $1 FOR UPDATE`,
      [userId],
    );
    if (!row || !row.required) {
      throw new SecurityError(400, "No pending extra verification requirement found.");
    }

    if (method === "email_otp" || method === "sms_otp") {
      if ((method === "email_otp" && !row.allow_email_otp) || (method === "sms_otp" && !row.allow_sms_otp)) {
        throw new SecurityError(403, "This verification method is not enabled for your account.");
      }
      if (!row.otp_hash || !row.otp_expires_at || new Date(row.otp_expires_at).getTime() <= Date.now()) {
        throw new SecurityError(400, "Your one-time verification code has expired. Request a new code.");
      }
      if (Number(row.otp_attempts || 0) >= 5) {
        throw new SecurityError(429, "Too many failed verification code attempts. Request a new code.");
      }
      const expectedChannelMatch =
        (method === "email_otp" && row.otp_channel === "email") ||
        (method === "sms_otp" && (row.otp_channel === "sms" || row.otp_channel === "whatsapp"));
      const actual = digest(`${userId}:login-otp:${trimmed}`);
      if (!expectedChannelMatch || !safeDigestMatch(row.otp_hash, actual)) {
        await client.query(
          `UPDATE client_login_verifications SET otp_attempts = otp_attempts + 1 WHERE user_id = $1`,
          [userId],
        );
        await client.query("COMMIT");
        throw new SecurityError(400, "The verification code you entered is incorrect.");
      }
      await client.query(
        `UPDATE client_login_verifications
         SET required = FALSE,
             otp_hash = NULL,
             otp_channel = NULL,
             otp_expires_at = NULL,
             otp_attempts = 0,
             last_cleared_at = NOW(),
             last_cleared_method = $2
         WHERE user_id = $1`,
        [userId, method],
      );
    } else if (method === "clearance_code") {
      if (!row.allow_clearance_code) {
        throw new SecurityError(403, "Advisor clearance code verification is disabled for your profile.");
      }
      if (!row.clearance_code_hash || !row.clearance_code_expires_at || new Date(row.clearance_code_expires_at).getTime() <= Date.now()) {
        throw new SecurityError(400, "No active advisor clearance code is valid or it has expired.");
      }
      const norm = trimmed.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      const actual = digest(`${userId}:clearance:${norm}`);
      if (!safeDigestMatch(row.clearance_code_hash, actual)) {
        await client.query("COMMIT");
        throw new SecurityError(400, "Invalid advisor one-time clearance code.");
      }
      await client.query(
        `UPDATE client_login_verifications
         SET required = FALSE,
             clearance_code_hash = NULL,
             clearance_code_expires_at = NULL,
             last_cleared_at = NOW(),
             last_cleared_method = $2
         WHERE user_id = $1`,
        [userId, method],
      );
    } else if (method === "authenticator") {
      if (!row.allow_authenticator) {
        throw new SecurityError(403, "Authenticator verification is disabled for this step-up check.");
      }
      const { rows: [secState] } = await client.query(
        `SELECT * FROM client_security WHERE user_id = $1 FOR UPDATE`,
        [userId],
      );
      if (!secState || !secState.mfa_enabled || !secState.secret) {
        throw new SecurityError(409, "Two-factor authenticator app is not enrolled on this profile.");
      }
      const normalizedAuthenticatorCode = normalizeTotpCodeCandidate(trimmed);
      if (/^\d{6}$/.test(normalizedAuthenticatorCode)) {
        const step = await verifyTotp(
          decryptSecret(secState.secret, userId),
          normalizedAuthenticatorCode,
          Number(secState.last_totp_step),
          Math.floor(Date.now() / 1000),
          toleranceSeconds,
        );
        if (step === null) {
          throw new SecurityError(400, "Enter a fresh 6-digit code from your authenticator app.");
        }
        await client.query(`UPDATE client_security SET last_totp_step = $2 WHERE user_id = $1`, [userId, step]);
      } else {
        await consumeFactor(client, secState, trimmed, toleranceSeconds);
      }
      await client.query(
        `UPDATE client_login_verifications
         SET required = FALSE,
             last_cleared_at = NOW(),
             last_cleared_method = $2
         WHERE user_id = $1`,
        [userId, method],
      );
    } else {
      throw new SecurityError(400, "Unsupported verification method.");
    }

    await client.query("COMMIT");
  } catch (err) {
    if (err instanceof SecurityError && (err.message.includes("incorrect") || err.message.includes("Invalid advisor"))) {
      // already committed attempt counter if needed
      throw err;
    }
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

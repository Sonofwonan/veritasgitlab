export type SecurityOutcome = "success" | "failed" | "denied" | "pending_review";
export type SecuritySeverity = "info" | "warning" | "critical";
export type SecurityActorType = "client" | "admin" | "system";

export type SecurityStatus = {
  twoFactorEnabled: boolean;
  setupRequired: boolean;
  recoveryCodesRemaining: number;
  totpToleranceSeconds?: number;
  challengeTtlMinutes?: number;
  setupTtlMinutes?: number;
  sessionTtlHours?: number;
};

export type MfaChallenge = { mfaRequired: true };
export type SetupResult = {
  secret: string;
  qrCodeDataUrl: string;
  expiresAt: string;
  serverTime?: string;
  totpToleranceSeconds?: number;
};
export type RecoveryResult = { recoveryCodes: string[] };
export type Reauthentication = { currentPassword: string; code?: string };

export type SecurityActivityItem = {
  id: number;
  event: string;
  label: string;
  category?: string;
  outcome?: SecurityOutcome | string;
  actorType?: SecurityActorType | string;
  actorLabel?: string | null;
  ipAddress?: string | null;
  location?: string | null;
  deviceSummary?: string | null;
  browser?: string | null;
  os?: string | null;
  deviceType?: string | null;
  sessionPrefix?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
};

export type ClientSessionItem = {
  sessionPrefix: string;
  deviceSummary: string;
  deviceType: string;
  os: string;
  browser: string;
  ipAddress: string | null;
  location: string | null;
  mfaVerified: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current?: boolean;
};

export type ComplianceAuditItem = {
  id: number;
  category: string;
  action: string;
  outcome: SecurityOutcome | string;
  severity: SecuritySeverity | string;
  actorType: SecurityActorType | string;
  actorId: string | null;
  actorLabel: string | null;
  targetUserId: number | null;
  targetClientRef: string | null;
  ipAddress: string | null;
  location: string | null;
  deviceSummary: string | null;
  userAgent: string | null;
  requestMethod: string | null;
  requestPath: string | null;
  sessionPrefix: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type ComplianceAuditSummary = {
  total24h: number;
  failedLogins24h: number;
  activeClientSessions: number;
  criticalEvents24h: number;
};

export type ExtraVerificationMethod =
  | "email_otp"
  | "sms_otp"
  | "authenticator"
  | "clearance_code";

export type ClientExtraVerificationConfig = {
  required: boolean;
  noticeTitle: string;
  noticeMessage: string;
  allowEmailOtp: boolean;
  allowSmsOtp: boolean;
  allowAuthenticator: boolean;
  allowClearanceCode: boolean;
  hasActiveClearanceCode: boolean;
  clearanceCodeExpiresAt: string | null;
  updatedByStaffName: string | null;
  updatedAt: string | null;
  lastClearedAt: string | null;
  lastClearedMethod: ExtraVerificationMethod | null;
};

export const DEFAULT_CLIENT_EXTRA_VERIFICATION: ClientExtraVerificationConfig = {
  required: false,
  noticeTitle: "Additional Security Verification Required",
  noticeMessage: "",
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
};

export type ExtraVerificationChallenge = {
  extraVerificationRequired: true;
  mfaAlsoRequired?: boolean;
  noticeTitle: string;
  noticeMessage: string;
  availableMethods: ExtraVerificationMethod[];
  maskedEmail: string | null;
  maskedPhone: string | null;
  deliveryCapabilities: {
    emailReady: boolean;
    smsReady: boolean;
    authenticatorReady: boolean;
    clearanceReady: boolean;
  };
};

export const securityPaths = {
  status: "/api/security/status",
  password: "/api/security/password",
  setup: "/api/security/two-factor/setup",
  confirm: "/api/security/two-factor/confirm",
  disable: "/api/security/two-factor/disable",
  recovery: "/api/security/two-factor/recovery",
  challenge: "/api/security/two-factor/challenge",
  loginVerifySendOtp: "/api/security/login-verification/send-otp",
  loginVerifyComplete: "/api/security/login-verification/verify",
  activity: "/api/security/activity",
  sessions: "/api/security/sessions",
  revokeSession: (prefix: string) => `/api/security/sessions/${encodeURIComponent(prefix)}/revoke`,
  revokeOtherSessions: "/api/security/sessions/revoke-others",
} as const;

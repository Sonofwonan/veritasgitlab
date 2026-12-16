import type { Express } from "express";
import { createServer, type Server } from "http";
import { createHash, randomBytes } from "crypto";
import { storage, type HoldingFixedTermLock } from "./storage";
import { setupAuth } from "./auth";
import { api, errorSchemas, insertPayeeSchema } from "@shared/routes";
import { z } from "zod";
import { type User, accounts, transactions, payees, applications, users, institutionalTransfers, accountSetupTokens, accountOpeningRequests, investments } from "@shared/schema";
import { db, hasDatabaseConfig, pool } from "./db";
import { and, eq, or, desc, sql, inArray } from "drizzle-orm";
import twilio from "twilio";
import passport from "passport";
import { registerFeeRoutes, enrollAccountMaintenanceIfConfigured } from "./fees/routes";
import { moneyToCents } from "@shared/fees";
import { approvePayment, FundsAccessError, fundsAccess, fundsAccessGuard, registerDebtRestrictionNoticeRoutes } from "./funds-access";
import { accountLabel } from "@shared/account-display";
import { registerDisplayCurrencyRoutes } from "./display-currency";
import { BALANCE_CURRENCIES, accountCurrency, clientBalanceCurrency, formatBalance, isBalanceCurrency, type BalanceCurrency } from "@shared/balance-currency";
import { MARKET_UNAVAILABLE } from "@shared/market";
import {
  convertAmountWithFx,
  fetchLiveChart,
  fetchLiveFxRate,
  fetchLiveFxRatesForTarget,
  fetchLiveQuote,
  fetchLiveQuotesBatch,
  normalizeMarketRange,
  normalizeMarketSymbol,
  normalizeQuotePriceAndCurrency,
  searchLiveSymbols,
} from "./market/live-market";
import { syncHoldingsWithLiveMarket } from "./market/valuation";
import { LIQUIDATION_STATUS_UNAVAILABLE } from "@shared/liquidation";
import { loadCashPostingsByTransactionIds, ownedCashHistory } from "./account-history";
import { registerHistoricalBalanceRoutes } from "./historical-balances-routes";
import { resolveEffectiveLiveValuation } from "@shared/client-controls";
import type { ExtraVerificationMethod } from "@shared/security";
import {
  audit,
  getClientExtraVerificationConfig,
  initializeSecurity,
  listClientActiveSessions,
  markSessionRevoked,
  rateLimit,
  recordComplianceAudit,
  registerMemorySecurityUserAdapter,
  resolveEffective2faPolicy,
  revokeSessions,
  safeUser,
  withSecurity,
} from "./security/store";
import { digest, encryptionConfigured, SecurityError } from "./security/crypto";
import { registerSecurityRoutes, securityHandler, securityOrigin } from "./security/routes";
import { registerRecoveryRequests } from "./security/recovery-requests";
import { registerClientSettings } from "./client-settings";
import { destroySession, finishLogin, regenerateSession, saveSession } from "./security/session";
import { institutionalDestinationSchema } from "@shared/institutional-destination";
import { requireAdminRole, setupAdminAuth } from "./admin-auth";
import {
  consumeSellTaxLots,
  ensureWealthAutomationTables,
  recordBuyTaxLot,
  registerWealthAutomationRoutes,
} from "./wealth-automation";
import {
  recordTransactionAudit,
  registerAdminLedgerRoutes,
  reviewApproveClientRequestSchema,
  reviewRejectSchema,
} from "./admin-ledger";
import { ensureAdminDeleteArchiveTable, registerAdminDeleteRoutes } from "./admin-delete";
import {
  generateNumericAccountNumber,
  validateBeneficiaryDetails,
  validateCityName,
  validateDateOfBirthAdult,
  validatePersonName,
  validatePhoneForCountry,
  validatePositiveAmount,
  validateStreetAddress,
  validateStrictEmail,
} from "@shared/banking-validation";
import {
  ensureAdminControlTables,
  getCardsForUser,
  getClientBankingPreferences,
  getClientControlRecord,
  getEffectiveClientControls,
  getMemoryFallbackStores,
  getMemoryUserDetails,
  getMemoryUsersForAdmin,
  getPlatformSettings,
  REFERENCE_MARKET_QUOTES,
  registerAdminControlRoutes,
} from "./admin-controls";
import {
  dispatchNotificationToClient,
  ensureNotificationTables,
  getTransportStatus,
  registerNotificationRoutes,
  sendTransactionApprovedNotification,
  sendTransactionDeclinedNotification,
} from "./notifications";
import {
  buildTransferApprovedMessage,
  buildTransferApprovedSubject,
  buildTransferDeclineMessage,
  buildTransferDeclineSubject,
  formatTransferDetailsBlock,
  isInsufficientBalanceReason,
  notificationChannelSchema,
  type NotificationChannel,
  type TransferNotificationDetails,
} from "@shared/notifications";
import { ensureKycTables, getClientKycBundle, getEffectiveKycStatus, registerKycRoutes } from "./kyc";
import { ensureChatTables, registerChatRoutes, setupChatWebSocket } from "./chat";
import { clearUserSessionArtifacts, purgeAllExpiredSessionArtifacts } from "./session-cleanup";
import { registerAddressLookupRoutes } from "./address-lookup";
import {
  ensureFixedTermTables,
  getFixedTermProductById,
  listClientFixedTermPositions,
  listFixedTermProducts,
  registerFixedTermRoutes,
  setInMemoryFixedTermContext,
} from "./fixed-terms";
import { MIN_FIXED_TERM_MONTHS, addMonthsUtc } from "@shared/fixed-terms";

// Twilio Notification Setup (SMS/WhatsApp)
const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const whatsappNumber = process.env.TWILIO_WHATSAPP_NUMBER;
const adminWhatsappNumber = (process.env.ADMIN_WHATSAPP_NUMBER || "").trim();

const twilioClient = accountSid && authToken ? twilio(accountSid, authToken) : null;

// Send notification for external transfers (not internal transfers between same user's accounts)
async function sendTransferNotification(
  transactionId: number,
  userName: string,
  amount: string,
  fromAccount: string,
  toAccountInfo: string,
  currency: BalanceCurrency = "USD",
  fxNote?: string,
) {
  if (!twilioClient || !whatsappNumber || !adminWhatsappNumber) {
    console.warn('Twilio or ADMIN_WHATSAPP_NUMBER not configured. Skipping transfer WhatsApp notification.');
    return null;
  }

  try {
    const formattedAmt = formatBalance(amount, currency);
    const fxLine = fxNote ? `\nFX: ${fxNote}` : "";
    const message = `Transfer Initiated\n\nUser: ${userName}\nAmount: ${formattedAmt}\nFrom: ${fromAccount}\nTo: ${toAccountInfo}${fxLine}\nRef: TXN-${transactionId}\n\nStatus: Pending (15-30 minutes to process)`;
    
    const result = await twilioClient.messages.create({
      from: `whatsapp:${whatsappNumber}`,
      to: `whatsapp:${adminWhatsappNumber}`,
      body: message,
    });
    
    console.log('Transfer notification sent:', result.sid);
    return result.sid;
  } catch (error: any) {
    console.error('Failed to send notification:', error.message);
    return null;
  }
}

// Manual completion required for external transfers
async function initializeTransferAutoCompletion() {
  // Auto-completion disabled as per requirements. 
  // External transfers now stay 'pending' until manual intervention.
  console.log('Transfer auto-completion scheduler is disabled. External transfers require manual approval.');
}

async function ensureCoreTables(): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    DO $$ BEGIN
      CREATE TYPE transaction_type AS ENUM ('transfer', 'buy', 'sell', 'payment', 'withdrawal', 'fee', 'fee_refund');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
    DO $$ BEGIN
      CREATE TYPE transaction_status AS ENUM ('completed', 'pending', 'failed');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      client_ref TEXT UNIQUE,
      display_currency TEXT NOT NULL DEFAULT 'CAD',
      debt_clearance_required BOOLEAN NOT NULL DEFAULT FALSE,
      debt_payment_account_id INTEGER,
      debt_payment_confirmed_at TIMESTAMP,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password TEXT NOT NULL,
      phone_number TEXT,
      avatar_url TEXT,
      two_factor_enabled BOOLEAN DEFAULT FALSE,
      marketing_emails BOOLEAN DEFAULT TRUE,
      security_alerts BOOLEAN DEFAULT TRUE,
      theme TEXT DEFAULT 'light',
      login_restricted BOOLEAN DEFAULT FALSE,
      login_restriction_message TEXT,
      account_frozen BOOLEAN DEFAULT FALSE,
      freeze_reason TEXT,
      frozen_at TIMESTAMP,
      initial_deposit_status TEXT NOT NULL DEFAULT 'completed',
      selected_initial_deposit TEXT,
      advisor_notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id SERIAL PRIMARY KEY,
      account_number TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      account_type TEXT NOT NULL,
      ownership_structure TEXT,
      display_name TEXT,
      balance NUMERIC NOT NULL DEFAULT 0,
      currency TEXT,
      is_hidden_from_client BOOLEAN NOT NULL DEFAULT FALSE,
      is_frozen BOOLEAN NOT NULL DEFAULT FALSE,
      block_outgoing_transfers BOOLEAN NOT NULL DEFAULT FALSE,
      block_trading BOOLEAN NOT NULL DEFAULT FALSE,
      status_note TEXT,
      is_demo BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS payees (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      account_number TEXT,
      routing_number TEXT,
      bank_name TEXT,
      country TEXT,
      currency TEXT,
      type TEXT NOT NULL DEFAULT 'individual',
      address_line_1 TEXT,
      address_line_2 TEXT,
      city TEXT,
      state_province TEXT,
      postal_code TEXT,
      business_registration_id TEXT,
      contact_person TEXT,
      status TEXT NOT NULL DEFAULT 'pending_approval',
      admin_notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      from_account_id INTEGER,
      to_account_id INTEGER,
      payee_id INTEGER,
      amount NUMERIC NOT NULL,
      description TEXT,
      transaction_type transaction_type NOT NULL,
      status transaction_status NOT NULL DEFAULT 'completed',
      cash_debit_deferred BOOLEAN NOT NULL DEFAULT FALSE,
      entry_origin TEXT NOT NULL DEFAULT 'client',
      created_by_staff_id INTEGER,
      created_by_staff_name TEXT,
      approved_by_staff_id INTEGER,
      approved_by_staff_name TEXT,
      approved_at TIMESTAMP,
      evidence_ref TEXT,
      audit_reason TEXT,
      reversal_of_transaction_id INTEGER,
      replaces_transaction_id INTEGER,
      admin_notes TEXT,
      is_demo BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS investments (
      id SERIAL PRIMARY KEY,
      account_id INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      shares NUMERIC NOT NULL,
      purchase_price NUMERIC NOT NULL,
      current_price NUMERIC,
      fixed_term_product_id INTEGER,
      fixed_term_label TEXT,
      fixed_term_months INTEGER,
      fixed_term_apy NUMERIC,
      fixed_term_start_date TIMESTAMPTZ,
      fixed_term_maturity_date TIMESTAMPTZ,
      fixed_term_locked BOOLEAN NOT NULL DEFAULT FALSE,
      fixed_term_admin_notes TEXT,
      fixed_term_agreed_at TIMESTAMPTZ,
      early_release_status TEXT NOT NULL DEFAULT 'none',
      early_release_reason TEXT,
      early_release_requested_at TIMESTAMPTZ,
      early_release_reviewed_at TIMESTAMPTZ,
      early_release_reviewed_by TEXT,
      early_release_decision_reason TEXT,
      early_withdrawal_allowed BOOLEAN NOT NULL DEFAULT TRUE,
      early_penalty_percent NUMERIC NOT NULL DEFAULT 2.50,
      early_release_penalty_waived BOOLEAN NOT NULL DEFAULT FALSE,
      early_release_penalty_amount NUMERIC,
      early_release_penalty_currency TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS institutional_transfers (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      account_id INTEGER,
      institution_name TEXT NOT NULL,
      institution_country TEXT,
      destination_details TEXT,
      institution_account_number TEXT NOT NULL,
      account_type TEXT NOT NULL,
      transfer_type TEXT NOT NULL,
      transfer_scope TEXT NOT NULL,
      partial_amount NUMERIC,
      portfolio_snapshot TEXT,
      account_holder_type TEXT,
      account_holder_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      estimated_completion_date TIMESTAMP,
      admin_notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS applications (
      id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      date_of_birth TEXT NOT NULL,
      nationality TEXT,
      address TEXT,
      city TEXT,
      country TEXT,
      employment_status TEXT,
      annual_income TEXT,
      investment_experience TEXT,
      risk_tolerance TEXT,
      investment_goal TEXT,
      initial_deposit TEXT,
      source_of_funds TEXT,
      preferred_currency TEXT DEFAULT 'CAD',
      password TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  if (!hasDatabaseConfig) {
    const stores = getMemoryFallbackStores();
    setInMemoryFixedTermContext({
      users: stores.users,
      accounts: stores.accounts,
      transactions: stores.transactions,
      investments: stores.investments,
      nextTransactionId: stores.nextTransactionId,
    });
    registerMemorySecurityUserAdapter({
      getUser: (userId) => stores.users.get(userId),
      updateUser: (userId, patch) => {
        const existing = stores.users.get(userId);
        if (existing) {
          stores.users.set(userId, { ...existing, ...patch });
        }
      },
    });
  }

  await ensureCoreTables();
  await initializeSecurity();
  console.log(encryptionConfigured() ? "Authenticator encryption is configured." :
    "Authenticator setup is disabled until MFA_ENCRYPTION_KEY is configured.");
  const { hashPassword, authenticateWsClient } = setupAuth(app);

  // Ensure new columns exist (safe on every startup)
  if (hasDatabaseConfig) {
    try {
      await pool.query(`
        DO $$ BEGIN
          ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'fee';
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        DO $$ BEGIN
          ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'fee_refund';
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        ALTER TABLE users
          ADD COLUMN IF NOT EXISTS login_restricted BOOLEAN DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS login_restriction_message TEXT,
          ADD COLUMN IF NOT EXISTS display_currency TEXT NOT NULL DEFAULT 'CAD',
          ADD COLUMN IF NOT EXISTS debt_clearance_required BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS debt_payment_account_id INTEGER,
          ADD COLUMN IF NOT EXISTS debt_payment_confirmed_at TIMESTAMP,
          ADD COLUMN IF NOT EXISTS initial_deposit_status TEXT NOT NULL DEFAULT 'completed',
          ADD COLUMN IF NOT EXISTS selected_initial_deposit TEXT;
        ALTER TABLE payees
          ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending_approval',
          ADD COLUMN IF NOT EXISTS admin_notes TEXT,
          ADD COLUMN IF NOT EXISTS country TEXT,
          ADD COLUMN IF NOT EXISTS currency TEXT,
          ADD COLUMN IF NOT EXISTS address_line_1 TEXT,
          ADD COLUMN IF NOT EXISTS address_line_2 TEXT,
          ADD COLUMN IF NOT EXISTS city TEXT,
          ADD COLUMN IF NOT EXISTS state_province TEXT,
          ADD COLUMN IF NOT EXISTS postal_code TEXT,
          ADD COLUMN IF NOT EXISTS business_registration_id TEXT,
          ADD COLUMN IF NOT EXISTS contact_person TEXT;
        ALTER TABLE accounts
          ADD COLUMN IF NOT EXISTS currency TEXT,
          ADD COLUMN IF NOT EXISTS is_hidden_from_client BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS block_outgoing_transfers BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS block_trading BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS status_note TEXT;
        ALTER TABLE transactions
          ADD COLUMN IF NOT EXISTS admin_notes TEXT;
        ALTER TABLE institutional_transfers
          ADD COLUMN IF NOT EXISTS portfolio_snapshot TEXT;
        ALTER TABLE institutional_transfers
          ALTER COLUMN account_id DROP NOT NULL;
        ALTER TABLE institutional_transfers
          ADD COLUMN IF NOT EXISTS account_holder_type TEXT;
        ALTER TABLE institutional_transfers
          ADD COLUMN IF NOT EXISTS account_holder_name TEXT;
        ALTER TABLE users
          ADD COLUMN IF NOT EXISTS account_frozen BOOLEAN DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS freeze_reason TEXT,
          ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMP;
        ALTER TABLE applications
          ADD COLUMN IF NOT EXISTS preferred_currency TEXT DEFAULT 'CAD';
        ALTER TABLE applications ALTER COLUMN password DROP NOT NULL;
        CREATE TABLE IF NOT EXISTS account_setup_tokens (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          purpose TEXT NOT NULL DEFAULT 'activation',
          expires_at TIMESTAMP NOT NULL,
          consumed_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT NOW()
        );
        ALTER TABLE account_setup_tokens
          ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'activation';
        CREATE INDEX IF NOT EXISTS account_setup_tokens_user_id_idx ON account_setup_tokens(user_id);
        CREATE TABLE IF NOT EXISTS account_opening_requests (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL,
          account_type TEXT NOT NULL,
          requested_display_name TEXT,
          ownership_structure TEXT NOT NULL,
          investment_objective TEXT NOT NULL,
          risk_tolerance TEXT NOT NULL,
          funding_source TEXT NOT NULL,
          expected_initial_funding TEXT NOT NULL,
          jurisdiction TEXT NOT NULL,
          additional_notes TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          admin_notes TEXT,
          created_account_id INTEGER,
          reviewed_by_staff_name TEXT,
          reviewed_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS account_opening_requests_user_id_idx ON account_opening_requests(user_id);
      `);
    } catch (err) {
      console.error("[startup] Core schema column alignment error:", err);
      throw err;
    }
    // New request fields must be available; do not silently start with a schema
    // that cannot persist or read international destinations.
    await pool.query(`ALTER TABLE institutional_transfers
      ADD COLUMN IF NOT EXISTS institution_country TEXT,
      ADD COLUMN IF NOT EXISTS destination_details TEXT`);
  }

  const INACTIVITY_LIMIT_MS = 25 * 60 * 1000;

  // Middleware to protect routes — enforces 25-minute inactivity timeout + freeze check
  const requireAuth = async (req: any, res: any, next: any) => {
    if (!req.isAuthenticated()) return res.status(401).send();
    const lastActivity = req.session?.lastActivity;
    if (lastActivity && Date.now() - lastActivity > INACTIVITY_LIMIT_MS) {
      const user = req.user as User | undefined;
      if (req.sessionID) {
        await markSessionRevoked(req.sessionID).catch(() => {});
      }
      if (user?.id) {
        await audit(pool, user.id, "session_expired_inactivity", {
          req,
          category: "session",
          outcome: "denied",
          severity: "info",
          actorType: "system",
          actorLabel: user.clientRef || user.name,
          targetClientRef: user.clientRef ?? null,
        }).catch(() => {});
        await clearUserSessionArtifacts(pool, user.id).catch(() => {});
      }
      await destroySession(req).catch(() => {});
      return res.status(401).json({ message: "Session expired due to inactivity" });
    }
    if ((req.user as any)?.accountFrozen) {
      return res.status(423).json({ message: "ACCOUNT_FROZEN", freezeReason: (req.user as any).freezeReason });
    }
    return next();
  };

  // Existing protected writes also block on active liquidation. Request-only
  // institutional submissions must verify status without changing their existing
  // rules for a successfully verified status.
  const LIQUIDATION_ACTIVE_STATUSES = ["liquidating", "approved", "transfer_out"];
  const liquidationGuard = (blockActive: boolean) => async (req: any, res: any, next: any) => {
    try {
      const userId = (req.user as User).id;
      const transfers = await db
        .select({ status: institutionalTransfers.status })
        .from(institutionalTransfers)
        .where(eq(institutionalTransfers.userId, userId));
      const hasActive = transfers.some(t => LIQUIDATION_ACTIVE_STATUSES.includes(t.status ?? ""));
      if (blockActive && hasActive) {
        return res.status(423).json({
          message: "LIQUIDATION_IN_PROGRESS",
          detail: "This account is currently under an active portfolio liquidation. All transactions, investments, and account changes are suspended until the transfer is complete.",
        });
      }
    } catch (_) {
      return res.set("Cache-Control", "no-store").status(503).json(LIQUIDATION_STATUS_UNAVAILABLE);
    }
    return next();
  };
  const requireNoLiquidation = liquidationGuard(true);
  const requireLiquidationVerification = liquidationGuard(false);

  const INVESTMENT_ACCOUNT_TYPES = new Set([
    "Brokerage Account",
    "Traditional IRA",
    "Roth IRA",
    "401(k) / 403(b)",
    "529 Savings Plan",
    "Trust Account",
  ]);
  const requireFundsAccess = fundsAccessGuard(pool);
  const requireFundsAccessOrDeposit = fundsAccessGuard(pool, true);

  const isUnactivatedClient = (u: any) =>
    u?.initialDepositStatus === "required" || u?.initialDepositStatus === "pending_review";
  const requireActivatedClient = async (req: any, res: any, next: any) => {
    try {
      if (isUnactivatedClient(req.user)) {
        const kycStatus = await getEffectiveKycStatus(pool, (req.user as User).id);
        if (kycStatus !== "verified") {
          return res.status(403).json({
            message: "Complete KYC verification and your initial deposit to activate your account.",
            code: "KYC_REQUIRED",
          });
        }
        return res.status(403).json({
          message: "Complete your initial deposit to activate your account.",
          code: "INITIAL_DEPOSIT_REQUIRED",
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };

  const { requireAdmin, requireIdentifiedStaff } = await setupAdminAuth(app, pool);
  registerAdminLedgerRoutes(app, pool, requireAdmin, requireIdentifiedStaff);

  await registerFeeRoutes(app, pool, requireAdmin, requireAuth, {
    enableAutoEnforcement: true,
    enableScheduler: true,
  });
  await registerHistoricalBalanceRoutes(app, pool, requireAdmin);
  await registerDisplayCurrencyRoutes(app, pool, requireAdmin);
  registerDebtRestrictionNoticeRoutes(app, pool, requireAdmin);

  // Auth Routes
  registerSecurityRoutes(app);
  await registerRecoveryRequests(app, requireAuth, requireAdmin);
  await registerClientSettings(app, requireAuth);
  await ensureAdminDeleteArchiveTable(pool);
  registerAdminDeleteRoutes(app, pool, requireAdmin);
  await ensureAdminControlTables(pool);
  registerAdminControlRoutes(app, pool, requireAdmin, requireAuth, {
    requireActivatedClient,
    requireFundsAccess,
    requireNoLiquidation,
  });
  await ensureNotificationTables(pool);
  registerNotificationRoutes(app, pool, requireAdmin, requireAuth);
  await ensureChatTables(pool);
  registerChatRoutes(app, pool, requireAdmin, requireAuth, async () => {
    await purgeAllExpiredSessionArtifacts(pool);
  });
  setupChatWebSocket(httpServer, authenticateWsClient);
  await ensureKycTables(pool);
  registerKycRoutes(app, pool, requireAdmin, requireAuth);
  await ensureFixedTermTables(pool);
  registerFixedTermRoutes(app, pool, requireAdmin, requireAuth, {
    requireActivatedClient,
    requireFundsAccess,
    requireNoLiquidation,
  });
  await ensureWealthAutomationTables(pool);
  registerWealthAutomationRoutes(app, pool, {
    requireAdmin,
    requireAdminRole,
    requireAuth,
    requireActivatedClient,
    requireFundsAccess,
    requireNoLiquidation,
  });
  app.post(api.auth.register.path, (_req, res) => {
    res.status(410).json({
      message: "Direct registration is disabled. Submit an application and wait for approval.",
    });
  });

  app.post(api.auth.login.path, securityOrigin, securityHandler(async (req, res) => {
    const credentials = api.auth.login.input.parse(req.body);
    await rateLimit(`password-login-ip:${req.ip}`, 300);
    await rateLimit(`password-login-user:${credentials.userId.trim().toLowerCase()}`, 10);
    let user: User;
    try {
      user = await new Promise<User>((resolve, reject) => {
        passport.authenticate("local", (error: unknown, found: User | false, info: { message?: string }) => {
          if (error) return reject(error);
          if (!found) return reject(new SecurityError(401, info?.message || "Invalid credentials"));
          resolve(found);
        })(req, res, (error: unknown) => reject(error || new Error("Authentication failed")));
      });
    } catch (err) {
      const attemptedRef = credentials.userId.trim().slice(0, 64);
      const matched = await storage.getUserByClientRef(attemptedRef).catch(() => undefined);
      const reason = err instanceof SecurityError ? err.message : "Invalid credentials";
      if (matched) {
        await audit(pool, matched.id, "login_failed", {
          req,
          category: "auth",
          outcome: reason === "ACCOUNT_FROZEN" ? "denied" : "failed",
          severity: "warning",
          actorType: "client",
          actorLabel: matched.clientRef || matched.name,
          targetClientRef: matched.clientRef ?? null,
          metadata: { reason: reason === "ACCOUNT_FROZEN" ? "account_frozen" : "authentication_failed" },
        });
      } else {
        await recordComplianceAudit({
          req,
          category: "auth",
          action: "login_failed",
          outcome: "failed",
          severity: "warning",
          actorType: "client",
          actorLabel: attemptedRef || "Unknown",
          targetClientRef: attemptedRef || null,
          metadata: { reason: "unknown_client_ref" },
        });
      }
      throw err;
    }
    const state = await withSecurity(user.id, async (client, security, current) => {
      if (user.password !== current.password) throw new SecurityError(401, "Please sign in again.");
      await audit(client, user.id, security.mfa_enabled ? "password_verified_for_mfa" : "password_sign_in", {
        req,
        category: "auth",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { mfaRequired: Boolean(security.mfa_enabled) },
      });
      return security;
    });

    const extraConfig = await getClientExtraVerificationConfig(user.id);
    if (extraConfig.required) {
      await regenerateSession(req);
      const transport = await getTransportStatus(pool);
      const emailReady = Boolean(transport.envStatus.smtpReady && user.email);
      const smsReady = Boolean((transport.envStatus.twilioSmsReady || transport.envStatus.twilioWhatsappReady) && user.phoneNumber);
      const authenticatorReady = Boolean(state.mfa_enabled);
      const clearanceReady = Boolean(extraConfig.hasActiveClearanceCode);

      const availableMethods: ExtraVerificationMethod[] = [];
      if (extraConfig.allowEmailOtp) availableMethods.push("email_otp");
      if (extraConfig.allowSmsOtp) availableMethods.push("sms_otp");
      if (extraConfig.allowAuthenticator && authenticatorReady) availableMethods.push("authenticator");
      if (extraConfig.allowClearanceCode) availableMethods.push("clearance_code");
      if (availableMethods.length === 0) availableMethods.push("clearance_code");

      const maskEmail = (e?: string | null) => {
        if (!e || !e.includes("@")) return null;
        const [local, domain] = e.split("@");
        return `${local.slice(0, 2)}***@${domain}`;
      };
      const maskPhone = (p?: string | null) => {
        if (!p) return null;
        const clean = p.trim();
        return clean.length > 4 ? `***${clean.slice(-4)}` : clean;
      };

      const policy = await resolveEffective2faPolicy(user.id);
      req.session.pendingExtraVerification = {
        userId: user.id,
        version: state.version,
        passwordStamp: digest(user.password),
        expiresAt: Date.now() + 15 * 60 * 1000,
        attempts: 0,
        mfaAlsoRequired: Boolean(state.mfa_enabled),
      };
      await saveSession(req);
      return void res.status(202).json({
        extraVerificationRequired: true,
        mfaAlsoRequired: Boolean(state.mfa_enabled),
        noticeTitle: extraConfig.noticeTitle,
        noticeMessage: extraConfig.noticeMessage,
        availableMethods,
        maskedEmail: maskEmail(user.email),
        maskedPhone: maskPhone(user.phoneNumber),
        serverTime: new Date().toISOString(),
        totpToleranceSeconds: policy.totpToleranceSeconds,
        deliveryCapabilities: {
          emailReady,
          smsReady,
          authenticatorReady,
          clearanceReady,
        },
      });
    }

    if (state.mfa_enabled) {
      await regenerateSession(req);
      const policy = await resolveEffective2faPolicy(user.id);
      const challengeTtlMinutes = Math.max(1, Number(policy.challengeTtlMinutes || 5));
      req.session.pendingMfa = {
        userId: user.id, version: state.version, passwordStamp: digest(user.password),
        expiresAt: Date.now() + challengeTtlMinutes * 60 * 1000, attempts: 0,
      };
      await saveSession(req);
      return void res.status(202).json({
        mfaRequired: true,
        serverTime: new Date().toISOString(),
        totpToleranceSeconds: policy.totpToleranceSeconds,
      });
    }
    await finishLogin(req, user, state.version, false);
    res.json(await safeUser(user));
  }));

  app.post(api.auth.logout.path, securityHandler(async (req, res) => {
    const user = req.isAuthenticated() ? (req.user as User) : null;
    if (user) {
      await audit(pool, user.id, "client_logout", {
        req,
        category: "auth",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
      });
    }
    await destroySession(req);
    if (user) {
      await clearUserSessionArtifacts(pool, user.id).catch(() => {});
    }
    res.clearCookie("connect.sid", { path: "/" });
    res.status(200).send();
  }));

  app.get(api.auth.me.path, securityHandler(async (req, res) => {
    if (req.isAuthenticated()) {
      res.status(200).json(await safeUser(req.user as User));
    } else {
      res.status(401).send();
    }
  }));

  app.patch("/api/user", requireAuth, requireNoLiquidation, async (req, res) => {
    if (Object.keys(req.body).some(key => /password|two.?factor|mfa|secret|recovery|authVersion/i.test(key))) {
      return res.status(403).json({ message: "Use Security settings to change your password or two-factor authentication." });
    }
    if (["debtClearanceRequired", "debtPaymentAccountId", "debtPaymentConfirmedAt"].some(key => key in req.body)) {
      return res.status(403).json({ message: "Funds access policy cannot be changed by the client" });
    }
    // Currency is an explicitly authorized designation, not a self-service
    // preference: changing a symbol does not convert the underlying ledger.
    if (Object.prototype.hasOwnProperty.call(req.body, "displayCurrency")) {
      return res.status(403).json({ message: "Balance display currency cannot be changed through client profile settings" });
    }
    if (["email", "phoneNumber", "name"].some(key => key in req.body)) {
      return res.status(403).json({ message: "Use Personal details to update contact information. Contact your advisor for a legal-name change." });
    }
    try {
      const profile = z.object({
        marketingEmails: z.boolean().optional(),
        securityAlerts: z.boolean().optional(),
        theme: z.enum(["light", "dark", "system"]).optional(),
      }).strict().parse(req.body);
      const actor = req.user as User;
      const controls = await getEffectiveClientControls(pool, actor.id);
      if (controls.effective.lockSecurityPreferences && profile.securityAlerts !== undefined && profile.securityAlerts !== actor.securityAlerts) {
        return res.status(403).json({ message: "Security alert preferences are locked by your administrator." });
      }
      if (controls.effective.lockClientThemeAndFont && profile.theme !== undefined && profile.theme !== actor.theme) {
        return res.status(403).json({ message: "Portal theme preferences are managed by your administrator." });
      }
      const user = await storage.updateUser(actor.id, profile);
      await audit(pool, actor.id, "portal_preferences_updated", {
        req,
        category: "kyc_profile",
        actorType: "client",
        actorLabel: actor.clientRef || actor.name,
        targetClientRef: actor.clientRef ?? null,
        metadata: profile,
      });
      res.json(await safeUser(user));
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Failed to update profile" });
    }
  });

  // Account Routes
  const excludeHiddenManualBalanceAdjustments = sql`NOT (
    COALESCE(${transactions.adminNotes}, '') ILIKE 'Manual admin balance adjustment%'
    OR COALESCE(${transactions.description}, '') = 'Manual admin balance adjustment'
    OR COALESCE(${transactions.auditReason}, '') = 'Manual admin balance adjustment'
    OR EXISTS (
      SELECT 1 FROM transaction_audit_trail tat
      WHERE tat.transaction_id = ${transactions.id}
        AND tat.action = 'manual_balance_adjusted'
    )
  )`;

  app.get("/api/transactions", requireAuth, async (req, res) => {
    try {
      const userId = (req.user as User).id;
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canViewTransactions) {
        return res.status(403).json({ message: "Transaction history is currently hidden by your administrator." });
      }
      const ledger = await db.select().from(transactions)
        .where(and(
          sql`EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=${userId}
            AND COALESCE(a.is_hidden_from_client, FALSE) = FALSE
            AND (a.id=${transactions.fromAccountId} OR a.id=${transactions.toAccountId}))`,
          excludeHiddenManualBalanceAdjustments,
        ))
        .orderBy(desc(transactions.createdAt),desc(transactions.id));
      res.json(await ownedCashHistory(pool, userId, ledger));
    } catch {
      res.status(500).json({ message:"Failed to fetch portfolio transactions" });
    }
  });

  app.get("/api/accounts/:id/transactions", requireAuth, async (req, res) => {
    try {
      const userId = (req.user as User).id;
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canViewTransactions) {
        return res.status(403).json({ message: "Transaction history is currently hidden by your administrator." });
      }
      const accountId = parseInt(req.params.id);
      const account = await storage.getAccount(accountId);
      if (!account || account.userId !== userId || (account as any).isHiddenFromClient) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      
      const allTransactions = await db.select()
        .from(transactions)
        .where(
          and(
            or(
              eq(transactions.fromAccountId, accountId),
              eq(transactions.toAccountId, accountId)
            ),
            excludeHiddenManualBalanceAdjustments,
          )
        )
        .orderBy(desc(transactions.createdAt), desc(transactions.id));
      
      res.json(await ownedCashHistory(pool, userId, allTransactions, accountId));
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Failed to fetch transactions" });
    }
  });

  app.get(api.accounts.list.path, requireAuth, async (req, res) => {
    const accountsList = await storage.getAccounts((req.user as User).id);
    res.json(accountsList.filter((a: any) => !a.isHiddenFromClient));
  });
  app.get("/api/funds-access", requireAuth, async (req, res) => {
    try { res.json(await fundsAccess(pool, (req.user as User).id)); }
    catch { res.status(503).json({ message: "Funds access status unavailable" }); }
  });

  app.get("/api/fx/rate", requireAuth, async (req, res) => {
    try {
      const parsed = z
        .object({
          from: z.enum(BALANCE_CURRENCIES),
          to: z.enum(BALANCE_CURRENCIES),
          amount: z.union([z.string(), z.number()]).optional(),
        })
        .parse({
          from: typeof req.query.from === "string" ? req.query.from.toUpperCase() : undefined,
          to: typeof req.query.to === "string" ? req.query.to.toUpperCase() : undefined,
          amount: req.query.amount,
        });

      const rate = await fetchLiveFxRate(parsed.from, parsed.to);
      const rawAmt = parsed.amount !== undefined && String(parsed.amount).trim() !== ""
        ? Number(String(parsed.amount).replace(/,/g, "").trim())
        : null;
      const convertedAmount =
        rate !== null && rawAmt !== null && Number.isFinite(rawAmt) && rawAmt >= 0
          ? Number((rawAmt * rate).toFixed(2))
          : null;

      res.set("Cache-Control", "no-store").json({
        from: parsed.from,
        to: parsed.to,
        rate,
        convertedAmount,
        available: rate !== null && Number.isFinite(rate) && rate > 0,
      });
    } catch (err: any) {
      res.status(400).json({ message: err?.issues?.[0]?.message || err?.message || "Invalid FX rate query" });
    }
  });

  app.post(api.accounts.create.path, requireAuth, (_req, res) => {
    return res.status(403).json({
      message: "Direct account creation is disabled. Please submit a formal Account Opening Request for compliance and administrative review.",
    });
  });

  const OWNERSHIP_STRUCTURES = [
    "Individual",
    "Joint Tenants with Rights of Survivorship",
    "Trust / Fiduciary",
    "Corporate / Entity",
  ] as const;
  const INVESTMENT_OBJECTIVES = [
    "Capital Preservation",
    "Balanced Income & Growth",
    "Long-Term Growth",
    "Aggressive Growth",
    "Tax-Advantaged Retirement",
  ] as const;
  const RISK_TOLERANCES = ["Conservative", "Moderate", "Growth", "Aggressive"] as const;
  const FUNDING_SOURCES = [
    "Wire / Bank Transfer",
    "Internal Portfolio Transfer",
    "Institutional Rollover / ACAT",
    "Employment / Earned Income",
    "Business / Trust Distribution",
  ] as const;
  const EXPECTED_INITIAL_FUNDING_TIERS = [
    "$1,000 – $10,000",
    "$10,000 – $50,000",
    "$50,000 – $250,000",
    "$250,000 – $1,000,000",
    "$1,000,000+",
  ] as const;
  const JURISDICTIONS = [
    "Canada",
    "United Kingdom",
    "United States",
    "European Union",
    "Other",
  ] as const;

  const clientAccountOpeningRequestSchema = z.object({
    accountType: z.string().refine((val) => INVESTMENT_ACCOUNT_TYPES.has(val), {
      message: "Please select a valid investment or retirement account type.",
    }),
    requestedDisplayName: z.string().trim().max(80, "Account designation must be 80 characters or fewer").optional().or(z.literal("")),
    ownershipStructure: z.enum(OWNERSHIP_STRUCTURES),
    investmentObjective: z.enum(INVESTMENT_OBJECTIVES),
    riskTolerance: z.enum(RISK_TOLERANCES),
    fundingSource: z.enum(FUNDING_SOURCES),
    expectedInitialFunding: z.enum(EXPECTED_INITIAL_FUNDING_TIERS),
    jurisdiction: z.enum(JURISDICTIONS),
    additionalNotes: z.string().trim().max(1000, "Additional notes must be 1000 characters or fewer").optional().or(z.literal("")),
    clientDeclarationAccepted: z.literal(true, {
      errorMap: () => ({ message: "Please confirm the institutional account opening attestation." }),
    }),
  });

  app.get("/api/account-requests", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const userId = (req.user as User).id;
      const { rows } = await pool.query(
        `SELECT r.id,
                r.user_id AS "userId",
                r.account_type AS "accountType",
                r.requested_display_name AS "requestedDisplayName",
                r.ownership_structure AS "ownershipStructure",
                r.investment_objective AS "investmentObjective",
                r.risk_tolerance AS "riskTolerance",
                r.funding_source AS "fundingSource",
                r.expected_initial_funding AS "expectedInitialFunding",
                r.jurisdiction,
                r.additional_notes AS "additionalNotes",
                r.status,
                r.admin_notes AS "adminNotes",
                r.created_account_id AS "createdAccountId",
                a.account_number AS "createdAccountNumber",
                COALESCE(NULLIF(a.display_name, ''), a.account_type) AS "createdAccountLabel",
                r.reviewed_at AS "reviewedAt",
                r.created_at AS "createdAt"
         FROM account_opening_requests r
         LEFT JOIN accounts a ON a.id = r.created_account_id AND a.user_id = r.user_id
         WHERE r.user_id = $1
         ORDER BY r.id DESC`,
        [userId],
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Failed to load account opening requests" });
    }
  });

  app.post("/api/account-requests", requireAuth, requireActivatedClient, requireFundsAccess, requireNoLiquidation, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const userId = (req.user as User).id;
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canOpenAccounts) {
        return res.status(403).json({ message: "New account requests are currently disabled by your advisor." });
      }
      const input = clientAccountOpeningRequestSchema.parse(req.body);
      const requestedDisplayName = input.requestedDisplayName?.trim() || null;
      const additionalNotes = input.additionalNotes?.trim() || null;

      if (controls.effective.autoApproveAccountRequests) {
        if (!hasDatabaseConfig) {
          return res.status(503).json({ message: "Account provisioning requires an active database connection." });
        }
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          let newAccountNumber = generateNumericAccountNumber();
          for (let attempt = 0; attempt < 8; attempt++) {
            const dupRes = await client.query(`SELECT id FROM accounts WHERE account_number = $1 LIMIT 1`, [newAccountNumber]);
            if (dupRes.rowCount === 0) break;
            newAccountNumber = generateNumericAccountNumber();
          }
          const { rows: [newAccount] } = await client.query(
            `INSERT INTO accounts (user_id, account_number, account_type, ownership_structure, display_name, balance, is_demo)
             VALUES ($1, $2, $3, $4, $5, '0.00', FALSE)
             RETURNING id, account_number AS "accountNumber", account_type AS "accountType", display_name AS "displayName"`,
            [userId, newAccountNumber, input.accountType, input.ownershipStructure || null, requestedDisplayName],
          );
          const { rows: [createdRequest] } = await client.query(
            `INSERT INTO account_opening_requests (
               user_id, account_type, requested_display_name, ownership_structure,
               investment_objective, risk_tolerance, funding_source, expected_initial_funding,
               jurisdiction, additional_notes, status, created_account_id,
               reviewed_by_staff_name, reviewed_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'approved', $11, 'Automated Client Policy', NOW())
             RETURNING id,
                       user_id AS "userId",
                       account_type AS "accountType",
                       requested_display_name AS "requestedDisplayName",
                       ownership_structure AS "ownershipStructure",
                       investment_objective AS "investmentObjective",
                       risk_tolerance AS "riskTolerance",
                       funding_source AS "fundingSource",
                       expected_initial_funding AS "expectedInitialFunding",
                       jurisdiction,
                       additional_notes AS "additionalNotes",
                       status,
                       admin_notes AS "adminNotes",
                       created_account_id AS "createdAccountId",
                       reviewed_at AS "reviewedAt",
                       created_at AS "createdAt"`,
            [
              userId,
              input.accountType,
              requestedDisplayName,
              input.ownershipStructure,
              input.investmentObjective,
              input.riskTolerance,
              input.fundingSource,
              input.expectedInitialFunding,
              input.jurisdiction,
              additionalNotes,
              newAccount.id,
            ],
          );
          await client.query("COMMIT");
          await enrollAccountMaintenanceIfConfigured(newAccount.id);
          await audit(pool, userId, "account_request_auto_approved", {
            req,
            category: "account",
            outcome: "success",
            actorType: "system",
            actorLabel: (req.user as User).clientRef || (req.user as User).name,
            targetClientRef: (req.user as User).clientRef ?? null,
            metadata: {
              requestId: createdRequest.id,
              accountId: newAccount.id,
              accountType: input.accountType,
              autoApproved: true,
            },
          });
          return res.status(201).json({
            ...createdRequest,
            createdAccountNumber: newAccount.accountNumber,
            createdAccountLabel: newAccount.displayName || newAccount.accountType,
          });
        } catch (txErr) {
          await client.query("ROLLBACK").catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }
      }

      const [created] = await db
        .insert(accountOpeningRequests)
        .values({
          userId,
          accountType: input.accountType,
          requestedDisplayName,
          ownershipStructure: input.ownershipStructure,
          investmentObjective: input.investmentObjective,
          riskTolerance: input.riskTolerance,
          fundingSource: input.fundingSource,
          expectedInitialFunding: input.expectedInitialFunding,
          jurisdiction: input.jurisdiction,
          additionalNotes,
          status: "pending",
        })
        .returning();
      res.status(201).json(created);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid account opening request" });
      }
      res.status(400).json({ message: err?.message || "Failed to submit account opening request" });
    }
  });

  app.delete(`${api.accounts.get.path}`, requireAuth, requireFundsAccess, requireNoLiquidation, async (req, res) => {
    try {
      const user = req.user as User;
      const userId = user.id;
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canCloseOwnAccounts) {
        return res.status(403).json({
          message: "Self-service account closure is disabled for your profile. Please contact Veritas Support.",
        });
      }
      const id = z.coerce.number().int().positive().safeParse(req.params.id);
      if (!id.success) {
        return res.status(400).json({ message: "Invalid account identifier." });
      }
      const account = await storage.getAccount(id.data);
      if (!account || account.userId !== userId || (account as any).isHiddenFromClient) {
        return res.status(404).json({ message: "Account not found." });
      }
      if ((account as any).isFrozen) {
        return res.status(403).json({ message: "Frozen accounts cannot be closed. Contact Veritas Support." });
      }
      if (moneyToCents(String(account.balance || "0")) !== 0n) {
        return res.status(400).json({
          message: "Account balance must be exactly 0.00 before closing. Transfer remaining funds first.",
        });
      }
      const accountInvestments = await storage.getInvestments(id.data);
      if (accountInvestments.some((inv) => Number(inv.shares || 0) > 0.0001)) {
        return res.status(400).json({
          message: "Liquidate or transfer all investment holdings before closing this account.",
        });
      }
      const fixedPositions = await listClientFixedTermPositions(pool, userId);
      if (
        fixedPositions.some(
          (pos) =>
            pos.accountId === id.data &&
            ["active", "matured", "early_exit_requested"].includes(pos.status),
        )
      ) {
        return res.status(400).json({
          message: "Redeem or release active fixed-term custody positions before closing this account.",
        });
      }
      await storage.deleteAccount(id.data, userId);
      await audit(pool, userId, "account_closed_by_client", {
        req,
        category: "admin_control",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: {
          accountId: id.data,
          accountType: account.accountType,
          accountNumber: account.accountNumber,
        },
      });
      res.status(204).send();
    } catch (err) {
      res.status(500).json({ message: "Failed to delete account" });
    }
  });

  // Transaction Routes
  app.post(api.transactions.transfer.path, requireAuth, requireFundsAccessOrDeposit, requireNoLiquidation, async (req, res) => {
    try {
      const { fromAccountId, toAccountId, amount: rawAmount, fundingMethod, senderBankName, senderReference, notes } =
        api.transactions.transfer.input.parse(req.body);

      const amtCheck = validatePositiveAmount(rawAmount, { label: "Transfer amount" });
      if (!amtCheck.valid) {
        return res.status(400).json({ message: amtCheck.message });
      }
      const cleanAmount = amtCheck.canonical;

      // Handle special case for external / initial deposit (requires verified KYC first, then admin verification)
      if (fromAccountId === -1) {
        if (isUnactivatedClient(req.user)) {
          const kycStatus = await getEffectiveKycStatus(pool, (req.user as User).id);
          if (kycStatus !== "verified") {
            return res.status(403).json({
              message: "Complete KYC verification before submitting your initial deposit.",
              code: "KYC_REQUIRED",
            });
          }
        }
        const toAccount = await storage.getAccount(toAccountId);
        if (!toAccount || toAccount.userId !== (req.user as User).id) {
          return res.status(403).json({ message: "Unauthorized destination account" });
        }

        const methodLabel = fundingMethod?.trim() || "Bank Wire / External Funding";
        const bankPart = senderBankName?.trim() ? ` from ${senderBankName.trim()}` : "";
        const refPart = senderReference?.trim() ? ` · Ref: ${senderReference.trim()}` : "";
        const notesPart = notes?.trim() ? ` · ${notes.trim()}` : "";
        const depositDescription = `Initial / Funding Deposit (${methodLabel}${bankPart}) to ${accountLabel(toAccount)}${refPart}${notesPart}`.slice(0, 250);

        const transaction = await db.transaction(async (tx) => {
          const [t] = await tx.insert(transactions).values({
            toAccountId,
            amount: cleanAmount,
            description: depositDescription,
            transactionType: 'transfer',
            status: 'pending',
            entryOrigin: 'client',
            evidenceRef: senderReference?.trim() || null,
            isDemo: false,
          }).returning();

          await tx
            .update(users)
            .set({ initialDepositStatus: "pending_review" })
            .where(and(eq(users.id, (req.user as User).id), eq(users.initialDepositStatus, "required")));

          return t;
        });
        await recordTransactionAudit(pool, {
          transactionId: transaction?.id ?? null,
          entryOrigin: "client",
          action: "client_submitted",
          actorType: "client",
          actorName: (req.user as User).name,
          evidenceRef: senderReference?.trim() || null,
          reason: `Client initiated deposit (${methodLabel}) to ${accountLabel(toAccount)}`,
        });
        await audit(pool, (req.user as User).id, "initial_deposit_submitted", {
          req,
          category: "money_movement",
          outcome: "pending_review",
          actorType: "client",
          actorLabel: (req.user as User).clientRef || (req.user as User).name,
          targetClientRef: (req.user as User).clientRef ?? null,
          metadata: { amount: cleanAmount, method: methodLabel, toAccountId },
        });
        return res.status(201).json(transaction);
      }

      if (isUnactivatedClient(req.user)) {
        return res.status(403).json({
          message: "Complete your initial deposit to activate your account.",
          code: "INITIAL_DEPOSIT_REQUIRED",
        });
      }

      // Verify ownership of fromAccount & per-account transfer locks
      const fromAccount = await storage.getAccount(fromAccountId);
      if (!fromAccount || fromAccount.userId !== (req.user as User).id || (fromAccount as any).isHiddenFromClient) {
        return res.status(403).json({ message: "Unauthorized source account" });
      }
      if ((fromAccount as any).isFrozen) {
        return res.status(423).json({ message: "This account is currently frozen by compliance and cannot move funds." });
      }
      if ((fromAccount as any).blockOutgoingTransfers) {
        return res.status(403).json({ message: "Outgoing transfers are blocked on this account." });
      }
      const destAccount = await storage.getAccount(toAccountId);
      if (!destAccount || (destAccount as any).isHiddenFromClient) {
        return res.status(404).json({ message: "Destination account not found" });
      }
      if ((destAccount as any).isFrozen) {
        return res.status(423).json({ message: "The destination account is currently frozen." });
      }

      const transferControls = await getEffectiveClientControls(pool, (req.user as User).id);
      if (!transferControls.effective.canTransferInternal) {
        return res.status(403).json({ message: "Account transfers are currently disabled for your profile." });
      }
      
      const isInternalTransfer = Boolean(destAccount && destAccount.userId === (req.user as User).id);
      if (isInternalTransfer && transferControls.effective.dailyInternalTransferLimit !== null) {
        const limitCents = moneyToCents(transferControls.effective.dailyInternalTransferLimit.toFixed(2));
        const { rows: [dailyInternalRow] } = await pool.query(
          `SELECT COALESCE(SUM(t.amount), 0)::text AS total
           FROM transactions t
           JOIN accounts a ON a.id = t.from_account_id
           WHERE a.user_id = $1
             AND t.transaction_type = 'transfer'
             AND t.status != 'failed'
             AND t.created_at >= NOW() - INTERVAL '24 hours'`,
          [(req.user as User).id],
        );
        const usedTodayCents = moneyToCents(dailyInternalRow?.total || "0");
        if (usedTodayCents + moneyToCents(cleanAmount) > limitCents) {
          return res.status(403).json({
            message: `This transfer exceeds your 24-hour internal transfer limit of ${transferControls.effective.dailyInternalTransferLimit.toLocaleString()}.`,
          });
        }
      }

      const destOwner = destAccount.userId === (req.user as User).id
        ? (req.user as User)
        : ((await storage.getUser(destAccount.userId)) ?? (req.user as User));
      const fromCurr = accountCurrency(fromAccount, req.user as User);
      const toCurr = accountCurrency(destAccount, destOwner);

      let fxConversion: { rate: number; creditedAmount: string; fromCurrency: BalanceCurrency; toCurrency: BalanceCurrency } | undefined;
      if (fromCurr !== toCurr) {
        const fxRate = await fetchLiveFxRate(fromCurr, toCurr);
        if (!fxRate || !Number.isFinite(fxRate) || fxRate <= 0) {
          return res.status(503).json({
            message: `Live FX conversion rate for ${fromCurr}/${toCurr} is temporarily unavailable.`,
          });
        }
        fxConversion = {
          rate: fxRate,
          creditedAmount: (Number(cleanAmount) * fxRate).toFixed(2),
          fromCurrency: fromCurr,
          toCurrency: toCurr,
        };
      }

      const requirePendingInternal = Boolean(
        isInternalTransfer && transferControls.effective.requireApprovalForInternalTransfers,
      );

      let transaction: any;
      if (requirePendingInternal) {
        const fxNoteSuffix = fxConversion
          ? ` [FX pending: ${fxConversion.fromCurrency} ${cleanAmount} → ${fxConversion.toCurrency} ~${fxConversion.creditedAmount} @ ${fxConversion.rate.toFixed(4)} live on approval]`
          : "";
        const basePendingDesc = notes?.trim()
          ? `Internal transfer request — ${notes.trim()}`
          : "Internal transfer request (pending approval)";
        const pendingDesc = `${basePendingDesc}${fxNoteSuffix}`.slice(0, 250);
        transaction = await db.transaction(async (tx) => {
          const [lockedFrom] = await tx
            .select()
            .from(accounts)
            .where(eq(accounts.id, fromAccountId))
            .for("update");
          if (!lockedFrom) throw new Error("Source account not found");
          if (Number(lockedFrom.balance) < Number(cleanAmount)) {
            throw new Error("Insufficient funds");
          }
          const [pendingTxn] = await tx
            .insert(transactions)
            .values({
              fromAccountId,
              toAccountId,
              amount: cleanAmount,
              description: pendingDesc,
              transactionType: "transfer",
              status: "pending",
              cashDebitDeferred: true,
              entryOrigin: "client",
              isDemo: false,
            })
            .returning();
          return pendingTxn;
        });
      } else {
        transaction = await storage.transferFunds(fromAccountId, toAccountId, cleanAmount, fxConversion);
      }

      // Get destination account info and check if it's an external transfer
      const toAccount = destAccount;

      // Only send notifications for external transfers, and set status to pending
      if (!isInternalTransfer && toAccount) {
        const pendingExtDesc = fxConversion
          ? `Transfer request [FX pending: ${fxConversion.fromCurrency} ${cleanAmount} → ${fxConversion.toCurrency} ~${fxConversion.creditedAmount} @ ${fxConversion.rate.toFixed(4)} live on approval]`.slice(0, 250)
          : undefined;
        // Ensure status is pending and include cross-currency FX detail if applicable
        const [updatedExt] = await db.update(transactions)
          .set({
            status: 'pending',
            ...(pendingExtDesc ? { description: pendingExtDesc } : {}),
          })
          .where(eq(transactions.id, transaction.id))
          .returning();
        if (updatedExt) {
          transaction = updatedExt;
        }

        const toAccountInfo = `${toAccount.accountType} (ID: ${toAccountId})`;
        const fxNote = fxConversion
          ? `${fxConversion.fromCurrency} ${cleanAmount} → ${fxConversion.toCurrency} ~${fxConversion.creditedAmount} @ ${fxConversion.rate.toFixed(4)}`
          : undefined;
        await sendTransferNotification(
          transaction.id,
          (req.user as User).name,
          cleanAmount,
          `${fromAccount.accountType} (ID: ${fromAccount.id})`,
          toAccountInfo,
          fromCurr,
          fxNote,
        );
      }

      await recordTransactionAudit(pool, {
        transactionId: transaction?.id ?? null,
        entryOrigin: "client",
        action: "client_submitted",
        actorType: "client",
        actorName: (req.user as User).name,
        reason: requirePendingInternal
          ? "Client internal transfer queued for admin approval"
          : isInternalTransfer
            ? "Client internal account transfer"
            : "Client transfer request",
      });
      await audit(pool, (req.user as User).id, "internal_transfer_executed", {
        req,
        category: "money_movement",
        outcome: isInternalTransfer && !requirePendingInternal ? "success" : "pending_review",
        actorType: "client",
        actorLabel: (req.user as User).clientRef || (req.user as User).name,
        targetClientRef: (req.user as User).clientRef ?? null,
        metadata: {
          amount: cleanAmount,
          fromCurrency: fromCurr,
          toCurrency: toCurr,
          fxConversion: fxConversion ?? null,
          fromAccountId,
          toAccountId,
          internal: Boolean(isInternalTransfer),
          pendingApproval: requirePendingInternal,
        },
      });

      res.status(201).json({
        ...transaction,
        fxConversion: fxConversion ?? null,
        note: requirePendingInternal
          ? "Internal transfer queued for administrative approval. Balances will update at live FX rate once reviewed."
          : isInternalTransfer && fxConversion
            ? `Converted ${formatBalance(cleanAmount, fxConversion.fromCurrency)} to ${formatBalance(fxConversion.creditedAmount, fxConversion.toCurrency)} at live FX rate (${fxConversion.rate.toFixed(4)}).`
            : "Transfer Security Protocol Initiated. Status: PENDING. This transaction requires administrative verification and your subsequent attention to finalize. Please monitor your secure notifications for completion instructions.",
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Transfer failed" });
    }
  });

  // Initialize auto-completion scheduler for pending transfers
  initializeTransferAutoCompletion();

  // Investment Routes
  app.get(api.investments.list.path, requireAuth, async (req, res) => {
    const user = req.user as User;
    const rawAccounts = await storage.getAccounts(user.id);
    const userAccounts = rawAccounts.filter((a: any) => !a.isHiddenFromClient);
    const allInvestments = [];
    for (const acc of userAccounts) {
      const invs = await storage.getInvestments(acc.id);
      allInvestments.push(...invs);
    }

    const controls = await getEffectiveClientControls(pool, user.id);
    const liveValuationEnabled = resolveEffectiveLiveValuation(controls.platform, controls.features);
    const accountById = new Map(userAccounts.map((acc) => [acc.id, acc]));
    const holdingsByCurrency = new Map<string, typeof allInvestments>();
    for (const inv of allInvestments) {
      const curr = accountCurrency(accountById.get(inv.accountId), user);
      const list = holdingsByCurrency.get(curr) ?? [];
      list.push(inv);
      holdingsByCurrency.set(curr, list);
    }
    const syncedById = new Map<number, (typeof allInvestments)[number]>();
    for (const [curr, group] of holdingsByCurrency.entries()) {
      const syncedGroup = await syncHoldingsWithLiveMarket({
        holdings: group,
        targetCurrency: curr,
        enabled: liveValuationEnabled,
        persistPrice: (id, price) => storage.updateInvestmentPrice(id, price),
      });
      for (const item of syncedGroup) {
        syncedById.set(item.id, item);
      }
    }
    const synced = allInvestments.map((inv) => syncedById.get(inv.id) ?? inv);

    res.json(synced);
  });

  app.post(api.investments.buy.path, requireAuth, requireActivatedClient, requireFundsAccess, requireNoLiquidation, async (req, res) => {
    try {
      const {
        accountId,
        symbol,
        amount: rawAmount,
        fixedTermProductId,
        agreedToFixedTerm,
      } = api.investments.buy.input.parse(req.body);
      const buyAmtCheck = validatePositiveAmount(rawAmount, { label: "Order amount" });
      if (!buyAmtCheck.valid) {
        return res.status(400).json({ message: buyAmtCheck.message });
      }
      const amount = buyAmtCheck.canonical;
      const user = req.user as User;
      const userId = user.id;
      // Verify ownership & account trading lock
      const account = await storage.getAccount(accountId);
      if (!account || account.userId !== userId || (account as any).isHiddenFromClient) {
        return res.status(403).json({ message: "Unauthorized account" });
      }
      if ((account as any).isFrozen || (account as any).blockTrading) {
        return res.status(403).json({ message: "Trading is currently locked on this account." });
      }

      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.platform.marketTradingEnabled) {
        return res.set("Cache-Control", "no-store").status(503).json(MARKET_UNAVAILABLE);
      }
      if (!controls.effective.canBuyInvestments) {
        return res.status(403).json({ message: "Investment purchases are disabled for your profile." });
      }
      if (controls.effective.maxTradeAmount !== null && Number(amount) > controls.effective.maxTradeAmount) {
        return res.status(403).json({
          message: `Order amount exceeds your permitted per-trade limit of ${controls.effective.maxTradeAmount.toLocaleString()}.`,
        });
      }

      const targetCurrency = accountCurrency(account, user);
      let fixedTermLock: HoldingFixedTermLock | undefined;
      if (fixedTermProductId != null) {
        const product = await getFixedTermProductById(pool, fixedTermProductId);
        if (!product || !product.isActive) {
          return res.status(400).json({ message: "Selected fixed-term duration is currently unavailable." });
        }
        if (product.termMonths < MIN_FIXED_TERM_MONTHS) {
          return res.status(400).json({
            message: `Fixed term must be at least ${MIN_FIXED_TERM_MONTHS} months.`,
          });
        }
        if (product.currency !== "MULTI" && product.currency !== targetCurrency) {
          return res.status(400).json({
            message: `Selected fixed-term requires a ${product.currency} account (selected account is ${targetCurrency}).`,
          });
        }
        if (agreedToFixedTerm !== true) {
          return res.status(400).json({
            message: "Please confirm acceptance of the fixed-term maturity schedule before placing this investment.",
          });
        }
        const now = new Date();
        fixedTermLock = {
          fixedTermProductId: product.id,
          fixedTermLabel: product.name,
          fixedTermMonths: product.termMonths,
          fixedTermApy: product.apyPercent,
          fixedTermStartDate: now,
          fixedTermMaturityDate: addMonthsUtc(now, product.termMonths),
          fixedTermLocked: true,
          fixedTermAgreedAt: now,
          earlyWithdrawalAllowed: product.earlyWithdrawalAllowed,
          earlyPenaltyPercent: product.earlyPenaltyPercent,
        };
      } else if (controls.effective.canViewFixedTerms) {
        const activeProducts = await listFixedTermProducts(pool, { includeInactive: false });
        if (activeProducts.length > 0) {
          return res.status(400).json({
            message: "Please select your preferred fixed-term duration and accept the lock-up terms to start this investment.",
          });
        }
      }

      const normalizedSymbol = symbol.trim().toUpperCase();
      const liveQuote = await fetchLiveQuote(normalizedSymbol);
      let liveConvertedPrice: number | null = null;
      if (liveQuote && Number.isFinite(liveQuote.price) && liveQuote.price > 0) {
        const normalized = normalizeQuotePriceAndCurrency(liveQuote.price, liveQuote.currency);
        const fx = await fetchLiveFxRate(normalized.currency, targetCurrency);
        if (fx && Number.isFinite(fx) && fx > 0) {
          liveConvertedPrice = Number((normalized.price * fx).toFixed(4));
        }
      }
      const refQuote = REFERENCE_MARKET_QUOTES[normalizedSymbol];
      let refConvertedPrice: number | null = null;
      if (liveConvertedPrice === null && refQuote) {
        const fxConverted = await convertAmountWithFx(refQuote.price, "USD", targetCurrency).catch(() => null);
        refConvertedPrice = fxConverted ? Number((refQuote.price * fxConverted.rate).toFixed(4)) : refQuote.price;
      }
      const executionPrice = liveConvertedPrice ?? refConvertedPrice;
      if (!executionPrice || !Number.isFinite(executionPrice) || executionPrice <= 0) {
        return res.set("Cache-Control", "no-store").status(503).json(MARKET_UNAVAILABLE);
      }
      const investment = await storage.buyAsset(accountId, normalizedSymbol, amount, executionPrice, fixedTermLock);
      const purchasedShares = Number(amount) / executionPrice;
      await recordBuyTaxLot(pool, {
        userId,
        accountId,
        symbol: normalizedSymbol,
        shares: purchasedShares,
        costPerShare: executionPrice,
        currency: targetCurrency,
      }).catch(() => {});
      await audit(pool, userId, "investment_order_executed", {
        req,
        category: "money_movement",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: {
          side: "buy",
          symbol: normalizedSymbol,
          amount,
          price: executionPrice,
          currency: targetCurrency,
          source: liveConvertedPrice ? "yahoo-finance" : "reference",
          accountId,
          fixedTermProductId: fixedTermLock?.fixedTermProductId ?? null,
          fixedTermMonths: fixedTermLock?.fixedTermMonths ?? null,
        },
      });
      res.status(201).json(investment);
    } catch (err: any) {
      res.status(err?.status || 400).json({ message: err.message || "Buy failed" });
    }
  });

  app.post(api.investments.sell.path, requireAuth, requireActivatedClient, requireFundsAccess, requireNoLiquidation, async (req, res) => {
    try {
      const { accountId, symbol, shares, investmentId } = api.investments.sell.input.parse(req.body);
      const user = req.user as User;
      const userId = user.id;
      // Verify ownership & account trading lock
      const account = await storage.getAccount(accountId);
      if (!account || account.userId !== userId || (account as any).isHiddenFromClient) {
        return res.status(403).json({ message: "Unauthorized account" });
      }
      if ((account as any).isFrozen || (account as any).blockTrading) {
        return res.status(403).json({ message: "Trading is currently locked on this account." });
      }

      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.platform.marketTradingEnabled) {
        return res.set("Cache-Control", "no-store").status(503).json(MARKET_UNAVAILABLE);
      }
      if (!controls.effective.canSellInvestments) {
        return res.status(403).json({ message: "Investment sales are disabled for your profile." });
      }
      const normalizedSymbol = symbol.trim().toUpperCase();
      const targetCurrency = accountCurrency(account, user);
      const liveQuote = await fetchLiveQuote(normalizedSymbol);
      let liveConvertedPrice: number | null = null;
      if (liveQuote && Number.isFinite(liveQuote.price) && liveQuote.price > 0) {
        const normalized = normalizeQuotePriceAndCurrency(liveQuote.price, liveQuote.currency);
        const fx = await fetchLiveFxRate(normalized.currency, targetCurrency);
        if (fx && Number.isFinite(fx) && fx > 0) {
          liveConvertedPrice = Number((normalized.price * fx).toFixed(4));
        }
      }
      const quote = REFERENCE_MARKET_QUOTES[normalizedSymbol];
      let refConvertedSellPrice: number | null = null;
      if (liveConvertedPrice === null && quote) {
        const fxConverted = await convertAmountWithFx(quote.price, "USD", targetCurrency).catch(() => null);
        refConvertedSellPrice = fxConverted ? Number((quote.price * fxConverted.rate).toFixed(4)) : quote.price;
      }
      const existingHoldings = await storage.getInvestments(accountId);
      const existing =
        (investmentId ? existingHoldings.find((h) => h.id === investmentId) : null) ??
        existingHoldings.find((h) => h.symbol.toUpperCase() === normalizedSymbol);
      const price = liveConvertedPrice ?? refConvertedSellPrice ?? (existing ? Number(existing.currentPrice || existing.purchasePrice) : 0);
      if (!Number.isFinite(price) || price <= 0) {
        return res.set("Cache-Control", "no-store").status(503).json(MARKET_UNAVAILABLE);
      }
      const estimatedSaleProceeds = Number(shares) * price;
      if (controls.effective.maxTradeAmount !== null && estimatedSaleProceeds > controls.effective.maxTradeAmount) {
        return res.status(403).json({
          message: `Sale proceeds exceed your permitted per-trade limit of ${controls.effective.maxTradeAmount.toLocaleString()}.`,
        });
      }
      const rawBasisMethod = (req.body as any)?.costBasisMethod;
      const costBasisMethod: "fifo" | "lifo" | "average" =
        rawBasisMethod === "lifo" || rawBasisMethod === "average" ? rawBasisMethod : "fifo";
      const investment = await storage.sellAsset(accountId, normalizedSymbol, shares, price, { investmentId });
      await consumeSellTaxLots(pool, {
        userId,
        accountId,
        symbol: normalizedSymbol,
        shares: Number(shares),
        proceedsPerShare: price,
        method: costBasisMethod,
      }).catch(() => {});
      await audit(pool, userId, "investment_order_executed", {
        req,
        category: "money_movement",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { side: "sell", symbol: normalizedSymbol, shares, price, currency: targetCurrency, accountId, investmentId: investmentId ?? null },
      });
      res.json(investment);
    } catch (err: any) {
      res.status(err?.status || 400).json({ message: err.message || "Sell failed" });
    }
  });

  // Payee Routes
  app.get('/api/payees', requireAuth, async (req, res) => {
    try {
      const payeesList = await storage.getPayees((req.user as User).id);
      res.json(payeesList);
    } catch (err: any) {
      console.error('Get payees error:', err);
      res.status(500).json({ message: "Failed to fetch payees" });
    }
  });

  // Admin: list all payees across all users
  app.get('/api/admin/payees', requireAdmin, async (req, res) => {
    try {
      const all = await db.select().from(payees).orderBy(desc(payees.createdAt));
      const enriched = await Promise.all(all.map(async (p) => {
        const [user] = await db.select({ name: users.name, email: users.email, clientRef: users.clientRef }).from(users).where(eq(users.id, p.userId));
        return { ...p, userName: user?.name || "Unknown", userEmail: user?.email || "", userClientRef: user?.clientRef || null };
      }));
      res.json(enriched);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
  });

  // Admin: approve a beneficiary
  app.post('/api/admin/payees/:id/approve', requireAdmin, async (req, res) => {
    try {
      const [updated] = await db.update(payees)
        .set({ status: 'approved', adminNotes: req.body.notes || null })
        .where(eq(payees.id, parseInt(req.params.id)))
        .returning();
      if (updated?.userId) {
        await audit(pool, updated.userId, "admin_payee_approved", {
          req,
          category: "admin_action",
          actorType: "admin",
          metadata: { payeeId: updated.id, payeeName: updated.name, country: updated.country },
        });
      }
      res.json({ ok: true, payee: updated });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
  });

  // Admin: reject a beneficiary
  app.post('/api/admin/payees/:id/reject', requireAdmin, async (req, res) => {
    try {
      const [updated] = await db.update(payees)
        .set({ status: 'rejected', adminNotes: req.body.notes || null })
        .where(eq(payees.id, parseInt(req.params.id)))
        .returning();
      if (updated?.userId) {
        await audit(pool, updated.userId, "admin_payee_rejected", {
          req,
          category: "admin_action",
          severity: "warning",
          actorType: "admin",
          metadata: { payeeId: updated.id, payeeName: updated.name },
        });
      }
      res.json({ ok: true, payee: updated });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
  });

  // Admin: list all wire disbursement transactions (payment type)
  app.get('/api/admin/wire-transfers', requireAdmin, async (req, res) => {
    try {
      const all = await db.select().from(transactions)
        .where(eq(transactions.transactionType, 'payment'))
        .orderBy(desc(transactions.createdAt));
      const cashPostingsByTxn = hasDatabaseConfig
        ? await loadCashPostingsByTransactionIds(
            pool,
            all.filter((t) => t.status === "completed").map((t) => t.id),
          )
        : new Map();
      const enriched = await Promise.all(all.map(async (t) => {
        let userName = "Unknown", userEmail = "", userClientRef: string | null = null, displayCurrency = "CAD";
        let fromAccountLabel: string | null = null;
        let fromAccountNumber: string | null = null;
        if (t.fromAccountId) {
          const [acc] = await db.select().from(accounts).where(eq(accounts.id, t.fromAccountId));
          if (acc) {
            fromAccountLabel = accountLabel(acc);
            fromAccountNumber = acc.accountNumber ?? null;
            const [u] = await db.select({
              name: users.name,
              email: users.email,
              clientRef: users.clientRef,
              displayCurrency: users.displayCurrency,
            }).from(users).where(eq(users.id, acc.userId));
              if (u) {
              userName = u.name;
              userEmail = u.email;
              userClientRef = u.clientRef ?? null;
              displayCurrency = accountCurrency(acc, u);
            } else {
              displayCurrency = accountCurrency(acc, null);
            }
          }
        }
        let payeeName = "Unknown";
        let payeeCountry: string | null = null;
        let payeeCurrency: string | null = null;
        let payeeRoutingNumber: string | null = null;
        if (t.payeeId) {
          const [p] = await db.select({
            name: payees.name,
            bankName: payees.bankName,
            country: payees.country,
            currency: payees.currency,
            routingNumber: payees.routingNumber,
          }).from(payees).where(eq(payees.id, t.payeeId));
          if (p) {
            payeeName = `${p.name} (${p.bankName || "—"})`;
            payeeCountry = p.country ?? null;
            payeeCurrency = p.currency ?? null;
            payeeRoutingNumber = p.routingNumber ?? null;
          }
        }
        return {
          ...t,
          userName,
          userEmail,
          userClientRef,
          displayCurrency,
          fromAccountLabel,
          fromAccountNumber,
          payeeName,
          payeeCountry,
          payeeCurrency,
          payeeRoutingNumber,
          cashPostings: t.status === "completed" ? (cashPostingsByTxn.get(t.id) ?? []) : [],
        };
      }));
      res.json(enriched);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
  });

  // Admin: update wire transfer status / notes
  app.patch('/api/admin/wire-transfers/:id', requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ message: "Invalid wire transfer ID" });
      }
      const {
        status,
        adminNotes,
        notifyClient,
        channels,
        clientMessage,
        notificationSubject,
      } = req.body as {
        status?: string;
        adminNotes?: string;
        notifyClient?: boolean;
        channels?: NotificationChannel[];
        clientMessage?: string;
        notificationSubject?: string;
      };
      const [existing] = await db.select().from(transactions).where(eq(transactions.id, id));
      if (!existing) return res.status(404).json({ message: "Wire transfer not found" });
      if ((existing as any).entryOrigin === "staff") {
        return res.status(409).json({
          message: "Staff-initiated postings cannot be modified via the wire transfer endpoint.",
        });
      }

      // Route pending -> completed via atomic approvePayment so deferred cash debits apply properly
      if (status === "completed" && existing.status === "pending") {
        await approvePayment(pool, id);
      }

      const updates: any = {};
      if (status && !(status === "completed" && existing.status === "pending")) {
        updates.status = status;
      }
      if (adminNotes !== undefined) updates.adminNotes = adminNotes;

      let updated = existing;
      if (Object.keys(updates).length > 0) {
        [updated] = await db.update(transactions)
          .set(updates)
          .where(eq(transactions.id, id))
          .returning();
      } else {
        [updated] = await db.select().from(transactions).where(eq(transactions.id, id));
      }
      const staffName = req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Veritas Support";
      await recordComplianceAudit({
        req,
        category: "money_movement",
        action: `admin_wire_${status || "updated"}`,
        severity: "warning",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: req.adminStaff ? staffName : "Admin Key",
        metadata: { transactionId: id, status: updated?.status, amount: updated?.amount },
      });

      let clientNotified = false;
      const shouldNotify =
        notifyClient !== false &&
        (status === "completed" || status === "failed") &&
        (status !== existing.status || notifyClient === true);
      if (shouldNotify && updated) {
        try {
          let ownerUserId: number | null = null;
          let fromAccountName: string | null = null;
          let currencyAccount: any = null;
          if (updated.fromAccountId) {
            const [acc] = await db.select().from(accounts).where(eq(accounts.id, updated.fromAccountId));
            if (acc) {
              ownerUserId = acc.userId;
              fromAccountName = acc.accountNumber
                ? `${accountLabel(acc)} (${acc.accountNumber})`
                : accountLabel(acc);
              currencyAccount = acc;
            }
          }
          let payeeName: string | null = null;
          if (updated.payeeId) {
            const [p] = await db.select().from(payees).where(eq(payees.id, updated.payeeId));
            if (p) {
              payeeName = p.bankName ? `${p.name} (${p.bankName})` : p.name;
            }
          }
          if (ownerUserId) {
            const [ownerUser] = await db
              .select({ id: users.id, displayCurrency: users.displayCurrency })
              .from(users)
              .where(eq(users.id, ownerUserId));
            const formattedAmount = formatBalance(updated.amount, accountCurrency(currencyAccount, ownerUser));
            const validChannels = Array.isArray(channels)
              ? channels.filter((c): c is NotificationChannel => notificationChannelSchema.safeParse(c).success)
              : undefined;
            const transferDetails: Omit<TransferNotificationDetails, "reference" | "amount"> = {
              transactionType: updated.transactionType,
              fromAccountName,
              payeeName,
              description: updated.description ?? null,
              evidenceRef: (updated as any).evidenceRef ?? null,
            };
            if (status === "completed") {
              const rec = await sendTransactionApprovedNotification(pool, ownerUserId, {
                transactionId: id,
                formattedAmount,
                accountName: fromAccountName,
                confirmationNote: adminNotes?.trim() || undefined,
                clientMessage: clientMessage?.trim() || undefined,
                customSubject: notificationSubject?.trim() || undefined,
                channels: validChannels && validChannels.length > 0 ? validChannels : ["in_app", "email"],
                sentByStaffName: staffName,
                transferDetails,
              });
              clientNotified = Boolean(rec);
            } else if (status === "failed") {
              const reasonText = adminNotes?.trim() || "Wire transfer declined during processing review.";
              const rec = await sendTransactionDeclinedNotification(pool, ownerUserId, {
                transactionId: id,
                formattedAmount,
                accountName: fromAccountName,
                reason: reasonText,
                clientMessage: clientMessage?.trim() || undefined,
                customSubject: notificationSubject?.trim() || undefined,
                channels: validChannels && validChannels.length > 0 ? validChannels : ["in_app", "email"],
                sentByStaffName: staffName,
                transferDetails,
              });
              clientNotified = Boolean(rec);
            }
          }
        } catch (notifErr) {
          console.error("[routes] Wire transfer client notification failed:", notifErr);
        }
      }

      res.json({ ok: true, transaction: updated, clientNotified });
    } catch (err: any) {
      res.status(err instanceof FundsAccessError ? err.status : 500).json({ message: err.message });
    }
  });

  app.post('/api/payees', requireAuth, requireActivatedClient, requireNoLiquidation, async (req, res) => {
    try {
      const controls = await getEffectiveClientControls(pool, (req.user as User).id);
      if (!controls.effective.canAddBeneficiaries) {
        return res.status(403).json({ message: "Adding beneficiaries is disabled by your administrator." });
      }
      if (controls.effective.maxSavedBeneficiaries !== null) {
        const existingPayees = await storage.getPayees((req.user as User).id);
        const activeCount = existingPayees.filter((p) => p.status !== "rejected").length;
        if (activeCount >= controls.effective.maxSavedBeneficiaries) {
          return res.status(403).json({
            message: `Saved beneficiary limit (${controls.effective.maxSavedBeneficiaries}) reached for your profile. Remove an existing payee or contact Support.`,
          });
        }
      }
      const fallbackCurrency = isBalanceCurrency((req.user as any)?.displayCurrency)
        ? (req.user as any).displayCurrency
        : "CAD";
      const payeeInput = z.object({
        name: z.string().trim().min(2, "Beneficiary name is required").max(160),
        bankName: z.string().trim().min(2, "Bank name is required").max(160),
        accountNumber: z.string().trim().min(4, "Account number or IBAN is required").max(64),
        routingNumber: z.string().trim().min(4, "Routing number or SWIFT / BIC is required").max(64),
        country: z.string().trim().min(2, "Country is required").max(120).optional().default("Domestic"),
        currency: z.enum(BALANCE_CURRENCIES).optional(),
        type: z.enum(["individual", "business"]).optional().default("individual"),
        addressLine1: z.string().trim().min(4, "Physical street address is required").max(140),
        addressLine2: z.string().trim().max(120).optional().default(""),
        city: z.string().trim().min(2, "City is required").max(80),
        stateProvince: z.string().trim().max(80).optional().default(""),
        postalCode: z.string().trim().min(2, "Postal / ZIP code is required").max(20),
        businessRegistrationId: z.string().trim().max(40).optional().default(""),
        contactPerson: z.string().trim().max(120).optional().default(""),
      }).parse(req.body);
      const payeeCurrency = payeeInput.currency ?? fallbackCurrency;
      const payeeCheck = validateBeneficiaryDetails({
        scope: payeeInput.country === "Domestic" ? "domestic" : "international",
        type: payeeInput.type,
        country: payeeInput.country,
        currency: payeeCurrency,
        name: payeeInput.name,
        bankName: payeeInput.bankName,
        accountNumber: payeeInput.accountNumber,
        routingNumber: payeeInput.routingNumber,
        addressLine1: payeeInput.addressLine1,
        addressLine2: payeeInput.addressLine2,
        city: payeeInput.city,
        stateProvince: payeeInput.stateProvince,
        postalCode: payeeInput.postalCode,
        businessRegistrationId: payeeInput.businessRegistrationId,
        contactPerson: payeeInput.contactPerson,
        requireAddress: true,
      });
      if (!payeeCheck.valid) {
        return res.status(400).json({ message: payeeCheck.message });
      }
      const autoApproveBeneficiary = Boolean(controls.effective.autoApproveBeneficiaries);
      const payee = await storage.createPayee({
        ...payeeInput,
        accountNumber: payeeCheck.accountNumber,
        routingNumber: payeeCheck.routingNumber,
        addressLine1: payeeCheck.address.addressLine1,
        addressLine2: payeeCheck.address.addressLine2 || null,
        city: payeeCheck.address.city,
        stateProvince: payeeCheck.address.stateProvince || null,
        postalCode: payeeCheck.address.postalCode,
        businessRegistrationId: payeeCheck.address.businessRegistrationId || null,
        contactPerson: payeeCheck.address.contactPerson || null,
        currency: payeeCurrency,
        userId: (req.user as User).id,
        status: autoApproveBeneficiary ? "approved" : "pending_approval",
      } as any);
      await audit(pool, (req.user as User).id, autoApproveBeneficiary ? "beneficiary_auto_approved" : "beneficiary_added", {
        req,
        category: "money_movement",
        outcome: autoApproveBeneficiary ? "success" : "pending_review",
        actorType: autoApproveBeneficiary ? "system" : "client",
        actorLabel: (req.user as User).clientRef || (req.user as User).name,
        targetClientRef: (req.user as User).clientRef ?? null,
        metadata: {
          payeeId: payee.id,
          type: payeeInput.type,
          country: payeeInput.country,
          currency: payeeInput.currency ?? fallbackCurrency,
          city: payeeCheck.address.city,
          autoApproved: autoApproveBeneficiary,
        },
      });
      res.status(201).json(payee);
    } catch (err) {
      console.error('Payee creation error:', err);
      if (err instanceof z.ZodError) {
        const message = err.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ');
        return res.status(400).json({ message: `Validation Error: ${message}` });
      }
      const errorMessage = err instanceof Error ? err.message : "Unknown error";
      res.status(500).json({ message: `Failed to create payee: ${errorMessage}` });
    }
  });

  app.delete('/api/payees/:id', requireAuth, requireNoLiquidation, async (req, res) => {
    try {
      const userId = (req.user as User).id;
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canDeleteBeneficiaries) {
        return res.status(403).json({ message: "Deleting beneficiaries is disabled by your administrator." });
      }
      const id = Number(req.params.id);
      await storage.deletePayee(id, userId);
      await audit(pool, userId, "beneficiary_deleted", {
        req,
        category: "money_movement",
        actorType: "client",
        actorLabel: (req.user as User).clientRef || (req.user as User).name,
        targetClientRef: (req.user as User).clientRef ?? null,
        metadata: { payeeId: id },
      });
      res.status(204).send();
    } catch (err) {
      res.status(500).json({ message: "Failed to delete payee" });
    }
  });

  // External Wire / International Payment Route
  app.post('/api/transactions/payment', requireAuth, requireActivatedClient, requireFundsAccess, requireNoLiquidation, async (req, res) => {
    try {
      const wireControls = await getEffectiveClientControls(pool, (req.user as User).id);
      if (!wireControls.effective.canWireExternal) {
        return res.status(403).json({ message: "External wire transfers are currently disabled for your profile." });
      }
      const { fromAccountId, payeeId, amount, description, wireType, targetCurrency, reference } = z.object({
        fromAccountId: z.coerce.number().int().positive(),
        payeeId: z.coerce.number().int().positive(),
        amount: z.string().trim().transform((val, ctx) => {
          const check = validatePositiveAmount(val, { label: "Wire amount" });
          if (!check.valid) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.message });
            return z.NEVER;
          }
          return check.canonical;
        }),
        description: z.string().trim().max(240).optional(),
        wireType: z.enum(["domestic", "international"]).optional().default("international"),
        targetCurrency: z.enum(BALANCE_CURRENCIES).optional(),
        reference: z.string().trim().max(120).optional(),
      }).parse(req.body);

      if (wireType === "domestic" && !wireControls.effective.canWireDomestic) {
        return res.status(403).json({ message: "Domestic wire transfers are currently disabled for your profile." });
      }
      if (wireType === "international" && !wireControls.effective.canWireInternational) {
        return res.status(403).json({ message: "International wire transfers are currently disabled for your profile." });
      }
      if (wireControls.effective.requireWireReference && !reference?.trim()) {
        return res.status(400).json({ message: "A wire payment reference is required by your profile policy." });
      }
      if (wireControls.effective.maxSingleWireAmount !== null) {
        const singleCapCents = moneyToCents(wireControls.effective.maxSingleWireAmount.toFixed(2));
        if (moneyToCents(amount) > singleCapCents) {
          return res.status(403).json({
            message: `This wire exceeds your single-wire limit of ${wireControls.effective.maxSingleWireAmount.toLocaleString()}.`,
          });
        }
      }

      const currentUserId = (req.user as User).id;

      // Verify ownership and account locks of source account
      const account = await storage.getAccount(fromAccountId);
      if (!account || account.userId !== currentUserId || (account as any).isHiddenFromClient) {
        return res.status(403).json({ message: "Unauthorized account" });
      }
      if ((account as any).isFrozen) {
        return res.status(423).json({ message: "This account is currently frozen by compliance." });
      }
      if ((account as any).blockOutgoingTransfers) {
        return res.status(403).json({ message: "Outgoing wire transfers are blocked on this account." });
      }

      if (wireControls.effective.dailyWireLimit !== null) {
        const limitCents = moneyToCents(wireControls.effective.dailyWireLimit.toFixed(2));
        const { rows: [dailyRow] } = await pool.query(
          `SELECT COALESCE(SUM(t.amount), 0)::text AS total
           FROM transactions t
           JOIN accounts a ON a.id = t.from_account_id
           WHERE a.user_id = $1
             AND t.transaction_type = 'payment'
             AND t.status != 'failed'
             AND t.created_at >= NOW() - INTERVAL '24 hours'`,
          [currentUserId],
        );
        const usedTodayCents = moneyToCents(dailyRow?.total || "0");
        if (usedTodayCents + moneyToCents(amount) > limitCents) {
          return res.status(403).json({
            message: `This instruction exceeds your 24-hour wire limit of ${wireControls.effective.dailyWireLimit.toLocaleString()}.`,
          });
        }
      }

      // Compute indicative live FX outside the row-lock transaction when destination currency differs
      const preWireSourceCurrency = accountCurrency(account, req.user as any);
      let preWireFx: { fromCurrency: string; toCurrency: string; rate: number; payoutAmount: string } | null = null;
      if (wireType === "international" && targetCurrency && targetCurrency !== preWireSourceCurrency) {
        const wireFx = await convertAmountWithFx(Number(amount), preWireSourceCurrency, targetCurrency).catch(() => null);
        if (wireFx) {
          preWireFx = {
            fromCurrency: preWireSourceCurrency,
            toCurrency: targetCurrency,
            rate: wireFx.rate,
            payoutAmount: wireFx.convertedAmount,
          };
        }
      }

      // A request is not a posting unless per-client wire auto-approval is active and all guards pass.
      if (moneyToCents(amount) <= 0n) throw new Error("Amount must be positive");
      const { transaction, autoApproved, destCurrUsed } = await db.transaction(async (tx) => {
        if (wireControls.effective.autoApproveWires) {
          await tx.select({ id: users.id }).from(users).where(eq(users.id, currentUserId)).for("update");
        }
        const [acc] = await tx.select().from(accounts).where(eq(accounts.id, fromAccountId)).for("update");
        if (!acc || acc.userId !== currentUserId || (acc as any).isHiddenFromClient) {
          throw new Error("Unauthorized account");
        }
        if ((acc as any).isFrozen) {
          throw new Error("This account is currently frozen by compliance.");
        }
        if ((acc as any).blockOutgoingTransfers) {
          throw new Error("Outgoing wire transfers are blocked on this account.");
        }
        if (Number(acc.balance) < Number(amount)) {
          throw new Error("Insufficient funds in selected account");
        }

        const [payee] = await tx.select().from(payees).where(eq(payees.id, payeeId));
        if (!payee || payee.userId !== currentUserId) {
          throw new Error("Unauthorized or missing beneficiary");
        }
        if (payee.status === "rejected") {
          throw new Error("This beneficiary was declined and cannot receive wire transfers");
        }

        if (wireControls.effective.dailyWireLimit !== null) {
          const limitCents = moneyToCents(wireControls.effective.dailyWireLimit.toFixed(2));
          const dailyRes = await tx.execute(sql`
            SELECT COALESCE(SUM(t.amount), 0)::text AS total
            FROM transactions t
            JOIN accounts a ON a.id = t.from_account_id
            WHERE a.user_id = ${currentUserId}
              AND t.transaction_type = 'payment'
              AND t.status != 'failed'
              AND t.created_at >= NOW() - INTERVAL '24 hours'
          `);
          const totalRaw = (dailyRes as any)?.rows?.[0]?.total || "0";
          const usedTodayCents = moneyToCents(totalRaw);
          if (usedTodayCents + moneyToCents(amount) > limitCents) {
            throw new Error(`This instruction exceeds your 24-hour wire limit of ${wireControls.effective.dailyWireLimit.toLocaleString()}.`);
          }
        }

        const shouldAutoApprove =
          Boolean(wireControls.effective.autoApproveWires) &&
          payee.status === "approved";

        if (shouldAutoApprove) {
          const [debited] = await tx
            .update(accounts)
            .set({ balance: sql`${accounts.balance} - ${amount}` })
            .where(and(eq(accounts.id, fromAccountId), sql`${accounts.balance} >= ${amount}::numeric`))
            .returning({ id: accounts.id });
          if (!debited) {
            throw new Error("Insufficient funds in selected account");
          }
        }

        const accountWireCurrency = accountCurrency(acc, req.user as any);
        const scopeLabel = wireType === "international" ? "International SWIFT Wire" : "Domestic Wire";
        const currLabel = wireType === "domestic"
          ? (targetCurrency || accountWireCurrency)
          : (targetCurrency || payee.currency || "");
        const countryLabel = wireType === "international" && payee.country && payee.country !== "Domestic"
          ? ` · ${payee.country}`
          : "";
        const fxLabel =
          preWireFx && currLabel === preWireFx.toCurrency
            ? ` · Est. payout ${preWireFx.toCurrency} ${preWireFx.payoutAmount} @ ${preWireFx.rate.toFixed(4)}`
            : "";
        const refSuffix = reference ? ` · Ref: ${reference}` : "";
        const descSuffix = description ? ` — ${description}` : "";
        const finalDescription = `${scopeLabel} to ${payee.name}${countryLabel}${currLabel ? ` (${currLabel})` : ""}${fxLabel}${descSuffix}${refSuffix}`.slice(0, 250);

        const [t] = await tx.insert(transactions).values({
          fromAccountId,
          payeeId,
          amount,
          description: finalDescription,
          transactionType: 'payment',
          status: shouldAutoApprove ? 'completed' : 'pending',
          cashDebitDeferred: !shouldAutoApprove,
          entryOrigin: 'client',
          evidenceRef: reference || null,
          isDemo: false,
        }).returning();

        if (shouldAutoApprove && t && hasDatabaseConfig) {
          await tx.execute(sql`SELECT record_cash_posting(${t.id}::integer,${fromAccountId}::integer)`);
        }

        return { transaction: t, autoApproved: shouldAutoApprove, destCurrUsed: currLabel || accountWireCurrency };
      });

      await recordTransactionAudit(pool, {
        transactionId: transaction?.id ?? null,
        entryOrigin: "client",
        action: autoApproved ? "auto_approved" : "client_submitted",
        actorType: autoApproved ? "system" : "client",
        actorName: autoApproved ? "Automated Client Policy" : (req.user as User).name,
        evidenceRef: reference || null,
        reason: autoApproved
          ? `Auto-approved ${wireType} wire transfer per client policy`
          : `Client submitted ${wireType} wire transfer request`,
      });
      await audit(pool, currentUserId, autoApproved ? "wire_transfer_auto_approved" : "wire_transfer_submitted", {
        req,
        category: "money_movement",
        outcome: autoApproved ? "success" : "pending_review",
        actorType: autoApproved ? "system" : "client",
        actorLabel: (req.user as User).clientRef || (req.user as User).name,
        targetClientRef: (req.user as User).clientRef ?? null,
        metadata: {
          transactionId: transaction?.id,
          wireType,
          amount,
          sourceCurrency: preWireSourceCurrency,
          targetCurrency: destCurrUsed ?? null,
          fxConversion: preWireFx,
          payeeId,
          autoApproved,
        },
      });

      res.status(201).json({
        ...transaction,
        fxConversion: preWireFx,
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Payment failed" });
    }
  });
  // ─── Client Applications (public) ────────────────────────────────────────────

  app.post("/api/applications", async (req, res) => {
    try {
      const platform = await getPlatformSettings(pool);
      if (!platform.applicationsOpen) {
        return res.status(403).json({ message: "New client applications are currently closed. Please contact your advisor." });
      }
      const applicationInput = z.object({
        fullName: z.string().trim().min(2).max(200),
        email: z.string().trim().email().max(254),
        phone: z.string().trim().min(7).max(32),
        dateOfBirth: z.string().min(1).max(32),
        nationality: z.string().min(1, "Nationality is required").max(100),
        address: z.string().max(300).optional().nullable(),
        city: z.string().max(120).optional().nullable(),
        country: z.string().min(1, "Country is required").max(120),
        employmentStatus: z.string().min(1).max(80),
        annualIncome: z.string().min(1).max(80),
        investmentExperience: z.string().min(1).max(80),
        riskTolerance: z.string().min(1).max(80),
        investmentGoal: z.string().min(1).max(120),
        initialDeposit: z.string().min(1).max(80),
        sourceOfFunds: z.string().min(1).max(120),
        preferredCurrency: z.enum(BALANCE_CURRENCIES).optional().default("CAD"),
      }).parse(req.body);

      const phoneCheck = validatePhoneForCountry(applicationInput.phone, applicationInput.country);
      if (!phoneCheck.valid) {
        return res.status(400).json({ message: phoneCheck.message });
      }
      const nameCheck = validatePersonName(applicationInput.fullName, { requireFullName: true, label: "Full legal name" });
      if (!nameCheck.valid) {
        return res.status(400).json({ message: nameCheck.message });
      }
      const emailCheck = validateStrictEmail(applicationInput.email);
      if (!emailCheck.valid) {
        return res.status(400).json({ message: emailCheck.message });
      }
      const dobCheck = validateDateOfBirthAdult(applicationInput.dateOfBirth);
      if (!dobCheck.valid) {
        return res.status(400).json({ message: dobCheck.message });
      }
      let cleanCity = applicationInput.city?.trim() || null;
      if (cleanCity) {
        const cityCheck = validateCityName(cleanCity, "City");
        if (!cityCheck.valid) return res.status(400).json({ message: cityCheck.message });
        cleanCity = cityCheck.normalized;
      }
      let cleanAddress = applicationInput.address?.trim() || null;
      if (cleanAddress) {
        const addrCheck = validateStreetAddress(cleanAddress, { label: "Street address" });
        if (!addrCheck.valid) return res.status(400).json({ message: addrCheck.message });
        cleanAddress = addrCheck.normalized;
      }

      const [app] = await db.insert(applications).values({
        ...applicationInput,
        fullName: nameCheck.normalized,
        email: emailCheck.normalized,
        dateOfBirth: dobCheck.normalized,
        city: cleanCity,
        address: cleanAddress,
        phone: phoneCheck.normalized,
        password: null,
        status: "pending",
      }).returning();
      res.status(201).json({ id: app.id, message: "Application submitted successfully" });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid application details" });
      }
      res.status(500).json({ message: err.message || "Failed to submit application" });
    }
  });

  app.post("/api/public/inquiries", async (req, res) => {
    try {
      await rateLimit(`public-inquiry-ip:${req.ip}`, 10);
      const inquirySchema = z.object({
        name: z.string().trim().min(2, "Name is required").max(120),
        email: z.string().trim().email("Valid email is required").max(254),
        jurisdiction: z.string().trim().min(2).max(120).optional().default("Switzerland / Europe"),
        message: z.string().trim().min(10, "Please share a brief overview of your inquiry (at least 10 characters).").max(3000),
      });
      const input = inquirySchema.parse(req.body);
      const referenceId = `INQ-${randomBytes(4).toString("hex").toUpperCase()}`;

      await recordComplianceAudit({
        action: "public_advisory_inquiry",
        category: "advisory_inquiry",
        severity: "info",
        actorType: "system",
        actorLabel: input.email,
        req,
        metadata: {
          referenceId,
          name: input.name,
          email: input.email,
          jurisdiction: input.jurisdiction,
          messagePreview: input.message.slice(0, 500),
        },
      });

      const recipient = (process.env.ADMIN_INQUIRY_EMAIL || process.env.SMTP_FROM || "").trim();
      const smtpHost = (process.env.SMTP_HOST || "").trim();
      if (smtpHost && recipient) {
        try {
          const nodemailer = await import("nodemailer");
          const port = parseInt(process.env.SMTP_PORT || "587", 10) || 587;
          const transporter = nodemailer.default.createTransport({
            host: smtpHost,
            port,
            secure: process.env.SMTP_SECURE === "true" || port === 465,
            auth: process.env.SMTP_USER && process.env.SMTP_PASS
              ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
              : undefined,
          });
          await transporter.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER || "no-reply@veritaswealth.local",
            to: recipient,
            replyTo: input.email,
            subject: `[Veritas Advisory Inquiry ${referenceId}] ${input.name} (${input.jurisdiction})`,
            text: `Reference: ${referenceId}\nName: ${input.name}\nEmail: ${input.email}\nPreferred Desk: ${input.jurisdiction}\n\n${input.message}`,
          });
        } catch (mailErr) {
          console.warn("[inquiry] SMTP delivery failed:", (mailErr as Error)?.message || mailErr);
        }
      }

      return res.status(201).json({
        ok: true,
        referenceId,
        message: "Advisory inquiry received.",
      });
    } catch (err: any) {
      if (err instanceof SecurityError) {
        return res.status(err.status).json({ message: err.message });
      }
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid inquiry details" });
      }
      return res.status(500).json({ message: err?.message || "Failed to submit advisory inquiry" });
    }
  });

  app.post("/api/account-activation/inspect", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { token } = z.object({ token: z.string().min(32).max(256) }).parse(req.body);
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const { rows } = await pool.query(
        `SELECT COALESCE(t.purpose, 'activation') AS purpose, u.display_currency AS "displayCurrency"
           FROM account_setup_tokens t
           JOIN users u ON u.id = t.user_id
          WHERE t.token_hash = $1
            AND t.consumed_at IS NULL
            AND t.expires_at > NOW()
          LIMIT 1`,
        [tokenHash],
      );
      if (rows.length !== 1) {
        return res.status(400).json({ message: "This setup link is invalid, expired, or already used." });
      }
      return res.json({
        ok: true,
        purpose: rows[0].purpose || "activation",
        displayCurrency: isBalanceCurrency(rows[0].displayCurrency) ? rows[0].displayCurrency : "CAD",
      });
    } catch {
      return res.status(400).json({ message: "Invalid setup token" });
    }
  });

  app.post("/api/account-activation/complete", async (req, res) => {
    const inputSchema = z.object({
      token: z.string().min(32).max(256),
      password: z.string()
        .min(12, "Password must be at least 12 characters")
        .max(128, "Password must be no more than 128 characters")
        .regex(/[a-z]/, "Password must include a lowercase letter")
        .regex(/[A-Z]/, "Password must include an uppercase letter")
        .regex(/[0-9]/, "Password must include a number")
        .regex(/[^A-Za-z0-9]/, "Password must include a symbol"),
      displayCurrency: z.enum(BALANCE_CURRENCIES).optional(),
    });

    let client;
    try {
      const { token, password, displayCurrency } = inputSchema.parse(req.body);
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const passwordHash = await hashPassword(password);
      client = await pool.connect();
      await client.query("BEGIN");

      const tokenResult = await client.query(
        `SELECT id, user_id, COALESCE(purpose, 'activation') AS purpose
           FROM account_setup_tokens
          WHERE token_hash = $1
            AND consumed_at IS NULL
            AND expires_at > NOW()
          FOR UPDATE`,
        [tokenHash],
      );
      if (tokenResult.rowCount !== 1) {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: "This setup link is invalid, expired, or already used. Contact support for a new link." });
      }

      const userId = tokenResult.rows[0].user_id;
      const purpose: string = tokenResult.rows[0].purpose || "activation";
      await client.query("INSERT INTO client_security(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
      const securityResult = await client.query("SELECT mfa_enabled FROM client_security WHERE user_id=$1 FOR UPDATE", [userId]);
      if (purpose !== "admin_reset" && securityResult.rows[0].mfa_enabled) {
        await client.query("ROLLBACK");
        return res.status(403).json({ message: "Please sign in and use Security settings to change your password." });
      }
      const { rows: [currentUser] } = await client.query(
        "SELECT display_currency FROM users WHERE id = $1 FOR UPDATE",
        [userId],
      );
      if (!currentUser) {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: "This setup link is invalid, expired, or already used. Contact support for a new link." });
      }

      const applySetupCurrency = purpose === "activation" && displayCurrency !== undefined;
      const nextCurrency = applySetupCurrency ? displayCurrency : currentUser.display_currency;

      const updateResult = await client.query(
        "UPDATE users SET password = $1, display_currency = $2 WHERE id = $3 RETURNING client_ref, display_currency",
        [passwordHash, nextCurrency, userId],
      );
      if (updateResult.rowCount !== 1) {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: "This setup link is invalid, expired, or already used. Contact support for a new link." });
      }

      if (applySetupCurrency && currentUser.display_currency !== nextCurrency) {
        await client.query(
          `INSERT INTO client_display_currency_audit
             (user_id, actor, previous_currency, display_currency, reason, confirmed)
           VALUES ($1, 'client_setup', $2, $3, 'Selected during initial account activation setup', TRUE)`,
          [userId, currentUser.display_currency, nextCurrency],
        );
      }

      await client.query(
        "UPDATE account_setup_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
        [userId],
      );
      await client.query("INSERT INTO client_security(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
      await client.query("UPDATE client_security SET version=version+1,pending_secret=NULL,pending_expires=NULL,pending_session=NULL WHERE user_id=$1", [userId]);
      if (purpose === "admin_reset") {
        await audit(client, userId, "password_reset_by_admin_link", {
          req,
          category: "auth",
          severity: "warning",
          actorType: "client",
          targetClientRef: updateResult.rows[0].client_ref ?? null,
        });
      }
      await revokeSessions(client, userId);
      await client.query("COMMIT");
      return res.json({
        ok: true,
        clientRef: updateResult.rows[0].client_ref,
        displayCurrency: updateResult.rows[0].display_currency,
        purpose,
      });
    } catch (err: any) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid password" });
      }
      console.error("Account activation failed.");
      return res.status(500).json({ message: "Unable to complete account setup right now." });
    } finally {
      client?.release();
    }
  });

  // ─── Admin Routes ────────────────────────────────────────────────────────────

  // All applications (enriched with matched clientRef when approved/registered)
  app.get("/api/admin/applications", requireAdmin, async (req, res) => {
    try {
      const all = await db.select().from(applications).orderBy(desc(applications.createdAt));
      const allUsersRef = await db.select({ email: users.email, clientRef: users.clientRef, id: users.id }).from(users);
      const refByEmail = new Map(allUsersRef.map(u => [u.email.toLowerCase(), { clientRef: u.clientRef, userId: u.id }]));
      res.json(all.map(({ password: _password, ...application }) => {
        const match = refByEmail.get((application.email || "").toLowerCase());
        return {
          ...application,
          clientRef: match?.clientRef ?? null,
          userId: match?.userId ?? null,
        };
      }));
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Approve application → create user account
  app.post("/api/admin/applications/:id/approve", requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const [app] = await db.select().from(applications).where(eq(applications.id, id));
      if (!app) return res.status(404).json({ message: "Application not found" });
      if (app.status !== "pending") return res.status(400).json({ message: "Application already processed" });

      // Check if email already registered
      const existing = await storage.getUserByEmail(app.email);
      if (existing) {
        await db.update(applications).set({ status: "rejected", notes: "Email already registered" }).where(eq(applications.id, id));
        return res.status(400).json({ message: "Email already has an account" });
      }

      const setupToken = randomBytes(32).toString("base64url");
      const setupTokenHash = createHash("sha256").update(setupToken).digest("hex");
      const setupExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const unavailablePasswordHash = await hashPassword(randomBytes(48).toString("base64url"));
      let assignedClientRef = "";

      const { newUser: user, accountId: createdAccountId } = await db.transaction(async (tx) => {
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = `VW-${randomBytes(5).toString("hex").toUpperCase()}`;
          const [existingRef] = await tx.select({ id: users.id })
            .from(users)
            .where(eq(users.clientRef, candidate))
            .limit(1);
          if (!existingRef) {
            assignedClientRef = candidate;
            break;
          }
        }
        if (!assignedClientRef) throw new Error("Unable to assign a unique Client ID");

        const initialDisplayCurrency = isBalanceCurrency(app.preferredCurrency) ? app.preferredCurrency : "CAD";
        const [newUser] = await tx.insert(users).values({
          clientRef: assignedClientRef,
          name: app.fullName,
          email: app.email,
          password: unavailablePasswordHash,
          phoneNumber: app.phone,
          displayCurrency: initialDisplayCurrency,
          initialDepositStatus: "required",
          selectedInitialDeposit: app.initialDeposit || null,
        }).returning();

        // Create an investment-only brokerage account with no liquid cash.
        let brokerageAccountNumber = generateNumericAccountNumber();
        for (let attempt = 0; attempt < 8; attempt++) {
          const [dup] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.accountNumber, brokerageAccountNumber)).limit(1);
          if (!dup) break;
          brokerageAccountNumber = generateNumericAccountNumber();
        }
        const [newBrokerageAccount] = await tx.insert(accounts).values({
          userId: newUser.id,
          accountNumber: brokerageAccountNumber,
          accountType: "Brokerage Account",
          balance: "0.00",
          isDemo: false,
        }).returning({ id: accounts.id });

        await tx.insert(accountSetupTokens).values({
          userId: newUser.id,
          tokenHash: setupTokenHash,
          expiresAt: setupExpiresAt,
        });

        await tx.execute(sql`
          INSERT INTO client_kyc_profiles (user_id, status, legal_full_name, date_of_birth, nationality)
          VALUES (${newUser.id}, 'unverified', ${app.fullName}, ${app.dateOfBirth || null}, ${app.nationality || null})
          ON CONFLICT (user_id) DO NOTHING
        `);

        await tx.update(applications)
        .set({ status: "approved", notes: req.body.notes || null })
          .where(eq(applications.id, id));
        return { newUser, accountId: newBrokerageAccount.id };
      });

      await enrollAccountMaintenanceIfConfigured(createdAccountId);

      res.json({
        ok: true,
        message: "Application approved",
        userId: user.id,
        userName: user.name,
        clientRef: user.clientRef,
        activationPath: `/activate#token=${setupToken}`,
        activationExpiresAt: setupExpiresAt.toISOString(),
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Reject application
  app.post("/api/admin/applications/:id/reject", requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const [app] = await db.select().from(applications).where(eq(applications.id, id));
      if (!app) return res.status(404).json({ message: "Application not found" });
      if (app.status !== "pending") return res.status(400).json({ message: "Application already processed" });

      await db.update(applications)
        .set({ status: "rejected", notes: req.body.notes || null })
        .where(eq(applications.id, id));
      res.json({ ok: true, message: "Application rejected" });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Platform stats
  app.get("/api/admin/stats", requireAdmin, async (req, res) => {
    try {
      const [userCount] = await db.select({ count: sql<number>`count(*)` }).from(users);
      const [txCount] = await db.select({ count: sql<number>`count(*)` }).from(transactions);
      const [pendingCount] = await db.select({ count: sql<number>`count(*)` }).from(transactions).where(eq(transactions.status, "pending"));
      const { rows: assetBuckets } = await pool.query(
        `SELECT COALESCE(NULLIF(a.currency, ''), NULLIF(u.display_currency, ''), 'CAD') AS currency,
                COALESCE(SUM(a.balance), 0)::text AS total
         FROM accounts a
         LEFT JOIN users u ON u.id = a.user_id
         GROUP BY 1`,
      );
      const { rows: volumeBuckets } = await pool.query(
        `SELECT COALESCE(NULLIF(fa.currency, ''), NULLIF(ta.currency, ''), NULLIF(fu.display_currency, ''), NULLIF(tu.display_currency, ''), 'CAD') AS currency,
                COALESCE(SUM(t.amount), 0)::text AS total
         FROM transactions t
         LEFT JOIN accounts fa ON fa.id = t.from_account_id
         LEFT JOIN users fu ON fu.id = fa.user_id
         LEFT JOIN accounts ta ON ta.id = t.to_account_id
         LEFT JOIN users tu ON tu.id = ta.user_id
         WHERE t.status = 'completed'
         GROUP BY 1`,
      );
      const distinctNonCad = Array.from(
        new Set(
          [...assetBuckets, ...volumeBuckets]
            .map((r: any) => String(r.currency || "CAD").toUpperCase())
            .filter((c) => c !== "CAD" && isBalanceCurrency(c)),
        ),
      );
      const fxRatesToCad =
        distinctNonCad.length > 0
          ? await fetchLiveFxRatesForTarget(distinctNonCad, "CAD").catch(() => new Map<string, number>())
          : new Map<string, number>();

      const sumBucketsInCad = (rows: any[]) =>
        rows
          .reduce((acc, r) => {
            const curr = String(r.currency || "CAD").toUpperCase();
            const rate = curr === "CAD" ? 1 : (fxRatesToCad.get(curr) ?? 1);
            return acc + Number(r.total || 0) * rate;
          }, 0)
          .toFixed(2);

      let pendingSecondAdminCount = 0;
      let pendingAccountRequestsCount = 0;
      try {
        const { rows } = await pool.query(`SELECT COUNT(*)::int AS count FROM admin_posting_requests WHERE status = 'pending_second_admin'`);
        pendingSecondAdminCount = rows[0]?.count ?? 0;
      } catch { /* ignore when DB mock */ }
      try {
        const { rows } = await pool.query(`SELECT COUNT(*)::int AS count FROM account_opening_requests WHERE status = 'pending'`);
        pendingAccountRequestsCount = rows[0]?.count ?? 0;
      } catch { /* ignore when DB mock */ }
      res.json({
        userCount: Number(userCount?.count ?? 0),
        txCount: Number(txCount?.count ?? 0),
        pendingCount: Number(pendingCount?.count ?? 0),
        pendingSecondAdminCount,
        pendingAccountRequestsCount,
        totalVolume: sumBucketsInCad(volumeBuckets),
        totalAssets: sumBucketsInCad(assetBuckets),
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Admin: list all client account opening requests
  app.get("/api/admin/account-requests", requireAdmin, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { rows } = await pool.query(
        `SELECT r.id,
                r.user_id AS "userId",
                u.name AS "userName",
                u.email AS "userEmail",
                u.client_ref AS "userClientRef",
                r.account_type AS "accountType",
                r.requested_display_name AS "requestedDisplayName",
                r.ownership_structure AS "ownershipStructure",
                r.investment_objective AS "investmentObjective",
                r.risk_tolerance AS "riskTolerance",
                r.funding_source AS "fundingSource",
                r.expected_initial_funding AS "expectedInitialFunding",
                r.jurisdiction,
                r.additional_notes AS "additionalNotes",
                r.status,
                r.admin_notes AS "adminNotes",
                r.created_account_id AS "createdAccountId",
                a.account_number AS "createdAccountNumber",
                COALESCE(NULLIF(a.display_name, ''), a.account_type) AS "createdAccountLabel",
                r.reviewed_by_staff_name AS "reviewedByStaffName",
                r.reviewed_at AS "reviewedAt",
                r.created_at AS "createdAt"
         FROM account_opening_requests r
         LEFT JOIN users u ON u.id = r.user_id
         LEFT JOIN accounts a ON a.id = r.created_account_id
         ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.id DESC`,
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Failed to load account opening requests" });
    }
  });

  // Admin: approve a pending account opening request and provision the real account
  app.post("/api/admin/account-requests/:id/approve", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ message: "Invalid account opening request ID" });
    }
    const requestId = parsedId.data;
    const bodySchema = z.object({
      adminNotes: z.string().trim().max(1000).optional(),
      displayName: z.string().trim().max(80).optional(),
    });
    const parsedBody = bodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      return res.status(400).json({ message: parsedBody.error.issues[0]?.message || "Invalid approval details" });
    }

    const staffName = req.adminStaff
      ? `${req.adminStaff.displayName} (@${req.adminStaff.username})`
      : "Configured administrator";

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");

      const { rows: [reqRow] } = await client.query(
        `SELECT * FROM account_opening_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      if (!reqRow) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "Account opening request not found" });
      }
      if (reqRow.status !== "pending") {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: `Request has already been ${reqRow.status}` });
      }
      if (!INVESTMENT_ACCOUNT_TYPES.has(reqRow.account_type)) {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: "Unsupported investment account type on request" });
      }

      const { rows: [userRow] } = await client.query(
        `SELECT id, name, email, client_ref AS "clientRef" FROM users WHERE id = $1 FOR UPDATE`,
        [reqRow.user_id],
      );
      if (!userRow) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "Client profile no longer exists" });
      }

      const finalDisplayName =
        parsedBody.data.displayName?.trim() ||
        (reqRow.requested_display_name ? String(reqRow.requested_display_name).trim() : null) ||
        null;

      let newAccountNumber = generateNumericAccountNumber();
      for (let attempt = 0; attempt < 8; attempt++) {
        const dupRes = await client.query(`SELECT id FROM accounts WHERE account_number = $1 LIMIT 1`, [newAccountNumber]);
        if (dupRes.rowCount === 0) break;
        newAccountNumber = generateNumericAccountNumber();
      }
      const { rows: [newAccount] } = await client.query(
        `INSERT INTO accounts (user_id, account_number, account_type, ownership_structure, display_name, balance, is_demo)
         VALUES ($1, $2, $3, $4, $5, '0.00', FALSE)
         RETURNING id, account_number AS "accountNumber", user_id AS "userId",
                   account_type AS "accountType", ownership_structure AS "ownershipStructure",
                   display_name AS "displayName",
                   balance::text AS balance, is_demo AS "isDemo", created_at AS "createdAt"`,
        [reqRow.user_id, newAccountNumber, reqRow.account_type, reqRow.ownership_structure || null, finalDisplayName],
      );

      const notesValue = parsedBody.data.adminNotes?.trim() || null;
      const { rows: [updatedRequest] } = await client.query(
        `UPDATE account_opening_requests
         SET status = 'approved',
             created_account_id = $2,
             admin_notes = $3,
             reviewed_by_staff_name = $4,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING id, status, created_account_id AS "createdAccountId",
                   admin_notes AS "adminNotes", reviewed_by_staff_name AS "reviewedByStaffName",
                   reviewed_at AS "reviewedAt"`,
        [requestId, newAccount.id, notesValue, staffName],
      );

      await client.query("COMMIT");
      await enrollAccountMaintenanceIfConfigured(newAccount.id);
      const { rows: [refreshedAccount] } = await pool.query(
        `SELECT id, account_number AS "accountNumber", user_id AS "userId",
                account_type AS "accountType", display_name AS "displayName",
                balance::text AS balance, is_demo AS "isDemo", created_at AS "createdAt"
         FROM accounts WHERE id = $1`,
        [newAccount.id],
      );
      return res.json({
        ok: true,
        message: "Account opening request approved and account opened",
        request: updatedRequest,
        account: refreshedAccount || newAccount,
      });
    } catch (err: any) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      return res.status(500).json({ message: err?.message || "Failed to approve account opening request" });
    } finally {
      client?.release();
    }
  });

  // Admin: reject a pending account opening request
  app.post("/api/admin/account-requests/:id/reject", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ message: "Invalid account opening request ID" });
    }
    const requestId = parsedId.data;
    const bodySchema = z.object({
      adminNotes: z.string().trim().max(1000).optional(),
    });
    const parsedBody = bodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      return res.status(400).json({ message: parsedBody.error.issues[0]?.message || "Invalid rejection note" });
    }

    const staffName = req.adminStaff
      ? `${req.adminStaff.displayName} (@${req.adminStaff.username})`
      : "Configured administrator";
    const notesValue = parsedBody.data.adminNotes?.trim() || "Declined following compliance review.";

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows: [reqRow] } = await client.query(
        `SELECT id, status FROM account_opening_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      if (!reqRow) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "Account opening request not found" });
      }
      if (reqRow.status !== "pending") {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: `Request has already been ${reqRow.status}` });
      }
      const { rows: [updatedRequest] } = await client.query(
        `UPDATE account_opening_requests
         SET status = 'rejected',
             admin_notes = $2,
             reviewed_by_staff_name = $3,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING id, status, admin_notes AS "adminNotes",
                   reviewed_by_staff_name AS "reviewedByStaffName",
                   reviewed_at AS "reviewedAt"`,
        [requestId, notesValue, staffName],
      );
      await client.query("COMMIT");
      return res.json({
        ok: true,
        message: "Account opening request rejected",
        request: updatedRequest,
      });
    } catch (err: any) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      return res.status(500).json({ message: err?.message || "Failed to reject account opening request" });
    } finally {
      client?.release();
    }
  });

  // All users with account summary and security posture
  app.get("/api/admin/users", requireAdmin, async (req, res) => {
    try {
      if (!hasDatabaseConfig) {
        return res.json(getMemoryUsersForAdmin());
      }
      const allUsers = await db.select().from(users).orderBy(desc(users.createdAt));
      let mfaByUser = new Map<number, boolean>();
      try {
        const { rows: secRows } = await pool.query(`SELECT user_id, mfa_enabled FROM client_security`);
        mfaByUser = new Map(secRows.map((r: any) => [Number(r.user_id), Boolean(r.mfa_enabled)]));
      } catch { /* ignore when table unavailable */ }
      const result = await Promise.all(allUsers.map(async (u) => {
        const accs = await db.select().from(accounts).where(eq(accounts.userId, u.id));
        const targetCurr = clientBalanceCurrency(u);
        const currenciesNeeded = Array.from(
          new Set(
            accs
              .map((a) => accountCurrency(a, u))
              .filter((curr) => curr !== targetCurr),
          ),
        );
        let totalBalance = 0;
        if (currenciesNeeded.length === 0) {
          totalBalance = accs.reduce((sum, a) => sum + Number(a.balance || 0), 0);
        } else {
          const fxMap = await fetchLiveFxRatesForTarget(currenciesNeeded, targetCurr).catch(() => new Map<string, number>());
          for (const a of accs) {
            const curr = accountCurrency(a, u);
            const rate = curr === targetCurr ? 1 : (fxMap.get(curr) ?? 1);
            totalBalance += Number(a.balance || 0) * rate;
          }
          totalBalance = Number(totalBalance.toFixed(2));
        }
        return {
          ...u,
          password: undefined,
          accountCount: accs.length,
          totalBalance,
          mfaEnabled: mfaByUser.get(u.id) ?? false,
        };
      }));
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Dedicated full client profile details for Admin Client Profile page
  app.get("/api/admin/users/:id/details", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ message: "Invalid client user ID" });
    }
    const userId = parsedId.data;
    try {
      if (!hasDatabaseConfig) {
        const memDetails = getMemoryUserDetails(userId);
        if (!memDetails) return res.status(404).json({ message: "Client profile not found" });
        const [sessions, extraVerification] = await Promise.all([
          listClientActiveSessions(userId),
          getClientExtraVerificationConfig(userId),
        ]);
        return res.json({
          ...memDetails,
          extraVerification,
          security: {
            ...memDetails.security,
            sessions,
          },
        });
      }
      const [userRow] = await db.select().from(users).where(eq(users.id, userId));
      if (!userRow) return res.status(404).json({ message: "Client profile not found" });
      const { password: _password, ...safeClient } = userRow as any;

      const userAccounts = await db.select().from(accounts).where(eq(accounts.userId, userId)).orderBy(accounts.id);
      const accountIds = userAccounts.map(a => a.id);

      const userPayees = await db.select().from(payees).where(eq(payees.userId, userId)).orderBy(desc(payees.createdAt));
      const payeeIds = userPayees.map(p => p.id);

      const userTransfers = await db
        .select()
        .from(institutionalTransfers)
        .where(eq(institutionalTransfers.userId, userId))
        .orderBy(desc(institutionalTransfers.createdAt));

      const rawUserInvestments = accountIds.length > 0
        ? await db.select().from(investments).where(inArray(investments.accountId, accountIds))
        : [];
      const [platformCfg, clientCtrlRec] = await Promise.all([
        getPlatformSettings(pool),
        getClientControlRecord(pool, userId),
      ]);
      const liveAdminValuation = resolveEffectiveLiveValuation(platformCfg, clientCtrlRec.features);
      const adminAccById = new Map(userAccounts.map((acc) => [acc.id, acc]));
      const adminHoldingsByCurrency = new Map<string, typeof rawUserInvestments>();
      for (const inv of rawUserInvestments) {
        const curr = accountCurrency(adminAccById.get(inv.accountId), userRow as any);
        const list = adminHoldingsByCurrency.get(curr) ?? [];
        list.push(inv);
        adminHoldingsByCurrency.set(curr, list);
      }
      const adminSyncedById = new Map<number, (typeof rawUserInvestments)[number]>();
      for (const [curr, group] of adminHoldingsByCurrency.entries()) {
        const syncedGroup = await syncHoldingsWithLiveMarket({
          holdings: group,
          targetCurrency: curr,
          enabled: liveAdminValuation,
          persistPrice: (id, price) => storage.updateInvestmentPrice(id, price),
        });
        for (const item of syncedGroup) {
          adminSyncedById.set(item.id, item);
        }
      }
      const userInvestments = rawUserInvestments.map((inv) => adminSyncedById.get(inv.id) ?? inv);

      const safeQuery = async <T = any>(sqlText: string, params: unknown[]): Promise<T[]> => {
        try {
          const { rows } = await pool.query(sqlText, params);
          return rows as T[];
        } catch {
          return [];
        }
      };

      const [
        contactRows,
        securityRows,
        securityEvents,
        recoveryRequests,
        setupTokens,
        applicationRows,
        currencyAuditRows,
        clientTransactions,
        feeEnrollmentsRows,
        managementContractRows,
        feeAssessmentsRows,
        accountRequestRows,
        accountExemptRows,
      ] = await Promise.all([
        safeQuery(
          `SELECT residential_address AS "residentialAddress", mailing_address AS "mailingAddress", updated_at AS "updatedAt"
           FROM client_contact_details WHERE user_id = $1`,
          [userId],
        ),
        safeQuery(
          `SELECT mfa_enabled AS "mfaEnabled",
                  version,
                  pending_expires AS "pendingSetupExpiresAt",
                  (pending_secret IS NOT NULL) AS "hasPendingSetup"
           FROM client_security WHERE user_id = $1`,
          [userId],
        ),
        safeQuery(
          `SELECT id,
                  event,
                  category,
                  outcome,
                  actor_type AS "actorType",
                  actor_label AS "actorLabel",
                  ip_address AS "ipAddress",
                  location,
                  device_summary AS "deviceSummary",
                  browser,
                  os,
                  device_type AS "deviceType",
                  session_prefix AS "sessionPrefix",
                  metadata,
                  created_at AS "createdAt"
           FROM client_security_events WHERE user_id = $1 ORDER BY id DESC LIMIT 40`,
          [userId],
        ),
        safeQuery(
          `SELECT id, status, created_at AS "createdAt", reviewed_at AS "reviewedAt"
           FROM client_recovery_requests WHERE user_id = $1 ORDER BY id DESC LIMIT 20`,
          [userId],
        ),
        safeQuery(
          `SELECT id, COALESCE(purpose, 'activation') AS purpose, expires_at AS "expiresAt",
                  consumed_at AS "consumedAt", created_at AS "createdAt"
           FROM account_setup_tokens WHERE user_id = $1 ORDER BY id DESC LIMIT 20`,
          [userId],
        ),
        safeQuery(
          `SELECT id, full_name AS "fullName", email, phone, date_of_birth AS "dateOfBirth",
                  nationality, address, city, country, employment_status AS "employmentStatus",
                  annual_income AS "annualIncome", investment_experience AS "investmentExperience",
                  risk_tolerance AS "riskTolerance", investment_goal AS "investmentGoal",
                  initial_deposit AS "initialDeposit", source_of_funds AS "sourceOfFunds",
                  status, notes, created_at AS "createdAt"
           FROM applications
           WHERE LOWER(email) = LOWER($1)
           ORDER BY id DESC LIMIT 1`,
          [userRow.email],
        ),
        safeQuery(
          `SELECT id, actor, previous_currency AS "previousCurrency", display_currency AS "displayCurrency",
                  reason, created_at AS "createdAt"
           FROM client_display_currency_audit WHERE user_id = $1 ORDER BY id DESC LIMIT 25`,
          [userId],
        ),
        (accountIds.length > 0 || payeeIds.length > 0)
          ? safeQuery(
              `SELECT t.id, t.from_account_id AS "fromAccountId", t.to_account_id AS "toAccountId",
                      t.payee_id AS "payeeId", t.amount::text AS amount, t.description,
                      t.transaction_type AS "transactionType", t.status,
                      t.entry_origin AS "entryOrigin", t.evidence_ref AS "evidenceRef",
                      t.audit_reason AS "auditReason", t.admin_notes AS "adminNotes",
                      t.created_by_staff_name AS "createdByStaffName",
                      t.approved_by_staff_name AS "approvedByStaffName",
                      t.created_at AS "createdAt",
                      COALESCE(NULLIF(fa.display_name, ''), fa.account_type) AS "fromAccountLabel",
                      fa.account_number AS "fromAccountNumber",
                      fa.currency AS "fromAccountCurrency",
                      COALESCE(NULLIF(ta.display_name, ''), ta.account_type) AS "toAccountLabel",
                      ta.account_number AS "toAccountNumber",
                      ta.currency AS "toAccountCurrency",
                      p.name AS "payeeName",
                      (SELECT apr.id FROM admin_posting_requests apr
                         WHERE apr.posted_transaction_id = t.id
                         ORDER BY apr.id DESC LIMIT 1) AS "postingRequestId",
                      (SELECT apr.status FROM admin_posting_requests apr
                         WHERE apr.posted_transaction_id = t.id
                         ORDER BY apr.id DESC LIMIT 1) AS "postingRequestStatus"
               FROM transactions t
               LEFT JOIN accounts fa ON fa.id = t.from_account_id
               LEFT JOIN accounts ta ON ta.id = t.to_account_id
               LEFT JOIN payees p ON p.id = t.payee_id
               WHERE t.from_account_id = ANY($1::int[])
                  OR t.to_account_id = ANY($1::int[])
                  OR t.payee_id = ANY($2::int[])
               ORDER BY t.created_at DESC, t.id DESC
               LIMIT 150`,
              [accountIds, payeeIds],
            )
          : Promise.resolve([]),
        safeQuery(
          `SELECT e.id, e.account_id AS "accountId", e.schedule_id AS "scheduleId", e.state,
                  e.first_charge_date AS "firstChargeDate", e.next_period AS "nextPeriod",
                  e.accepted_at AS "acceptedAt", e.created_at AS "createdAt",
                  s.name AS "scheduleName", s.version AS "scheduleVersion",
                  s.total::text AS "scheduleTotal", s.currency AS "scheduleCurrency",
                  s.funding AS "scheduleFunding"
           FROM fee_enrollments e
           LEFT JOIN fee_schedules s ON s.id = e.schedule_id
           WHERE e.user_id = $1
           ORDER BY e.id DESC`,
          [userId],
        ),
        safeQuery(
          `SELECT id, account_id AS "accountId", opening_date AS "openingDate",
                  annual_minimum::text AS "annualMinimum", annual_rate_percent::text AS "annualRatePercent",
                  state, next_period AS "nextPeriod", accepted_at AS "acceptedAt", created_at AS "createdAt"
           FROM management_contracts WHERE user_id = $1 ORDER BY id DESC`,
          [userId],
        ),
        accountIds.length > 0
          ? safeQuery(
              `SELECT id, account_id AS "accountId", kind, period, due_date AS "dueDate",
                      total::text AS total, status, reason, created_at AS "createdAt"
               FROM fee_assessments
               WHERE account_id = ANY($1::int[])
               ORDER BY id DESC LIMIT 50`,
              [accountIds],
            )
          : Promise.resolve([]),
        safeQuery(
          `SELECT r.id, r.account_type AS "accountType", r.requested_display_name AS "requestedDisplayName",
                  r.ownership_structure AS "ownershipStructure", r.investment_objective AS "investmentObjective",
                  r.risk_tolerance AS "riskTolerance", r.funding_source AS "fundingSource",
                  r.expected_initial_funding AS "expectedInitialFunding", r.jurisdiction,
                  r.additional_notes AS "additionalNotes", r.status, r.admin_notes AS "adminNotes",
                  r.created_account_id AS "createdAccountId", a.account_number AS "createdAccountNumber",
                  r.reviewed_by_staff_name AS "reviewedByStaffName", r.reviewed_at AS "reviewedAt",
                  r.created_at AS "createdAt"
           FROM account_opening_requests r
           LEFT JOIN accounts a ON a.id = r.created_account_id
           WHERE r.user_id = $1
           ORDER BY r.id DESC`,
          [userId],
        ),
        accountIds.length > 0
          ? safeQuery<{ id: number; maintenanceFeeExempt: boolean }>(
              `SELECT id, COALESCE(maintenance_fee_exempt, FALSE) AS "maintenanceFeeExempt"
               FROM accounts WHERE user_id = $1`,
              [userId],
            )
          : Promise.resolve([]),
      ]);

      const exemptByAccountId = new Map(accountExemptRows.map(r => [Number(r.id), Boolean(r.maintenanceFeeExempt)]));
      const enrichedAccounts = userAccounts.map(acc => ({
        ...acc,
        maintenanceFeeExempt: exemptByAccountId.get(acc.id) ?? false,
      }));

      const userTargetCurrency = clientBalanceCurrency(userRow as any);
      const mixedCurrencies = Array.from(
        new Set(
          userAccounts
            .map((acc) => accountCurrency(acc, userRow as any))
            .filter((curr) => curr !== userTargetCurrency),
        ),
      );
      let totalBalance = 0;
      if (mixedCurrencies.length === 0) {
        totalBalance = userAccounts.reduce((sum, acc) => sum + Number(acc.balance || 0), 0);
      } else {
        const fxMap = await fetchLiveFxRatesForTarget(mixedCurrencies, userTargetCurrency).catch(() => new Map<string, number>());
        for (const acc of userAccounts) {
          const curr = accountCurrency(acc, userRow as any);
          const rate = curr === userTargetCurrency ? 1 : (fxMap.get(curr) ?? 1);
          totalBalance += Number(acc.balance || 0) * rate;
        }
        totalBalance = Number(totalBalance.toFixed(2));
      }
      const completedClientTxnIds = clientTransactions
        .filter((t: any) => t.status === "completed")
        .map((t: any) => Number(t.id));
      const [bankingPreferences, clientControls, userCards, activeSessions, kycBundle, effective2faPolicy, extraVerification, cashPostingsByTxn, userFixedTerms] = await Promise.all([
        getClientBankingPreferences(pool, userId),
        getClientControlRecord(pool, userId),
        getCardsForUser(pool, userId),
        listClientActiveSessions(userId),
        getClientKycBundle(pool, userId),
        resolveEffective2faPolicy(userId),
        getClientExtraVerificationConfig(userId),
        loadCashPostingsByTransactionIds(pool, completedClientTxnIds),
        listClientFixedTermPositions(pool, userId),
      ]);
      const enrichedClientTransactions = clientTransactions.map((t: any) => ({
        ...t,
        cashPostings: t.status === "completed" ? (cashPostingsByTxn.get(Number(t.id)) ?? []) : [],
      }));

      res.json({
        user: {
          ...safeClient,
          accountCount: userAccounts.length,
          totalBalance,
        },
        contactDetails: contactRows[0] ?? null,
        bankingPreferences,
        controls: clientControls,
        extraVerification,
        cards: userCards,
        kyc: kycBundle,
        security: {
          mfaEnabled: Boolean(securityRows[0]?.mfaEnabled),
          version: Number(securityRows[0]?.version ?? 0),
          hasPendingSetup: Boolean(securityRows[0]?.hasPendingSetup),
          pendingSetupExpiresAt: securityRows[0]?.pendingSetupExpiresAt
            ? new Date(securityRows[0].pendingSetupExpiresAt).toISOString()
            : null,
          challengeTtlMinutes: effective2faPolicy.challengeTtlMinutes,
          setupTtlMinutes: effective2faPolicy.setupTtlMinutes,
          sessionTtlHours: effective2faPolicy.sessionTtlHours,
          totpToleranceSeconds: effective2faPolicy.totpToleranceSeconds,
          usingPlatformDefaults: effective2faPolicy.usingPlatformDefaults,
          overrides: effective2faPolicy.overrides,
          events: securityEvents,
          sessions: activeSessions,
          recoveryRequests,
          setupTokens,
        },
        application: applicationRows[0] ?? null,
        accounts: enrichedAccounts,
        accountRequests: accountRequestRows,
        investments: userInvestments,
        fixedTermPositions: userFixedTerms,
        transactions: enrichedClientTransactions,
        payees: userPayees,
        institutionalTransfers: userTransfers,
        displayCurrencyAudit: currencyAuditRows,
        fees: {
          enrollments: feeEnrollmentsRows,
          contracts: managementContractRows,
          assessments: feeAssessmentsRows,
        },
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Failed to load client details" });
    }
  });

  // Admin: generate a one-time password reset link for any client at any time
  app.post("/api/admin/users/:id/password-reset-link", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ message: "Invalid client user ID" });
    }
    const userId = parsedId.data;
    const resetToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(resetToken).digest("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows: [userRow] } = await client.query(
        `SELECT id, name, email, client_ref AS "clientRef" FROM users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      if (!userRow) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "Client profile not found" });
      }

      // Invalidate any previously issued unused admin reset tokens for this user
      await client.query(
        `UPDATE account_setup_tokens
         SET consumed_at = NOW()
         WHERE user_id = $1 AND purpose = 'admin_reset' AND consumed_at IS NULL`,
        [userId],
      );

      await client.query(
        `INSERT INTO account_setup_tokens (user_id, token_hash, purpose, expires_at)
         VALUES ($1, $2, 'admin_reset', $3)`,
        [userId, tokenHash, expiresAt],
      );

      await audit(client, userId, "password_reset_link_issued", {
        req,
        category: "auth",
        severity: "warning",
        actorType: "admin",
        targetClientRef: userRow.clientRef ?? null,
      });

      await client.query("COMMIT");
      return res.json({
        ok: true,
        userId: userRow.id,
        userName: userRow.name,
        email: userRow.email,
        clientRef: userRow.clientRef,
        resetPath: `/activate#token=${resetToken}&mode=reset`,
        expiresAt: expiresAt.toISOString(),
      });
    } catch (err: any) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      return res.status(500).json({ message: err?.message || "Failed to generate password reset link" });
    } finally {
      client?.release();
    }
  });

  // Restrict / unrestrict a user login
  app.post("/api/admin/users/:id/restrict", requireAdmin, async (req, res) => {
    try {
      const targetUserId = parseInt(req.params.id);
      const { restricted, message } = req.body as { restricted: boolean; message?: string };
      const updated = await storage.updateUser(targetUserId, {
        loginRestricted: restricted,
        loginRestrictionMessage: restricted ? (message || null) : null,
      });
      await audit(pool, targetUserId, restricted ? "login_restricted" : "login_unrestricted", {
        req,
        category: "admin_action",
        severity: "warning",
        actorType: "admin",
        targetClientRef: updated.clientRef ?? null,
        metadata: { restricted, reason: message || null },
      });
      res.json({ success: true, loginRestricted: updated.loginRestricted });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Freeze / unfreeze an account (compliance / fraud)
  app.post("/api/admin/users/:id/freeze", requireAdmin, async (req, res) => {
    try {
      const targetUserId = parseInt(req.params.id);
      const { frozen, reason } = req.body as { frozen: boolean; reason?: string };
      const updated = await storage.updateUser(targetUserId, {
        accountFrozen: frozen,
        freezeReason: frozen ? (reason || null) : null,
        frozenAt: frozen ? new Date() : null,
      } as any);
      // Destroy all active sessions for this user so they are immediately logged out
      if (frozen) {
        const client = await pool.connect();
        try {
          await revokeSessions(client, targetUserId);
        } finally {
          client.release();
        }
      }
      await audit(pool, targetUserId, frozen ? "account_frozen" : "account_unfrozen", {
        req,
        category: "admin_action",
        severity: frozen ? "critical" : "warning",
        actorType: "admin",
        targetClientRef: updated.clientRef ?? null,
        metadata: { frozen, reason: reason || null },
      });
      res.json({ success: true, accountFrozen: (updated as any).accountFrozen });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Manually verify and activate an account awaiting initial deposit
  app.post("/api/admin/users/:id/activate-account", requireAdmin, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ message: "Invalid client user ID" });
    }
    const userId = parsedId.data;
    try {
      const kycStatus = await getEffectiveKycStatus(pool, userId);
      if (kycStatus !== "verified") {
        return res.status(400).json({
          message: "Client KYC verification must be approved (Verified) before activating the account.",
          code: "KYC_REQUIRED",
        });
      }
      const { rows: [updated] } = await pool.query(
        `UPDATE users
         SET initial_deposit_status = 'completed'
         WHERE id = $1
         RETURNING id, client_ref AS "clientRef", initial_deposit_status AS "initialDepositStatus"`,
        [userId],
      );
      if (!updated) {
        return res.status(404).json({ message: "Client profile not found" });
      }
      await audit(pool, userId, "admin_account_activated", {
        req,
        category: "admin_action",
        severity: "warning",
        actorType: "admin",
        targetClientRef: updated.clientRef ?? null,
      });
      return res.json({ ok: true, initialDepositStatus: updated.initialDepositStatus });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to activate client account" });
    }
  });

  // Approve a pending client transaction (after verifying real-world movement)
  app.post("/api/admin/transactions/:id/approve", requireAdmin, async (req, res) => {
    try {
      if (!req.adminStaff && !process.env.ADMIN_PASSWORD) {
        return res.status(503).json({ message: "Payment verification is not configured" });
      }
      const id = parseInt(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ message: "Invalid transaction ID" });
      }
      const { rows: [txnOriginRow] } = await pool.query(
        `SELECT t.entry_origin AS "entryOrigin",
                (SELECT apr.id FROM admin_posting_requests apr
                 WHERE apr.posted_transaction_id = t.id AND apr.status = 'pending_second_admin'
                 LIMIT 1) AS "pendingPostingId"
         FROM transactions t WHERE t.id = $1`,
        [id],
      );
      if (txnOriginRow && (txnOriginRow.entryOrigin === "staff" || txnOriginRow.pendingPostingId != null)) {
        return res.status(403).json({
          message: "Staff-initiated postings require second-admin approval in the Dual-Control queue.",
        });
      }

      let verificationNote: string | undefined;
      let notifyClient = true;
      let approveChannels: NotificationChannel[] | undefined;
      let approveClientMessage: string | undefined;
      let approveSubject: string | undefined;
      if (req.adminStaff) {
        const parsed = reviewApproveClientRequestSchema.parse(req.body);
        verificationNote = parsed.verificationNote?.trim() || undefined;
        notifyClient = parsed.notifyClient !== false;
        approveChannels = parsed.channels;
        approveClientMessage = parsed.clientMessage?.trim() || undefined;
        approveSubject = parsed.notificationSubject?.trim() || undefined;
      } else if (req.body && typeof req.body === "object") {
        if (typeof req.body.verificationNote === "string") {
          verificationNote = req.body.verificationNote.trim() || undefined;
        }
        if (typeof req.body.notifyClient === "boolean") {
          notifyClient = req.body.notifyClient;
        }
        if (Array.isArray(req.body.channels)) {
          const valid = req.body.channels.filter((c: unknown): c is NotificationChannel =>
            notificationChannelSchema.safeParse(c).success,
          );
          if (valid.length > 0) approveChannels = valid;
        }
        if (typeof req.body.clientMessage === "string") {
          approveClientMessage = req.body.clientMessage.trim() || undefined;
        }
        if (typeof req.body.notificationSubject === "string") {
          approveSubject = req.body.notificationSubject.trim() || undefined;
        }
      }

      const approvalResult = await approvePayment(pool, id);

      const staffName = req.adminStaff
        ? `${req.adminStaff.displayName} (@${req.adminStaff.username})`
        : "Configured administrator";
      const reasonText = verificationNote || "Real-world funds movement verified";

      await pool.query(
        `UPDATE transactions
         SET approved_by_staff_id = $2,
             approved_by_staff_name = $3,
             approved_at = NOW(),
             audit_reason = COALESCE(audit_reason, $4)
         WHERE id = $1`,
        [id, req.adminStaff?.id ?? null, staffName, reasonText],
      );
      if (approvalResult.creditTransactionId) {
        await pool.query(
          `UPDATE transactions
           SET approved_by_staff_id = $2,
               approved_by_staff_name = $3,
               approved_at = NOW(),
               audit_reason = COALESCE(audit_reason, $4)
           WHERE id = $1`,
          [approvalResult.creditTransactionId, req.adminStaff?.id ?? null, staffName, reasonText],
        );
      }

      await pool.query(
        `UPDATE users u
         SET initial_deposit_status = 'completed'
         FROM transactions t
         JOIN accounts a ON a.id = t.to_account_id
         WHERE t.id = $1
           AND t.from_account_id IS NULL
           AND t.to_account_id IS NOT NULL
           AND u.id = a.user_id
           AND u.initial_deposit_status IN ('required', 'pending_review')`,
        [id],
      );

      await recordTransactionAudit(pool, {
        transactionId: id,
        entryOrigin: "client",
        action: "request_approved",
        actorType: "staff",
        actorStaffId: req.adminStaff?.id ?? null,
        actorName: staffName,
        reason: reasonText,
      });
      if (approvalResult.creditTransactionId) {
        await recordTransactionAudit(pool, {
          transactionId: approvalResult.creditTransactionId,
          entryOrigin: "client",
          action: "request_approved",
          actorType: "staff",
          actorStaffId: req.adminStaff?.id ?? null,
          actorName: staffName,
          reason: `${reasonText} (FX credit leg paired with TXN-${id})`,
        });
      }

      let clientNotified = false;
      let notificationError: string | null = null;
      if (notifyClient) {
        try {
          const [txn] = await db.select().from(transactions).where(eq(transactions.id, id));
          const creditTxn = approvalResult.creditTransactionId
            ? (await db.select().from(transactions).where(eq(transactions.id, approvalResult.creditTransactionId)))[0]
            : undefined;
          if (txn) {
            let ownerUserId: number | null = null;
            let fromAccountName: string | null = null;
            let toAccountName: string | null = null;
            let payeeName: string | null = null;
            let currencyAccount: any = null;
            const effectiveFromAccId = txn.fromAccountId;
            const effectiveToAccId = creditTxn?.toAccountId ?? txn.toAccountId;
            if (effectiveFromAccId) {
              const [srcAcc] = await db.select().from(accounts).where(eq(accounts.id, effectiveFromAccId));
              if (srcAcc) {
                ownerUserId = srcAcc.userId;
                fromAccountName = srcAcc.accountNumber
                  ? `${accountLabel(srcAcc)} (${srcAcc.accountNumber})`
                  : accountLabel(srcAcc);
                currencyAccount = srcAcc;
              }
            }
            if (effectiveToAccId) {
              const [destAcc] = await db.select().from(accounts).where(eq(accounts.id, effectiveToAccId));
              if (destAcc) {
                if (!ownerUserId) ownerUserId = destAcc.userId;
                toAccountName = destAcc.accountNumber
                  ? `${accountLabel(destAcc)} (${destAcc.accountNumber})`
                  : accountLabel(destAcc);
                if (!currencyAccount) currencyAccount = destAcc;
              }
            }
            if (txn.payeeId) {
              const [p] = await db.select().from(payees).where(eq(payees.id, txn.payeeId));
              if (p) {
                payeeName = p.bankName ? `${p.name} (${p.bankName})` : p.name;
              }
            }
            if (ownerUserId) {
              const [ownerUser] = await db
                .select({ id: users.id, displayCurrency: users.displayCurrency, clientRef: users.clientRef })
                .from(users)
                .where(eq(users.id, ownerUserId));
              const resolvedCurrency = accountCurrency(currencyAccount, ownerUser);
              const fxInfo = approvalResult.fxConversion;
              const formattedAmount = fxInfo
                ? `${formatBalance(fxInfo.debitAmount, fxInfo.fromCurrency as BalanceCurrency)} → ${formatBalance(fxInfo.creditAmount, fxInfo.toCurrency as BalanceCurrency)} (Live FX @ ${fxInfo.fxRate.toFixed(4)})`
                : formatBalance(txn.amount, resolvedCurrency);
              const notifRecord = await sendTransactionApprovedNotification(pool, ownerUserId, {
                transactionId: id,
                formattedAmount,
                accountName: toAccountName ?? fromAccountName,
                confirmationNote: verificationNote,
                clientMessage: approveClientMessage,
                customSubject: approveSubject,
                channels: approveChannels,
                sentByStaffName: staffName,
                transferDetails: {
                  transactionType: txn.transactionType,
                  fromAccountName,
                  toAccountName,
                  payeeName,
                  description: txn.description ?? null,
                  evidenceRef: (txn as any).evidenceRef ?? null,
                },
              });
              clientNotified = Boolean(notifRecord);
              if (notifRecord) {
                await audit(pool, ownerUserId, "transaction_approved_notified", {
                  req,
                  category: "money_movement",
                  outcome: "success",
                  actorType: "admin",
                  actorLabel: staffName,
                  targetClientRef: ownerUser?.clientRef ?? null,
                  metadata: {
                    transactionId: id,
                    creditTransactionId: approvalResult.creditTransactionId ?? null,
                    fxConversion: fxInfo ?? null,
                    channels: notifRecord.channelsRequested,
                    notificationId: notifRecord.id,
                  },
                });
              }
            }
          }
        } catch (notifErr: any) {
          notificationError = notifErr?.message || "Failed to send approval notification";
        }
      }

      res.json({
        ok: true,
        creditTransactionId: approvalResult.creditTransactionId ?? null,
        fxConversion: approvalResult.fxConversion ?? null,
        message: clientNotified
          ? "Transaction approved and client notified"
          : notificationError
            ? `Transaction approved (notification failed: ${notificationError})`
            : "Transaction approved",
        clientNotified,
        notificationError,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Verification confirmation is required" });
      }
      res.status(err instanceof FundsAccessError ? err.status : 500).json({ message: err instanceof FundsAccessError ? err.message : "Payment approval failed" });
    }
  });

  // Reject a pending client transaction (requires rejection reason for staff reviews; optionally notifies client)
  app.post("/api/admin/transactions/:id/reject", requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        return res.status(400).json({ message: "Invalid transaction ID" });
      }
      const rejectPayloadSchema = z
        .object({
          reason: req.adminStaff
            ? z.string().trim().min(5, "Rejection reason must be at least 5 characters").max(500)
            : z.string().trim().max(500).optional(),
          notifyClient: z.boolean().optional().default(false),
          clientMessage: z.string().trim().max(2000).optional(),
          notificationSubject: z.string().trim().max(180).optional(),
          channels: z.array(notificationChannelSchema).min(1).optional(),
        })
        .strict();
      const parsed = rejectPayloadSchema.parse(req.body ?? {});
      const reason = parsed.reason?.trim() || "Rejected by administrator";
      const notifyClient = Boolean(parsed.notifyClient);
      const customClientMessage = parsed.clientMessage?.trim() || undefined;

      const staffName = req.adminStaff
        ? `${req.adminStaff.displayName} (@${req.adminStaff.username})`
        : "Configured administrator";

      const rejectedInfo = await db.transaction(async (tx) => {
        const [txn] = await tx.select().from(transactions).where(eq(transactions.id, id)).for("update");
        if (!txn) throw new FundsAccessError("Transaction not found",404);
        if ((txn as any).entryOrigin === "staff") {
          throw new FundsAccessError("Staff-initiated postings must be rejected in the Dual-Control queue", 409);
        }
        if (txn.status !== "pending") throw new FundsAccessError("Only pending transactions can be rejected",400);
        // Refund source account if balance was deducted
        if (txn.fromAccountId && !txn.cashDebitDeferred) {
          await tx.update(accounts)
            .set({ balance: sql`${accounts.balance} + ${txn.amount}` })
            .where(eq(accounts.id, txn.fromAccountId));
        }
        await tx.update(transactions)
          .set({
            status: "failed",
            adminNotes: reason,
            approvedByStaffId: req.adminStaff?.id ?? null,
            approvedByStaffName: staffName,
            approvedAt: new Date(),
            auditReason: reason,
          } as any)
          .where(eq(transactions.id, id));

        let ownerUserId: number | null = null;
        let primaryAccountName: string | null = null;
        let fromAccountName: string | null = null;
        let toAccountName: string | null = null;
        let payeeName: string | null = null;
        let currencyAccount: any = null;
        if (txn.fromAccountId) {
          const [srcAcc] = await tx.select().from(accounts).where(eq(accounts.id, txn.fromAccountId));
          if (srcAcc) {
            ownerUserId = srcAcc.userId;
            fromAccountName = srcAcc.accountNumber
              ? `${accountLabel(srcAcc)} (${srcAcc.accountNumber})`
              : accountLabel(srcAcc);
            primaryAccountName = fromAccountName;
            currencyAccount = srcAcc;
          }
        }
        if (txn.toAccountId) {
          const [destAcc] = await tx.select().from(accounts).where(eq(accounts.id, txn.toAccountId));
          if (destAcc) {
            if (!ownerUserId) ownerUserId = destAcc.userId;
            toAccountName = destAcc.accountNumber
              ? `${accountLabel(destAcc)} (${destAcc.accountNumber})`
              : accountLabel(destAcc);
            if (!primaryAccountName) primaryAccountName = toAccountName;
            if (!currencyAccount) currencyAccount = destAcc;
          }
        }
        if (txn.payeeId) {
          const [p] = await tx.select().from(payees).where(eq(payees.id, txn.payeeId));
          if (p) {
            payeeName = p.bankName ? `${p.name} (${p.bankName})` : p.name;
          }
        }

        if (!txn.fromAccountId && txn.toAccountId) {
          const [destAcc] = await tx.select({ userId: accounts.userId }).from(accounts).where(eq(accounts.id, txn.toAccountId));
          if (destAcc?.userId) {
            const ownerAccounts = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.userId, destAcc.userId));
            const ownerAccIds = ownerAccounts.map(a => a.id);
            const pendingDeposits = ownerAccIds.length > 0
              ? await tx.select({ id: transactions.id })
                  .from(transactions)
                  .where(and(
                    inArray(transactions.toAccountId, ownerAccIds),
                    sql`${transactions.fromAccountId} IS NULL`,
                    eq(transactions.status, "pending"),
                  ))
                  .limit(1)
              : [];
            if (pendingDeposits.length === 0) {
              await tx.update(users)
                .set({ initialDepositStatus: "required" })
                .where(and(eq(users.id, destAcc.userId), eq(users.initialDepositStatus, "pending_review")));
            }
          }
        }

        return {
          amount: txn.amount,
          transactionType: txn.transactionType,
          description: txn.description ?? null,
          evidenceRef: (txn as any).evidenceRef ?? null,
          ownerUserId,
          primaryAccountName,
          fromAccountName,
          toAccountName,
          payeeName,
          currencyAccount,
        };
      });

      await recordTransactionAudit(pool, {
        transactionId: id,
        entryOrigin: "client",
        action: "request_rejected",
        actorType: "staff",
        actorStaffId: req.adminStaff?.id ?? null,
        actorName: staffName,
        reason,
      });

      let clientNotified = false;
      let notificationError: string | null = null;
      if (notifyClient && rejectedInfo.ownerUserId) {
        try {
          const [ownerUser] = await db
            .select({ id: users.id, displayCurrency: users.displayCurrency, clientRef: users.clientRef })
            .from(users)
            .where(eq(users.id, rejectedInfo.ownerUserId));
          const resolvedCurrency = accountCurrency(rejectedInfo.currencyAccount, ownerUser);
          const formattedAmount = formatBalance(rejectedInfo.amount, resolvedCurrency);
          const notifRecord = await sendTransactionDeclinedNotification(pool, rejectedInfo.ownerUserId, {
            transactionId: id,
            formattedAmount,
            accountName: rejectedInfo.primaryAccountName,
            reason,
            clientMessage: customClientMessage,
            customSubject: parsed.notificationSubject,
            channels: parsed.channels,
            sentByStaffName: staffName,
            transferDetails: {
              transactionType: rejectedInfo.transactionType,
              fromAccountName: rejectedInfo.fromAccountName,
              toAccountName: rejectedInfo.toAccountName,
              payeeName: rejectedInfo.payeeName,
              description: rejectedInfo.description,
              evidenceRef: rejectedInfo.evidenceRef,
            },
          });
          clientNotified = Boolean(notifRecord);
          if (notifRecord) {
            await audit(pool, rejectedInfo.ownerUserId, "transaction_decline_notified", {
              req,
              category: "money_movement",
              outcome: "success",
              actorType: "admin",
              actorLabel: staffName,
              targetClientRef: ownerUser?.clientRef ?? null,
              metadata: {
                transactionId: id,
                channels: notifRecord.channelsRequested,
                notificationId: notifRecord.id,
              },
            });
          }
        } catch (notifErr: any) {
          notificationError = notifErr?.message || "Failed to send decline notification";
        }
      }

      res.json({
        ok: true,
        message: clientNotified
          ? "Transaction rejected and decline notification sent to client"
          : notificationError
            ? `Transaction rejected (notification failed: ${notificationError})`
            : "Transaction rejected",
        clientNotified,
        notificationError,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Rejection reason is required" });
      }
      res.status(err instanceof FundsAccessError ? err.status : 500).json({ message: err.message });
    }
  });

  // Notify or re-notify client with decline reason for an already-declined transaction
  app.post("/api/admin/transactions/:id/notify-decline", requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        return res.status(400).json({ message: "Invalid transaction ID" });
      }
      const parsed = z
        .object({
          reason: z.string().trim().min(5, "Decline reason must be at least 5 characters").max(2000),
          clientMessage: z.string().trim().max(2000).optional(),
          notificationSubject: z.string().trim().max(180).optional(),
          channels: z.array(notificationChannelSchema).min(1).default(["in_app", "email"]),
        })
        .strict()
        .parse(req.body ?? {});

      const [txn] = await db.select().from(transactions).where(eq(transactions.id, id));
      if (!txn) return res.status(404).json({ message: "Transaction not found" });
      if (txn.status !== "failed" && String(txn.status) !== "rejected") {
        return res.status(400).json({ message: "Decline notifications can only be sent for declined or failed transactions" });
      }

      let ownerUserId: number | null = null;
      let accountName: string | null = null;
      let fromAccountName: string | null = null;
      let toAccountName: string | null = null;
      let payeeName: string | null = null;
      let currencyAccount: any = null;
      if (txn.fromAccountId) {
        const [srcAcc] = await db.select().from(accounts).where(eq(accounts.id, txn.fromAccountId));
        if (srcAcc) {
          ownerUserId = srcAcc.userId;
          fromAccountName = srcAcc.accountNumber
            ? `${accountLabel(srcAcc)} (${srcAcc.accountNumber})`
            : accountLabel(srcAcc);
          accountName = fromAccountName;
          currencyAccount = srcAcc;
        }
      }
      if (txn.toAccountId) {
        const [destAcc] = await db.select().from(accounts).where(eq(accounts.id, txn.toAccountId));
        if (destAcc) {
          if (!ownerUserId) ownerUserId = destAcc.userId;
          toAccountName = destAcc.accountNumber
            ? `${accountLabel(destAcc)} (${destAcc.accountNumber})`
            : accountLabel(destAcc);
          if (!accountName) accountName = toAccountName;
          if (!currencyAccount) currencyAccount = destAcc;
        }
      }
      if (txn.payeeId) {
        const [p] = await db.select().from(payees).where(eq(payees.id, txn.payeeId));
        if (p) {
          payeeName = p.bankName ? `${p.name} (${p.bankName})` : p.name;
        }
      }
      if (!ownerUserId) {
        return res.status(404).json({ message: "Could not locate owning client for this transaction" });
      }

      const [ownerUser] = await db
        .select({ id: users.id, displayCurrency: users.displayCurrency, clientRef: users.clientRef })
        .from(users)
        .where(eq(users.id, ownerUserId));
      const staffName = req.adminStaff
        ? `${req.adminStaff.displayName} (@${req.adminStaff.username})`
        : "Configured administrator";
      const formattedAmount = formatBalance(txn.amount, accountCurrency(currencyAccount, ownerUser));

      const notifRecord = await sendTransactionDeclinedNotification(pool, ownerUserId, {
        transactionId: id,
        formattedAmount,
        accountName,
        reason: parsed.reason,
        clientMessage: parsed.clientMessage,
        customSubject: parsed.notificationSubject,
        channels: parsed.channels,
        sentByStaffName: staffName,
        transferDetails: {
          transactionType: txn.transactionType,
          fromAccountName,
          toAccountName,
          payeeName,
          description: txn.description ?? null,
          evidenceRef: (txn as any).evidenceRef ?? null,
        },
      });
      if (!notifRecord) {
        return res.status(500).json({ message: "Failed to dispatch decline notification" });
      }

      await audit(pool, ownerUserId, "transaction_decline_notified", {
        req,
        category: "money_movement",
        outcome: "success",
        actorType: "admin",
        actorLabel: staffName,
        targetClientRef: ownerUser?.clientRef ?? null,
        metadata: {
          transactionId: id,
          channels: notifRecord.channelsRequested,
          notificationId: notifRecord.id,
        },
      });

      res.json({ ok: true, message: "Decline notification sent to client", notification: notifRecord });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid notification payload" });
      }
      res.status(500).json({ message: err?.message || "Failed to notify client" });
    }
  });

  // ─── Institutional Transfer Routes ────────────────────────────────────────────

  // Client: submit a new institutional transfer request
  app.post("/api/institutional-transfers", requireAuth, requireActivatedClient, requireFundsAccess, requireLiquidationVerification, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const instControls = await getEffectiveClientControls(pool, (req.user as User).id);
      if (!instControls.effective.canInstitutionalTransfer) {
        return res.status(403).json({ message: "Institutional transfers are currently disabled for your profile." });
      }
      const destination = institutionalDestinationSchema.safeParse(req.body);
      if (!destination.success) {
        return res.status(400).json({ message: destination.error.issues[0].message });
      }
      const { institutionName, institutionAccountNumber, institutionCountry, destinationDetails, accountHolderType, accountHolderName } = destination.data;
      const { accountType, transferType, transferScope, partialAmount, accountId, portfolioSnapshot } = req.body;
      const isFullPortfolio = transferScope === "full-portfolio";
      if (!institutionName || !institutionAccountNumber || !accountType || !transferType || !transferScope) {
        return res.status(400).json({ message: "Missing required fields" });
      }
      if (!isFullPortfolio && !accountId) {
        return res.status(400).json({ message: "Account ID required for single-account transfers" });
      }
      const user = req.user as any;
      const record = await storage.createInstitutionalTransfer({
        userId: user.id,
        accountId: isFullPortfolio ? null : parseInt(accountId),
        institutionName,
        institutionAccountNumber,
        institutionCountry,
        destinationDetails: destinationDetails || null,
        accountType,
        transferType,
        transferScope,
        partialAmount: partialAmount ? String(partialAmount) : null,
        portfolioSnapshot: portfolioSnapshot ? JSON.stringify(portfolioSnapshot) : null,
        accountHolderType: accountHolderType || "own",
        accountHolderName: accountHolderName || null,
      } as any);
      res.json(record);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Client: list own institutional transfers
  app.get("/api/institutional-transfers", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      const records = await storage.getInstitutionalTransfers(user.id);
      res.json(records);
    } catch (_) {
      res.set("Cache-Control", "no-store").status(503).json(LIQUIDATION_STATUS_UNAVAILABLE);
    }
  });

  // Admin: list all institutional transfers (enriched with user info)
  app.get("/api/admin/institutional-transfers", requireAdmin, async (req, res) => {
    try {
      const records = await storage.getAllInstitutionalTransfers();
      const enriched = await Promise.all(records.map(async (r) => {
        const [user] = await db.select().from(users).where(eq(users.id, r.userId));
        const account = r.accountId
          ? (await db.select().from(accounts).where(eq(accounts.id, r.accountId)))[0]
          : null;
        return {
          ...r,
          userName: user?.name || "Unknown",
          userEmail: user?.email || "",
          userClientRef: user?.clientRef || null,
          accountType2: account?.accountType || (r.transferScope === "full-portfolio" ? "Full Portfolio" : ""),
          accountBalance: account?.balance || "0",
        };
      }));
      res.json(enriched);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  const dispatchInstitutionalStatusNotification = async (
    record: typeof institutionalTransfers.$inferSelect,
    nextStatus: string,
    notesText: string,
    staffName: string,
    options?: {
      channels?: NotificationChannel[];
      clientMessage?: string;
      notificationSubject?: string;
    },
  ): Promise<boolean> => {
    if (!["approved", "completed", "rejected"].includes(nextStatus)) return false;
    try {
      const [owner] = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          phoneNumber: users.phoneNumber,
          clientRef: users.clientRef,
          displayCurrency: users.displayCurrency,
        })
        .from(users)
        .where(eq(users.id, record.userId));
      if (!owner) return false;
      let sourceAccountLabel: string | null = null;
      let currency = owner.displayCurrency || "CAD";
      if (record.accountId) {
        const [srcAcc] = await db.select().from(accounts).where(eq(accounts.id, record.accountId));
        if (srcAcc) {
          sourceAccountLabel = srcAcc.accountNumber
            ? `${accountLabel(srcAcc)} (${srcAcc.accountNumber})`
            : accountLabel(srcAcc);
          currency = accountCurrency(srcAcc, owner);
        }
      }
      const refTag = `IT-${record.id}`;
      const formattedAmt =
        record.transferScope === "partial" && record.partialAmount
          ? formatBalance(record.partialAmount, currency)
          : record.transferScope === "full-portfolio"
            ? "Full Portfolio"
            : "Full Account Balance";
      const toAccountLabel = record.institutionAccountNumber
        ? `${record.institutionName} (${record.institutionAccountNumber})`
        : record.institutionName;
      const details: TransferNotificationDetails = {
        reference: refTag,
        amount: formattedAmt,
        transactionType: record.transferType === "in-kind" ? "in_kind" : record.transferType,
        fromAccountName: sourceAccountLabel || record.accountType || "Portfolio Account",
        toAccountName: toAccountLabel,
        description: record.destinationDetails ?? null,
      };
      const block = formatTransferDetailsBlock(details);
      const isDeclined = nextStatus === "rejected";
      const cleanNote = notesText.trim();
      const insufficientBal = isDeclined && isInsufficientBalanceReason(cleanNote);
      const templateKey = isDeclined
        ? insufficientBal
          ? "transfer_declined_insufficient_balance"
          : "transfer_declined"
        : "transfer_posted_available";

      const autoSubject = isDeclined
        ? buildTransferDeclineSubject({ reason: cleanNote, details })
        : buildTransferApprovedSubject({ details });
      const customBody = options?.clientMessage?.trim();
      let finalBody: string;
      if (customBody) {
        finalBody = customBody.includes(refTag) ? customBody : `${customBody}\n\n${block}`;
      } else if (isDeclined) {
        finalBody = buildTransferDeclineMessage({
          reason: cleanNote || "Institutional transfer request declined during processing review.",
          details,
        });
      } else {
        finalBody = buildTransferApprovedMessage({
          details,
          confirmationNote: cleanNote || undefined,
        });
      }

      const validChannels = Array.isArray(options?.channels)
        ? options!.channels.filter((c): c is NotificationChannel => notificationChannelSchema.safeParse(c).success)
        : [];
      await dispatchNotificationToClient(pool, owner, {
        channels: validChannels.length > 0 ? validChannels : ["in_app", "email"],
        category: "transfer",
        priority: "high",
        templateKey,
        subject: options?.notificationSubject?.trim() || autoSubject,
        body: finalBody,
        details: cleanNote,
        amount: formattedAmt,
        accountName: toAccountLabel,
        reference: refTag,
        sentByStaffName: staffName,
      });
      return true;
    } catch (err) {
      console.error("[routes] Failed to dispatch institutional transfer notification:", err);
      return false;
    }
  };

  // Admin: approve an institutional transfer (legacy, kept for compatibility)
  app.post("/api/admin/institutional-transfers/:id/approve", requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const [record] = await db.select().from(institutionalTransfers).where(eq(institutionalTransfers.id, id));
      if (!record) return res.status(404).json({ message: "Transfer not found" });
      if ((await fundsAccess(pool,record.userId)).locked) return res.status(423).json({ message: "DEBT_PAYMENT_REQUIRED" });
      const now = new Date();
      const weeksToAdd = record.transferType === "cash" ? 15 : 12;
      const completionDate = new Date(now.getTime() + weeksToAdd * 7 * 24 * 60 * 60 * 1000);
      const notes = String(req.body.notes || "");
      const updated = await storage.updateInstitutionalTransferStatus(id, "approved", completionDate, notes);
      const staffName = req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Veritas Support";
      const clientNotified = await dispatchInstitutionalStatusNotification(record, "approved", notes, staffName);
      res.json({ ok: true, message: `Transfer approved.`, transfer: updated, clientNotified });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Admin: reject an institutional transfer (legacy, kept for compatibility)
  app.post("/api/admin/institutional-transfers/:id/reject", requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const [record] = await db.select().from(institutionalTransfers).where(eq(institutionalTransfers.id, id));
      if (!record) return res.status(404).json({ message: "Transfer not found" });
      const notes = String(req.body.notes || "");
      const updated = await storage.updateInstitutionalTransferStatus(id, "rejected", undefined, notes);
      const staffName = req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Veritas Support";
      const clientNotified = await dispatchInstitutionalStatusNotification(record, "rejected", notes, staffName);
      res.json({ ok: true, message: "Transfer rejected", transfer: updated, clientNotified });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Admin: full monitor update — set status, completion date, notes freely
  app.patch("/api/admin/institutional-transfers/:id", requireAdmin, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const [record] = await db.select().from(institutionalTransfers).where(eq(institutionalTransfers.id, id));
      if (!record) return res.status(404).json({ message: "Transfer not found" });
      if (req.body.status && !["pending","under_review","rejected"].includes(req.body.status) &&
          (await fundsAccess(pool,record.userId)).locked) return res.status(423).json({ message: "DEBT_PAYMENT_REQUIRED" });

      const {
        status,
        estimatedCompletionDate,
        adminNotes,
        notifyClient,
        channels,
        clientMessage,
        notificationSubject,
      } = req.body as {
        status?: string;
        estimatedCompletionDate?: string | null;
        adminNotes?: string;
        notifyClient?: boolean;
        channels?: NotificationChannel[];
        clientMessage?: string;
        notificationSubject?: string;
      };

      const validStatuses = ["pending", "under_review", "liquidating", "transfer_out", "completed", "rejected", "approved"];
      if (status && !validStatuses.includes(status)) {
        return res.status(400).json({ message: "Invalid status" });
      }

      const completionDate = estimatedCompletionDate ? new Date(estimatedCompletionDate) : undefined;
      const nextNotes = adminNotes !== undefined ? adminNotes : record.adminNotes || "";
      const updated = await storage.updateInstitutionalTransferStatus(
        id,
        status || record.status,
        completionDate,
        nextNotes
      );
      let clientNotified = false;
      const effectiveStatus = status || record.status;
      const shouldNotify =
        notifyClient !== false &&
        ["approved", "completed", "rejected"].includes(effectiveStatus) &&
        (effectiveStatus !== record.status || notifyClient === true);
      if (shouldNotify) {
        const staffName = req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Veritas Support";
        clientNotified = await dispatchInstitutionalStatusNotification(record, effectiveStatus, nextNotes, staffName, {
          channels,
          clientMessage,
          notificationSubject,
        });
      }
      res.json({ ok: true, transfer: updated, clientNotified });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // ─── Market Routes ────────────────────────────────────────────────────────────
  app.get(api.market.quote.path, requireAuth, (_req, res) => {
    res.set("Cache-Control", "no-store").status(503).json(MARKET_UNAVAILABLE);
  });

  app.get("/api/market/live/quotes", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const raw = typeof req.query.symbols === "string" ? req.query.symbols : "";
    const symbols = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (symbols.length === 0) {
      return res.json({ quotes: [], fetchedAt: new Date().toISOString() });
    }
    try {
      const quotes = await fetchLiveQuotesBatch(symbols);
      res.json({ quotes, fetchedAt: new Date().toISOString() });
    } catch {
      res.status(503).json({ message: "Live market feed temporarily unavailable" });
    }
  });

  app.get("/api/market/live/chart/:symbol", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const symbol = normalizeMarketSymbol(String(req.params.symbol || ""));
    if (!symbol) {
      return res.status(400).json({ message: "Invalid ticker symbol" });
    }
    const range = normalizeMarketRange(typeof req.query.range === "string" ? req.query.range : "1d");
    try {
      const chart = await fetchLiveChart(symbol, range);
      if (!chart) {
        return res.status(404).json({ message: `No live quote available for ${symbol}` });
      }
      res.json(chart);
    } catch {
      res.status(503).json({ message: "Live market chart temporarily unavailable" });
    }
  });

  app.get("/api/market/live/search", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q.length < 1 || q.length > 40) {
      return res.json({ results: [] });
    }
    try {
      const results = await searchLiveSymbols(q);
      res.json({ results });
    } catch {
      res.json({ results: [] });
    }
  });

  registerAddressLookupRoutes(app);

  return httpServer;
}

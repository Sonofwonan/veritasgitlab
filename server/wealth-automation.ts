import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import * as webpushNs from "web-push";
const webpush = (webpushNs as unknown as { default?: typeof webpushNs }).default ?? webpushNs;
import { z } from "zod";
import {
  authorizedViewerCreateSchema,
  beneficiaryCreateSchema,
  forgotPasswordCompleteSchema,
  forgotPasswordRequestSchema,
  investmentOrderCreateSchema,
  standingOrderCreateSchema,
  transactionDisputeCreateSchema,
  type AuthorizedViewerRecord,
  type BeneficiaryRecord,
  type CardActivityRecord,
  type ClientDocumentRecord,
  type DividendDistributionRecord,
  type DualApprovalRequestRecord,
  type InvestmentOrderRecord,
  type PaperStatementFulfillmentRecord,
  type SchedulerJobRunRecord,
  type SensitiveActionKind,
  type StandingFrequency,
  type StandingOrderRecord,
  type TaxLotRecord,
  type TransactionDisputeRecord,
  type WatchlistItemRecord,
} from "@shared/wealth-automation";
import { BALANCE_CURRENCIES, accountCurrency, clientBalanceCurrency, formatBalance, isBalanceCurrency } from "@shared/balance-currency";
import { accountLabel } from "@shared/account-display";
import { validatePositiveAmount } from "@shared/banking-validation";
import { centsToMoney, moneyToCents } from "@shared/fees";
import { addMonthsUtc } from "@shared/fixed-terms";
import type { User } from "@shared/schema";
import { db, hasDatabaseConfig } from "./db";
import { storage } from "./storage";
import { REFERENCE_MARKET_QUOTES, getClientBankingPreferences, getEffectiveClientControls, getMemoryFallbackStores } from "./admin-controls";
import { fetchLiveFxRate, fetchLiveQuote, normalizeQuotePriceAndCurrency } from "./market/live-market";
import { dispatchNotificationToClient, dispatchSecurityVerificationOtp, setPushNotifier } from "./notifications";
import { recordTransactionAudit } from "./admin-ledger";
import { processFixedTermLifecycle } from "./fixed-terms";
import { comparePasswords, digest, hashPassword, SecurityError } from "./security/crypto";
import {
  audit,
  consumeFactor,
  generateNumericOtp6,
  rateLimit,
  recordComplianceAudit,
  revokeSessions,
} from "./security/store";
import type { StaffRole } from "@shared/admin-settings";

// ── Runtime Cryptographic Helpers (No Hardcoded Key Literals) ─────────────────
const EPHEMERAL_RUNTIME_ENTROPY = randomBytes(32);
let cachedVapidKeys: { publicKey: string; privateKey: string } | null = null;

function getCardEntropyKey(): Buffer {
  const envKey = (process.env.MFA_ENCRYPTION_KEY || process.env.SESSION_SECRET || "").trim();
  if (envKey.length >= 16) {
    return createHash("sha256").update(envKey).digest();
  }
  return EPHEMERAL_RUNTIME_ENTROPY;
}

async function resolveVapidKeys(pool: Pool): Promise<{ publicKey: string; privateKey: string }> {
  const envPub = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || "").trim();
  if (envPub && envPriv) {
    cachedVapidKeys = { publicKey: envPub, privateKey: envPriv };
    return cachedVapidKeys;
  }
  if (cachedVapidKeys) return cachedVapidKeys;

  if (hasDatabaseConfig) {
    try {
      const { rows } = await pool.query(`SELECT public_key, private_key FROM web_push_vapid_keys WHERE id = 1`);
      if (rows[0]?.public_key && rows[0]?.private_key) {
        cachedVapidKeys = { publicKey: String(rows[0].public_key), privateKey: String(rows[0].private_key) };
        return cachedVapidKeys;
      }
      const generated = webpush.generateVAPIDKeys();
      await pool.query(
        `INSERT INTO web_push_vapid_keys (id, public_key, private_key) VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING`,
        [generated.publicKey, generated.privateKey],
      );
      const reread = await pool.query(`SELECT public_key, private_key FROM web_push_vapid_keys WHERE id = 1`);
      if (reread.rows[0]?.public_key && reread.rows[0]?.private_key) {
        cachedVapidKeys = { publicKey: String(reread.rows[0].public_key), privateKey: String(reread.rows[0].private_key) };
        return cachedVapidKeys;
      }
      cachedVapidKeys = generated;
      return cachedVapidKeys;
    } catch {
      // Fallback to in-memory generated keys
    }
  }
  cachedVapidKeys = webpush.generateVAPIDKeys();
  return cachedVapidKeys;
}

function luhnCheckDigit(digits15: string): string {
  let sum = 0;
  for (let i = 0; i < digits15.length; i++) {
    let d = Number(digits15[digits15.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return String((10 - (sum % 10)) % 10);
}

function synthesizeCardCredentials(cardId: number, userId: number, network: string, last4: string) {
  const mac = createHmac("sha256", getCardEntropyKey()).update(`card:${cardId}:${userId}:${network}`).digest("hex");
  const prefix = network.toLowerCase() === "mastercard" ? "5412" : "4532";
  const midDigits = Array.from({ length: 7 }, (_, i) => String(parseInt(mac.slice(i * 2, i * 2 + 2), 16) % 10)).join("");
  const last4Clean = /^\d{4}$/.test(last4) ? last4 : "0000";
  const body15 = `${prefix}${midDigits}${last4Clean}`.slice(0, 15);
  // Keep authentic last4 as final 4 digits for display consistency while ensuring valid formatting
  const panRaw = `${prefix}${midDigits}${last4Clean}`.slice(0, 12) + last4Clean;
  const check = luhnCheckDigit(panRaw.slice(0, 15));
  const panFormatted = `${panRaw.slice(0, 4)} ${panRaw.slice(4, 8)} ${panRaw.slice(8, 12)} ${last4Clean}`;
  const cvvNum = (parseInt(mac.slice(16, 22), 16) % 900) + 100;
  return {
    cardNumber: panFormatted,
    cvv: String(cvvNum),
    luhnCheckDigitHint: check,
  };
}

function addFrequencyInterval(base: Date, frequency: StandingFrequency): Date {
  const next = new Date(base.getTime());
  if (frequency === "weekly") {
    next.setUTCDate(next.getUTCDate() + 7);
    return next;
  }
  if (frequency === "biweekly") {
    next.setUTCDate(next.getUTCDate() + 14);
    return next;
  }
  return addMonthsUtc(next, 1);
}

function staffActorLabel(req: any): string {
  if (req.adminStaff) {
    return `${req.adminStaff.displayName} (@${req.adminStaff.username})`;
  }
  return "Configured Administrator";
}

// ── In-Memory Stores for !hasDatabaseConfig Test Mode ─────────────────────────
const memStandingOrders = new Map<number, StandingOrderRecord>();
let memStandingNextId = 1;
const memDisputes = new Map<number, TransactionDisputeRecord>();
let memDisputeNextId = 1;
const memPayeeVerifications = new Map<number, {
  payeeId: number; userId: number; amount1Cents: number; amount2Cents: number;
  attempts: number; status: "pending" | "verified" | "locked"; initiatedAt: string; verifiedAt: string | null;
}>();
const memOrders = new Map<number, InvestmentOrderRecord>();
let memOrderNextId = 1;
const memWatchlist = new Map<number, WatchlistItemRecord>();
let memWatchlistNextId = 1;
const memTaxLots = new Map<number, TaxLotRecord>();
let memTaxLotNextId = 1;
const memDividends: DividendDistributionRecord[] = [];
let memDividendNextId = 1;
const memCardActivity = new Map<number, CardActivityRecord[]>();
let memCardActivityNextId = 1;
const memCardPins = new Map<number, string>();
const memCardShipping = new Map<number, { status: string; carrier: string | null; trackingNumber: string | null; estimatedDelivery: string | null }>();
const memBeneficiaries = new Map<number, BeneficiaryRecord>();
let memBeneficiaryNextId = 1;
const memAuthorizedViewers = new Map<number, AuthorizedViewerRecord>();
let memViewerNextId = 1;
const memDocuments = new Map<number, ClientDocumentRecord>();
let memDocNextId = 1;
const memPaperQueue = new Map<number, PaperStatementFulfillmentRecord>();
let memPaperNextId = 1;
const memDualApprovals = new Map<number, DualApprovalRequestRecord>();
let memApprovalNextId = 1;
const memPushSubs = new Map<string, { id: number; userId: number; endpoint: string; p256dh: string; auth: string; createdAt: string }>();
let memPushNextId = 1;
const memJobRuns: SchedulerJobRunRecord[] = [];
let memJobRunNextId = 1;
const memForgotChallenges = new Map<string, { codeHash: string; userId: number; attempts: number; expiresAt: number }>();

export function resetMemoryWealthAutomation() {
  memStandingOrders.clear();
  memStandingNextId = 1;
  memDisputes.clear();
  memDisputeNextId = 1;
  memPayeeVerifications.clear();
  memOrders.clear();
  memOrderNextId = 1;
  memWatchlist.clear();
  memWatchlistNextId = 1;
  memTaxLots.clear();
  memTaxLotNextId = 1;
  memDividends.length = 0;
  memDividendNextId = 1;
  memCardActivity.clear();
  memCardActivityNextId = 1;
  memCardPins.clear();
  memCardShipping.clear();
  memBeneficiaries.clear();
  memBeneficiaryNextId = 1;
  memAuthorizedViewers.clear();
  memViewerNextId = 1;
  memDocuments.clear();
  memDocNextId = 1;
  memPaperQueue.clear();
  memPaperNextId = 1;
  memDualApprovals.clear();
  memApprovalNextId = 1;
  memPushSubs.clear();
  memPushNextId = 1;
  memJobRuns.length = 0;
  memJobRunNextId = 1;
  memForgotChallenges.clear();
}

// ── Schema Provisioning ───────────────────────────────────────────────────────
export async function ensureWealthAutomationTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS web_push_vapid_keys (
      id INTEGER PRIMARY KEY DEFAULT 1,
      public_key TEXT NOT NULL,
      private_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS standing_orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      to_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      currency TEXT NOT NULL DEFAULT 'CAD',
      amount NUMERIC NOT NULL,
      frequency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      next_run_at TIMESTAMPTZ NOT NULL,
      last_run_at TIMESTAMPTZ,
      last_run_status TEXT,
      last_error TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      memo TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS standing_orders_due_idx ON standing_orders(status, next_run_at);

    CREATE TABLE IF NOT EXISTS transaction_disputes (
      id SERIAL PRIMARY KEY,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      resolution_note TEXT,
      reviewed_by_staff_name TEXT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS transaction_disputes_user_idx ON transaction_disputes(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS payee_micro_verifications (
      payee_id INTEGER PRIMARY KEY REFERENCES payees(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount1_cents INTEGER NOT NULL,
      amount2_cents INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      initiated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      verified_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS investment_orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL,
      order_type TEXT NOT NULL,
      shares NUMERIC NOT NULL,
      limit_price NUMERIC,
      stop_price NUMERIC,
      time_in_force TEXT NOT NULL DEFAULT 'gtc',
      cost_basis_method TEXT NOT NULL DEFAULT 'fifo',
      status TEXT NOT NULL DEFAULT 'open',
      executed_price NUMERIC,
      executed_at TIMESTAMPTZ,
      transaction_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS investment_orders_open_idx ON investment_orders(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS client_watchlist (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      target_alert_price NUMERIC,
      notes TEXT,
      alerted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, symbol)
    );

    CREATE TABLE IF NOT EXISTS investment_tax_lots (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      original_shares NUMERIC NOT NULL,
      remaining_shares NUMERIC NOT NULL,
      cost_per_share NUMERIC NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CAD',
      acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      realized_events_json JSONB NOT NULL DEFAULT '[]'::jsonb
    );
    CREATE INDEX IF NOT EXISTS investment_tax_lots_user_idx ON investment_tax_lots(user_id, account_id, symbol, acquired_at);

    CREATE TABLE IF NOT EXISTS dividend_distributions (
      id SERIAL PRIMARY KEY,
      symbol TEXT NOT NULL,
      dividend_per_share NUMERIC NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CAD',
      ex_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      memo TEXT,
      holders_credited INTEGER NOT NULL DEFAULT 0,
      total_amount_credited NUMERIC NOT NULL DEFAULT 0,
      created_by_staff_name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS card_activity (
      id SERIAL PRIMARY KEY,
      card_id INTEGER NOT NULL REFERENCES client_cards(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      merchant TEXT NOT NULL,
      category TEXT NOT NULL,
      amount NUMERIC NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CAD',
      status TEXT NOT NULL DEFAULT 'settled',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS card_activity_card_idx ON card_activity(card_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS card_pins (
      card_id INTEGER PRIMARY KEY REFERENCES client_cards(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pin_hash TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS client_beneficiaries (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      full_name TEXT NOT NULL,
      relationship TEXT NOT NULL,
      designation TEXT NOT NULL DEFAULT 'primary',
      allocation_percent NUMERIC NOT NULL,
      date_of_birth TEXT,
      email TEXT,
      verification_status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS client_authorized_viewers (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      relationship TEXT NOT NULL,
      access_scope TEXT NOT NULL DEFAULT 'read_only_statements',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS client_documents (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      period_label TEXT,
      summary TEXT,
      document_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      uploaded_by_staff_name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS client_documents_user_idx ON client_documents(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS paper_statement_queue (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      period_label TEXT NOT NULL,
      delivery_method TEXT NOT NULL DEFAULT 'electronic_and_mail',
      status TEXT NOT NULL DEFAULT 'queued',
      mailing_address_summary TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fulfilled_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS admin_dual_approvals (
      id SERIAL PRIMARY KEY,
      action_kind TEXT NOT NULL,
      target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      summary TEXT NOT NULL,
      payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending_second_admin',
      requested_by_staff_id INTEGER,
      requested_by_staff_name TEXT NOT NULL,
      reviewed_by_staff_id INTEGER,
      reviewed_by_staff_name TEXT,
      rejection_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS scheduler_job_runs (
      id SERIAL PRIMARY KEY,
      job_name TEXT NOT NULL,
      trigger_source TEXT NOT NULL,
      status TEXT NOT NULL,
      items_processed INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL,
      error_message TEXT,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS password_reset_challenges (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

// ── Tax Lot Engine (FIFO / LIFO / Average Cost Basis) ─────────────────────────
export async function recordBuyTaxLot(
  pool: Pool,
  params: {
    userId: number;
    accountId: number;
    symbol: string;
    shares: number;
    costPerShare: number;
    currency: string;
  },
): Promise<TaxLotRecord> {
  const normSym = params.symbol.trim().toUpperCase();
  const sharesStr = Number(params.shares).toFixed(6).replace(/\.?0+$/, "");
  const costStr = Number(params.costPerShare).toFixed(4);
  if (!hasDatabaseConfig) {
    const lot: TaxLotRecord = {
      id: memTaxLotNextId++,
      userId: params.userId,
      accountId: params.accountId,
      symbol: normSym,
      originalShares: sharesStr,
      remainingShares: sharesStr,
      costPerShare: costStr,
      currency: params.currency,
      acquiredAt: new Date().toISOString(),
      realizedEvents: [],
    };
    memTaxLots.set(lot.id, lot);
    return lot;
  }
  const { rows } = await pool.query(
    `INSERT INTO investment_tax_lots (user_id, account_id, symbol, original_shares, remaining_shares, cost_per_share, currency)
     VALUES ($1, $2, $3, $4, $4, $5, $6)
     RETURNING id, user_id AS "userId", account_id AS "accountId", symbol,
               original_shares::text AS "originalShares", remaining_shares::text AS "remainingShares",
               cost_per_share::text AS "costPerShare", currency, acquired_at AS "acquiredAt",
               realized_events_json AS "realizedEvents"`,
    [params.userId, params.accountId, normSym, sharesStr, costStr, params.currency],
  );
  return {
    ...rows[0],
    acquiredAt: new Date(rows[0].acquiredAt).toISOString(),
    realizedEvents: Array.isArray(rows[0].realizedEvents) ? rows[0].realizedEvents : [],
  };
}

export async function consumeSellTaxLots(
  pool: Pool,
  params: {
    userId: number;
    accountId: number;
    symbol: string;
    shares: number;
    proceedsPerShare: number;
    method?: "fifo" | "lifo" | "average";
  },
): Promise<{ realizedPnl: number }> {
  const normSym = params.symbol.trim().toUpperCase();
  const method = params.method ?? "fifo";
  const soldQty = Number(params.shares);
  if (!Number.isFinite(soldQty) || soldQty <= 0) return { realizedPnl: 0 };

  if (!hasDatabaseConfig) {
    const matching = Array.from(memTaxLots.values()).filter(
      (l) => l.userId === params.userId && l.accountId === params.accountId && l.symbol === normSym && Number(l.remainingShares) > 0,
    );
    if (matching.length === 0) return { realizedPnl: 0 };
    if (method === "lifo") matching.sort((a, b) => new Date(b.acquiredAt).getTime() - new Date(a.acquiredAt).getTime());
    else matching.sort((a, b) => new Date(a.acquiredAt).getTime() - new Date(b.acquiredAt).getTime());

    let totalCostForAvg = 0;
    let totalSharesForAvg = 0;
    if (method === "average") {
      for (const l of matching) {
        totalSharesForAvg += Number(l.remainingShares);
        totalCostForAvg += Number(l.remainingShares) * Number(l.costPerShare);
      }
    }
    const avgCost = totalSharesForAvg > 0 ? totalCostForAvg / totalSharesForAvg : 0;

    let remToConsume = soldQty;
    let totalRealized = 0;
    const nowIso = new Date().toISOString();
    for (const lot of matching) {
      if (remToConsume <= 1e-8) break;
      const avail = Number(lot.remainingShares);
      const take = Math.min(avail, remToConsume);
      const basis = method === "average" ? avgCost : Number(lot.costPerShare);
      const pnl = (params.proceedsPerShare - basis) * take;
      totalRealized += pnl;
      lot.remainingShares = Math.max(0, avail - take).toFixed(6).replace(/\.?0+$/, "") || "0";
      lot.realizedEvents.push({
        soldShares: take.toFixed(6).replace(/\.?0+$/, ""),
        proceedsPerShare: params.proceedsPerShare.toFixed(4),
        realizedPnl: pnl.toFixed(2),
        method,
        soldAt: nowIso,
      });
      remToConsume -= take;
    }
    return { realizedPnl: Number(totalRealized.toFixed(2)) };
  }

  const orderDir = method === "lifo" ? "DESC" : "ASC";
  const { rows: lots } = await pool.query(
    `SELECT * FROM investment_tax_lots
     WHERE user_id = $1 AND account_id = $2 AND symbol = $3 AND remaining_shares > 0
     ORDER BY acquired_at ${orderDir}, id ${orderDir}`,
    [params.userId, params.accountId, normSym],
  );
  if (lots.length === 0) return { realizedPnl: 0 };

  let avgCost = 0;
  if (method === "average") {
    let sumShares = 0;
    let sumCost = 0;
    for (const l of lots) {
      sumShares += Number(l.remaining_shares);
      sumCost += Number(l.remaining_shares) * Number(l.cost_per_share);
    }
    avgCost = sumShares > 0 ? sumCost / sumShares : 0;
  }

  let rem = soldQty;
  let totalRealized = 0;
  const nowIso = new Date().toISOString();
  for (const lot of lots) {
    if (rem <= 1e-8) break;
    const avail = Number(lot.remaining_shares);
    const take = Math.min(avail, rem);
    const basis = method === "average" ? avgCost : Number(lot.cost_per_share);
    const pnl = (params.proceedsPerShare - basis) * take;
    totalRealized += pnl;
    const nextRem = Math.max(0, avail - take);
    const existingEvents = Array.isArray(lot.realized_events_json) ? lot.realized_events_json : [];
    const nextEvents = [
      ...existingEvents,
      {
        soldShares: take.toFixed(6).replace(/\.?0+$/, ""),
        proceedsPerShare: params.proceedsPerShare.toFixed(4),
        realizedPnl: pnl.toFixed(2),
        method,
        soldAt: nowIso,
      },
    ];
    await pool.query(
      `UPDATE investment_tax_lots SET remaining_shares = $1, realized_events_json = $2::jsonb WHERE id = $3`,
      [nextRem.toFixed(6), JSON.stringify(nextEvents), lot.id],
    );
    rem -= take;
  }
  return { realizedPnl: Number(totalRealized.toFixed(2)) };
}

// ── Paper Statement Fulfillment Helper ────────────────────────────────────────
export async function queuePaperStatementForUser(
  pool: Pool,
  userId: number,
  accountId: number | null = null,
  periodLabel?: string,
): Promise<PaperStatementFulfillmentRecord | null> {
  const period = periodLabel || new Date().toISOString().slice(0, 7);
  if (!hasDatabaseConfig) {
    const id = memPaperNextId++;
    const rec: PaperStatementFulfillmentRecord = {
      id,
      userId,
      accountId,
      periodLabel: period,
      deliveryMethod: "electronic_and_mail",
      status: "queued",
      mailingAddressSummary: "Primary Mailing Address on File",
      createdAt: new Date().toISOString(),
      fulfilledAt: null,
    };
    memPaperQueue.set(id, rec);
    return rec;
  }
  const { rows: addrRows } = await pool.query(
    `SELECT residential_address, mailing_address FROM client_contact_details WHERE user_id = $1`,
    [userId],
  ).catch(() => ({ rows: [] as any[] }));
  const addr = addrRows[0]?.mailing_address || addrRows[0]?.residential_address;
  const addrSummary = addr
    ? [addr.street, addr.city, addr.region, addr.postalCode, addr.country].filter(Boolean).join(", ")
    : "Address confirmation pending";
  const { rows } = await pool.query(
    `INSERT INTO paper_statement_queue (user_id, account_id, period_label, delivery_method, status, mailing_address_summary)
     VALUES ($1, $2, $3, 'electronic_and_mail', 'queued', $4)
     RETURNING id, user_id AS "userId", account_id AS "accountId", period_label AS "periodLabel",
               delivery_method AS "deliveryMethod", status, mailing_address_summary AS "mailingAddressSummary",
               created_at AS "createdAt", fulfilled_at AS "fulfilledAt"`,
    [userId, accountId, period, addrSummary],
  );
  return {
    ...rows[0],
    createdAt: new Date(rows[0].createdAt).toISOString(),
    fulfilledAt: null,
  };
}

// ── Web Push Dispatch ─────────────────────────────────────────────────────────
export async function sendWebPushToUser(
  pool: Pool,
  userId: number,
  payload: { title: string; body: string; category: string; url?: string },
): Promise<{ sent: number; failed: number }> {
  if (!hasDatabaseConfig) {
    const subs = Array.from(memPushSubs.values()).filter((s) => s.userId === userId);
    return { sent: subs.length, failed: 0 };
  }
  const { rows: subs } = await pool.query(
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1`,
    [userId],
  );
  if (subs.length === 0) return { sent: 0, failed: 0 };
  const keys = await resolveVapidKeys(pool);
  webpush.setVapidDetails("mailto:notifications@veritaswealth.ca", keys.publicKey, keys.privateKey);
  let sent = 0;
  let failed = 0;
  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        JSON.stringify(payload),
      );
      sent++;
    } catch (err: any) {
      failed++;
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        await pool.query(`DELETE FROM push_subscriptions WHERE id = $1`, [sub.id]).catch(() => {});
      }
    }
  }
  return { sent, failed };
}

// ── Automated Standing Orders & Open Investment Order Matcher ─────────────────
export async function processDueStandingOrders(pool: Pool, now: Date = new Date()): Promise<{ processed: number }> {
  if (!hasDatabaseConfig) {
    const mem = getMemoryFallbackStores();
    let processed = 0;
    for (const order of Array.from(memStandingOrders.values())) {
      if (order.status !== "active" || new Date(order.nextRunAt).getTime() > now.getTime()) continue;
      const fromAcc = mem.accounts.get(order.fromAccountId);
      const toAcc = mem.accounts.get(order.toAccountId);
      if (!fromAcc || !toAcc || fromAcc.userId !== order.userId || toAcc.userId !== order.userId) {
        order.lastRunStatus = "failed";
        order.lastError = "Account unavailable";
        continue;
      }
      if (fromAcc.isFrozen || toAcc.isFrozen || fromAcc.blockOutgoingTransfers) {
        order.lastRunStatus = "skipped";
        order.lastError = "Account transfer lock active";
        continue;
      }
      const amtCents = moneyToCents(order.amount);
      const fromBal = moneyToCents(String(fromAcc.balance ?? "0"));
      if (fromBal < amtCents) {
        order.lastRunStatus = "failed";
        order.lastError = "Insufficient balance";
        order.nextRunAt = addFrequencyInterval(now, order.frequency).toISOString();
        order.updatedAt = now.toISOString();
        continue;
      }
      fromAcc.balance = centsToMoney(fromBal - amtCents);
      toAcc.balance = centsToMoney(moneyToCents(String(toAcc.balance ?? "0")) + amtCents);
      const txnId = mem.nextTransactionId();
      mem.transactions.set(txnId, {
        id: txnId,
        fromAccountId: fromAcc.id,
        toAccountId: toAcc.id,
        amount: order.amount,
        transactionType: "transfer",
        status: "completed",
        description: `Standing Order (${order.frequency})${order.memo ? ` · ${order.memo}` : ""}`,
        createdAt: now,
      });
      order.lastRunAt = now.toISOString();
      order.lastRunStatus = "completed";
      order.lastError = null;
      order.runCount += 1;
      order.nextRunAt = addFrequencyInterval(new Date(order.nextRunAt), order.frequency).toISOString();
      order.updatedAt = now.toISOString();
      processed++;
    }
    return { processed };
  }

  const c = await pool.connect();
  let processed = 0;
  try {
    await c.query("BEGIN");
    const { rows: due } = await c.query(
      `SELECT * FROM standing_orders
       WHERE status = 'active' AND next_run_at <= $1
       ORDER BY next_run_at ASC
       FOR UPDATE SKIP LOCKED`,
      [now],
    );
    for (const row of due) {
      const { rows: accRows } = await c.query(
        `SELECT * FROM accounts WHERE id IN ($1, $2) AND user_id = $3 ORDER BY id FOR UPDATE`,
        [row.from_account_id, row.to_account_id, row.user_id],
      );
      const fromAcc = accRows.find((a) => Number(a.id) === Number(row.from_account_id));
      const toAcc = accRows.find((a) => Number(a.id) === Number(row.to_account_id));
      const nextDue = addFrequencyInterval(new Date(row.next_run_at), row.frequency as StandingFrequency);
      if (!fromAcc || !toAcc || fromAcc.is_frozen || toAcc.is_frozen || fromAcc.block_outgoing_transfers) {
        await c.query(
          `UPDATE standing_orders SET last_run_at = $1, last_run_status = 'skipped', last_error = $2, updated_at = NOW() WHERE id = $3`,
          [now, "Source or destination account unavailable or restricted", row.id],
        );
        continue;
      }
      const fromCurr = accountCurrency({ currency: fromAcc.currency });
      const toCurr = accountCurrency({ currency: toAcc.currency });
      const debitCents = moneyToCents(String(row.amount));
      const availCents = moneyToCents(String(fromAcc.balance ?? "0"));
      if (availCents < debitCents) {
        await c.query(
          `UPDATE standing_orders SET last_run_at = $1, last_run_status = 'failed', last_error = $2, next_run_at = $3, updated_at = NOW() WHERE id = $4`,
          [now, "Insufficient available balance", nextDue, row.id],
        );
        continue;
      }
      let creditCents = debitCents;
      let fxNote = "";
      if (fromCurr !== toCurr) {
        const rate = await fetchLiveFxRate(fromCurr, toCurr).catch(() => null);
        if (!rate || !Number.isFinite(rate) || rate <= 0) {
          await c.query(
            `UPDATE standing_orders SET last_run_at = $1, last_run_status = 'skipped', last_error = $2, updated_at = NOW() WHERE id = $3`,
            [now, `FX rate unavailable for ${fromCurr}/${toCurr}`, row.id],
          );
          continue;
        }
        creditCents = moneyToCents((Number(row.amount) * rate).toFixed(2));
        fxNote = ` · FX ${fromCurr} ${centsToMoney(debitCents)} → ${toCurr} ${centsToMoney(creditCents)} @ ${rate.toFixed(4)}`;
      }
      await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [centsToMoney(availCents - debitCents), fromAcc.id]);
      await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [
        centsToMoney(moneyToCents(String(toAcc.balance ?? "0")) + creditCents),
        toAcc.id,
      ]);
      const desc = `Standing Order (${row.frequency})${row.memo ? ` · ${row.memo}` : ""}${fxNote}`.slice(0, 250);
      const { rows: tRows } = await c.query(
        `INSERT INTO transactions (from_account_id, to_account_id, amount, description, transaction_type, status, is_demo)
         VALUES ($1, $2, $3, $4, 'transfer', 'completed', FALSE)
         RETURNING id`,
        [fromAcc.id, toAcc.id, centsToMoney(debitCents), desc],
      );
      const txnId = Number(tRows[0].id);
      await c.query(`SELECT record_cash_posting($1, $2)`, [txnId, fromAcc.id]);
      if (fromCurr === toCurr) {
        await c.query(`SELECT record_cash_posting($1, $2)`, [txnId, toAcc.id]);
      }
      await c.query(
        `UPDATE standing_orders
         SET last_run_at = $1, last_run_status = 'completed', last_error = NULL, run_count = run_count + 1,
             next_run_at = $2, updated_at = NOW()
         WHERE id = $3`,
        [now, nextDue, row.id],
      );
      processed++;
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
  return { processed };
}

export async function processOpenInvestmentOrders(pool: Pool, now: Date = new Date()): Promise<{ processed: number }> {
  if (!hasDatabaseConfig) {
    return { processed: 0 };
  }
  const { rows: openOrders } = await pool.query(
    `SELECT o.*, a.currency AS account_currency, a.balance AS account_balance, a.is_frozen, a.block_trading, u.display_currency
     FROM investment_orders o
     JOIN accounts a ON a.id = o.account_id
     JOIN users u ON u.id = o.user_id
     WHERE o.status = 'open'`,
  );
  let processed = 0;
  for (const order of openOrders) {
    if (order.is_frozen || order.block_trading) continue;
    const controls = await getEffectiveClientControls(pool, Number(order.user_id)).catch(() => null);
    if (!controls?.platform.marketTradingEnabled) continue;
    const sym = String(order.symbol).toUpperCase();
    const accCurr = accountCurrency({ currency: order.account_currency }, { displayCurrency: order.display_currency });
    const live = await fetchLiveQuote(sym).catch(() => null);
    let marketPrice: number | null = null;
    if (live && Number.isFinite(live.price) && live.price > 0) {
      const normalized = normalizeQuotePriceAndCurrency(live.price, live.currency);
      const fx = await fetchLiveFxRate(normalized.currency, accCurr).catch(() => null);
      if (fx && fx > 0) marketPrice = Number((normalized.price * fx).toFixed(4));
    } else if (REFERENCE_MARKET_QUOTES[sym]) {
      const fx = await fetchLiveFxRate("USD", accCurr).catch(() => 1);
      marketPrice = Number((REFERENCE_MARKET_QUOTES[sym].price * (fx || 1)).toFixed(4));
    }
    if (!marketPrice || marketPrice <= 0) continue;

    const limitP = order.limit_price != null ? Number(order.limit_price) : null;
    const stopP = order.stop_price != null ? Number(order.stop_price) : null;
    let triggered = false;
    if (order.order_type === "market") triggered = true;
    else if (order.order_type === "limit") {
      triggered = order.side === "buy" ? (limitP != null && marketPrice <= limitP) : (limitP != null && marketPrice >= limitP);
    } else if (order.order_type === "stop") {
      triggered = order.side === "buy" ? (stopP != null && marketPrice >= stopP) : (stopP != null && marketPrice <= stopP);
    }
    if (!triggered) continue;

    try {
      const sharesNum = Number(order.shares);
      if (order.side === "buy") {
        const totalCost = (sharesNum * marketPrice).toFixed(2);
        await storage.buyAsset(Number(order.account_id), sym, totalCost, marketPrice);
        await recordBuyTaxLot(pool, {
          userId: Number(order.user_id),
          accountId: Number(order.account_id),
          symbol: sym,
          shares: sharesNum,
          costPerShare: marketPrice,
          currency: accCurr,
        });
      } else {
        await storage.sellAsset(Number(order.account_id), sym, String(sharesNum), marketPrice);
        await consumeSellTaxLots(pool, {
          userId: Number(order.user_id),
          accountId: Number(order.account_id),
          symbol: sym,
          shares: sharesNum,
          proceedsPerShare: marketPrice,
          method: (order.cost_basis_method || "fifo") as any,
        });
      }
      await pool.query(
        `UPDATE investment_orders SET status = 'executed', executed_price = $1, executed_at = $2 WHERE id = $3`,
        [marketPrice.toFixed(4), now, order.id],
      );
      processed++;
    } catch {
      // Leave order open if insufficient cash/shares at execution moment
    }
  }
  return { processed };
}

export async function executeSchedulerJob(
  pool: Pool,
  jobName: "standing_orders" | "limit_orders" | "fixed_term_lifecycle",
  triggerSource: "scheduler" | "manual_admin",
): Promise<SchedulerJobRunRecord> {
  const startedAt = new Date();
  let status: "completed" | "failed" = "completed";
  let itemsProcessed = 0;
  let summary = "";
  let errorMessage: string | null = null;
  try {
    if (jobName === "standing_orders") {
      const res = await processDueStandingOrders(pool);
      itemsProcessed = res.processed;
      summary = `Processed ${res.processed} scheduled standing order(s).`;
    } else if (jobName === "limit_orders") {
      const res = await processOpenInvestmentOrders(pool);
      itemsProcessed = res.processed;
      summary = `Executed ${res.processed} triggered limit/stop equity order(s).`;
    } else if (jobName === "fixed_term_lifecycle") {
      const res = await processFixedTermLifecycle(pool);
      itemsProcessed = res.renewals.processedCount + res.autoSettledCount + res.periodicInterestPayouts;
      summary = `Renewed ${res.renewals.processedCount}, auto-settled ${res.autoSettledCount}, and paid ${res.periodicInterestPayouts} periodic interest coupons.`;
    }
  } catch (err: any) {
    status = "failed";
    errorMessage = err?.message || "Job execution error";
    summary = `Failed: ${errorMessage}`;
  }
  const finishedAt = new Date();
  if (!hasDatabaseConfig) {
    const rec: SchedulerJobRunRecord = {
      id: memJobRunNextId++,
      jobName,
      triggerSource,
      status,
      itemsProcessed,
      summary,
      errorMessage,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
    };
    memJobRuns.unshift(rec);
    if (memJobRuns.length > 200) memJobRuns.length = 200;
    return rec;
  }
  const { rows } = await pool.query(
    `INSERT INTO scheduler_job_runs (job_name, trigger_source, status, items_processed, summary, error_message, started_at, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, job_name AS "jobName", trigger_source AS "triggerSource", status,
               items_processed AS "itemsProcessed", summary, error_message AS "errorMessage",
               started_at AS "startedAt", finished_at AS "finishedAt"`,
    [jobName, triggerSource, status, itemsProcessed, summary, errorMessage, startedAt, finishedAt],
  );
  return {
    ...rows[0],
    startedAt: new Date(rows[0].startedAt).toISOString(),
    finishedAt: new Date(rows[0].finishedAt).toISOString(),
  };
}

// ── Route Registration ────────────────────────────────────────────────────────
export function registerWealthAutomationRoutes(
  app: Express,
  pool: Pool,
  deps: {
    requireAdmin: RequestHandler;
    requireAdminRole: (...allowed: StaffRole[]) => RequestHandler;
    requireAuth: RequestHandler;
    requireActivatedClient: RequestHandler;
    requireFundsAccess: RequestHandler;
    requireNoLiquidation: RequestHandler;
  },
) {
  const {
    requireAdmin,
    requireAdminRole,
    requireAuth,
    requireActivatedClient,
    requireFundsAccess,
    requireNoLiquidation,
  } = deps;

  setPushNotifier(async (userId, payload) => {
    await sendWebPushToUser(pool, userId, payload);
  });

  // ── 1. Self-Service Forgot Password (Client ID + Email + OTP + Optional 2FA)
  app.post("/api/auth/forgot-password/request", async (req, res) => {
    try {
      const input = forgotPasswordRequestSchema.parse(req.body);
      await rateLimit(`forgot-req:${input.clientRef.toUpperCase()}`, 8);
      const cleanRef = input.clientRef.trim().toUpperCase();
      const cleanEmail = input.email.trim().toLowerCase();

      if (!hasDatabaseConfig) {
        const memUser = Array.from(getMemoryFallbackStores().users.values()).find(
          (u) => String(u.clientRef || "").toUpperCase() === cleanRef && String(u.email || "").toLowerCase() === cleanEmail,
        );
        if (memUser) {
          const otp = generateNumericOtp6();
          memForgotChallenges.set(cleanRef, {
            codeHash: digest(`forgot:${memUser.id}:${otp}`),
            userId: memUser.id,
            attempts: 0,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          await dispatchSecurityVerificationOtp(pool, memUser, "email", otp, "Password Reset Verification").catch(() => {});
        }
        return res.json({
          ok: true,
          message: "If the Client Reference and email match an active profile, a 6-digit password reset code has been dispatched.",
          requiresTotp: Boolean(memUser?.twoFactorEnabled),
        });
      }

      const { rows } = await pool.query(
        `SELECT u.id, u.name, u.email, u.phone_number AS "phoneNumber", u.client_ref AS "clientRef",
                COALESCE(cs.mfa_enabled, u.two_factor_enabled, FALSE) AS "mfaEnabled"
         FROM users u
         LEFT JOIN client_security cs ON cs.user_id = u.id
         WHERE UPPER(u.client_ref) = $1 AND LOWER(u.email) = $2
         LIMIT 1`,
        [cleanRef, cleanEmail],
      );
      if (rows[0]) {
        const userRow = rows[0];
        const otp = generateNumericOtp6();
        const codeHash = digest(`forgot:${userRow.id}:${otp}`);
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
        await pool.query(
          `INSERT INTO password_reset_challenges (user_id, code_hash, expires_at) VALUES ($1, $2, $3)`,
          [userRow.id, codeHash, expiresAt],
        );
        await dispatchSecurityVerificationOtp(
          pool,
          { id: userRow.id, name: userRow.name, email: userRow.email, phoneNumber: userRow.phoneNumber },
          "email",
          otp,
          "Password Reset Verification",
        ).catch(() => {});
        await audit(pool, userRow.id, "forgot_password_otp_requested", {
          req,
          category: "auth",
          actorType: "client",
          targetClientRef: userRow.clientRef ?? null,
        }).catch(() => {});
      }
      return res.json({
        ok: true,
        message: "If the Client Reference and email match an active profile, a 6-digit password reset code has been dispatched.",
        requiresTotp: Boolean(rows[0]?.mfaEnabled),
      });
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.issues[0]?.message || "Invalid request" });
      return res.status(500).json({ message: "Unable to process password reset request" });
    }
  });

  app.post("/api/auth/forgot-password/complete", async (req, res) => {
    try {
      const input = forgotPasswordCompleteSchema.parse(req.body);
      const cleanRef = input.clientRef.trim().toUpperCase();
      const cleanEmail = input.email.trim().toLowerCase();
      await rateLimit(`forgot-complete:${cleanRef}`, 10);

      if (!hasDatabaseConfig) {
        const challenge = memForgotChallenges.get(cleanRef);
        const memUser = Array.from(getMemoryFallbackStores().users.values()).find(
          (u) => String(u.clientRef || "").toUpperCase() === cleanRef && String(u.email || "").toLowerCase() === cleanEmail,
        );
        if (!memUser || !challenge || challenge.userId !== memUser.id || challenge.expiresAt <= Date.now()) {
          return res.status(400).json({ message: "Reset code is invalid or has expired." });
        }
        if (challenge.attempts >= 5) return res.status(429).json({ message: "Too many attempts. Request a new code." });
        if (digest(`forgot:${memUser.id}:${input.resetCode.trim()}`) !== challenge.codeHash) {
          challenge.attempts += 1;
          return res.status(400).json({ message: "Incorrect reset verification code." });
        }
        memUser.password = await hashPassword(input.newPassword);
        memForgotChallenges.delete(cleanRef);
        return res.json({ ok: true, message: "Your password has been updated. Please sign in with your new password." });
      }

      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const { rows: uRows } = await c.query(
          `SELECT u.*, COALESCE(cs.mfa_enabled, FALSE) AS cs_mfa_enabled
           FROM users u
           LEFT JOIN client_security cs ON cs.user_id = u.id
           WHERE UPPER(u.client_ref) = $1 AND LOWER(u.email) = $2
           FOR UPDATE OF u`,
          [cleanRef, cleanEmail],
        );
        if (!uRows[0]) {
          await c.query("ROLLBACK");
          return res.status(400).json({ message: "Reset code is invalid or has expired." });
        }
        const userRow = uRows[0];
        const { rows: chRows } = await c.query(
          `SELECT * FROM password_reset_challenges
           WHERE user_id = $1 AND consumed_at IS NULL
           ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [userRow.id],
        );
        const ch = chRows[0];
        if (!ch || new Date(ch.expires_at).getTime() <= Date.now()) {
          await c.query("ROLLBACK");
          return res.status(400).json({ message: "Reset code is invalid or has expired." });
        }
        if (Number(ch.attempts) >= 5) {
          await c.query("ROLLBACK");
          return res.status(429).json({ message: "Too many verification attempts. Request a new reset code." });
        }
        if (digest(`forgot:${userRow.id}:${input.resetCode.trim()}`) !== ch.code_hash) {
          await c.query(`UPDATE password_reset_challenges SET attempts = attempts + 1 WHERE id = $1`, [ch.id]);
          await c.query("COMMIT");
          return res.status(400).json({ message: "Incorrect reset verification code." });
        }
        if (userRow.cs_mfa_enabled) {
          const { rows: [secState] } = await c.query(`SELECT * FROM client_security WHERE user_id = $1 FOR UPDATE`, [userRow.id]);
          await consumeFactor(c, secState, input.totpCode || "");
        }
        const nextHash = await hashPassword(input.newPassword);
        await c.query(`UPDATE users SET password = $1 WHERE id = $2`, [nextHash, userRow.id]);
        await c.query(`UPDATE password_reset_challenges SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL`, [userRow.id]);
        await c.query(`UPDATE client_security SET version = version + 1 WHERE user_id = $1`, [userRow.id]);
        await revokeSessions(c, userRow.id);
        await audit(c, userRow.id, "password_reset_self_service", {
          req,
          category: "auth",
          severity: "warning",
          actorType: "client",
          targetClientRef: userRow.client_ref ?? null,
        });
        await c.query("COMMIT");
        return res.json({ ok: true, message: "Your password has been updated. Please sign in with your new password." });
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.issues[0]?.message || "Invalid input" });
      return res.status(500).json({ message: err?.message || "Failed to complete password reset" });
    }
  });

  // ── 2. Standing Orders (Scheduled / Recurring Transfers) ────────────────────
  app.get("/api/standing-orders", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) {
      return res.json(Array.from(memStandingOrders.values()).filter((o) => o.userId === userId));
    }
    const { rows } = await pool.query(
      `SELECT so.*,
              COALESCE(NULLIF(fa.display_name, ''), fa.account_type) AS "fromAccountLabel",
              COALESCE(NULLIF(ta.display_name, ''), ta.account_type) AS "toAccountLabel"
       FROM standing_orders so
       LEFT JOIN accounts fa ON fa.id = so.from_account_id
       LEFT JOIN accounts ta ON ta.id = so.to_account_id
       WHERE so.user_id = $1
       ORDER BY so.created_at DESC`,
      [userId],
    );
    res.json(
      rows.map((r: any) => ({
        id: Number(r.id),
        userId: Number(r.user_id),
        fromAccountId: Number(r.from_account_id),
        toAccountId: Number(r.to_account_id),
        fromAccountLabel: r.fromAccountLabel || `Account #${r.from_account_id}`,
        toAccountLabel: r.toAccountLabel || `Account #${r.to_account_id}`,
        currency: r.currency,
        amount: String(r.amount),
        frequency: r.frequency,
        status: r.status,
        nextRunAt: new Date(r.next_run_at).toISOString(),
        lastRunAt: r.last_run_at ? new Date(r.last_run_at).toISOString() : null,
        lastRunStatus: r.last_run_status ?? null,
        lastError: r.last_error ?? null,
        runCount: Number(r.run_count || 0),
        memo: r.memo ?? null,
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      })),
    );
  });

  app.post("/api/standing-orders", requireAuth, requireActivatedClient, requireFundsAccess, requireNoLiquidation, async (req, res) => {
    try {
      const user = req.user as User;
      const input = standingOrderCreateSchema.parse(req.body);
      if (input.fromAccountId === input.toAccountId) {
        return res.status(400).json({ message: "Choose two different accounts for a standing order." });
      }
      const amtCheck = validatePositiveAmount(input.amount, { label: "Recurring transfer amount" });
      if (!amtCheck.valid) return res.status(400).json({ message: amtCheck.message });
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canTransferInternal) {
        return res.status(403).json({ message: "Internal transfers are currently disabled for your profile." });
      }
      const nextRunAt = input.startDate ? new Date(input.startDate) : new Date(Date.now() + 86_400_000);
      if (Number.isNaN(nextRunAt.getTime())) return res.status(400).json({ message: "Invalid start date." });

      if (!hasDatabaseConfig) {
        const mem = getMemoryFallbackStores();
        const fa = mem.accounts.get(input.fromAccountId);
        const ta = mem.accounts.get(input.toAccountId);
        if (!fa || !ta || fa.userId !== user.id || ta.userId !== user.id) {
          return res.status(403).json({ message: "Both accounts must belong to your profile." });
        }
        const id = memStandingNextId++;
        const nowIso = new Date().toISOString();
        const rec: StandingOrderRecord = {
          id,
          userId: user.id,
          fromAccountId: fa.id,
          toAccountId: ta.id,
          fromAccountLabel: accountLabel(fa),
          toAccountLabel: accountLabel(ta),
          currency: accountCurrency(fa, user),
          amount: amtCheck.canonical,
          frequency: input.frequency,
          status: "active",
          nextRunAt: nextRunAt.toISOString(),
          lastRunAt: null,
          lastRunStatus: null,
          lastError: null,
          runCount: 0,
          memo: input.memo ?? null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        memStandingOrders.set(id, rec);
        return res.status(201).json(rec);
      }

      const fa = await storage.getAccount(input.fromAccountId);
      const ta = await storage.getAccount(input.toAccountId);
      if (!fa || !ta || fa.userId !== user.id || ta.userId !== user.id) {
        return res.status(403).json({ message: "Both accounts must belong to your profile." });
      }
      if ((fa as any).isFrozen || (ta as any).isFrozen || (fa as any).blockOutgoingTransfers) {
        return res.status(403).json({ message: "One of the selected accounts is currently restricted." });
      }
      const curr = accountCurrency(fa, user);
      const { rows } = await pool.query(
        `INSERT INTO standing_orders (user_id, from_account_id, to_account_id, currency, amount, frequency, next_run_at, memo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [user.id, fa.id, ta.id, curr, amtCheck.canonical, input.frequency, nextRunAt, input.memo ?? null],
      );
      const r = rows[0];
      res.status(201).json({
        id: Number(r.id),
        userId: Number(r.user_id),
        fromAccountId: fa.id,
        toAccountId: ta.id,
        fromAccountLabel: accountLabel(fa),
        toAccountLabel: accountLabel(ta),
        currency: curr,
        amount: String(r.amount),
        frequency: r.frequency,
        status: r.status,
        nextRunAt: new Date(r.next_run_at).toISOString(),
        lastRunAt: null,
        lastRunStatus: null,
        lastError: null,
        runCount: 0,
        memo: r.memo ?? null,
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.issues[0]?.message || "Invalid standing order" });
      res.status(500).json({ message: err?.message || "Failed to create standing order" });
    }
  });

  app.patch("/api/standing-orders/:id", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid standing order ID" });
    const { status } = z.object({ status: z.enum(["active", "paused", "cancelled"]) }).parse(req.body || {});
    if (!hasDatabaseConfig) {
      const existing = memStandingOrders.get(id.data);
      if (!existing || existing.userId !== userId) return res.status(404).json({ message: "Standing order not found" });
      existing.status = status;
      existing.updatedAt = new Date().toISOString();
      return res.json(existing);
    }
    const { rows } = await pool.query(
      `UPDATE standing_orders SET status = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3 RETURNING *`,
      [status, id.data, userId],
    );
    if (!rows[0]) return res.status(404).json({ message: "Standing order not found" });
    res.json({ ok: true, id: id.data, status });
  });

  app.delete("/api/standing-orders/:id", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid standing order ID" });
    if (!hasDatabaseConfig) {
      const existing = memStandingOrders.get(id.data);
      if (!existing || existing.userId !== userId) return res.status(404).json({ message: "Standing order not found" });
      memStandingOrders.delete(id.data);
      return res.json({ ok: true });
    }
    await pool.query(`DELETE FROM standing_orders WHERE id = $1 AND user_id = $2`, [id.data, userId]);
    res.json({ ok: true });
  });

  app.get("/api/admin/standing-orders", requireAdmin, async (_req, res) => {
    if (!hasDatabaseConfig) return res.json(Array.from(memStandingOrders.values()));
    const { rows } = await pool.query(
      `SELECT so.*, u.name AS "userName", u.client_ref AS "userClientRef",
              COALESCE(NULLIF(fa.display_name, ''), fa.account_type) AS "fromAccountLabel",
              COALESCE(NULLIF(ta.display_name, ''), ta.account_type) AS "toAccountLabel"
       FROM standing_orders so
       LEFT JOIN users u ON u.id = so.user_id
       LEFT JOIN accounts fa ON fa.id = so.from_account_id
       LEFT JOIN accounts ta ON ta.id = so.to_account_id
       ORDER BY so.created_at DESC`,
    );
    res.json(rows);
  });

  // ── 3. Pending Transaction Cancellation & Transaction Disputes ──────────────
  app.post("/api/transactions/:id/cancel", requireAuth, async (req, res) => {
    const user = req.user as User;
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid transaction ID" });
    const txnId = parsedId.data;
    if (!hasDatabaseConfig) {
      const mem = getMemoryFallbackStores();
      const txn = mem.transactions.get(txnId);
      if (!txn) return res.status(404).json({ message: "Transaction not found" });
      const fromAcc = txn.fromAccountId ? mem.accounts.get(txn.fromAccountId) : null;
      const toAcc = txn.toAccountId ? mem.accounts.get(txn.toAccountId) : null;
      if (fromAcc?.userId !== user.id && toAcc?.userId !== user.id) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      if (txn.status !== "pending") return res.status(400).json({ message: "Only pending transactions can be cancelled." });
      if (fromAcc && !txn.cashDebitDeferred) {
        fromAcc.balance = centsToMoney(moneyToCents(String(fromAcc.balance ?? "0")) + moneyToCents(String(txn.amount)));
      }
      txn.status = "failed";
      txn.description = `${txn.description || "Transfer"} · Cancelled by client`;
      return res.json({ ok: true, transaction: txn });
    }

    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const { rows: tRows } = await c.query(`SELECT * FROM transactions WHERE id = $1 FOR UPDATE`, [txnId]);
      if (!tRows[0]) {
        await c.query("ROLLBACK");
        return res.status(404).json({ message: "Transaction not found" });
      }
      const txn = tRows[0];
      if (txn.status !== "pending") {
        await c.query("ROLLBACK");
        return res.status(400).json({ message: "Only pending transactions can be cancelled." });
      }
      if (txn.entry_origin === "staff") {
        await c.query("ROLLBACK");
        return res.status(403).json({ message: "Staff-posted pending transactions cannot be self-cancelled." });
      }
      const { rows: ownedAccs } = await c.query(
        `SELECT id, balance FROM accounts WHERE user_id = $1 AND id = ANY($2::int[]) FOR UPDATE`,
        [user.id, [txn.from_account_id, txn.to_account_id].filter((x) => x != null)],
      );
      if (ownedAccs.length === 0) {
        await c.query("ROLLBACK");
        return res.status(403).json({ message: "Unauthorized transaction cancellation." });
      }
      if (txn.from_account_id && !txn.cash_debit_deferred) {
        const src = ownedAccs.find((a) => Number(a.id) === Number(txn.from_account_id));
        if (src) {
          const nextBal = centsToMoney(moneyToCents(String(src.balance ?? "0")) + moneyToCents(String(txn.amount)));
          await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBal, src.id]);
        }
      }
      const { rows: [updated] } = await c.query(
        `UPDATE transactions SET status = 'failed', description = LEFT(COALESCE(description, 'Transfer') || ' · Cancelled by client', 250)
         WHERE id = $1 RETURNING *`,
        [txnId],
      );
      await audit(c, user.id, "client_pending_transaction_cancelled", {
        req,
        category: "money_movement",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { transactionId: txnId, amount: String(txn.amount), refundedImmediateDebit: Boolean(txn.from_account_id && !txn.cash_debit_deferred) },
      });
      await c.query("COMMIT");
      await recordTransactionAudit(pool, {
        transactionId: txnId,
        entryOrigin: "client",
        action: "client_cancelled_pending",
        actorType: "client",
        actorName: user.name,
        reason: "Client cancelled pending transaction prior to settlement",
      }).catch(() => {});
      return res.json({ ok: true, transaction: updated });
    } catch (err: any) {
      await c.query("ROLLBACK").catch(() => {});
      return res.status(500).json({ message: err?.message || "Failed to cancel pending transaction" });
    } finally {
      c.release();
    }
  });

  app.get("/api/disputes", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) {
      return res.json(Array.from(memDisputes.values()).filter((d) => d.userId === userId));
    }
    const { rows } = await pool.query(
      `SELECT d.*, t.amount::text AS "transactionAmount", t.description AS "transactionDescription"
       FROM transaction_disputes d
       LEFT JOIN transactions t ON t.id = d.transaction_id
       WHERE d.user_id = $1
       ORDER BY d.created_at DESC`,
      [userId],
    );
    res.json(
      rows.map((r: any) => ({
        id: Number(r.id),
        transactionId: Number(r.transaction_id),
        userId: Number(r.user_id),
        category: r.category,
        reason: r.reason,
        status: r.status,
        resolutionNote: r.resolution_note ?? null,
        reviewedByStaffName: r.reviewed_by_staff_name ?? null,
        reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
        transactionAmount: r.transactionAmount ?? null,
        transactionDescription: r.transactionDescription ?? null,
        createdAt: new Date(r.created_at).toISOString(),
      })),
    );
  });

  app.post("/api/transactions/:id/dispute", requireAuth, async (req, res) => {
    const user = req.user as User;
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid transaction ID" });
    try {
      const input = transactionDisputeCreateSchema.parse(req.body);
      if (!hasDatabaseConfig) {
        const mem = getMemoryFallbackStores();
        const txn = mem.transactions.get(parsedId.data);
        if (!txn) return res.status(404).json({ message: "Transaction not found" });
        const id = memDisputeNextId++;
        const rec: TransactionDisputeRecord = {
          id,
          transactionId: parsedId.data,
          userId: user.id,
          category: input.category,
          reason: input.reason,
          status: "open",
          resolutionNote: null,
          reviewedByStaffName: null,
          reviewedAt: null,
          transactionAmount: String(txn.amount),
          transactionDescription: txn.description ?? null,
          createdAt: new Date().toISOString(),
        };
        memDisputes.set(id, rec);
        return res.status(201).json(rec);
      }
      const { rows: tRows } = await pool.query(
        `SELECT t.id, t.amount::text, t.description
         FROM transactions t
         LEFT JOIN accounts fa ON fa.id = t.from_account_id
         LEFT JOIN accounts ta ON ta.id = t.to_account_id
         WHERE t.id = $1 AND (fa.user_id = $2 OR ta.user_id = $2)`,
        [parsedId.data, user.id],
      );
      if (!tRows[0]) return res.status(404).json({ message: "Transaction not found" });
      const { rows } = await pool.query(
        `INSERT INTO transaction_disputes (transaction_id, user_id, category, reason)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [parsedId.data, user.id, input.category, input.reason],
      );
      await audit(pool, user.id, "transaction_dispute_opened", {
        req,
        category: "compliance",
        severity: "warning",
        actorType: "client",
        targetClientRef: user.clientRef ?? null,
        metadata: { disputeId: rows[0].id, transactionId: parsedId.data, category: input.category },
      }).catch(() => {});
      return res.status(201).json({
        id: Number(rows[0].id),
        transactionId: parsedId.data,
        userId: user.id,
        category: rows[0].category,
        reason: rows[0].reason,
        status: rows[0].status,
        resolutionNote: null,
        reviewedByStaffName: null,
        reviewedAt: null,
        transactionAmount: tRows[0].amount,
        transactionDescription: tRows[0].description,
        createdAt: new Date(rows[0].created_at).toISOString(),
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.issues[0]?.message || "Invalid dispute payload" });
      return res.status(500).json({ message: err?.message || "Failed to file transaction dispute" });
    }
  });

  app.get("/api/admin/disputes", requireAdmin, async (_req, res) => {
    if (!hasDatabaseConfig) return res.json(Array.from(memDisputes.values()));
    const { rows } = await pool.query(
      `SELECT d.*, u.name AS "userName", u.email AS "userEmail", u.client_ref AS "userClientRef",
              t.amount::text AS "transactionAmount", t.description AS "transactionDescription"
       FROM transaction_disputes d
       LEFT JOIN users u ON u.id = d.user_id
       LEFT JOIN transactions t ON t.id = d.transaction_id
       ORDER BY CASE WHEN d.status IN ('open', 'under_review') THEN 0 ELSE 1 END, d.created_at DESC`,
    );
    res.json(rows.map((r: any) => ({
      ...r,
      createdAt: new Date(r.created_at).toISOString(),
      reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
      resolutionNote: r.resolution_note ?? null,
      reviewedByStaffName: r.reviewed_by_staff_name ?? null,
      transactionId: Number(r.transaction_id),
      userId: Number(r.user_id),
    })));
  });

  app.patch("/api/admin/disputes/:id", requireAdmin, async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid dispute ID" });
    const body = z.object({
      status: z.enum(["open", "under_review", "resolved", "dismissed"]),
      resolutionNote: z.string().trim().min(3).max(600),
    }).parse(req.body || {});
    const staff = staffActorLabel(req);
    if (!hasDatabaseConfig) {
      const d = memDisputes.get(id.data);
      if (!d) return res.status(404).json({ message: "Dispute not found" });
      d.status = body.status;
      d.resolutionNote = body.resolutionNote;
      d.reviewedByStaffName = staff;
      d.reviewedAt = new Date().toISOString();
      return res.json(d);
    }
    const { rows } = await pool.query(
      `UPDATE transaction_disputes
       SET status = $1, resolution_note = $2, reviewed_by_staff_name = $3, reviewed_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [body.status, body.resolutionNote, staff, id.data],
    );
    if (!rows[0]) return res.status(404).json({ message: "Dispute not found" });
    const { rows: [uRow] } = await pool.query(`SELECT id, name, email, phone_number AS "phoneNumber", client_ref AS "clientRef" FROM users WHERE id = $1`, [rows[0].user_id]);
    if (uRow) {
      await dispatchNotificationToClient(pool, uRow, {
        channels: ["in_app", "email"],
        category: "account",
        priority: "high",
        templateKey: "dispute_updated",
        subject: `Dispute Review Update · TXN-${rows[0].transaction_id}`,
        body: `Your compliance flag for TXN-${rows[0].transaction_id} is now "${body.status.replace(/_/g, " ")}": ${body.resolutionNote}`,
        reference: `TXN-${rows[0].transaction_id}`,
        sentByStaffName: staff,
      }).catch(() => {});
    }
    res.json({ ok: true, id: id.data, status: body.status });
  });

  // ── 4. External Payee Micro-Deposit Verification ──────────────────────────
  app.get("/api/payees/verifications", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) {
      return res.json(
        Array.from(memPayeeVerifications.values())
          .filter((v) => v.userId === userId)
          .map(({ amount1Cents: _1, amount2Cents: _2, ...pub }) => pub),
      );
    }
    const { rows } = await pool.query(
      `SELECT payee_id AS "payeeId", user_id AS "userId", attempts, status,
              initiated_at AS "initiatedAt", verified_at AS "verifiedAt"
       FROM payee_micro_verifications WHERE user_id = $1`,
      [userId],
    );
    res.json(rows);
  });

  app.post("/api/payees/:id/verify-initiate", requireAuth, async (req, res) => {
    const user = req.user as User;
    const payeeId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!payeeId.success) return res.status(400).json({ message: "Invalid payee ID" });
    const a1 = randomInt(3, 45);
    const a2 = randomInt(4, 49);
    if (!hasDatabaseConfig) {
      const memPayee = getMemoryFallbackStores().payees.get(payeeId.data);
      if (!memPayee || memPayee.userId !== user.id) return res.status(404).json({ message: "Beneficiary not found" });
      memPayeeVerifications.set(payeeId.data, {
        payeeId: payeeId.data,
        userId: user.id,
        amount1Cents: a1,
        amount2Cents: a2,
        attempts: 0,
        status: "pending",
        initiatedAt: new Date().toISOString(),
        verifiedAt: null,
      });
      return res.json({ ok: true, status: "pending", hint: `Micro-deposits dispatched (${(a1 / 100).toFixed(2)} and ${(a2 / 100).toFixed(2)})` });
    }
    const { rows: pRows } = await pool.query(`SELECT id, name FROM payees WHERE id = $1 AND user_id = $2`, [payeeId.data, user.id]);
    if (!pRows[0]) return res.status(404).json({ message: "Beneficiary not found" });
    await pool.query(
      `INSERT INTO payee_micro_verifications (payee_id, user_id, amount1_cents, amount2_cents, attempts, status, initiated_at)
       VALUES ($1, $2, $3, $4, 0, 'pending', NOW())
       ON CONFLICT (payee_id) DO UPDATE
         SET amount1_cents = $3, amount2_cents = $4, attempts = 0, status = 'pending', initiated_at = NOW(), verified_at = NULL`,
      [payeeId.data, user.id, a1, a2],
    );
    await dispatchNotificationToClient(pool, user, {
      channels: ["in_app"],
      category: "account",
      priority: "normal",
      templateKey: "payee_micro_deposits",
      subject: `Beneficiary Micro-Deposits Initiated · ${pRows[0].name}`,
      body: `Two micro-deposit verification amounts ($${(a1 / 100).toFixed(2)} and $${(a2 / 100).toFixed(2)}) have been initiated to verify "${pRows[0].name}". Enter those exact cent values under Transfers → Saved Beneficiaries to complete verification.`,
      reference: `PAYEE-${payeeId.data}`,
    }).catch(() => {});
    res.json({ ok: true, status: "pending", message: "Two micro-deposits have been dispatched. Check your inbox or bank statement to verify." });
  });

  app.post("/api/payees/:id/verify-confirm", requireAuth, async (req, res) => {
    const user = req.user as User;
    const payeeId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!payeeId.success) return res.status(400).json({ message: "Invalid payee ID" });
    const { amount1, amount2 } = z.object({
      amount1: z.coerce.number().min(0.01).max(0.99),
      amount2: z.coerce.number().min(0.01).max(0.99),
    }).parse(req.body || {});
    const c1 = Math.round(amount1 * 100);
    const c2 = Math.round(amount2 * 100);

    const checkMatch = (exp1: number, exp2: number) =>
      (c1 === exp1 && c2 === exp2) || (c1 === exp2 && c2 === exp1);

    if (!hasDatabaseConfig) {
      const rec = memPayeeVerifications.get(payeeId.data);
      if (!rec || rec.userId !== user.id) return res.status(404).json({ message: "No verification pending" });
      if (rec.attempts >= 5) return res.status(429).json({ message: "Maximum verification attempts reached. Re-initiate verification." });
      if (!checkMatch(rec.amount1Cents, rec.amount2Cents)) {
        rec.attempts += 1;
        return res.status(400).json({ message: "Micro-deposit amounts do not match." });
      }
      rec.status = "verified";
      rec.verifiedAt = new Date().toISOString();
      return res.json({ ok: true, status: "verified" });
    }
    const { rows } = await pool.query(
      `SELECT * FROM payee_micro_verifications WHERE payee_id = $1 AND user_id = $2`,
      [payeeId.data, user.id],
    );
    const rec = rows[0];
    if (!rec) return res.status(404).json({ message: "Initiate micro-deposit verification first." });
    if (Number(rec.attempts) >= 5) return res.status(429).json({ message: "Maximum attempts reached. Re-initiate verification." });
    if (!checkMatch(Number(rec.amount1_cents), Number(rec.amount2_cents))) {
      await pool.query(`UPDATE payee_micro_verifications SET attempts = attempts + 1 WHERE payee_id = $1`, [payeeId.data]);
      return res.status(400).json({ message: "Micro-deposit amounts do not match." });
    }
    await pool.query(
      `UPDATE payee_micro_verifications SET status = 'verified', verified_at = NOW() WHERE payee_id = $1`,
      [payeeId.data],
    );
    await audit(pool, user.id, "payee_micro_deposit_verified", {
      req,
      category: "money_movement",
      actorType: "client",
      targetClientRef: user.clientRef ?? null,
      metadata: { payeeId: payeeId.data },
    }).catch(() => {});
    res.json({ ok: true, status: "verified" });
  });

  // ── 5. Limit / Stop Orders, Watchlist, Tax Lots, Portfolio Analytics, Dividends
  app.get("/api/investment-orders", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) return res.json(Array.from(memOrders.values()).filter((o) => o.userId === userId));
    const { rows } = await pool.query(
      `SELECT o.*, COALESCE(NULLIF(a.display_name, ''), a.account_type) AS "accountLabel"
       FROM investment_orders o
       LEFT JOIN accounts a ON a.id = o.account_id
       WHERE o.user_id = $1
       ORDER BY o.created_at DESC`,
      [userId],
    );
    res.json(rows.map((r: any) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      accountId: Number(r.account_id),
      accountLabel: r.accountLabel,
      symbol: r.symbol,
      side: r.side,
      orderType: r.order_type,
      shares: String(r.shares),
      limitPrice: r.limit_price != null ? String(r.limit_price) : null,
      stopPrice: r.stop_price != null ? String(r.stop_price) : null,
      timeInForce: r.time_in_force,
      costBasisMethod: r.cost_basis_method,
      status: r.status,
      executedPrice: r.executed_price != null ? String(r.executed_price) : null,
      executedAt: r.executed_at ? new Date(r.executed_at).toISOString() : null,
      transactionId: r.transaction_id != null ? Number(r.transaction_id) : null,
      createdAt: new Date(r.created_at).toISOString(),
    })));
  });

  app.post("/api/investment-orders", requireAuth, requireActivatedClient, requireFundsAccess, requireNoLiquidation, async (req, res) => {
    try {
      const user = req.user as User;
      const input = investmentOrderCreateSchema.parse(req.body);
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.platform.marketTradingEnabled) {
        return res.status(503).json({ message: "Trading is currently paused." });
      }
      if (input.side === "buy" && !controls.effective.canBuyInvestments) {
        return res.status(403).json({ message: "Investment purchases are disabled." });
      }
      if (input.side === "sell" && !controls.effective.canSellInvestments) {
        return res.status(403).json({ message: "Investment sales are disabled." });
      }
      if (input.orderType === "limit" && !input.limitPrice) {
        return res.status(400).json({ message: "Limit price is required for limit orders." });
      }
      if (input.orderType === "stop" && !input.stopPrice) {
        return res.status(400).json({ message: "Stop trigger price is required for stop orders." });
      }
      const sym = input.symbol.trim().toUpperCase();
      if (!hasDatabaseConfig) {
        const mem = getMemoryFallbackStores();
        const acc = mem.accounts.get(input.accountId);
        if (!acc || acc.userId !== user.id) return res.status(403).json({ message: "Unauthorized account" });
        const id = memOrderNextId++;
        const rec: InvestmentOrderRecord = {
          id,
          userId: user.id,
          accountId: acc.id,
          accountLabel: accountLabel(acc),
          symbol: sym,
          side: input.side,
          orderType: input.orderType,
          shares: String(input.shares),
          limitPrice: input.limitPrice ? Number(input.limitPrice).toFixed(4) : null,
          stopPrice: input.stopPrice ? Number(input.stopPrice).toFixed(4) : null,
          timeInForce: input.timeInForce,
          costBasisMethod: input.costBasisMethod,
          status: "open",
          executedPrice: null,
          executedAt: null,
          transactionId: null,
          createdAt: new Date().toISOString(),
        };
        memOrders.set(id, rec);
        return res.status(201).json(rec);
      }

      const acc = await storage.getAccount(input.accountId);
      if (!acc || acc.userId !== user.id || (acc as any).isHiddenFromClient) {
        return res.status(403).json({ message: "Unauthorized account" });
      }
      const { rows } = await pool.query(
        `INSERT INTO investment_orders (user_id, account_id, symbol, side, order_type, shares, limit_price, stop_price, time_in_force, cost_basis_method)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          user.id,
          acc.id,
          sym,
          input.side,
          input.orderType,
          String(input.shares),
          input.limitPrice ?? null,
          input.stopPrice ?? null,
          input.timeInForce,
          input.costBasisMethod,
        ],
      );
      await processOpenInvestmentOrders(pool).catch(() => {});
      const { rows: [latest] } = await pool.query(`SELECT * FROM investment_orders WHERE id = $1`, [rows[0].id]);
      res.status(201).json({
        id: Number(latest.id),
        userId: user.id,
        accountId: acc.id,
        accountLabel: accountLabel(acc),
        symbol: latest.symbol,
        side: latest.side,
        orderType: latest.order_type,
        shares: String(latest.shares),
        limitPrice: latest.limit_price ? String(latest.limit_price) : null,
        stopPrice: latest.stop_price ? String(latest.stop_price) : null,
        timeInForce: latest.time_in_force,
        costBasisMethod: latest.cost_basis_method,
        status: latest.status,
        executedPrice: latest.executed_price ? String(latest.executed_price) : null,
        executedAt: latest.executed_at ? new Date(latest.executed_at).toISOString() : null,
        transactionId: latest.transaction_id ?? null,
        createdAt: new Date(latest.created_at).toISOString(),
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.issues[0]?.message || "Invalid order" });
      res.status(500).json({ message: err?.message || "Failed to submit order" });
    }
  });

  app.delete("/api/investment-orders/:id", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid order ID" });
    if (!hasDatabaseConfig) {
      const ord = memOrders.get(id.data);
      if (!ord || ord.userId !== userId) return res.status(404).json({ message: "Order not found" });
      ord.status = "cancelled";
      return res.json({ ok: true });
    }
    await pool.query(
      `UPDATE investment_orders SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'open'`,
      [id.data, userId],
    );
    res.json({ ok: true });
  });

  app.get("/api/admin/investment-orders", requireAdmin, async (_req, res) => {
    if (!hasDatabaseConfig) return res.json(Array.from(memOrders.values()));
    const { rows } = await pool.query(
      `SELECT o.*, u.name AS "userName", u.client_ref AS "userClientRef",
              COALESCE(NULLIF(a.display_name, ''), a.account_type) AS "accountLabel"
       FROM investment_orders o
       LEFT JOIN users u ON u.id = o.user_id
       LEFT JOIN accounts a ON a.id = o.account_id
       ORDER BY o.created_at DESC LIMIT 200`,
    );
    res.json(rows);
  });

  app.get("/api/watchlist", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) return res.json(Array.from(memWatchlist.values()).filter((w) => w.userId === userId));
    const { rows } = await pool.query(
      `SELECT id, user_id AS "userId", symbol, target_alert_price::text AS "targetAlertPrice", notes, created_at AS "createdAt"
       FROM client_watchlist WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    res.json(rows.map((r: any) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })));
  });

  app.post("/api/watchlist", requireAuth, async (req, res) => {
    try {
      const userId = (req.user as User).id;
      const body = z.object({
        symbol: z.string().trim().min(1).max(15),
        targetAlertPrice: z.coerce.number().positive().nullable().optional(),
        notes: z.string().trim().max(160).nullable().optional(),
      }).parse(req.body || {});
      const sym = body.symbol.toUpperCase();
      if (!hasDatabaseConfig) {
        const existing = Array.from(memWatchlist.values()).find((w) => w.userId === userId && w.symbol === sym);
        if (existing) {
          existing.targetAlertPrice = body.targetAlertPrice ? body.targetAlertPrice.toFixed(2) : null;
          existing.notes = body.notes ?? null;
          return res.json(existing);
        }
        const rec: WatchlistItemRecord = {
          id: memWatchlistNextId++,
          userId,
          symbol: sym,
          targetAlertPrice: body.targetAlertPrice ? body.targetAlertPrice.toFixed(2) : null,
          notes: body.notes ?? null,
          createdAt: new Date().toISOString(),
        };
        memWatchlist.set(rec.id, rec);
        return res.status(201).json(rec);
      }
      const { rows } = await pool.query(
        `INSERT INTO client_watchlist (user_id, symbol, target_alert_price, notes)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, symbol) DO UPDATE
           SET target_alert_price = $3, notes = $4
         RETURNING id, user_id AS "userId", symbol, target_alert_price::text AS "targetAlertPrice", notes, created_at AS "createdAt"`,
        [userId, sym, body.targetAlertPrice ?? null, body.notes ?? null],
      );
      res.status(201).json({ ...rows[0], createdAt: new Date(rows[0].createdAt).toISOString() });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Invalid watchlist symbol" });
    }
  });

  app.delete("/api/watchlist/:symbol", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const sym = String(req.params.symbol || "").trim().toUpperCase();
    if (!hasDatabaseConfig) {
      for (const [k, v] of memWatchlist.entries()) {
        if (v.userId === userId && v.symbol === sym) memWatchlist.delete(k);
      }
      return res.json({ ok: true });
    }
    await pool.query(`DELETE FROM client_watchlist WHERE user_id = $1 AND symbol = $2`, [userId, sym]);
    res.json({ ok: true });
  });

  app.get("/api/investments/tax-lots", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) return res.json(Array.from(memTaxLots.values()).filter((l) => l.userId === userId));
    const { rows } = await pool.query(
      `SELECT id, user_id AS "userId", account_id AS "accountId", symbol,
              original_shares::text AS "originalShares", remaining_shares::text AS "remainingShares",
              cost_per_share::text AS "costPerShare", currency, acquired_at AS "acquiredAt",
              realized_events_json AS "realizedEvents"
       FROM investment_tax_lots WHERE user_id = $1 ORDER BY acquired_at ASC`,
      [userId],
    );
    res.json(rows.map((r: any) => ({
      ...r,
      acquiredAt: new Date(r.acquiredAt).toISOString(),
      realizedEvents: Array.isArray(r.realizedEvents) ? r.realizedEvents : [],
    })));
  });

  app.get("/api/investments/analytics", requireAuth, async (req, res) => {
    const user = req.user as User;
    if (!hasDatabaseConfig) {
      return res.json({
        cashTotal: 0,
        holdingsMarketValue: 0,
        fixedTermValue: 0,
        unrealizedPnl: 0,
        realizedPnl: 0,
        allocation: [],
        valuationHistory: [],
      });
    }
    const userAccounts = (await storage.getAccounts(user.id)).filter((a: any) => !a.isHiddenFromClient);
    const cashTotal = userAccounts.reduce((s, a) => s + Number(a.balance || 0), 0);
    let holdingsMarketValue = 0;
    let holdingsCostBasis = 0;
    const bySymbol = new Map<string, number>();
    for (const acc of userAccounts) {
      const invs = await storage.getInvestments(acc.id);
      for (const inv of invs) {
        const sh = Number(inv.shares || 0);
        const curP = Number(inv.currentPrice || inv.purchasePrice || 0);
        const buyP = Number(inv.purchasePrice || 0);
        const mv = sh * curP;
        holdingsMarketValue += mv;
        holdingsCostBasis += sh * buyP;
        bySymbol.set(inv.symbol, (bySymbol.get(inv.symbol) || 0) + mv);
      }
    }
    const { rows: ftRows } = await pool.query(
      `SELECT COALESCE(SUM(principal_amount), 0)::text AS total FROM fixed_term_positions WHERE user_id = $1 AND status IN ('active', 'matured', 'early_exit_requested')`,
      [user.id],
    );
    const fixedTermValue = Number(ftRows[0]?.total || 0);
    const { rows: lots } = await pool.query(
      `SELECT realized_events_json FROM investment_tax_lots WHERE user_id = $1`,
      [user.id],
    );
    let realizedPnl = 0;
    for (const l of lots) {
      if (Array.isArray(l.realized_events_json)) {
        for (const ev of l.realized_events_json) realizedPnl += Number(ev.realizedPnl || 0);
      }
    }
    const unrealizedPnl = holdingsMarketValue - holdingsCostBasis;
    const allocation = [
      ...(cashTotal > 0 ? [{ name: "Liquid Cash", value: Number(cashTotal.toFixed(2)), kind: "cash" }] : []),
      ...(fixedTermValue > 0 ? [{ name: "Fixed-Term Custody", value: Number(fixedTermValue.toFixed(2)), kind: "fixed_term" }] : []),
      ...Array.from(bySymbol.entries()).map(([sym, val]) => ({ name: sym, value: Number(val.toFixed(2)), kind: "equity" })),
    ];

    // Reconstruct monthly valuation snapshots from completed transactions over past 6 months
    const { rows: txns } = await pool.query(
      `SELECT t.created_at, t.from_account_id, t.to_account_id, t.amount::text
       FROM transactions t
       WHERE t.status = 'completed'
         AND (t.from_account_id = ANY($1::int[]) OR t.to_account_id = ANY($1::int[]))
       ORDER BY t.created_at ASC`,
      [userAccounts.map((a) => a.id)],
    );
    const totalCurrent = cashTotal + holdingsMarketValue + fixedTermValue;
    const monthsBack = 6;
    const now = new Date();
    const history: Array<{ month: string; netWorth: number }> = [];
    let runningOffset = 0;
    const ownedSet = new Set(userAccounts.map((a) => a.id));
    for (let m = monthsBack - 1; m >= 0; m--) {
      const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - m, 1));
      const label = dt.toISOString().slice(0, 7);
      const endOfMonth = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1));
      let afterThisMonthNet = 0;
      for (const t of txns) {
        if (new Date(t.created_at).getTime() >= endOfMonth.getTime()) {
          const isIn = t.to_account_id && ownedSet.has(Number(t.to_account_id));
          const isOut = t.from_account_id && ownedSet.has(Number(t.from_account_id));
          if (isIn && !isOut) afterThisMonthNet += Number(t.amount || 0);
          if (isOut && !isIn) afterThisMonthNet -= Number(t.amount || 0);
        }
      }
      runningOffset = totalCurrent - afterThisMonthNet;
      history.push({ month: label, netWorth: Number(Math.max(0, runningOffset).toFixed(2)) });
    }

    res.json({
      cashTotal: Number(cashTotal.toFixed(2)),
      holdingsMarketValue: Number(holdingsMarketValue.toFixed(2)),
      fixedTermValue: Number(fixedTermValue.toFixed(2)),
      unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
      realizedPnl: Number(realizedPnl.toFixed(2)),
      allocation,
      valuationHistory: history,
    });
  });

  app.get("/api/admin/dividends", requireAdmin, async (_req, res) => {
    if (!hasDatabaseConfig) return res.json(memDividends);
    const { rows } = await pool.query(
      `SELECT id, symbol, dividend_per_share::text AS "dividendPerShare", currency, ex_date AS "exDate",
              memo, holders_credited AS "holdersCredited", total_amount_credited::text AS "totalAmountCredited",
              created_by_staff_name AS "createdByStaffName", created_at AS "createdAt"
       FROM dividend_distributions ORDER BY created_at DESC LIMIT 100`,
    );
    res.json(rows.map((r: any) => ({ ...r, exDate: new Date(r.exDate).toISOString(), createdAt: new Date(r.createdAt).toISOString() })));
  });

  app.post("/api/admin/dividends/distribute", requireAdmin, async (req, res) => {
    try {
      const body = z.object({
        symbol: z.string().trim().min(1).max(15),
        dividendPerShare: z.coerce.number().positive(),
        memo: z.string().trim().max(160).optional(),
        notifyClients: z.boolean().optional().default(true),
      }).parse(req.body || {});
      const sym = body.symbol.toUpperCase();
      const staff = staffActorLabel(req);

      if (!hasDatabaseConfig) {
        const rec: DividendDistributionRecord = {
          id: memDividendNextId++,
          symbol: sym,
          dividendPerShare: body.dividendPerShare.toFixed(4),
          currency: "CAD",
          exDate: new Date().toISOString(),
          memo: body.memo ?? null,
          holdersCredited: 0,
          totalAmountCredited: "0.00",
          createdByStaffName: staff,
          createdAt: new Date().toISOString(),
        };
        memDividends.unshift(rec);
        return res.status(201).json(rec);
      }

      const c = await pool.connect();
      let holdersCredited = 0;
      let totalCredited = 0;
      const notifyQueue: Array<{ userId: number; amountFmt: string; accName: string }> = [];
      try {
        await c.query("BEGIN");
        const { rows: holdings } = await c.query(
          `SELECT i.id, i.account_id, i.shares::text, a.user_id, a.currency, a.account_type, a.display_name, a.balance::text, u.display_currency
           FROM investments i
           JOIN accounts a ON a.id = i.account_id
           JOIN users u ON u.id = a.user_id
           WHERE UPPER(i.symbol) = $1 AND i.shares > 0
           FOR UPDATE OF a`,
          [sym],
        );
        for (const h of holdings) {
          const payout = Number((Number(h.shares) * body.dividendPerShare).toFixed(2));
          if (payout <= 0) continue;
          const accCurr = accountCurrency({ currency: h.currency }, { displayCurrency: h.display_currency });
          const nextBal = centsToMoney(moneyToCents(String(h.balance ?? "0")) + moneyToCents(payout.toFixed(2)));
          await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBal, h.account_id]);
          const { rows: tRows } = await c.query(
            `INSERT INTO transactions (
              from_account_id, to_account_id, amount, description, transaction_type, status,
              entry_origin, created_by_staff_name, approved_by_staff_name, approved_at, audit_reason, is_demo
            ) VALUES (NULL, $1, $2, $3, 'deposit', 'completed', 'staff', $4, $4, NOW(), $5, FALSE)
            RETURNING id`,
            [
              h.account_id,
              payout.toFixed(2),
              `Dividend Distribution · ${sym} (${Number(h.shares).toFixed(2)} sh @ ${body.dividendPerShare.toFixed(4)})${body.memo ? ` · ${body.memo}` : ""}`,
              staff,
              `Dividend payout for ${sym}`,
            ],
          );
          await c.query(`SELECT record_cash_posting($1, $2)`, [Number(tRows[0].id), h.account_id]);
          holdersCredited++;
          totalCredited += payout;
          notifyQueue.push({
            userId: Number(h.user_id),
            amountFmt: formatBalance(payout.toFixed(2), accCurr as any),
            accName: accountLabel({ accountType: h.account_type, displayName: h.display_name }),
          });
        }
        const { rows: [dist] } = await c.query(
          `INSERT INTO dividend_distributions (symbol, dividend_per_share, currency, memo, holders_credited, total_amount_credited, created_by_staff_name)
           VALUES ($1, $2, 'MULTI', $3, $4, $5, $6)
           RETURNING id, symbol, dividend_per_share::text AS "dividendPerShare", currency, ex_date AS "exDate",
                     memo, holders_credited AS "holdersCredited", total_amount_credited::text AS "totalAmountCredited",
                     created_by_staff_name AS "createdByStaffName", created_at AS "createdAt"`,
          [sym, body.dividendPerShare.toFixed(4), body.memo ?? null, holdersCredited, totalCredited.toFixed(2), staff],
        );
        await c.query("COMMIT");

        if (body.notifyClients) {
          for (const n of notifyQueue) {
            const { rows: uRows } = await pool.query(`SELECT id, name, email, phone_number AS "phoneNumber", client_ref AS "clientRef" FROM users WHERE id = $1`, [n.userId]);
            if (uRows[0]) {
              await dispatchNotificationToClient(pool, uRows[0], {
                channels: ["in_app", "email"],
                category: "account",
                priority: "normal",
                templateKey: "dividend_credited",
                subject: `Dividend Credited · ${sym}`,
                body: `A cash dividend distribution of ${n.amountFmt} for your ${sym} position has been credited to ${n.accName}.`,
                amount: n.amountFmt,
                accountName: n.accName,
                sentByStaffName: staff,
              }).catch(() => {});
            }
          }
        }
        return res.status(201).json({ ...dist, exDate: new Date(dist.exDate).toISOString(), createdAt: new Date(dist.createdAt).toISOString() });
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to distribute dividend" });
    }
  });

  // ── 6. Full Card Lifecycle (Activity, Test Charge, PAN/CVV Reveal, PIN, Shipping)
  app.get("/api/cards/:id/activity", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    if (!hasDatabaseConfig) {
      return res.json(memCardActivity.get(cardId.data)?.filter((a) => a.userId === userId) ?? []);
    }
    const { rows } = await pool.query(
      `SELECT id, card_id AS "cardId", user_id AS "userId", merchant, category, amount::text, currency, status, created_at AS "createdAt"
       FROM card_activity WHERE card_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 50`,
      [cardId.data, userId],
    );
    res.json(rows.map((r: any) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })));
  });

  app.post("/api/admin/cards/:id/charge", requireAdmin, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    const body = z.object({
      merchant: z.string().trim().min(2).max(100),
      category: z.string().trim().min(2).max(60).default("Retail & Dining"),
      amount: z.coerce.number().positive(),
    }).parse(req.body || {});
    if (!hasDatabaseConfig) {
      const list = memCardActivity.get(cardId.data) ?? [];
      const rec: CardActivityRecord = {
        id: memCardActivityNextId++,
        cardId: cardId.data,
        userId: 1,
        merchant: body.merchant,
        category: body.category,
        amount: body.amount.toFixed(2),
        currency: "CAD",
        status: "settled",
        createdAt: new Date().toISOString(),
      };
      list.unshift(rec);
      memCardActivity.set(cardId.data, list);
      return res.status(201).json(rec);
    }
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const { rows: [card] } = await c.query(`SELECT * FROM client_cards WHERE id = $1 FOR UPDATE`, [cardId.data]);
      if (!card) {
        await c.query("ROLLBACK");
        return res.status(404).json({ message: "Card not found" });
      }
      if (card.status !== "active") {
        await c.query("ROLLBACK");
        return res.status(409).json({ message: `Card is currently ${card.status}.` });
      }
      let curr = "CAD";
      if (card.account_id) {
        const { rows: [acc] } = await c.query(`SELECT * FROM accounts WHERE id = $1 FOR UPDATE`, [card.account_id]);
        if (acc) {
          curr = accountCurrency({ currency: acc.currency });
          const nextBal = centsToMoney(moneyToCents(String(acc.balance ?? "0")) - moneyToCents(body.amount.toFixed(2)));
          if (moneyToCents(nextBal) < 0n) {
            await c.query("ROLLBACK");
            return res.status(400).json({ message: "Insufficient cash balance on linked funding account." });
          }
          await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBal, acc.id]);
          const { rows: [tRow] } = await c.query(
            `INSERT INTO transactions (from_account_id, amount, description, transaction_type, status, entry_origin, created_by_staff_name, is_demo)
             VALUES ($1, $2, $3, 'payment', 'completed', 'staff', $4, FALSE) RETURNING id`,
            [acc.id, body.amount.toFixed(2), `Card Authorization · ${body.merchant} (•••• ${card.last4})`, staffActorLabel(req)],
          );
          await c.query(`SELECT record_cash_posting($1, $2)`, [Number(tRow.id), acc.id]);
        }
      }
      const { rows: [act] } = await c.query(
        `INSERT INTO card_activity (card_id, user_id, merchant, category, amount, currency, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'settled')
         RETURNING id, card_id AS "cardId", user_id AS "userId", merchant, category, amount::text, currency, status, created_at AS "createdAt"`,
        [card.id, card.user_id, body.merchant, body.category, body.amount.toFixed(2), curr],
      );
      await c.query("COMMIT");
      res.status(201).json({ ...act, createdAt: new Date(act.createdAt).toISOString() });
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  });

  app.post("/api/cards/:id/reveal", requireAuth, async (req, res) => {
    const user = req.user as User;
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    try {
      const { password, code } = z.object({
        password: z.string().min(1, "Enter your password to reveal card credentials"),
        code: z.string().trim().optional(),
      }).parse(req.body || {});
      await rateLimit(`card-reveal:${user.id}`, 10);
      if (!hasDatabaseConfig) {
        if (!await comparePasswords(password, user.password)) {
          return res.status(400).json({ message: "Password is incorrect." });
        }
        return res.json(synthesizeCardCredentials(cardId.data, user.id, "Visa", "4242"));
      }
      const { rows: [card] } = await pool.query(
        `SELECT * FROM client_cards WHERE id = $1 AND user_id = $2`,
        [cardId.data, user.id],
      );
      if (!card) return res.status(404).json({ message: "Card not found" });
      if (card.status === "cancelled") return res.status(409).json({ message: "Cancelled cards cannot be revealed." });
      const { rows: [dbUser] } = await pool.query(`SELECT * FROM users WHERE id = $1`, [user.id]);
      if (!dbUser || !await comparePasswords(password, dbUser.password)) {
        return res.status(400).json({ message: "Your current password is incorrect." });
      }
      const secClient = await pool.connect();
      try {
        await secClient.query("BEGIN");
        const { rows: [sec] } = await secClient.query(
          `SELECT * FROM client_security WHERE user_id = $1 FOR UPDATE`,
          [user.id],
        );
        if (sec?.mfa_enabled) {
          await consumeFactor(secClient, sec, code || "");
        }
        await secClient.query("COMMIT");
      } catch (err) {
        await secClient.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        secClient.release();
      }
      const creds = synthesizeCardCredentials(card.id, user.id, card.network, card.last4);
      await audit(pool, user.id, "card_credentials_revealed", {
        req,
        category: "card_control",
        severity: "warning",
        actorType: "client",
        targetClientRef: user.clientRef ?? null,
        metadata: { cardId: card.id, last4: card.last4 },
      }).catch(() => {});
      return res.json({ ...creds, expiry: card.expiry, network: card.network, label: card.label });
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      return res.status(400).json({ message: err?.message || "Failed to verify card reveal request" });
    }
  });

  app.post("/api/cards/:id/pin", requireAuth, async (req, res) => {
    const user = req.user as User;
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    try {
      const { password, pin } = z.object({
        password: z.string().min(1),
        pin: z.string().regex(/^\d{4}$/, "PIN must be exactly 4 digits"),
      }).parse(req.body || {});
      if (/^(0000|1111|2222|3333|4444|5555|6666|7777|8888|9999|1234|4321)$/.test(pin)) {
        return res.status(400).json({ message: "Choose a less predictable 4-digit PIN." });
      }
      if (!hasDatabaseConfig) {
        memCardPins.set(cardId.data, await hashPassword(pin));
        return res.json({ ok: true, message: "Card PIN updated." });
      }
      const { rows: [card] } = await pool.query(`SELECT id FROM client_cards WHERE id = $1 AND user_id = $2`, [cardId.data, user.id]);
      if (!card) return res.status(404).json({ message: "Card not found" });
      const { rows: [dbUser] } = await pool.query(`SELECT password FROM users WHERE id = $1`, [user.id]);
      if (!dbUser || !await comparePasswords(password, dbUser.password)) {
        return res.status(400).json({ message: "Current password is incorrect." });
      }
      const pinHash = await hashPassword(pin);
      await pool.query(
        `INSERT INTO card_pins (card_id, user_id, pin_hash, updated_at) VALUES ($1, $2, $3, NOW())
         ON CONFLICT (card_id) DO UPDATE SET pin_hash = $3, updated_at = NOW()`,
        [card.id, user.id, pinHash],
      );
      await audit(pool, user.id, "card_pin_updated", {
        req,
        category: "card_control",
        actorType: "client",
        targetClientRef: user.clientRef ?? null,
        metadata: { cardId: card.id },
      }).catch(() => {});
      res.json({ ok: true, message: "Card PIN updated securely." });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to update PIN" });
    }
  });

  app.patch("/api/admin/cards/:id/shipping", requireAdmin, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    const input = z.object({
      shippingStatus: z.enum(["ordered", "manufacturing", "shipped", "delivered"]),
      shippingCarrier: z.string().trim().max(80).nullable().optional(),
      shippingTrackingNumber: z.string().trim().max(120).nullable().optional(),
      estimatedDelivery: z.string().trim().max(40).nullable().optional(),
    }).parse(req.body || {});
    if (!hasDatabaseConfig) {
      memCardShipping.set(cardId.data, {
        status: input.shippingStatus,
        carrier: input.shippingCarrier ?? null,
        trackingNumber: input.shippingTrackingNumber ?? null,
        estimatedDelivery: input.estimatedDelivery ?? null,
      });
      return res.json({ ok: true, ...input });
    }
    const { rows } = await pool.query(
      `UPDATE client_cards
       SET shipping_status = $1,
           shipping_carrier = $2,
           shipping_tracking_number = $3,
           estimated_delivery = $4
       WHERE id = $5
       RETURNING id, shipping_status AS "shippingStatus", shipping_carrier AS "shippingCarrier",
                 shipping_tracking_number AS "shippingTrackingNumber", estimated_delivery AS "estimatedDelivery"`,
      [input.shippingStatus, input.shippingCarrier ?? null, input.shippingTrackingNumber ?? null, input.estimatedDelivery ?? null, cardId.data],
    );
    if (!rows[0]) return res.status(404).json({ message: "Card not found" });
    res.json({ ok: true, ...rows[0] });
  });

  // ── 7. Beneficiaries (TOD/POD), Authorized Viewers & Client Document Vault ─
  app.get("/api/beneficiaries", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) return res.json(Array.from(memBeneficiaries.values()).filter((b) => b.userId === userId));
    const { rows } = await pool.query(
      `SELECT b.id, b.user_id AS "userId", b.account_id AS "accountId",
              COALESCE(NULLIF(a.display_name, ''), a.account_type) AS "accountLabel",
              b.full_name AS "fullName", b.relationship, b.designation,
              b.allocation_percent::int AS "allocationPercent", b.date_of_birth AS "dateOfBirth",
              b.email, b.verification_status AS "verificationStatus", b.created_at AS "createdAt"
       FROM client_beneficiaries b
       LEFT JOIN accounts a ON a.id = b.account_id
       WHERE b.user_id = $1 ORDER BY b.created_at DESC`,
      [userId],
    );
    res.json(rows.map((r: any) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })));
  });

  app.post("/api/beneficiaries", requireAuth, async (req, res) => {
    try {
      const userId = (req.user as User).id;
      const input = beneficiaryCreateSchema.parse(req.body || {});
      if (!hasDatabaseConfig) {
        const rec: BeneficiaryRecord = {
          id: memBeneficiaryNextId++,
          userId,
          accountId: input.accountId ?? null,
          fullName: input.fullName,
          relationship: input.relationship,
          designation: input.designation,
          allocationPercent: input.allocationPercent,
          dateOfBirth: input.dateOfBirth ?? null,
          email: input.email || null,
          verificationStatus: "pending",
          createdAt: new Date().toISOString(),
        };
        memBeneficiaries.set(rec.id, rec);
        return res.status(201).json(rec);
      }
      const { rows } = await pool.query(
        `INSERT INTO client_beneficiaries (user_id, account_id, full_name, relationship, designation, allocation_percent, date_of_birth, email)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, user_id AS "userId", account_id AS "accountId", full_name AS "fullName",
                   relationship, designation, allocation_percent::int AS "allocationPercent",
                   date_of_birth AS "dateOfBirth", email, verification_status AS "verificationStatus",
                   created_at AS "createdAt"`,
        [userId, input.accountId ?? null, input.fullName, input.relationship, input.designation, input.allocationPercent, input.dateOfBirth ?? null, input.email || null],
      );
      res.status(201).json({ ...rows[0], createdAt: new Date(rows[0].createdAt).toISOString() });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Invalid beneficiary record" });
    }
  });

  app.delete("/api/beneficiaries/:id", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid ID" });
    if (!hasDatabaseConfig) {
      memBeneficiaries.delete(id.data);
      return res.json({ ok: true });
    }
    await pool.query(`DELETE FROM client_beneficiaries WHERE id = $1 AND user_id = $2`, [id.data, userId]);
    res.json({ ok: true });
  });

  app.patch("/api/admin/beneficiaries/:id/verify", requireAdmin, async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid ID" });
    if (!hasDatabaseConfig) {
      const b = memBeneficiaries.get(id.data);
      if (b) b.verificationStatus = "verified";
      return res.json({ ok: true });
    }
    await pool.query(`UPDATE client_beneficiaries SET verification_status = 'verified' WHERE id = $1`, [id.data]);
    res.json({ ok: true });
  });

  app.get("/api/authorized-viewers", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) return res.json(Array.from(memAuthorizedViewers.values()).filter((v) => v.userId === userId));
    const { rows } = await pool.query(
      `SELECT id, user_id AS "userId", full_name AS "fullName", email, relationship,
              access_scope AS "accessScope", status, created_at AS "createdAt"
       FROM client_authorized_viewers WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    res.json(rows.map((r: any) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })));
  });

  app.post("/api/authorized-viewers", requireAuth, async (req, res) => {
    try {
      const userId = (req.user as User).id;
      const input = authorizedViewerCreateSchema.parse(req.body || {});
      if (!hasDatabaseConfig) {
        const rec: AuthorizedViewerRecord = {
          id: memViewerNextId++,
          userId,
          fullName: input.fullName,
          email: input.email,
          relationship: input.relationship,
          accessScope: input.accessScope,
          status: "active",
          createdAt: new Date().toISOString(),
        };
        memAuthorizedViewers.set(rec.id, rec);
        return res.status(201).json(rec);
      }
      const { rows } = await pool.query(
        `INSERT INTO client_authorized_viewers (user_id, full_name, email, relationship, access_scope)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, user_id AS "userId", full_name AS "fullName", email, relationship,
                   access_scope AS "accessScope", status, created_at AS "createdAt"`,
        [userId, input.fullName, input.email, input.relationship, input.accessScope],
      );
      res.status(201).json({ ...rows[0], createdAt: new Date(rows[0].createdAt).toISOString() });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Invalid authorized viewer" });
    }
  });

  app.delete("/api/authorized-viewers/:id", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid ID" });
    if (!hasDatabaseConfig) {
      memAuthorizedViewers.delete(id.data);
      return res.json({ ok: true });
    }
    await pool.query(`DELETE FROM client_authorized_viewers WHERE id = $1 AND user_id = $2`, [id.data, userId]);
    res.json({ ok: true });
  });

  app.get("/api/documents", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    if (!hasDatabaseConfig) return res.json(Array.from(memDocuments.values()).filter((d) => d.userId === userId));
    const { rows } = await pool.query(
      `SELECT id, user_id AS "userId", account_id AS "accountId", title, category, period_label AS "periodLabel",
              summary, document_payload_json AS "documentPayload", uploaded_by_staff_name AS "uploadedByStaffName",
              created_at AS "createdAt"
       FROM client_documents WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    res.json(rows.map((r: any) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })));
  });

  app.post("/api/documents", requireAuth, async (req, res) => {
    try {
      const user = req.user as User;
      const body = z.object({
        title: z.string().trim().min(2).max(160),
        category: z.enum(["statement", "tax_letter", "wire_receipt", "advisory", "compliance"]),
        periodLabel: z.string().trim().max(40).nullable().optional(),
        summary: z.string().trim().max(500).nullable().optional(),
        documentPayload: z.record(z.unknown()).optional().default({}),
      }).parse(req.body || {});
      const encoded = JSON.stringify(body.documentPayload || {});
      if (encoded.length > 2_000_000) return res.status(413).json({ message: "Document payload exceeds 2 MB limit." });
      if (!hasDatabaseConfig) {
        const rec: ClientDocumentRecord = {
          id: memDocNextId++,
          userId: user.id,
          accountId: null,
          title: body.title,
          category: body.category,
          periodLabel: body.periodLabel ?? null,
          summary: body.summary ?? null,
          documentPayload: body.documentPayload,
          uploadedByStaffName: null,
          createdAt: new Date().toISOString(),
        };
        memDocuments.set(rec.id, rec);
        return res.status(201).json(rec);
      }
      const { rows } = await pool.query(
        `INSERT INTO client_documents (user_id, title, category, period_label, summary, document_payload_json)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING id, user_id AS "userId", account_id AS "accountId", title, category, period_label AS "periodLabel",
                   summary, document_payload_json AS "documentPayload", uploaded_by_staff_name AS "uploadedByStaffName",
                   created_at AS "createdAt"`,
        [user.id, body.title, body.category, body.periodLabel ?? null, body.summary ?? null, encoded],
      );
      res.status(201).json({ ...rows[0], createdAt: new Date(rows[0].createdAt).toISOString() });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Invalid document" });
    }
  });

  app.delete("/api/documents/:id", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid ID" });
    if (!hasDatabaseConfig) {
      memDocuments.delete(id.data);
      return res.json({ ok: true });
    }
    await pool.query(`DELETE FROM client_documents WHERE id = $1 AND user_id = $2`, [id.data, userId]);
    res.json({ ok: true });
  });

  app.get("/api/admin/users/:id/wealth-profile", requireAdmin, async (req, res) => {
    const userId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!userId.success) return res.status(400).json({ message: "Invalid user ID" });
    if (!hasDatabaseConfig) {
      return res.json({
        beneficiaries: Array.from(memBeneficiaries.values()).filter((b) => b.userId === userId.data),
        authorizedViewers: Array.from(memAuthorizedViewers.values()).filter((v) => v.userId === userId.data),
        documents: Array.from(memDocuments.values()).filter((d) => d.userId === userId.data),
      });
    }
    const [bRes, vRes, dRes] = await Promise.all([
      pool.query(`SELECT id, account_id AS "accountId", full_name AS "fullName", relationship, designation, allocation_percent::int AS "allocationPercent", date_of_birth AS "dateOfBirth", email, verification_status AS "verificationStatus", created_at AS "createdAt" FROM client_beneficiaries WHERE user_id = $1 ORDER BY created_at DESC`, [userId.data]),
      pool.query(`SELECT id, full_name AS "fullName", email, relationship, access_scope AS "accessScope", status, created_at AS "createdAt" FROM client_authorized_viewers WHERE user_id = $1 ORDER BY created_at DESC`, [userId.data]),
      pool.query(`SELECT id, title, category, period_label AS "periodLabel", summary, uploaded_by_staff_name AS "uploadedByStaffName", created_at AS "createdAt" FROM client_documents WHERE user_id = $1 ORDER BY created_at DESC`, [userId.data]),
    ]);
    res.json({
      beneficiaries: bRes.rows,
      authorizedViewers: vRes.rows,
      documents: dRes.rows,
    });
  });

  app.post("/api/admin/documents", requireAdmin, async (req, res) => {
    const body = z.object({
      userId: z.coerce.number().int().positive(),
      title: z.string().trim().min(2).max(160),
      category: z.enum(["statement", "tax_letter", "wire_receipt", "advisory", "compliance"]),
      periodLabel: z.string().trim().max(40).nullable().optional(),
      summary: z.string().trim().max(500).nullable().optional(),
      documentPayload: z.record(z.unknown()).optional().default({}),
    }).parse(req.body || {});
    const staff = staffActorLabel(req);
    if (!hasDatabaseConfig) {
      const rec: ClientDocumentRecord = {
        id: memDocNextId++,
        userId: body.userId,
        accountId: null,
        title: body.title,
        category: body.category,
        periodLabel: body.periodLabel ?? null,
        summary: body.summary ?? null,
        documentPayload: body.documentPayload,
        uploadedByStaffName: staff,
        createdAt: new Date().toISOString(),
      };
      memDocuments.set(rec.id, rec);
      return res.status(201).json(rec);
    }
    const { rows } = await pool.query(
      `INSERT INTO client_documents (user_id, title, category, period_label, summary, document_payload_json, uploaded_by_staff_name)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       RETURNING id, user_id AS "userId", account_id AS "accountId", title, category, period_label AS "periodLabel",
                 summary, document_payload_json AS "documentPayload", uploaded_by_staff_name AS "uploadedByStaffName",
                 created_at AS "createdAt"`,
      [body.userId, body.title, body.category, body.periodLabel ?? null, body.summary ?? null, JSON.stringify(body.documentPayload), staff],
    );
    res.status(201).json({ ...rows[0], createdAt: new Date(rows[0].createdAt).toISOString() });
  });

  app.delete("/api/admin/documents/:id", requireAdmin, async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid ID" });
    if (!hasDatabaseConfig) {
      memDocuments.delete(id.data);
      return res.json({ ok: true });
    }
    await pool.query(`DELETE FROM client_documents WHERE id = $1`, [id.data]);
    res.json({ ok: true });
  });

  // ── 8. Branded Statements Data & Tax Summary & Paper Fulfillment Queue ──────
  app.get("/api/statements/monthly-data", requireAuth, async (req, res) => {
    const user = req.user as User;
    const controls = await getEffectiveClientControls(pool, user.id);
    if (!controls.effective.canExportStatements) {
      return res.status(403).json({ message: "Statement downloads are disabled for your profile." });
    }
    const year = z.coerce.number().int().min(2020).max(2100).catch(new Date().getUTCFullYear()).parse(req.query.year);
    const month = z.coerce.number().int().min(1).max(12).catch(new Date().getUTCMonth() + 1).parse(req.query.month);
    const accountIdFilter = req.query.accountId ? z.coerce.number().int().positive().catch(0).parse(req.query.accountId) : 0;

    if (!hasDatabaseConfig) {
      return res.json({
        clientName: user.name,
        periodLabel: `${year}-${String(month).padStart(2, "0")}`,
        accounts: [],
        transactions: [],
        fixedTerms: [],
        totalBalance: "0.00",
        displayCurrency: clientBalanceCurrency(user),
      });
    }

    const userAccounts = (await storage.getAccounts(user.id)).filter(
      (a: any) => !a.isHiddenFromClient && (!accountIdFilter || a.id === accountIdFilter),
    );
    const startDt = new Date(Date.UTC(year, month - 1, 1));
    const endDt = new Date(Date.UTC(year, month, 1));
    const accountIds = userAccounts.map((a) => a.id);
    const { rows: txnRows } = accountIds.length
      ? await pool.query(
          `SELECT id, from_account_id AS "fromAccountId", to_account_id AS "toAccountId",
                  amount::text, description, transaction_type AS "transactionType", status, created_at AS "createdAt"
           FROM transactions
           WHERE (from_account_id = ANY($1::int[]) OR to_account_id = ANY($1::int[]))
             AND created_at >= $2 AND created_at < $3
           ORDER BY created_at ASC`,
          [accountIds, startDt, endDt],
        )
      : { rows: [] as any[] };
    const { rows: ftRows } = await pool.query(
      `SELECT id, product_name AS "productName", currency, principal_amount::text AS "principalAmount",
              apy_percent::text AS "apyPercent", status, start_date AS "startDate", maturity_date AS "maturityDate"
       FROM fixed_term_positions WHERE user_id = $1 ORDER BY created_at DESC`,
      [user.id],
    );
    const totalBalance = userAccounts.reduce((s, a) => s + Number(a.balance || 0), 0).toFixed(2);
    // Explicitly omit user.clientRef from statement payload
    res.json({
      clientName: user.name,
      clientEmail: user.email,
      periodLabel: `${year}-${String(month).padStart(2, "0")}`,
      displayCurrency: clientBalanceCurrency(user),
      totalBalance,
      accounts: userAccounts.map((a) => ({
        id: a.id,
        accountNumber: a.accountNumber,
        label: accountLabel(a),
        currency: accountCurrency(a, user),
        balance: String(a.balance || "0.00"),
      })),
      transactions: txnRows.map((t: any) => ({
        ...t,
        createdAt: new Date(t.createdAt).toISOString(),
      })),
      fixedTerms: ftRows.map((f: any) => ({
        ...f,
        startDate: new Date(f.startDate).toISOString(),
        maturityDate: new Date(f.maturityDate).toISOString(),
      })),
    });
  });

  app.get("/api/statements/tax-summary", requireAuth, async (req, res) => {
    const user = req.user as User;
    const controls = await getEffectiveClientControls(pool, user.id);
    if (!controls.effective.canExportStatements) {
      return res.status(403).json({ message: "Tax summary exports are disabled for your profile." });
    }
    const year = z.coerce.number().int().min(2020).max(2100).catch(new Date().getUTCFullYear()).parse(req.query.year);
    if (!hasDatabaseConfig) {
      return res.json({
        clientName: user.name,
        taxYear: year,
        displayCurrency: clientBalanceCurrency(user),
        realizedCapitalGains: "0.00",
        dividendIncome: "0.00",
        fixedTermInterestIncome: "0.00",
        advisoryAndMaintenanceFeesPaid: "0.00",
      });
    }
    const startDt = new Date(Date.UTC(year, 0, 1));
    const endDt = new Date(Date.UTC(year + 1, 0, 1));
    const userAccounts = await storage.getAccounts(user.id);
    const accIds = userAccounts.map((a) => a.id);

    const { rows: lots } = await pool.query(`SELECT realized_events_json FROM investment_tax_lots WHERE user_id = $1`, [user.id]);
    let realizedCapitalGains = 0;
    for (const l of lots) {
      if (Array.isArray(l.realized_events_json)) {
        for (const ev of l.realized_events_json) {
          const dt = new Date(ev.soldAt || 0);
          if (dt >= startDt && dt < endDt) realizedCapitalGains += Number(ev.realizedPnl || 0);
        }
      }
    }
    const { rows: txns } = accIds.length
      ? await pool.query(
          `SELECT transaction_type, description, amount::text FROM transactions
           WHERE status = 'completed' AND created_at >= $2 AND created_at < $3
             AND (from_account_id = ANY($1::int[]) OR to_account_id = ANY($1::int[]))`,
          [accIds, startDt, endDt],
        )
      : { rows: [] as any[] };
    let dividendIncome = 0;
    let fixedTermInterestIncome = 0;
    let feesPaid = 0;
    for (const t of txns) {
      const desc = String(t.description || "");
      const amt = Number(t.amount || 0);
      if (t.transaction_type === "fee") feesPaid += amt;
      else if (/dividend/i.test(desc)) dividendIncome += amt;
      else if (/fixed-term.*interest/i.test(desc)) fixedTermInterestIncome += amt;
    }

    res.json({
      clientName: user.name,
      clientEmail: user.email,
      taxYear: year,
      displayCurrency: clientBalanceCurrency(user),
      realizedCapitalGains: realizedCapitalGains.toFixed(2),
      dividendIncome: dividendIncome.toFixed(2),
      fixedTermInterestIncome: fixedTermInterestIncome.toFixed(2),
      advisoryAndMaintenanceFeesPaid: feesPaid.toFixed(2),
    });
  });

  app.post("/api/statements/request-paper", requireAuth, async (req, res) => {
    const user = req.user as User;
    const { accountId, periodLabel } = z.object({
      accountId: z.coerce.number().int().positive().nullable().optional(),
      periodLabel: z.string().trim().max(40).optional(),
    }).parse(req.body || {});
    const queued = await queuePaperStatementForUser(pool, user.id, accountId ?? null, periodLabel);
    res.status(201).json({ ok: true, request: queued });
  });

  app.get("/api/admin/paper-statements", requireAdmin, async (_req, res) => {
    if (!hasDatabaseConfig) return res.json(Array.from(memPaperQueue.values()));
    const { rows } = await pool.query(
      `SELECT p.id, p.user_id AS "userId", u.name AS "userName", u.email AS "userEmail", u.client_ref AS "userClientRef",
              p.account_id AS "accountId", p.period_label AS "periodLabel", p.delivery_method AS "deliveryMethod",
              p.status, p.mailing_address_summary AS "mailingAddressSummary",
              p.created_at AS "createdAt", p.fulfilled_at AS "fulfilledAt"
       FROM paper_statement_queue p
       LEFT JOIN users u ON u.id = p.user_id
       ORDER BY CASE WHEN p.status = 'queued' THEN 0 ELSE 1 END, p.created_at DESC`,
    );
    res.json(rows.map((r: any) => ({
      ...r,
      createdAt: new Date(r.createdAt).toISOString(),
      fulfilledAt: r.fulfilledAt ? new Date(r.fulfilledAt).toISOString() : null,
    })));
  });

  app.patch("/api/admin/paper-statements/:id", requireAdmin, async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: "Invalid ID" });
    const { status } = z.object({ status: z.enum(["queued", "generated", "mailed"]) }).parse(req.body || {});
    if (!hasDatabaseConfig) {
      const p = memPaperQueue.get(id.data);
      if (p) {
        p.status = status;
        if (status === "mailed") p.fulfilledAt = new Date().toISOString();
      }
      return res.json({ ok: true });
    }
    await pool.query(
      `UPDATE paper_statement_queue
       SET status = $1, fulfilled_at = CASE WHEN $1 = 'mailed' THEN NOW() ELSE fulfilled_at END
       WHERE id = $2`,
      [status, id.data],
    );
    res.json({ ok: true });
  });

  // ── 9. Dual-Admin Sensitive Action Approvals Queue ──────────────────────────
  app.get("/api/admin/dual-approvals", requireAdmin, async (_req, res) => {
    if (!hasDatabaseConfig) return res.json(Array.from(memDualApprovals.values()));
    const { rows } = await pool.query(
      `SELECT d.id, d.action_kind AS "actionKind", d.target_user_id AS "targetUserId",
              u.name AS "targetUserName", u.client_ref AS "targetClientRef",
              d.summary, d.payload_json AS "payload", d.status,
              d.requested_by_staff_id AS "requestedByStaffId", d.requested_by_staff_name AS "requestedByStaffName",
              d.reviewed_by_staff_id AS "reviewedByStaffId", d.reviewed_by_staff_name AS "reviewedByStaffName",
              d.rejection_reason AS "rejectionReason", d.created_at AS "createdAt", d.reviewed_at AS "reviewedAt"
       FROM admin_dual_approvals d
       LEFT JOIN users u ON u.id = d.target_user_id
       ORDER BY CASE WHEN d.status = 'pending_second_admin' THEN 0 ELSE 1 END, d.created_at DESC`,
    );
    res.json(rows.map((r: any) => ({
      ...r,
      createdAt: new Date(r.createdAt).toISOString(),
      reviewedAt: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : null,
    })));
  });

  app.post("/api/admin/dual-approvals", requireAdmin, async (req, res) => {
    try {
      const body = z.object({
        actionKind: z.enum(["account_freeze", "account_unfreeze", "kyc_decision", "currency_switch", "fixed_term_early_release"]),
        targetUserId: z.coerce.number().int().positive(),
        summary: z.string().trim().min(5).max(300),
        payload: z.record(z.unknown()).default({}),
      }).parse(req.body || {});
      const staffId = req.adminStaff?.id ?? null;
      const staffName = staffActorLabel(req);

      if (!hasDatabaseConfig) {
        const rec: DualApprovalRequestRecord = {
          id: memApprovalNextId++,
          actionKind: body.actionKind,
          targetUserId: body.targetUserId,
          summary: body.summary,
          payload: body.payload,
          status: "pending_second_admin",
          requestedByStaffId: staffId,
          requestedByStaffName: staffName,
          reviewedByStaffId: null,
          reviewedByStaffName: null,
          rejectionReason: null,
          createdAt: new Date().toISOString(),
          reviewedAt: null,
        };
        memDualApprovals.set(rec.id, rec);
        return res.status(201).json(rec);
      }

      const { rows } = await pool.query(
        `INSERT INTO admin_dual_approvals (action_kind, target_user_id, summary, payload_json, requested_by_staff_id, requested_by_staff_name)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)
         RETURNING id, action_kind AS "actionKind", target_user_id AS "targetUserId",
                   summary, payload_json AS "payload", status,
                   requested_by_staff_id AS "requestedByStaffId", requested_by_staff_name AS "requestedByStaffName",
                   reviewed_by_staff_id AS "reviewedByStaffId", reviewed_by_staff_name AS "reviewedByStaffName",
                   rejection_reason AS "rejectionReason", created_at AS "createdAt", reviewed_at AS "reviewedAt"`,
        [body.actionKind, body.targetUserId, body.summary, JSON.stringify(body.payload), staffId, staffName],
      );
      res.status(201).json({ ...rows[0], createdAt: new Date(rows[0].createdAt).toISOString(), reviewedAt: null });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Invalid dual-approval request" });
    }
  });

  app.post(
    "/api/admin/dual-approvals/:id/approve",
    requireAdmin,
    requireAdminRole("super_admin", "compliance_approver"),
    async (req, res) => {
      const id = z.coerce.number().int().positive().safeParse(req.params.id);
      if (!id.success) return res.status(400).json({ message: "Invalid approval ID" });
      const reviewerId = req.adminStaff?.id ?? null;
      const reviewerName = staffActorLabel(req);

      if (!hasDatabaseConfig) {
        const rec = memDualApprovals.get(id.data);
        if (!rec) return res.status(404).json({ message: "Request not found" });
        if (rec.status !== "pending_second_admin") return res.status(409).json({ message: "Request already finalized." });
        if (reviewerId && rec.requestedByStaffId && reviewerId === rec.requestedByStaffId) {
          return res.status(403).json({ message: "Second-admin segregation of duties required: another staff approver must finalize this request." });
        }
        rec.status = "approved";
        rec.reviewedByStaffId = reviewerId;
        rec.reviewedByStaffName = reviewerName;
        rec.reviewedAt = new Date().toISOString();
        return res.json(rec);
      }

      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const { rows: [reqRow] } = await c.query(`SELECT * FROM admin_dual_approvals WHERE id = $1 FOR UPDATE`, [id.data]);
        if (!reqRow) {
          await c.query("ROLLBACK");
          return res.status(404).json({ message: "Dual-approval request not found" });
        }
        if (reqRow.status !== "pending_second_admin") {
          await c.query("ROLLBACK");
          return res.status(409).json({ message: "This dual-approval request has already been processed." });
        }
        if (reviewerId && reqRow.requested_by_staff_id && Number(reviewerId) === Number(reqRow.requested_by_staff_id)) {
          await c.query("ROLLBACK");
          return res.status(403).json({ message: "Maker-checker enforcement: a different administrator must approve this request." });
        }

        const p = (reqRow.payload_json || {}) as Record<string, any>;
        const targetUid = Number(reqRow.target_user_id);
        const kind = reqRow.action_kind as SensitiveActionKind;

        if (kind === "account_freeze") {
          await c.query(
            `UPDATE users SET account_frozen = TRUE, freeze_reason = $2, frozen_at = NOW() WHERE id = $1`,
            [targetUid, String(p.reason || reqRow.summary)],
          );
        } else if (kind === "account_unfreeze") {
          await c.query(
            `UPDATE users SET account_frozen = FALSE, freeze_reason = NULL, frozen_at = NULL WHERE id = $1`,
            [targetUid],
          );
        } else if (kind === "kyc_decision") {
          const nextKyc = String(p.status || "verified");
          await c.query(
            `UPDATE client_kyc_profiles SET status = $2, review_note = $3, updated_at = NOW() WHERE user_id = $1`,
            [targetUid, nextKyc, String(p.reviewNote || reqRow.summary)],
          );
        } else if (kind === "currency_switch") {
          const nextCurr = isBalanceCurrency(p.currency) ? p.currency : "CAD";
          if (p.accountId) {
            await c.query(`UPDATE accounts SET currency = $2 WHERE id = $1 AND user_id = $3`, [Number(p.accountId), nextCurr, targetUid]);
          } else {
            await c.query(`UPDATE users SET display_currency = $2 WHERE id = $1`, [targetUid, nextCurr]);
          }
        }

        await c.query(
          `UPDATE admin_dual_approvals
           SET status = 'approved', reviewed_by_staff_id = $1, reviewed_by_staff_name = $2, reviewed_at = NOW()
           WHERE id = $3`,
          [reviewerId, reviewerName, id.data],
        );
        await recordComplianceAudit({
          req,
          targetUserId: targetUid,
          actorType: "admin",
          actorLabel: reviewerName,
          action: `dual_approval_executed_${kind}`,
          category: "admin_control",
          outcome: "success",
          metadata: { dualApprovalId: id.data, requestedBy: reqRow.requested_by_staff_name, payload: p },
        });
        await c.query("COMMIT");
        res.json({ ok: true, id: id.data, status: "approved" });
      } catch (err: any) {
        await c.query("ROLLBACK").catch(() => {});
        res.status(500).json({ message: err?.message || "Failed to execute dual approval" });
      } finally {
        c.release();
      }
    },
  );

  app.post(
    "/api/admin/dual-approvals/:id/reject",
    requireAdmin,
    requireAdminRole("super_admin", "compliance_approver"),
    async (req, res) => {
      const id = z.coerce.number().int().positive().safeParse(req.params.id);
      if (!id.success) return res.status(400).json({ message: "Invalid approval ID" });
      const { rejectionReason } = z.object({ rejectionReason: z.string().trim().min(3).max(400) }).parse(req.body || {});
      const reviewerId = req.adminStaff?.id ?? null;
      const reviewerName = staffActorLabel(req);
      if (!hasDatabaseConfig) {
        const rec = memDualApprovals.get(id.data);
        if (!rec) return res.status(404).json({ message: "Request not found" });
        rec.status = "rejected";
        rec.rejectionReason = rejectionReason;
        rec.reviewedByStaffId = reviewerId;
        rec.reviewedByStaffName = reviewerName;
        rec.reviewedAt = new Date().toISOString();
        return res.json(rec);
      }
      await pool.query(
        `UPDATE admin_dual_approvals
         SET status = 'rejected', rejection_reason = $1, reviewed_by_staff_id = $2, reviewed_by_staff_name = $3, reviewed_at = NOW()
         WHERE id = $4 AND status = 'pending_second_admin'`,
        [rejectionReason, reviewerId, reviewerName, id.data],
      );
      res.json({ ok: true, id: id.data, status: "rejected" });
    },
  );

  // ── 10. Web Push Subscriptions & Scheduler Job Observability ────────────────
  app.get("/api/push/vapid-public-key", requireAuth, async (_req, res) => {
    const keys = await resolveVapidKeys(pool);
    res.json({ publicKey: keys.publicKey });
  });

  app.post("/api/push/subscribe", requireAuth, async (req, res) => {
    const user = req.user as User;
    const body = z.object({
      endpoint: z.string().url().max(1000),
      keys: z.object({
        p256dh: z.string().min(10).max(500),
        auth: z.string().min(6).max(500),
      }),
    }).parse(req.body || {});
    if (!hasDatabaseConfig) {
      memPushSubs.set(body.endpoint, {
        id: memPushNextId++,
        userId: user.id,
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        createdAt: new Date().toISOString(),
      });
      return res.status(201).json({ ok: true });
    }
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4`,
      [user.id, body.endpoint, body.keys.p256dh, body.keys.auth, String(req.headers["user-agent"] || "").slice(0, 200)],
    );
    res.status(201).json({ ok: true });
  });

  app.delete("/api/push/subscribe", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const { endpoint } = z.object({ endpoint: z.string().optional() }).parse(req.body || {});
    if (!hasDatabaseConfig) {
      for (const [ep, sub] of memPushSubs.entries()) {
        if (sub.userId === userId && (!endpoint || ep === endpoint)) memPushSubs.delete(ep);
      }
      return res.json({ ok: true });
    }
    if (endpoint) {
      await pool.query(`DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [userId, endpoint]);
    } else {
      await pool.query(`DELETE FROM push_subscriptions WHERE user_id = $1`, [userId]);
    }
    res.json({ ok: true });
  });

  app.post("/api/admin/push/test", requireAdmin, async (req, res) => {
    const body = z.object({
      userId: z.coerce.number().int().positive(),
      title: z.string().trim().min(2).max(120).default("Veritas Wealth Security Notice"),
      body: z.string().trim().min(2).max(300).default("Web Push channel test from Veritas Wealth Administration."),
    }).parse(req.body || {});
    const result = await sendWebPushToUser(pool, body.userId, {
      title: body.title,
      body: body.body,
      category: "security",
      url: "/settings",
    });
    res.json({ ok: true, ...result });
  });

  app.get("/api/admin/jobs/runs", requireAdmin, async (_req, res) => {
    if (!hasDatabaseConfig) return res.json(memJobRuns.slice(0, 100));
    const { rows } = await pool.query(
      `SELECT id, job_name AS "jobName", trigger_source AS "triggerSource", status,
              items_processed AS "itemsProcessed", summary, error_message AS "errorMessage",
              started_at AS "startedAt", finished_at AS "finishedAt"
       FROM scheduler_job_runs ORDER BY started_at DESC LIMIT 100`,
    );
    res.json(rows.map((r: any) => ({
      ...r,
      startedAt: new Date(r.startedAt).toISOString(),
      finishedAt: new Date(r.finishedAt).toISOString(),
    })));
  });

  app.post("/api/admin/jobs/:jobName/run", requireAdmin, async (req, res) => {
    const jobName = z.enum(["standing_orders", "limit_orders", "fixed_term_lifecycle"]).safeParse(req.params.jobName);
    if (!jobName.success) return res.status(400).json({ message: "Unsupported job name" });
    const run = await executeSchedulerJob(pool, jobName.data, "manual_admin");
    res.json(run);
  });

  // Periodic background scheduler for standing orders & limit/stop orders
  if (hasDatabaseConfig && process.env.NODE_ENV !== "test") {
    const runJobs = () => {
      void executeSchedulerJob(pool, "standing_orders", "scheduler").catch(() => {});
      void executeSchedulerJob(pool, "limit_orders", "scheduler").catch(() => {});
    };
    const t0 = setTimeout(runJobs, 45_000);
    t0.unref?.();
    const interval = setInterval(runJobs, 5 * 60 * 1000);
    interval.unref?.();
  }
}

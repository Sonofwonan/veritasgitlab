import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import {
  DEFAULT_EARLY_RELEASE_POLICY,
  DEFAULT_FIXED_TERM_PRODUCTS,
  EARLY_RELEASE_NOTIFICATION_CHANNELS,
  FIXED_TERM_CATEGORIES,
  FIXED_TERM_COMPOUNDING_MODES,
  FIXED_TERM_CURRENCY_OPTIONS,
  FIXED_TERM_POSITION_STATUSES,
  MAX_FIXED_TERM_MONTHS,
  MIN_FIXED_TERM_MONTHS,
  addMonthsUtc,
  calculateHoldingEarlyExitPenalty,
  calculateMaturityValue,
  calculatePositionAccrualAndEarlyExit,
  earlyReleasePolicySchema,
  fixedTermProductInputSchema,
  formatTermDurationLabel,
  type EarlyReleasePolicySettings,
  type FixedTermCategory,
  type FixedTermCompounding,
  type FixedTermPosition,
  type FixedTermPositionStatus,
  type FixedTermProduct,
} from "@shared/fixed-terms";
import { accountCurrency, formatBalance } from "@shared/balance-currency";
import { accountLabel } from "@shared/account-display";
import { validatePositiveAmount } from "@shared/banking-validation";
import { centsToMoney, moneyToCents } from "@shared/fees";
import type { User } from "@shared/schema";
import { hasDatabaseConfig } from "./db";
import { getEffectiveClientControls, getPlatformSettings, updatePlatformSettings } from "./admin-controls";
import { recordTransactionAudit } from "./admin-ledger";
import { dispatchNotificationToClient } from "./notifications";
import { fetchLiveFxRate } from "./market/live-market";
import { isInvestmentFixedTermLocked } from "./storage";
import { audit, rateLimit, recordComplianceAudit } from "./security/store";

// ── In-memory fallback stores (used when DATABASE_URL is absent / test sandbox) ──
const memoryProducts = new Map<number, FixedTermProduct>();
let memoryProductNextId = 1;
const memoryPositions = new Map<number, FixedTermPosition>();
let memoryPositionNextId = 1;

// Optional in-memory account/user hooks for isolated tests without DATABASE_URL
export type InMemoryFixedTermContext = {
  users: Map<number, any>;
  accounts: Map<number, any>;
  transactions: Map<number, any>;
  investments?: Map<number, any>;
  nextTransactionId: () => number;
};

let memoryContext: InMemoryFixedTermContext | null = null;

export function setInMemoryFixedTermContext(ctx: InMemoryFixedTermContext | null) {
  memoryContext = ctx;
}

export function resetInMemoryFixedTerms() {
  memoryProducts.clear();
  memoryPositions.clear();
  memoryProductNextId = 1;
  memoryPositionNextId = 1;
  seedMemoryFixedTermProducts();
}

function seedMemoryFixedTermProducts() {
  if (memoryProducts.size > 0) return;
  const nowIso = new Date().toISOString();
  for (const item of DEFAULT_FIXED_TERM_PRODUCTS) {
    const id = memoryProductNextId++;
    memoryProducts.set(id, {
      ...item,
      id,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
}

seedMemoryFixedTermProducts();

function staffLabel(req: any): string {
  if (req?.adminStaff) {
    return `${req.adminStaff.displayName} (@${req.adminStaff.username})`;
  }
  return "Configured Administrator";
}

function slugifyProductName(name: string, termMonths: number): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return `${base || `term-${termMonths}m`}-${Date.now().toString(36).slice(-4)}`;
}

function mapProductRow(r: any): FixedTermProduct {
  return {
    id: Number(r.id),
    slug: String(r.slug),
    name: String(r.name),
    category: (FIXED_TERM_CATEGORIES.includes(r.category) ? r.category : "term_deposit") as FixedTermCategory,
    termMonths: Number(r.term_months ?? r.termMonths),
    apyPercent: String(r.apy_percent ?? r.apyPercent),
    compounding: (FIXED_TERM_COMPOUNDING_MODES.includes(r.compounding) ? r.compounding : "annual") as FixedTermCompounding,
    payoutFrequency: (r.payout_frequency ?? r.payoutFrequency ?? "at_maturity") as any,
    currency: (FIXED_TERM_CURRENCY_OPTIONS.includes(r.currency) ? r.currency : "MULTI") as any,
    minAmount: String(r.min_amount ?? r.minAmount ?? "1000.00"),
    maxAmount: r.max_amount != null ? String(r.max_amount) : r.maxAmount != null ? String(r.maxAmount) : null,
    earlyWithdrawalAllowed: Boolean(r.early_withdrawal_allowed ?? r.earlyWithdrawalAllowed),
    earlyPenaltyPercent: String(r.early_penalty_percent ?? r.earlyPenaltyPercent ?? "2.50"),
    autoRenewAllowed: Boolean(r.auto_renew_allowed ?? r.autoRenewAllowed ?? true),
    riskRating: (r.risk_rating ?? r.riskRating ?? "Low") as any,
    summary: String(r.summary ?? ""),
    agreementText: String(r.agreement_text ?? r.agreementText ?? ""),
    isActive: Boolean(r.is_active ?? r.isActive ?? true),
    sortOrder: Number(r.sort_order ?? r.sortOrder ?? 100),
    createdAt: new Date(r.created_at ?? r.createdAt ?? Date.now()).toISOString(),
    updatedAt: new Date(r.updated_at ?? r.updatedAt ?? Date.now()).toISOString(),
  };
}

function enrichPosition(raw: any, options?: { forfeitAccruedYield?: boolean }): FixedTermPosition {
  const startDate = new Date(raw.start_date ?? raw.startDate ?? Date.now()).toISOString();
  const maturityDate = new Date(raw.maturity_date ?? raw.maturityDate ?? Date.now()).toISOString();
  const compounding = (
    FIXED_TERM_COMPOUNDING_MODES.includes(raw.compounding) ? raw.compounding : "annual"
  ) as FixedTermCompounding;
  const status = (
    FIXED_TERM_POSITION_STATUSES.includes(raw.status) ? raw.status : "active"
  ) as FixedTermPositionStatus;
  const principalAmount = String(raw.principal_amount ?? raw.principalAmount ?? "0.00");
  const apyPercent = String(raw.apy_percent ?? raw.apyPercent ?? "0.00");
  const termMonths = Number(raw.term_months ?? raw.termMonths ?? 12);
  const payoutOverride =
    raw.payout_override != null
      ? String(raw.payout_override)
      : raw.payoutOverride != null
        ? String(raw.payoutOverride)
        : null;
  const earlyPenaltyPercent = String(raw.early_penalty_percent ?? raw.earlyPenaltyPercent ?? "2.50");

  const metrics = calculatePositionAccrualAndEarlyExit(
    {
      principalAmount,
      apyPercent,
      termMonths,
      compounding,
      payoutOverride,
      earlyPenaltyPercent,
      startDate,
      maturityDate,
      status,
    },
    new Date(),
    { forfeitAccruedYield: options?.forfeitAccruedYield },
  );

  const accLabel = raw.account_label ?? raw.accountLabel ?? (raw.account_type ? accountLabel({ accountType: raw.account_type, displayName: raw.account_display_name }) : null);

  return {
    id: Number(raw.id),
    userId: Number(raw.user_id ?? raw.userId),
    accountId: raw.account_id != null ? Number(raw.account_id) : raw.accountId != null ? Number(raw.accountId) : null,
    productId: raw.product_id != null ? Number(raw.product_id) : raw.productId != null ? Number(raw.productId) : null,
    productName: String(raw.product_name ?? raw.productName ?? "Fixed-Term Position"),
    category: (FIXED_TERM_CATEGORIES.includes(raw.category) ? raw.category : "term_deposit") as FixedTermCategory,
    currency: String(raw.currency ?? "CAD"),
    principalAmount,
    apyPercent,
    termMonths,
    compounding,
    payoutFrequency: (raw.payout_frequency ?? raw.payoutFrequency ?? "at_maturity") as any,
    lastInterestPayoutAt:
      raw.last_interest_payout_at || raw.lastInterestPayoutAt
        ? new Date(raw.last_interest_payout_at ?? raw.lastInterestPayoutAt).toISOString()
        : null,
    lastPayoutAmount:
      raw.last_payout_amount != null
        ? String(raw.last_payout_amount)
        : raw.lastPayoutAmount != null
          ? String(raw.lastPayoutAmount)
          : null,
    payoutOverride,
    earlyWithdrawalAllowed: Boolean(raw.early_withdrawal_allowed ?? raw.earlyWithdrawalAllowed),
    earlyPenaltyPercent,
    autoRenew: Boolean(raw.auto_renew ?? raw.autoRenew),
    lockedByAdmin: Boolean(raw.locked_by_admin ?? raw.lockedByAdmin),
    status,
    startDate,
    maturityDate,
    redeemedAt: raw.redeemed_at || raw.redeemedAt ? new Date(raw.redeemed_at ?? raw.redeemedAt).toISOString() : null,
    redeemedAmount:
      raw.redeemed_amount != null
        ? String(raw.redeemed_amount)
        : raw.redeemedAmount != null
          ? String(raw.redeemedAmount)
          : null,
    sourceTransactionId:
      raw.source_transaction_id != null
        ? Number(raw.source_transaction_id)
        : raw.sourceTransactionId != null
          ? Number(raw.sourceTransactionId)
          : null,
    payoutTransactionId:
      raw.payout_transaction_id != null
        ? Number(raw.payout_transaction_id)
        : raw.payoutTransactionId != null
          ? Number(raw.payoutTransactionId)
          : null,
    agreementAcceptedAt:
      raw.agreement_accepted_at || raw.agreementAcceptedAt
        ? new Date(raw.agreement_accepted_at ?? raw.agreementAcceptedAt).toISOString()
        : null,
    agreementSnapshot: raw.agreement_snapshot ?? raw.agreementSnapshot ?? null,
    earlyExitReason: raw.early_exit_reason ?? raw.earlyExitReason ?? null,
    earlyExitRequestedAt:
      raw.early_exit_requested_at || raw.earlyExitRequestedAt
        ? new Date(raw.early_exit_requested_at ?? raw.earlyExitRequestedAt).toISOString()
        : null,
    adminNotes: raw.admin_notes ?? raw.adminNotes ?? null,
    createdByStaffName: raw.created_by_staff_name ?? raw.createdByStaffName ?? null,
    updatedByStaffName: raw.updated_by_staff_name ?? raw.updatedByStaffName ?? null,
    createdAt: new Date(raw.created_at ?? raw.createdAt ?? Date.now()).toISOString(),
    updatedAt: new Date(raw.updated_at ?? raw.updatedAt ?? Date.now()).toISOString(),
    userName: raw.user_name ?? raw.userName ?? undefined,
    userEmail: raw.user_email ?? raw.userEmail ?? undefined,
    userClientRef: raw.user_client_ref ?? raw.userClientRef ?? undefined,
    accountLabel: accLabel ?? undefined,
    accountNumber: raw.account_number ?? raw.accountNumber ?? undefined,
    ...metrics,
  };
}

export async function ensureFixedTermTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) {
    seedMemoryFixedTermProducts();
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fixed_term_products (
      id SERIAL PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'term_deposit',
      term_months INTEGER NOT NULL,
      apy_percent NUMERIC NOT NULL,
      compounding TEXT NOT NULL DEFAULT 'annual',
      payout_frequency TEXT NOT NULL DEFAULT 'at_maturity',
      currency TEXT NOT NULL DEFAULT 'MULTI',
      min_amount NUMERIC NOT NULL DEFAULT 1000,
      max_amount NUMERIC,
      early_withdrawal_allowed BOOLEAN NOT NULL DEFAULT FALSE,
      early_penalty_percent NUMERIC NOT NULL DEFAULT 2.50,
      auto_renew_allowed BOOLEAN NOT NULL DEFAULT TRUE,
      risk_rating TEXT NOT NULL DEFAULT 'Low',
      summary TEXT NOT NULL,
      agreement_text TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order INTEGER NOT NULL DEFAULT 100,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS fixed_term_positions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      product_id INTEGER REFERENCES fixed_term_products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'term_deposit',
      currency TEXT NOT NULL DEFAULT 'CAD',
      principal_amount NUMERIC NOT NULL,
      apy_percent NUMERIC NOT NULL,
      term_months INTEGER NOT NULL,
      compounding TEXT NOT NULL DEFAULT 'annual',
      payout_override NUMERIC,
      early_withdrawal_allowed BOOLEAN NOT NULL DEFAULT FALSE,
      early_penalty_percent NUMERIC NOT NULL DEFAULT 2.50,
      auto_renew BOOLEAN NOT NULL DEFAULT FALSE,
      locked_by_admin BOOLEAN NOT NULL DEFAULT FALSE,
      status TEXT NOT NULL DEFAULT 'active',
      start_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      maturity_date TIMESTAMPTZ NOT NULL,
      redeemed_at TIMESTAMPTZ,
      redeemed_amount NUMERIC,
      source_transaction_id INTEGER,
      payout_transaction_id INTEGER,
      agreement_accepted_at TIMESTAMPTZ,
      agreement_snapshot TEXT,
      early_exit_reason TEXT,
      early_exit_requested_at TIMESTAMPTZ,
      admin_notes TEXT,
      created_by_staff_name TEXT,
      updated_by_staff_name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE fixed_term_positions ADD COLUMN IF NOT EXISTS payout_frequency TEXT NOT NULL DEFAULT 'at_maturity';
    ALTER TABLE fixed_term_positions ADD COLUMN IF NOT EXISTS last_interest_payout_at TIMESTAMPTZ;
    ALTER TABLE fixed_term_positions ADD COLUMN IF NOT EXISTS last_payout_amount NUMERIC;
    CREATE INDEX IF NOT EXISTS fixed_term_positions_user_idx ON fixed_term_positions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS fixed_term_positions_status_idx ON fixed_term_positions(status, maturity_date);

    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_product_id INTEGER;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_label TEXT;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_months INTEGER;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_apy NUMERIC;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_start_date TIMESTAMPTZ;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_maturity_date TIMESTAMPTZ;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_locked BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_admin_notes TEXT;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS fixed_term_agreed_at TIMESTAMPTZ;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_status TEXT NOT NULL DEFAULT 'none';
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_reason TEXT;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_requested_at TIMESTAMPTZ;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_reviewed_at TIMESTAMPTZ;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_reviewed_by TEXT;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_decision_reason TEXT;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_withdrawal_allowed BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_penalty_percent NUMERIC NOT NULL DEFAULT 2.50;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_penalty_waived BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_penalty_amount NUMERIC;
    ALTER TABLE investments ADD COLUMN IF NOT EXISTS early_release_penalty_currency TEXT;
  `);

  const { rows: countRows } = await pool.query(`SELECT COUNT(*)::int AS count FROM fixed_term_products`);
  if ((countRows[0]?.count ?? 0) === 0) {
    for (const item of DEFAULT_FIXED_TERM_PRODUCTS) {
      await pool.query(
        `INSERT INTO fixed_term_products (
          slug, name, category, term_months, apy_percent, compounding, payout_frequency,
          currency, min_amount, max_amount, early_withdrawal_allowed, early_penalty_percent,
          auto_renew_allowed, risk_rating, summary, agreement_text, is_active, sort_order
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (slug) DO NOTHING`,
        [
          item.slug,
          item.name,
          item.category,
          item.termMonths,
          item.apyPercent,
          item.compounding,
          item.payoutFrequency,
          item.currency,
          item.minAmount,
          item.maxAmount,
          item.earlyWithdrawalAllowed,
          item.earlyPenaltyPercent,
          item.autoRenewAllowed,
          item.riskRating,
          item.summary,
          item.agreementText,
          item.isActive,
          item.sortOrder,
        ],
      );
    }
  }
}

export async function listFixedTermProducts(
  pool: Pool,
  options: { includeInactive?: boolean } = {},
): Promise<FixedTermProduct[]> {
  if (!hasDatabaseConfig) {
    seedMemoryFixedTermProducts();
    return Array.from(memoryProducts.values())
      .filter((p) => options.includeInactive || p.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.termMonths - b.termMonths || a.id - b.id);
  }
  const where = options.includeInactive ? "" : "WHERE is_active = TRUE";
  const { rows } = await pool.query(
    `SELECT * FROM fixed_term_products ${where} ORDER BY sort_order ASC, term_months ASC, id ASC`,
  );
  return rows.map(mapProductRow);
}

export async function getFixedTermProductById(
  pool: Pool,
  productId: number,
): Promise<FixedTermProduct | null> {
  if (!hasDatabaseConfig) {
    seedMemoryFixedTermProducts();
    return memoryProducts.get(productId) ?? null;
  }
  const { rows } = await pool.query(`SELECT * FROM fixed_term_products WHERE id = $1`, [productId]);
  return rows[0] ? mapProductRow(rows[0]) : null;
}

export async function listClientFixedTermPositions(pool: Pool, userId: number): Promise<FixedTermPosition[]> {
  const settings = await getPlatformSettings(pool).catch(() => null);
  const forfeitAccruedYield = Boolean(settings?.earlyReleasePolicy?.forfeitAccruedYieldOnEarlyExit);
  if (!hasDatabaseConfig) {
    return Array.from(memoryPositions.values())
      .filter((p) => p.userId === userId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((p) => enrichPosition(p, { forfeitAccruedYield }));
  }
  const { rows } = await pool.query(
    `SELECT fp.*,
            a.account_type,
            a.display_name AS account_display_name,
            a.account_number
     FROM fixed_term_positions fp
     LEFT JOIN accounts a ON a.id = fp.account_id
     WHERE fp.user_id = $1
     ORDER BY fp.created_at DESC, fp.id DESC`,
    [userId],
  );
  return rows.map((r) => enrichPosition(r, { forfeitAccruedYield }));
}

export async function listAllFixedTermPositions(
  pool: Pool,
  filters: { userId?: number; status?: string } = {},
): Promise<FixedTermPosition[]> {
  const settings = await getPlatformSettings(pool).catch(() => null);
  const forfeitAccruedYield = Boolean(settings?.earlyReleasePolicy?.forfeitAccruedYieldOnEarlyExit);
  if (!hasDatabaseConfig) {
    return Array.from(memoryPositions.values())
      .filter((p) => {
        if (filters.userId && p.userId !== filters.userId) return false;
        if (filters.status && filters.status !== "all" && p.status !== filters.status) return false;
        return true;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((p) => enrichPosition(p, { forfeitAccruedYield }));
  }
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.userId) {
    params.push(filters.userId);
    clauses.push(`fp.user_id = $${params.length}`);
  }
  if (filters.status && filters.status !== "all") {
    params.push(filters.status);
    clauses.push(`fp.status = $${params.length}`);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const { rows } = await pool.query(
    `SELECT fp.*,
            u.name AS user_name,
            u.email AS user_email,
            u.client_ref AS user_client_ref,
            a.account_type,
            a.display_name AS account_display_name,
            a.account_number
     FROM fixed_term_positions fp
     LEFT JOIN users u ON u.id = fp.user_id
     LEFT JOIN accounts a ON a.id = fp.account_id
     ${where}
     ORDER BY CASE WHEN fp.status = 'early_exit_requested' THEN 0 ELSE 1 END, fp.created_at DESC, fp.id DESC`,
    params,
  );
  return rows.map((r) => enrichPosition(r, { forfeitAccruedYield }));
}

const subscribeInputSchema = z.object({
  productId: z.coerce.number().int().positive(),
  accountId: z.coerce.number().int().positive(),
  amount: z.union([z.string(), z.number()]),
  autoRenew: z.boolean().optional().default(false),
  agreedToTerms: z.literal(true, {
    errorMap: () => ({ message: "You must review and accept the Fixed-Term Investment Agreement before locking funds." }),
  }),
});

export async function subscribeClientFixedTerm(
  pool: Pool,
  user: User,
  input: z.infer<typeof subscribeInputSchema>,
): Promise<FixedTermPosition> {
  const amtCheck = validatePositiveAmount(String(input.amount), { label: "Lock-up amount" });
  if (!amtCheck.valid) {
    throw Object.assign(new Error(amtCheck.message), { status: 400 });
  }
  const principalCents = moneyToCents(amtCheck.canonical);
  if (principalCents <= 0n) {
    throw Object.assign(new Error("Amount must be greater than zero."), { status: 400 });
  }

  if (!hasDatabaseConfig) {
    seedMemoryFixedTermProducts();
    const product = memoryProducts.get(input.productId);
    if (!product || !product.isActive) {
      throw Object.assign(new Error("Selected fixed-term offering is unavailable."), { status: 404 });
    }
    const minCents = moneyToCents(product.minAmount);
    if (principalCents < minCents) {
      throw Object.assign(new Error(`Minimum commitment for ${product.name} is ${product.minAmount}.`), { status: 400 });
    }
    if (product.maxAmount && principalCents > moneyToCents(product.maxAmount)) {
      throw Object.assign(new Error(`Maximum commitment for ${product.name} is ${product.maxAmount}.`), { status: 400 });
    }
    const account = memoryContext?.accounts.get(input.accountId);
    if (!account || account.userId !== user.id) {
      throw Object.assign(new Error("Selected funding account not found."), { status: 404 });
    }
    if (account.isFrozen || account.blockOutgoingTransfers || account.blockTrading) {
      throw Object.assign(new Error("Selected account is restricted from locking funds."), { status: 403 });
    }
    const accCurrency = accountCurrency(account, user);
    if (product.currency !== "MULTI" && product.currency !== accCurrency) {
      throw Object.assign(new Error(`This product requires a ${product.currency} account (selected account is ${accCurrency}).`), { status: 400 });
    }
    const balCents = moneyToCents(String(account.balance ?? "0"));
    if (balCents < principalCents) {
      throw Object.assign(new Error("Insufficient available cash balance in the selected account."), { status: 400 });
    }
    account.balance = centsToMoney(balCents - principalCents);
    const txnId = memoryContext ? memoryContext.nextTransactionId() : memoryPositionNextId + 5000;
    if (memoryContext) {
      memoryContext.transactions.set(txnId, {
        id: txnId,
        fromAccountId: account.id,
        toAccountId: null,
        amount: amtCheck.canonical,
        transactionType: "buy",
        status: "completed",
        description: `Fixed-Term Lock · ${product.name} (${formatTermDurationLabel(product.termMonths)})`,
        createdAt: new Date(),
      });
    }
    const now = new Date();
    const maturityDate = addMonthsUtc(now, product.termMonths);
    const id = memoryPositionNextId++;
    const pos: FixedTermPosition = enrichPosition({
      id,
      userId: user.id,
      accountId: account.id,
      productId: product.id,
      productName: product.name,
      category: product.category,
      currency: accCurrency,
      principalAmount: amtCheck.canonical,
      apyPercent: product.apyPercent,
      termMonths: product.termMonths,
      compounding: product.compounding,
      payoutOverride: null,
      earlyWithdrawalAllowed: product.earlyWithdrawalAllowed,
      earlyPenaltyPercent: product.earlyPenaltyPercent,
      autoRenew: product.autoRenewAllowed ? Boolean(input.autoRenew) : false,
      lockedByAdmin: false,
      status: "active",
      startDate: now.toISOString(),
      maturityDate: maturityDate.toISOString(),
      redeemedAt: null,
      redeemedAmount: null,
      sourceTransactionId: txnId,
      payoutTransactionId: null,
      agreementAcceptedAt: now.toISOString(),
      agreementSnapshot: product.agreementText,
      earlyExitReason: null,
      earlyExitRequestedAt: null,
      adminNotes: null,
      createdByStaffName: null,
      updatedByStaffName: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      accountLabel: accountLabel(account),
      accountNumber: account.accountNumber ?? null,
    });
    memoryPositions.set(id, pos);
    return pos;
  }

  const c = await pool.connect();
  let createdId = 0;
  let txnId = 0;
  let lockedCurrency = "CAD";
  let accDisplayLabel = "";
  let selectedProductName = "";
  let selectedTermMonths = 7;
  let formattedLockAmount = amtCheck.canonical;

  try {
    await c.query("BEGIN");
    const { rows: prodRows } = await c.query(
      `SELECT * FROM fixed_term_products WHERE id = $1 FOR SHARE`,
      [input.productId],
    );
    if (prodRows.length === 0 || !prodRows[0].is_active) {
      throw Object.assign(new Error("Selected fixed-term offering is currently unavailable."), { status: 404 });
    }
    const product = mapProductRow(prodRows[0]);
    selectedProductName = product.name;
    selectedTermMonths = product.termMonths;

    const minCents = moneyToCents(product.minAmount);
    if (principalCents < minCents) {
      throw Object.assign(new Error(`Minimum commitment for ${product.name} is ${product.minAmount}.`), { status: 400 });
    }
    if (product.maxAmount && principalCents > moneyToCents(product.maxAmount)) {
      throw Object.assign(new Error(`Maximum commitment for ${product.name} is ${product.maxAmount}.`), { status: 400 });
    }

    const { rows: accRows } = await c.query(
      `SELECT * FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [input.accountId, user.id],
    );
    if (accRows.length === 0) {
      throw Object.assign(new Error("Selected funding account not found."), { status: 404 });
    }
    const acc = accRows[0];
    if (acc.is_frozen || acc.block_outgoing_transfers || acc.block_trading) {
      throw Object.assign(new Error("Selected account is currently restricted from committing funds to fixed terms."), { status: 403 });
    }
    lockedCurrency = accountCurrency({ currency: acc.currency }, user);
    if (product.currency !== "MULTI" && product.currency !== lockedCurrency) {
      throw Object.assign(
        new Error(`This fixed-term offering requires a ${product.currency} account (selected account is ${lockedCurrency}).`),
        { status: 400 },
      );
    }

    const balCents = moneyToCents(String(acc.balance ?? "0"));
    if (balCents < principalCents) {
      throw Object.assign(new Error("Insufficient available cash balance in the selected account."), { status: 400 });
    }

    accDisplayLabel = accountLabel({ accountType: acc.account_type, displayName: acc.display_name });
    formattedLockAmount = formatBalance(amtCheck.canonical, lockedCurrency as any);
    const nextBalance = centsToMoney(balCents - principalCents);
    await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBalance, acc.id]);

    const desc = `Fixed-Term Lock · ${product.name} (${formatTermDurationLabel(product.termMonths)})`;
    const { rows: txnRows } = await c.query(
      `INSERT INTO transactions (
        from_account_id, to_account_id, amount, description, transaction_type, status, entry_origin, is_demo
      ) VALUES ($1, NULL, $2, $3, 'buy', 'completed', 'client', FALSE)
      RETURNING id`,
      [acc.id, amtCheck.canonical, desc],
    );
    txnId = Number(txnRows[0].id);
    await c.query(`SELECT record_cash_posting($1, $2)`, [txnId, acc.id]);

    const now = new Date();
    const maturityDate = addMonthsUtc(now, product.termMonths);
    const { rows: posRows } = await c.query(
      `INSERT INTO fixed_term_positions (
        user_id, account_id, product_id, product_name, category, currency,
        principal_amount, apy_percent, term_months, compounding, payout_frequency,
        early_withdrawal_allowed, early_penalty_percent, auto_renew, locked_by_admin,
        status, start_date, maturity_date, source_transaction_id,
        agreement_accepted_at, agreement_snapshot
      ) VALUES (
        $1,$2,$3,$4,$5,$6,
        $7,$8,$9,$10,$11,
        $12,$13,$14,FALSE,
        'active',$15,$16,$17,
        $15,$18
      ) RETURNING id`,
      [
        user.id,
        acc.id,
        product.id,
        product.name,
        product.category,
        lockedCurrency,
        amtCheck.canonical,
        product.apyPercent,
        product.termMonths,
        product.compounding,
        product.payoutFrequency || "at_maturity",
        product.earlyWithdrawalAllowed,
        product.earlyPenaltyPercent,
        product.autoRenewAllowed ? Boolean(input.autoRenew) : false,
        now,
        maturityDate,
        txnId,
        product.agreementText,
      ],
    );
    createdId = Number(posRows[0].id);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  await recordTransactionAudit(pool, {
    transactionId: txnId,
    entryOrigin: "client",
    action: "fixed_term_subscribed",
    actorType: "client",
    actorName: user.name,
    reason: `Locked ${formattedLockAmount} in ${selectedProductName} (${formatTermDurationLabel(selectedTermMonths)})`,
    metadata: { fixedTermPositionId: createdId, productId: input.productId },
  });

  await dispatchNotificationToClient(pool, user, {
    channels: ["in_app", "email"],
    category: "account",
    priority: "normal",
    templateKey: "fixed_term_locked",
    subject: `Fixed-Term Custody Confirmation · ${selectedProductName}`,
    body: `Your fixed-term allocation of ${formattedLockAmount} from ${accDisplayLabel} has been locked in "${selectedProductName}" for ${formatTermDurationLabel(selectedTermMonths)} (Reference FT-${createdId}).`,
    amount: formattedLockAmount,
    accountName: accDisplayLabel,
    reference: `FT-${createdId}`,
  }).catch(() => {});

  const positions = await listClientFixedTermPositions(pool, user.id);
  const created = positions.find((p) => p.id === createdId);
  if (!created) throw new Error("Fixed-term position created but could not be retrieved.");
  return created;
}

export async function redeemClientMaturedPosition(
  pool: Pool,
  user: User,
  positionId: number,
  destinationAccountId?: number,
): Promise<FixedTermPosition> {
  if (!hasDatabaseConfig) {
    const pos = memoryPositions.get(positionId);
    if (!pos || pos.userId !== user.id) {
      throw Object.assign(new Error("Fixed-term position not found."), { status: 404 });
    }
    if (pos.lockedByAdmin || pos.status === "paused") {
      throw Object.assign(new Error("This position is locked by administration and cannot be self-redeemed."), { status: 403 });
    }
    if (!["active", "matured"].includes(pos.status)) {
      throw Object.assign(new Error(`Position cannot be redeemed from status "${pos.status}".`), { status: 400 });
    }
    const matured = pos.status === "matured" || new Date(pos.maturityDate).getTime() <= Date.now();
    if (!matured) {
      throw Object.assign(new Error("Position has not reached its maturity date yet."), { status: 400 });
    }
    const targetAccId = destinationAccountId || pos.accountId;
    const acc = targetAccId ? memoryContext?.accounts.get(targetAccId) : null;
    if (!acc || acc.userId !== user.id) {
      throw Object.assign(new Error("Valid destination account required for maturity payout."), { status: 400 });
    }
    if (acc.isFrozen) {
      throw Object.assign(new Error("Destination account is frozen."), { status: 403 });
    }
    const calc = calculateMaturityValue({
      principalAmount: pos.principalAmount,
      apyPercent: pos.apyPercent,
      termMonths: pos.termMonths,
      compounding: pos.compounding,
      payoutOverride: pos.payoutOverride,
    });
    const payoutAmt = calc.maturityValueFormatted;
    const balCents = moneyToCents(String(acc.balance ?? "0"));
    acc.balance = centsToMoney(balCents + calc.maturityValueCents);
    const txnId = memoryContext ? memoryContext.nextTransactionId() : memoryPositionNextId + 5000;
    if (memoryContext) {
      memoryContext.transactions.set(txnId, {
        id: txnId,
        fromAccountId: null,
        toAccountId: acc.id,
        amount: payoutAmt,
        transactionType: "sell",
        status: "completed",
        description: `Fixed-Term Maturity Payout · ${pos.productName}`,
        createdAt: new Date(),
      });
    }
    const updated = enrichPosition({
      ...pos,
      status: "redeemed",
      redeemedAt: new Date().toISOString(),
      redeemedAmount: payoutAmt,
      payoutTransactionId: txnId,
      updatedAt: new Date().toISOString(),
    });
    memoryPositions.set(positionId, updated);
    return updated;
  }

  const c = await pool.connect();
  let txnId = 0;
  let payoutFormatted = "0.00";
  let payoutCurrency = "CAD";
  let destAccLabel = "";
  let posName = "";
  try {
    await c.query("BEGIN");
    const { rows: posRows } = await c.query(
      `SELECT * FROM fixed_term_positions WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [positionId, user.id],
    );
    if (posRows.length === 0) {
      throw Object.assign(new Error("Fixed-term position not found."), { status: 404 });
    }
    const pos = enrichPosition(posRows[0]);
    posName = pos.productName;
    if (pos.lockedByAdmin || pos.status === "paused") {
      throw Object.assign(new Error("This position is currently locked by administration."), { status: 403 });
    }
    if (!["active", "matured"].includes(pos.status)) {
      throw Object.assign(new Error(`Position cannot be redeemed while status is "${pos.status}".`), { status: 400 });
    }
    if (!pos.isMaturedByDate) {
      throw Object.assign(new Error("This fixed-term investment has not yet reached maturity."), { status: 400 });
    }
    const targetAccId = destinationAccountId || pos.accountId;
    if (!targetAccId) {
      throw Object.assign(new Error("Please select a destination account for maturity payout."), { status: 400 });
    }
    const { rows: accRows } = await c.query(
      `SELECT * FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [targetAccId, user.id],
    );
    if (accRows.length === 0) {
      throw Object.assign(new Error("Destination account not found."), { status: 404 });
    }
    const acc = accRows[0];
    if (acc.is_frozen) {
      throw Object.assign(new Error("Destination account is currently frozen."), { status: 403 });
    }
    const accCurr = accountCurrency({ currency: acc.currency }, user);
    const calc = calculateMaturityValue({
      principalAmount: pos.principalAmount,
      apyPercent: pos.apyPercent,
      termMonths: pos.termMonths,
      compounding: pos.compounding,
      payoutOverride: pos.payoutOverride,
    });
    let settlementFormatted = calc.maturityValueFormatted;
    let settlementCents = calc.maturityValueCents;
    let fxClause = "";
    if (accCurr !== pos.currency) {
      const fxRate = await fetchLiveFxRate(pos.currency, accCurr);
      if (!fxRate || !Number.isFinite(fxRate) || fxRate <= 0) {
        throw Object.assign(
          new Error(`Live FX rate for ${pos.currency}/${accCurr} is temporarily unavailable for cross-currency redemption.`),
          { status: 503 },
        );
      }
      const converted = (Number(calc.maturityValueFormatted) * fxRate).toFixed(2);
      settlementCents = moneyToCents(converted);
      settlementFormatted = centsToMoney(settlementCents);
      fxClause = ` · FX ${pos.currency} ${calc.maturityValueFormatted} → ${accCurr} ${settlementFormatted} @ ${fxRate.toFixed(4)}`;
    }

    const nextBalance = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + settlementCents);
    await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBalance, acc.id]);

    const { rows: txnRows } = await c.query(
      `INSERT INTO transactions (
        from_account_id, to_account_id, amount, description, transaction_type, status, entry_origin, is_demo
      ) VALUES (NULL, $1, $2, $3, 'sell', 'completed', 'client', FALSE)
      RETURNING id`,
      [acc.id, settlementFormatted, `Fixed-Term Maturity Payout · ${pos.productName}${fxClause}`],
    );
    txnId = Number(txnRows[0].id);
    await c.query(`SELECT record_cash_posting($1, $2)`, [txnId, acc.id]);

    await c.query(
      `UPDATE fixed_term_positions
       SET status = 'redeemed',
           redeemed_at = NOW(),
           redeemed_amount = $1,
           payout_transaction_id = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [settlementFormatted, txnId, positionId],
    );
    payoutCurrency = accCurr;
    payoutFormatted = formatBalance(settlementFormatted, payoutCurrency as any);
    destAccLabel = accountLabel({ accountType: acc.account_type, displayName: acc.display_name });
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  await recordTransactionAudit(pool, {
    transactionId: txnId,
    entryOrigin: "client",
    action: "fixed_term_redeemed",
    actorType: "client",
    actorName: user.name,
    reason: `Matured fixed-term ${posName} redeemed for ${payoutFormatted}`,
    metadata: { fixedTermPositionId: positionId },
  });

  await dispatchNotificationToClient(pool, user, {
    channels: ["in_app", "email"],
    category: "account",
    priority: "high",
    templateKey: "fixed_term_matured_settled",
    subject: `Fixed-Term Maturity Credited · ${posName}`,
    body: `Your matured fixed-term position "${posName}" (FT-${positionId}) has settled ${payoutFormatted} into ${destAccLabel}.`,
    amount: payoutFormatted,
    accountName: destAccLabel,
    reference: `FT-${positionId}`,
  }).catch(() => {});

  const list = await listClientFixedTermPositions(pool, user.id);
  const found = list.find((p) => p.id === positionId);
  if (!found) throw new Error("Position redeemed but could not be loaded.");
  return found;
}

export async function adminCreateFixedTermPosition(
  pool: Pool,
  payload: {
    userId: number;
    accountId?: number | null;
    productId?: number | null;
    productName: string;
    category: FixedTermCategory;
    currency: string;
    principalAmount: string;
    apyPercent: string;
    termMonths: number;
    compounding: FixedTermCompounding;
    payoutOverride?: string | null;
    earlyWithdrawalAllowed: boolean;
    earlyPenaltyPercent: string;
    autoRenew: boolean;
    lockedByAdmin: boolean;
    status: FixedTermPositionStatus;
    startDate?: string;
    maturityDate?: string;
    adminNotes?: string | null;
    agreementSnapshot?: string | null;
    debitAccount?: boolean;
    notifyClient?: boolean;
  },
  staffName: string,
): Promise<FixedTermPosition> {
  const amtCheck = validatePositiveAmount(payload.principalAmount, { label: "Principal amount" });
  if (!amtCheck.valid) {
    throw Object.assign(new Error(amtCheck.message), { status: 400 });
  }
  const principalCents = moneyToCents(amtCheck.canonical);
  const startDt = payload.startDate ? new Date(payload.startDate) : new Date();
  if (Number.isNaN(startDt.getTime())) {
    throw Object.assign(new Error("Invalid start date."), { status: 400 });
  }
  const matDt = payload.maturityDate ? new Date(payload.maturityDate) : addMonthsUtc(startDt, payload.termMonths);
  if (Number.isNaN(matDt.getTime())) {
    throw Object.assign(new Error("Invalid maturity date."), { status: 400 });
  }

  if (!hasDatabaseConfig) {
    let sourceTxnId: number | null = null;
    let accLabel: string | null = null;
    let accNum: string | null = null;
    if (payload.debitAccount && payload.accountId) {
      const acc = memoryContext?.accounts.get(payload.accountId);
      if (!acc || acc.userId !== payload.userId) {
        throw Object.assign(new Error("Selected funding account not found for client."), { status: 404 });
      }
      const balCents = moneyToCents(String(acc.balance ?? "0"));
      if (balCents < principalCents) {
        throw Object.assign(new Error("Insufficient cash balance in account to debit."), { status: 400 });
      }
      acc.balance = centsToMoney(balCents - principalCents);
      accLabel = accountLabel(acc);
      accNum = acc.accountNumber ?? null;
      sourceTxnId = memoryContext ? memoryContext.nextTransactionId() : memoryPositionNextId + 5000;
      if (memoryContext) {
        memoryContext.transactions.set(sourceTxnId, {
          id: sourceTxnId,
          fromAccountId: acc.id,
          toAccountId: null,
          amount: amtCheck.canonical,
          transactionType: "buy",
          status: "completed",
          description: `Admin Fixed-Term Allocation · ${payload.productName}`,
          createdAt: new Date(),
        });
      }
    }
    const id = memoryPositionNextId++;
    const nowIso = new Date().toISOString();
    const pos = enrichPosition({
      id,
      userId: payload.userId,
      accountId: payload.accountId ?? null,
      productId: payload.productId ?? null,
      productName: payload.productName,
      category: payload.category,
      currency: payload.currency,
      principalAmount: amtCheck.canonical,
      apyPercent: payload.apyPercent,
      termMonths: payload.termMonths,
      compounding: payload.compounding,
      payoutOverride: payload.payoutOverride ?? null,
      earlyWithdrawalAllowed: payload.earlyWithdrawalAllowed,
      earlyPenaltyPercent: payload.earlyPenaltyPercent,
      autoRenew: payload.autoRenew,
      lockedByAdmin: payload.lockedByAdmin,
      status: payload.status,
      startDate: startDt.toISOString(),
      maturityDate: matDt.toISOString(),
      redeemedAt: null,
      redeemedAmount: null,
      sourceTransactionId: sourceTxnId,
      payoutTransactionId: null,
      agreementAcceptedAt: nowIso,
      agreementSnapshot: payload.agreementSnapshot ?? null,
      earlyExitReason: null,
      earlyExitRequestedAt: null,
      adminNotes: payload.adminNotes ?? null,
      createdByStaffName: staffName,
      updatedByStaffName: staffName,
      createdAt: nowIso,
      updatedAt: nowIso,
      accountLabel: accLabel,
      accountNumber: accNum,
    });
    memoryPositions.set(id, pos);
    return pos;
  }

  const c = await pool.connect();
  let createdId = 0;
  let sourceTxnId: number | null = null;
  let userRow: any = null;
  let accDisplayLabel = "Custody Allocation";
  try {
    await c.query("BEGIN");
    const { rows: uRows } = await c.query(`SELECT * FROM users WHERE id = $1`, [payload.userId]);
    if (uRows.length === 0) {
      throw Object.assign(new Error("Target client not found."), { status: 404 });
    }
    userRow = uRows[0];

    let effectiveCurrency = payload.currency;
    if (payload.accountId) {
      const { rows: accRows } = await c.query(
        `SELECT * FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [payload.accountId, payload.userId],
      );
      if (accRows.length === 0) {
        throw Object.assign(new Error("Selected account does not belong to this client."), { status: 404 });
      }
      const acc = accRows[0];
      accDisplayLabel = accountLabel({ accountType: acc.account_type, displayName: acc.display_name });
      effectiveCurrency = accountCurrency({ currency: acc.currency }, userRow);
      if (payload.debitAccount) {
        const balCents = moneyToCents(String(acc.balance ?? "0"));
        if (balCents < principalCents) {
          throw Object.assign(new Error("Insufficient cash balance in selected account to debit."), { status: 400 });
        }
        const nextBal = centsToMoney(balCents - principalCents);
        await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBal, acc.id]);
        const { rows: tRows } = await c.query(
          `INSERT INTO transactions (
            from_account_id, to_account_id, amount, description, transaction_type, status,
            entry_origin, created_by_staff_name, audit_reason, is_demo
          ) VALUES ($1, NULL, $2, $3, 'buy', 'completed', 'staff', $4, $5, FALSE)
          RETURNING id`,
          [
            acc.id,
            amtCheck.canonical,
            `Fixed-Term Lock · ${payload.productName} (${formatTermDurationLabel(payload.termMonths)})`,
            staffName,
            payload.adminNotes || "Admin fixed-term allocation",
          ],
        );
        sourceTxnId = Number(tRows[0].id);
        await c.query(`SELECT record_cash_posting($1, $2)`, [sourceTxnId, acc.id]);
      }
    }

    const { rows: pRows } = await c.query(
      `INSERT INTO fixed_term_positions (
        user_id, account_id, product_id, product_name, category, currency,
        principal_amount, apy_percent, term_months, compounding, payout_override,
        early_withdrawal_allowed, early_penalty_percent, auto_renew, locked_by_admin,
        status, start_date, maturity_date, source_transaction_id,
        agreement_accepted_at, agreement_snapshot, admin_notes,
        created_by_staff_name, updated_by_staff_name
      ) VALUES (
        $1,$2,$3,$4,$5,$6,
        $7,$8,$9,$10,$11,
        $12,$13,$14,$15,
        $16,$17,$18,$19,
        NOW(),$20,$21,
        $22,$22
      ) RETURNING id`,
      [
        payload.userId,
        payload.accountId ?? null,
        payload.productId ?? null,
        payload.productName,
        payload.category,
        effectiveCurrency,
        amtCheck.canonical,
        payload.apyPercent,
        payload.termMonths,
        payload.compounding,
        payload.payoutOverride ?? null,
        payload.earlyWithdrawalAllowed,
        payload.earlyPenaltyPercent,
        payload.autoRenew,
        payload.lockedByAdmin,
        payload.status,
        startDt,
        matDt,
        sourceTxnId,
        payload.agreementSnapshot ?? null,
        payload.adminNotes ?? null,
        staffName,
      ],
    );
    createdId = Number(pRows[0].id);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  await recordComplianceAudit({
    targetUserId: payload.userId,
    targetClientRef: userRow?.client_ref ?? null,
    actorType: "admin",
    actorLabel: staffName,
    action: "admin_fixed_term_created",
    category: "money_movement",
    outcome: "success",
    metadata: {
      positionId: createdId,
      productName: payload.productName,
      principalAmount: amtCheck.canonical,
      termMonths: payload.termMonths,
      debitAccount: Boolean(payload.debitAccount),
    },
  });

  if (payload.notifyClient && userRow) {
    const fmtAmt = formatBalance(amtCheck.canonical, payload.currency as any);
    await dispatchNotificationToClient(pool, userRow, {
      channels: ["in_app", "email"],
      category: "account",
      priority: "normal",
      templateKey: "fixed_term_assigned",
      subject: `Fixed-Term Investment Placed · ${payload.productName}`,
      body: `An institutional fixed-term allocation of ${fmtAmt} (${formatTermDurationLabel(payload.termMonths)} @ ${payload.apyPercent}% APY) has been placed in "${payload.productName}" (Ref FT-${createdId}).`,
      amount: fmtAmt,
      accountName: accDisplayLabel,
      reference: `FT-${createdId}`,
      sentByStaffName: staffName,
    }).catch(() => {});
  }

  const all = await listAllFixedTermPositions(pool, { userId: payload.userId });
  const created = all.find((p) => p.id === createdId);
  if (!created) throw new Error("Position created but not found.");
  return created;
}

export async function adminReleaseFixedTermPosition(
  pool: Pool,
  positionId: number,
  options: {
    mode: "maturity" | "early_exit" | "custom";
    destinationAccountId?: number | null;
    customPayoutAmount?: string | null;
    waivePenalty?: boolean;
    penaltyPercentOverride?: number | null;
    forfeitAccruedYield?: boolean;
    adminNotes?: string | null;
    notifyClient?: boolean;
    channels?: Array<"in_app" | "email" | "sms" | "whatsapp">;
  },
  staffName: string,
): Promise<FixedTermPosition> {
  const settings = await getPlatformSettings(pool).catch(() => null);
  const policy: EarlyReleasePolicySettings = settings?.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;
  const effectiveForfeit = options.forfeitAccruedYield ?? policy.forfeitAccruedYieldOnEarlyExit;

  if (!hasDatabaseConfig) {
    const rawPos = memoryPositions.get(positionId);
    if (!rawPos) throw Object.assign(new Error("Fixed-term position not found."), { status: 404 });
    const effectivePenaltyPct =
      options.penaltyPercentOverride !== undefined && options.penaltyPercentOverride !== null
        ? Number(options.penaltyPercentOverride).toFixed(2)
        : rawPos.earlyPenaltyPercent;
    const pos = enrichPosition(
      { ...rawPos, earlyPenaltyPercent: effectivePenaltyPct },
      { forfeitAccruedYield: effectiveForfeit },
    );
    if (["redeemed", "early_redeemed", "cancelled"].includes(pos.status)) {
      throw Object.assign(new Error(`Position is already closed (${pos.status}).`), { status: 400 });
    }
    const targetAccId = options.destinationAccountId ?? pos.accountId;
    const acc = targetAccId ? memoryContext?.accounts.get(targetAccId) : null;
    if (!acc || acc.userId !== pos.userId) {
      throw Object.assign(new Error("Valid destination account required to release funds."), { status: 400 });
    }
    let payoutCents: bigint;
    if (options.mode === "custom" && options.customPayoutAmount) {
      const check = validatePositiveAmount(options.customPayoutAmount, { label: "Release payout" });
      if (!check.valid) throw Object.assign(new Error(check.message), { status: 400 });
      payoutCents = moneyToCents(check.canonical);
    } else if (options.mode === "early_exit") {
      if (options.waivePenalty) {
        payoutCents =
          moneyToCents(pos.principalAmount) +
          (effectiveForfeit ? 0n : moneyToCents(pos.accruedInterestToDate ?? "0"));
      } else {
        payoutCents = moneyToCents(pos.estimatedEarlyExitPayout ?? pos.principalAmount);
      }
    } else {
      payoutCents = moneyToCents(pos.projectedMaturityValue ?? pos.principalAmount);
    }
    const payoutFormatted = centsToMoney(payoutCents);
    acc.balance = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + payoutCents);
    const txnId = memoryContext ? memoryContext.nextTransactionId() : memoryPositionNextId + 5000;
    if (memoryContext) {
      memoryContext.transactions.set(txnId, {
        id: txnId,
        fromAccountId: null,
        toAccountId: acc.id,
        amount: payoutFormatted,
        transactionType: "sell",
        status: "completed",
        description:
          options.mode === "early_exit"
            ? `Fixed-Term Early Redemption · ${pos.productName}`
            : `Fixed-Term Maturity Release · ${pos.productName}`,
        createdAt: new Date(),
      });
    }
    const nextStatus: FixedTermPositionStatus = options.mode === "early_exit" ? "early_redeemed" : "redeemed";
    const updated = enrichPosition(
      {
        ...pos,
        earlyPenaltyPercent: effectivePenaltyPct,
        status: nextStatus,
        redeemedAt: new Date().toISOString(),
        redeemedAmount: payoutFormatted,
        payoutTransactionId: txnId,
        adminNotes: options.adminNotes !== undefined ? options.adminNotes : pos.adminNotes,
        updatedByStaffName: staffName,
        updatedAt: new Date().toISOString(),
      },
      { forfeitAccruedYield: effectiveForfeit },
    );
    memoryPositions.set(positionId, updated);
    return updated;
  }

  const c = await pool.connect();
  let txnId = 0;
  let userRow: any = null;
  let payoutFormatted = "0.00";
  let posCurrency = "CAD";
  let posName = "";
  let destAccLabel = "";
  let nextStatus: FixedTermPositionStatus = "redeemed";

  try {
    await c.query("BEGIN");
    const { rows: posRows } = await c.query(
      `SELECT * FROM fixed_term_positions WHERE id = $1 FOR UPDATE`,
      [positionId],
    );
    if (posRows.length === 0) {
      throw Object.assign(new Error("Fixed-term position not found."), { status: 404 });
    }
    const rawRow = posRows[0];
    const effectivePenaltyPct =
      options.penaltyPercentOverride !== undefined && options.penaltyPercentOverride !== null
        ? Number(options.penaltyPercentOverride).toFixed(2)
        : String(rawRow.early_penalty_percent ?? "2.50");
    const pos = enrichPosition(
      { ...rawRow, early_penalty_percent: effectivePenaltyPct },
      { forfeitAccruedYield: effectiveForfeit },
    );
    posCurrency = pos.currency;
    posName = pos.productName;

    if (["redeemed", "early_redeemed", "cancelled"].includes(pos.status)) {
      throw Object.assign(new Error(`Position is already finalized (${pos.status}).`), { status: 400 });
    }

    const { rows: uRows } = await c.query(`SELECT * FROM users WHERE id = $1`, [pos.userId]);
    userRow = uRows[0] ?? null;

    const targetAccId = options.destinationAccountId ?? pos.accountId;
    if (!targetAccId) {
      throw Object.assign(new Error("Select a destination account for this client before releasing funds."), { status: 400 });
    }
    const { rows: accRows } = await c.query(
      `SELECT * FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [targetAccId, pos.userId],
    );
    if (accRows.length === 0) {
      throw Object.assign(new Error("Destination account does not belong to this client."), { status: 404 });
    }
    const acc = accRows[0];
    destAccLabel = accountLabel({ accountType: acc.account_type, displayName: acc.display_name });

    let payoutCents: bigint;
    if (options.mode === "custom" && options.customPayoutAmount) {
      const check = validatePositiveAmount(options.customPayoutAmount, { label: "Release payout" });
      if (!check.valid) throw Object.assign(new Error(check.message), { status: 400 });
      payoutCents = moneyToCents(check.canonical);
      nextStatus = pos.isMaturedByDate ? "redeemed" : "early_redeemed";
    } else if (options.mode === "early_exit") {
      if (options.waivePenalty) {
        payoutCents =
          moneyToCents(pos.principalAmount) +
          (effectiveForfeit ? 0n : moneyToCents(pos.accruedInterestToDate ?? "0"));
      } else {
        payoutCents = moneyToCents(pos.estimatedEarlyExitPayout ?? pos.principalAmount);
      }
      nextStatus = "early_redeemed";
    } else {
      payoutCents = moneyToCents(pos.projectedMaturityValue ?? pos.principalAmount);
      nextStatus = "redeemed";
    }

    payoutFormatted = centsToMoney(payoutCents);
    const nextBalance = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + payoutCents);
    await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBalance, acc.id]);

    const txnDesc =
      nextStatus === "early_redeemed"
        ? `Fixed-Term Early Redemption · ${pos.productName}`
        : `Fixed-Term Maturity Release · ${pos.productName}`;
    const { rows: txnRows } = await c.query(
      `INSERT INTO transactions (
        from_account_id, to_account_id, amount, description, transaction_type, status,
        entry_origin, created_by_staff_name, approved_by_staff_name, approved_at, audit_reason, is_demo
      ) VALUES (NULL, $1, $2, $3, 'sell', 'completed', 'staff', $4, $4, NOW(), $5, FALSE)
      RETURNING id`,
      [acc.id, payoutFormatted, txnDesc, staffName, options.adminNotes || `Admin release (${options.mode})`],
    );
    txnId = Number(txnRows[0].id);
    await c.query(`SELECT record_cash_posting($1, $2)`, [txnId, acc.id]);

    await c.query(
      `UPDATE fixed_term_positions
       SET status = $1,
           redeemed_at = NOW(),
           redeemed_amount = $2,
           payout_transaction_id = $3,
           locked_by_admin = FALSE,
           early_penalty_percent = $4,
           admin_notes = COALESCE($5, admin_notes),
           updated_by_staff_name = $6,
           updated_at = NOW()
       WHERE id = $7`,
      [nextStatus, payoutFormatted, txnId, effectivePenaltyPct, options.adminNotes ?? null, staffName, positionId],
    );

    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  await recordTransactionAudit(pool, {
    transactionId: txnId,
    entryOrigin: "staff",
    action: nextStatus === "early_redeemed" ? "fixed_term_early_released" : "fixed_term_matured_released",
    actorType: "staff",
    actorName: staffName,
    reason: options.adminNotes || `Released fixed-term position FT-${positionId} (${options.mode})`,
    metadata: { fixedTermPositionId: positionId, payoutAmount: payoutFormatted },
  });

  if (options.notifyClient !== false && userRow) {
    const fmtPayout = formatBalance(payoutFormatted, posCurrency as any);
    await dispatchNotificationToClient(pool, userRow, {
      channels: options.channels && options.channels.length > 0 ? options.channels : policy.defaultApprovalChannels,
      category: "account",
      priority: "high",
      templateKey: nextStatus === "early_redeemed" ? "fixed_term_early_released" : "fixed_term_matured_settled",
      subject:
        nextStatus === "early_redeemed"
          ? `Early Redemption Settled · ${posName}`
          : `Fixed-Term Released & Credited · ${posName}`,
      body:
        nextStatus === "early_redeemed"
          ? `Your early redemption request for "${posName}" (FT-${positionId}) has been approved by Veritas Support and ${fmtPayout} has been credited to ${destAccLabel}.`
          : `Your fixed-term investment "${posName}" (FT-${positionId}) has been released and ${fmtPayout} has been credited to ${destAccLabel}.`,
      amount: fmtPayout,
      accountName: destAccLabel,
      reference: `FT-${positionId}`,
      sentByStaffName: "Veritas Support",
    }).catch(() => {});
  }

  const all = await listAllFixedTermPositions(pool, { userId: userRow?.id });
  const updated = all.find((p) => p.id === positionId);
  if (!updated) throw new Error("Position released but could not be retrieved.");
  return updated;
}

export type AutoRenewRolloverEntry = {
  previousPositionId: number;
  newPositionId: number;
  userId: number;
  productName: string;
  rolledAmount: string;
  currency: string;
  nextMaturityDate: string;
};

export type AutoRenewRunResult = {
  processedCount: number;
  renewals: AutoRenewRolloverEntry[];
};

export async function processMaturedAutoRenewPositions(
  pool: Pool,
  options: { now?: Date; staffName?: string; notifyClient?: boolean } = {},
): Promise<AutoRenewRunResult> {
  const now = options.now ?? new Date();
  const staffName = options.staffName ?? "System Auto-Renewal";
  const notifyClient = options.notifyClient !== false;
  const renewals: AutoRenewRolloverEntry[] = [];

  if (!hasDatabaseConfig) {
    const due = Array.from(memoryPositions.values()).filter(
      (p) =>
        p.autoRenew === true &&
        !p.lockedByAdmin &&
        ["active", "matured"].includes(p.status) &&
        new Date(p.maturityDate).getTime() <= now.getTime(),
    );

    for (const pos of due) {
      const calc = calculateMaturityValue({
        principalAmount: pos.principalAmount,
        apyPercent: pos.apyPercent,
        termMonths: pos.termMonths,
        compounding: pos.compounding,
        payoutOverride: pos.payoutOverride,
      });
      const prevMat = new Date(pos.maturityDate);
      const nextStart = Number.isNaN(prevMat.getTime()) ? now : prevMat;
      const nextMaturity = addMonthsUtc(nextStart, pos.termMonths);
      const nowIso = now.toISOString();
      const newId = memoryPositionNextId++;

      const renewed = enrichPosition({
        id: newId,
        userId: pos.userId,
        accountId: pos.accountId,
        productId: pos.productId,
        productName: pos.productName,
        category: pos.category,
        currency: pos.currency,
        principalAmount: calc.maturityValueFormatted,
        apyPercent: pos.apyPercent,
        termMonths: pos.termMonths,
        compounding: pos.compounding,
        payoutOverride: null,
        earlyWithdrawalAllowed: pos.earlyWithdrawalAllowed,
        earlyPenaltyPercent: pos.earlyPenaltyPercent,
        autoRenew: true,
        lockedByAdmin: false,
        status: "active",
        startDate: nextStart.toISOString(),
        maturityDate: nextMaturity.toISOString(),
        redeemedAt: null,
        redeemedAmount: null,
        sourceTransactionId: pos.sourceTransactionId,
        payoutTransactionId: null,
        agreementAcceptedAt: pos.agreementAcceptedAt ?? nowIso,
        agreementSnapshot: pos.agreementSnapshot,
        earlyExitReason: null,
        earlyExitRequestedAt: null,
        adminNotes: `Auto-renewed from FT-${pos.id} (${pos.principalAmount} -> ${calc.maturityValueFormatted})`,
        createdByStaffName: staffName,
        updatedByStaffName: staffName,
        createdAt: nowIso,
        updatedAt: nowIso,
        userName: pos.userName,
        userEmail: pos.userEmail,
        userClientRef: pos.userClientRef,
        accountLabel: pos.accountLabel,
        accountNumber: pos.accountNumber,
      });
      memoryPositions.set(newId, renewed);

      const closed = enrichPosition({
        ...pos,
        status: "redeemed",
        redeemedAt: nowIso,
        redeemedAmount: calc.maturityValueFormatted,
        adminNotes: pos.adminNotes
          ? `${pos.adminNotes}\nAuto-renewed into FT-${newId}`
          : `Auto-renewed into FT-${newId}`,
        updatedByStaffName: staffName,
        updatedAt: nowIso,
      });
      memoryPositions.set(pos.id, closed);

      if (notifyClient) {
        const clientUser = memoryContext?.users.get(pos.userId);
        if (clientUser) {
          const fmtAmt = formatBalance(calc.maturityValueFormatted, pos.currency as any);
          await dispatchNotificationToClient(pool, clientUser, {
            channels: ["in_app", "email"],
            category: "account",
            priority: "normal",
            templateKey: "fixed_term_auto_renewed",
            subject: `Fixed-Term Auto-Renewed · ${pos.productName}`,
            body: `Your matured fixed-term position FT-${pos.id} ("${pos.productName}") automatically rolled over ${fmtAmt} into FT-${newId} for another ${formatTermDurationLabel(pos.termMonths)} (matures ${nextMaturity.toISOString().slice(0, 10)}).`,
            amount: fmtAmt,
            accountName: pos.accountLabel || "Fixed-Term Custody",
            reference: `FT-${newId}`,
            sentByStaffName: staffName,
          }).catch(() => {});
        }
      }

      renewals.push({
        previousPositionId: pos.id,
        newPositionId: newId,
        userId: pos.userId,
        productName: pos.productName,
        rolledAmount: calc.maturityValueFormatted,
        currency: pos.currency,
        nextMaturityDate: nextMaturity.toISOString(),
      });
    }
    return { processedCount: renewals.length, renewals };
  }

  const c = await pool.connect();
  const auditQueue: Array<{
    previousPositionId: number;
    newPositionId: number;
    userId: number;
    productName: string;
    rolledAmount: string;
    currency: string;
    nextMaturity: Date;
  }> = [];

  try {
    await c.query("BEGIN");
    const { rows: dueRows } = await c.query(
      `SELECT *
       FROM fixed_term_positions
       WHERE auto_renew = TRUE
         AND locked_by_admin = FALSE
         AND status IN ('active', 'matured')
         AND maturity_date <= $1
       ORDER BY maturity_date ASC, id ASC
       FOR UPDATE SKIP LOCKED`,
      [now],
    );

    for (const raw of dueRows) {
      const calc = calculateMaturityValue({
        principalAmount: String(raw.principal_amount),
        apyPercent: String(raw.apy_percent),
        termMonths: Number(raw.term_months),
        compounding: raw.compounding,
        payoutOverride: raw.payout_override != null ? String(raw.payout_override) : null,
      });
      const prevMat = new Date(raw.maturity_date);
      const nextStart = Number.isNaN(prevMat.getTime()) ? now : prevMat;
      const nextMaturity = addMonthsUtc(nextStart, Number(raw.term_months));

      const { rows: inserted } = await c.query(
        `INSERT INTO fixed_term_positions (
           user_id, account_id, product_id, product_name, category, currency,
           principal_amount, apy_percent, term_months, compounding, payout_override,
           early_withdrawal_allowed, early_penalty_percent, auto_renew, locked_by_admin,
           status, start_date, maturity_date, source_transaction_id,
           agreement_accepted_at, agreement_snapshot, admin_notes,
           created_by_staff_name, updated_by_staff_name
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           $7,$8,$9,$10,NULL,
           $11,$12,TRUE,FALSE,
           'active',$13,$14,$15,
           $16,$17,$18,
           $19,$19
         ) RETURNING id`,
        [
          raw.user_id,
          raw.account_id,
          raw.product_id,
          raw.product_name,
          raw.category,
          raw.currency,
          calc.maturityValueFormatted,
          raw.apy_percent,
          raw.term_months,
          raw.compounding,
          Boolean(raw.early_withdrawal_allowed),
          raw.early_penalty_percent,
          nextStart,
          nextMaturity,
          raw.source_transaction_id,
          raw.agreement_accepted_at ?? now,
          raw.agreement_snapshot,
          `Auto-renewed from FT-${raw.id} (${raw.principal_amount} -> ${calc.maturityValueFormatted})`,
          staffName,
        ],
      );
      const newId = Number(inserted[0].id);

      await c.query(
        `UPDATE fixed_term_positions
         SET status = 'redeemed',
             redeemed_at = NOW(),
             redeemed_amount = $1,
             admin_notes = CASE
               WHEN admin_notes IS NULL OR admin_notes = '' THEN $2
               ELSE admin_notes || E'\n' || $2
             END,
             updated_by_staff_name = $3,
             updated_at = NOW()
         WHERE id = $4`,
        [calc.maturityValueFormatted, `Auto-renewed into FT-${newId}`, staffName, raw.id],
      );

      auditQueue.push({
        previousPositionId: Number(raw.id),
        newPositionId: newId,
        userId: Number(raw.user_id),
        productName: String(raw.product_name),
        rolledAmount: calc.maturityValueFormatted,
        currency: String(raw.currency),
        nextMaturity,
      });
    }

    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  for (const item of auditQueue) {
    await recordComplianceAudit({
      targetUserId: item.userId,
      actorType: "admin",
      actorLabel: staffName,
      action: "fixed_term_auto_renewed",
      category: "money_movement",
      outcome: "success",
      metadata: {
        previousPositionId: item.previousPositionId,
        newPositionId: item.newPositionId,
        productName: item.productName,
        rolledAmount: item.rolledAmount,
        currency: item.currency,
        nextMaturityDate: item.nextMaturity.toISOString(),
      },
    }).catch(() => {});

    if (notifyClient) {
      const { rows: uRows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [item.userId]).catch(() => ({ rows: [] as any[] }));
      if (uRows[0]) {
        const fmtAmt = formatBalance(item.rolledAmount, item.currency as any);
        await dispatchNotificationToClient(pool, uRows[0], {
          channels: ["in_app", "email"],
          category: "account",
          priority: "normal",
          templateKey: "fixed_term_auto_renewed",
          subject: `Fixed-Term Auto-Renewed · ${item.productName}`,
          body: `Your matured fixed-term position FT-${item.previousPositionId} ("${item.productName}") automatically rolled over ${fmtAmt} into FT-${item.newPositionId} (matures ${item.nextMaturity.toISOString().slice(0, 10)}).`,
          amount: fmtAmt,
          accountName: "Fixed-Term Custody",
          reference: `FT-${item.newPositionId}`,
          sentByStaffName: staffName,
        }).catch(() => {});
      }
    }

    renewals.push({
      previousPositionId: item.previousPositionId,
      newPositionId: item.newPositionId,
      userId: item.userId,
      productName: item.productName,
      rolledAmount: item.rolledAmount,
      currency: item.currency,
      nextMaturityDate: item.nextMaturity.toISOString(),
    });
  }

  return { processedCount: renewals.length, renewals };
}

export async function processFixedTermLifecycle(
  pool: Pool,
  options: { now?: Date; staffName?: string; notifyClient?: boolean } = {},
): Promise<{
  renewals: AutoRenewRunResult;
  autoSettledCount: number;
  periodicInterestPayouts: number;
}> {
  const now = options.now ?? new Date();
  const staffName = options.staffName ?? "System Fixed-Term Lifecycle";
  const notifyClient = options.notifyClient !== false;

  const renewals = await processMaturedAutoRenewPositions(pool, { now, staffName, notifyClient });
  let autoSettledCount = 0;
  let periodicInterestPayouts = 0;

  if (!hasDatabaseConfig) {
    // Auto-settle matured non-renewing memory positions with a valid linked account
    for (const pos of Array.from(memoryPositions.values())) {
      if (
        !pos.autoRenew &&
        !pos.lockedByAdmin &&
        ["active", "matured"].includes(pos.status) &&
        new Date(pos.maturityDate).getTime() <= now.getTime() &&
        pos.accountId
      ) {
        const acc = memoryContext?.accounts.get(pos.accountId);
        if (acc && !acc.isFrozen) {
          const calc = calculateMaturityValue({
            principalAmount: pos.principalAmount,
            apyPercent: pos.apyPercent,
            termMonths: pos.termMonths,
            compounding: pos.compounding,
            payoutOverride: pos.payoutOverride,
          });
          acc.balance = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + calc.maturityValueCents);
          const txnId = memoryContext ? memoryContext.nextTransactionId() : memoryPositionNextId + 5000;
          if (memoryContext) {
            memoryContext.transactions.set(txnId, {
              id: txnId,
              fromAccountId: null,
              toAccountId: acc.id,
              amount: calc.maturityValueFormatted,
              transactionType: "sell",
              status: "completed",
              description: `Fixed-Term Auto-Settlement · ${pos.productName}`,
              createdAt: now,
            });
          }
          memoryPositions.set(
            pos.id,
            enrichPosition({
              ...pos,
              status: "redeemed",
              redeemedAt: now.toISOString(),
              redeemedAmount: calc.maturityValueFormatted,
              payoutTransactionId: txnId,
              updatedByStaffName: staffName,
              updatedAt: now.toISOString(),
            }),
          );
          autoSettledCount++;
        }
      }
    }
    return { renewals, autoSettledCount, periodicInterestPayouts };
  }

  // 1. Periodic interest payouts (monthly / quarterly / annual) for active non-maturity positions
  const periodDaysMap: Record<string, number> = { monthly: 30, quarterly: 90, annual: 365 };
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const { rows: periodicRows } = await c.query(
      `SELECT fp.*
       FROM fixed_term_positions fp
       WHERE fp.status = 'active'
         AND fp.locked_by_admin = FALSE
         AND fp.account_id IS NOT NULL
         AND fp.payout_frequency IN ('monthly', 'quarterly', 'annual')
         AND fp.maturity_date > $1
       FOR UPDATE SKIP LOCKED`,
      [now],
    );
    for (const raw of periodicRows) {
      const intervalDays = periodDaysMap[String(raw.payout_frequency)] ?? 365;
      const lastAnchor = raw.last_interest_payout_at
        ? new Date(raw.last_interest_payout_at)
        : new Date(raw.start_date);
      const elapsedDays = (now.getTime() - lastAnchor.getTime()) / 86_400_000;
      if (elapsedDays < intervalDays) continue;

      const { rows: accRows } = await c.query(
        `SELECT * FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [raw.account_id, raw.user_id],
      );
      if (!accRows[0] || accRows[0].is_frozen) continue;
      const acc = accRows[0];
      const principal = Number(raw.principal_amount || 0);
      const apy = Number(raw.apy_percent || 0);
      const coupon = (principal * (apy / 100) * (intervalDays / 365)).toFixed(2);
      const couponCents = moneyToCents(coupon);
      if (couponCents <= 0n) continue;

      const nextBal = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + couponCents);
      await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBal, acc.id]);
      const { rows: txnRows } = await c.query(
        `INSERT INTO transactions (
          from_account_id, to_account_id, amount, description, transaction_type, status,
          entry_origin, created_by_staff_name, audit_reason, is_demo
        ) VALUES (NULL, $1, $2, $3, 'deposit', 'completed', 'staff', $4, $5, FALSE)
        RETURNING id`,
        [
          acc.id,
          coupon,
          `Fixed-Term ${raw.payout_frequency} Interest Distribution · ${raw.product_name}`,
          staffName,
          `Periodic coupon FT-${raw.id}`,
        ],
      );
      await c.query(`SELECT record_cash_posting($1, $2)`, [Number(txnRows[0].id), acc.id]);
      await c.query(
        `UPDATE fixed_term_positions
         SET last_interest_payout_at = $1,
             last_payout_amount = $2,
             updated_by_staff_name = $3,
             updated_at = NOW()
         WHERE id = $4`,
        [now, coupon, staffName, raw.id],
      );
      periodicInterestPayouts++;
    }

    // 2. Auto-settle matured non-renewing contracts into linked cash accounts
    const { rows: maturedRows } = await c.query(
      `SELECT fp.*
       FROM fixed_term_positions fp
       WHERE fp.auto_renew = FALSE
         AND fp.locked_by_admin = FALSE
         AND fp.account_id IS NOT NULL
         AND fp.status IN ('active', 'matured')
         AND fp.maturity_date <= $1
       ORDER BY fp.maturity_date ASC, fp.id ASC
       FOR UPDATE SKIP LOCKED`,
      [now],
    );
    for (const raw of maturedRows) {
      const { rows: accRows } = await c.query(
        `SELECT * FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [raw.account_id, raw.user_id],
      );
      if (!accRows[0] || accRows[0].is_frozen) continue;
      const acc = accRows[0];
      const accCurr = accountCurrency({ currency: acc.currency });
      if (accCurr !== String(raw.currency || "CAD")) {
        // Skip automatic cross-currency sweep if account currency differs; client/admin can pick destination
        continue;
      }
      const calc = calculateMaturityValue({
        principalAmount: String(raw.principal_amount),
        apyPercent: String(raw.apy_percent),
        termMonths: Number(raw.term_months),
        compounding: raw.compounding,
        payoutOverride: raw.payout_override != null ? String(raw.payout_override) : null,
      });
      const nextBal = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + calc.maturityValueCents);
      await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBal, acc.id]);
      const { rows: txnRows } = await c.query(
        `INSERT INTO transactions (
          from_account_id, to_account_id, amount, description, transaction_type, status,
          entry_origin, created_by_staff_name, approved_by_staff_name, approved_at, audit_reason, is_demo
        ) VALUES (NULL, $1, $2, $3, 'sell', 'completed', 'staff', $4, $4, NOW(), $5, FALSE)
        RETURNING id`,
        [
          acc.id,
          calc.maturityValueFormatted,
          `Fixed-Term Auto-Settlement · ${raw.product_name}`,
          staffName,
          `Automatic maturity cash payout FT-${raw.id}`,
        ],
      );
      const payoutTxnId = Number(txnRows[0].id);
      await c.query(`SELECT record_cash_posting($1, $2)`, [payoutTxnId, acc.id]);
      await c.query(
        `UPDATE fixed_term_positions
         SET status = 'redeemed',
             redeemed_at = NOW(),
             redeemed_amount = $1,
             payout_transaction_id = $2,
             updated_by_staff_name = $3,
             updated_at = NOW()
         WHERE id = $4`,
        [calc.maturityValueFormatted, payoutTxnId, staffName, raw.id],
      );
      autoSettledCount++;
    }

    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  return { renewals, autoSettledCount, periodicInterestPayouts };
}

export function registerFixedTermRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireAuth: RequestHandler,
  guards: {
    requireActivatedClient: RequestHandler;
    requireFundsAccess: RequestHandler;
    requireNoLiquidation: RequestHandler;
  },
) {
  // ── Client Routes ────────────────────────────────────────────────────────────
  app.get("/api/fixed-terms/products", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const user = req.user as User;
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canViewFixedTerms) {
        return res.json([]);
      }
      const products = await listFixedTermProducts(pool, { includeInactive: false });
      res.json(products);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load fixed-term products." });
    }
  });

  app.get("/api/fixed-terms/positions", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const user = req.user as User;
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canViewFixedTerms) {
        return res.json([]);
      }
      const positions = await listClientFixedTermPositions(pool, user.id);
      res.json(positions);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load fixed-term positions." });
    }
  });

  app.post(
    "/api/fixed-terms/subscribe",
    requireAuth,
    guards.requireActivatedClient,
    guards.requireFundsAccess,
    guards.requireNoLiquidation,
    async (req, res) => {
      try {
        const user = req.user as User;
        await rateLimit(`fixed-term-sub:${user.id}`, 30);
        const controls = await getEffectiveClientControls(pool, user.id);
        if (!controls.effective.canSubscribeFixedTerms) {
          return res.status(403).json({ message: "Fixed-term subscriptions are currently disabled for your profile." });
        }
        const parsed = subscribeInputSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ message: parsed.error.issues[0]?.message || "Invalid subscription request." });
        }
        const created = await subscribeClientFixedTerm(pool, user, parsed.data);
        res.status(201).json(created);
      } catch (err: any) {
        const status = err?.status || 500;
        res.status(status).json({ message: err?.message || "Failed to lock fixed-term investment." });
      }
    },
  );

  app.patch("/api/fixed-terms/positions/:id/auto-renew", requireAuth, async (req, res) => {
    try {
      const user = req.user as User;
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const { autoRenew } = z.object({ autoRenew: z.boolean() }).parse(req.body);
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canViewFixedTerms) {
        return res.status(403).json({ message: "Fixed-term management is disabled." });
      }
      if (!hasDatabaseConfig) {
        const pos = memoryPositions.get(id);
        if (!pos || pos.userId !== user.id) return res.status(404).json({ message: "Position not found." });
        if (pos.lockedByAdmin) return res.status(403).json({ message: "Position settings are locked by administrator." });
        const updated = enrichPosition({ ...pos, autoRenew, updatedAt: new Date().toISOString() });
        memoryPositions.set(id, updated);
        return res.json(updated);
      }
      const { rows } = await pool.query(
        `SELECT id, locked_by_admin, status, product_id FROM fixed_term_positions WHERE id = $1 AND user_id = $2`,
        [id, user.id],
      );
      if (rows.length === 0) return res.status(404).json({ message: "Position not found." });
      if (rows[0].locked_by_admin) {
        return res.status(403).json({ message: "Auto-renew settings for this position are locked by your advisor." });
      }
      if (!["active", "matured"].includes(rows[0].status)) {
        return res.status(400).json({ message: "Auto-renew can only be changed on active or matured positions." });
      }
      await pool.query(
        `UPDATE fixed_term_positions SET auto_renew = $1, updated_at = NOW() WHERE id = $2`,
        [autoRenew, id],
      );
      const list = await listClientFixedTermPositions(pool, user.id);
      res.json(list.find((p) => p.id === id));
    } catch (err: any) {
      res.status(err?.status || 400).json({ message: err?.message || "Failed to update auto-renew." });
    }
  });

  // ── Client Early-Release Policy & Request Routes ────────────────────────────
  app.get("/api/early-release/policy", requireAuth, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const settings = await getPlatformSettings(pool);
      const policy = settings.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;
      res.json({
        enabled: policy.enabled,
        defaultHoldingPenaltyPercent: policy.defaultHoldingPenaltyPercent,
        defaultPositionPenaltyPercent: policy.defaultPositionPenaltyPercent,
        holdingPenaltyMode: policy.holdingPenaltyMode,
        forfeitAccruedYieldOnEarlyExit: policy.forfeitAccruedYieldOnEarlyExit,
        minHoldDaysBeforeRequest: policy.minHoldDaysBeforeRequest,
        requireClientReason: policy.requireClientReason,
        minReasonLength: policy.minReasonLength,
        clientPolicySummary: policy.clientPolicySummary,
      });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load early-release policy." });
    }
  });

  app.post(
    "/api/fixed-terms/positions/:id/request-early-exit",
    requireAuth,
    guards.requireActivatedClient,
    guards.requireFundsAccess,
    async (req, res) => {
      try {
        const user = req.user as User;
        const id = z.coerce.number().int().positive().parse(req.params.id);
        const { reason: rawReason } = z
          .object({ reason: z.string().trim().max(500).optional().default("") })
          .parse(req.body || {});
        const controls = await getEffectiveClientControls(pool, user.id);
        const policy: EarlyReleasePolicySettings =
          controls.platform.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;

        if (!policy.enabled) {
          return res.status(403).json({
            message: "Early redemption requests are currently paused platform-wide. Please contact Veritas Support.",
          });
        }
        if (!controls.effective.canRequestEarlyFixedTermExit) {
          return res.status(403).json({ message: "Early redemption requests are disabled for your profile." });
        }
        if (policy.requireClientReason && rawReason.length < policy.minReasonLength) {
          return res.status(400).json({
            message: `Please explain the reason for early exit (minimum ${policy.minReasonLength} characters).`,
          });
        }
        const reason =
          rawReason || "Early redemption requested under current policy.";

        const enforceMinHold = (startDateIso: string | Date | null | undefined) => {
          if (policy.minHoldDaysBeforeRequest <= 0 || !startDateIso) return null;
          const startMs = new Date(startDateIso).getTime();
          if (Number.isNaN(startMs)) return null;
          const eligibleAt = new Date(startMs + policy.minHoldDaysBeforeRequest * 86_400_000);
          if (Date.now() < eligibleAt.getTime()) {
            return `This fixed-term position must be held for at least ${policy.minHoldDaysBeforeRequest} day(s) before requesting early release (eligible ${eligibleAt.toISOString().slice(0, 10)}).`;
          }
          return null;
        };

        if (!hasDatabaseConfig) {
          const pos = memoryPositions.get(id);
          if (!pos || pos.userId !== user.id) return res.status(404).json({ message: "Position not found." });
          if (pos.lockedByAdmin || !pos.earlyWithdrawalAllowed) {
            return res.status(403).json({ message: "Early withdrawal is locked on this fixed-term contract. Contact your advisor." });
          }
          if (pos.status !== "active") {
            return res.status(400).json({ message: `Cannot request early exit from status "${pos.status}".` });
          }
          const holdErr = enforceMinHold(pos.startDate);
          if (holdErr) return res.status(400).json({ message: holdErr });
          const updated = enrichPosition(
            {
              ...pos,
              status: "early_exit_requested",
              earlyExitReason: reason,
              earlyExitRequestedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            { forfeitAccruedYield: policy.forfeitAccruedYieldOnEarlyExit },
          );
          memoryPositions.set(id, updated);
          return res.json(updated);
        }

        const { rows } = await pool.query(
          `SELECT * FROM fixed_term_positions WHERE id = $1 AND user_id = $2`,
          [id, user.id],
        );
        if (rows.length === 0) return res.status(404).json({ message: "Position not found." });
        const pos = enrichPosition(rows[0], { forfeitAccruedYield: policy.forfeitAccruedYieldOnEarlyExit });
        if (pos.lockedByAdmin || !pos.earlyWithdrawalAllowed) {
          return res.status(403).json({ message: "Early withdrawal is not permitted on this locked investment. Please contact your advisor." });
        }
        if (pos.status !== "active") {
          return res.status(400).json({ message: `Early exit cannot be requested while status is "${pos.status}".` });
        }
        const holdErr = enforceMinHold(pos.startDate);
        if (holdErr) return res.status(400).json({ message: holdErr });
        await pool.query(
          `UPDATE fixed_term_positions
           SET status = 'early_exit_requested',
               early_exit_reason = $1,
               early_exit_requested_at = NOW(),
               updated_at = NOW()
           WHERE id = $2`,
          [reason, id],
        );
        await audit(pool, user.id, "fixed_term_early_exit_requested", {
          req,
          category: "money_movement",
          actorType: "client",
          actorLabel: user.clientRef || user.name,
          targetClientRef: user.clientRef ?? null,
          metadata: { positionId: id, reason },
        });
        const list = await listClientFixedTermPositions(pool, user.id);
        res.json(list.find((p) => p.id === id));
      } catch (err: any) {
        if (err instanceof z.ZodError) {
          return res.status(400).json({ message: err.issues[0]?.message || "Invalid request." });
        }
        res.status(err?.status || 500).json({ message: err?.message || "Failed to submit early exit request." });
      }
    },
  );

  app.post(
    "/api/fixed-terms/positions/:id/redeem",
    requireAuth,
    guards.requireActivatedClient,
    guards.requireFundsAccess,
    guards.requireNoLiquidation,
    async (req, res) => {
      try {
        const user = req.user as User;
        const id = z.coerce.number().int().positive().parse(req.params.id);
        const { destinationAccountId } = z
          .object({ destinationAccountId: z.coerce.number().int().positive().optional() })
          .parse(req.body || {});
        const controls = await getEffectiveClientControls(pool, user.id);
        if (!controls.effective.canRedeemMaturedFixedTerms) {
          return res.status(403).json({ message: "Self-service maturity redemption is currently restricted. Contact your advisor." });
        }
        const redeemed = await redeemClientMaturedPosition(pool, user, id, destinationAccountId);
        res.json(redeemed);
      } catch (err: any) {
        res.status(err?.status || 500).json({ message: err?.message || "Failed to redeem matured fixed-term position." });
      }
    },
  );

  // ── Admin Routes (Full Control Over Everything) ──────────────────────────────
  app.get("/api/admin/early-release/settings", requireAdmin, async (_req, res) => {
    try {
      const settings = await getPlatformSettings(pool);
      res.json(settings.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load early-release policy." });
    }
  });

  app.patch("/api/admin/early-release/settings", requireAdmin, async (req, res) => {
    try {
      const patch = earlyReleasePolicySchema.partial().parse(req.body || {});
      const current = await getPlatformSettings(pool);
      const nextPolicy = earlyReleasePolicySchema.parse({
        ...(current.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY),
        ...patch,
      });
      const actor = staffLabel(req);
      await updatePlatformSettings(pool, { earlyReleasePolicy: nextPolicy }, actor);
      await recordComplianceAudit({
        req,
        actorType: "admin",
        actorLabel: actor,
        action: "admin_early_release_policy_updated",
        category: "admin_control",
        outcome: "success",
        metadata: {
          enabled: nextPolicy.enabled,
          defaultHoldingPenaltyPercent: nextPolicy.defaultHoldingPenaltyPercent,
          defaultPositionPenaltyPercent: nextPolicy.defaultPositionPenaltyPercent,
          holdingPenaltyMode: nextPolicy.holdingPenaltyMode,
          forfeitAccruedYieldOnEarlyExit: nextPolicy.forfeitAccruedYieldOnEarlyExit,
          minHoldDaysBeforeRequest: nextPolicy.minHoldDaysBeforeRequest,
        },
      });
      res.json({ ok: true, policy: nextPolicy });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid early-release policy settings." });
      }
      res.status(err?.status || 500).json({ message: err?.message || "Failed to update early-release policy." });
    }
  });

  app.get("/api/admin/fixed-terms/products", requireAdmin, async (_req, res) => {
    try {
      const products = await listFixedTermProducts(pool, { includeInactive: true });
      res.json(products);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load fixed-term products." });
    }
  });

  app.post("/api/admin/fixed-terms/products", requireAdmin, async (req, res) => {
    try {
      const parsed = fixedTermProductInputSchema.parse(req.body);
      const slug = parsed.slug || slugifyProductName(parsed.name, parsed.termMonths);
      const actor = staffLabel(req);

      if (!hasDatabaseConfig) {
        const id = memoryProductNextId++;
        const nowIso = new Date().toISOString();
        const product: FixedTermProduct = {
          id,
          slug,
          name: parsed.name,
          category: parsed.category,
          termMonths: parsed.termMonths,
          apyPercent: Number(parsed.apyPercent).toFixed(2),
          compounding: parsed.compounding,
          payoutFrequency: parsed.payoutFrequency,
          currency: parsed.currency,
          minAmount: Number(parsed.minAmount).toFixed(2),
          maxAmount: parsed.maxAmount != null ? Number(parsed.maxAmount).toFixed(2) : null,
          earlyWithdrawalAllowed: parsed.earlyWithdrawalAllowed,
          earlyPenaltyPercent: Number(parsed.earlyPenaltyPercent).toFixed(2),
          autoRenewAllowed: parsed.autoRenewAllowed,
          riskRating: parsed.riskRating,
          summary: parsed.summary,
          agreementText: parsed.agreementText,
          isActive: parsed.isActive,
          sortOrder: parsed.sortOrder,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        memoryProducts.set(id, product);
        return res.status(201).json(product);
      }

      const { rows } = await pool.query(
        `INSERT INTO fixed_term_products (
          slug, name, category, term_months, apy_percent, compounding, payout_frequency,
          currency, min_amount, max_amount, early_withdrawal_allowed, early_penalty_percent,
          auto_renew_allowed, risk_rating, summary, agreement_text, is_active, sort_order
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        RETURNING *`,
        [
          slug,
          parsed.name,
          parsed.category,
          parsed.termMonths,
          Number(parsed.apyPercent).toFixed(2),
          parsed.compounding,
          parsed.payoutFrequency,
          parsed.currency,
          Number(parsed.minAmount).toFixed(2),
          parsed.maxAmount != null ? Number(parsed.maxAmount).toFixed(2) : null,
          parsed.earlyWithdrawalAllowed,
          Number(parsed.earlyPenaltyPercent).toFixed(2),
          parsed.autoRenewAllowed,
          parsed.riskRating,
          parsed.summary,
          parsed.agreementText,
          parsed.isActive,
          parsed.sortOrder,
        ],
      );
      await recordComplianceAudit({
        req,
        actorType: "admin",
        actorLabel: actor,
        action: "admin_fixed_term_product_created",
        category: "admin_control",
        outcome: "success",
        metadata: { productId: rows[0].id, name: parsed.name, termMonths: parsed.termMonths },
      });
      res.status(201).json(mapProductRow(rows[0]));
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid product configuration." });
      }
      res.status(500).json({ message: err?.message || "Failed to create fixed-term product." });
    }
  });

  app.patch("/api/admin/fixed-terms/products/:id", requireAdmin, async (req, res) => {
    try {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const partial = fixedTermProductInputSchema.partial().parse(req.body);
      const actor = staffLabel(req);

      if (!hasDatabaseConfig) {
        const existing = memoryProducts.get(id);
        if (!existing) return res.status(404).json({ message: "Product not found." });
        const merged: FixedTermProduct = {
          ...existing,
          ...(partial.name !== undefined ? { name: partial.name } : {}),
          ...(partial.category !== undefined ? { category: partial.category } : {}),
          ...(partial.termMonths !== undefined ? { termMonths: partial.termMonths } : {}),
          ...(partial.apyPercent !== undefined ? { apyPercent: Number(partial.apyPercent).toFixed(2) } : {}),
          ...(partial.compounding !== undefined ? { compounding: partial.compounding } : {}),
          ...(partial.payoutFrequency !== undefined ? { payoutFrequency: partial.payoutFrequency } : {}),
          ...(partial.currency !== undefined ? { currency: partial.currency } : {}),
          ...(partial.minAmount !== undefined ? { minAmount: Number(partial.minAmount).toFixed(2) } : {}),
          ...(partial.maxAmount !== undefined ? { maxAmount: partial.maxAmount != null ? Number(partial.maxAmount).toFixed(2) : null } : {}),
          ...(partial.earlyWithdrawalAllowed !== undefined ? { earlyWithdrawalAllowed: partial.earlyWithdrawalAllowed } : {}),
          ...(partial.earlyPenaltyPercent !== undefined ? { earlyPenaltyPercent: Number(partial.earlyPenaltyPercent).toFixed(2) } : {}),
          ...(partial.autoRenewAllowed !== undefined ? { autoRenewAllowed: partial.autoRenewAllowed } : {}),
          ...(partial.riskRating !== undefined ? { riskRating: partial.riskRating } : {}),
          ...(partial.summary !== undefined ? { summary: partial.summary } : {}),
          ...(partial.agreementText !== undefined ? { agreementText: partial.agreementText } : {}),
          ...(partial.isActive !== undefined ? { isActive: partial.isActive } : {}),
          ...(partial.sortOrder !== undefined ? { sortOrder: partial.sortOrder } : {}),
          updatedAt: new Date().toISOString(),
        };
        memoryProducts.set(id, merged);
        return res.json(merged);
      }

      const { rows: existingRows } = await pool.query(`SELECT * FROM fixed_term_products WHERE id = $1`, [id]);
      if (existingRows.length === 0) return res.status(404).json({ message: "Product not found." });
      const cur = mapProductRow(existingRows[0]);
      const next = {
        name: partial.name ?? cur.name,
        category: partial.category ?? cur.category,
        termMonths: partial.termMonths ?? cur.termMonths,
        apyPercent: partial.apyPercent !== undefined ? Number(partial.apyPercent).toFixed(2) : cur.apyPercent,
        compounding: partial.compounding ?? cur.compounding,
        payoutFrequency: partial.payoutFrequency ?? cur.payoutFrequency,
        currency: partial.currency ?? cur.currency,
        minAmount: partial.minAmount !== undefined ? Number(partial.minAmount).toFixed(2) : cur.minAmount,
        maxAmount:
          partial.maxAmount !== undefined
            ? partial.maxAmount != null
              ? Number(partial.maxAmount).toFixed(2)
              : null
            : cur.maxAmount,
        earlyWithdrawalAllowed: partial.earlyWithdrawalAllowed ?? cur.earlyWithdrawalAllowed,
        earlyPenaltyPercent:
          partial.earlyPenaltyPercent !== undefined
            ? Number(partial.earlyPenaltyPercent).toFixed(2)
            : cur.earlyPenaltyPercent,
        autoRenewAllowed: partial.autoRenewAllowed ?? cur.autoRenewAllowed,
        riskRating: partial.riskRating ?? cur.riskRating,
        summary: partial.summary ?? cur.summary,
        agreementText: partial.agreementText ?? cur.agreementText,
        isActive: partial.isActive ?? cur.isActive,
        sortOrder: partial.sortOrder ?? cur.sortOrder,
      };
      const { rows } = await pool.query(
        `UPDATE fixed_term_products
         SET name=$1, category=$2, term_months=$3, apy_percent=$4, compounding=$5, payout_frequency=$6,
             currency=$7, min_amount=$8, max_amount=$9, early_withdrawal_allowed=$10, early_penalty_percent=$11,
             auto_renew_allowed=$12, risk_rating=$13, summary=$14, agreement_text=$15, is_active=$16,
             sort_order=$17, updated_at=NOW()
         WHERE id=$18 RETURNING *`,
        [
          next.name,
          next.category,
          next.termMonths,
          next.apyPercent,
          next.compounding,
          next.payoutFrequency,
          next.currency,
          next.minAmount,
          next.maxAmount,
          next.earlyWithdrawalAllowed,
          next.earlyPenaltyPercent,
          next.autoRenewAllowed,
          next.riskRating,
          next.summary,
          next.agreementText,
          next.isActive,
          next.sortOrder,
          id,
        ],
      );
      await recordComplianceAudit({
        req,
        actorType: "admin",
        actorLabel: actor,
        action: "admin_fixed_term_product_updated",
        category: "admin_control",
        outcome: "success",
        metadata: { productId: id, termMonths: next.termMonths, isActive: next.isActive },
      });
      res.json(mapProductRow(rows[0]));
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid update payload." });
      }
      res.status(500).json({ message: err?.message || "Failed to update fixed-term product." });
    }
  });

  app.delete("/api/admin/fixed-terms/products/:id", requireAdmin, async (req, res) => {
    try {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const actor = staffLabel(req);
      if (!hasDatabaseConfig) {
        if (!memoryProducts.has(id)) return res.status(404).json({ message: "Product not found." });
        memoryProducts.delete(id);
        return res.json({ ok: true });
      }
      const { rowCount } = await pool.query(`DELETE FROM fixed_term_products WHERE id = $1`, [id]);
      if (!rowCount) return res.status(404).json({ message: "Product not found." });
      await recordComplianceAudit({
        req,
        actorType: "admin",
        actorLabel: actor,
        action: "admin_fixed_term_product_deleted",
        category: "admin_control",
        outcome: "success",
        metadata: { productId: id },
      });
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to delete product." });
    }
  });

  app.get("/api/admin/fixed-terms/positions", requireAdmin, async (req, res) => {
    try {
      const userId = req.query.userId ? z.coerce.number().int().positive().parse(req.query.userId) : undefined;
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const positions = await listAllFixedTermPositions(pool, { userId, status });
      res.json(positions);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load fixed-term positions." });
    }
  });

  app.post("/api/admin/fixed-terms/positions", requireAdmin, async (req, res) => {
    try {
      const schema = z.object({
        userId: z.coerce.number().int().positive(),
        accountId: z.coerce.number().int().positive().nullable().optional().default(null),
        productId: z.coerce.number().int().positive().nullable().optional().default(null),
        productName: z.string().trim().min(2).max(120),
        category: z.enum(FIXED_TERM_CATEGORIES).default("term_deposit"),
        currency: z.string().trim().min(3).max(6).default("CAD"),
        principalAmount: z.union([z.string(), z.number()]).transform((v) => String(v)),
        apyPercent: z.union([z.string(), z.number()]).transform((v) => Number(v).toFixed(2)),
        termMonths: z.coerce.number().int().min(MIN_FIXED_TERM_MONTHS).max(MAX_FIXED_TERM_MONTHS),
        compounding: z.enum(FIXED_TERM_COMPOUNDING_MODES).default("annual"),
        payoutOverride: z.union([z.string(), z.number(), z.null()]).optional().default(null),
        earlyWithdrawalAllowed: z.boolean().default(false),
        earlyPenaltyPercent: z.union([z.string(), z.number()]).optional().default("2.50").transform((v) => Number(v).toFixed(2)),
        autoRenew: z.boolean().default(false),
        lockedByAdmin: z.boolean().default(false),
        status: z.enum(FIXED_TERM_POSITION_STATUSES).default("active"),
        startDate: z.string().optional(),
        maturityDate: z.string().optional(),
        adminNotes: z.string().max(1000).nullable().optional().default(null),
        agreementSnapshot: z.string().max(4000).nullable().optional().default(null),
        debitAccount: z.boolean().default(false),
        notifyClient: z.boolean().default(true),
      });
      const parsed = schema.parse(req.body);
      const payoutOverride =
        parsed.payoutOverride !== null && parsed.payoutOverride !== undefined && String(parsed.payoutOverride).trim() !== ""
          ? Number(parsed.payoutOverride).toFixed(2)
          : null;
      const created = await adminCreateFixedTermPosition(
        pool,
        { ...parsed, payoutOverride },
        staffLabel(req),
      );
      res.status(201).json(created);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid position payload." });
      }
      res.status(err?.status || 500).json({ message: err?.message || "Failed to create position." });
    }
  });

  app.patch("/api/admin/fixed-terms/positions/:id", requireAdmin, async (req, res) => {
    try {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const actor = staffLabel(req);
      const schema = z.object({
        productName: z.string().trim().min(2).max(120).optional(),
        category: z.enum(FIXED_TERM_CATEGORIES).optional(),
        currency: z.string().trim().min(3).max(6).optional(),
        accountId: z.coerce.number().int().positive().nullable().optional(),
        principalAmount: z.union([z.string(), z.number()]).optional(),
        apyPercent: z.union([z.string(), z.number()]).optional(),
        termMonths: z.coerce.number().int().min(MIN_FIXED_TERM_MONTHS).max(MAX_FIXED_TERM_MONTHS).optional(),
        compounding: z.enum(FIXED_TERM_COMPOUNDING_MODES).optional(),
        payoutOverride: z.union([z.string(), z.number(), z.null()]).optional(),
        earlyWithdrawalAllowed: z.boolean().optional(),
        earlyPenaltyPercent: z.union([z.string(), z.number()]).optional(),
        autoRenew: z.boolean().optional(),
        lockedByAdmin: z.boolean().optional(),
        status: z.enum(FIXED_TERM_POSITION_STATUSES).optional(),
        startDate: z.string().optional(),
        maturityDate: z.string().optional(),
        recalculateMaturityFromTerm: z.boolean().optional(),
        adminNotes: z.string().max(1000).nullable().optional(),
        agreementSnapshot: z.string().max(4000).nullable().optional(),
        notifyClient: z.boolean().optional(),
      });
      const patch = schema.parse(req.body);

      if (!hasDatabaseConfig) {
        const existing = memoryPositions.get(id);
        if (!existing) return res.status(404).json({ message: "Position not found." });
        const nextStart = patch.startDate ? new Date(patch.startDate).toISOString() : existing.startDate;
        const nextTerm = patch.termMonths ?? existing.termMonths;
        let nextMat = existing.maturityDate;
        if (patch.maturityDate) {
          nextMat = new Date(patch.maturityDate).toISOString();
        } else if (patch.recalculateMaturityFromTerm || patch.termMonths !== undefined || patch.startDate !== undefined) {
          nextMat = addMonthsUtc(new Date(nextStart), nextTerm).toISOString();
        }
        const nextPrincipal =
          patch.principalAmount !== undefined ? Number(patch.principalAmount).toFixed(2) : existing.principalAmount;
        const nextOverride =
          patch.payoutOverride !== undefined
            ? patch.payoutOverride === null || String(patch.payoutOverride).trim() === ""
              ? null
              : Number(patch.payoutOverride).toFixed(2)
            : existing.payoutOverride;
        const updated = enrichPosition({
          ...existing,
          ...(patch.productName !== undefined ? { productName: patch.productName } : {}),
          ...(patch.category !== undefined ? { category: patch.category } : {}),
          ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
          ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
          principalAmount: nextPrincipal,
          apyPercent: patch.apyPercent !== undefined ? Number(patch.apyPercent).toFixed(2) : existing.apyPercent,
          termMonths: nextTerm,
          compounding: patch.compounding ?? existing.compounding,
          payoutOverride: nextOverride,
          earlyWithdrawalAllowed: patch.earlyWithdrawalAllowed ?? existing.earlyWithdrawalAllowed,
          earlyPenaltyPercent:
            patch.earlyPenaltyPercent !== undefined
              ? Number(patch.earlyPenaltyPercent).toFixed(2)
              : existing.earlyPenaltyPercent,
          autoRenew: patch.autoRenew ?? existing.autoRenew,
          lockedByAdmin: patch.lockedByAdmin ?? existing.lockedByAdmin,
          status: patch.status ?? existing.status,
          startDate: nextStart,
          maturityDate: nextMat,
          adminNotes: patch.adminNotes !== undefined ? patch.adminNotes : existing.adminNotes,
          agreementSnapshot:
            patch.agreementSnapshot !== undefined ? patch.agreementSnapshot : existing.agreementSnapshot,
          updatedByStaffName: actor,
          updatedAt: new Date().toISOString(),
        });
        memoryPositions.set(id, updated);
        return res.json(updated);
      }

      const { rows } = await pool.query(`SELECT * FROM fixed_term_positions WHERE id = $1`, [id]);
      if (rows.length === 0) return res.status(404).json({ message: "Position not found." });
      const cur = enrichPosition(rows[0]);

      const nextStartDt = patch.startDate ? new Date(patch.startDate) : new Date(cur.startDate);
      const nextTermMonths = patch.termMonths ?? cur.termMonths;
      let nextMatDt = new Date(cur.maturityDate);
      if (patch.maturityDate) {
        nextMatDt = new Date(patch.maturityDate);
      } else if (patch.recalculateMaturityFromTerm || patch.termMonths !== undefined || patch.startDate !== undefined) {
        nextMatDt = addMonthsUtc(nextStartDt, nextTermMonths);
      }

      const nextPrincipal =
        patch.principalAmount !== undefined
          ? validatePositiveAmount(String(patch.principalAmount), { label: "Principal amount" })
          : null;
      if (nextPrincipal && !nextPrincipal.valid) {
        return res.status(400).json({ message: nextPrincipal.message });
      }

      const nextOverride =
        patch.payoutOverride !== undefined
          ? patch.payoutOverride === null || String(patch.payoutOverride).trim() === ""
            ? null
            : Number(patch.payoutOverride).toFixed(2)
          : cur.payoutOverride;

      await pool.query(
        `UPDATE fixed_term_positions
         SET product_name=$1, category=$2, currency=$3, account_id=$4, principal_amount=$5,
             apy_percent=$6, term_months=$7, compounding=$8, payout_override=$9,
             early_withdrawal_allowed=$10, early_penalty_percent=$11, auto_renew=$12,
             locked_by_admin=$13, status=$14, start_date=$15, maturity_date=$16,
             admin_notes=$17, agreement_snapshot=$18, updated_by_staff_name=$19, updated_at=NOW()
         WHERE id=$20`,
        [
          patch.productName ?? cur.productName,
          patch.category ?? cur.category,
          patch.currency ?? cur.currency,
          patch.accountId !== undefined ? patch.accountId : cur.accountId,
          nextPrincipal ? nextPrincipal.canonical : cur.principalAmount,
          patch.apyPercent !== undefined ? Number(patch.apyPercent).toFixed(2) : cur.apyPercent,
          nextTermMonths,
          patch.compounding ?? cur.compounding,
          nextOverride,
          patch.earlyWithdrawalAllowed ?? cur.earlyWithdrawalAllowed,
          patch.earlyPenaltyPercent !== undefined
            ? Number(patch.earlyPenaltyPercent).toFixed(2)
            : cur.earlyPenaltyPercent,
          patch.autoRenew ?? cur.autoRenew,
          patch.lockedByAdmin ?? cur.lockedByAdmin,
          patch.status ?? cur.status,
          nextStartDt,
          nextMatDt,
          patch.adminNotes !== undefined ? patch.adminNotes : cur.adminNotes,
          patch.agreementSnapshot !== undefined ? patch.agreementSnapshot : cur.agreementSnapshot,
          actor,
          id,
        ],
      );

      await recordComplianceAudit({
        req,
        targetUserId: cur.userId,
        actorType: "admin",
        actorLabel: actor,
        action: "admin_fixed_term_updated",
        category: "admin_control",
        outcome: "success",
        metadata: { positionId: id, status: patch.status ?? cur.status, termMonths: nextTermMonths },
      });

      if (patch.notifyClient) {
        const { rows: uRows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [cur.userId]);
        if (uRows[0]) {
          await dispatchNotificationToClient(pool, uRows[0], {
            channels: ["in_app", "email"],
            category: "account",
            priority: "normal",
            templateKey: "fixed_term_updated",
            subject: `Fixed-Term Terms Updated · ${patch.productName ?? cur.productName}`,
            body: `Your fixed-term position FT-${id} (${patch.productName ?? cur.productName}) has been updated by administration. Review the current maturity date and terms in your Fixed-Term Investments portal.`,
            reference: `FT-${id}`,
            sentByStaffName: actor,
          }).catch(() => {});
        }
      }

      const list = await listAllFixedTermPositions(pool, { userId: cur.userId });
      res.json(list.find((p) => p.id === id));
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid update payload." });
      }
      res.status(err?.status || 500).json({ message: err?.message || "Failed to update position." });
    }
  });

  app.post("/api/admin/fixed-terms/positions/:id/release", requireAdmin, async (req, res) => {
    try {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const body = z
        .object({
          mode: z.enum(["maturity", "early_exit", "custom"]).default("maturity"),
          destinationAccountId: z.coerce.number().int().positive().nullable().optional(),
          customPayoutAmount: z.union([z.string(), z.number(), z.null()]).optional().transform((v) => (v == null ? null : String(v))),
          waivePenalty: z.boolean().optional().default(false),
          penaltyPercentOverride: z.coerce.number().finite().min(0).max(100).nullable().optional(),
          forfeitAccruedYield: z.boolean().optional(),
          adminNotes: z.string().max(1000).nullable().optional(),
          notifyClient: z.boolean().optional().default(true),
          channels: z.array(z.enum(EARLY_RELEASE_NOTIFICATION_CHANNELS)).optional(),
        })
        .parse(req.body || {});
      const released = await adminReleaseFixedTermPosition(pool, id, body, staffLabel(req));
      res.json(released);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid release payload." });
      }
      res.status(err?.status || 500).json({ message: err?.message || "Failed to release fixed-term position." });
    }
  });

  app.post("/api/admin/fixed-terms/positions/:id/reject-early-exit", requireAdmin, async (req, res) => {
    try {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const { reason, notifyClient, channels } = z
        .object({
          reason: z.string().trim().max(500).optional(),
          notifyClient: z.boolean().optional().default(true),
          channels: z.array(z.enum(EARLY_RELEASE_NOTIFICATION_CHANNELS)).optional(),
        })
        .parse(req.body || {});
      const actor = staffLabel(req);
      const settings = await getPlatformSettings(pool).catch(() => null);
      const policy: EarlyReleasePolicySettings =
        settings?.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;
      const resolvedReason =
        reason && reason.trim().length > 0 ? reason.trim() : policy.defaultDeclineNote;
      const chosenChannels =
        channels && channels.length > 0 ? channels : policy.defaultDeclineChannels;

      if (!hasDatabaseConfig) {
        const pos = memoryPositions.get(id);
        if (!pos) return res.status(404).json({ message: "Position not found." });
        const updated = enrichPosition(
          {
            ...pos,
            status: "active",
            adminNotes: resolvedReason,
            updatedByStaffName: actor,
            updatedAt: new Date().toISOString(),
          },
          { forfeitAccruedYield: policy.forfeitAccruedYieldOnEarlyExit },
        );
        memoryPositions.set(id, updated);
        if (notifyClient) {
          const clientUser = memoryContext?.users.get(pos.userId);
          if (clientUser) {
            await dispatchNotificationToClient(pool, clientUser, {
              channels: chosenChannels,
              category: "account",
              priority: "high",
              templateKey: "fixed_term_early_exit_declined",
              subject: `Early Exit Request Declined · ${pos.productName}`,
              body: `Your early redemption request for "${pos.productName}" (FT-${id}) could not be approved. Reason: ${resolvedReason}. Your position remains active until ${new Date(pos.maturityDate).toLocaleDateString("en-CA")}.`,
              reference: `FT-${id}`,
              sentByStaffName: "Veritas Support",
            }).catch(() => {});
          }
        }
        return res.json(updated);
      }

      const { rows } = await pool.query(`SELECT * FROM fixed_term_positions WHERE id = $1`, [id]);
      if (rows.length === 0) return res.status(404).json({ message: "Position not found." });
      const cur = enrichPosition(rows[0], { forfeitAccruedYield: policy.forfeitAccruedYieldOnEarlyExit });
      await pool.query(
        `UPDATE fixed_term_positions
         SET status = 'active', admin_notes = $1, updated_by_staff_name = $2, updated_at = NOW()
         WHERE id = $3`,
        [resolvedReason, actor, id],
      );
      await recordComplianceAudit({
        req,
        targetUserId: cur.userId,
        actorType: "admin",
        actorLabel: actor,
        action: "admin_fixed_term_early_exit_rejected",
        category: "admin_control",
        outcome: "success",
        metadata: { positionId: id, reason: resolvedReason },
      });
      if (notifyClient) {
        const { rows: uRows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [cur.userId]);
        if (uRows[0]) {
          await dispatchNotificationToClient(pool, uRows[0], {
            channels: chosenChannels,
            category: "account",
            priority: "high",
            templateKey: "fixed_term_early_exit_declined",
            subject: `Early Exit Request Declined · ${cur.productName}`,
            body: `Your early redemption request for "${cur.productName}" (FT-${id}) could not be approved. Reason: ${resolvedReason}. Your position remains active until ${new Date(cur.maturityDate).toLocaleDateString("en-CA")}.`,
            reference: `FT-${id}`,
            sentByStaffName: "Veritas Support",
          }).catch(() => {});
        }
      }
      const list = await listAllFixedTermPositions(pool, { userId: cur.userId });
      res.json(list.find((p) => p.id === id));
    } catch (err: any) {
      res.status(err?.status || 500).json({ message: err?.message || "Failed to decline early exit request." });
    }
  });

  app.delete("/api/admin/fixed-terms/positions/:id", requireAdmin, async (req, res) => {
    try {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const refundAccount = req.query.refundAccount === "true" || req.body?.refundAccount === true;
      const actor = staffLabel(req);

      if (!hasDatabaseConfig) {
        const pos = memoryPositions.get(id);
        if (!pos) return res.status(404).json({ message: "Position not found." });
        if (refundAccount && pos.accountId && ["active", "paused", "early_exit_requested", "matured"].includes(pos.status)) {
          const acc = memoryContext?.accounts.get(pos.accountId);
          if (acc && acc.userId === pos.userId) {
            acc.balance = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + moneyToCents(pos.principalAmount));
          }
        }
        memoryPositions.delete(id);
        return res.json({ ok: true, refunded: refundAccount });
      }

      const c = await pool.connect();
      let userIdForAudit: number | null = null;
      let refunded = false;
      try {
        await c.query("BEGIN");
        const { rows } = await c.query(`SELECT * FROM fixed_term_positions WHERE id = $1 FOR UPDATE`, [id]);
        if (rows.length === 0) {
          throw Object.assign(new Error("Fixed-term position not found."), { status: 404 });
        }
        const pos = enrichPosition(rows[0]);
        userIdForAudit = pos.userId;
        if (refundAccount && pos.accountId && ["active", "paused", "early_exit_requested", "matured"].includes(pos.status)) {
          const { rows: accRows } = await c.query(
            `SELECT * FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
            [pos.accountId, pos.userId],
          );
          if (accRows.length > 0) {
            const acc = accRows[0];
            const refundCents = moneyToCents(pos.principalAmount);
            const nextBal = centsToMoney(moneyToCents(String(acc.balance ?? "0")) + refundCents);
            await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBal, acc.id]);
            const { rows: tRows } = await c.query(
              `INSERT INTO transactions (
                from_account_id, to_account_id, amount, description, transaction_type, status,
                entry_origin, created_by_staff_name, approved_by_staff_name, approved_at, audit_reason, is_demo
              ) VALUES (NULL, $1, $2, $3, 'fee_refund', 'completed', 'staff', $4, $4, NOW(), $5, FALSE)
              RETURNING id`,
              [
                acc.id,
                pos.principalAmount,
                `Fixed-Term Cancelled & Principal Refunded · ${pos.productName}`,
                actor,
                `Admin voided/deleted FT-${id} with principal refund`,
              ],
            );
            await c.query(`SELECT record_cash_posting($1, $2)`, [tRows[0].id, acc.id]);
            refunded = true;
          }
        }
        await c.query(`DELETE FROM fixed_term_positions WHERE id = $1`, [id]);
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }

      if (userIdForAudit) {
        await recordComplianceAudit({
          req,
          targetUserId: userIdForAudit,
          actorType: "admin",
          actorLabel: actor,
          action: "admin_fixed_term_deleted",
          category: "admin_control",
          outcome: "success",
          metadata: { positionId: id, refunded },
        });
      }
      res.json({ ok: true, refunded });
    } catch (err: any) {
      res.status(err?.status || 500).json({ message: err?.message || "Failed to delete position." });
    }
  });

  const mapInvestmentHoldingRow = (r: any) => ({
    id: Number(r.id),
    accountId: Number(r.account_id ?? r.accountId),
    symbol: String(r.symbol),
    shares: String(r.shares),
    purchasePrice: String(r.purchase_price ?? r.purchasePrice),
    currentPrice:
      r.current_price != null
        ? String(r.current_price)
        : r.currentPrice != null
          ? String(r.currentPrice)
          : null,
    fixedTermProductId:
      r.fixed_term_product_id != null
        ? Number(r.fixed_term_product_id)
        : r.fixedTermProductId != null
          ? Number(r.fixedTermProductId)
          : null,
    fixedTermLabel: r.fixed_term_label ?? r.fixedTermLabel ?? null,
    fixedTermMonths:
      r.fixed_term_months != null
        ? Number(r.fixed_term_months)
        : r.fixedTermMonths != null
          ? Number(r.fixedTermMonths)
          : null,
    fixedTermApy:
      r.fixed_term_apy != null
        ? String(r.fixed_term_apy)
        : r.fixedTermApy != null
          ? String(r.fixedTermApy)
          : null,
    fixedTermStartDate: r.fixed_term_start_date ?? r.fixedTermStartDate ?? null,
    fixedTermMaturityDate: r.fixed_term_maturity_date ?? r.fixedTermMaturityDate ?? null,
    fixedTermLocked: Boolean(r.fixed_term_locked ?? r.fixedTermLocked),
    fixedTermAdminNotes: r.fixed_term_admin_notes ?? r.fixedTermAdminNotes ?? null,
    fixedTermAgreedAt: r.fixed_term_agreed_at ?? r.fixedTermAgreedAt ?? null,
    earlyReleaseStatus: r.early_release_status ?? r.earlyReleaseStatus ?? "none",
    earlyReleaseReason: r.early_release_reason ?? r.earlyReleaseReason ?? null,
    earlyReleaseRequestedAt: r.early_release_requested_at ?? r.earlyReleaseRequestedAt ?? null,
    earlyReleaseReviewedAt: r.early_release_reviewed_at ?? r.earlyReleaseReviewedAt ?? null,
    earlyReleaseReviewedBy: r.early_release_reviewed_by ?? r.earlyReleaseReviewedBy ?? null,
    earlyReleaseDecisionReason: r.early_release_decision_reason ?? r.earlyReleaseDecisionReason ?? null,
    earlyWithdrawalAllowed:
      r.early_withdrawal_allowed !== undefined
        ? Boolean(r.early_withdrawal_allowed)
        : r.earlyWithdrawalAllowed !== undefined
          ? Boolean(r.earlyWithdrawalAllowed)
          : true,
    earlyPenaltyPercent:
      r.early_penalty_percent != null
        ? String(r.early_penalty_percent)
        : r.earlyPenaltyPercent != null
          ? String(r.earlyPenaltyPercent)
          : "2.50",
    earlyReleasePenaltyWaived: Boolean(
      r.early_release_penalty_waived ?? r.earlyReleasePenaltyWaived ?? false,
    ),
    earlyReleasePenaltyAmount:
      r.early_release_penalty_amount != null
        ? String(r.early_release_penalty_amount)
        : r.earlyReleasePenaltyAmount != null
          ? String(r.earlyReleasePenaltyAmount)
          : null,
    earlyReleasePenaltyCurrency:
      r.early_release_penalty_currency ?? r.earlyReleasePenaltyCurrency ?? null,
    createdAt: r.created_at ?? r.createdAt,
  });

  app.patch("/api/admin/investments/:id/fixed-term", requireAdmin, async (req, res) => {
    try {
      const investmentId = z.coerce.number().int().positive().parse(req.params.id);
      const actor = staffLabel(req);
      const bodySchema = z.object({
        clearFixedTerm: z.boolean().optional().default(false),
        fixedTermProductId: z.coerce.number().int().positive().nullable().optional(),
        fixedTermLabel: z.string().trim().min(2).max(120).optional(),
        fixedTermMonths: z.coerce
          .number()
          .int()
          .min(MIN_FIXED_TERM_MONTHS, `Fixed term must be at least ${MIN_FIXED_TERM_MONTHS} months.`)
          .max(MAX_FIXED_TERM_MONTHS)
          .optional(),
        fixedTermApy: z.union([z.string(), z.number(), z.null()]).optional(),
        fixedTermStartDate: z.string().optional(),
        fixedTermMaturityDate: z.string().optional(),
        recalculateMaturityFromTerm: z.boolean().optional().default(false),
        fixedTermLocked: z.boolean().optional(),
        fixedTermAdminNotes: z.string().max(1000).nullable().optional(),
        earlyWithdrawalAllowed: z.boolean().optional(),
        earlyPenaltyPercent: z.coerce.number().finite().min(0).max(100).optional(),
        notifyClient: z.boolean().optional().default(false),
      });
      const input = bodySchema.parse(req.body || {});
      const settings = await getPlatformSettings(pool).catch(() => null);
      const policy: EarlyReleasePolicySettings =
        settings?.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;

      if (!hasDatabaseConfig) {
        if (!memoryContext?.investments) {
          return res.status(501).json({ message: "Holding fixed-term persistence requires database configuration." });
        }
        const existing = memoryContext.investments.get(investmentId);
        if (!existing) {
          return res.status(404).json({ message: "Investment holding not found." });
        }
        const acc = memoryContext.accounts.get(Number(existing.accountId));
        const targetUserId = acc ? Number(acc.userId) : null;
        const accName = acc ? accountLabel(acc) : "Investment Account";
        const nowIso = new Date().toISOString();

        let updated: any;
        if (input.clearFixedTerm) {
          const approvePending = existing.earlyReleaseStatus === "requested";
          updated = {
            ...existing,
            fixedTermProductId: null,
            fixedTermLabel: null,
            fixedTermMonths: null,
            fixedTermApy: null,
            fixedTermStartDate: null,
            fixedTermMaturityDate: null,
            fixedTermLocked: false,
            fixedTermAdminNotes: input.fixedTermAdminNotes !== undefined ? input.fixedTermAdminNotes : null,
            fixedTermAgreedAt: null,
            earlyWithdrawalAllowed: input.earlyWithdrawalAllowed ?? true,
            earlyPenaltyPercent:
              input.earlyPenaltyPercent !== undefined
                ? Number(input.earlyPenaltyPercent).toFixed(2)
                : existing.earlyPenaltyPercent ?? Number(policy.defaultHoldingPenaltyPercent).toFixed(2),
            earlyReleaseStatus: approvePending ? "approved" : existing.earlyReleaseStatus ?? "none",
            earlyReleaseReviewedAt: approvePending ? nowIso : existing.earlyReleaseReviewedAt ?? null,
            earlyReleaseReviewedBy: approvePending ? actor : existing.earlyReleaseReviewedBy ?? null,
          };
        } else {
          const product = input.fixedTermProductId
            ? await getFixedTermProductById(pool, input.fixedTermProductId)
            : null;
          if (input.fixedTermProductId && !product) {
            return res.status(404).json({ message: "Selected fixed-term offering not found." });
          }
          const resolvedMonths =
            input.fixedTermMonths ??
            product?.termMonths ??
            (existing.fixedTermMonths != null ? Number(existing.fixedTermMonths) : null);
          if (resolvedMonths == null || resolvedMonths < MIN_FIXED_TERM_MONTHS) {
            return res.status(400).json({
              message: `Please specify a fixed term of at least ${MIN_FIXED_TERM_MONTHS} months or select a fixed-term offering.`,
            });
          }
          const resolvedLabel =
            input.fixedTermLabel ??
            product?.name ??
            existing.fixedTermLabel ??
            `${formatTermDurationLabel(resolvedMonths)} Fixed Term`;
          let resolvedApy: string | null =
            existing.fixedTermApy != null ? String(existing.fixedTermApy) : null;
          if (input.fixedTermApy !== undefined) {
            resolvedApy =
              input.fixedTermApy === null || String(input.fixedTermApy).trim() === ""
                ? null
                : Number(input.fixedTermApy).toFixed(2);
          } else if (product) {
            resolvedApy = product.apyPercent;
          }
          const startDt = input.fixedTermStartDate
            ? new Date(input.fixedTermStartDate)
            : existing.fixedTermStartDate
              ? new Date(existing.fixedTermStartDate)
              : new Date();
          if (Number.isNaN(startDt.getTime())) {
            return res.status(400).json({ message: "Invalid fixed-term start date." });
          }
          let maturityDt: Date;
          if (input.fixedTermMaturityDate) {
            maturityDt = new Date(input.fixedTermMaturityDate);
            if (Number.isNaN(maturityDt.getTime())) {
              return res.status(400).json({ message: "Invalid fixed-term maturity date." });
            }
          } else if (
            input.recalculateMaturityFromTerm ||
            !existing.fixedTermMaturityDate ||
            input.fixedTermMonths !== undefined ||
            input.fixedTermProductId !== undefined ||
            input.fixedTermStartDate !== undefined
          ) {
            maturityDt = addMonthsUtc(startDt, resolvedMonths);
          } else {
            maturityDt = new Date(existing.fixedTermMaturityDate);
          }
          const resolvedLocked =
            input.fixedTermLocked !== undefined
              ? input.fixedTermLocked
              : existing.fixedTermMonths == null
                ? true
                : Boolean(existing.fixedTermLocked);
          const resolvedEarlyAllowed =
            input.earlyWithdrawalAllowed !== undefined
              ? input.earlyWithdrawalAllowed
              : product
                ? product.earlyWithdrawalAllowed
                : existing.earlyWithdrawalAllowed ?? true;
          const resolvedPenaltyPct =
            input.earlyPenaltyPercent !== undefined
              ? Number(input.earlyPenaltyPercent).toFixed(2)
              : product
                ? product.earlyPenaltyPercent
                : existing.earlyPenaltyPercent ?? Number(policy.defaultHoldingPenaltyPercent).toFixed(2);
          const approvePendingOnUnlock = !resolvedLocked && existing.earlyReleaseStatus === "requested";

          updated = {
            ...existing,
            fixedTermProductId:
              input.fixedTermProductId !== undefined
                ? input.fixedTermProductId
                : existing.fixedTermProductId ?? null,
            fixedTermLabel: resolvedLabel,
            fixedTermMonths: resolvedMonths,
            fixedTermApy: resolvedApy,
            fixedTermStartDate: startDt.toISOString(),
            fixedTermMaturityDate: maturityDt.toISOString(),
            fixedTermLocked: resolvedLocked,
            fixedTermAdminNotes:
              input.fixedTermAdminNotes !== undefined
                ? input.fixedTermAdminNotes
                : existing.fixedTermAdminNotes ?? null,
            fixedTermAgreedAt: existing.fixedTermAgreedAt ?? nowIso,
            earlyWithdrawalAllowed: resolvedEarlyAllowed,
            earlyPenaltyPercent: resolvedPenaltyPct,
            earlyReleaseStatus: approvePendingOnUnlock ? "approved" : existing.earlyReleaseStatus ?? "none",
            earlyReleaseReviewedAt: approvePendingOnUnlock ? nowIso : existing.earlyReleaseReviewedAt ?? null,
            earlyReleaseReviewedBy: approvePendingOnUnlock ? actor : existing.earlyReleaseReviewedBy ?? null,
          };
        }

        memoryContext.investments.set(investmentId, updated);
        if (input.notifyClient && targetUserId) {
          const clientUser = memoryContext.users.get(targetUserId);
          if (clientUser) {
            await dispatchNotificationToClient(pool, clientUser, {
              channels: ["in_app", "email"],
              category: "account",
              priority: "normal",
              templateKey: "holding_fixed_term_updated",
              subject: input.clearFixedTerm
                ? `Fixed-Term Lock Removed · ${existing.symbol}`
                : `Fixed-Term Terms Updated · ${existing.symbol}`,
              body: input.clearFixedTerm
                ? `Veritas Support has removed the fixed-term custody lock on your ${existing.symbol} holding in ${accName}.`
                : `Veritas Support updated the fixed-term schedule on your ${existing.symbol} holding (${updated.fixedTermLabel}).`,
              accountName: accName,
              reference: `INV-${investmentId}`,
              sentByStaffName: "Veritas Support",
            }).catch(() => {});
          }
        }
        return res.json({ ok: true, investment: mapInvestmentHoldingRow(updated) });
      }

      const { rows: invRows } = await pool.query(
        `SELECT i.*, a.user_id, COALESCE(NULLIF(a.display_name, ''), a.account_type) AS account_label
         FROM investments i
         JOIN accounts a ON a.id = i.account_id
         WHERE i.id = $1`,
        [investmentId],
      );
      if (invRows.length === 0) {
        return res.status(404).json({ message: "Investment holding not found." });
      }
      const existing = invRows[0];
      const targetUserId = Number(existing.user_id);

      let updatedRow: any;
      if (input.clearFixedTerm) {
        const approvePending = existing.early_release_status === "requested";
        const clearedPenaltyPct =
          input.earlyPenaltyPercent !== undefined
            ? Number(input.earlyPenaltyPercent).toFixed(2)
            : existing.early_penalty_percent != null
              ? String(existing.early_penalty_percent)
              : Number(policy.defaultHoldingPenaltyPercent).toFixed(2);
        const { rows } = await pool.query(
          `UPDATE investments
           SET fixed_term_product_id = NULL,
               fixed_term_label = NULL,
               fixed_term_months = NULL,
               fixed_term_apy = NULL,
               fixed_term_start_date = NULL,
               fixed_term_maturity_date = NULL,
               fixed_term_locked = FALSE,
               fixed_term_admin_notes = $1,
               fixed_term_agreed_at = NULL,
               early_withdrawal_allowed = $5,
               early_penalty_percent = $6,
               early_release_status = CASE WHEN $3 THEN 'approved' ELSE early_release_status END,
               early_release_reviewed_at = CASE WHEN $3 THEN NOW() ELSE early_release_reviewed_at END,
               early_release_reviewed_by = CASE WHEN $3 THEN $4 ELSE early_release_reviewed_by END
           WHERE id = $2
           RETURNING *`,
          [
            input.fixedTermAdminNotes !== undefined ? input.fixedTermAdminNotes : null,
            investmentId,
            approvePending,
            actor,
            input.earlyWithdrawalAllowed ?? true,
            clearedPenaltyPct,
          ],
        );
        updatedRow = rows[0];
      } else {
        const product = input.fixedTermProductId
          ? await getFixedTermProductById(pool, input.fixedTermProductId)
          : null;
        if (input.fixedTermProductId && !product) {
          return res.status(404).json({ message: "Selected fixed-term offering not found." });
        }

        const resolvedMonths =
          input.fixedTermMonths ??
          product?.termMonths ??
          (existing.fixed_term_months != null ? Number(existing.fixed_term_months) : null);

        if (resolvedMonths == null || resolvedMonths < MIN_FIXED_TERM_MONTHS) {
          return res.status(400).json({
            message: `Please specify a fixed term of at least ${MIN_FIXED_TERM_MONTHS} months or select a fixed-term offering.`,
          });
        }

        const resolvedLabel =
          input.fixedTermLabel ??
          product?.name ??
          existing.fixed_term_label ??
          `${formatTermDurationLabel(resolvedMonths)} Fixed Term`;

        let resolvedApy: string | null =
          existing.fixed_term_apy != null ? String(existing.fixed_term_apy) : null;
        if (input.fixedTermApy !== undefined) {
          resolvedApy =
            input.fixedTermApy === null || String(input.fixedTermApy).trim() === ""
              ? null
              : Number(input.fixedTermApy).toFixed(2);
        } else if (product) {
          resolvedApy = product.apyPercent;
        }

        const startDt = input.fixedTermStartDate
          ? new Date(input.fixedTermStartDate)
          : existing.fixed_term_start_date
            ? new Date(existing.fixed_term_start_date)
            : new Date();
        if (Number.isNaN(startDt.getTime())) {
          return res.status(400).json({ message: "Invalid fixed-term start date." });
        }

        let maturityDt: Date;
        if (input.fixedTermMaturityDate) {
          maturityDt = new Date(input.fixedTermMaturityDate);
          if (Number.isNaN(maturityDt.getTime())) {
            return res.status(400).json({ message: "Invalid fixed-term maturity date." });
          }
        } else if (
          input.recalculateMaturityFromTerm ||
          !existing.fixed_term_maturity_date ||
          input.fixedTermMonths !== undefined ||
          input.fixedTermProductId !== undefined ||
          input.fixedTermStartDate !== undefined
        ) {
          maturityDt = addMonthsUtc(startDt, resolvedMonths);
        } else {
          maturityDt = new Date(existing.fixed_term_maturity_date);
        }

        const resolvedLocked =
          input.fixedTermLocked !== undefined
            ? input.fixedTermLocked
            : existing.fixed_term_months == null
              ? true
              : Boolean(existing.fixed_term_locked);

        const resolvedProductId =
          input.fixedTermProductId !== undefined
            ? input.fixedTermProductId
            : existing.fixed_term_product_id != null
              ? Number(existing.fixed_term_product_id)
              : null;

        const resolvedNotes =
          input.fixedTermAdminNotes !== undefined
            ? input.fixedTermAdminNotes
            : existing.fixed_term_admin_notes ?? null;

        const resolvedEarlyAllowed =
          input.earlyWithdrawalAllowed !== undefined
            ? input.earlyWithdrawalAllowed
            : product
              ? product.earlyWithdrawalAllowed
              : existing.early_withdrawal_allowed !== undefined
                ? Boolean(existing.early_withdrawal_allowed)
                : true;

        const resolvedPenaltyPct =
          input.earlyPenaltyPercent !== undefined
            ? Number(input.earlyPenaltyPercent).toFixed(2)
            : product
              ? product.earlyPenaltyPercent
              : existing.early_penalty_percent != null
                ? String(existing.early_penalty_percent)
                : Number(policy.defaultHoldingPenaltyPercent).toFixed(2);

        const approvePendingOnUnlock = !resolvedLocked && existing.early_release_status === "requested";
        const { rows } = await pool.query(
          `UPDATE investments
           SET fixed_term_product_id = $1,
               fixed_term_label = $2,
               fixed_term_months = $3,
               fixed_term_apy = $4,
               fixed_term_start_date = $5,
               fixed_term_maturity_date = $6,
               fixed_term_locked = $7,
               fixed_term_admin_notes = $8,
               fixed_term_agreed_at = COALESCE(fixed_term_agreed_at, NOW()),
               early_withdrawal_allowed = $12,
               early_penalty_percent = $13,
               early_release_status = CASE WHEN $10 THEN 'approved' ELSE early_release_status END,
               early_release_reviewed_at = CASE WHEN $10 THEN NOW() ELSE early_release_reviewed_at END,
               early_release_reviewed_by = CASE WHEN $10 THEN $11 ELSE early_release_reviewed_by END
           WHERE id = $9
           RETURNING *`,
          [
            resolvedProductId,
            resolvedLabel,
            resolvedMonths,
            resolvedApy,
            startDt,
            maturityDt,
            resolvedLocked,
            resolvedNotes,
            investmentId,
            approvePendingOnUnlock,
            actor,
            resolvedEarlyAllowed,
            resolvedPenaltyPct,
          ],
        );
        updatedRow = rows[0];
      }

      await recordComplianceAudit({
        req,
        targetUserId,
        actorType: "admin",
        actorLabel: actor,
        action: input.clearFixedTerm ? "admin_holding_fixed_term_cleared" : "admin_holding_fixed_term_updated",
        category: "admin_control",
        outcome: "success",
        metadata: {
          investmentId,
          symbol: existing.symbol,
          fixedTermMonths: updatedRow.fixed_term_months ?? null,
          fixedTermLocked: Boolean(updatedRow.fixed_term_locked),
          fixedTermMaturityDate: updatedRow.fixed_term_maturity_date ?? null,
          earlyWithdrawalAllowed: Boolean(updatedRow.early_withdrawal_allowed ?? true),
          earlyPenaltyPercent: String(updatedRow.early_penalty_percent ?? "2.50"),
        },
      });

      if (input.notifyClient) {
        const { rows: uRows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [targetUserId]);
        if (uRows[0]) {
          const matIso = updatedRow.fixed_term_maturity_date
            ? new Date(updatedRow.fixed_term_maturity_date).toISOString().slice(0, 10)
            : null;
          await dispatchNotificationToClient(pool, uRows[0], {
            channels: ["in_app", "email"],
            category: "account",
            priority: "normal",
            templateKey: "holding_fixed_term_updated",
            subject: input.clearFixedTerm
              ? `Fixed-Term Lock Removed · ${existing.symbol}`
              : `Fixed-Term Terms Updated · ${existing.symbol}`,
            body: input.clearFixedTerm
              ? `Veritas Support has removed the fixed-term custody lock on your ${existing.symbol} holding in ${existing.account_label}.`
              : `Veritas Support updated the fixed-term schedule on your ${existing.symbol} holding (${updatedRow.fixed_term_label}${matIso ? ` · Maturity ${matIso}` : ""}). Review the updated lock status on your Investments page.`,
            accountName: existing.account_label,
            reference: `INV-${investmentId}`,
            sentByStaffName: "Veritas Support",
          }).catch(() => {});
        }
      }

      res.json({ ok: true, investment: mapInvestmentHoldingRow(updatedRow) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid fixed-term update payload." });
      }
      res.status(err?.status || 500).json({ message: err?.message || "Failed to update holding fixed term." });
    }
  });

  app.patch("/api/admin/investments/:id/early-release-rules", requireAdmin, async (req, res) => {
    try {
      const investmentId = z.coerce.number().int().positive().parse(req.params.id);
      const actor = staffLabel(req);
      const input = z
        .object({
          earlyWithdrawalAllowed: z.boolean().optional(),
          earlyPenaltyPercent: z.coerce.number().finite().min(0).max(100).optional(),
          notifyClient: z.boolean().optional().default(false),
        })
        .parse(req.body || {});

      if (input.earlyWithdrawalAllowed === undefined && input.earlyPenaltyPercent === undefined) {
        return res.status(400).json({ message: "Provide earlyWithdrawalAllowed or earlyPenaltyPercent to update." });
      }

      if (!hasDatabaseConfig) {
        if (!memoryContext?.investments) {
          return res.status(501).json({ message: "Holding rule updates require database configuration." });
        }
        const existing = memoryContext.investments.get(investmentId);
        if (!existing) return res.status(404).json({ message: "Investment holding not found." });
        const acc = memoryContext.accounts.get(Number(existing.accountId));
        const targetUserId = acc ? Number(acc.userId) : null;
        const accName = acc ? accountLabel(acc) : "Investment Account";
        const updated = {
          ...existing,
          earlyWithdrawalAllowed:
            input.earlyWithdrawalAllowed !== undefined
              ? input.earlyWithdrawalAllowed
              : existing.earlyWithdrawalAllowed ?? true,
          earlyPenaltyPercent:
            input.earlyPenaltyPercent !== undefined
              ? Number(input.earlyPenaltyPercent).toFixed(2)
              : existing.earlyPenaltyPercent ?? "2.50",
        };
        memoryContext.investments.set(investmentId, updated);
        if (input.notifyClient && targetUserId) {
          const clientUser = memoryContext.users.get(targetUserId);
          if (clientUser) {
            await dispatchNotificationToClient(pool, clientUser, {
              channels: ["in_app", "email"],
              category: "account",
              priority: "normal",
              templateKey: "holding_early_release_rules_updated",
              subject: `Early Release Terms Updated · ${existing.symbol}`,
              body: `Veritas Support updated early-release terms for ${existing.symbol} in ${accName}: early release requests are ${updated.earlyWithdrawalAllowed ? "enabled" : "disabled"} with an exit fee of ${updated.earlyPenaltyPercent}%.`,
              accountName: accName,
              reference: `INV-${investmentId}`,
              sentByStaffName: "Veritas Support",
            }).catch(() => {});
          }
        }
        return res.json({ ok: true, investment: mapInvestmentHoldingRow(updated) });
      }

      const { rows: invRows } = await pool.query(
        `SELECT i.*, a.user_id, COALESCE(NULLIF(a.display_name, ''), a.account_type) AS account_label
         FROM investments i
         JOIN accounts a ON a.id = i.account_id
         WHERE i.id = $1`,
        [investmentId],
      );
      if (invRows.length === 0) {
        return res.status(404).json({ message: "Investment holding not found." });
      }
      const existing = invRows[0];
      const targetUserId = Number(existing.user_id);
      const nextAllowed =
        input.earlyWithdrawalAllowed !== undefined
          ? input.earlyWithdrawalAllowed
          : existing.early_withdrawal_allowed !== undefined
            ? Boolean(existing.early_withdrawal_allowed)
            : true;
      const nextPenalty =
        input.earlyPenaltyPercent !== undefined
          ? Number(input.earlyPenaltyPercent).toFixed(2)
          : existing.early_penalty_percent != null
            ? String(existing.early_penalty_percent)
            : "2.50";

      const { rows: updatedRows } = await pool.query(
        `UPDATE investments
         SET early_withdrawal_allowed = $1,
             early_penalty_percent = $2
         WHERE id = $3
         RETURNING *`,
        [nextAllowed, nextPenalty, investmentId],
      );
      const updatedRow = updatedRows[0];

      await recordComplianceAudit({
        req,
        targetUserId,
        actorType: "admin",
        actorLabel: actor,
        action: "admin_holding_early_release_rules_updated",
        category: "admin_control",
        outcome: "success",
        metadata: {
          investmentId,
          symbol: existing.symbol,
          earlyWithdrawalAllowed: nextAllowed,
          earlyPenaltyPercent: nextPenalty,
        },
      });

      if (input.notifyClient) {
        const { rows: uRows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [targetUserId]);
        if (uRows[0]) {
          await dispatchNotificationToClient(pool, uRows[0], {
            channels: ["in_app", "email"],
            category: "account",
            priority: "normal",
            templateKey: "holding_early_release_rules_updated",
            subject: `Early Release Terms Updated · ${existing.symbol}`,
            body: `Veritas Support updated early-release terms for ${existing.symbol} in ${existing.account_label}: early release requests are ${nextAllowed ? "enabled" : "disabled"} with an exit fee of ${nextPenalty}%.`,
            accountName: existing.account_label,
            reference: `INV-${investmentId}`,
            sentByStaffName: "Veritas Support",
          }).catch(() => {});
        }
      }

      res.json({ ok: true, investment: mapInvestmentHoldingRow(updatedRow) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid rule update payload." });
      }
      res.status(err?.status || 500).json({ message: err?.message || "Failed to update holding early release rules." });
    }
  });

  // Client self-service early-release request for a fixed-term locked holding
  app.post(
    "/api/investments/:id/request-early-release",
    requireAuth,
    guards.requireActivatedClient,
    guards.requireFundsAccess,
    async (req, res) => {
      try {
        const user = req.user as User;
        await rateLimit(`holding-early-release:${user.id}`, 20);
        const investmentId = z.coerce.number().int().positive().parse(req.params.id);
        const { reason: rawReason } = z
          .object({
            reason: z.string().trim().max(500, "Reason cannot exceed 500 characters.").optional().default(""),
          })
          .parse(req.body || {});

        const controls = await getEffectiveClientControls(pool, user.id);
        const policy: EarlyReleasePolicySettings =
          controls.platform.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;

        if (!policy.enabled) {
          return res.status(403).json({
            message: "Early release requests are currently paused platform-wide. Please contact Veritas Support.",
          });
        }
        if (!controls.effective.canRequestEarlyFixedTermExit) {
          return res.status(403).json({
            message: "Early release requests are currently disabled for your profile. Please contact Veritas Support.",
          });
        }
        if (policy.requireClientReason && rawReason.length < policy.minReasonLength) {
          return res.status(400).json({
            message: `Please explain why you are requesting early release (minimum ${policy.minReasonLength} characters).`,
          });
        }
        const reason = rawReason || "Early release requested under current policy.";

        const enforceMinHold = (startDateVal: string | Date | null | undefined) => {
          if (policy.minHoldDaysBeforeRequest <= 0 || !startDateVal) return null;
          const startMs = new Date(startDateVal).getTime();
          if (Number.isNaN(startMs)) return null;
          const eligibleAt = new Date(startMs + policy.minHoldDaysBeforeRequest * 86_400_000);
          if (Date.now() < eligibleAt.getTime()) {
            return `This holding must be held for at least ${policy.minHoldDaysBeforeRequest} day(s) before requesting early release (eligible ${eligibleAt.toISOString().slice(0, 10)}).`;
          }
          return null;
        };

        if (!hasDatabaseConfig) {
          const inv = memoryContext?.investments?.get(investmentId);
          if (!inv) {
            return res.status(404).json({ message: "Investment holding not found." });
          }
          const acc = memoryContext?.accounts.get(Number(inv.accountId));
          if (!acc || acc.userId !== user.id || acc.isHiddenFromClient) {
            return res.status(404).json({ message: "Investment holding not found." });
          }
          if (
            !isInvestmentFixedTermLocked({
              fixedTermLocked: Boolean(inv.fixedTermLocked),
              fixedTermMaturityDate: inv.fixedTermMaturityDate ? new Date(inv.fixedTermMaturityDate) : null,
            })
          ) {
            return res.status(400).json({ message: "This holding is not currently under an active fixed-term lock." });
          }
          if (inv.earlyWithdrawalAllowed === false) {
            return res.status(403).json({
              message: "Early release is not permitted on this holding under your current custody terms. Please contact Veritas Support.",
            });
          }
          if (inv.earlyReleaseStatus === "requested") {
            return res.status(400).json({
              message: "An early release request is already pending review for this holding.",
            });
          }
          const holdErr = enforceMinHold(inv.fixedTermStartDate);
          if (holdErr) return res.status(400).json({ message: holdErr });

          const nowIso = new Date().toISOString();
          const updated = {
            ...inv,
            earlyReleaseStatus: "requested",
            earlyReleaseReason: reason,
            earlyReleaseRequestedAt: nowIso,
            earlyReleaseReviewedAt: null,
            earlyReleaseReviewedBy: null,
            earlyReleaseDecisionReason: null,
          };
          memoryContext!.investments!.set(investmentId, updated);
          return res.json({ ok: true, investment: mapInvestmentHoldingRow(updated) });
        }

        const { rows: invRows } = await pool.query(
          `SELECT i.*, a.user_id, COALESCE(NULLIF(a.display_name, ''), a.account_type) AS account_label
           FROM investments i
           JOIN accounts a ON a.id = i.account_id
           WHERE i.id = $1
             AND a.user_id = $2
             AND COALESCE(a.is_hidden_from_client, FALSE) = FALSE`,
          [investmentId, user.id],
        );
        if (invRows.length === 0) {
          return res.status(404).json({ message: "Investment holding not found." });
        }
        const existing = invRows[0];
        if (
          !isInvestmentFixedTermLocked({
            fixedTermLocked: Boolean(existing.fixed_term_locked),
            fixedTermMaturityDate: existing.fixed_term_maturity_date
              ? new Date(existing.fixed_term_maturity_date)
              : null,
          })
        ) {
          return res.status(400).json({ message: "This holding is not currently under an active fixed-term lock." });
        }
        if (existing.early_withdrawal_allowed === false) {
          return res.status(403).json({
            message: "Early release is not permitted on this holding under your current custody terms. Please contact Veritas Support.",
          });
        }
        if (existing.early_release_status === "requested") {
          return res.status(400).json({
            message: "An early release request is already pending review for this holding.",
          });
        }
        const holdErr = enforceMinHold(existing.fixed_term_start_date);
        if (holdErr) return res.status(400).json({ message: holdErr });

        const { rows: updatedRows } = await pool.query(
          `UPDATE investments
           SET early_release_status = 'requested',
               early_release_reason = $1,
               early_release_requested_at = NOW(),
               early_release_reviewed_at = NULL,
               early_release_reviewed_by = NULL,
               early_release_decision_reason = NULL
           WHERE id = $2
           RETURNING *`,
          [reason, investmentId],
        );
        const updatedRow = updatedRows[0];

        await audit(pool, user.id, "holding_early_release_requested", {
          req,
          category: "money_movement",
          actorType: "client",
          actorLabel: user.clientRef || user.name,
          targetClientRef: user.clientRef ?? null,
          metadata: {
            investmentId,
            symbol: existing.symbol,
            shares: String(existing.shares),
            accountLabel: existing.account_label,
            reason,
          },
        });

        res.json({ ok: true, investment: mapInvestmentHoldingRow(updatedRow) });
      } catch (err: any) {
        if (err instanceof z.ZodError) {
          return res.status(400).json({ message: err.issues[0]?.message || "Invalid early release request." });
        }
        res.status(err?.status || 500).json({ message: err?.message || "Failed to submit early release request." });
      }
    },
  );

  // Admin decision on a holding's early-release request (approve & unlock OR decline)
  app.post("/api/admin/investments/:id/early-release-decision", requireAdmin, async (req, res) => {
    try {
      const investmentId = z.coerce.number().int().positive().parse(req.params.id);
      const actor = staffLabel(req);
      const {
        decision,
        reason,
        notifyClient,
        channels,
        penaltyPercent,
        waivePenalty,
        customPenaltyAmount,
        chargeAccount,
      } = z
        .object({
          decision: z.enum(["approve_unlock", "decline"]),
          reason: z.string().trim().max(600).optional(),
          notifyClient: z.boolean().optional().default(true),
          channels: z.array(z.enum(EARLY_RELEASE_NOTIFICATION_CHANNELS)).optional(),
          penaltyPercent: z.coerce.number().finite().min(0).max(100).optional(),
          waivePenalty: z.boolean().optional(),
          customPenaltyAmount: z.union([z.string(), z.number(), z.null()]).optional(),
          chargeAccount: z.boolean().optional(),
        })
        .parse(req.body || {});

      const settings = await getPlatformSettings(pool).catch(() => null);
      const policy: EarlyReleasePolicySettings =
        settings?.earlyReleasePolicy ?? DEFAULT_EARLY_RELEASE_POLICY;

      const resolvedReason =
        reason && reason.trim().length > 0
          ? reason.trim()
          : decision === "approve_unlock"
            ? policy.defaultApprovalNote
            : policy.defaultDeclineNote;

      const effectiveWaive =
        decision === "approve_unlock"
          ? waivePenalty ?? policy.holdingPenaltyMode === "waive_by_default"
          : false;

      const computePenalty = (invLike: {
        shares: string | number;
        currentPrice?: string | number | null;
        purchasePrice?: string | number | null;
        earlyPenaltyPercent?: string | number | null;
      }) => {
        const pct =
          penaltyPercent !== undefined
            ? Number(penaltyPercent)
            : Number(invLike.earlyPenaltyPercent ?? policy.defaultHoldingPenaltyPercent);
        if (decision !== "approve_unlock" || effectiveWaive) {
          return {
            pctStr: Number.isFinite(pct) ? pct.toFixed(2) : "0.00",
            penaltyCents: 0n,
            penaltyFormatted: "0.00",
          };
        }
        if (
          customPenaltyAmount !== undefined &&
          customPenaltyAmount !== null &&
          String(customPenaltyAmount).trim() !== ""
        ) {
          const parsedAmt = Number(String(customPenaltyAmount).trim());
          if (!Number.isFinite(parsedAmt) || parsedAmt < 0) {
            throw Object.assign(new Error("Custom penalty amount must be a valid non-negative number."), {
              status: 400,
            });
          }
          const canonical = parsedAmt.toFixed(2);
          return {
            pctStr: Number.isFinite(pct) ? pct.toFixed(2) : "0.00",
            penaltyCents: moneyToCents(canonical),
            penaltyFormatted: canonical,
          };
        }
        const unitPrice = invLike.currentPrice ?? invLike.purchasePrice ?? 0;
        const calc = calculateHoldingEarlyExitPenalty({
          shares: invLike.shares,
          unitPrice,
          penaltyPercent: pct,
        });
        return {
          pctStr: Number.isFinite(pct) ? pct.toFixed(2) : "0.00",
          penaltyCents: calc.penaltyCents,
          penaltyFormatted: calc.penaltyFormatted,
        };
      };

      const shouldChargeAccount = (penaltyCents: bigint) =>
        decision === "approve_unlock" &&
        !effectiveWaive &&
        penaltyCents > 0n &&
        (chargeAccount ?? policy.holdingPenaltyMode === "deduct_account_cash");

      if (!hasDatabaseConfig) {
        const inv = memoryContext?.investments?.get(investmentId);
        if (!inv) {
          return res.status(404).json({ message: "Investment holding not found." });
        }
        const acc = memoryContext?.accounts.get(Number(inv.accountId));
        const targetUserId = acc ? Number(acc.userId) : null;
        const accCurrency = acc ? String(accountCurrency(acc)) : "USD";
        const { pctStr, penaltyCents, penaltyFormatted } = computePenalty({
          shares: inv.shares,
          currentPrice: inv.currentPrice ?? null,
          purchasePrice: inv.purchasePrice ?? null,
          earlyPenaltyPercent: inv.earlyPenaltyPercent ?? null,
        });
        const deductCash = shouldChargeAccount(penaltyCents);
        const accName = acc ? accountLabel(acc) : "Investment Account";

        if (deductCash) {
          if (!acc) {
            return res.status(400).json({ message: "Funding cash account not found to debit exit fee." });
          }
          const curBalCents = moneyToCents(String(acc.balance ?? "0"));
          if (curBalCents < penaltyCents) {
            const fmtFee = formatBalance(penaltyFormatted, accCurrency as any);
            return res.status(400).json({
              message: `Insufficient cash balance in ${accName} to cover the ${fmtFee} early-release exit fee (${pctStr}%).`,
            });
          }
          acc.balance = centsToMoney(curBalCents - penaltyCents);
          const txnId = memoryContext!.nextTransactionId();
          memoryContext!.transactions.set(txnId, {
            id: txnId,
            fromAccountId: acc.id,
            toAccountId: null,
            amount: penaltyFormatted,
            transactionType: "fee",
            status: "completed",
            description: `Early Release Exit Fee · ${inv.symbol} (${pctStr}%)`,
            createdAt: new Date(),
          });
        }

        const nowIso = new Date().toISOString();
        const updated = {
          ...inv,
          fixedTermLocked: decision === "approve_unlock" ? false : Boolean(inv.fixedTermLocked),
          earlyReleaseStatus: decision === "approve_unlock" ? "approved" : "declined",
          earlyReleaseReviewedAt: nowIso,
          earlyReleaseReviewedBy: actor,
          earlyReleaseDecisionReason: resolvedReason,
          earlyPenaltyPercent: decision === "approve_unlock" ? pctStr : inv.earlyPenaltyPercent ?? pctStr,
          earlyReleasePenaltyWaived: decision === "approve_unlock" ? effectiveWaive : false,
          earlyReleasePenaltyAmount:
            decision === "approve_unlock" ? (effectiveWaive ? "0.00" : penaltyFormatted) : null,
          earlyReleasePenaltyCurrency: decision === "approve_unlock" ? accCurrency : null,
        };
        memoryContext!.investments!.set(investmentId, updated);

        if (notifyClient && targetUserId) {
          const clientUser = memoryContext?.users.get(targetUserId);
          if (clientUser) {
            const matIso = inv.fixedTermMaturityDate
              ? new Date(inv.fixedTermMaturityDate).toISOString().slice(0, 10)
              : null;
            const fmtFee = formatBalance(penaltyFormatted, accCurrency as any);
            const feeClause =
              decision === "approve_unlock"
                ? effectiveWaive
                  ? " Any early-release exit fee was waived."
                  : penaltyCents > 0n
                    ? deductCash
                      ? ` An early-release exit fee of ${fmtFee} (${pctStr}%) was settled from ${accName}.`
                      : ` An early-release exit fee of ${fmtFee} (${pctStr}%) was recorded.`
                    : ""
                : "";
            const chosenChannels =
              channels && channels.length > 0
                ? channels
                : decision === "approve_unlock"
                  ? policy.defaultApprovalChannels
                  : policy.defaultDeclineChannels;
            await dispatchNotificationToClient(pool, clientUser, {
              channels: chosenChannels,
              category: "account",
              priority: "high",
              templateKey:
                decision === "approve_unlock" ? "holding_early_release_approved" : "holding_early_release_declined",
              subject:
                decision === "approve_unlock"
                  ? `Early Release Approved · ${inv.symbol}`
                  : `Early Release Request Declined · ${inv.symbol}`,
              body:
                decision === "approve_unlock"
                  ? `Your early release request for ${inv.symbol} in ${accName} has been approved by Veritas Support. The custody lock has been lifted and your shares are now unlocked.${feeClause}${resolvedReason ? ` Note: ${resolvedReason}` : ""}`
                  : `Your early release request for ${inv.symbol} in ${accName} could not be approved. Reason: ${resolvedReason}. Your fixed-term custody schedule remains active${matIso ? ` until ${matIso}` : ""}.`,
              amount: decision === "approve_unlock" && !effectiveWaive && penaltyCents > 0n ? fmtFee : undefined,
              accountName: accName,
              reference: `INV-${investmentId}`,
              sentByStaffName: "Veritas Support",
            }).catch(() => {});
          }
        }

        return res.json({ ok: true, investment: mapInvestmentHoldingRow(updated) });
      }

      const c = await pool.connect();
      let updatedRow: any;
      let existing: any;
      let targetUserId = 0;
      let accCurrency = "USD";
      let feeTxnId: number | null = null;
      let penaltyInfo = { pctStr: "0.00", penaltyCents: 0n, penaltyFormatted: "0.00" };
      let deductCash = false;

      try {
        await c.query("BEGIN");
        const { rows: invRows } = await c.query(
          `SELECT i.*, a.user_id, a.account_type, a.display_name, a.currency AS account_currency,
                  COALESCE(NULLIF(a.display_name, ''), a.account_type) AS account_label
           FROM investments i
           JOIN accounts a ON a.id = i.account_id
           WHERE i.id = $1
           FOR UPDATE OF i`,
          [investmentId],
        );
        if (invRows.length === 0) {
          throw Object.assign(new Error("Investment holding not found."), { status: 404 });
        }
        existing = invRows[0];
        targetUserId = Number(existing.user_id);
        accCurrency = String(
          existing.account_currency || accountCurrency({ currency: existing.account_currency }),
        );

        penaltyInfo = computePenalty({
          shares: existing.shares,
          currentPrice: existing.current_price,
          purchasePrice: existing.purchase_price,
          earlyPenaltyPercent: existing.early_penalty_percent,
        });
        deductCash = shouldChargeAccount(penaltyInfo.penaltyCents);

        if (deductCash) {
          const { rows: accRows } = await c.query(
            `SELECT * FROM accounts WHERE id = $1 FOR UPDATE`,
            [existing.account_id],
          );
          if (accRows.length === 0) {
            throw Object.assign(new Error("Funding cash account not found to debit exit fee."), { status: 400 });
          }
          const acc = accRows[0];
          const curBalCents = moneyToCents(String(acc.balance ?? "0"));
          if (curBalCents < penaltyInfo.penaltyCents) {
            const fmtFee = formatBalance(penaltyInfo.penaltyFormatted, accCurrency as any);
            throw Object.assign(
              new Error(
                `Insufficient cash balance in ${existing.account_label} to cover the ${fmtFee} early-release exit fee (${penaltyInfo.pctStr}%).`,
              ),
              { status: 400 },
            );
          }
          const nextBalance = centsToMoney(curBalCents - penaltyInfo.penaltyCents);
          await c.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [nextBalance, acc.id]);

          const { rows: tRows } = await c.query(
            `INSERT INTO transactions (
              from_account_id, to_account_id, amount, description, transaction_type, status,
              entry_origin, created_by_staff_name, approved_by_staff_name, approved_at, audit_reason, is_demo
            ) VALUES ($1, NULL, $2, $3, 'fee', 'completed', 'staff', $4, $4, NOW(), $5, FALSE)
            RETURNING id`,
            [
              acc.id,
              penaltyInfo.penaltyFormatted,
              `Early Release Exit Fee · ${existing.symbol} (${penaltyInfo.pctStr}%)`,
              actor,
              resolvedReason,
            ],
          );
          feeTxnId = Number(tRows[0].id);
          await c.query(`SELECT record_cash_posting($1, $2)`, [feeTxnId, acc.id]);
        }

        const { rows: updatedRows } = await c.query(
          `UPDATE investments
           SET fixed_term_locked = CASE WHEN $1 = 'approve_unlock' THEN FALSE ELSE fixed_term_locked END,
               early_release_status = CASE WHEN $1 = 'approve_unlock' THEN 'approved' ELSE 'declined' END,
               early_release_reviewed_at = NOW(),
               early_release_reviewed_by = $2,
               early_release_decision_reason = $3,
               early_penalty_percent = CASE WHEN $1 = 'approve_unlock' THEN $4 ELSE early_penalty_percent END,
               early_release_penalty_waived = CASE WHEN $1 = 'approve_unlock' THEN $5 ELSE FALSE END,
               early_release_penalty_amount = CASE WHEN $1 = 'approve_unlock' THEN $6 ELSE NULL END,
               early_release_penalty_currency = CASE WHEN $1 = 'approve_unlock' THEN $7 ELSE NULL END
           WHERE id = $8
           RETURNING *`,
          [
            decision,
            actor,
            resolvedReason,
            penaltyInfo.pctStr,
            effectiveWaive,
            decision === "approve_unlock" ? (effectiveWaive ? "0.00" : penaltyInfo.penaltyFormatted) : null,
            decision === "approve_unlock" ? accCurrency : null,
            investmentId,
          ],
        );
        updatedRow = updatedRows[0];
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }

      if (feeTxnId) {
        await recordTransactionAudit(pool, {
          transactionId: feeTxnId,
          entryOrigin: "staff",
          action: "holding_early_release_fee_charged",
          actorType: "staff",
          actorName: actor,
          reason: resolvedReason,
          metadata: {
            investmentId,
            symbol: existing.symbol,
            penaltyPercent: penaltyInfo.pctStr,
            penaltyAmount: penaltyInfo.penaltyFormatted,
            currency: accCurrency,
          },
        }).catch(() => {});
      }

      await recordComplianceAudit({
        req,
        targetUserId,
        actorType: "admin",
        actorLabel: actor,
        action:
          decision === "approve_unlock"
            ? "admin_holding_early_release_approved"
            : "admin_holding_early_release_declined",
        category: "admin_control",
        outcome: "success",
        metadata: {
          investmentId,
          symbol: existing.symbol,
          decision,
          reason: resolvedReason,
          penaltyPercent: penaltyInfo.pctStr,
          penaltyWaived: effectiveWaive,
          penaltyAmount: decision === "approve_unlock" ? (effectiveWaive ? "0.00" : penaltyInfo.penaltyFormatted) : null,
          chargedAccount: deductCash,
          feeTransactionId: feeTxnId,
        },
      });

      if (notifyClient) {
        const { rows: uRows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [targetUserId]);
        if (uRows[0]) {
          const matIso = existing.fixed_term_maturity_date
            ? new Date(existing.fixed_term_maturity_date).toISOString().slice(0, 10)
            : null;
          const fmtFee = formatBalance(penaltyInfo.penaltyFormatted, accCurrency as any);
          const feeClause =
            decision === "approve_unlock"
              ? effectiveWaive
                ? " Any early-release exit fee was waived."
                : penaltyInfo.penaltyCents > 0n
                  ? deductCash
                    ? ` An early-release exit fee of ${fmtFee} (${penaltyInfo.pctStr}%) was settled from ${existing.account_label}.`
                    : ` An early-release exit fee of ${fmtFee} (${penaltyInfo.pctStr}%) was recorded.`
                  : ""
              : "";
          const chosenChannels =
            channels && channels.length > 0
              ? channels
              : decision === "approve_unlock"
                ? policy.defaultApprovalChannels
                : policy.defaultDeclineChannels;
          await dispatchNotificationToClient(pool, uRows[0], {
            channels: chosenChannels,
            category: "account",
            priority: "high",
            templateKey:
              decision === "approve_unlock" ? "holding_early_release_approved" : "holding_early_release_declined",
            subject:
              decision === "approve_unlock"
                ? `Early Release Approved · ${existing.symbol}`
                : `Early Release Request Declined · ${existing.symbol}`,
            body:
              decision === "approve_unlock"
                ? `Your early release request for ${existing.symbol} in ${existing.account_label} has been approved by Veritas Support. The custody lock has been lifted and your shares are now unlocked.${feeClause}${resolvedReason ? ` Note: ${resolvedReason}` : ""}`
                : `Your early release request for ${existing.symbol} in ${existing.account_label} could not be approved. Reason: ${resolvedReason}. Your fixed-term custody schedule remains active${matIso ? ` until ${matIso}` : ""}.`,
            amount:
              decision === "approve_unlock" && !effectiveWaive && penaltyInfo.penaltyCents > 0n
                ? fmtFee
                : undefined,
            accountName: existing.account_label,
            reference: `INV-${investmentId}`,
            sentByStaffName: "Veritas Support",
          }).catch(() => {});
        }
      }

      res.json({ ok: true, investment: mapInvestmentHoldingRow(updatedRow) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.issues[0]?.message || "Invalid early release decision payload." });
      }
      res.status(err?.status || 500).json({ message: err?.message || "Failed to process early release decision." });
    }
  });

  app.post("/api/admin/fixed-terms/process-auto-renew", requireAdmin, async (req, res) => {
    try {
      const result = await processFixedTermLifecycle(pool, {
        staffName: staffLabel(req),
        notifyClient: req.body?.notifyClient !== false,
      });
      res.json({
        ok: true,
        ...result.renewals,
        autoSettledCount: result.autoSettledCount,
        periodicInterestPayouts: result.periodicInterestPayouts,
        totalLifecycleProcessed: result.renewals.processedCount + result.autoSettledCount,
      });
    } catch (err: any) {
      res.status(err?.status || 500).json({ message: err?.message || "Failed to process fixed-term lifecycle." });
    }
  });

  if (
    hasDatabaseConfig &&
    process.env.NODE_ENV !== "test" &&
    process.env.DISABLE_FIXED_TERM_SCHEDULER !== "true"
  ) {
    const runSafely = () => {
      void processFixedTermLifecycle(pool).catch((err) => {
        console.warn("[fixed-terms] Lifecycle check skipped:", err?.message || err);
      });
    };
    const startupTimer = setTimeout(runSafely, 30_000);
    startupTimer.unref?.();
    const periodic = setInterval(runSafely, 15 * 60 * 1000);
    periodic.unref?.();
  }
}

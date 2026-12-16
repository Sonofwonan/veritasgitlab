import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { db, hasDatabaseConfig } from "./db";
import { users, type User } from "@shared/schema";
import { eq } from "drizzle-orm";
import { accountCurrency, formatBalance } from "@shared/balance-currency";
import { accountLabel } from "@shared/account-display";
import { validatePositiveAmount } from "@shared/banking-validation";
import { centsToMoney, moneyToCents } from "@shared/fees";
import { storage, isInvestmentFixedTermLocked } from "./storage";
import {
  getEffectiveClientControls,
  getMemoryFallbackStores,
  REFERENCE_MARKET_QUOTES,
} from "./admin-controls";
import {
  convertAmountWithFx,
  fetchLiveFxRate,
  fetchLiveQuotesBatch,
  normalizeQuotePriceAndCurrency,
} from "./market/live-market";
import { fundsAccess } from "./funds-access";
import { audit, recordComplianceAudit } from "./security/store";
import { dispatchNotificationToClient } from "./notifications";

export type WatchlistItemRecord = {
  id: number;
  userId: number;
  symbol: string;
  name: string;
  targetAlertPrice: string | null;
  createdAt: string;
};

export type LimitOrderRecord = {
  id: number;
  userId: number;
  accountId: number;
  investmentId: number | null;
  symbol: string;
  side: "buy" | "sell";
  orderType: "limit" | "stop";
  targetPrice: string;
  amount: string | null;
  shares: string | null;
  currency: string;
  status: "open" | "executed" | "cancelled" | "failed";
  executedPrice: string | null;
  executedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  accountLabel?: string;
};

export type DividendRecord = {
  id: number;
  userId: number;
  accountId: number;
  investmentId: number | null;
  symbol: string;
  sharesHeld: string;
  dividendPerShare: string;
  grossAmount: string;
  currency: string;
  note: string | null;
  issuedByStaffName: string;
  paidAt: string;
  accountLabel?: string;
};

const memoryWatchlist = new Map<number, WatchlistItemRecord>();
let memoryWatchlistNextId = 1;

const memoryLimitOrders = new Map<number, LimitOrderRecord>();
let memoryLimitOrderNextId = 1;

const memoryDividends = new Map<number, DividendRecord>();
let memoryDividendNextId = 1;

export function resetMemoryInvestmentsPlus() {
  memoryWatchlist.clear();
  memoryWatchlistNextId = 1;
  memoryLimitOrders.clear();
  memoryLimitOrderNextId = 1;
  memoryDividends.clear();
  memoryDividendNextId = 1;
}

export async function ensureInvestmentsPlusTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS investment_watchlist (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      target_alert_price NUMERIC,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, symbol)
    );

    CREATE TABLE IF NOT EXISTS investment_limit_orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      investment_id INTEGER,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL,
      order_type TEXT NOT NULL DEFAULT 'limit',
      target_price NUMERIC NOT NULL,
      amount NUMERIC,
      shares NUMERIC,
      currency TEXT NOT NULL DEFAULT 'USD',
      status TEXT NOT NULL DEFAULT 'open',
      executed_price NUMERIC,
      executed_at TIMESTAMPTZ,
      failure_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS investment_limit_orders_open_idx ON investment_limit_orders(status, symbol);

    CREATE TABLE IF NOT EXISTS investment_dividends (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      investment_id INTEGER,
      symbol TEXT NOT NULL,
      shares_held NUMERIC NOT NULL,
      dividend_per_share NUMERIC NOT NULL,
      gross_amount NUMERIC NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      note TEXT,
      issued_by_staff_name TEXT NOT NULL DEFAULT 'Veritas Support',
      paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS investment_dividends_user_idx ON investment_dividends(user_id, paid_at DESC);
  `);
}

function formatOrderRow(r: any): LimitOrderRecord {
  return {
    id: Number(r.id),
    userId: Number(r.userId ?? r.user_id),
    accountId: Number(r.accountId ?? r.account_id),
    investmentId: r.investmentId != null ? Number(r.investmentId) : r.investment_id != null ? Number(r.investment_id) : null,
    symbol: String(r.symbol).toUpperCase(),
    side: r.side,
    orderType: r.orderType ?? r.order_type ?? "limit",
    targetPrice: String(r.targetPrice ?? r.target_price),
    amount: r.amount != null ? String(r.amount) : null,
    shares: r.shares != null ? String(r.shares) : null,
    currency: String(r.currency || "USD"),
    status: r.status,
    executedPrice: r.executedPrice != null ? String(r.executedPrice) : r.executed_price != null ? String(r.executed_price) : null,
    executedAt: r.executedAt || r.executed_at ? new Date(r.executedAt ?? r.executed_at).toISOString() : null,
    failureReason: r.failureReason ?? r.failure_reason ?? null,
    createdAt: new Date(r.createdAt ?? r.created_at).toISOString(),
    ...(r.accountLabel !== undefined ? { accountLabel: r.accountLabel } : {}),
  };
}

function formatDividendRow(r: any): DividendRecord {
  return {
    id: Number(r.id),
    userId: Number(r.userId ?? r.user_id),
    accountId: Number(r.accountId ?? r.account_id),
    investmentId: r.investmentId != null ? Number(r.investmentId) : r.investment_id != null ? Number(r.investment_id) : null,
    symbol: String(r.symbol).toUpperCase(),
    sharesHeld: String(r.sharesHeld ?? r.shares_held),
    dividendPerShare: String(r.dividendPerShare ?? r.dividend_per_share),
    grossAmount: String(r.grossAmount ?? r.gross_amount),
    currency: String(r.currency || "USD"),
    note: r.note ?? null,
    issuedByStaffName: r.issuedByStaffName ?? r.issued_by_staff_name ?? "Veritas Support",
    paidAt: new Date(r.paidAt ?? r.paid_at).toISOString(),
    ...(r.accountLabel !== undefined ? { accountLabel: r.accountLabel } : {}),
  };
}

function shouldTriggerOrder(order: LimitOrderRecord, marketPrice: number): boolean {
  const target = Number(order.targetPrice);
  if (!Number.isFinite(marketPrice) || marketPrice <= 0 || !Number.isFinite(target) || target <= 0) {
    return false;
  }
  if (order.side === "buy") {
    return order.orderType === "limit" ? marketPrice <= target : marketPrice >= target;
  }
  return order.orderType === "limit" ? marketPrice >= target : marketPrice <= target;
}

export async function evaluateOpenLimitOrders(
  pool: Pool,
  options: { quotesBySymbol?: Record<string, number>; userId?: number; notifyClient?: boolean } = {},
): Promise<{
  evaluatedCount: number;
  executedCount: number;
  results: Array<{ id: number; symbol: string; status: "executed" | "open" | "failed"; detail?: string }>;
}> {
  const notifyClient = options.notifyClient !== false;
  const results: Array<{ id: number; symbol: string; status: "executed" | "open" | "failed"; detail?: string }> = [];

  const openOrders: LimitOrderRecord[] = !hasDatabaseConfig
    ? Array.from(memoryLimitOrders.values()).filter(
        (o) => o.status === "open" && (options.userId == null || o.userId === options.userId),
      )
    : (
        await pool.query(
          options.userId != null
            ? `SELECT * FROM investment_limit_orders WHERE status = 'open' AND user_id = $1 ORDER BY created_at ASC`
            : `SELECT * FROM investment_limit_orders WHERE status = 'open' ORDER BY created_at ASC`,
          options.userId != null ? [options.userId] : [],
        )
      ).rows.map(formatOrderRow);

  if (openOrders.length === 0) {
    return { evaluatedCount: 0, executedCount: 0, results: [] };
  }

  const symbols = Array.from(new Set(openOrders.map((o) => o.symbol)));
  const liveMap = new Map<string, { price: number; currency: string }>();
  if (!options.quotesBySymbol) {
    try {
      const liveQuotes = await fetchLiveQuotesBatch(symbols);
      for (const q of liveQuotes) {
        if (q && Number.isFinite(q.price) && q.price > 0) {
          const norm = normalizeQuotePriceAndCurrency(q.price, q.currency);
          liveMap.set(q.symbol.toUpperCase(), norm);
        }
      }
    } catch {
      // Fall back to overrides or reference quotes below
    }
  }

  for (const order of openOrders) {
    let marketPrice: number | null = options.quotesBySymbol?.[order.symbol] ?? null;
    if (marketPrice == null) {
      const live = liveMap.get(order.symbol);
      if (live) {
        const fx = live.currency === order.currency ? 1 : await fetchLiveFxRate(live.currency, order.currency).catch(() => null);
        if (fx && fx > 0) {
          marketPrice = Number((live.price * fx).toFixed(4));
        }
      }
    }
    if (marketPrice == null && REFERENCE_MARKET_QUOTES[order.symbol]) {
      const ref = REFERENCE_MARKET_QUOTES[order.symbol];
      if (order.currency === "USD") {
        marketPrice = ref.price;
      } else {
        const conv = await convertAmountWithFx(ref.price, "USD", order.currency).catch(() => null);
        marketPrice = conv ? Number((ref.price * conv.rate).toFixed(4)) : ref.price;
      }
    }

    if (marketPrice == null || !shouldTriggerOrder(order, marketPrice)) {
      results.push({ id: order.id, symbol: order.symbol, status: "open" });
      continue;
    }

    if (!hasDatabaseConfig) {
      const stores = getMemoryFallbackStores();
      const owner = stores.users.get(order.userId);
      const acc = stores.accounts.get(order.accountId);
      if (!owner || owner.accountFrozen || owner.debtClearanceRequired || !acc || acc.isFrozen || acc.blockTrading) {
        memoryLimitOrders.set(order.id, { ...order, status: "failed", failureReason: "Account restricted or locked" });
        results.push({ id: order.id, symbol: order.symbol, status: "failed", detail: "Account restricted" });
        continue;
      }
      if (order.side === "buy") {
        const amtCents = moneyToCents(order.amount || "0");
        const balCents = moneyToCents(String(acc.balance ?? "0"));
        if (balCents < amtCents || amtCents <= 0n) {
          memoryLimitOrders.set(order.id, { ...order, status: "failed", failureReason: "Insufficient cash balance at trigger" });
          results.push({ id: order.id, symbol: order.symbol, status: "failed", detail: "Insufficient balance" });
          continue;
        }
        const shares = (Number(centsToMoney(amtCents)) / marketPrice).toFixed(4);
        stores.accounts.set(acc.id, { ...acc, balance: centsToMoney(balCents - amtCents) });
        const existingUnlocked = Array.from(stores.investments.values()).find(
          (inv) => inv.accountId === acc.id && String(inv.symbol).toUpperCase() === order.symbol && !inv.fixedTermLocked,
        );
        if (existingUnlocked) {
          const prevShares = Number(existingUnlocked.shares);
          const addShares = Number(shares);
          const avgPrice = ((prevShares * Number(existingUnlocked.purchasePrice)) + (addShares * marketPrice)) / (prevShares + addShares);
          stores.investments.set(existingUnlocked.id, {
            ...existingUnlocked,
            shares: (prevShares + addShares).toFixed(4),
            purchasePrice: avgPrice.toFixed(4),
            currentPrice: marketPrice.toFixed(4),
          });
        } else {
          const invId = 9701 + stores.investments.size + Math.floor(Math.random() * 100);
          stores.investments.set(invId, {
            id: invId,
            accountId: acc.id,
            symbol: order.symbol,
            shares,
            purchasePrice: marketPrice.toFixed(4),
            currentPrice: marketPrice.toFixed(4),
            fixedTermLocked: false,
            createdAt: new Date().toISOString(),
          });
        }
        const txnId = stores.nextTransactionId();
        stores.transactions.set(txnId, {
          id: txnId,
          fromAccountId: acc.id,
          toAccountId: null,
          amount: centsToMoney(amtCents),
          description: `${order.orderType.toUpperCase()} BUY executed · ${shares} ${order.symbol} @ ${marketPrice.toFixed(2)}`,
          transactionType: "buy",
          status: "completed",
          createdAt: new Date().toISOString(),
        });
      } else {
        const reqShares = Number(order.shares || "0");
        const holding = Array.from(stores.investments.values()).find(
          (inv) =>
            inv.accountId === acc.id &&
            String(inv.symbol).toUpperCase() === order.symbol &&
            (!order.investmentId || inv.id === order.investmentId),
        );
        if (!holding || isInvestmentFixedTermLocked(holding) || Number(holding.shares) < reqShares || reqShares <= 0) {
          memoryLimitOrders.set(order.id, { ...order, status: "failed", failureReason: "Holding locked or insufficient shares" });
          results.push({ id: order.id, symbol: order.symbol, status: "failed", detail: "Holding locked or insufficient shares" });
          continue;
        }
        const proceedsCents = moneyToCents((reqShares * marketPrice).toFixed(2));
        stores.accounts.set(acc.id, { ...acc, balance: centsToMoney(moneyToCents(String(acc.balance ?? "0")) + proceedsCents) });
        const rem = Number(holding.shares) - reqShares;
        if (rem <= 0.0001) {
          stores.investments.delete(holding.id);
        } else {
          stores.investments.set(holding.id, { ...holding, shares: rem.toFixed(4), currentPrice: marketPrice.toFixed(4) });
        }
        const txnId = stores.nextTransactionId();
        stores.transactions.set(txnId, {
          id: txnId,
          fromAccountId: null,
          toAccountId: acc.id,
          amount: centsToMoney(proceedsCents),
          description: `${order.orderType.toUpperCase()} SELL executed · ${reqShares.toFixed(4)} ${order.symbol} @ ${marketPrice.toFixed(2)}`,
          transactionType: "sell",
          status: "completed",
          createdAt: new Date().toISOString(),
        });
      }

      memoryLimitOrders.set(order.id, {
        ...order,
        status: "executed",
        executedPrice: marketPrice.toFixed(4),
        executedAt: new Date().toISOString(),
      });
      results.push({ id: order.id, symbol: order.symbol, status: "executed" });
      continue;
    }

    try {
      const [owner] = await db.select().from(users).where(eq(users.id, order.userId));
      const acc = await storage.getAccount(order.accountId);
      const access = await fundsAccess(pool, order.userId).catch(() => ({ locked: true }));
      if (!owner || (owner as any).accountFrozen || access.locked || !acc || (acc as any).isFrozen || (acc as any).blockTrading) {
        await pool.query(
          `UPDATE investment_limit_orders SET status = 'failed', failure_reason = 'Account restricted or locked' WHERE id = $1`,
          [order.id],
        );
        results.push({ id: order.id, symbol: order.symbol, status: "failed", detail: "Account restricted" });
        continue;
      }

      if (order.side === "buy") {
        await storage.buyAsset(order.accountId, order.symbol, String(order.amount || "0"), marketPrice);
      } else {
        await storage.sellAsset(order.accountId, order.symbol, String(order.shares || "0"), marketPrice, {
          investmentId: order.investmentId ?? undefined,
        });
      }

      await pool.query(
        `UPDATE investment_limit_orders
         SET status = 'executed', executed_price = $2, executed_at = NOW(), failure_reason = NULL
         WHERE id = $1`,
        [order.id, marketPrice.toFixed(4)],
      );

      await recordComplianceAudit({
        targetUserId: order.userId,
        actorType: "system",
        actorLabel: "Order Execution Engine",
        action: "investment_limit_order_executed",
        category: "money_movement",
        outcome: "success",
        metadata: {
          orderId: order.id,
          symbol: order.symbol,
          side: order.side,
          orderType: order.orderType,
          targetPrice: order.targetPrice,
          executedPrice: marketPrice,
        },
      });

      if (notifyClient) {
        void dispatchNotificationToClient(pool, owner, {
          channels: ["in_app", "email"],
          category: "account",
          priority: "normal",
          subject: `${order.orderType.toUpperCase()} Order Executed · ${order.symbol}`,
          body: `Your ${order.side} ${order.orderType} order for ${order.symbol} triggered at ${formatBalance(marketPrice.toFixed(2), order.currency as any)}.`,
          reference: `ORD-${order.id}`,
          sentByStaffName: "Veritas Trade Desk",
        }).catch(() => {});
      }

      results.push({ id: order.id, symbol: order.symbol, status: "executed" });
    } catch (err: any) {
      await pool.query(
        `UPDATE investment_limit_orders SET status = 'failed', failure_reason = $2 WHERE id = $1`,
        [order.id, String(err?.message || "Order execution failed").slice(0, 220)],
      );
      results.push({ id: order.id, symbol: order.symbol, status: "failed", detail: err?.message });
    }
  }

  return {
    evaluatedCount: results.length,
    executedCount: results.filter((r) => r.status === "executed").length,
    results,
  };
}

export function registerInvestmentsPlusRoutes(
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
  const staffLabel = (req: any) =>
    req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Configured Administrator";

  app.get("/api/investments/watchlist", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        return res.json(
          Array.from(memoryWatchlist.values())
            .filter((w) => w.userId === userId)
            .sort((a, b) => b.id - a.id),
        );
      }
      const { rows } = await pool.query(
        `SELECT id, user_id AS "userId", symbol, name, target_alert_price::text AS "targetAlertPrice", created_at AS "createdAt"
         FROM investment_watchlist WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId],
      );
      return res.json(rows.map((r: any) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load watchlist" });
    }
  });

  app.post("/api/investments/watchlist", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      const input = z
        .object({
          symbol: z.string().trim().min(1).max(16),
          name: z.string().trim().max(120).optional(),
          targetAlertPrice: z.union([z.string(), z.number()]).optional().nullable(),
        })
        .strict()
        .parse(req.body);
      const symbol = input.symbol.toUpperCase();
      const targetStr =
        input.targetAlertPrice != null && String(input.targetAlertPrice).trim() !== ""
          ? Number(input.targetAlertPrice).toFixed(2)
          : null;
      const resolvedName = input.name?.trim() || REFERENCE_MARKET_QUOTES[symbol]?.name || symbol;

      if (!hasDatabaseConfig) {
        const existing = Array.from(memoryWatchlist.values()).find(
          (w) => w.userId === userId && w.symbol === symbol,
        );
        if (existing) {
          const updated = { ...existing, name: resolvedName, targetAlertPrice: targetStr };
          memoryWatchlist.set(existing.id, updated);
          return res.json(updated);
        }
        const created: WatchlistItemRecord = {
          id: memoryWatchlistNextId++,
          userId,
          symbol,
          name: resolvedName,
          targetAlertPrice: targetStr,
          createdAt: new Date().toISOString(),
        };
        memoryWatchlist.set(created.id, created);
        return res.status(201).json(created);
      }

      const { rows: [saved] } = await pool.query(
        `INSERT INTO investment_watchlist (user_id, symbol, name, target_alert_price)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, symbol) DO UPDATE
           SET name = EXCLUDED.name, target_alert_price = EXCLUDED.target_alert_price
         RETURNING id, user_id AS "userId", symbol, name, target_alert_price::text AS "targetAlertPrice", created_at AS "createdAt"`,
        [userId, symbol, resolvedName, targetStr],
      );
      return res.status(201).json({ ...saved, createdAt: new Date(saved.createdAt).toISOString() });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid symbol" });
      return res.status(500).json({ message: err?.message || "Failed to update watchlist" });
    }
  });

  app.delete("/api/investments/watchlist/:symbol", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    const symbol = String(req.params.symbol || "").trim().toUpperCase();
    try {
      if (!hasDatabaseConfig) {
        for (const [id, item] of memoryWatchlist.entries()) {
          if (item.userId === userId && item.symbol === symbol) {
            memoryWatchlist.delete(id);
          }
        }
        return res.json({ ok: true });
      }
      await pool.query(`DELETE FROM investment_watchlist WHERE user_id = $1 AND symbol = $2`, [userId, symbol]);
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to remove watchlist symbol" });
    }
  });

  app.get("/api/investments/orders", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        return res.json(
          Array.from(memoryLimitOrders.values())
            .filter((o) => o.userId === userId)
            .sort((a, b) => b.id - a.id)
            .map((o) => ({
              ...o,
              accountLabel: accountLabel(stores.accounts.get(o.accountId) || { accountType: "Brokerage Account" }),
            })),
        );
      }
      const { rows } = await pool.query(
        `SELECT o.*, COALESCE(NULLIF(a.display_name, ''), a.account_type) AS "accountLabel"
         FROM investment_limit_orders o
         LEFT JOIN accounts a ON a.id = o.account_id
         WHERE o.user_id = $1
         ORDER BY o.created_at DESC, o.id DESC`,
        [userId],
      );
      return res.json(rows.map(formatOrderRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load limit orders" });
    }
  });

  app.post(
    "/api/investments/orders",
    requireAuth,
    guards.requireActivatedClient,
    guards.requireFundsAccess,
    guards.requireNoLiquidation,
    async (req, res) => {
      const user = req.user as User;
      try {
        const controls = await getEffectiveClientControls(pool, user.id);
        if (!controls.effective.canPlaceLimitOrders) {
          return res.status(403).json({ message: "Limit and stop orders are disabled for your profile." });
        }

        const input = z
          .object({
            accountId: z.coerce.number().int().positive(),
            investmentId: z.coerce.number().int().positive().optional().nullable(),
            symbol: z.string().trim().min(1).max(16),
            side: z.enum(["buy", "sell"]),
            orderType: z.enum(["limit", "stop"]).default("limit"),
            targetPrice: z.union([z.string(), z.number()]),
            amount: z.union([z.string(), z.number()]).optional().nullable(),
            shares: z.union([z.string(), z.number()]).optional().nullable(),
          })
          .strict()
          .parse(req.body);

        if (input.side === "buy" && !controls.effective.canBuyInvestments) {
          return res.status(403).json({ message: "Investment purchases are disabled for your profile." });
        }
        if (input.side === "sell" && !controls.effective.canSellInvestments) {
          return res.status(403).json({ message: "Investment sales are disabled for your profile." });
        }

        const targetCheck = validatePositiveAmount(input.targetPrice, { label: "Target price" });
        if (!targetCheck.valid) return res.status(400).json({ message: targetCheck.message });

        const stores = getMemoryFallbackStores();
        const account = hasDatabaseConfig
          ? await storage.getAccount(input.accountId)
          : stores.accounts.get(input.accountId);
        if (!account || account.userId !== user.id || (account as any).isFrozen || (account as any).blockTrading) {
          return res.status(403).json({ message: "Trading is not permitted on this account." });
        }

        const symbol = input.symbol.toUpperCase();
        const currency = accountCurrency(account, user);
        let amountStr: string | null = null;
        let sharesStr: string | null = null;

        if (input.side === "buy") {
          const amtCheck = validatePositiveAmount(input.amount ?? "", {
            label: "Order amount",
            max: controls.effective.maxTradeAmount ?? undefined,
          });
          if (!amtCheck.valid) return res.status(400).json({ message: amtCheck.message });
          if (moneyToCents(String(account.balance ?? "0")) < moneyToCents(amtCheck.value.toFixed(2))) {
            return res.status(400).json({ message: "Insufficient available cash balance for this limit buy." });
          }
          amountStr = amtCheck.value.toFixed(2);
        } else {
          const numShares = Number(input.shares);
          if (!Number.isFinite(numShares) || numShares <= 0) {
            return res.status(400).json({ message: "Enter a positive share quantity." });
          }
          const holdings = hasDatabaseConfig
            ? await storage.getInvestments(account.id)
            : Array.from(stores.investments.values()).filter((i) => i.accountId === account.id);
          const holding =
            (input.investmentId ? holdings.find((h) => h.id === input.investmentId) : null) ??
            holdings.find((h) => String(h.symbol).toUpperCase() === symbol);
          if (!holding || Number(holding.shares) < numShares) {
            return res.status(400).json({ message: "Insufficient shares available for this order." });
          }
          if (isInvestmentFixedTermLocked(holding)) {
            return res.status(403).json({ message: "This fixed-term holding is locked until maturity." });
          }
          sharesStr = numShares.toFixed(4);
        }

        const targetFormatted = targetCheck.value.toFixed(4);

        if (!hasDatabaseConfig) {
          const created: LimitOrderRecord = {
            id: memoryLimitOrderNextId++,
            userId: user.id,
            accountId: account.id,
            investmentId: input.investmentId ?? null,
            symbol,
            side: input.side,
            orderType: input.orderType,
            targetPrice: targetFormatted,
            amount: amountStr,
            shares: sharesStr,
            currency,
            status: "open",
            executedPrice: null,
            executedAt: null,
            failureReason: null,
            createdAt: new Date().toISOString(),
            accountLabel: accountLabel(account),
          };
          memoryLimitOrders.set(created.id, created);
          return res.status(201).json(created);
        }

        const { rows: [saved] } = await pool.query(
          `INSERT INTO investment_limit_orders (
             user_id, account_id, investment_id, symbol, side, order_type, target_price, amount, shares, currency, status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'open')
           RETURNING *`,
          [
            user.id,
            account.id,
            input.investmentId ?? null,
            symbol,
            input.side,
            input.orderType,
            targetFormatted,
            amountStr,
            sharesStr,
            currency,
          ],
        );

        await audit(pool, user.id, "investment_limit_order_placed", {
          req,
          category: "money_movement",
          actorType: "client",
          actorLabel: user.clientRef || user.name,
          targetClientRef: user.clientRef ?? null,
          metadata: { orderId: saved.id, symbol, side: input.side, orderType: input.orderType, targetPrice: targetFormatted },
        });

        return res.status(201).json({ ...formatOrderRow(saved), accountLabel: accountLabel(account) });
      } catch (err: any) {
        if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid order" });
        return res.status(500).json({ message: err?.message || "Failed to place limit order" });
      }
    },
  );

  app.delete("/api/investments/orders/:id", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid order ID" });
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        const order = memoryLimitOrders.get(parsedId.data);
        if (!order || order.userId !== userId) return res.status(404).json({ message: "Order not found" });
        if (order.status !== "open") return res.status(400).json({ message: "Only open orders can be cancelled" });
        memoryLimitOrders.set(parsedId.data, { ...order, status: "cancelled" });
        return res.json({ ok: true });
      }
      const { rowCount } = await pool.query(
        `UPDATE investment_limit_orders SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'open'`,
        [parsedId.data, userId],
      );
      if (!rowCount) return res.status(404).json({ message: "Open order not found" });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to cancel order" });
    }
  });

  app.post("/api/investments/orders/evaluate", requireAuth, async (req, res) => {
    try {
      const result = await evaluateOpenLimitOrders(pool, { userId: (req.user as User).id });
      return res.json({ ok: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to evaluate orders" });
    }
  });

  app.post("/api/admin/investments/orders/process", requireAdmin, async (req, res) => {
    try {
      const quotesBySymbol =
        req.body?.quotesBySymbol && typeof req.body.quotesBySymbol === "object"
          ? req.body.quotesBySymbol
          : undefined;
      const result = await evaluateOpenLimitOrders(pool, { quotesBySymbol });
      return res.json({ ok: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to process open limit orders" });
    }
  });

  app.get("/api/investments/dividends", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        return res.json(
          Array.from(memoryDividends.values())
            .filter((d) => d.userId === userId)
            .sort((a, b) => b.id - a.id)
            .map((d) => ({
              ...d,
              accountLabel: accountLabel(stores.accounts.get(d.accountId) || { accountType: "Brokerage Account" }),
            })),
        );
      }
      const { rows } = await pool.query(
        `SELECT d.*, COALESCE(NULLIF(a.display_name, ''), a.account_type) AS "accountLabel"
         FROM investment_dividends d
         LEFT JOIN accounts a ON a.id = d.account_id
         WHERE d.user_id = $1
         ORDER BY d.paid_at DESC, d.id DESC`,
        [userId],
      );
      return res.json(rows.map(formatDividendRow));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load dividend distributions" });
    }
  });

  app.post("/api/admin/investments/dividends", requireAdmin, async (req, res) => {
    try {
      const input = z
        .object({
          symbol: z.string().trim().min(1).max(16),
          dividendPerShare: z.union([z.string(), z.number()]),
          userId: z.coerce.number().int().positive().optional().nullable(),
          accountId: z.coerce.number().int().positive().optional().nullable(),
          note: z.string().trim().max(240).optional().nullable(),
          notifyClient: z.boolean().default(true),
        })
        .strict()
        .parse(req.body);

      const perShareCheck = validatePositiveAmount(input.dividendPerShare, { label: "Dividend per share" });
      if (!perShareCheck.valid) return res.status(400).json({ message: perShareCheck.message });

      const symbol = input.symbol.toUpperCase();
      const perShare = perShareCheck.value;
      const staff = staffLabel(req);
      const distributions: DividendRecord[] = [];

      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        const matchingHoldings = Array.from(stores.investments.values()).filter((inv) => {
          if (String(inv.symbol).toUpperCase() !== symbol) return false;
          if (input.accountId && inv.accountId !== input.accountId) return false;
          const acc = stores.accounts.get(inv.accountId);
          if (!acc) return false;
          if (input.userId && acc.userId !== input.userId) return false;
          return Number(inv.shares) > 0;
        });

        if (matchingHoldings.length === 0) {
          return res.status(404).json({ message: `No active holdings found for ${symbol}.` });
        }

        for (const inv of matchingHoldings) {
          const acc = stores.accounts.get(inv.accountId)!;
          const owner = stores.users.get(acc.userId);
          const currency = accountCurrency(acc, owner);
          const sharesHeld = Number(inv.shares);
          const payoutCents = moneyToCents((sharesHeld * perShare).toFixed(2));
          if (payoutCents <= 0n) continue;

          const grossFormatted = centsToMoney(payoutCents);
          stores.accounts.set(acc.id, {
            ...acc,
            balance: centsToMoney(moneyToCents(String(acc.balance ?? "0")) + payoutCents),
          });
          const txnId = stores.nextTransactionId();
          stores.transactions.set(txnId, {
            id: txnId,
            fromAccountId: null,
            toAccountId: acc.id,
            amount: grossFormatted,
            description: `Dividend distribution · ${symbol} (${sharesHeld.toFixed(4)} sh @ ${perShare.toFixed(4)})`,
            transactionType: "payment",
            status: "completed",
            createdAt: new Date().toISOString(),
          });

          const div: DividendRecord = {
            id: memoryDividendNextId++,
            userId: acc.userId,
            accountId: acc.id,
            investmentId: inv.id,
            symbol,
            sharesHeld: sharesHeld.toFixed(4),
            dividendPerShare: perShare.toFixed(4),
            grossAmount: grossFormatted,
            currency,
            note: input.note || null,
            issuedByStaffName: staff,
            paidAt: new Date().toISOString(),
            accountLabel: accountLabel(acc),
          };
          memoryDividends.set(div.id, div);
          distributions.push(div);
        }

        return res.status(201).json({
          ok: true,
          distributedCount: distributions.length,
          distributions,
        });
      }

      const params: any[] = [symbol];
      const filters = [`UPPER(i.symbol) = $1`, `i.shares > 0`];
      if (input.accountId) {
        params.push(input.accountId);
        filters.push(`i.account_id = $${params.length}`);
      }
      if (input.userId) {
        params.push(input.userId);
        filters.push(`a.user_id = $${params.length}`);
      }

      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const { rows: holdings } = await c.query(
          `SELECT i.id, i.account_id, i.symbol, i.shares, a.user_id, a.account_type, a.display_name, a.currency AS account_currency
           FROM investments i
           JOIN accounts a ON a.id = i.account_id
           WHERE ${filters.join(" AND ")}
           FOR UPDATE OF a`,
          params,
        );
        if (holdings.length === 0) {
          await c.query("ROLLBACK");
          return res.status(404).json({ message: `No active holdings found for ${symbol}.` });
        }

        for (const h of holdings) {
          const sharesHeld = Number(h.shares);
          const payoutCents = moneyToCents((sharesHeld * perShare).toFixed(2));
          if (payoutCents <= 0n) continue;
          const grossFormatted = centsToMoney(payoutCents);
          const currency = accountCurrency({ currency: h.account_currency }, null);

          await c.query(`UPDATE accounts SET balance = balance + $1 WHERE id = $2`, [grossFormatted, h.account_id]);
          const { rows: [txn] } = await c.query(
            `INSERT INTO transactions (
               from_account_id, to_account_id, amount, description, transaction_type, status,
               entry_origin, created_by_staff_name, approved_by_staff_name, approved_at, audit_reason, is_demo
             ) VALUES (NULL, $1, $2, $3, 'payment', 'completed', 'staff', $4, $4, NOW(), $5, FALSE)
             RETURNING id`,
            [
              h.account_id,
              grossFormatted,
              `Dividend distribution · ${symbol} (${sharesHeld.toFixed(4)} sh @ ${perShare.toFixed(4)})`,
              staff,
              input.note || "Scheduled dividend distribution",
            ],
          );
          await c.query(`SELECT record_cash_posting($1, $2)`, [txn.id, h.account_id]);

          const { rows: [savedDiv] } = await c.query(
            `INSERT INTO investment_dividends (
               user_id, account_id, investment_id, symbol, shares_held, dividend_per_share, gross_amount, currency, note, issued_by_staff_name
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             RETURNING *`,
            [
              h.user_id,
              h.account_id,
              h.id,
              symbol,
              sharesHeld.toFixed(4),
              perShare.toFixed(4),
              grossFormatted,
              currency,
              input.note || null,
              staff,
            ],
          );
          distributions.push({
            ...formatDividendRow(savedDiv),
            accountLabel: accountLabel({ accountType: h.account_type, displayName: h.display_name }),
          });
        }
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }

      if (input.notifyClient && distributions.length > 0) {
        const seenUsers = new Set<number>();
        for (const dist of distributions) {
          if (seenUsers.has(dist.userId)) continue;
          seenUsers.add(dist.userId);
          const [uRow] = await db.select().from(users).where(eq(users.id, dist.userId));
          if (uRow) {
            const fmtAmt = formatBalance(dist.grossAmount, dist.currency as any);
            void dispatchNotificationToClient(pool, uRow, {
              channels: ["in_app", "email"],
              category: "account",
              priority: "normal",
              subject: `Dividend Credited · ${symbol} (${fmtAmt})`,
              body: `A dividend distribution of ${fmtAmt} (${dist.dividendPerShare}/share on ${dist.sharesHeld} shares of ${symbol}) has been credited to ${dist.accountLabel || "your account"}.`,
              amount: fmtAmt,
              reference: `DIV-${dist.id}`,
              sentByStaffName: staff,
            }).catch(() => {});
          }
        }
      }

      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_dividend_distributed",
        severity: "info",
        actorType: "admin",
        actorLabel: staff,
        metadata: { symbol, dividendPerShare: perShare.toFixed(4), count: distributions.length },
      });

      return res.status(201).json({
        ok: true,
        distributedCount: distributions.length,
        distributions,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid dividend payload" });
      return res.status(500).json({ message: err?.message || "Failed to distribute dividend" });
    }
  });

  app.get("/api/investments/performance", requireAuth, async (req, res) => {
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canViewPortfolioPerformance) {
        return res.json({
          hidden: true,
          totalMarketValue: 0,
          totalCostBasis: 0,
          unrealizedPnl: 0,
          unrealizedPnlPercent: 0,
          totalDividends: 0,
          totalCash: 0,
          allocation: [],
        });
      }

      const stores = getMemoryFallbackStores();
      const userAccounts = hasDatabaseConfig
        ? (await storage.getAccounts(user.id)).filter((a: any) => !a.isHiddenFromClient)
        : Array.from(stores.accounts.values()).filter((a) => a.userId === user.id && !a.isHiddenFromClient);

      const userHoldings = hasDatabaseConfig
        ? (await Promise.all(userAccounts.map((a) => storage.getInvestments(a.id)))).flat()
        : Array.from(stores.investments.values()).filter((inv) =>
            userAccounts.some((a) => a.id === inv.accountId),
          );

      const userDividends = hasDatabaseConfig
        ? (await pool.query(`SELECT gross_amount FROM investment_dividends WHERE user_id = $1`, [user.id])).rows.map(
            (r: any) => Number(r.gross_amount || 0),
          )
        : Array.from(memoryDividends.values())
            .filter((d) => d.userId === user.id)
            .map((d) => Number(d.grossAmount || 0));

      const accById = new Map(userAccounts.map((a) => [a.id, a]));
      const bySymbol = new Map<
        string,
        { symbol: string; marketValue: number; costBasis: number; shares: number; currency: string }
      >();

      for (const h of userHoldings) {
        const shares = Number(h.shares || 0);
        if (shares <= 0) continue;
        const curPrice = Number(h.currentPrice || h.purchasePrice || 0);
        const avgPrice = Number(h.purchasePrice || curPrice || 0);
        const mv = shares * curPrice;
        const cb = shares * avgPrice;
        const acc = accById.get(h.accountId);
        const currency = accountCurrency(acc, user);
        const prev = bySymbol.get(h.symbol) ?? { symbol: h.symbol, marketValue: 0, costBasis: 0, shares: 0, currency };
        prev.marketValue += mv;
        prev.costBasis += cb;
        prev.shares += shares;
        bySymbol.set(h.symbol, prev);
      }

      const totalMarketValue = Array.from(bySymbol.values()).reduce((s, x) => s + x.marketValue, 0);
      const totalCostBasis = Array.from(bySymbol.values()).reduce((s, x) => s + x.costBasis, 0);
      const totalCash = userAccounts.reduce((s, a) => s + Number(a.balance || 0), 0);
      const unrealizedPnl = totalMarketValue - totalCostBasis;
      const unrealizedPnlPercent = totalCostBasis > 0 ? (unrealizedPnl / totalCostBasis) * 100 : 0;
      const totalDividends = userDividends.reduce((s, v) => s + v, 0);

      const allocation = Array.from(bySymbol.values())
        .map((item) => {
          const pnl = item.marketValue - item.costBasis;
          return {
            symbol: item.symbol,
            shares: Number(item.shares.toFixed(4)),
            marketValue: Number(item.marketValue.toFixed(2)),
            costBasis: Number(item.costBasis.toFixed(2)),
            unrealizedPnl: Number(pnl.toFixed(2)),
            unrealizedPnlPercent: item.costBasis > 0 ? Number(((pnl / item.costBasis) * 100).toFixed(2)) : 0,
            portfolioSharePercent:
              totalMarketValue + totalCash > 0
                ? Number(((item.marketValue / (totalMarketValue + totalCash)) * 100).toFixed(2))
                : 0,
            currency: item.currency,
          };
        })
        .sort((a, b) => b.marketValue - a.marketValue);

      return res.json({
        hidden: false,
        totalMarketValue: Number(totalMarketValue.toFixed(2)),
        totalCostBasis: Number(totalCostBasis.toFixed(2)),
        unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
        unrealizedPnlPercent: Number(unrealizedPnlPercent.toFixed(2)),
        totalDividends: Number(totalDividends.toFixed(2)),
        totalCash: Number(totalCash.toFixed(2)),
        allocation,
      });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to calculate portfolio performance" });
    }
  });
}

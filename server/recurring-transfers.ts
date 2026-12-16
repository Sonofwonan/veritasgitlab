import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { db, hasDatabaseConfig } from "./db";
import { accounts, users, type User } from "@shared/schema";
import { eq } from "drizzle-orm";
import { accountCurrency, formatBalance } from "@shared/balance-currency";
import { accountLabel } from "@shared/account-display";
import { validatePositiveAmount } from "@shared/banking-validation";
import { centsToMoney, moneyToCents } from "@shared/fees";
import { storage } from "./storage";
import { getEffectiveClientControls, getMemoryFallbackStores, getMemoryUsersForAdmin } from "./admin-controls";
import { convertAmountWithFx } from "./market/live-market";
import { fundsAccess } from "./funds-access";
import { audit, recordComplianceAudit } from "./security/store";
import { dispatchNotificationToClient } from "./notifications";

export const RECURRING_FREQUENCIES = ["weekly", "biweekly", "monthly", "quarterly"] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export type RecurringTransferRecord = {
  id: number;
  userId: number;
  fromAccountId: number;
  toAccountId: number;
  amount: string;
  frequency: RecurringFrequency;
  description: string | null;
  status: "active" | "paused" | "completed" | "cancelled";
  nextRunAt: string;
  lastRunAt: string | null;
  endDate: string | null;
  runCount: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  fromAccountLabel?: string;
  toAccountLabel?: string;
};

const memoryRecurring = new Map<number, RecurringTransferRecord>();
let memoryRecurringNextId = 1;

export function resetMemoryRecurringTransfers() {
  memoryRecurring.clear();
  memoryRecurringNextId = 1;
}

export function computeNextRunDate(fromDate: Date, frequency: RecurringFrequency): Date {
  const next = new Date(fromDate.getTime());
  if (frequency === "weekly") {
    next.setUTCDate(next.getUTCDate() + 7);
  } else if (frequency === "biweekly") {
    next.setUTCDate(next.getUTCDate() + 14);
  } else if (frequency === "monthly") {
    next.setUTCMonth(next.getUTCMonth() + 1);
  } else {
    next.setUTCMonth(next.getUTCMonth() + 3);
  }
  return next;
}

function formatRecurringRow(r: any): RecurringTransferRecord {
  return {
    id: Number(r.id),
    userId: Number(r.userId ?? r.user_id),
    fromAccountId: Number(r.fromAccountId ?? r.from_account_id),
    toAccountId: Number(r.toAccountId ?? r.to_account_id),
    amount: String(r.amount),
    frequency: r.frequency,
    description: r.description ?? null,
    status: r.status,
    nextRunAt: new Date(r.nextRunAt ?? r.next_run_at).toISOString(),
    lastRunAt: r.lastRunAt || r.last_run_at ? new Date(r.lastRunAt ?? r.last_run_at).toISOString() : null,
    endDate: r.endDate || r.end_date ? new Date(r.endDate ?? r.end_date).toISOString() : null,
    runCount: Number(r.runCount ?? r.run_count ?? 0),
    lastError: r.lastError ?? r.last_error ?? null,
    createdAt: new Date(r.createdAt ?? r.created_at).toISOString(),
    updatedAt: new Date(r.updatedAt ?? r.updated_at).toISOString(),
  };
}

export async function ensureRecurringTransferTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS recurring_transfers (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_account_id INTEGER NOT NULL,
      to_account_id INTEGER NOT NULL,
      amount NUMERIC NOT NULL,
      frequency TEXT NOT NULL DEFAULT 'monthly',
      description TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      next_run_at TIMESTAMPTZ NOT NULL,
      last_run_at TIMESTAMPTZ,
      end_date TIMESTAMPTZ,
      run_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS recurring_transfers_due_idx ON recurring_transfers(status, next_run_at);
  `);
}

export async function executeDueRecurringTransfers(
  pool: Pool,
  options: { now?: Date; notifyClient?: boolean } = {},
): Promise<{
  processedCount: number;
  succeededCount: number;
  results: Array<{ id: number; status: "executed" | "skipped" | "completed"; detail?: string }>;
}> {
  const now = options.now ?? new Date();
  const notifyClient = options.notifyClient !== false;
  const results: Array<{ id: number; status: "executed" | "skipped" | "completed"; detail?: string }> = [];

  if (!hasDatabaseConfig) {
    const stores = getMemoryFallbackStores();
    const due = Array.from(memoryRecurring.values()).filter(
      (r) => r.status === "active" && new Date(r.nextRunAt).getTime() <= now.getTime(),
    );

    for (const rec of due) {
      if (rec.endDate && new Date(rec.endDate).getTime() < now.getTime()) {
        memoryRecurring.set(rec.id, { ...rec, status: "completed", updatedAt: now.toISOString() });
        results.push({ id: rec.id, status: "completed" });
        continue;
      }

      const owner = stores.users.get(rec.userId);
      const fromAcc = stores.accounts.get(rec.fromAccountId);
      const toAcc = stores.accounts.get(rec.toAccountId);
      if (!owner || owner.accountFrozen || owner.debtClearanceRequired || !fromAcc || !toAcc || fromAcc.isFrozen || toAcc.isFrozen || fromAcc.blockOutgoingTransfers) {
        memoryRecurring.set(rec.id, { ...rec, lastError: "Account restricted or unavailable", updatedAt: now.toISOString() });
        results.push({ id: rec.id, status: "skipped", detail: "Account restricted or unavailable" });
        continue;
      }

      const debitCents = moneyToCents(rec.amount);
      const fromBalCents = moneyToCents(String(fromAcc.balance ?? "0"));
      if (fromBalCents < debitCents) {
        memoryRecurring.set(rec.id, { ...rec, lastError: "Insufficient balance for scheduled transfer", updatedAt: now.toISOString() });
        results.push({ id: rec.id, status: "skipped", detail: "Insufficient balance" });
        continue;
      }

      const fromCurr = accountCurrency(fromAcc, owner);
      const toCurr = accountCurrency(toAcc, owner);
      let creditCents = debitCents;
      if (fromCurr !== toCurr) {
        const fx = await convertAmountWithFx(Number(centsToMoney(debitCents)), fromCurr, toCurr).catch(() => null);
        if (!fx) {
          memoryRecurring.set(rec.id, { ...rec, lastError: "Live FX conversion unavailable", updatedAt: now.toISOString() });
          results.push({ id: rec.id, status: "skipped", detail: "FX unavailable" });
          continue;
        }
        creditCents = moneyToCents(fx.convertedAmount);
      }

      stores.accounts.set(fromAcc.id, { ...fromAcc, balance: centsToMoney(fromBalCents - debitCents) });
      stores.accounts.set(toAcc.id, { ...toAcc, balance: centsToMoney(moneyToCents(String(toAcc.balance ?? "0")) + creditCents) });
      const txnId = stores.nextTransactionId();
      stores.transactions.set(txnId, {
        id: txnId,
        fromAccountId: fromAcc.id,
        toAccountId: toAcc.id,
        amount: centsToMoney(debitCents),
        description: rec.description || `Standing order (${rec.frequency})`,
        transactionType: "transfer",
        status: "completed",
        createdAt: now.toISOString(),
      });

      const nextRun = computeNextRunDate(new Date(rec.nextRunAt), rec.frequency);
      const reachedEnd = rec.endDate && nextRun.getTime() > new Date(rec.endDate).getTime();
      memoryRecurring.set(rec.id, {
        ...rec,
        status: reachedEnd ? "completed" : "active",
        runCount: rec.runCount + 1,
        lastRunAt: now.toISOString(),
        nextRunAt: nextRun.toISOString(),
        lastError: null,
        updatedAt: now.toISOString(),
      });

      results.push({ id: rec.id, status: "executed" });
    }

    return {
      processedCount: results.length,
      succeededCount: results.filter((r) => r.status === "executed").length,
      results,
    };
  }

  const { rows: dueRows } = await pool.query(
    `SELECT * FROM recurring_transfers WHERE status = 'active' AND next_run_at <= $1 ORDER BY next_run_at ASC`,
    [now],
  );

  for (const raw of dueRows) {
    const rec = formatRecurringRow(raw);
    if (rec.endDate && new Date(rec.endDate).getTime() < now.getTime()) {
      await pool.query(`UPDATE recurring_transfers SET status = 'completed', updated_at = NOW() WHERE id = $1`, [rec.id]);
      results.push({ id: rec.id, status: "completed" });
      continue;
    }

    try {
      const [owner] = await db.select().from(users).where(eq(users.id, rec.userId));
      const fromAcc = await storage.getAccount(rec.fromAccountId);
      const toAcc = await storage.getAccount(rec.toAccountId);
      const access = await fundsAccess(pool, rec.userId).catch(() => ({ locked: true }));
      if (!owner || (owner as any).accountFrozen || access.locked || !fromAcc || !toAcc || fromAcc.userId !== rec.userId || toAcc.userId !== rec.userId || (fromAcc as any).isFrozen || (toAcc as any).isFrozen || (fromAcc as any).blockOutgoingTransfers) {
        await pool.query(`UPDATE recurring_transfers SET last_error = $2, updated_at = NOW() WHERE id = $1`, [rec.id, "Account restricted or funds-access hold"]);
        results.push({ id: rec.id, status: "skipped", detail: "Account restricted" });
        continue;
      }

      const controls = await getEffectiveClientControls(pool, rec.userId);
      if (!controls.effective.canTransferInternal || controls.effective.requireApprovalForInternalTransfers) {
        await pool.query(`UPDATE recurring_transfers SET last_error = $2, updated_at = NOW() WHERE id = $1`, [rec.id, "Automatic internal transfers disabled by client controls"]);
        results.push({ id: rec.id, status: "skipped", detail: "Controls blocked" });
        continue;
      }

      const fromCurr = accountCurrency(fromAcc, owner);
      const toCurr = accountCurrency(toAcc, owner);
      let fxConversion:
        | { rate: number; creditedAmount: string; fromCurrency: string; toCurrency: string }
        | undefined;
      if (fromCurr !== toCurr) {
        const fx = await convertAmountWithFx(Number(rec.amount), fromCurr, toCurr).catch(() => null);
        if (!fx) {
          await pool.query(`UPDATE recurring_transfers SET last_error = $2, updated_at = NOW() WHERE id = $1`, [rec.id, "Live FX conversion unavailable"]);
          results.push({ id: rec.id, status: "skipped", detail: "FX unavailable" });
          continue;
        }
        fxConversion = {
          rate: fx.rate,
          creditedAmount: fx.convertedAmount,
          fromCurrency: fromCurr,
          toCurrency: toCurr,
        };
      }

      await storage.transferFunds(
        rec.fromAccountId,
        rec.toAccountId,
        rec.amount,
        fxConversion,
      );

      const nextRun = computeNextRunDate(new Date(rec.nextRunAt), rec.frequency);
      const reachedEnd = rec.endDate && nextRun.getTime() > new Date(rec.endDate).getTime();
      await pool.query(
        `UPDATE recurring_transfers
         SET status = $2,
             run_count = run_count + 1,
             last_run_at = NOW(),
             next_run_at = $3,
             last_error = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [rec.id, reachedEnd ? "completed" : "active", nextRun],
      );

      await recordComplianceAudit({
        targetUserId: rec.userId,
        actorType: "system",
        actorLabel: "Standing Order Engine",
        action: "recurring_transfer_executed",
        category: "money_movement",
        outcome: "success",
        metadata: { recurringTransferId: rec.id, amount: rec.amount, currency: fromCurr, frequency: rec.frequency },
      });

      if (notifyClient) {
        const fmtAmt = formatBalance(rec.amount, fromCurr);
        void dispatchNotificationToClient(pool, owner, {
          channels: ["in_app", "email"],
          category: "transfer",
          priority: "normal",
          subject: `Scheduled Transfer Executed · ${fmtAmt}`,
          body: `Your recurring ${rec.frequency} transfer of ${fmtAmt} from ${accountLabel(fromAcc)} to ${accountLabel(toAcc)} has been executed.`,
          amount: fmtAmt,
          reference: `REC-${rec.id}`,
          sentByStaffName: "Veritas Automated Settlement",
        }).catch(() => {});
      }

      results.push({ id: rec.id, status: "executed" });
    } catch (err: any) {
      await pool.query(
        `UPDATE recurring_transfers SET last_error = $2, updated_at = NOW() WHERE id = $1`,
        [rec.id, String(err?.message || "Execution failed").slice(0, 240)],
      );
      results.push({ id: rec.id, status: "skipped", detail: err?.message });
    }
  }

  return {
    processedCount: results.length,
    succeededCount: results.filter((r) => r.status === "executed").length,
    results,
  };
}

export function registerRecurringTransferRoutes(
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
  app.get("/api/recurring-transfers", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const userId = (req.user as User).id;
    try {
      const controls = await getEffectiveClientControls(pool, userId);
      if (!controls.effective.canScheduleRecurringTransfers) {
        return res.json([]);
      }
      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        const rows = Array.from(memoryRecurring.values())
          .filter((r) => r.userId === userId)
          .sort((a, b) => b.id - a.id)
          .map((r) => ({
            ...r,
            fromAccountLabel: accountLabel(stores.accounts.get(r.fromAccountId) || { accountType: "Account" }),
            toAccountLabel: accountLabel(stores.accounts.get(r.toAccountId) || { accountType: "Account" }),
          }));
        return res.json(rows);
      }

      const [recRes, userAccounts] = await Promise.all([
        pool.query(`SELECT * FROM recurring_transfers WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, [userId]),
        storage.getAccounts(userId),
      ]);
      const accMap = new Map(userAccounts.map((a) => [a.id, accountLabel(a)]));
      return res.json(
        recRes.rows.map((r: any) => {
          const formatted = formatRecurringRow(r);
          return {
            ...formatted,
            fromAccountLabel: accMap.get(formatted.fromAccountId) || `Account #${formatted.fromAccountId}`,
            toAccountLabel: accMap.get(formatted.toAccountId) || `Account #${formatted.toAccountId}`,
          };
        }),
      );
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load recurring transfers" });
    }
  });

  app.post(
    "/api/recurring-transfers",
    requireAuth,
    guards.requireActivatedClient,
    guards.requireFundsAccess,
    guards.requireNoLiquidation,
    async (req, res) => {
      const user = req.user as User;
      try {
        const controls = await getEffectiveClientControls(pool, user.id);
        if (!controls.effective.canScheduleRecurringTransfers) {
          return res.status(403).json({ message: "Recurring transfers are disabled for your profile." });
        }
        const input = z
          .object({
            fromAccountId: z.coerce.number().int().positive(),
            toAccountId: z.coerce.number().int().positive(),
            amount: z.union([z.string(), z.number()]),
            frequency: z.enum(RECURRING_FREQUENCIES).default("monthly"),
            startDate: z.string().trim().optional(),
            endDate: z.string().trim().optional().nullable(),
            description: z.string().trim().max(180).optional().nullable(),
          })
          .strict()
          .parse(req.body);

        if (input.fromAccountId === input.toAccountId) {
          return res.status(400).json({ message: "Choose different source and destination accounts." });
        }
        const amtCheck = validatePositiveAmount(input.amount, {
          label: "Scheduled transfer amount",
          max: controls.effective.dailyInternalTransferLimit ?? undefined,
        });
        if (!amtCheck.valid) return res.status(400).json({ message: amtCheck.message });

        const stores = getMemoryFallbackStores();
        const fromAcc = hasDatabaseConfig ? await storage.getAccount(input.fromAccountId) : stores.accounts.get(input.fromAccountId);
        const toAcc = hasDatabaseConfig ? await storage.getAccount(input.toAccountId) : stores.accounts.get(input.toAccountId);
        if (!fromAcc || fromAcc.userId !== user.id || !toAcc || toAcc.userId !== user.id) {
          return res.status(403).json({ message: "Both accounts must belong to your profile." });
        }

        const start = input.startDate ? new Date(input.startDate) : computeNextRunDate(new Date(), input.frequency);
        if (Number.isNaN(start.getTime())) {
          return res.status(400).json({ message: "Invalid start date." });
        }
        const end = input.endDate ? new Date(input.endDate) : null;
        if (end && (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime())) {
          return res.status(400).json({ message: "End date must be after the first scheduled date." });
        }

        const amountFormatted = amtCheck.value.toFixed(2);
        const nowIso = new Date().toISOString();
        if (!hasDatabaseConfig) {
          const created: RecurringTransferRecord = {
            id: memoryRecurringNextId++,
            userId: user.id,
            fromAccountId: input.fromAccountId,
            toAccountId: input.toAccountId,
            amount: amountFormatted,
            frequency: input.frequency,
            description: input.description || null,
            status: "active",
            nextRunAt: start.toISOString(),
            lastRunAt: null,
            endDate: end ? end.toISOString() : null,
            runCount: 0,
            lastError: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            fromAccountLabel: accountLabel(fromAcc),
            toAccountLabel: accountLabel(toAcc),
          };
          memoryRecurring.set(created.id, created);
          return res.status(201).json(created);
        }

        const { rows: [saved] } = await pool.query(
          `INSERT INTO recurring_transfers (
             user_id, from_account_id, to_account_id, amount, frequency, description, status, next_run_at, end_date
           ) VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8)
           RETURNING *`,
          [user.id, input.fromAccountId, input.toAccountId, amountFormatted, input.frequency, input.description || null, start, end],
        );

        await audit(pool, user.id, "recurring_transfer_created", {
          req,
          category: "money_movement",
          actorType: "client",
          actorLabel: user.clientRef || user.name,
          targetClientRef: user.clientRef ?? null,
          metadata: { recurringId: saved.id, frequency: input.frequency, amount: amountFormatted },
        });

        return res.status(201).json({
          ...formatRecurringRow(saved),
          fromAccountLabel: accountLabel(fromAcc),
          toAccountLabel: accountLabel(toAcc),
        });
      } catch (err: any) {
        if (err instanceof z.ZodError) {
          return res.status(400).json({ message: err.errors[0]?.message || "Invalid recurring transfer" });
        }
        return res.status(500).json({ message: err?.message || "Failed to schedule recurring transfer" });
      }
    },
  );

  app.patch("/api/recurring-transfers/:id", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid recurring transfer ID" });
    const user = req.user as User;
    try {
      const input = z
        .object({
          status: z.enum(["active", "paused", "cancelled"]).optional(),
          frequency: z.enum(RECURRING_FREQUENCIES).optional(),
        })
        .strict()
        .parse(req.body);

      if (!hasDatabaseConfig) {
        const cur = memoryRecurring.get(parsedId.data);
        if (!cur || cur.userId !== user.id) return res.status(404).json({ message: "Recurring transfer not found" });
        const next = {
          ...cur,
          ...(input.status ? { status: input.status } : {}),
          ...(input.frequency ? { frequency: input.frequency } : {}),
          updatedAt: new Date().toISOString(),
        };
        memoryRecurring.set(parsedId.data, next);
        return res.json(next);
      }

      const { rows: [updated] } = await pool.query(
        `UPDATE recurring_transfers
         SET status = COALESCE($3, status),
             frequency = COALESCE($4, frequency),
             updated_at = NOW()
         WHERE id = $1 AND user_id = $2
         RETURNING *`,
        [parsedId.data, user.id, input.status ?? null, input.frequency ?? null],
      );
      if (!updated) return res.status(404).json({ message: "Recurring transfer not found" });
      return res.json(formatRecurringRow(updated));
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid update" });
      }
      return res.status(500).json({ message: err?.message || "Failed to update recurring transfer" });
    }
  });

  app.delete("/api/recurring-transfers/:id", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid recurring transfer ID" });
    const user = req.user as User;
    try {
      if (!hasDatabaseConfig) {
        const cur = memoryRecurring.get(parsedId.data);
        if (!cur || cur.userId !== user.id) return res.status(404).json({ message: "Recurring transfer not found" });
        memoryRecurring.delete(parsedId.data);
        return res.json({ ok: true });
      }
      const { rowCount } = await pool.query(
        `DELETE FROM recurring_transfers WHERE id = $1 AND user_id = $2`,
        [parsedId.data, user.id],
      );
      if (!rowCount) return res.status(404).json({ message: "Recurring transfer not found" });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to delete recurring transfer" });
    }
  });

  app.post("/api/admin/recurring-transfers/process", requireAdmin, async (req, res) => {
    try {
      const result = await executeDueRecurringTransfers(pool, { notifyClient: req.body?.notifyClient !== false });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to process recurring transfers" });
    }
  });

  if (
    hasDatabaseConfig &&
    process.env.NODE_ENV !== "test" &&
    process.env.DISABLE_RECURRING_SCHEDULER !== "true"
  ) {
    const runSafely = () => {
      void executeDueRecurringTransfers(pool).catch((err) => {
        console.warn("[recurring-transfers] Scheduler tick skipped:", err?.message || err);
      });
    };
    const startupTimer = setTimeout(runSafely, 45_000);
    startupTimer.unref?.();
    const interval = setInterval(runSafely, 15 * 60 * 1000);
    interval.unref?.();
  }
}

import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { hasDatabaseConfig } from "./db";
import type { User } from "@shared/schema";
import { CARD_FULFILLMENT_STATUSES, type CardFulfillmentStatus } from "@shared/client-controls";
import { accountCurrency } from "@shared/balance-currency";
import { validatePositiveAmount } from "@shared/banking-validation";
import { centsToMoney, moneyToCents } from "@shared/fees";
import { getEffectiveClientControls, getMemoryCardsMap, getMemoryFallbackStores } from "./admin-controls";
import { comparePasswords, hashPassword, SecurityError } from "./security/crypto";
import { audit, consumeFactor, rateLimit, recordComplianceAudit, withSecurity } from "./security/store";

export type CardTransactionRecord = {
  id: number;
  cardId: number;
  userId: number;
  merchant: string;
  category: string;
  amount: string;
  currency: string;
  status: "approved" | "declined";
  declineReason: string | null;
  createdAt: string;
};

type MemoryCardSecrets = {
  panEncrypted: string;
  cvvEncrypted: string;
  pinHash: string | null;
};

const memoryCardSecrets = new Map<number, MemoryCardSecrets>();
const memoryCardTxns = new Map<number, CardTransactionRecord>();
let memoryCardTxnNextId = 1;
const ephemeralProcessKey = randomBytes(32);

export function resetMemoryCardsLifecycle() {
  memoryCardSecrets.clear();
  memoryCardTxns.clear();
  memoryCardTxnNextId = 1;
}

function resolveCardCipherKey(): Buffer {
  const raw = (process.env.MFA_ENCRYPTION_KEY || process.env.SESSION_SECRET || "").trim();
  if (raw) {
    return createHash("sha256").update(`veritas:cards:${raw}`).digest();
  }
  return ephemeralProcessKey;
}

function encryptCardValue(plain: string, cardId: number): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", resolveCardCipherKey(), iv);
  cipher.setAAD(Buffer.from(`card:${cardId}`));
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `c1.${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${enc.toString("base64")}`;
}

function decryptCardValue(cipherText: string, cardId: number): string {
  const [ver, iv, tag, data] = cipherText.split(".");
  if (ver !== "c1" || !iv || !tag || !data) throw new Error("Invalid card payload");
  const decipher = createDecipheriv("aes-256-gcm", resolveCardCipherKey(), Buffer.from(iv, "base64"));
  decipher.setAAD(Buffer.from(`card:${cardId}`));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

function computeLuhnCheckDigit(prefix15: string): string {
  let sum = 0;
  for (let i = 0; i < prefix15.length; i++) {
    let digit = Number(prefix15[prefix15.length - 1 - i]);
    if (i % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return String((10 - (sum % 10)) % 10);
}

function buildValidPanEndingIn(network: string, last4: string): string {
  const prefix = network === "Mastercard" ? "542529" : network === "Amex" ? "371449" : "453201";
  const rand5 = String(randomInt(10000, 99999));
  for (let d = 0; d <= 9; d++) {
    const candidate = `${prefix}${rand5}${d}${last4}`;
    if (computeLuhnCheckDigit(candidate.slice(0, 15)) === candidate[15]) {
      return candidate;
    }
  }
  return `${prefix}${rand5}0${last4}`.slice(0, 16);
}

export async function ensureCardLifecycleTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    ALTER TABLE client_cards ADD COLUMN IF NOT EXISTS fulfillment_status TEXT NOT NULL DEFAULT 'ordered';
    ALTER TABLE client_cards ADD COLUMN IF NOT EXISTS pin_hash TEXT;
    ALTER TABLE client_cards ADD COLUMN IF NOT EXISTS pan_encrypted TEXT;
    ALTER TABLE client_cards ADD COLUMN IF NOT EXISTS cvv_encrypted TEXT;

    CREATE TABLE IF NOT EXISTS card_transactions (
      id SERIAL PRIMARY KEY,
      card_id INTEGER NOT NULL REFERENCES client_cards(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      merchant TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      amount NUMERIC NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      status TEXT NOT NULL DEFAULT 'approved',
      decline_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS card_transactions_card_idx ON card_transactions(card_id, created_at DESC);
  `);
}

export function registerCardLifecycleRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireAuth: RequestHandler,
) {
  const staffLabel = (req: any) =>
    req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Configured Administrator";

  app.post("/api/cards/:id/reveal", requireAuth, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canAccessCards || !controls.effective.canRevealCardDetails) {
        return res.status(403).json({ message: "Card credential reveal is disabled by your administrator." });
      }
      const input = z
        .object({
          currentPassword: z.string().min(1, "Enter your current password.").max(128),
          code: z.string().trim().max(128).optional(),
        })
        .strict()
        .parse(req.body);

      await rateLimit(`card-reveal:${user.id}`, 10);
      await withSecurity(user.id, async (dbClient, state, secUser) => {
        if (!(await comparePasswords(input.currentPassword, secUser.password))) {
          throw new SecurityError(400, "Your current password is incorrect.");
        }
        if (state.mfa_enabled) {
          await consumeFactor(dbClient, state, input.code || "");
        }
      });

      let pan: string;
      let cvv: string;
      let expiry: string;
      let network: string;

      if (!hasDatabaseConfig) {
        const card = getMemoryCardsMap().get(cardId.data);
        if (!card || card.userId !== user.id) return res.status(404).json({ message: "Card not found" });
        let sec = memoryCardSecrets.get(card.id);
        if (!sec) {
          const generatedPan = buildValidPanEndingIn(card.network, card.last4);
          const generatedCvv = String(randomInt(100, 1000));
          sec = {
            panEncrypted: encryptCardValue(generatedPan, card.id),
            cvvEncrypted: encryptCardValue(generatedCvv, card.id),
            pinHash: null,
          };
          memoryCardSecrets.set(card.id, sec);
        }
        pan = decryptCardValue(sec.panEncrypted, card.id);
        cvv = decryptCardValue(sec.cvvEncrypted, card.id);
        expiry = card.expiry;
        network = card.network;
      } else {
        const { rows: [card] } = await pool.query(
          `SELECT id, user_id, last4, expiry, network, pan_encrypted, cvv_encrypted
           FROM client_cards WHERE id = $1 AND user_id = $2`,
          [cardId.data, user.id],
        );
        if (!card) return res.status(404).json({ message: "Card not found" });

        if (!card.pan_encrypted || !card.cvv_encrypted) {
          pan = buildValidPanEndingIn(card.network, card.last4);
          cvv = String(randomInt(100, 1000));
          await pool.query(
            `UPDATE client_cards SET pan_encrypted = $2, cvv_encrypted = $3 WHERE id = $1`,
            [card.id, encryptCardValue(pan, card.id), encryptCardValue(cvv, card.id)],
          );
        } else {
          try {
            pan = decryptCardValue(card.pan_encrypted, card.id);
            cvv = decryptCardValue(card.cvv_encrypted, card.id);
          } catch {
            pan = buildValidPanEndingIn(card.network, card.last4);
            cvv = String(randomInt(100, 1000));
            await pool.query(
              `UPDATE client_cards SET pan_encrypted = $2, cvv_encrypted = $3 WHERE id = $1`,
              [card.id, encryptCardValue(pan, card.id), encryptCardValue(cvv, card.id)],
            );
          }
        }
        expiry = card.expiry;
        network = card.network;

        await audit(pool, user.id, "card_credentials_revealed", {
          req,
          category: "card_control",
          actorType: "client",
          actorLabel: user.clientRef || user.name,
          targetClientRef: user.clientRef ?? null,
          metadata: { cardId: card.id, last4: card.last4 },
        });
      }

      res.set("Cache-Control", "no-store");
      return res.json({
        cardNumber: pan,
        formattedCardNumber: pan.replace(/(.{4})/g, "$1 ").trim(),
        cvv,
        expiry,
        network,
      });
    } catch (err: any) {
      if (err instanceof SecurityError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid input" });
      return res.status(500).json({ message: err?.message || "Failed to reveal card details" });
    }
  });

  app.post("/api/cards/:id/pin", requireAuth, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    const user = req.user as User;
    try {
      const controls = await getEffectiveClientControls(pool, user.id);
      if (!controls.effective.canManageOwnCards) {
        return res.status(403).json({ message: "Self-service card controls are managed by your advisor." });
      }
      const input = z
        .object({
          pin: z.string().regex(/^\d{4}$/, "PIN must be exactly 4 digits."),
        })
        .strict()
        .parse(req.body);
      const pinHash = await hashPassword(input.pin);

      if (!hasDatabaseConfig) {
        const cardsMap = getMemoryCardsMap();
        const card = cardsMap.get(cardId.data);
        if (!card || card.userId !== user.id) return res.status(404).json({ message: "Card not found" });
        const prevSec = memoryCardSecrets.get(card.id) ?? {
          panEncrypted: encryptCardValue(buildValidPanEndingIn(card.network, card.last4), card.id),
          cvvEncrypted: encryptCardValue(String(randomInt(100, 1000)), card.id),
          pinHash: null,
        };
        memoryCardSecrets.set(card.id, { ...prevSec, pinHash });
        cardsMap.set(card.id, { ...card, pinSet: true });
        return res.json({ ok: true, pinSet: true });
      }

      const { rowCount } = await pool.query(
        `UPDATE client_cards SET pin_hash = $3 WHERE id = $1 AND user_id = $2`,
        [cardId.data, user.id, pinHash],
      );
      if (!rowCount) return res.status(404).json({ message: "Card not found" });

      await audit(pool, user.id, "card_pin_updated", {
        req,
        category: "card_control",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { cardId: cardId.data },
      });
      return res.json({ ok: true, pinSet: true });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid PIN" });
      return res.status(500).json({ message: err?.message || "Failed to update card PIN" });
    }
  });

  app.post("/api/cards/:id/activate", requireAuth, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    const user = req.user as User;
    try {
      if (!hasDatabaseConfig) {
        const cardsMap = getMemoryCardsMap();
        const card = cardsMap.get(cardId.data);
        if (!card || card.userId !== user.id) return res.status(404).json({ message: "Card not found" });
        const updated = { ...card, fulfillmentStatus: "activated" as CardFulfillmentStatus, status: "active" as const };
        cardsMap.set(card.id, updated);
        return res.json({ ok: true, card: updated });
      }
      const { rows: [updated] } = await pool.query(
        `UPDATE client_cards
         SET fulfillment_status = 'activated',
             status = CASE WHEN status = 'frozen' OR status = 'cancelled' THEN status ELSE 'active' END
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id AS "userId", fulfillment_status AS "fulfillmentStatus", status`,
        [cardId.data, user.id],
      );
      if (!updated) return res.status(404).json({ message: "Card not found" });
      await audit(pool, user.id, "card_activated", {
        req,
        category: "card_control",
        actorType: "client",
        actorLabel: user.clientRef || user.name,
        targetClientRef: user.clientRef ?? null,
        metadata: { cardId: cardId.data },
      });
      return res.json({ ok: true, card: updated });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to activate card" });
    }
  });

  app.get("/api/cards/:id/transactions", requireAuth, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        const card = getMemoryCardsMap().get(cardId.data);
        if (!card || card.userId !== userId) return res.status(404).json({ message: "Card not found" });
        return res.json(
          Array.from(memoryCardTxns.values())
            .filter((t) => t.cardId === cardId.data && t.userId === userId)
            .sort((a, b) => b.id - a.id),
        );
      }
      const { rows } = await pool.query(
        `SELECT id, card_id AS "cardId", user_id AS "userId", merchant, category,
                amount::text AS amount, currency, status, decline_reason AS "declineReason", created_at AS "createdAt"
         FROM card_transactions
         WHERE card_id = $1 AND user_id = $2
         ORDER BY created_at DESC, id DESC`,
        [cardId.data, userId],
      );
      return res.json(rows.map((r: any) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load card activity" });
    }
  });

  app.patch("/api/admin/cards/:id/fulfillment", requireAdmin, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    try {
      const input = z
        .object({
          fulfillmentStatus: z.enum(CARD_FULFILLMENT_STATUSES),
        })
        .strict()
        .parse(req.body);

      if (!hasDatabaseConfig) {
        const cardsMap = getMemoryCardsMap();
        const existing = cardsMap.get(cardId.data);
        if (!existing) return res.status(404).json({ message: "Card not found" });
        const updated = { ...existing, fulfillmentStatus: input.fulfillmentStatus };
        cardsMap.set(existing.id, updated);
        return res.json({ ok: true, card: updated });
      }
      const { rows: [updated] } = await pool.query(
        `UPDATE client_cards SET fulfillment_status = $2 WHERE id = $1
         RETURNING id, user_id AS "userId", fulfillment_status AS "fulfillmentStatus", status`,
        [cardId.data, input.fulfillmentStatus],
      );
      if (!updated) return res.status(404).json({ message: "Card not found" });
      await recordComplianceAudit({
        req,
        targetUserId: updated.userId,
        category: "card_control",
        action: "admin_card_fulfillment_updated",
        severity: "info",
        actorType: "admin",
        actorLabel: staffLabel(req),
        metadata: { cardId: cardId.data, fulfillmentStatus: input.fulfillmentStatus },
      });
      return res.json({ ok: true, card: updated });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid status" });
      return res.status(500).json({ message: err?.message || "Failed to update fulfillment status" });
    }
  });

  app.post("/api/admin/cards/:id/authorize", requireAdmin, async (req, res) => {
    const cardId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!cardId.success) return res.status(400).json({ message: "Invalid card ID" });
    try {
      const input = z
        .object({
          merchant: z.string().trim().min(2).max(120),
          category: z.string().trim().min(2).max(60).default("merchant_pos"),
          amount: z.union([z.string(), z.number()]),
          channel: z.enum(["pos", "online", "international"]).default("pos"),
        })
        .strict()
        .parse(req.body);
      const amtCheck = validatePositiveAmount(input.amount, { label: "Charge amount" });
      if (!amtCheck.valid) return res.status(400).json({ message: amtCheck.message });
      const amountStr = amtCheck.value.toFixed(2);
      const amountCents = moneyToCents(amountStr);
      const staff = staffLabel(req);

      if (!hasDatabaseConfig) {
        const stores = getMemoryFallbackStores();
        const card = getMemoryCardsMap().get(cardId.data);
        if (!card) return res.status(404).json({ message: "Card not found" });
        const linkedAcc = card.accountId ? stores.accounts.get(card.accountId) : null;
        const owner = stores.users.get(card.userId);
        const currency = linkedAcc ? accountCurrency(linkedAcc, owner) : "USD";

        let declineReason: string | null = null;
        if (card.status !== "active") declineReason = `Card status is ${card.status}`;
        else if (input.channel === "online" && !card.onlinePayments) declineReason = "Online payments disabled";
        else if (input.channel === "international" && !card.internationalSpend) declineReason = "International spend disabled";
        else if (moneyToCents(String(card.dailyLimit || "0")) < amountCents) declineReason = "Exceeds card daily limit";
        else if (!linkedAcc) declineReason = "No funding cash account linked to card";
        else if (moneyToCents(String(linkedAcc.balance ?? "0")) < amountCents) declineReason = "Insufficient cash balance";

        const txnRecord: CardTransactionRecord = {
          id: memoryCardTxnNextId++,
          cardId: card.id,
          userId: card.userId,
          merchant: input.merchant,
          category: input.category,
          amount: amountStr,
          currency,
          status: declineReason ? "declined" : "approved",
          declineReason,
          createdAt: new Date().toISOString(),
        };
        memoryCardTxns.set(txnRecord.id, txnRecord);

        if (!declineReason && linkedAcc) {
          stores.accounts.set(linkedAcc.id, {
            ...linkedAcc,
            balance: centsToMoney(moneyToCents(String(linkedAcc.balance ?? "0")) - amountCents),
          });
          const ledgerId = stores.nextTransactionId();
          stores.transactions.set(ledgerId, {
            id: ledgerId,
            fromAccountId: linkedAcc.id,
            toAccountId: null,
            amount: amountStr,
            description: `Card charge · ${input.merchant} (•••• ${card.last4})`,
            transactionType: "payment",
            status: "completed",
            createdAt: new Date().toISOString(),
          });
        }
        return res.status(declineReason ? 422 : 201).json({ ok: !declineReason, transaction: txnRecord });
      }

      const c = await pool.connect();
      let txnOut: CardTransactionRecord;
      try {
        await c.query("BEGIN");
        const { rows: [card] } = await c.query(`SELECT * FROM client_cards WHERE id = $1 FOR UPDATE`, [cardId.data]);
        if (!card) {
          await c.query("ROLLBACK");
          return res.status(404).json({ message: "Card not found" });
        }
        let linkedAcc: any = null;
        if (card.account_id) {
          const { rows } = await c.query(`SELECT * FROM accounts WHERE id = $1 FOR UPDATE`, [card.account_id]);
          linkedAcc = rows[0] ?? null;
        }
        const currency = linkedAcc ? accountCurrency({ currency: linkedAcc.currency }, null) : "USD";

        let declineReason: string | null = null;
        if (card.status !== "active") declineReason = `Card status is ${card.status}`;
        else if (input.channel === "online" && !card.online_payments) declineReason = "Online payments disabled";
        else if (input.channel === "international" && !card.international_spend) declineReason = "International spend disabled";
        else if (moneyToCents(String(card.daily_limit || "0")) < amountCents) declineReason = "Exceeds card daily limit";
        else if (!linkedAcc) declineReason = "No funding cash account linked to card";
        else if (moneyToCents(String(linkedAcc.balance ?? "0")) < amountCents) declineReason = "Insufficient cash balance";

        if (!declineReason && linkedAcc) {
          await c.query(`UPDATE accounts SET balance = balance - $1 WHERE id = $2`, [amountStr, linkedAcc.id]);
          const { rows: [tRow] } = await c.query(
            `INSERT INTO transactions (
               from_account_id, to_account_id, amount, description, transaction_type, status,
               entry_origin, created_by_staff_name, approved_by_staff_name, approved_at, is_demo
             ) VALUES ($1, NULL, $2, $3, 'payment', 'completed', 'staff', $4, $4, NOW(), FALSE)
             RETURNING id`,
            [linkedAcc.id, amountStr, `Card charge · ${input.merchant} (•••• ${card.last4})`, staff],
          );
          await c.query(`SELECT record_cash_posting($1, $2)`, [tRow.id, linkedAcc.id]);
        }

        const { rows: [savedCardTxn] } = await c.query(
          `INSERT INTO card_transactions (card_id, user_id, merchant, category, amount, currency, status, decline_reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, card_id AS "cardId", user_id AS "userId", merchant, category,
                     amount::text AS amount, currency, status, decline_reason AS "declineReason", created_at AS "createdAt"`,
          [
            card.id,
            card.user_id,
            input.merchant,
            input.category,
            amountStr,
            currency,
            declineReason ? "declined" : "approved",
            declineReason,
          ],
        );
        txnOut = { ...savedCardTxn, createdAt: new Date(savedCardTxn.createdAt).toISOString() };
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }

      return res.status(txnOut.status === "declined" ? 422 : 201).json({
        ok: txnOut.status === "approved",
        transaction: txnOut,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message || "Invalid authorization request" });
      return res.status(500).json({ message: err?.message || "Failed to authorize card transaction" });
    }
  });
}

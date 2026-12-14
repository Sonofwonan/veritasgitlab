import { db } from "./db";
import { eq, sql, and, isNull } from "drizzle-orm";
import { moneyToCents } from "@shared/fees";
import {
  users, accounts, transactions, investments, payees, institutionalTransfers,
  type User, type InsertUser, type Account, type InsertAccount,
  type Transaction, type InsertTransaction, type Investment, type InsertInvestment,
  type Payee, type InsertPayee,
  type InstitutionalTransfer, type InsertInstitutionalTransfer
} from "@shared/schema";
import { generateNumericAccountNumber } from "@shared/banking-validation";
import { enrollAccountMaintenanceIfConfigured } from "./fees/routes";

export type HoldingFixedTermLock = {
  fixedTermProductId?: number | null;
  fixedTermLabel: string;
  fixedTermMonths: number;
  fixedTermApy?: string | null;
  fixedTermStartDate: Date;
  fixedTermMaturityDate: Date;
  fixedTermLocked?: boolean;
  fixedTermAdminNotes?: string | null;
  fixedTermAgreedAt?: Date | null;
  earlyWithdrawalAllowed?: boolean;
  earlyPenaltyPercent?: string;
};

export function isInvestmentFixedTermLocked(
  inv: Pick<Investment, "fixedTermLocked" | "fixedTermMaturityDate">,
  asOf: Date = new Date(),
): boolean {
  if (!inv.fixedTermLocked) return false;
  if (!inv.fixedTermMaturityDate) return true;
  return new Date(inv.fixedTermMaturityDate).getTime() > asOf.getTime();
}

export interface IStorage {
  // Users
  getUser(id: number): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserByClientRef(clientRef: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  updateUser(id: number, data: Partial<User>): Promise<User>;

  // Accounts
  getAccounts(userId: number): Promise<Account[]>;
  getAccount(id: number): Promise<Account | undefined>;
  createAccount(account: InsertAccount): Promise<Account>;
  
  // Investments
  getInvestments(accountId: number): Promise<Investment[]>;
  updateInvestmentPrice(id: number, currentPrice: string): Promise<void>;
  
  // Transactions (Atomic Operations)
  transferFunds(
    fromAccountId: number,
    toAccountId: number,
    amount: string,
    fxConversion?: { rate: number; creditedAmount: string; fromCurrency: string; toCurrency: string },
  ): Promise<Transaction>;
  buyAsset(
    accountId: number,
    symbol: string,
    amount: string,
    price: number,
    fixedTerm?: HoldingFixedTermLock,
  ): Promise<Investment>;
  sellAsset(
    accountId: number,
    symbol: string,
    shares: string,
    price: number,
    options?: { investmentId?: number },
  ): Promise<Investment>;
  // Payees
  getPayees(userId: number): Promise<Payee[]>;
  createPayee(payee: InsertPayee): Promise<Payee>;
  deletePayee(id: number, userId: number): Promise<void>;

  // Institutional Transfers
  createInstitutionalTransfer(data: InsertInstitutionalTransfer): Promise<InstitutionalTransfer>;
  getInstitutionalTransfers(userId: number): Promise<InstitutionalTransfer[]>;
  getAllInstitutionalTransfers(): Promise<InstitutionalTransfer[]>;
  updateInstitutionalTransferStatus(id: number, status: string, estimatedCompletionDate?: Date, adminNotes?: string): Promise<InstitutionalTransfer>;
}

export class DatabaseStorage implements IStorage {
  // ... existing methods ...

  async getPayees(userId: number): Promise<Payee[]> {
    return await db.select().from(payees).where(eq(payees.userId, userId));
  }

  async createPayee(insertPayee: InsertPayee): Promise<Payee> {
    const [payee] = await db.insert(payees).values(insertPayee).returning();
    return payee;
  }

  async deletePayee(id: number, userId: number): Promise<void> {
    await db.delete(payees).where(and(eq(payees.id, id), eq(payees.userId, userId)));
  }

  async getUser(id: number): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email));
    return user;
  }

  async getUserByClientRef(clientRef: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.clientRef, clientRef));
    return user;
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const [user] = await db.insert(users).values(insertUser).returning();
    return user;
  }

  async updateUser(id: number, data: Partial<User>): Promise<User> {
    const [user] = await db.update(users)
      .set(data)
      .where(eq(users.id, id))
      .returning();
    if (!user) throw new Error("User not found");
    return user;
  }

  async getAccounts(userId: number): Promise<Account[]> {
    try {
      // Updates can move PostgreSQL rows physically. Keep account previews and
      // primary-account fallbacks stable across fee/transfer refreshes.
      return await db.select().from(accounts).where(eq(accounts.userId, userId)).orderBy(accounts.id);
    } catch (err) {
      console.error('Error fetching accounts for user:', userId, err);
      throw err;
    }
  }

  async getAccount(id: number): Promise<Account | undefined> {
    const [account] = await db.select().from(accounts).where(eq(accounts.id, id));
    return account;
  }

  async createAccount(insertAccount: any): Promise<Account> {
    const [account] = await db.insert(accounts).values({
      userId: insertAccount.userId,
      accountNumber: insertAccount.accountNumber || generateNumericAccountNumber(),
      accountType: insertAccount.accountType,
      displayName: insertAccount.displayName ?? null,
      balance: String(insertAccount.balance || "0"),
      currency: insertAccount.currency ?? null,
      isDemo: insertAccount.isDemo ?? true,
    }).returning();
    await enrollAccountMaintenanceIfConfigured(account.id);
    const refreshed = await this.getAccount(account.id);
    return refreshed ?? account;
  }

  async deleteAccount(id: number, userId: number): Promise<void> {
    await db.delete(accounts).where(and(eq(accounts.id, id), eq(accounts.userId, userId)));
  }

  async getInvestments(accountId: number): Promise<Investment[]> {
    return await db.select().from(investments).where(eq(investments.accountId, accountId));
  }

  async updateInvestmentPrice(id: number, currentPrice: string): Promise<void> {
    await db.update(investments).set({ currentPrice }).where(eq(investments.id, id));
  }

  async transferFunds(
    fromAccountId: number,
    toAccountId: number,
    amount: string,
    fxConversion?: { rate: number; creditedAmount: string; fromCurrency: string; toCurrency: string },
  ): Promise<Transaction> {
    if (moneyToCents(amount) <= 0n) throw new Error("Amount must be positive");
    if (fromAccountId === toAccountId) throw new Error("Choose two different accounts");
    return await db.transaction(async (tx) => {
      // 1. Deduct from sender
      // Lock before checking: a fee worker may be spending the same cash.
      const lockedAccounts = await tx.select().from(accounts)
        .where(sql`${accounts.id} IN (${fromAccountId}, ${toAccountId})`)
        .orderBy(accounts.id).for("update");
      const fromAccount = lockedAccounts.find(a => a.id === fromAccountId);
      if (!fromAccount) throw new Error("Source account not found");
      if (Number(fromAccount.balance) < Number(amount)) throw new Error("Insufficient funds");

      // 2. Add to receiver if it's an internal transfer (same user)
      const toAccount = lockedAccounts.find(a => a.id === toAccountId);
      const status = (toAccount && toAccount.userId === fromAccount.userId) ? 'completed' : 'pending';
      const creditAmount = fxConversion && status === 'completed' ? fxConversion.creditedAmount : amount;

      if (status === 'completed' && toAccount) {
        if (fxConversion && moneyToCents(creditAmount) <= 0n) {
          throw new Error("Converted transfer amount must be positive");
        }
        await tx.update(accounts)
          .set({ balance: sql`${accounts.balance} - ${amount}` })
          .where(eq(accounts.id, fromAccountId));
        await tx.update(accounts)
          .set({ balance: sql`${accounts.balance} + ${creditAmount}` })
          .where(eq(accounts.id, toAccountId));

        if (fxConversion && fxConversion.fromCurrency !== fxConversion.toCurrency) {
          const rateLabel = fxConversion.rate.toFixed(4);
          const desc = `FX internal transfer: ${fxConversion.fromCurrency} ${amount} → ${fxConversion.toCurrency} ${creditAmount} @ ${rateLabel}`;
          const [debitTxn] = await tx.insert(transactions).values({
            fromAccountId,
            toAccountId: null,
            amount,
            description: `${desc} (Debit)`,
            transactionType: 'transfer',
            status: 'completed',
            cashDebitDeferred: false,
            isDemo: false,
          }).returning();
          const [creditTxn] = await tx.insert(transactions).values({
            fromAccountId: null,
            toAccountId,
            amount: creditAmount,
            description: `${desc} (Credit)`,
            transactionType: 'transfer',
            status: 'completed',
            cashDebitDeferred: false,
            isDemo: false,
          }).returning();
          await tx.execute(sql`SELECT record_cash_posting(${debitTxn.id}::integer,${fromAccountId}::integer)`);
          await tx.execute(sql`SELECT record_cash_posting(${creditTxn.id}::integer,${toAccountId}::integer)`);
          return debitTxn;
        }
      }

      // 3. Record transaction (same currency or external pending)
      const [transaction] = await tx.insert(transactions).values({
        fromAccountId,
        toAccountId,
        amount,
        description: status === 'completed' ? "Transfer between your accounts" : "Transfer request",
        transactionType: 'transfer',
        status: status,
        cashDebitDeferred: status === 'pending',
        isDemo: false,
      }).returning();
      if (status === 'completed') {
        await tx.execute(sql`SELECT record_cash_posting(${transaction.id}::integer,${fromAccountId}::integer)`);
        await tx.execute(sql`SELECT record_cash_posting(${transaction.id}::integer,${toAccountId}::integer)`);
      }

      return transaction;
    });
  }

  async buyAsset(
    accountId: number,
    symbol: string,
    amount: string,
    price: number,
    fixedTerm?: HoldingFixedTermLock,
  ): Promise<Investment> {
    if (moneyToCents(amount) <= 0n) throw new Error("Amount must be positive");
    if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid price");
    return await db.transaction(async (tx) => {
      // 1. Check balance
      const [account] = await tx.select().from(accounts).where(eq(accounts.id, accountId)).for("update");
      if (!account) throw new Error("Account not found");
      if (Number(account.balance) < Number(amount)) throw new Error("Insufficient funds");

      // 2. Deduct balance
      await tx.update(accounts)
        .set({ balance: sql`${accounts.balance} - ${amount}` })
        .where(eq(accounts.id, accountId));

      // 3. Calculate shares
      const shares = (Number(amount) / price).toFixed(4);

      // 4. Insert separate fixed-term lot when fixedTerm is provided, otherwise merge into unlocked lot
      let investment: Investment;
      if (fixedTerm) {
        const [created] = await tx.insert(investments).values({
          accountId,
          symbol,
          shares,
          purchasePrice: String(price),
          currentPrice: String(price),
          fixedTermProductId: fixedTerm.fixedTermProductId ?? null,
          fixedTermLabel: fixedTerm.fixedTermLabel,
          fixedTermMonths: fixedTerm.fixedTermMonths,
          fixedTermApy: fixedTerm.fixedTermApy ?? null,
          fixedTermStartDate: fixedTerm.fixedTermStartDate,
          fixedTermMaturityDate: fixedTerm.fixedTermMaturityDate,
          fixedTermLocked: fixedTerm.fixedTermLocked ?? true,
          fixedTermAdminNotes: fixedTerm.fixedTermAdminNotes ?? null,
          fixedTermAgreedAt: fixedTerm.fixedTermAgreedAt ?? new Date(),
          earlyWithdrawalAllowed: fixedTerm.earlyWithdrawalAllowed ?? true,
          earlyPenaltyPercent: fixedTerm.earlyPenaltyPercent ?? "2.50",
        }).returning();
        investment = created;
      } else {
        const [existingUnlocked] = await tx.select().from(investments)
          .where(
            and(
              eq(investments.accountId, accountId),
              eq(investments.symbol, symbol),
              eq(investments.fixedTermLocked, false),
              isNull(investments.fixedTermMonths),
            ),
          )
          .for("update");

        if (existingUnlocked) {
          const [updated] = await tx.update(investments)
            .set({
              shares: sql`${investments.shares} + ${shares}`,
              purchasePrice: sql`((${investments.shares} * ${investments.purchasePrice}) + (${shares}::numeric * ${price}::numeric)) / (${investments.shares} + ${shares})`,
              currentPrice: String(price),
            })
            .where(eq(investments.id, existingUnlocked.id))
            .returning();
          investment = updated;
        } else {
          const [created] = await tx.insert(investments).values({
            accountId,
            symbol,
            shares,
            purchasePrice: String(price),
            currentPrice: String(price),
          }).returning();
          investment = created;
        }
      }

      // 5. Record transaction
      const [transaction] = await tx.insert(transactions).values({
        fromAccountId: accountId,
        amount,
        description: fixedTerm
          ? `Purchase of ${shares} shares of ${symbol} (${fixedTerm.fixedTermMonths}M Fixed Term)`
          : `Purchase of ${shares} shares of ${symbol}`,
        transactionType: 'buy',
        status: 'completed',
        isDemo: false,
      }).returning();
      await tx.execute(sql`SELECT record_cash_posting(${transaction.id}::integer,${accountId}::integer)`);
      return investment;
    });
  }

  async sellAsset(
    accountId: number,
    symbol: string,
    shares: string,
    price: number,
    options?: { investmentId?: number },
  ): Promise<Investment> {
    if (!Number.isFinite(Number(shares)) || Number(shares) <= 0 || !Number.isFinite(price) || price <= 0) {
      throw new Error("Invalid sale");
    }
    const requestedShares = Number(shares);
    return await db.transaction(async (tx) => {
      const [account] = await tx.select().from(accounts).where(eq(accounts.id, accountId)).for("update");
      if (!account) throw new Error("Account not found");

      const lots = await tx.select().from(investments)
        .where(and(eq(investments.accountId, accountId), eq(investments.symbol, symbol)))
        .orderBy(investments.id)
        .for("update");

      if (lots.length === 0) throw new Error("Insufficient shares");

      let resultInvestment: Investment | null = null;
      if (options?.investmentId) {
        const target = lots.find((l) => l.id === options.investmentId);
        if (!target) throw new Error("Selected investment lot not found");
        if (isInvestmentFixedTermLocked(target)) {
          const matIso = target.fixedTermMaturityDate
            ? new Date(target.fixedTermMaturityDate).toISOString().slice(0, 10)
            : null;
          throw Object.assign(
            new Error(
              `This ${symbol} investment is locked under a fixed term${matIso ? ` until ${matIso}` : ""}. Only Veritas Support can modify or release fixed terms — submit an Early Release Request or contact Support.`,
            ),
            { status: 403 },
          );
        }
        if (Number(target.shares) + 0.00001 < requestedShares) {
          throw new Error("Insufficient shares in selected lot");
        }
        const nextShares = Number(target.shares) - requestedShares;
        if (nextShares <= 0.0001) {
          await tx.delete(investments).where(eq(investments.id, target.id));
          resultInvestment = { ...target, shares: "0" };
        } else {
          const [updated] = await tx.update(investments)
            .set({ shares: nextShares.toFixed(4) })
            .where(eq(investments.id, target.id))
            .returning();
          resultInvestment = updated;
        }
      } else {
        const unlockedLots = lots.filter((l) => !isInvestmentFixedTermLocked(l));
        const lockedLots = lots.filter((l) => isInvestmentFixedTermLocked(l));
        const unlockedTotal = unlockedLots.reduce((sum, l) => sum + Number(l.shares), 0);
        const combinedTotal = lots.reduce((sum, l) => sum + Number(l.shares), 0);

        if (combinedTotal <= 0) throw new Error("Insufficient shares");
        if (unlockedTotal + 0.00001 < requestedShares) {
          if (lockedLots.length > 0) {
            const earliestMat = lockedLots
              .map((l) => (l.fixedTermMaturityDate ? new Date(l.fixedTermMaturityDate).getTime() : Infinity))
              .sort((a, b) => a - b)[0];
            const matIso = Number.isFinite(earliestMat)
              ? new Date(earliestMat).toISOString().slice(0, 10)
              : null;
            throw Object.assign(
              new Error(
                `${symbol} shares are locked under a fixed term${matIso ? ` until ${matIso}` : ""}. Only Veritas Support can modify or release fixed terms — submit an Early Release Request or contact Support.`,
              ),
              { status: 403 },
            );
          }
          throw new Error("Insufficient shares");
        }

        let remainingToSell = requestedShares;
        for (const lot of unlockedLots) {
          if (remainingToSell <= 0.00001) break;
          const lotShares = Number(lot.shares);
          if (lotShares <= remainingToSell + 0.0001) {
            await tx.delete(investments).where(eq(investments.id, lot.id));
            remainingToSell -= lotShares;
            resultInvestment = { ...lot, shares: "0" };
          } else {
            const nextShares = lotShares - remainingToSell;
            const [updated] = await tx.update(investments)
              .set({ shares: nextShares.toFixed(4) })
              .where(eq(investments.id, lot.id))
              .returning();
            remainingToSell = 0;
            resultInvestment = updated;
          }
        }
      }

      if (!resultInvestment) throw new Error("Insufficient shares");

      const amount = (requestedShares * price).toFixed(2);

      // Add cash proceeds
      await tx.update(accounts)
        .set({ balance: sql`${accounts.balance} + ${amount}` })
        .where(eq(accounts.id, accountId));

      // Record transaction
      const [transaction] = await tx.insert(transactions).values({
        toAccountId: accountId,
        amount,
        description: `Sale of ${shares} shares of ${symbol}`,
        transactionType: 'sell',
        status: 'completed',
        isDemo: false,
      }).returning();
      await tx.execute(sql`SELECT record_cash_posting(${transaction.id}::integer,${accountId}::integer)`);

      return resultInvestment;
    });
  }

  async createInstitutionalTransfer(data: InsertInstitutionalTransfer): Promise<InstitutionalTransfer> {
    return db.transaction(async tx => {
      // Serializes transfer locks with fee eligibility checks on the same owner.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, data.userId)).for("update");
      const [record] = await tx.insert(institutionalTransfers).values(data).returning();
      return record;
    });
  }

  async getInstitutionalTransfers(userId: number): Promise<InstitutionalTransfer[]> {
    return await db.select().from(institutionalTransfers)
      .where(eq(institutionalTransfers.userId, userId))
      .orderBy(institutionalTransfers.createdAt);
  }

  async getAllInstitutionalTransfers(): Promise<InstitutionalTransfer[]> {
    return await db.select().from(institutionalTransfers)
      .orderBy(institutionalTransfers.createdAt);
  }

  async updateInstitutionalTransferStatus(
    id: number, status: string, estimatedCompletionDate?: Date, adminNotes?: string
  ): Promise<InstitutionalTransfer> {
    const updates: any = { status };
    if (estimatedCompletionDate) updates.estimatedCompletionDate = estimatedCompletionDate;
    if (adminNotes !== undefined) updates.adminNotes = adminNotes;
    return db.transaction(async tx => {
      const [existing] = await tx.select().from(institutionalTransfers).where(eq(institutionalTransfers.id, id));
      if (!existing) throw new Error("Transfer not found");
      await tx.select({ id: users.id }).from(users).where(eq(users.id, existing.userId)).for("update");
      const [record] = await tx.update(institutionalTransfers).set(updates)
        .where(eq(institutionalTransfers.id, id)).returning();
      return record;
    });
  }
}

export const storage = new DatabaseStorage();

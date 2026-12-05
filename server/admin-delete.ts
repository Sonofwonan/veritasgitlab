import type { Express, RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hasDatabaseConfig } from "./db";
import { recordComplianceAudit } from "./security/store";
import { adminRecoveryRequestPath } from "@shared/client-settings";
import { deleteMemoryAuditEntry, deleteMemoryPostingRequest } from "./admin-ledger";

const positiveId = z.coerce.number().int().positive().max(2147483647);
const uuidParam = z.string().uuid("Invalid import ID");

export const DELETABLE_ENTITY_KINDS = [
  "user",
  "account",
  "transaction",
  "posting",
  "audit_trail",
  "application",
  "institutional_transfer",
  "payee",
  "recovery_request",
  "historical_import",
  "display_currency_audit",
  "fee_schedule",
  "fee_enrollment",
  "management_contract",
  "fee_assessment",
  "fee_audit",
  "account_request",
  "investment",
  "card",
] as const;

export type DeletableEntityKind = (typeof DELETABLE_ENTITY_KINDS)[number];

class AdminDeleteError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function ensureAdminDeleteArchiveTable(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_deleted_records (
      id SERIAL PRIMARY KEY,
      entity_kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      batch_id TEXT,
      title TEXT NOT NULL,
      summary TEXT,
      snapshot_json JSONB NOT NULL,
      reverse_balance BOOLEAN NOT NULL DEFAULT FALSE,
      deleted_by_staff_id INTEGER,
      deleted_by_staff_name TEXT,
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      restored_at TIMESTAMPTZ,
      restored_by_staff_name TEXT
    );
    CREATE INDEX IF NOT EXISTS admin_deleted_records_active_idx
      ON admin_deleted_records (restored_at, id DESC);
    CREATE INDEX IF NOT EXISTS admin_deleted_records_batch_idx
      ON admin_deleted_records (batch_id) WHERE batch_id IS NOT NULL;
  `);
}

function actorInfo(req: any): { staffId: number | null; staffName: string } {
  if (req?.adminStaff) {
    return {
      staffId: Number(req.adminStaff.id) || null,
      staffName: `${req.adminStaff.displayName} (@${req.adminStaff.username})`,
    };
  }
  return { staffId: null, staffName: "Configured Administrator" };
}

async function withAdminDeleteTx<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  if (!hasDatabaseConfig) {
    throw new AdminDeleteError(503, "Database connection is required for this operation");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL veritas.admin_delete = 'on'");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function recordSnapshot(
  client: PoolClient,
  params: {
    entityKind: DeletableEntityKind;
    entityId: string | number;
    batchId?: string | null;
    title: string;
    summary?: string | null;
    snapshot: Record<string, unknown>;
    reverseBalance?: boolean;
    req: any;
  },
): Promise<number> {
  const { staffId, staffName } = actorInfo(params.req);
  const { rows } = await client.query(
    `INSERT INTO admin_deleted_records
      (entity_kind, entity_id, batch_id, title, summary, snapshot_json, reverse_balance, deleted_by_staff_id, deleted_by_staff_name)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
     RETURNING id`,
    [
      params.entityKind,
      String(params.entityId),
      params.batchId ?? null,
      params.title.slice(0, 240),
      params.summary ? params.summary.slice(0, 400) : null,
      JSON.stringify(params.snapshot),
      Boolean(params.reverseBalance),
      staffId,
      staffName,
    ],
  );
  return Number(rows[0].id);
}

/** Used by external modules (e.g. admin-controls.ts for investments / cards) */
export async function archiveStandaloneDelete(
  pool: Pool,
  params: {
    entityKind: DeletableEntityKind;
    entityId: string | number;
    title: string;
    summary?: string | null;
    snapshot: Record<string, unknown>;
    req: any;
  },
): Promise<number | null> {
  if (!hasDatabaseConfig) return null;
  const { staffId, staffName } = actorInfo(params.req);
  const { rows } = await pool.query(
    `INSERT INTO admin_deleted_records
      (entity_kind, entity_id, title, summary, snapshot_json, reverse_balance, deleted_by_staff_id, deleted_by_staff_name)
     VALUES ($1, $2, $3, $4, $5::jsonb, FALSE, $6, $7)
     RETURNING id`,
    [
      params.entityKind,
      String(params.entityId),
      params.title.slice(0, 240),
      params.summary ? params.summary.slice(0, 400) : null,
      JSON.stringify(params.snapshot),
      staffId,
      staffName,
    ],
  );
  return rows[0]?.id ? Number(rows[0].id) : null;
}

/**
 * Parameterized dynamic row re-inserter for restore flows.
 * `table` and `allowedColumns` MUST be compile-time literals only.
 */
async function restoreRow(
  client: PoolClient,
  table: string,
  allowedColumns: readonly string[],
  row: Record<string, any> | null | undefined,
  opts?: { conflictColumn?: string; doUpdate?: boolean },
): Promise<void> {
  if (!row || typeof row !== "object") return;
  const cols = allowedColumns.filter((c) => row[c] !== undefined);
  if (cols.length === 0) return;
  const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(", ");
  const values = cols.map((c) => row[c]);
  const conflictCol = opts?.conflictColumn || "id";
  const conflictSql = opts?.doUpdate
    ? `ON CONFLICT (${conflictCol}) DO NOTHING`
    : `ON CONFLICT (${conflictCol}) DO NOTHING`;
  await client.query(
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders}) ${conflictSql}`,
    values,
  );
}

async function syncSerialSeq(client: PoolClient, table: string, idCol = "id"): Promise<void> {
  await client.query(
    `SELECT setval(pg_get_serial_sequence($1, $2), GREATEST(COALESCE((SELECT MAX(${idCol}) FROM ${table}), 1), 1))`,
    [table, idCol],
  ).catch(() => {});
}

async function safeSelectRows(client: PoolClient, sql: string, params: unknown[]): Promise<any[]> {
  try {
    const { rows } = await client.query(sql, params);
    return rows;
  } catch {
    return [];
  }
}

async function executeDeleteInTx(
  client: PoolClient,
  kind: DeletableEntityKind,
  rawId: string | number,
  req: any,
  opts: { batchId?: string | null; reverseBalance?: boolean } = {},
): Promise<Record<string, any>> {
  const batchId = opts.batchId ?? null;
  const reverseBalance = Boolean(opts.reverseBalance);

  switch (kind) {
    case "user": {
      const userId = positiveId.parse(rawId);
      const { rows: [user] } = await client.query(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [userId]);
      if (!user) throw new AdminDeleteError(404, "Client profile not found");

      const acctRows = (await client.query(`SELECT * FROM accounts WHERE user_id = $1 FOR UPDATE`, [userId])).rows;
      const accountIds: number[] = acctRows.map((r: any) => r.id);

      const payeeRows = (await client.query(`SELECT * FROM payees WHERE user_id = $1 FOR UPDATE`, [userId])).rows;
      const payeeIds: number[] = payeeRows.map((r: any) => r.id);

      const txnRows = (await client.query(
        `SELECT * FROM transactions
         WHERE from_account_id = ANY($1::int[])
            OR to_account_id = ANY($1::int[])
            OR payee_id = ANY($2::int[])
         FOR UPDATE`,
        [accountIds, payeeIds],
      )).rows;
      const txnIds: number[] = txnRows.map((r: any) => r.id);

      const contractRows = (await client.query(
        `SELECT id FROM management_contracts WHERE user_id = $1 OR account_id = ANY($2::int[]) FOR UPDATE`,
        [userId, accountIds],
      )).rows;
      const contractIds: number[] = contractRows.map((r: any) => r.id);

      const enrollmentRows = (await client.query(
        `SELECT id FROM fee_enrollments WHERE user_id = $1 OR account_id = ANY($2::int[]) FOR UPDATE`,
        [userId, accountIds],
      )).rows;
      const enrollmentIds: number[] = enrollmentRows.map((r: any) => r.id);

      const reqRows = (await client.query(
        `SELECT id FROM admin_posting_requests
         WHERE client_user_id = $1
            OR from_account_id = ANY($2::int[])
            OR to_account_id = ANY($2::int[])
            OR target_transaction_id = ANY($3::int[])
            OR posted_transaction_id = ANY($3::int[])
            OR reversal_transaction_id = ANY($3::int[])
            OR replacement_transaction_id = ANY($3::int[])
         FOR UPDATE`,
        [userId, accountIds, txnIds],
      )).rows;
      const postingRequestIds: number[] = reqRows.map((r: any) => r.id);

      const assessmentRows = (await client.query(
        `SELECT id FROM fee_assessments
         WHERE account_id = ANY($1::int[])
            OR contract_id = ANY($2::int[])
            OR enrollment_id = ANY($3::int[])
            OR transaction_id = ANY($4::int[])
            OR refund_transaction_id = ANY($4::int[])
         FOR UPDATE`,
        [accountIds, contractIds, enrollmentIds, txnIds],
      )).rows;
      const assessmentIds: number[] = assessmentRows.map((r: any) => r.id);

      const [
        securityRows,
        contactRows,
        bankingPrefRows,
        controlRows,
        investmentRows,
        cashChangeRows,
        instTransferRows,
        cardRows,
        acctReqRows,
        recoveryRows,
      ] = await Promise.all([
        safeSelectRows(client, `SELECT * FROM client_security WHERE user_id = $1`, [userId]),
        safeSelectRows(client, `SELECT * FROM client_contact_details WHERE user_id = $1`, [userId]),
        safeSelectRows(client, `SELECT * FROM client_banking_preferences WHERE user_id = $1`, [userId]),
        safeSelectRows(client, `SELECT * FROM client_controls WHERE user_id = $1`, [userId]),
        accountIds.length > 0
          ? safeSelectRows(client, `SELECT * FROM investments WHERE account_id = ANY($1::int[])`, [accountIds])
          : Promise.resolve([]),
        safeSelectRows(
          client,
          `SELECT * FROM account_cash_changes WHERE account_id = ANY($1::int[]) OR transaction_id = ANY($2::int[])`,
          [accountIds, txnIds],
        ),
        safeSelectRows(
          client,
          `SELECT * FROM institutional_transfers WHERE user_id = $1 OR account_id = ANY($2::int[])`,
          [userId, accountIds],
        ),
        safeSelectRows(client, `SELECT * FROM client_cards WHERE user_id = $1`, [userId]),
        safeSelectRows(client, `SELECT * FROM account_opening_requests WHERE user_id = $1`, [userId]),
        safeSelectRows(client, `SELECT * FROM client_recovery_requests WHERE user_id = $1`, [userId]),
      ]);

      const undoId = await recordSnapshot(client, {
        entityKind: "user",
        entityId: userId,
        batchId,
        title: `Client: ${user.name}${user.client_ref ? ` (${user.client_ref})` : ""}`,
        summary: `${user.email} · ${acctRows.length} account(s) · ${txnRows.length} transaction(s)`,
        snapshot: {
          user,
          clientSecurity: securityRows[0] ?? null,
          contactDetails: contactRows[0] ?? null,
          bankingPreferences: bankingPrefRows[0] ?? null,
          controls: controlRows[0] ?? null,
          accounts: acctRows,
          investments: investmentRows,
          payees: payeeRows,
          transactions: txnRows,
          accountCashChanges: cashChangeRows,
          institutionalTransfers: instTransferRows,
          cards: cardRows,
          accountOpeningRequests: acctReqRows,
          recoveryRequests: recoveryRows,
        },
        req,
      });

      await client.query(
        `DELETE FROM session WHERE sess::jsonb->'passport'->>'user' = $1 OR sess::jsonb->'pendingMfa'->>'userId' = $1`,
        [String(userId)],
      );
      await client.query(
        `DELETE FROM transaction_audit_trail WHERE transaction_id = ANY($1::int[]) OR posting_request_id = ANY($2::int[])`,
        [txnIds, postingRequestIds],
      );
      await client.query(`DELETE FROM admin_posting_requests WHERE id = ANY($1::int[])`, [postingRequestIds]);
      await client.query(
        `DELETE FROM transaction_date_corrections WHERE user_id = $1 OR account_id = ANY($2::int[]) OR transaction_id = ANY($3::int[])`,
        [userId, accountIds, txnIds],
      );
      await client.query(
        `DELETE FROM historical_balance_postings WHERE account_id = ANY($1::int[]) OR transaction_id = ANY($2::int[]) OR related_transaction_id = ANY($2::int[])`,
        [accountIds, txnIds],
      );
      await client.query(
        `DELETE FROM historical_balance_imports WHERE user_id = $1 OR account_id = ANY($2::int[])`,
        [userId, accountIds],
      );
      await client.query(`DELETE FROM historical_balance_previews WHERE account_id = ANY($1::int[])`, [accountIds]);
      await client.query(
        `DELETE FROM account_cash_changes WHERE account_id = ANY($1::int[]) OR transaction_id = ANY($2::int[])`,
        [accountIds, txnIds],
      );
      await client.query(
        `DELETE FROM fee_audit WHERE contract_id = ANY($1::int[]) OR enrollment_id = ANY($2::int[]) OR assessment_id = ANY($3::int[])`,
        [contractIds, enrollmentIds, assessmentIds],
      );
      await client.query(`DELETE FROM fee_assessments WHERE id = ANY($1::int[])`, [assessmentIds]);
      await client.query(`DELETE FROM management_valuations WHERE contract_id = ANY($1::int[])`, [contractIds]);
      await client.query(`DELETE FROM management_contracts WHERE id = ANY($1::int[])`, [contractIds]);
      await client.query(`DELETE FROM fee_enrollments WHERE id = ANY($1::int[])`, [enrollmentIds]);
      await client.query(
        `UPDATE transactions SET reversal_of_transaction_id = NULL WHERE reversal_of_transaction_id = ANY($1::int[])`,
        [txnIds],
      );
      await client.query(
        `UPDATE transactions SET replaces_transaction_id = NULL WHERE replaces_transaction_id = ANY($1::int[])`,
        [txnIds],
      );
      await client.query(`DELETE FROM transactions WHERE id = ANY($1::int[])`, [txnIds]);
      await client.query(`DELETE FROM investments WHERE account_id = ANY($1::int[])`, [accountIds]);
      await client.query(
        `DELETE FROM institutional_transfers WHERE user_id = $1 OR account_id = ANY($2::int[])`,
        [userId, accountIds],
      );
      await client.query(`DELETE FROM payees WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM account_setup_tokens WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM client_display_currency_audit WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM client_recovery_requests WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM client_security_recovery WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM client_active_sessions WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM client_security_events WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM client_security WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM client_contact_details WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM account_opening_requests WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM accounts WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);

      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_user_deleted",
        severity: "critical",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: actorInfo(req).staffName,
        targetUserId: userId,
        metadata: { deletedName: user.name, undoId },
      });

      return { ok: true, id: userId, deletedName: user.name, undoId };
    }

    case "account": {
      const accountId = positiveId.parse(rawId);
      const { rows: [account] } = await client.query(`SELECT * FROM accounts WHERE id = $1 FOR UPDATE`, [accountId]);
      if (!account) throw new AdminDeleteError(404, "Account not found");

      const txnRows = (await client.query(
        `SELECT * FROM transactions WHERE from_account_id = $1 OR to_account_id = $1 FOR UPDATE`,
        [accountId],
      )).rows;
      const txnIds: number[] = txnRows.map((r: any) => r.id);

      const contractRows = (await client.query(`SELECT id FROM management_contracts WHERE account_id = $1 FOR UPDATE`, [accountId])).rows;
      const contractIds: number[] = contractRows.map((r: any) => r.id);

      const enrollmentRows = (await client.query(`SELECT id FROM fee_enrollments WHERE account_id = $1 FOR UPDATE`, [accountId])).rows;
      const enrollmentIds: number[] = enrollmentRows.map((r: any) => r.id);

      const reqRows = (await client.query(
        `SELECT id FROM admin_posting_requests
         WHERE from_account_id = $1
            OR to_account_id = $1
            OR target_transaction_id = ANY($2::int[])
            OR posted_transaction_id = ANY($2::int[])
            OR reversal_transaction_id = ANY($2::int[])
            OR replacement_transaction_id = ANY($2::int[])
         FOR UPDATE`,
        [accountId, txnIds],
      )).rows;
      const postingRequestIds: number[] = reqRows.map((r: any) => r.id);

      const assessmentRows = (await client.query(
        `SELECT id FROM fee_assessments
         WHERE account_id = $1
            OR contract_id = ANY($2::int[])
            OR enrollment_id = ANY($3::int[])
            OR transaction_id = ANY($4::int[])
            OR refund_transaction_id = ANY($4::int[])
         FOR UPDATE`,
        [accountId, contractIds, enrollmentIds, txnIds],
      )).rows;
      const assessmentIds: number[] = assessmentRows.map((r: any) => r.id);

      const [investmentRows, cashChangeRows, instTransferRows] = await Promise.all([
        safeSelectRows(client, `SELECT * FROM investments WHERE account_id = $1`, [accountId]),
        safeSelectRows(
          client,
          `SELECT * FROM account_cash_changes WHERE account_id = $1 OR transaction_id = ANY($2::int[])`,
          [accountId, txnIds],
        ),
        safeSelectRows(client, `SELECT * FROM institutional_transfers WHERE account_id = $1`, [accountId]),
      ]);

      const undoId = await recordSnapshot(client, {
        entityKind: "account",
        entityId: accountId,
        batchId,
        title: `Account: ${account.display_name || account.account_type} (#${account.account_number})`,
        summary: `Balance ${account.balance} · ${txnRows.length} transaction(s) · ${investmentRows.length} holding(s)`,
        snapshot: {
          account,
          investments: investmentRows,
          transactions: txnRows,
          accountCashChanges: cashChangeRows,
          institutionalTransfers: instTransferRows,
        },
        req,
      });

      await client.query(`UPDATE users SET debt_payment_account_id = NULL WHERE debt_payment_account_id = $1`, [accountId]);
      await client.query(
        `DELETE FROM transaction_audit_trail WHERE transaction_id = ANY($1::int[]) OR posting_request_id = ANY($2::int[])`,
        [txnIds, postingRequestIds],
      );
      await client.query(`DELETE FROM admin_posting_requests WHERE id = ANY($1::int[])`, [postingRequestIds]);
      await client.query(
        `DELETE FROM transaction_date_corrections WHERE account_id = $1 OR transaction_id = ANY($2::int[])`,
        [accountId, txnIds],
      );
      await client.query(
        `DELETE FROM historical_balance_postings WHERE account_id = $1 OR transaction_id = ANY($2::int[]) OR related_transaction_id = ANY($2::int[])`,
        [accountId, txnIds],
      );
      await client.query(`DELETE FROM historical_balance_imports WHERE account_id = $1`, [accountId]);
      await client.query(`DELETE FROM historical_balance_previews WHERE account_id = $1`, [accountId]);
      await client.query(
        `DELETE FROM account_cash_changes WHERE account_id = $1 OR transaction_id = ANY($2::int[])`,
        [accountId, txnIds],
      );
      await client.query(
        `DELETE FROM fee_audit WHERE contract_id = ANY($1::int[]) OR enrollment_id = ANY($2::int[]) OR assessment_id = ANY($3::int[])`,
        [contractIds, enrollmentIds, assessmentIds],
      );
      await client.query(`DELETE FROM fee_assessments WHERE id = ANY($1::int[])`, [assessmentIds]);
      await client.query(`DELETE FROM management_valuations WHERE contract_id = ANY($1::int[])`, [contractIds]);
      await client.query(`DELETE FROM management_contracts WHERE id = ANY($1::int[])`, [contractIds]);
      await client.query(`DELETE FROM fee_enrollments WHERE id = ANY($1::int[])`, [enrollmentIds]);
      await client.query(
        `UPDATE transactions SET reversal_of_transaction_id = NULL WHERE reversal_of_transaction_id = ANY($1::int[])`,
        [txnIds],
      );
      await client.query(
        `UPDATE transactions SET replaces_transaction_id = NULL WHERE replaces_transaction_id = ANY($1::int[])`,
        [txnIds],
      );
      await client.query(`DELETE FROM transactions WHERE id = ANY($1::int[])`, [txnIds]);
      await client.query(`DELETE FROM investments WHERE account_id = $1`, [accountId]);
      await client.query(`DELETE FROM institutional_transfers WHERE account_id = $1`, [accountId]);
      await client.query(`UPDATE account_opening_requests SET created_account_id = NULL WHERE created_account_id = $1`, [accountId]);
      await client.query(`DELETE FROM accounts WHERE id = $1`, [accountId]);

      return { ok: true, id: accountId, undoId };
    }

    case "transaction": {
      const txnId = positiveId.parse(rawId);
      const { rows: [txn] } = await client.query(`SELECT * FROM transactions WHERE id = $1 FOR UPDATE`, [txnId]);
      if (!txn) throw new AdminDeleteError(404, "Transaction not found");

      const cashChanges = await safeSelectRows(client, `SELECT * FROM account_cash_changes WHERE transaction_id = $1`, [txnId]);
      const auditTrailRows = await safeSelectRows(client, `SELECT * FROM transaction_audit_trail WHERE transaction_id = $1`, [txnId]);
      const pendingPostingRows = await safeSelectRows(
        client,
        `SELECT * FROM admin_posting_requests WHERE posted_transaction_id = $1 AND status = 'pending_second_admin'`,
        [txnId],
      );
      const pendingPostingIds: number[] = pendingPostingRows.map((r: any) => r.id);
      const pendingPostingAuditRows =
        pendingPostingIds.length > 0
          ? await safeSelectRows(
              client,
              `SELECT * FROM transaction_audit_trail WHERE posting_request_id = ANY($1::int[])`,
              [pendingPostingIds],
            )
          : [];

      let balanceReversed = false;
      const acctIds = Array.from(
        new Set([txn.from_account_id, txn.to_account_id].filter((id): id is number => typeof id === "number")),
      ).sort((a, b) => a - b);

      const shouldReverse = reverseBalance && txn.status === "completed" && acctIds.length > 0;
      const undoId = await recordSnapshot(client, {
        entityKind: "transaction",
        entityId: txnId,
        batchId,
        title: `${String(txn.transaction_type || "transaction").toUpperCase()} #${txnId} (${txn.amount})`,
        summary: txn.description || `Status: ${txn.status}`,
        reverseBalance: shouldReverse,
        snapshot: {
          transaction: txn,
          accountCashChanges: cashChanges,
          auditTrail: auditTrailRows,
          linkedPendingPostingRequests: pendingPostingRows,
          linkedPendingPostingAuditTrail: pendingPostingAuditRows,
        },
        req,
      });

      if (pendingPostingIds.length > 0) {
        await client.query(`DELETE FROM transaction_audit_trail WHERE posting_request_id = ANY($1::int[])`, [pendingPostingIds]);
        await client.query(`DELETE FROM admin_posting_requests WHERE id = ANY($1::int[])`, [pendingPostingIds]);
      }
      await client.query(`DELETE FROM transaction_audit_trail WHERE transaction_id = $1`, [txnId]);
      await client.query(`UPDATE admin_posting_requests SET target_transaction_id = NULL WHERE target_transaction_id = $1`, [txnId]);
      await client.query(`UPDATE admin_posting_requests SET posted_transaction_id = NULL WHERE posted_transaction_id = $1`, [txnId]);
      await client.query(`UPDATE admin_posting_requests SET reversal_transaction_id = NULL WHERE reversal_transaction_id = $1`, [txnId]);
      await client.query(`UPDATE admin_posting_requests SET replacement_transaction_id = NULL WHERE replacement_transaction_id = $1`, [txnId]);
      await client.query(`UPDATE transactions SET reversal_of_transaction_id = NULL WHERE reversal_of_transaction_id = $1`, [txnId]);
      await client.query(`UPDATE transactions SET replaces_transaction_id = NULL WHERE replaces_transaction_id = $1`, [txnId]);
      await client.query(`DELETE FROM transaction_date_corrections WHERE transaction_id = $1`, [txnId]);
      await client.query(`DELETE FROM historical_balance_postings WHERE transaction_id = $1 OR related_transaction_id = $1`, [txnId]);
      await client.query(`DELETE FROM account_cash_changes WHERE transaction_id = $1`, [txnId]);

      const { rows: linkedAssessments } = await client.query(
        `SELECT id FROM fee_assessments WHERE transaction_id = $1 OR refund_transaction_id = $1 FOR UPDATE`,
        [txnId],
      );
      const linkedAssessmentIds: number[] = linkedAssessments.map((r: any) => r.id);
      if (linkedAssessmentIds.length > 0) {
        await client.query(`DELETE FROM fee_audit WHERE assessment_id = ANY($1::int[])`, [linkedAssessmentIds]);
        await client.query(`DELETE FROM fee_assessments WHERE id = ANY($1::int[])`, [linkedAssessmentIds]);
      }

      await client.query(`DELETE FROM transactions WHERE id = $1`, [txnId]);

      if (shouldReverse) {
        await client.query(`SELECT id FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE`, [acctIds]);
        if (txn.from_account_id != null && txn.from_account_id !== txn.to_account_id) {
          await client.query(`UPDATE accounts SET balance = balance + $2::numeric WHERE id = $1`, [txn.from_account_id, txn.amount]);
        }
        if (txn.to_account_id != null && txn.to_account_id !== txn.from_account_id) {
          await client.query(`UPDATE accounts SET balance = balance - $2::numeric WHERE id = $1`, [txn.to_account_id, txn.amount]);
        }
        await client.query(
          `DELETE FROM account_cash_changes WHERE transaction_xid = txid_current() AND transaction_id IS NULL`,
        );
        balanceReversed = true;
      }

      return { ok: true, id: txnId, balanceReversed, undoId };
    }

    case "posting": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM admin_posting_requests WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Posting request not found");
      const auditTrailRows = await safeSelectRows(client, `SELECT * FROM transaction_audit_trail WHERE posting_request_id = $1`, [id]);

      let linkedPendingTxn: any = null;
      let linkedTxnAuditRows: any[] = [];
      if (existing.posted_transaction_id != null && existing.status !== "approved") {
        const { rows: [txnRow] } = await client.query(
          `SELECT * FROM transactions WHERE id = $1 FOR UPDATE`,
          [existing.posted_transaction_id],
        );
        if (txnRow && txnRow.status !== "completed" && txnRow.cash_debit_deferred === true) {
          linkedPendingTxn = txnRow;
          linkedTxnAuditRows = await safeSelectRows(
            client,
            `SELECT * FROM transaction_audit_trail WHERE transaction_id = $1`,
            [txnRow.id],
          );
        }
      }

      const undoId = await recordSnapshot(client, {
        entityKind: "posting",
        entityId: id,
        batchId,
        title: `Posting Request #${id} (${existing.posting_type})`,
        summary: `${existing.amount} · ${existing.status}`,
        snapshot: {
          row: existing,
          auditTrail: auditTrailRows,
          linkedPendingTransaction: linkedPendingTxn,
          linkedTxnAuditTrail: linkedTxnAuditRows,
        },
        req,
      });
      await client.query(`DELETE FROM transaction_audit_trail WHERE posting_request_id = $1`, [id]);
      await client.query(`DELETE FROM admin_posting_requests WHERE id = $1`, [id]);
      if (linkedPendingTxn) {
        await client.query(`DELETE FROM transaction_audit_trail WHERE transaction_id = $1`, [linkedPendingTxn.id]);
        await client.query(`DELETE FROM transactions WHERE id = $1`, [linkedPendingTxn.id]);
      }
      return { ok: true, id, undoId };
    }

    case "audit_trail": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM transaction_audit_trail WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Audit entry not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "audit_trail",
        entityId: id,
        batchId,
        title: `Audit Entry #${id} (${existing.action})`,
        summary: existing.reason,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM transaction_audit_trail WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "application": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM applications WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Application not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "application",
        entityId: id,
        batchId,
        title: `Application: ${existing.full_name}`,
        summary: `${existing.email} · ${existing.country || "N/A"} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM applications WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "institutional_transfer": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM institutional_transfers WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Institutional transfer not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "institutional_transfer",
        entityId: id,
        batchId,
        title: `Institutional Transfer: ${existing.institution_name}`,
        summary: `${existing.transfer_type} · ${existing.transfer_scope} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM institutional_transfers WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "payee": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM payees WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Beneficiary not found");
      const { rows: linkedTxns } = await client.query(`SELECT id FROM transactions WHERE payee_id = $1`, [id]);
      const undoId = await recordSnapshot(client, {
        entityKind: "payee",
        entityId: id,
        batchId,
        title: `Beneficiary: ${existing.name}`,
        summary: `${existing.bank_name || "Bank"} · ${existing.country || "Domestic"} · ${existing.currency || ""}`,
        snapshot: { row: existing, linkedTransactionIds: linkedTxns.map((r: any) => r.id) },
        req,
      });
      await client.query(`UPDATE transactions SET payee_id = NULL WHERE payee_id = $1`, [id]);
      await client.query(`DELETE FROM payees WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "recovery_request": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM client_recovery_requests WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Recovery request not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "recovery_request",
        entityId: id,
        batchId,
        title: `Recovery Request #${id}`,
        summary: `Client #${existing.user_id} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM client_recovery_requests WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "historical_import": {
      const importId = uuidParam.parse(rawId);
      const { rows: [imp] } = await client.query(
        `SELECT * FROM historical_balance_imports WHERE id = $1 FOR UPDATE`,
        [importId],
      );
      if (!imp) throw new AdminDeleteError(404, "Historical balance import not found");
      await client.query(`DELETE FROM transaction_date_corrections WHERE historical_import_id = $1`, [importId]);
      await client.query(`DELETE FROM historical_balance_postings WHERE import_id = $1`, [importId]);
      await client.query(`DELETE FROM historical_balance_imports WHERE id = $1`, [importId]);
      if (imp.preview_id) {
        await client.query(`DELETE FROM historical_balance_previews WHERE id = $1`, [imp.preview_id]);
      }
      return { ok: true, id: importId };
    }

    case "display_currency_audit": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM client_display_currency_audit WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Display currency audit entry not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "display_currency_audit",
        entityId: id,
        batchId,
        title: `Currency Audit #${id} (${existing.previous_currency} → ${existing.display_currency})`,
        summary: existing.reason,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM client_display_currency_audit WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "fee_schedule": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM fee_schedules WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Fee schedule not found");
      const { rows: enrollmentRows } = await client.query(
        `SELECT id FROM fee_enrollments WHERE schedule_id = $1 FOR UPDATE`,
        [id],
      );
      const enrollmentIds: number[] = enrollmentRows.map((r: any) => r.id);
      const undoId = await recordSnapshot(client, {
        entityKind: "fee_schedule",
        entityId: id,
        batchId,
        title: `Fee Schedule #${id} (${existing.name || existing.code || "Schedule"})`,
        summary: `${enrollmentIds.length} enrollment(s)`,
        snapshot: { row: existing },
        req,
      });
      await client.query(
        `DELETE FROM fee_audit WHERE enrollment_id = ANY($1::int[])
            OR assessment_id IN (SELECT id FROM fee_assessments WHERE enrollment_id = ANY($1::int[]))`,
        [enrollmentIds],
      );
      await client.query(`DELETE FROM fee_assessments WHERE enrollment_id = ANY($1::int[])`, [enrollmentIds]);
      await client.query(`DELETE FROM fee_enrollments WHERE schedule_id = $1`, [id]);
      await client.query(`DELETE FROM fee_schedules WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "fee_enrollment": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM fee_enrollments WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Fee enrollment not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "fee_enrollment",
        entityId: id,
        batchId,
        title: `Fee Enrollment #${id}`,
        summary: `Account #${existing.account_id} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(
        `DELETE FROM fee_audit WHERE enrollment_id = $1
            OR assessment_id IN (SELECT id FROM fee_assessments WHERE enrollment_id = $1)`,
        [id],
      );
      await client.query(`DELETE FROM fee_assessments WHERE enrollment_id = $1`, [id]);
      await client.query(`DELETE FROM fee_enrollments WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "management_contract": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM management_contracts WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Management contract not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "management_contract",
        entityId: id,
        batchId,
        title: `Management Contract #${id}`,
        summary: `Account #${existing.account_id} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(
        `DELETE FROM fee_audit WHERE contract_id = $1
            OR assessment_id IN (SELECT id FROM fee_assessments WHERE contract_id = $1)`,
        [id],
      );
      await client.query(`DELETE FROM fee_assessments WHERE contract_id = $1`, [id]);
      await client.query(`DELETE FROM management_valuations WHERE contract_id = $1`, [id]);
      await client.query(`DELETE FROM management_contracts WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "fee_assessment": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM fee_assessments WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Fee assessment not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "fee_assessment",
        entityId: id,
        batchId,
        title: `Fee Assessment #${id}`,
        summary: `${existing.amount || "0"} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM fee_audit WHERE assessment_id = $1`, [id]);
      await client.query(`DELETE FROM fee_assessments WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "fee_audit": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM fee_audit WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Fee audit entry not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "fee_audit",
        entityId: id,
        batchId,
        title: `Fee Audit Entry #${id}`,
        summary: existing.action || existing.event || "",
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM fee_audit WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "account_request": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM account_opening_requests WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Account opening request not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "account_request",
        entityId: id,
        batchId,
        title: `Account Request: ${existing.account_type}`,
        summary: `${existing.requested_display_name || existing.account_type} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM account_opening_requests WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "investment": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM investments WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Investment holding not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "investment",
        entityId: id,
        batchId,
        title: `Holding: ${existing.symbol} (${existing.shares} shares)`,
        summary: `Account #${existing.account_id} · Cost ${existing.purchase_price}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM investments WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }

    case "card": {
      const id = positiveId.parse(rawId);
      const { rows: [existing] } = await client.query(`SELECT * FROM client_cards WHERE id = $1 FOR UPDATE`, [id]);
      if (!existing) throw new AdminDeleteError(404, "Card not found");
      const undoId = await recordSnapshot(client, {
        entityKind: "card",
        entityId: id,
        batchId,
        title: `Card: ${existing.label} (•••• ${existing.last4})`,
        summary: `${existing.network} · ${existing.card_kind} · ${existing.status}`,
        snapshot: { row: existing },
        req,
      });
      await client.query(`DELETE FROM client_cards WHERE id = $1`, [id]);
      return { ok: true, id, undoId };
    }
  }
}

const USER_COLS = [
  "id", "client_ref", "display_currency", "debt_clearance_required", "debt_payment_account_id",
  "debt_payment_confirmed_at", "email", "name", "password", "phone_number", "avatar_url",
  "two_factor_enabled", "marketing_emails", "security_alerts", "theme", "login_restricted",
  "login_restriction_message", "account_frozen", "freeze_reason", "frozen_at",
  "initial_deposit_status", "selected_initial_deposit", "advisor_notes", "created_at",
] as const;
const ACCOUNT_COLS = [
  "id", "account_number", "user_id", "account_type", "display_name", "balance", "is_demo", "created_at",
] as const;
const TRANSACTION_COLS = [
  "id", "from_account_id", "to_account_id", "payee_id", "amount", "description",
  "transaction_type", "status", "cash_debit_deferred", "entry_origin", "created_by_staff_id",
  "created_by_staff_name", "approved_by_staff_id", "approved_by_staff_name", "approved_at",
  "evidence_ref", "audit_reason", "reversal_of_transaction_id", "replaces_transaction_id",
  "admin_notes", "is_demo", "created_at",
] as const;
const CASH_CHANGE_COLS = [
  "id", "account_id", "transaction_xid", "balance_before", "balance_after", "transaction_id", "posted_at",
] as const;
const INVESTMENT_COLS = [
  "id", "account_id", "symbol", "shares", "purchase_price", "current_price", "created_at",
] as const;
const PAYEE_COLS = [
  "id", "user_id", "name", "account_number", "routing_number", "bank_name", "country",
  "currency", "type", "status", "admin_notes", "created_at",
] as const;
const INST_TRANSFER_COLS = [
  "id", "user_id", "account_id", "institution_name", "institution_country", "destination_details",
  "institution_account_number", "account_type", "transfer_type", "transfer_scope", "partial_amount",
  "portfolio_snapshot", "account_holder_type", "account_holder_name", "status",
  "estimated_completion_date", "admin_notes", "created_at",
] as const;
const APPLICATION_COLS = [
  "id", "full_name", "email", "phone", "date_of_birth", "nationality", "address", "city",
  "country", "employment_status", "annual_income", "investment_experience", "risk_tolerance",
  "investment_goal", "initial_deposit", "source_of_funds", "preferred_currency", "password",
  "status", "notes", "created_at",
] as const;
const ACCOUNT_REQUEST_COLS = [
  "id", "user_id", "account_type", "requested_display_name", "ownership_structure",
  "investment_objective", "risk_tolerance", "funding_source", "expected_initial_funding",
  "jurisdiction", "additional_notes", "status", "admin_notes", "created_account_id",
  "reviewed_by_staff_name", "reviewed_at", "created_at",
] as const;
const RECOVERY_REQ_COLS = [
  "id", "user_id", "status", "note", "admin_notes", "resolved_by_staff_name", "resolved_at", "created_at",
] as const;
const CARD_COLS = [
  "id", "user_id", "account_id", "card_kind", "label", "last4", "expiry", "network", "status",
  "fraud_protection", "daily_limit", "online_payments", "international_spend", "admin_notes", "created_at",
] as const;
const AUDIT_TRAIL_COLS = [
  "id", "transaction_id", "posting_request_id", "entry_origin", "action", "actor_type",
  "actor_staff_id", "actor_name", "reason", "evidence_ref", "metadata", "created_at",
] as const;
const POSTING_REQ_COLS = [
  "id", "action_kind", "posting_type", "transaction_type", "client_user_id", "from_account_id", "to_account_id",
  "amount", "effective_date", "reason", "evidence_ref", "description", "target_transaction_id",
  "replacement_payload", "status", "created_by_staff_id", "created_by_staff_username",
  "created_by_staff_name", "reviewed_by_staff_id", "reviewed_by_staff_username",
  "reviewed_by_staff_name", "reviewed_at", "rejection_reason", "posted_transaction_id",
  "reversal_transaction_id", "replacement_transaction_id", "created_at",
] as const;
const CURRENCY_AUDIT_COLS = [
  "id", "user_id", "actor", "previous_currency", "display_currency", "reason",
  "confirmed", "presentation_only", "created_at",
] as const;

async function restoreArchiveRecordTx(client: PoolClient, record: any, staffName: string): Promise<void> {
  const kind = record.entity_kind as DeletableEntityKind;
  const snap = record.snapshot_json || {};

  switch (kind) {
    case "user": {
      if (!snap.user) throw new AdminDeleteError(400, "Snapshot missing client user data");
      await restoreRow(client, "users", USER_COLS, snap.user);
      if (snap.clientSecurity) {
        await restoreRow(
          client,
          "client_security",
          ["user_id", "mfa_enabled", "secret", "last_totp_step", "version", "pending_secret", "pending_expires", "pending_session"],
          snap.clientSecurity,
          { conflictColumn: "user_id" },
        );
      }
      if (snap.contactDetails) {
        await restoreRow(
          client,
          "client_contact_details",
          ["user_id", "residential_address", "mailing_address", "updated_at"],
          snap.contactDetails,
          { conflictColumn: "user_id" },
        );
      }
      if (snap.bankingPreferences) {
        await restoreRow(
          client,
          "client_banking_preferences",
          ["user_id", "statement_delivery", "transaction_alerts", "login_alerts", "session_timeout_minutes", "updated_at"],
          snap.bankingPreferences,
          { conflictColumn: "user_id" },
        );
      }
      if (snap.controls) {
        await restoreRow(
          client,
          "client_controls",
          ["user_id", "features_json", "notice_json", "updated_by_staff_name", "updated_at"],
          snap.controls,
          { conflictColumn: "user_id" },
        );
      }
      for (const acc of snap.accounts || []) await restoreRow(client, "accounts", ACCOUNT_COLS, acc);
      for (const p of snap.payees || []) await restoreRow(client, "payees", PAYEE_COLS, p);
      for (const t of snap.transactions || []) await restoreRow(client, "transactions", TRANSACTION_COLS, t);
      for (const cc of snap.accountCashChanges || []) await restoreRow(client, "account_cash_changes", CASH_CHANGE_COLS, cc);
      for (const inv of snap.investments || []) await restoreRow(client, "investments", INVESTMENT_COLS, inv);
      for (const tr of snap.institutionalTransfers || []) await restoreRow(client, "institutional_transfers", INST_TRANSFER_COLS, tr);
      for (const card of snap.cards || []) await restoreRow(client, "client_cards", CARD_COLS, card);
      for (const ar of snap.accountOpeningRequests || []) await restoreRow(client, "account_opening_requests", ACCOUNT_REQUEST_COLS, ar);
      for (const rr of snap.recoveryRequests || []) await restoreRow(client, "client_recovery_requests", RECOVERY_REQ_COLS, rr);

      await Promise.all([
        syncSerialSeq(client, "users"),
        syncSerialSeq(client, "accounts"),
        syncSerialSeq(client, "payees"),
        syncSerialSeq(client, "transactions"),
        syncSerialSeq(client, "account_cash_changes"),
        syncSerialSeq(client, "investments"),
        syncSerialSeq(client, "institutional_transfers"),
        syncSerialSeq(client, "client_cards"),
        syncSerialSeq(client, "account_opening_requests"),
        syncSerialSeq(client, "client_recovery_requests"),
      ]);
      break;
    }

    case "account": {
      if (!snap.account) throw new AdminDeleteError(400, "Snapshot missing account data");
      await restoreRow(client, "accounts", ACCOUNT_COLS, snap.account);
      for (const t of snap.transactions || []) await restoreRow(client, "transactions", TRANSACTION_COLS, t);
      for (const cc of snap.accountCashChanges || []) await restoreRow(client, "account_cash_changes", CASH_CHANGE_COLS, cc);
      for (const inv of snap.investments || []) await restoreRow(client, "investments", INVESTMENT_COLS, inv);
      for (const tr of snap.institutionalTransfers || []) await restoreRow(client, "institutional_transfers", INST_TRANSFER_COLS, tr);
      await Promise.all([
        syncSerialSeq(client, "accounts"),
        syncSerialSeq(client, "transactions"),
        syncSerialSeq(client, "account_cash_changes"),
        syncSerialSeq(client, "investments"),
        syncSerialSeq(client, "institutional_transfers"),
      ]);
      break;
    }

    case "transaction": {
      const txn = snap.transaction;
      if (!txn) throw new AdminDeleteError(400, "Snapshot missing transaction data");
      await restoreRow(client, "transactions", TRANSACTION_COLS, txn);
      if (record.reverse_balance && txn.status === "completed") {
        if (txn.from_account_id != null && txn.from_account_id !== txn.to_account_id) {
          await client.query(`UPDATE accounts SET balance = balance - $2::numeric WHERE id = $1`, [txn.from_account_id, txn.amount]);
        }
        if (txn.to_account_id != null && txn.to_account_id !== txn.from_account_id) {
          await client.query(`UPDATE accounts SET balance = balance + $2::numeric WHERE id = $1`, [txn.to_account_id, txn.amount]);
        }
        await client.query(
          `DELETE FROM account_cash_changes WHERE transaction_xid = txid_current() AND transaction_id IS NULL`,
        );
      }
      for (const cc of snap.accountCashChanges || []) await restoreRow(client, "account_cash_changes", CASH_CHANGE_COLS, cc);
      for (const ppr of snap.linkedPendingPostingRequests || []) await restoreRow(client, "admin_posting_requests", POSTING_REQ_COLS, ppr);
      for (const at of snap.auditTrail || []) await restoreRow(client, "transaction_audit_trail", AUDIT_TRAIL_COLS, at);
      for (const pat of snap.linkedPendingPostingAuditTrail || []) await restoreRow(client, "transaction_audit_trail", AUDIT_TRAIL_COLS, pat);
      await Promise.all([
        syncSerialSeq(client, "transactions"),
        syncSerialSeq(client, "account_cash_changes"),
        syncSerialSeq(client, "admin_posting_requests"),
        syncSerialSeq(client, "transaction_audit_trail"),
      ]);
      break;
    }

    case "application": {
      await restoreRow(client, "applications", APPLICATION_COLS, snap.row);
      await syncSerialSeq(client, "applications");
      break;
    }

    case "account_request": {
      await restoreRow(client, "account_opening_requests", ACCOUNT_REQUEST_COLS, snap.row);
      await syncSerialSeq(client, "account_opening_requests");
      break;
    }

    case "institutional_transfer": {
      await restoreRow(client, "institutional_transfers", INST_TRANSFER_COLS, snap.row);
      await syncSerialSeq(client, "institutional_transfers");
      break;
    }

    case "payee": {
      await restoreRow(client, "payees", PAYEE_COLS, snap.row);
      if (Array.isArray(snap.linkedTransactionIds) && snap.linkedTransactionIds.length > 0 && snap.row?.id) {
        await client.query(
          `UPDATE transactions SET payee_id = $1 WHERE id = ANY($2::int[]) AND payee_id IS NULL`,
          [snap.row.id, snap.linkedTransactionIds],
        );
      }
      await syncSerialSeq(client, "payees");
      break;
    }

    case "recovery_request": {
      await restoreRow(client, "client_recovery_requests", RECOVERY_REQ_COLS, snap.row);
      await syncSerialSeq(client, "client_recovery_requests");
      break;
    }

    case "investment": {
      await restoreRow(client, "investments", INVESTMENT_COLS, snap.row);
      await syncSerialSeq(client, "investments");
      break;
    }

    case "card": {
      await restoreRow(client, "client_cards", CARD_COLS, snap.row);
      await syncSerialSeq(client, "client_cards");
      break;
    }

    case "posting": {
      if (snap.linkedPendingTransaction) {
        await restoreRow(client, "transactions", TRANSACTION_COLS, snap.linkedPendingTransaction);
        await syncSerialSeq(client, "transactions");
      }
      await restoreRow(client, "admin_posting_requests", POSTING_REQ_COLS, snap.row);
      for (const at of snap.auditTrail || []) await restoreRow(client, "transaction_audit_trail", AUDIT_TRAIL_COLS, at);
      for (const tat of snap.linkedTxnAuditTrail || []) await restoreRow(client, "transaction_audit_trail", AUDIT_TRAIL_COLS, tat);
      await syncSerialSeq(client, "admin_posting_requests");
      await syncSerialSeq(client, "transaction_audit_trail");
      break;
    }

    case "audit_trail": {
      await restoreRow(client, "transaction_audit_trail", AUDIT_TRAIL_COLS, snap.row);
      await syncSerialSeq(client, "transaction_audit_trail");
      break;
    }

    case "display_currency_audit": {
      await restoreRow(client, "client_display_currency_audit", CURRENCY_AUDIT_COLS, snap.row);
      await syncSerialSeq(client, "client_display_currency_audit");
      break;
    }

    default:
      throw new AdminDeleteError(400, `Restore is not supported for record type "${kind}"`);
  }

  await client.query(
    `UPDATE admin_deleted_records SET restored_at = NOW(), restored_by_staff_name = $2 WHERE id = $1`,
    [record.id, staffName],
  );
}

export function registerAdminDeleteRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
) {
  const admin: RequestHandler = (req, res, next) => {
    requireAdmin(req, res, () => {
      if (!req.adminStaff && !process.env.ADMIN_PASSWORD) {
        return void res.status(503).json({ message: "Administrator authentication is not configured" });
      }
      next();
    });
  };

  const handle = (
    fn: (req: any) => Promise<unknown>,
    fallbackMessage: string,
  ): RequestHandler => async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const data = await fn(req);
      res.json(data);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return void res.status(400).json({ message: err.issues[0]?.message || "Invalid identifier" });
      }
      if (err instanceof AdminDeleteError) {
        return void res.status(err.status).json({ message: err.message });
      }
      console.error("[admin-delete] Operation failed:", err?.code || err?.name || "Unknown");
      const codeHint = typeof err?.code === "string" && /^[0-9A-Z_]{2,20}$/i.test(err.code)
        ? ` (DB ${err.code})`
        : "";
      res.status(500).json({ message: `${fallbackMessage}${codeHint}` });
    }
  };

  // 1. Delete client profile
  app.delete("/api/admin/users/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "user", req.params.id, req)),
  "Failed to delete client profile"));

  // 2. Delete an individual client account
  app.delete("/api/admin/accounts/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "account", req.params.id, req)),
  "Failed to delete account"));

  // 3. Delete any transaction (optionally reversing its completed balance impact)
  app.delete("/api/admin/transactions/:id", admin, handle(async (req) => {
    const reverseBalance = req.query.reverseBalance === "true" || req.body?.reverseBalance === true;
    return withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "transaction", req.params.id, req, { reverseBalance }));
  }, "Failed to delete transaction"));

  // 4. Delete an admin posting / reversal request
  app.delete("/api/admin/postings/:id", admin, handle(async (req) => {
    const id = positiveId.parse(req.params.id);
    if (!hasDatabaseConfig) {
      if (!deleteMemoryPostingRequest(id)) throw new AdminDeleteError(404, "Posting request not found");
      return { ok: true, id };
    }
    return withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "posting", id, req));
  }, "Failed to delete posting request"));

  // 5. Delete an audit trail event
  app.delete("/api/admin/audit-trail/:id", admin, handle(async (req) => {
    const id = positiveId.parse(req.params.id);
    if (!hasDatabaseConfig) {
      if (!deleteMemoryAuditEntry(id)) throw new AdminDeleteError(404, "Audit entry not found");
      return { ok: true, id };
    }
    return withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "audit_trail", id, req));
  }, "Failed to delete audit trail entry"));

  // 6. Delete a client application
  app.delete("/api/admin/applications/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "application", req.params.id, req)),
  "Failed to delete application"));

  // 7. Delete an institutional transfer request
  app.delete("/api/admin/institutional-transfers/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "institutional_transfer", req.params.id, req)),
  "Failed to delete institutional transfer"));

  // 8. Delete a beneficiary / payee
  app.delete("/api/admin/payees/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "payee", req.params.id, req)),
  "Failed to delete beneficiary"));

  // 9. Delete a recovery code request
  app.delete(`${adminRecoveryRequestPath}/:id`, admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "recovery_request", req.params.id, req)),
  "Failed to delete recovery request"));

  // 10. Delete a historical balance import
  app.delete("/api/admin/history/imports/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "historical_import", req.params.id, req)),
  "Failed to delete historical balance import"));

  // 11. Delete a display-currency audit entry
  app.delete("/api/admin/display-currency/audit/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "display_currency_audit", req.params.id, req)),
  "Failed to delete display currency audit entry"));

  // 12–17 Fee & Account opening deletes
  app.delete("/api/admin/fees/schedules/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "fee_schedule", req.params.id, req)),
  "Failed to delete fee schedule"));

  app.delete("/api/admin/fees/enrollments/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "fee_enrollment", req.params.id, req)),
  "Failed to delete fee enrollment"));

  app.delete("/api/admin/fees/management/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "management_contract", req.params.id, req)),
  "Failed to delete management contract"));

  app.delete("/api/admin/fees/assessments/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "fee_assessment", req.params.id, req)),
  "Failed to delete fee assessment"));

  app.delete("/api/admin/fees/audit/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "fee_audit", req.params.id, req)),
  "Failed to delete fee audit entry"));

  app.delete("/api/admin/account-requests/:id", admin, handle(async (req) =>
    withAdminDeleteTx(pool, (c) => executeDeleteInTx(c, "account_request", req.params.id, req)),
  "Failed to delete account opening request"));

  // 18. Bulk delete any supported entity kind (with shared batchId for Undo Batch)
  app.post("/api/admin/bulk-delete", admin, handle(async (req) => {
    const input = z.object({
      kind: z.enum(DELETABLE_ENTITY_KINDS),
      ids: z.array(z.union([z.coerce.number().int().positive(), z.string().min(1)])).min(1).max(100),
      reverseBalance: z.boolean().optional().default(false),
    }).strict().parse(req.body);

    const batchId = randomUUID();
    return withAdminDeleteTx(pool, async (client) => {
      const undoIds: number[] = [];
      let deletedCount = 0;
      for (const rawId of input.ids) {
        try {
          const result = await executeDeleteInTx(client, input.kind, rawId, req, {
            batchId,
            reverseBalance: input.reverseBalance,
          });
          deletedCount += 1;
          if (typeof result.undoId === "number") undoIds.push(result.undoId);
        } catch (err) {
          if (err instanceof AdminDeleteError && err.status === 404) {
            continue;
          }
          throw err;
        }
      }
      if (deletedCount === 0) {
        throw new AdminDeleteError(404, "None of the selected records were found");
      }
      return { ok: true, kind: input.kind, deletedCount, batchId, undoIds };
    });
  }, "Failed to bulk delete selected records"));

  // 19. List restorable deleted records archive
  app.get("/api/admin/deleted-records", admin, handle(async () => {
    if (!hasDatabaseConfig) return [];
    const { rows } = await pool.query(
      `SELECT id,
              entity_kind AS "entityKind",
              entity_id AS "entityId",
              batch_id AS "batchId",
              title,
              summary,
              reverse_balance AS "reverseBalance",
              deleted_by_staff_name AS "deletedByStaffName",
              deleted_at AS "deletedAt"
       FROM admin_deleted_records
       WHERE restored_at IS NULL
       ORDER BY id DESC
       LIMIT 100`,
    );
    return rows.map((r: any) => ({
      ...r,
      deletedAt: new Date(r.deletedAt).toISOString(),
    }));
  }, "Failed to load deleted records archive"));

  // 20. Restore a single deleted record
  app.post("/api/admin/deleted-records/:id/restore", admin, handle(async (req) => {
    const archiveId = positiveId.parse(req.params.id);
    const { staffName } = actorInfo(req);
    return withAdminDeleteTx(pool, async (client) => {
      const { rows: [record] } = await client.query(
        `SELECT * FROM admin_deleted_records WHERE id = $1 FOR UPDATE`,
        [archiveId],
      );
      if (!record) throw new AdminDeleteError(404, "Deleted record snapshot not found");
      if (record.restored_at) throw new AdminDeleteError(409, "This record has already been restored");

      await restoreArchiveRecordTx(client, record, staffName);
      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_deleted_record_restored",
        severity: "warning",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: staffName,
        metadata: { archiveId, entityKind: record.entity_kind, entityId: record.entity_id, title: record.title },
      });
      return { ok: true, id: archiveId, entityKind: record.entity_kind, entityId: record.entity_id, title: record.title };
    });
  }, "Failed to restore deleted record"));

  // 21. Restore an entire bulk-delete batch
  app.post("/api/admin/deleted-records/restore-batch", admin, handle(async (req) => {
    const { batchId } = z.object({ batchId: z.string().uuid("Invalid batch ID") }).strict().parse(req.body);
    const { staffName } = actorInfo(req);
    return withAdminDeleteTx(pool, async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM admin_deleted_records
         WHERE batch_id = $1 AND restored_at IS NULL
         ORDER BY CASE entity_kind
           WHEN 'user' THEN 1
           WHEN 'account' THEN 2
           WHEN 'payee' THEN 3
           ELSE 4
         END, id ASC
         FOR UPDATE`,
        [batchId],
      );
      if (rows.length === 0) throw new AdminDeleteError(404, "No restorable records found for this batch");
      for (const record of rows) {
        await restoreArchiveRecordTx(client, record, staffName);
      }
      return { ok: true, batchId, restoredCount: rows.length };
    });
  }, "Failed to restore deleted batch"));

  // 22. Permanently purge an archive entry
  app.delete("/api/admin/deleted-records/:id", admin, handle(async (req) => {
    const archiveId = positiveId.parse(req.params.id);
    if (!hasDatabaseConfig) return { ok: true, id: archiveId };
    const { rowCount } = await pool.query(`DELETE FROM admin_deleted_records WHERE id = $1`, [archiveId]);
    if (!rowCount) throw new AdminDeleteError(404, "Deleted archive entry not found");
    return { ok: true, id: archiveId };
  }, "Failed to remove archive entry"));
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import express from "express";
import type { Pool } from "pg";
import {
  AdminLedgerError,
  approveStaffPostingRequest,
  createPostingSchema,
  createStaffPostingRequest,
  rejectStaffPostingRequest,
} from "./admin-ledger";
import { approvePayment, FundsAccessError } from "./funds-access";
import { clearNotificationsForUser, registerNotificationRoutes } from "./notifications";

type MockDbState = {
  users: Array<{ id: number; name: string; email: string; initial_deposit_status: string }>;
  accounts: Array<{
    id: number;
    user_id: number;
    account_number: string;
    account_type: string;
    display_name: string | null;
    balance: string;
  }>;
  postingRequests: Array<any>;
  transactions: Array<any>;
  cashPostings: Array<{ transactionId: number; accountId: number }>;
};

function createMockPool(state: MockDbState): Pool {
  let nextReqId = 100;
  let nextTxnId = 500;

  const buildClient = () => {
    let snapshot: MockDbState | null = null;
    const restore = () => {
      if (!snapshot) return;
      state.users = snapshot.users;
      state.accounts = snapshot.accounts;
      state.postingRequests = snapshot.postingRequests;
      state.transactions = snapshot.transactions;
      state.cashPostings = snapshot.cashPostings;
    };

    return {
      release() {},
      async query(sql: string, params: any[] = []) {
        const q = sql.trim();
        if (q === "BEGIN") {
          snapshot = JSON.parse(JSON.stringify(state));
          return { rows: [] };
        }
        if (q === "COMMIT") {
          snapshot = null;
          return { rows: [] };
        }
        if (q === "ROLLBACK") {
          restore();
          snapshot = null;
          return { rows: [] };
        }

        if (q.startsWith("SELECT id, name, email FROM users WHERE id = $1")) {
          const u = state.users.find((x) => x.id === params[0]);
          return { rows: u ? [{ id: u.id, name: u.name, email: u.email }] : [] };
        }

        if (q.includes("FROM accounts a") && q.includes("JOIN users u ON u.id = a.user_id")) {
          const ids = new Set<number>(params[0] || []);
          const rows = state.accounts
            .filter((a) => ids.has(a.id))
            .map((a) => {
              const owner = state.users.find((u) => u.id === a.user_id)!;
              return {
                id: a.id,
                userId: a.user_id,
                accountNumber: a.account_number,
                accountType: a.account_type,
                displayName: a.display_name,
                balance: a.balance,
                ownerName: owner.name,
                ownerEmail: owner.email,
              };
            });
          return { rows };
        }

        if (q.startsWith("INSERT INTO admin_posting_requests")) {
          const id = ++nextReqId;
          const row = {
            id,
            action_kind: "posting",
            posting_type: params[0],
            client_user_id: params[1],
            from_account_id: params[2],
            to_account_id: params[3],
            amount: params[4],
            effective_date: params[5],
            reason: params[6],
            evidence_ref: params[7],
            description: params[8],
            transaction_type: params[9],
            status: "pending_second_admin",
            created_by_staff_id: params[10],
            created_by_staff_username: params[11],
            created_by_staff_name: params[12],
            posted_transaction_id: null as number | null,
            created_at: new Date().toISOString(),
          };
          state.postingRequests.push(row);
          return {
            rows: [
              {
                id: row.id,
                actionKind: row.action_kind,
                postingType: row.posting_type,
                transactionType: row.transaction_type,
                clientUserId: row.client_user_id,
                fromAccountId: row.from_account_id,
                toAccountId: row.to_account_id,
                amount: row.amount,
                effectiveDate: row.effective_date,
                reason: row.reason,
                evidenceRef: row.evidence_ref,
                description: row.description,
                status: row.status,
                createdByStaffId: row.created_by_staff_id,
                createdByStaffUsername: row.created_by_staff_username,
                createdByStaffName: row.created_by_staff_name,
                createdAt: row.created_at,
              },
            ],
          };
        }

        if (q.startsWith("INSERT INTO transactions")) {
          const id = ++nextTxnId;
          const isPending = q.includes("'pending'");
          const row = isPending
            ? {
                id,
                from_account_id: params[0],
                to_account_id: params[1],
                amount: params[2],
                description: params[3],
                transaction_type: params[4],
                status: "pending",
                cash_debit_deferred: true,
                entry_origin: "staff",
                created_by_staff_id: params[5],
                created_by_staff_name: params[6],
                approved_by_staff_id: null,
                approved_by_staff_name: null,
                approved_at: null,
                evidence_ref: params[7],
                audit_reason: params[8],
                is_demo: false,
                created_at: params[9],
              }
            : {
                id,
                from_account_id: params[0],
                to_account_id: params[1],
                amount: params[2],
                description: params[3],
                transaction_type: params[4],
                status: "completed",
                cash_debit_deferred: false,
                entry_origin: "staff",
                created_by_staff_id: params[5],
                created_by_staff_name: params[6],
                approved_by_staff_id: params[7],
                approved_by_staff_name: params[8],
                approved_at: new Date().toISOString(),
                evidence_ref: params[9],
                audit_reason: params[10],
                is_demo: false,
                created_at: params[11],
              };
          state.transactions.push(row);
          return { rows: [{ id: row.id }] };
        }

        if (q.startsWith("UPDATE admin_posting_requests SET posted_transaction_id = $2 WHERE id = $1")) {
          const reqRow = state.postingRequests.find((r) => r.id === params[0]);
          if (reqRow) reqRow.posted_transaction_id = params[1];
          return { rows: [] };
        }

        if (q.startsWith("SELECT * FROM admin_posting_requests WHERE id = $1 FOR UPDATE")) {
          const reqRow = state.postingRequests.find((r) => r.id === params[0]);
          return { rows: reqRow ? [reqRow] : [] };
        }

        if (q.includes("FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE")) {
          const ids = new Set<number>(params[0] || []);
          return { rows: state.accounts.filter((a) => ids.has(a.id)).sort((a, b) => a.id - b.id) };
        }

        if (q.startsWith("UPDATE accounts SET balance = balance - $2::numeric WHERE id = $1")) {
          const acc = state.accounts.find((a) => a.id === params[0]);
          if (acc) acc.balance = (Number(acc.balance) - Number(params[1])).toFixed(2);
          return { rows: [] };
        }

        if (q.startsWith("UPDATE accounts SET balance = balance + $2::numeric WHERE id = $1")) {
          const acc = state.accounts.find((a) => a.id === params[0]);
          if (acc) acc.balance = (Number(acc.balance) + Number(params[1])).toFixed(2);
          return { rows: [] };
        }

        if (q.startsWith("SELECT id, status FROM transactions WHERE id = $1 FOR UPDATE")) {
          const t = state.transactions.find((x) => x.id === params[0]);
          return { rows: t ? [{ id: t.id, status: t.status }] : [] };
        }

        if (q.startsWith("SELECT * FROM transactions WHERE id=$1 FOR UPDATE")) {
          const t = state.transactions.find((x) => x.id === params[0]);
          return { rows: t ? [t] : [] };
        }

        if (q.startsWith("UPDATE transactions") && q.includes("SET status = 'completed'")) {
          const t = state.transactions.find((x) => x.id === params[0]);
          if (t) {
            t.status = "completed";
            t.cash_debit_deferred = false;
            t.approved_by_staff_id = params[1];
            t.approved_by_staff_name = params[2];
            t.approved_at = new Date().toISOString();
            t.evidence_ref = params[3] ?? t.evidence_ref;
            t.audit_reason = params[4] ?? t.audit_reason;
          }
          return { rows: t ? [{ id: t.id }] : [] };
        }

        if (q.startsWith("UPDATE transactions") && q.includes("SET status = 'failed'")) {
          const t = state.transactions.find((x) => x.id === params[0]);
          if (t) {
            t.status = "failed";
            t.cash_debit_deferred = true;
            t.admin_notes = params[1];
            t.approved_by_staff_id = params[2];
            t.approved_by_staff_name = params[3];
            t.approved_at = new Date().toISOString();
            t.audit_reason = params[1];
          }
          return { rows: [] };
        }

        if (q.startsWith("SELECT record_cash_posting($1::integer, $2::integer)")) {
          const [tid, aid] = params;
          const t = state.transactions.find((x) => x.id === tid);
          if (!t || t.status !== "completed") {
            throw new Error("Only actual completed postings can record balances");
          }
          state.cashPostings.push({ transactionId: tid, accountId: aid });
          return { rows: [] };
        }

        if (q.startsWith("UPDATE users") && q.includes("initial_deposit_status = 'completed'")) {
          const u = state.users.find((x) => x.id === params[0]);
          if (u && (u.initial_deposit_status === "required" || u.initial_deposit_status === "pending_review")) {
            u.initial_deposit_status = "completed";
          }
          return { rows: [] };
        }

        if (q.startsWith("UPDATE admin_posting_requests") && q.includes("SET status = 'approved'")) {
          const r = state.postingRequests.find((x) => x.id === params[0]);
          if (r) {
            r.status = "approved";
            r.reviewed_by_staff_id = params[1];
            r.reviewed_by_staff_username = params[2];
            r.reviewed_by_staff_name = params[3];
            r.posted_transaction_id = params[4];
          }
          return { rows: [] };
        }

        if (q.startsWith("UPDATE admin_posting_requests") && q.includes("SET status = 'rejected'")) {
          const r = state.postingRequests.find((x) => x.id === params[0]);
          if (r) {
            r.status = "rejected";
            r.reviewed_by_staff_id = params[1];
            r.reviewed_by_staff_username = params[2];
            r.reviewed_by_staff_name = params[3];
            r.rejection_reason = params[4];
          }
          return { rows: [] };
        }

        return { rows: [] };
      },
    };
  };

  return {
    connect: async () => buildClient(),
  } as unknown as Pool;
}

const ADMIN_ONE = { id: 1, username: "maker", displayName: "Maker Admin" };
const ADMIN_TWO = { id: 2, username: "checker", displayName: "Checker Admin" };

describe("Dual-control staff posting lifecycle", () => {
  it("shows a pending transaction in client ledger immediately on first-admin post, then completes and updates balance on second-admin approval", async () => {
    const state: MockDbState = {
      users: [{ id: 10, name: "Alice Client", email: "alice@example.com", initial_deposit_status: "required" }],
      accounts: [
        {
          id: 20,
          user_id: 10,
          account_number: "401800001001",
          account_type: "Brokerage Account",
          display_name: "Brokerage Account",
          balance: "1000.00",
        },
      ],
      postingRequests: [],
      transactions: [],
      cashPostings: [],
    };
    const pool = createMockPool(state);

    const parsedInput = createPostingSchema.parse({
      postingType: "deposit",
      clientUserId: 10,
      toAccountId: 20,
      amount: "2500.00",
      effectiveDate: new Date(Date.now() - 60_000).toISOString(),
      reason: "Inbound wire verified on custody statement",
      evidenceRef: "WIRE-2026-991",
      description: "Inbound Wire Settlement",
    });

    // Step 1: First admin queues posting
    const created = await createStaffPostingRequest(pool, ADMIN_ONE, parsedInput);
    assert.ok(created.postedTransactionId, "Pending client transaction ID must be linked");
    assert.equal(state.transactions.length, 1);
    const txnId = created.postedTransactionId as number;

    assert.equal(state.transactions[0].status, "pending");
    assert.equal(state.transactions[0].cash_debit_deferred, true);
    assert.equal(state.transactions[0].entry_origin, "staff");
    assert.equal(state.accounts[0].balance, "1000.00", "Account balance must NOT change before second-admin approval");
    assert.equal(state.cashPostings.length, 0, "Cash postings must NOT be recorded while pending");
    assert.equal(state.users[0].initial_deposit_status, "required", "Initial deposit status waits for approval");

    // Security check: single-admin approvePayment cannot bypass dual control
    await assert.rejects(
      () => approvePayment(pool, txnId),
      (err: unknown) => err instanceof FundsAccessError && err.status === 403,
    );

    // Security check: Admin #1 cannot self-approve
    await assert.rejects(
      () => approveStaffPostingRequest(pool, ADMIN_ONE, created.id, { confirmSummary: true }),
      (err: unknown) => err instanceof AdminLedgerError && err.status === 403,
    );

    // Step 2: Second admin approves and posts
    const approved = await approveStaffPostingRequest(pool, ADMIN_TWO, created.id, {
      confirmSummary: true,
      reviewNote: "Second review verified",
    });

    assert.equal(approved.transactionId, txnId, "Approval must complete the exact same client transaction ID");
    assert.equal(state.transactions.length, 1, "Must not create a duplicate transaction row");
    assert.equal(state.transactions[0].status, "completed");
    assert.equal(state.transactions[0].cash_debit_deferred, false);
    assert.equal(state.transactions[0].approved_by_staff_id, ADMIN_TWO.id);
    assert.equal(state.accounts[0].balance, "3500.00");
    assert.deepEqual(state.cashPostings, [{ transactionId: txnId, accountId: 20 }]);
    assert.equal(state.postingRequests[0].status, "approved");
    assert.equal(state.users[0].initial_deposit_status, "completed");
  });

  it("marks the linked pending transaction as failed without altering cash balances when second admin rejects", async () => {
    const state: MockDbState = {
      users: [{ id: 10, name: "Alice Client", email: "alice@example.com", initial_deposit_status: "completed" }],
      accounts: [
        {
          id: 20,
          user_id: 10,
          account_number: "401800001001",
          account_type: "Checking Account",
          display_name: "Checking Account",
          balance: "5000.00",
        },
        {
          id: 21,
          user_id: 10,
          account_number: "401800001002",
          account_type: "Brokerage Account",
          display_name: "Brokerage Account",
          balance: "1000.00",
        },
      ],
      postingRequests: [],
      transactions: [],
      cashPostings: [],
    };
    const pool = createMockPool(state);

    const parsedInput = createPostingSchema.parse({
      postingType: "transfer",
      transactionType: "payment",
      clientUserId: 10,
      fromAccountId: 20,
      toAccountId: 21,
      amount: "750.00",
      effectiveDate: new Date(Date.now() - 60_000).toISOString(),
      reason: "Internal allocation transfer",
      evidenceRef: "ALLOC-88",
    });

    const created = await createStaffPostingRequest(pool, ADMIN_ONE, parsedInput);
    assert.equal(created.transactionType, "payment");
    assert.equal(state.postingRequests[0].transaction_type, "payment");
    assert.equal(state.transactions[0].transaction_type, "payment");
    assert.equal(state.transactions[0].status, "pending");
    assert.equal(state.accounts[0].balance, "5000.00");
    assert.equal(state.accounts[1].balance, "1000.00");

    const rejected = await rejectStaffPostingRequest(pool, ADMIN_TWO, created.id, "Transfer amount mismatch with memo");
    assert.equal(rejected.ok, true);
    assert.equal(state.postingRequests[0].status, "rejected");
    assert.equal(state.transactions[0].status, "failed");
    assert.equal(state.transactions[0].transaction_type, "payment");
    assert.equal(state.accounts[0].balance, "5000.00");
    assert.equal(state.accounts[1].balance, "1000.00");
    assert.equal(state.cashPostings.length, 0);
  });

  it("persists admin-selected transactionType from pending through second-admin completion", async () => {
    const state: MockDbState = {
      users: [{ id: 10, name: "Alice Client", email: "alice@example.com", initial_deposit_status: "completed" }],
      accounts: [
        {
          id: 20,
          user_id: 10,
          account_number: "401800001001",
          account_type: "Checking Account",
          display_name: "Checking Account",
          balance: "5000.00",
        },
        {
          id: 21,
          user_id: 10,
          account_number: "401800001002",
          account_type: "Brokerage Account",
          display_name: "Brokerage Account",
          balance: "1000.00",
        },
      ],
      postingRequests: [],
      transactions: [],
      cashPostings: [],
    };
    const pool = createMockPool(state);

    const parsedInput = createPostingSchema.parse({
      postingType: "transfer",
      transactionType: "withdrawal",
      clientUserId: 10,
      fromAccountId: 20,
      toAccountId: 21,
      amount: "1200.00",
      effectiveDate: new Date(Date.now() - 60_000).toISOString(),
      reason: "Client disbursement transfer",
      evidenceRef: "WD-2026-44",
    });

    const created = await createStaffPostingRequest(pool, ADMIN_ONE, parsedInput);
    assert.equal(state.transactions[0].transaction_type, "withdrawal");
    assert.equal(state.transactions[0].status, "pending");

    await approveStaffPostingRequest(pool, ADMIN_TWO, created.id, { confirmSummary: true });
    assert.equal(state.transactions[0].status, "completed");
    assert.equal(state.transactions[0].transaction_type, "withdrawal");
    assert.equal(state.accounts[0].balance, "3800.00");
    assert.equal(state.accounts[1].balance, "2200.00");
  });

  it("notifies client on incoming & pending transfer when first admin creates it, and on posted availability after second-admin approval", async () => {
    const state: MockDbState = {
      users: [{ id: 77, name: "Nora Client", email: "nora@example.com", initial_deposit_status: "completed" }],
      accounts: [
        {
          id: 701,
          user_id: 77,
          account_number: "401800007001",
          account_type: "Brokerage Account",
          display_name: "Private Brokerage",
          balance: "2000.00",
        },
      ],
      postingRequests: [],
      transactions: [],
      cashPostings: [],
    };
    const pool = createMockPool(state);
    await clearNotificationsForUser(pool, 77);

    const app = express();
    app.use(express.json());
    const requireAuth: express.RequestHandler = (req, _res, next) => {
      (req as any).user = { id: 77, name: "Nora Client", email: "nora@example.com" };
      next();
    };
    const requireAdmin: express.RequestHandler = (_req, _res, next) => next();
    registerNotificationRoutes(app, pool, requireAdmin, requireAuth);

    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const created = await createStaffPostingRequest(
        pool,
        ADMIN_ONE,
        createPostingSchema.parse({
          postingType: "deposit",
          transactionType: "transfer",
          clientUserId: 77,
          toAccountId: 701,
          amount: "4500.00",
          effectiveDate: new Date(Date.now() - 60_000).toISOString(),
          reason: "Inbound wire settlement",
          evidenceRef: "WIRE-7701",
        }),
      );

      const pendingInbox = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(pendingInbox.items.length, 2, "Client must receive incoming transfer and pending review notifications");
      assert.equal(pendingInbox.unreadCount, 2);

      const keysPending = new Set(pendingInbox.items.map((n: any) => n.templateKey));
      assert.ok(keysPending.has("transfer_incoming_pending"));
      assert.ok(keysPending.has("transfer_pending_review"));
      for (const item of pendingInbox.items) {
        assert.equal(item.category, "transfer");
        assert.ok(!/admin/i.test(item.subject) && !/admin/i.test(item.body), "Notifications must not leak internal admin terms");
        assert.ok(item.body.includes(`TXN-${created.postedTransactionId}`));
      }

      // Second admin approves and posts the transfer
      await approveStaffPostingRequest(pool, ADMIN_TWO, created.id, {
        confirmSummary: true,
        reviewNote: "Verified settlement",
      });

      const postedInbox = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(postedInbox.items.length, 3, "Posted notification must be added after second-admin approval");
      const postedNotice = postedInbox.items.find((n: any) => n.templateKey === "transfer_posted_available");
      assert.ok(postedNotice, "Posted transfer notification must exist");
      assert.equal(postedNotice.category, "transfer");
      assert.match(postedNotice.subject, /Posted & Available/i);
      assert.match(postedNotice.body, /now available in your Private Brokerage/i);

      // Rejection should not send a posted/available notification
      await clearNotificationsForUser(pool, 77);
      const rejectedReq = await createStaffPostingRequest(
        pool,
        ADMIN_ONE,
        createPostingSchema.parse({
          postingType: "deposit",
          transactionType: "transfer",
          clientUserId: 77,
          toAccountId: 701,
          amount: "500.00",
          effectiveDate: new Date(Date.now() - 60_000).toISOString(),
          reason: "Inbound check verification",
          evidenceRef: "CHK-7702",
        }),
      );
      await rejectStaffPostingRequest(pool, ADMIN_TWO, rejectedReq.id, "Document mismatch");
      const afterRejectInbox = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(
        afterRejectInbox.items.some((n: any) => n.templateKey === "transfer_posted_available"),
        false,
      );
    } finally {
      await clearNotificationsForUser(pool, 77);
      server.close();
    }
  });
});

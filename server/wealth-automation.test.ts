import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import express from "express";
import type { Pool } from "pg";
import { hasDatabaseConfig } from "./db";
import { getMemoryFallbackStores } from "./admin-controls";
import {
  consumeSellTaxLots,
  processDueStandingOrders,
  recordBuyTaxLot,
  registerWealthAutomationRoutes,
  resetMemoryWealthAutomation,
} from "./wealth-automation";
import { hashPassword } from "./security/crypto";
import type { StaffRole } from "@shared/admin-settings";

const fakePool = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool;

describe("Wealth Automation — Tax Lots & Standing Orders", () => {
  beforeEach(() => {
    resetMemoryWealthAutomation();
    const mem = getMemoryFallbackStores();
    mem.users.clear();
    mem.accounts.clear();
    mem.transactions.clear();
    mem.payees.clear();
  });

  it("computes realized P&L accurately under FIFO, LIFO, and Average cost basis", async () => {
    if (hasDatabaseConfig) return;

    // ── FIFO Test ──
    const lot1 = await recordBuyTaxLot(fakePool, {
      userId: 1,
      accountId: 10,
      symbol: "AAPL",
      shares: 10,
      costPerShare: 100,
      currency: "CAD",
    });
    // Ensure distinct acquiredAt timestamps
    lot1.acquiredAt = new Date(Date.now() - 20_000).toISOString();

    const lot2 = await recordBuyTaxLot(fakePool, {
      userId: 1,
      accountId: 10,
      symbol: "AAPL",
      shares: 10,
      costPerShare: 200,
      currency: "CAD",
    });
    lot2.acquiredAt = new Date(Date.now() - 10_000).toISOString();

    const fifoRes = await consumeSellTaxLots(fakePool, {
      userId: 1,
      accountId: 10,
      symbol: "AAPL",
      shares: 10,
      proceedsPerShare: 250,
      method: "fifo",
    });
    // Selling earliest 10 @ $100 basis for $250 => +$1500
    assert.equal(fifoRes.realizedPnl, 1500);
    assert.equal(lot1.remainingShares, "0");
    assert.equal(lot2.remainingShares, "10");

    // ── LIFO Test ──
    resetMemoryWealthAutomation();
    const lA = await recordBuyTaxLot(fakePool, { userId: 2, accountId: 20, symbol: "MSFT", shares: 10, costPerShare: 100, currency: "USD" });
    lA.acquiredAt = new Date(Date.now() - 20_000).toISOString();
    const lB = await recordBuyTaxLot(fakePool, { userId: 2, accountId: 20, symbol: "MSFT", shares: 10, costPerShare: 200, currency: "USD" });
    lB.acquiredAt = new Date(Date.now() - 10_000).toISOString();

    const lifoRes = await consumeSellTaxLots(fakePool, {
      userId: 2,
      accountId: 20,
      symbol: "MSFT",
      shares: 10,
      proceedsPerShare: 250,
      method: "lifo",
    });
    // Selling latest 10 @ $200 basis for $250 => +$500
    assert.equal(lifoRes.realizedPnl, 500);
    assert.equal(lB.remainingShares, "0");
    assert.equal(lA.remainingShares, "10");

    // ── Average Cost Basis Test ──
    resetMemoryWealthAutomation();
    const a1 = await recordBuyTaxLot(fakePool, { userId: 3, accountId: 30, symbol: "NVDA", shares: 10, costPerShare: 100, currency: "USD" });
    a1.acquiredAt = new Date(Date.now() - 20_000).toISOString();
    const a2 = await recordBuyTaxLot(fakePool, { userId: 3, accountId: 30, symbol: "NVDA", shares: 10, costPerShare: 200, currency: "USD" });
    a2.acquiredAt = new Date(Date.now() - 10_000).toISOString();

    const avgRes = await consumeSellTaxLots(fakePool, {
      userId: 3,
      accountId: 30,
      symbol: "NVDA",
      shares: 10,
      proceedsPerShare: 250,
      method: "average",
    });
    // Average cost is $150; 10 * (250 - 150) => +$1000
    assert.equal(avgRes.realizedPnl, 1000);
  });

  it("executes due standing orders, transfers cash balances, and advances schedule", async () => {
    if (hasDatabaseConfig) return;

    const mem = getMemoryFallbackStores();
    mem.users.set(10, { id: 10, name: "Elena Vance", email: "elena@example.com", clientRef: "VW-1001", displayCurrency: "CAD", kycStatus: "verified" });
    mem.accounts.set(100, { id: 100, userId: 10, accountType: "Brokerage Account", currency: "CAD", balance: "5000.00" });
    mem.accounts.set(101, { id: 101, userId: 10, accountType: "Trust Account", currency: "CAD", balance: "1000.00" });

    const app = express();
    app.use(express.json());
    const authMw: express.RequestHandler = (req, _res, next) => {
      (req as any).user = mem.users.get(10);
      next();
    };
    const passMw: express.RequestHandler = (_req, _res, next) => next();

    registerWealthAutomationRoutes(app, fakePool, {
      requireAdmin: passMw,
      requireAdminRole: () => passMw,
      requireAuth: authMw,
      requireActivatedClient: passMw,
      requireFundsAccess: passMw,
      requireNoLiquidation: passMw,
    });

    const server = app.listen(0);
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const pastStart = new Date(Date.now() - 60_000).toISOString();
      const createRes = await fetch(`${baseUrl}/api/standing-orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromAccountId: 100,
          toAccountId: 101,
          amount: "500.00",
          frequency: "weekly",
          startDate: pastStart,
          memo: "Weekly reserve sweep",
        }),
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      assert.equal(created.status, "active");

      const runRes = await processDueStandingOrders(fakePool, new Date());
      assert.equal(runRes.processed, 1);
      assert.equal(mem.accounts.get(100).balance, "4500.00");
      assert.equal(mem.accounts.get(101).balance, "1500.00");

      const listRes = await fetch(`${baseUrl}/api/standing-orders`);
      const list = await listRes.json();
      assert.equal(list.length, 1);
      assert.equal(list[0].runCount, 1);
      assert.equal(list[0].lastRunStatus, "completed");
      assert.ok(new Date(list[0].nextRunAt).getTime() > Date.now());
    } finally {
      server.close();
    }
  });
});

describe("Wealth Automation — Disputes, Micro-Deposits, Beneficiaries, RBAC & Dual Approvals", () => {
  beforeEach(() => {
    resetMemoryWealthAutomation();
    const mem = getMemoryFallbackStores();
    mem.users.clear();
    mem.accounts.clear();
    mem.transactions.clear();
    mem.payees.clear();
  });

  it("supports pending cancellation, dispute filing, payee micro-deposit verification, beneficiaries/viewers, and dual-control maker-checker RBAC", async () => {
    if (hasDatabaseConfig) return;

    const mem = getMemoryFallbackStores();
    const pwHash = await hashPassword("OriginalPass123!");
    mem.users.set(20, {
      id: 20,
      name: "Marcus Sterling",
      email: "marcus@example.com",
      clientRef: "VW-2002",
      password: pwHash,
      displayCurrency: "USD",
      kycStatus: "verified",
    });
    mem.accounts.set(200, { id: 200, userId: 20, accountType: "Brokerage Account", currency: "USD", balance: "8000.00" });
    mem.transactions.set(501, {
      id: 501,
      fromAccountId: 200,
      toAccountId: null,
      amount: "1200.00",
      status: "pending",
      cashDebitDeferred: false,
      description: "External Wire",
    });
    mem.transactions.set(502, {
      id: 502,
      fromAccountId: 200,
      toAccountId: null,
      amount: "350.00",
      status: "completed",
      description: "Settled Wire",
    });
    mem.payees.set(301, { id: 301, userId: 20, name: "Alpine Holdings AG" });

    let activeStaff: { id: number; username: string; displayName: string; role: StaffRole } = {
      id: 1,
      username: "maker.ops",
      displayName: "Ops Maker",
      role: "operations_maker",
    };

    const app = express();
    app.use(express.json());
    const authMw: express.RequestHandler = (req, _res, next) => {
      (req as any).user = mem.users.get(20);
      next();
    };
    const adminMw: express.RequestHandler = (req, _res, next) => {
      (req as any).adminStaff = activeStaff;
      next();
    };
    const roleMw = (...allowed: StaffRole[]): express.RequestHandler => {
      return (req, res, next) => {
        const st = (req as any).adminStaff;
        if (!st || !allowed.includes(st.role)) {
          return void res.status(403).json({ message: "Role forbidden" });
        }
        next();
      };
    };
    const passMw: express.RequestHandler = (_req, _res, next) => next();

    registerWealthAutomationRoutes(app, fakePool, {
      requireAdmin: adminMw,
      requireAdminRole: roleMw,
      requireAuth: authMw,
      requireActivatedClient: passMw,
      requireFundsAccess: passMw,
      requireNoLiquidation: passMw,
    });

    const server = app.listen(0);
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      // 1. Cancel pending transaction -> refunds immediately
      const cancelRes = await fetch(`${baseUrl}/api/transactions/501/cancel`, { method: "POST" });
      assert.equal(cancelRes.status, 200);
      assert.equal(mem.transactions.get(501).status, "failed");
      assert.equal(mem.accounts.get(200).balance, "9200.00");

      // 2. Open dispute on completed txn + Admin review
      const dispRes = await fetch(`${baseUrl}/api/transactions/502/dispute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: "incorrect_amount", reason: "Expected wire amount was $300.00" }),
      });
      assert.equal(dispRes.status, 201);
      const dispJson = await dispRes.json();
      assert.equal(dispJson.status, "open");

      const patchDispRes = await fetch(`${baseUrl}/api/admin/disputes/${dispJson.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "resolved", resolutionNote: "Verified fee adjustment posted." }),
      });
      assert.equal(patchDispRes.status, 200);

      // 3. Micro-deposit verification initiate -> wrong guess -> correct guess
      const initRes = await fetch(`${baseUrl}/api/payees/301/verify-initiate`, { method: "POST" });
      assert.equal(initRes.status, 200);
      const initJson = await initRes.json();
      const matches = String(initJson.hint).match(/0\.\d{2}/g);
      assert.ok(matches && matches.length === 2);

      const wrongConfirm = await fetch(`${baseUrl}/api/payees/301/verify-confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount1: 0.98, amount2: 0.99 }),
      });
      assert.equal(wrongConfirm.status, 400);

      const rightConfirm = await fetch(`${baseUrl}/api/payees/301/verify-confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount1: Number(matches[1]), amount2: Number(matches[0]) }),
      });
      assert.equal(rightConfirm.status, 200);
      const rightJson = await rightConfirm.json();
      assert.equal(rightJson.status, "verified");

      // 4. Beneficiaries & Authorized Viewers CRUD
      const benRes = await fetch(`${baseUrl}/api/beneficiaries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Claire Sterling",
          relationship: "Spouse",
          designation: "primary",
          allocationPercent: 100,
          email: "claire@example.com",
        }),
      });
      assert.equal(benRes.status, 201);
      const benJson = await benRes.json();

      const viewRes = await fetch(`${baseUrl}/api/authorized-viewers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Ernst Tax Advisory LLP",
          email: "cpa@ernst.example",
          relationship: "CPA",
          accessScope: "tax_advisor",
        }),
      });
      assert.equal(viewRes.status, 201);

      const wealthProfRes = await fetch(`${baseUrl}/api/admin/users/20/wealth-profile`);
      const wealthProf = await wealthProfRes.json();
      assert.equal(wealthProf.beneficiaries.length, 1);
      assert.equal(wealthProf.authorizedViewers.length, 1);
      assert.equal(benJson.verificationStatus, "pending");

      // 5. Dual-Admin Approval Maker-Checker + RBAC
      const daCreateRes = await fetch(`${baseUrl}/api/admin/dual-approvals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actionKind: "account_freeze",
          targetUserId: 20,
          summary: "Compliance freeze pending source of funds review",
          payload: { reason: "Compliance review" },
        }),
      });
      assert.equal(daCreateRes.status, 201);
      const daItem = await daCreateRes.json();

      // Operations maker cannot approve
      const makerApproveRes = await fetch(`${baseUrl}/api/admin/dual-approvals/${daItem.id}/approve`, { method: "POST" });
      assert.equal(makerApproveRes.status, 403);

      // Same staff even with compliance_approver role cannot self-approve
      activeStaff = { id: 1, username: "maker.ops", displayName: "Ops Maker", role: "compliance_approver" };
      const selfApproveRes = await fetch(`${baseUrl}/api/admin/dual-approvals/${daItem.id}/approve`, { method: "POST" });
      assert.equal(selfApproveRes.status, 403);

      // Read-only auditor cannot approve
      activeStaff = { id: 2, username: "auditor", displayName: "Auditor", role: "read_only_auditor" };
      const auditorApproveRes = await fetch(`${baseUrl}/api/admin/dual-approvals/${daItem.id}/approve`, { method: "POST" });
      assert.equal(auditorApproveRes.status, 403);

      // Different Compliance Approver succeeds
      activeStaff = { id: 3, username: "checker.comp", displayName: "Compliance Checker", role: "compliance_approver" };
      const checkerApproveRes = await fetch(`${baseUrl}/api/admin/dual-approvals/${daItem.id}/approve`, { method: "POST" });
      assert.equal(checkerApproveRes.status, 200);
      const approvedItem = await checkerApproveRes.json();
      assert.equal(approvedItem.status, "approved");

      // 6. Self-Service Forgot Password request & validation
      const forgotReq = await fetch(`${baseUrl}/api/auth/forgot-password/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientRef: "VW-2002", email: "marcus@example.com" }),
      });
      assert.equal(forgotReq.status, 200);
      const forgotBadComplete = await fetch(`${baseUrl}/api/auth/forgot-password/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientRef: "VW-2002",
          email: "marcus@example.com",
          resetCode: "000000",
          newPassword: "NewSecurePassword2026!",
        }),
      });
      assert.equal(forgotBadComplete.status, 400);
    } finally {
      server.close();
    }
  });
});

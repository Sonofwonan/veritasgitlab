import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import express from "express";
import type { Pool } from "pg";
import {
  DEFAULT_EARLY_RELEASE_POLICY,
  DEFAULT_FIXED_TERM_PRODUCTS,
  FIXED_TERM_CATEGORIES,
  MIN_FIXED_TERM_MONTHS,
  calculateMaturityValue,
  formatCompactRemainingCountdown,
  formatCompactTermShort,
} from "@shared/fixed-terms";
import { hasDatabaseConfig } from "./db";
import { updatePlatformSettings } from "./admin-controls";
import { isInvestmentFixedTermLocked } from "./storage";
import {
  processMaturedAutoRenewPositions,
  registerFixedTermRoutes,
  resetInMemoryFixedTerms,
  setInMemoryFixedTermContext,
} from "./fixed-terms";

function createTestServer() {
  const users = new Map<number, any>([
    [
      201,
      {
        id: 201,
        username: "client_201",
        name: "Evelyn Sterling",
        email: "evelyn@example.com",
        clientRef: "VW-201",
        displayCurrency: "USD",
        kycStatus: "verified",
        initialDepositStatus: "completed",
        accountFrozen: false,
      },
    ],
  ]);
  const accounts = new Map<number, any>([
    [
      301,
      {
        id: 301,
        userId: 201,
        accountNumber: "8800100201",
        accountType: "Brokerage Account",
        displayName: "Primary USD Treasury",
        balance: "500000.00",
        currency: "USD",
        isFrozen: false,
      },
    ],
  ]);
  const transactions = new Map<number, any>();
  const investments = new Map<number, any>([
    [
      701,
      {
        id: 701,
        accountId: 301,
        symbol: "AAPL",
        shares: "50.0000",
        purchasePrice: "200.00",
        currentPrice: "230.00",
        fixedTermLabel: "24-Month Custody Lock",
        fixedTermMonths: 24,
        fixedTermApy: "5.90",
        fixedTermStartDate: new Date("2026-01-01T00:00:00Z").toISOString(),
        fixedTermMaturityDate: new Date("2029-12-31T00:00:00Z").toISOString(),
        fixedTermLocked: true,
        earlyReleaseStatus: "none",
        earlyReleaseReason: null,
        earlyReleaseRequestedAt: null,
        earlyReleaseReviewedAt: null,
        earlyReleaseReviewedBy: null,
        earlyReleaseDecisionReason: null,
      },
    ],
    [
      702,
      {
        id: 702,
        accountId: 301,
        symbol: "MSFT",
        shares: "10.0000",
        purchasePrice: "400.00",
        currentPrice: "420.00",
        fixedTermLocked: false,
        fixedTermMaturityDate: null,
        earlyReleaseStatus: "none",
      },
    ],
  ]);
  let txnSeq = 1000;

  setInMemoryFixedTermContext({
    users,
    accounts,
    transactions,
    investments,
    nextTransactionId: () => ++txnSeq,
  });
  resetInMemoryFixedTerms();

  const app = express();
  app.use(express.json());

  let activeUserId = 201;
  const requireAuth: express.RequestHandler = (req, _res, next) => {
    (req as any).user = users.get(activeUserId);
    next();
  };
  const passThrough: express.RequestHandler = (_req, _res, next) => next();
  const requireAdmin: express.RequestHandler = (req, res, next) => {
    if (req.headers["x-admin-test"] !== "ok") {
      return res.status(401).json({ message: "Admin required" });
    }
    (req as any).adminStaff = { id: 1, username: "chief_admin", displayName: "Chief Administrator" };
    next();
  };

  registerFixedTermRoutes(app, {} as Pool, requireAdmin, requireAuth, {
    requireActivatedClient: passThrough,
    requireFundsAccess: passThrough,
    requireNoLiquidation: passThrough,
  });

  return { app, users, accounts, transactions, investments, setActiveUser: (id: number) => (activeUserId = id) };
}

async function withServer<T>(app: express.Express, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address() as import("node:net").AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

describe("Fixed-Term & Locked Investments Catalog (7M+)", () => {
  it("provides >= 5 seeded offerings covering 7M through 360M and every asset category", () => {
    assert.ok(DEFAULT_FIXED_TERM_PRODUCTS.length >= 5, "Must include at least 5 fixed-term options");
    assert.equal(MIN_FIXED_TERM_MONTHS, 7);

    const categoriesSeen = new Set<string>();
    const durationsSeen = new Set<number>();
    for (const prod of DEFAULT_FIXED_TERM_PRODUCTS) {
      assert.ok(
        prod.termMonths >= MIN_FIXED_TERM_MONTHS,
        `Product ${prod.name} has termMonths=${prod.termMonths} below 7M`,
      );
      categoriesSeen.add(prod.category);
      durationsSeen.add(prod.termMonths);
    }

    for (const cat of FIXED_TERM_CATEGORIES) {
      assert.ok(categoriesSeen.has(cat), `Missing seeded category ${cat}`);
    }
    for (const m of [7, 12, 18, 24, 36, 60, 120, 360]) {
      assert.ok(durationsSeen.has(m), `Missing seeded term duration ${m}M`);
    }
  });

  it("computes maturity values accurately using bigint cents", () => {
    const simple7M = calculateMaturityValue({
      principalAmount: "100000.00",
      apyPercent: "5.25",
      termMonths: 7,
      compounding: "simple",
    });
    // 100,000 * 0.0525 * (7/12) = 3,062.50
    assert.equal(simple7M.interestFormatted, "3062.50");
    assert.equal(simple7M.maturityValueFormatted, "103062.50");

    const overridden = calculateMaturityValue({
      principalAmount: "100000.00",
      apyPercent: "5.25",
      termMonths: 24,
      compounding: "annual",
      payoutOverride: "115500.00",
    });
    assert.equal(overridden.maturityValueFormatted, "115500.00");
    assert.equal(overridden.interestFormatted, "15500.00");
  });
});

describe("Fixed-Term Client Portal & Full Admin Control Lifecycle", () => {
  beforeEach(async () => {
    resetInMemoryFixedTerms();
    await updatePlatformSettings(
      {} as Pool,
      { earlyReleasePolicy: DEFAULT_EARLY_RELEASE_POLICY },
      "test-reset",
    );
  });

  it("handles client subscription, lock enforcement, early exit review, admin edits, maturity settlement, and deletion refunds", async () => {
    if (hasDatabaseConfig) return;

    const { app, accounts, transactions } = createTestServer();

    await withServer(app, async (base) => {
      // 1. Client lists active products (>= 7M)
      const prodRes = await fetch(`${base}/api/fixed-terms/products`);
      assert.equal(prodRes.status, 200);
      const products = (await prodRes.json()) as any[];
      assert.ok(products.length >= 8);
      const prod7M = products.find((p) => p.termMonths === 7);
      const prod24M = products.find((p) => p.termMonths === 24);
      assert.ok(prod7M, "Expected 7M offering");
      assert.ok(prod24M, "Expected 24M offering");
      assert.equal(prod7M.earlyWithdrawalAllowed, true);
      assert.equal(prod24M.earlyWithdrawalAllowed, false);

      // 2. Rejects subscription without agreement acceptance or below minAmount
      const noAgree = await fetch(`${base}/api/fixed-terms/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: prod7M.id,
          accountId: 301,
          amount: "25000.00",
          agreedToTerms: false,
        }),
      });
      assert.equal(noAgree.status, 400);

      const belowMin = await fetch(`${base}/api/fixed-terms/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: prod24M.id,
          accountId: 301,
          amount: "100.00",
          agreedToTerms: true,
        }),
      });
      assert.equal(belowMin.status, 400);

      // 3. Valid subscription to 7M product debits cash and creates position
      const sub7Res = await fetch(`${base}/api/fixed-terms/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: prod7M.id,
          accountId: 301,
          amount: "100000.00",
          autoRenew: true,
          agreedToTerms: true,
        }),
      });
      assert.equal(sub7Res.status, 201);
      const pos7 = (await sub7Res.json()) as any;
      assert.equal(pos7.status, "active");
      assert.equal(pos7.termMonths, 7);
      assert.equal(pos7.autoRenew, true);
      assert.equal(accounts.get(301).balance, "400000.00");
      assert.equal(transactions.size, 1);

      // 4. Valid subscription to hard-locked 24M bond
      const sub24Res = await fetch(`${base}/api/fixed-terms/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: prod24M.id,
          accountId: 301,
          amount: "50000.00",
          agreedToTerms: true,
        }),
      });
      assert.equal(sub24Res.status, 201);
      const pos24 = (await sub24Res.json()) as any;
      assert.equal(accounts.get(301).balance, "350000.00");

      // 5. Client cannot self-redeem active 24M position before maturity
      const prematureRedeem = await fetch(`${base}/api/fixed-terms/positions/${pos24.id}/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destinationAccountId: 301 }),
      });
      assert.equal(prematureRedeem.status, 400);

      // 6. Client cannot request early exit on hard-locked 24M bond
      const blockedEarly = await fetch(`${base}/api/fixed-terms/positions/${pos24.id}/request-early-exit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Need emergency liquidity" }),
      });
      assert.equal(blockedEarly.status, 403);

      // 7. Client requests early exit on 7M position -> Admin declines -> later approves with penalty waiver
      const reqEarly = await fetch(`${base}/api/fixed-terms/positions/${pos7.id}/request-early-exit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Reallocating capital to real estate closing" }),
      });
      assert.equal(reqEarly.status, 200);
      assert.equal(((await reqEarly.json()) as any).status, "early_exit_requested");

      const rejectEarly = await fetch(`${base}/api/admin/fixed-terms/positions/${pos7.id}/reject-early-exit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ reason: "Hold for upcoming distribution cycle" }),
      });
      assert.equal(rejectEarly.status, 200);
      assert.equal(((await rejectEarly.json()) as any).status, "active");

      // Re-request and admin releases early exit with penalty waived (principal returned at minimum)
      await fetch(`${base}/api/fixed-terms/positions/${pos7.id}/request-early-exit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Advisor approved early exit" }),
      });
      const releaseEarly = await fetch(`${base}/api/admin/fixed-terms/positions/${pos7.id}/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ mode: "early_exit", waivePenalty: true }),
      });
      assert.equal(releaseEarly.status, 200);
      const releasedPos7 = (await releaseEarly.json()) as any;
      assert.equal(releasedPos7.status, "early_redeemed");
      assert.ok(Number(accounts.get(301).balance) >= 450000);

      // 8. Admin enforces < 7M validation on custom product creation & creates 48M custom product
      const badProd = await fetch(`${base}/api/admin/fixed-terms/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          name: "Invalid 3-Month Note",
          category: "term_deposit",
          termMonths: 3,
          apyPercent: 4.5,
          minAmount: 1000,
          summary: "Too short",
          agreementText: "Short agreement text that should be rejected by 7-month minimum policy.",
        }),
      });
      assert.equal(badProd.status, 400);

      const goodProd = await fetch(`${base}/api/admin/fixed-terms/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          name: "4-Year Infrastructure Bond",
          category: "fixed_bond",
          termMonths: 48,
          apyPercent: 6.45,
          minAmount: 10000,
          summary: "Custom 48-month sovereign infrastructure facility.",
          agreementText: "Binding 48-month fixed-term infrastructure custody agreement governed by platform custody rules.",
        }),
      });
      assert.equal(goodProd.status, 201);
      assert.equal(((await goodProd.json()) as any).termMonths, 48);

      // 9. Admin locks 24M position -> client cannot toggle autoRenew or self-redeem even if matured
      const pastDate = new Date(Date.now() - 86400000).toISOString();
      const lockPatch = await fetch(`${base}/api/admin/fixed-terms/positions/${pos24.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          lockedByAdmin: true,
          maturityDate: pastDate,
          payoutOverride: "58000.00",
        }),
      });
      assert.equal(lockPatch.status, 200);

      const blockedToggle = await fetch(`${base}/api/fixed-terms/positions/${pos24.id}/auto-renew`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoRenew: true }),
      });
      assert.equal(blockedToggle.status, 403);

      const blockedRedeem = await fetch(`${base}/api/fixed-terms/positions/${pos24.id}/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destinationAccountId: 301 }),
      });
      assert.equal(blockedRedeem.status, 403);

      // Admin unlocks -> client self-redeems matured position for exact override $58,000.00
      await fetch(`${base}/api/admin/fixed-terms/positions/${pos24.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ lockedByAdmin: false }),
      });

      const balBeforeRedeem = Number(accounts.get(301).balance);
      const clientRedeem = await fetch(`${base}/api/fixed-terms/positions/${pos24.id}/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destinationAccountId: 301 }),
      });
      assert.equal(clientRedeem.status, 200);
      const redeemed24 = (await clientRedeem.json()) as any;
      assert.equal(redeemed24.status, "redeemed");
      assert.equal(redeemed24.redeemedAmount, "58000.00");
      assert.equal(Number(accounts.get(301).balance), balBeforeRedeem + 58000);

      // 10. Admin issues a 600M (50-year) generational trust & deletes it with principal refund
      const balBeforeIssue = Number(accounts.get(301).balance);
      const adminCreateRes = await fetch(`${base}/api/admin/fixed-terms/positions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          userId: 201,
          accountId: 301,
          productName: "50-Year Dynastic Stewardship",
          category: "trust_stewardship",
          currency: "USD",
          principalAmount: "25000.00",
          apyPercent: "8.00",
          termMonths: 600,
          compounding: "annual",
          earlyWithdrawalAllowed: false,
          lockedByAdmin: true,
          status: "active",
          debitAccount: true,
        }),
      });
      assert.equal(adminCreateRes.status, 201);
      const createdTrust = (await adminCreateRes.json()) as any;
      assert.equal(Number(accounts.get(301).balance), balBeforeIssue - 25000);

      const delRefund = await fetch(`${base}/api/admin/fixed-terms/positions/${createdTrust.id}?refundAccount=true`, {
        method: "DELETE",
        headers: { "x-admin-test": "ok" },
      });
      assert.equal(delRefund.status, 200);
      assert.equal(Number(accounts.get(301).balance), balBeforeIssue);
    });
  });

  it("formats compact banking fixed-term countdowns and enforces holding maturity locks", () => {
    assert.equal(formatCompactTermShort(7), "7M");
    assert.equal(formatCompactTermShort(12), "1Y");
    assert.equal(formatCompactTermShort(18), "18M");
    assert.equal(formatCompactTermShort(24), "2Y");
    assert.equal(formatCompactTermShort(360), "30Y");

    const asOf = new Date("2026-12-12T00:00:00Z");
    const twoYears = formatCompactRemainingCountdown("2028-12-12T00:00:00Z", asOf);
    assert.equal(twoYears.isMatured, false);
    assert.equal(twoYears.maturityShort, "2028-12-12");
    assert.equal(twoYears.compact, "2Y");

    const sevenMonths = formatCompactRemainingCountdown("2027-07-12T00:00:00Z", asOf);
    assert.equal(sevenMonths.isMatured, false);
    assert.equal(sevenMonths.maturityShort, "2027-07-12");
    assert.equal(sevenMonths.compact, "7M 2D");

    const pastMatured = formatCompactRemainingCountdown("2026-12-10T00:00:00Z", asOf);
    assert.equal(pastMatured.isMatured, true);
    assert.equal(pastMatured.compact, "Matured");

    const empty = formatCompactRemainingCountdown(null, asOf);
    assert.equal(empty.compact, "—");

    assert.equal(
      isInvestmentFixedTermLocked(
        { fixedTermLocked: true, fixedTermMaturityDate: new Date("2028-12-12T00:00:00Z") },
        asOf,
      ),
      true,
    );
    assert.equal(
      isInvestmentFixedTermLocked(
        { fixedTermLocked: true, fixedTermMaturityDate: new Date("2026-12-10T00:00:00Z") },
        asOf,
      ),
      false,
    );
    assert.equal(
      isInvestmentFixedTermLocked(
        { fixedTermLocked: false, fixedTermMaturityDate: new Date("2028-12-12T00:00:00Z") },
        asOf,
      ),
      false,
    );
  });

  it("handles client holding early-release request, ownership isolation, and admin decline/unlock decisions", async () => {
    if (hasDatabaseConfig) return;

    const { app, users, investments, setActiveUser } = createTestServer();
    users.set(202, {
      id: 202,
      username: "client_202",
      name: "Other Client",
      email: "other@example.com",
      clientRef: "VW-202",
    });

    await withServer(app, async (base) => {
      // Rejects unlocked holding
      const unlockedRes = await fetch(`${base}/api/investments/702/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Testing unlocked holding guard" }),
      });
      assert.equal(unlockedRes.status, 400);

      // Rejects too-short reason
      const shortRes = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "hi" }),
      });
      assert.equal(shortRes.status, 400);

      // Cross-client isolation
      setActiveUser(202);
      const crossUserRes = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Unauthorized attempt by another client" }),
      });
      assert.equal(crossUserRes.status, 404);

      // Owner submits early release request
      setActiveUser(201);
      const reqRes = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Closing on property purchase next month" }),
      });
      assert.equal(reqRes.status, 200);
      const reqJson = (await reqRes.json()) as any;
      assert.equal(reqJson.ok, true);
      assert.equal(reqJson.investment.earlyReleaseStatus, "requested");
      assert.equal(reqJson.investment.earlyReleaseReason, "Closing on property purchase next month");
      assert.equal(investments.get(701).fixedTermLocked, true);

      // Duplicate request blocked while pending
      const dupRes = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Second attempt while still pending" }),
      });
      assert.equal(dupRes.status, 400);

      // Non-admin blocked from decision endpoint
      const unauthAdmin = await fetch(`${base}/api/admin/investments/701/early-release-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve_unlock" }),
      });
      assert.equal(unauthAdmin.status, 401);

      // Admin declines -> keeps lock active
      const declineRes = await fetch(`${base}/api/admin/investments/701/early-release-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          decision: "decline",
          reason: "Hold required through quarter-end settlement.",
          notifyClient: true,
        }),
      });
      assert.equal(declineRes.status, 200);
      const declineJson = (await declineRes.json()) as any;
      assert.equal(declineJson.investment.earlyReleaseStatus, "declined");
      assert.equal(declineJson.investment.fixedTermLocked, true);
      assert.equal(declineJson.investment.earlyReleaseDecisionReason, "Hold required through quarter-end settlement.");

      // Client can resubmit after decline -> Admin approves & unlocks
      const resubmitRes = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Updated closing date confirmed by counsel" }),
      });
      assert.equal(resubmitRes.status, 200);
      assert.equal(((await resubmitRes.json()) as any).investment.earlyReleaseStatus, "requested");

      const approveRes = await fetch(`${base}/api/admin/investments/701/early-release-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          decision: "approve_unlock",
          reason: "Approved after liquidity review.",
          notifyClient: true,
        }),
      });
      assert.equal(approveRes.status, 200);
      const approveJson = (await approveRes.json()) as any;
      assert.equal(approveJson.investment.earlyReleaseStatus, "approved");
      assert.equal(approveJson.investment.fixedTermLocked, false);
      assert.equal(approveJson.investment.earlyReleaseDecisionReason, "Approved after liquidity review.");
    });
  });

  it("enforces admin early-release policy, per-holding rules, penalty settlement, waivers, and position overrides", async () => {
    if (hasDatabaseConfig) return;

    const { app, accounts, transactions, investments } = createTestServer();

    await withServer(app, async (base) => {
      // 1. Auth guards on admin early-release endpoints
      assert.equal((await fetch(`${base}/api/admin/early-release/settings`)).status, 401);
      assert.equal(
        (
          await fetch(`${base}/api/admin/early-release/settings`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: false }),
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await fetch(`${base}/api/admin/investments/701/early-release-rules`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ earlyPenaltyPercent: 5 }),
          })
        ).status,
        401,
      );

      // 2. Admin updates global policy -> client sees safe policy & enforcement triggers
      const patchPolicyRes = await fetch(`${base}/api/admin/early-release/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          enabled: false,
          defaultHoldingPenaltyPercent: 4.5,
          defaultPositionPenaltyPercent: 6.25,
          forfeitAccruedYieldOnEarlyExit: true,
          minHoldDaysBeforeRequest: 30,
          clientPolicySummary: "Custom early release custody terms.",
        }),
      });
      assert.equal(patchPolicyRes.status, 200);
      const patchedPolicy = (await patchPolicyRes.json()) as any;
      assert.equal(patchedPolicy.policy.enabled, false);
      assert.equal(patchedPolicy.policy.defaultHoldingPenaltyPercent, 4.5);

      const clientPolicyRes = await fetch(`${base}/api/early-release/policy`);
      assert.equal(clientPolicyRes.status, 200);
      const clientPolicy = (await clientPolicyRes.json()) as any;
      assert.equal(clientPolicy.enabled, false);
      assert.equal(clientPolicy.defaultHoldingPenaltyPercent, 4.5);
      assert.equal(clientPolicy.clientPolicySummary, "Custom early release custody terms.");
      assert.equal(clientPolicy.defaultApprovalNote, undefined);

      // Disabled globally blocks both holdings and positions (403)
      const disabledHoldReq = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Testing disabled global policy enforcement" }),
      });
      assert.equal(disabledHoldReq.status, 403);

      // Re-enable with future startDate to test minHoldDaysBeforeRequest (400)
      await fetch(`${base}/api/admin/early-release/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ enabled: true, minHoldDaysBeforeRequest: 30 }),
      });
      investments.get(701).fixedTermStartDate = new Date().toISOString();
      const tooEarlyReq = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Requesting exit before minimum hold days" }),
      });
      assert.equal(tooEarlyReq.status, 400);

      // Reset minHoldDaysBeforeRequest to 0 for rule & penalty tests
      await fetch(`${base}/api/admin/early-release/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ enabled: true, minHoldDaysBeforeRequest: 0 }),
      });

      // 3. Per-holding rules: disable earlyWithdrawalAllowed (403), then re-enable with 4.00% penalty
      const disableRuleRes = await fetch(`${base}/api/admin/investments/701/early-release-rules`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ earlyWithdrawalAllowed: false, earlyPenaltyPercent: 4.0 }),
      });
      assert.equal(disableRuleRes.status, 200);
      const disabledRuleInv = ((await disableRuleRes.json()) as any).investment;
      assert.equal(disabledRuleInv.earlyWithdrawalAllowed, false);
      assert.equal(disabledRuleInv.earlyPenaltyPercent, "4.00");

      const blockedHoldReq = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Should be blocked by holding-level rule" }),
      });
      assert.equal(blockedHoldReq.status, 403);

      await fetch(`${base}/api/admin/investments/701/early-release-rules`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ earlyWithdrawalAllowed: true, earlyPenaltyPercent: 4.0 }),
      });

      // 4. Penalty settlement & insufficient balance guard on holding decision (50 shares * $230 = $11,500; 4% = $460.00)
      const validReq = await fetch(`${base}/api/investments/701/request-early-release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Verified portfolio rebalancing request" }),
      });
      assert.equal(validReq.status, 200);

      // Drain cash balance below $460 -> expect 400
      accounts.get(301).balance = "100.00";
      const lowBalDecision = await fetch(`${base}/api/admin/investments/701/early-release-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ decision: "approve_unlock", chargeAccount: true }),
      });
      assert.equal(lowBalDecision.status, 400);
      assert.equal(accounts.get(301).balance, "100.00");

      // Restore balance -> approve with 4% fee -> deducts $460.00 and creates 'fee' transaction
      accounts.get(301).balance = "10000.00";
      const txnCountBefore = transactions.size;
      const paidDecision = await fetch(`${base}/api/admin/investments/701/early-release-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ decision: "approve_unlock", chargeAccount: true }),
      });
      assert.equal(paidDecision.status, 200);
      const paidInv = ((await paidDecision.json()) as any).investment;
      assert.equal(paidInv.fixedTermLocked, false);
      assert.equal(paidInv.earlyPenaltyPercent, "4.00");
      assert.equal(paidInv.earlyReleasePenaltyAmount, "460.00");
      assert.equal(paidInv.earlyReleasePenaltyWaived, false);
      assert.equal(accounts.get(301).balance, "9540.00");
      assert.equal(transactions.size, txnCountBefore + 1);

      // Re-lock and test waivePenalty + customPenaltyAmount on holding
      investments.get(701).fixedTermLocked = true;
      investments.get(701).earlyReleaseStatus = "requested";
      const waivedDecision = await fetch(`${base}/api/admin/investments/701/early-release-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ decision: "approve_unlock", waivePenalty: true }),
      });
      assert.equal(waivedDecision.status, 200);
      const waivedInv = ((await waivedDecision.json()) as any).investment;
      assert.equal(waivedInv.earlyReleasePenaltyWaived, true);
      assert.equal(waivedInv.earlyReleasePenaltyAmount, "0.00");
      assert.equal(accounts.get(301).balance, "9540.00");

      investments.get(701).fixedTermLocked = true;
      investments.get(701).earlyReleaseStatus = "requested";
      const customDecision = await fetch(`${base}/api/admin/investments/701/early-release-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          decision: "approve_unlock",
          customPenaltyAmount: "250.00",
          chargeAccount: true,
        }),
      });
      assert.equal(customDecision.status, 200);
      const customInv = ((await customDecision.json()) as any).investment;
      assert.equal(customInv.earlyReleasePenaltyAmount, "250.00");
      assert.equal(accounts.get(301).balance, "9290.00");

      // 5. Fixed-term cash position release with admin penaltyPercentOverride & forfeitAccruedYield
      const createPosRes = await fetch(`${base}/api/admin/fixed-terms/positions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          userId: 201,
          accountId: 301,
          productName: "12-Month Treasury Note",
          category: "fixed_bond",
          currency: "USD",
          principalAmount: "10000.00",
          apyPercent: "6.00",
          termMonths: 12,
          compounding: "simple",
          earlyWithdrawalAllowed: true,
          earlyPenaltyPercent: 2.0,
          lockedByAdmin: false,
          status: "active",
          startDate: new Date(Date.now() - 180 * 86_400_000).toISOString(),
          debitAccount: false,
        }),
      });
      assert.equal(createPosRes.status, 201);
      const pos = (await createPosRes.json()) as any;
      const balBeforeRelease = Number(accounts.get(301).balance);

      const releaseOverrideRes = await fetch(`${base}/api/admin/fixed-terms/positions/${pos.id}/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          mode: "early_exit",
          penaltyPercentOverride: 10,
          forfeitAccruedYield: true,
          waivePenalty: false,
        }),
      });
      assert.equal(releaseOverrideRes.status, 200);
      const releasedPos = (await releaseOverrideRes.json()) as any;
      assert.equal(releasedPos.status, "early_redeemed");
      // 10% penalty on $10,000 principal with accrued yield forfeited => $9,000.00 net payout
      assert.equal(releasedPos.redeemedAmount, "9000.00");
      assert.equal(Number(accounts.get(301).balance), balBeforeRelease + 9000);
    });
  });

  describe("Fixed-Term Auto-Renewal Processor", () => {
    it("rolls matured autoRenew positions into a new active term, respects admin locks, and stays idempotent", async () => {
      const { app } = createTestServer();

      await withServer(app, async (base) => {
        const pastStart = new Date(Date.now() - 375 * 86_400_000).toISOString();
        const futureStart = new Date(Date.now() - 10 * 86_400_000).toISOString();

        // 1. Matured autoRenew=true, lockedByAdmin=false -> eligible for rollover
        const maturedAutoRes = await fetch(`${base}/api/admin/fixed-terms/positions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
          body: JSON.stringify({
            userId: 201,
            accountId: 301,
            productName: "12-Month Treasury Rollover",
            category: "fixed_bond",
            currency: "USD",
            principalAmount: "20000.00",
            apyPercent: "5.00",
            termMonths: 12,
            compounding: "simple",
            earlyWithdrawalAllowed: true,
            earlyPenaltyPercent: 2.0,
            autoRenew: true,
            lockedByAdmin: false,
            status: "active",
            startDate: pastStart,
            debitAccount: false,
          }),
        });
        assert.equal(maturedAutoRes.status, 201);
        const eligiblePos = (await maturedAutoRes.json()) as any;
        const expectedCalc = calculateMaturityValue({
          principalAmount: "20000.00",
          apyPercent: "5.00",
          termMonths: 12,
          compounding: "simple",
        });

        // 2. Matured autoRenew=true, lockedByAdmin=true -> must be skipped
        const lockedPosRes = await fetch(`${base}/api/admin/fixed-terms/positions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
          body: JSON.stringify({
            userId: 201,
            accountId: 301,
            productName: "12-Month Locked Bond",
            category: "fixed_bond",
            currency: "USD",
            principalAmount: "15000.00",
            apyPercent: "5.00",
            termMonths: 12,
            compounding: "simple",
            autoRenew: true,
            lockedByAdmin: true,
            status: "active",
            startDate: pastStart,
            debitAccount: false,
          }),
        });
        assert.equal(lockedPosRes.status, 201);

        // 3. Matured autoRenew=false -> must be skipped
        const noAutoRes = await fetch(`${base}/api/admin/fixed-terms/positions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
          body: JSON.stringify({
            userId: 201,
            accountId: 301,
            productName: "12-Month Single Term",
            category: "fixed_bond",
            currency: "USD",
            principalAmount: "12000.00",
            apyPercent: "5.00",
            termMonths: 12,
            compounding: "simple",
            autoRenew: false,
            lockedByAdmin: false,
            status: "active",
            startDate: pastStart,
            debitAccount: false,
          }),
        });
        assert.equal(noAutoRes.status, 201);

        // 4. Unmatured autoRenew=true -> must be skipped
        const futurePosRes = await fetch(`${base}/api/admin/fixed-terms/positions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
          body: JSON.stringify({
            userId: 201,
            accountId: 301,
            productName: "12-Month Future Bond",
            category: "fixed_bond",
            currency: "USD",
            principalAmount: "18000.00",
            apyPercent: "5.00",
            termMonths: 12,
            compounding: "simple",
            autoRenew: true,
            lockedByAdmin: false,
            status: "active",
            startDate: futureStart,
            debitAccount: false,
          }),
        });
        assert.equal(futurePosRes.status, 201);

        // Run via Admin API endpoint
        const runRes = await fetch(`${base}/api/admin/fixed-terms/process-auto-renew`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
          body: JSON.stringify({ notifyClient: false }),
        });
        assert.equal(runRes.status, 200);
        const runData = (await runRes.json()) as { ok: boolean; processedCount: number; renewals: any[] };
        assert.equal(runData.ok, true);
        assert.equal(runData.processedCount, 1);
        assert.equal(runData.renewals[0].previousPositionId, eligiblePos.id);
        assert.equal(runData.renewals[0].rolledAmount, expectedCalc.maturityValueFormatted);

        // Idempotent second run processes 0 positions
        const secondRun = await processMaturedAutoRenewPositions({} as Pool, { notifyClient: false });
        assert.equal(secondRun.processedCount, 0);

        // Verify old position marked redeemed and new active position holds rolled-over principal
        const listRes = await fetch(`${base}/api/fixed-terms/positions`);
        assert.equal(listRes.status, 200);
        const positions = (await listRes.json()) as any[];
        const oldPos = positions.find((p) => p.id === eligiblePos.id);
        const newPos = positions.find((p) => p.id === runData.renewals[0].newPositionId);
        assert.equal(oldPos.status, "redeemed");
        assert.equal(oldPos.redeemedAmount, expectedCalc.maturityValueFormatted);
        assert.equal(newPos.status, "active");
        assert.equal(newPos.principalAmount, expectedCalc.maturityValueFormatted);
        assert.equal(newPos.startDate.slice(0, 10), eligiblePos.maturityDate.slice(0, 10));
      });
    });
  });
});



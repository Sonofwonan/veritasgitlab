import assert from "node:assert/strict";
import { describe, it } from "node:test";
import express from "express";
import type { Pool } from "pg";
import { DEFAULT_CLIENT_FEATURE_FLAGS, DEFAULT_PLATFORM_SETTINGS } from "@shared/client-controls";
import { DEFAULT_FIXED_TERM_PRODUCTS } from "@shared/fixed-terms";
import {
  buildClientUiSnapshot,
  isRoutePermittedForClient,
  normalizeClientCurrentRoute,
  sanitizePublicSuggestedRoutes,
  sanitizeSuggestedRoutes,
} from "./chat-ai";
import { registerChatRoutes } from "./chat";
import { hasDatabaseConfig } from "./db";
import {
  ADMIN_UPDATE_TEMPLATE_KEYS,
  dispatchNotificationToClient,
  registerNotificationRoutes,
  sanitizeClientStaffName,
  sendTransactionApprovedNotification,
  sendTransactionDeclinedNotification,
} from "./notifications";
import {
  buildTransferApprovedMessage,
  buildTransferApprovedSubject,
  buildTransferDeclineMessage,
  buildTransferDeclineSubject,
  isInsufficientBalanceReason,
} from "@shared/notifications";
import { registerAdminControlRoutes } from "./admin-controls";
import { safeUser, upsertClientActiveSession, markSessionRevoked } from "./security/store";
import { cleanupIfUserSessionExpired, clearUserSessionArtifacts } from "./session-cleanup";

describe("AI Chat route safety & Support labeling", () => {
  it("filters out unsafe external URLs and unpermitted portal routes", () => {
    const flags = {
      ...DEFAULT_CLIENT_FEATURE_FLAGS,
      canViewInvestments: false,
      canAccessCards: false,
    };
    const sanitized = sanitizeSuggestedRoutes(
      [
        { label: "Security", route: "/settings?tab=security" },
        { label: "Phishing", route: "https://evil.example/phish" },
        { label: "Protocol Rel", route: "//evil.example" },
        { label: "Admin Console", route: "/admin" },
        { label: "Investments", route: "/investments" },
        { label: "Cards", route: "/cards" },
        { label: "Alerts & Inbox", route: "/settings?tab=notifications" },
      ],
      flags,
    );
    assert.deepEqual(sanitized, [
      { label: "Security", route: "/settings?tab=security" },
      { label: "Alerts & Inbox", route: "/settings?tab=notifications" },
    ]);
    assert.equal(isRoutePermittedForClient("/investments", flags), false);
    assert.equal(isRoutePermittedForClient("/settings?tab=security", flags), true);
  });

  it("normalizes internal admin/administrator sender names to Veritas Support", () => {
    assert.equal(sanitizeClientStaffName(null), "Veritas Support");
    assert.equal(sanitizeClientStaffName("Configured Administrator"), "Veritas Support");
    assert.equal(sanitizeClientStaffName("Private Client Advisory Desk"), "Veritas Support");
    assert.equal(sanitizeClientStaffName("Desk Admin"), "Veritas Support");
    assert.equal(sanitizeClientStaffName("Elena Vance"), "Elena Vance");
  });
});

describe("Live Chat escalation & auto-delete notifications API", () => {
  it("escalates chat to Support, switches back when AI is unavailable, and auto-deletes notifications on read/open", async () => {
    if (hasDatabaseConfig) {
      // Skip live route mutation tests when attached to a live Postgres database
      return;
    }

    const app = express();
    app.use(express.json());

    let currentUserId = 101;
    const mockReqUser = (id: number) => ({
      id,
      username: `client_${id}`,
      name: `Client ${id}`,
      email: `client_${id}@example.com`,
      clientRef: `VW-${id}`,
      displayCurrency: "CAD",
      kycStatus: "verified",
      initialDepositStatus: "completed",
      accountFrozen: false,
      twoFactorEnabled: false,
    });

    const requireAuth: express.RequestHandler = (req, _res, next) => {
      (req as any).user = mockReqUser(currentUserId);
      next();
    };
    const requireAdmin: express.RequestHandler = (_req, _res, next) => next();
    const fakePool = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool;

    registerChatRoutes(app, fakePool, requireAdmin, requireAuth);
    registerNotificationRoutes(app, fakePool, requireAdmin, requireAuth);

    const server = app.listen(0);
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Escalate chat to Support
      const escRes = await fetch(`${baseUrl}/api/chat/escalate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: "Need help with wire" }),
      });
      assert.equal(escRes.status, 200);
      const escJson = await escRes.json();
      assert.equal(escJson.mode, "support");
      assert.ok(escJson.escalatedAt);
      assert.equal(escJson.message.senderName, "Veritas Support Desk");

      // Send support message and verify client + admin thread view
      const sendRes = await fetch(`${baseUrl}/api/chat/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Hello Support desk", mode: "support" }),
      });
      assert.equal(sendRes.status, 201);
      const sendJson = await sendRes.json();
      assert.equal(sendJson.message.body, "Hello Support desk");
      assert.equal(sendJson.mode, "support");

      // Dispatch two notifications and verify opening one auto-deletes it while leaving the other
      const n1 = await dispatchNotificationToClient(fakePool, mockReqUser(101), {
        channels: ["in_app"],
        category: "security",
        priority: "high",
        subject: "Security Check",
        body: "Verify sign-in location",
        sentByStaffName: "Configured Administrator",
      });
      const n2 = await dispatchNotificationToClient(fakePool, mockReqUser(101), {
        channels: ["in_app"],
        category: "advisory",
        priority: "normal",
        subject: "Quarterly Note",
        body: "Your Q4 note is ready",
        sentByStaffName: "Veritas Support",
      });

      const list1 = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(list1.items.length, 2);
      assert.equal(list1.unreadCount, 2);
      assert.equal(list1.items.find((x: any) => x.id === n1.id)?.sentByStaffName, "Veritas Support");

      // Opening n1 auto-deletes it from the inbox
      const openRes = await fetch(`${baseUrl}/api/notifications/${n1.id}/read`, { method: "POST" });
      assert.equal(openRes.status, 200);
      const openJson = await openRes.json();
      assert.equal(openJson.deleted, true);
      assert.equal(openJson.deletedId, n1.id);

      const list2 = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(list2.items.length, 1);
      assert.equal(list2.items[0].id, n2.id);

      // Other client cannot delete user 101's notification
      currentUserId = 202;
      const crossUserDelete = await fetch(`${baseUrl}/api/notifications/${n2.id}/read`, { method: "POST" });
      assert.equal(crossUserDelete.status, 404);

      // Clear all removes remaining notice for user 101
      currentUserId = 101;
      const clearRes = await fetch(`${baseUrl}/api/notifications/read-all`, { method: "POST" });
      assert.equal(clearRes.status, 200);
      const clearJson = await clearRes.json();
      assert.equal(clearJson.deleted, true);
      assert.equal(clearJson.deletedCount, 1);

      const list3 = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(list3.items.length, 0);
      assert.equal(list3.unreadCount, 0);

      // Admin-update template notifications never appear in client Alert & Inbox
      for (const tplKey of ADMIN_UPDATE_TEMPLATE_KEYS) {
        const suppressed = await dispatchNotificationToClient(fakePool, mockReqUser(101), {
          channels: ["in_app"],
          category: "kyc",
          priority: "normal",
          templateKey: tplKey,
          subject: `Admin update ${tplKey}`,
          body: "Internal status adjusted",
        });
        assert.deepEqual(suppressed.channelsRequested, []);
      }
      const listAfterAdminUpdates = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(listAfterAdminUpdates.items.length, 0);
      assert.equal(listAfterAdminUpdates.unreadCount, 0);

      // Session expiry auto-deletes both live chat conversation AND inbox alerts for expired user only
      currentUserId = 101;
      await fetch(`${baseUrl}/api/chat/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "User 101 secret chat", mode: "support" }),
      });
      await dispatchNotificationToClient(fakePool, mockReqUser(101), {
        channels: ["in_app"],
        category: "advisory",
        priority: "normal",
        subject: "User 101 Notice",
        body: "Before expiry",
      });

      currentUserId = 202;
      await fetch(`${baseUrl}/api/chat/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "User 202 active chat", mode: "support" }),
      });
      await dispatchNotificationToClient(fakePool, mockReqUser(202), {
        channels: ["in_app"],
        category: "advisory",
        priority: "normal",
        subject: "User 202 Notice",
        body: "Keep active",
      });

      const fakeReq101 = {
        sessionID: "sess-test-101",
        headers: {},
        get: () => undefined,
        socket: {},
      } as any;
      await upsertClientActiveSession(fakeReq101, 101, true);
      // While session 101 is active, cleanupIfUserSessionExpired must NOT purge
      const activeCleaned = await cleanupIfUserSessionExpired(fakePool, 101);
      assert.equal(activeCleaned, false);

      // Revoke/expire session 101 -> cleanup removes user 101 chat + inbox while keeping user 202 intact
      await markSessionRevoked(fakeReq101.sessionID);
      const expiredCleaned = await cleanupIfUserSessionExpired(fakePool, 101);
      assert.equal(expiredCleaned, true);

      currentUserId = 101;
      const chatAfterExpiry101 = await (await fetch(`${baseUrl}/api/chat/messages`)).json();
      assert.equal(chatAfterExpiry101.messages.length, 0);
      const inboxAfterExpiry101 = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(inboxAfterExpiry101.items.length, 0);

      currentUserId = 202;
      const chatAfterExpiry202 = await (await fetch(`${baseUrl}/api/chat/messages`)).json();
      assert.equal(chatAfterExpiry202.messages.length, 1);
      const inboxAfterExpiry202 = await (await fetch(`${baseUrl}/api/notifications`)).json();
      assert.equal(inboxAfterExpiry202.items.length, 1);

      // Explicit artifact clearing cleanup for user 202
      const cleared202 = await clearUserSessionArtifacts(fakePool, 202);
      assert.equal(cleared202.deletedChat, 1);
      assert.equal(cleared202.deletedNotifications, 1);
    } finally {
      server.close();
    }
  });

  it("exposes transfer alert templates and lets admins manually send transfer alerts to client inbox", async () => {
    if (hasDatabaseConfig) {
      return;
    }

    const app = express();
    app.use(express.json());

    let currentUserId = 9001;
    let currentClientRef = "VW-9001";
    const noop: express.RequestHandler = (_req, _res, next) => next();
    const requireAuth: express.RequestHandler = (req, _res, next) => {
      (req as any).user = {
        id: currentUserId,
        username: `client_${currentUserId}`,
        name: "Clara Sterling",
        email: "clara.sterling@example.com",
        clientRef: currentClientRef,
      };
      next();
    };
    const fakePool = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool;

    registerAdminControlRoutes(app, fakePool, noop, requireAuth, {
      requireActivatedClient: noop,
      requireFundsAccess: noop,
      requireNoLiquidation: noop,
    });
    registerNotificationRoutes(app, fakePool, noop, requireAuth);

    const server = app.listen(0);
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const tplRes = await fetch(`${baseUrl}/api/admin/notifications/templates`);
      assert.equal(tplRes.status, 200);
      const templates = (await tplRes.json()) as Array<{ key: string; category: string }>;
      for (const expectedKey of [
        "transfer_incoming_pending",
        "transfer_pending_review",
        "transfer_posted_available",
      ]) {
        const found = templates.find((t) => t.key === expectedKey);
        assert.ok(found, `Missing template ${expectedKey}`);
        assert.equal(found.category, "transfer");
      }

      const createUserRes = await fetch(`${baseUrl}/api/admin/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Clara Sterling",
          email: "clara.sterling@example.com",
          displayCurrency: "CAD",
          accountType: "Brokerage Account",
        }),
      });
      assert.equal(createUserRes.status, 201);
      const createdUser = (await createUserRes.json()) as { user: { id: number; clientRef: string } };
      currentUserId = createdUser.user.id;
      currentClientRef = createdUser.user.clientRef;

      const sends = [
        {
          templateKey: "transfer_incoming_pending",
          priority: "high",
          subject: "Incoming Transfer — {{amount}}",
          body: "An incoming transfer of {{amount}} to your {{accountName}} has been initiated (Ref: {{reference}}).",
        },
        {
          templateKey: "transfer_pending_review",
          priority: "normal",
          subject: "Transfer Pending Review — {{amount}}",
          body: "Your incoming transfer of {{amount}} for {{accountName}} ({{reference}}) is currently pending review.",
        },
        {
          templateKey: "transfer_posted_available",
          priority: "high",
          subject: "Transfer Posted & Available — {{amount}}",
          body: "Your transfer of {{amount}} ({{reference}}) has been reviewed and posted. The funds are now available in your {{accountName}}.",
        },
      ];

      for (const s of sends) {
        const res = await fetch(`${baseUrl}/api/admin/notifications/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userIds: [currentUserId],
            channels: ["in_app"],
            category: "transfer",
            priority: s.priority,
            templateKey: s.templateKey,
            subject: s.subject,
            body: s.body,
            amount: "CAD $8,250.00",
            accountName: "Brokerage Account",
            reference: "TXN-4091",
          }),
        });
        assert.equal(res.status, 201);
      }

      const inbox = (await (await fetch(`${baseUrl}/api/notifications`)).json()) as {
        items: Array<{ templateKey: string; category: string; subject: string; body: string; sentByStaffName: string }>;
        unreadCount: number;
      };
      assert.equal(inbox.unreadCount, 3);
      assert.equal(inbox.items.length, 3);
      for (const item of inbox.items) {
        assert.equal(item.category, "transfer");
        assert.equal(item.sentByStaffName, "Veritas Support");
        assert.ok(item.subject.includes("CAD $8,250.00"));
        assert.ok(!item.subject.includes("{{") && !item.body.includes("{{"));
        assert.ok(item.body.includes("Brokerage Account"));
        assert.ok(item.body.includes("TXN-4091"));
        assert.equal((item as any).userClientRef, null);
        assert.deepEqual((item as any).deliveryResults, {});
      }

      // Ensure clientRef login detail is never exposed in templates, client notifications, or safeUser
      const allTplDetail = (await (await fetch(`${baseUrl}/api/admin/notifications/templates`)).json()) as Array<{
        key: string;
        subject: string;
        body: string;
      }>;
      for (const t of allTplDetail) {
        assert.ok(!t.subject.includes("{{clientRef}}") && !t.body.includes("{{clientRef}}"), `Template ${t.key} leaked {{clientRef}}`);
      }

      const secretRef = currentClientRef;
      const safeProfile = await safeUser({
        id: currentUserId,
        clientRef: secretRef,
        name: "Clara Sterling",
        email: "clara.sterling@example.com",
        password: "hashed-password",
      } as any);
      assert.equal((safeProfile as any).clientRef, undefined);
      assert.equal((safeProfile as any).password, undefined);
      assert.equal(safeProfile.name, "Clara Sterling");

      const leakySend = await fetch(`${baseUrl}/api/admin/notifications/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userIds: [currentUserId],
          channels: ["in_app"],
          category: "advisory",
          priority: "normal",
          subject: `Update — {{clientRef}} (${secretRef})`,
          body: `Hello {{clientName}}, ref {{clientRef}} and ${secretRef} should stay hidden.`,
        }),
      });
      assert.equal(leakySend.status, 201);

      const clientInboxAfter = (await (await fetch(`${baseUrl}/api/notifications`)).json()) as {
        items: Array<any>;
      };
      const serialized = JSON.stringify(clientInboxAfter);
      assert.ok(!serialized.includes(secretRef), "Client inbox leaked literal clientRef");
      assert.ok(!serialized.includes("{{clientRef}}"), "Client inbox leaked clientRef placeholder");
    } finally {
      server.close();
    }
  });

  it("enforces public AI route allowlist and supports isolated pre-login guest chat with admin reply flow", async () => {
    const safePublic = sanitizePublicSuggestedRoutes([
      { label: "Sign In", route: "/auth" },
      { label: "Password Reset", route: "/activate" },
      { label: "Dashboard (Blocked)", route: "/dashboard" },
      { label: "Admin (Blocked)", route: "/admin" },
      { label: "External", route: "https://evil.example" },
    ]);
    assert.deepEqual(safePublic, [
      { label: "Sign In", route: "/auth" },
      { label: "Password Reset", route: "/activate" },
    ]);

    if (hasDatabaseConfig) {
      return;
    }

    const app = express();
    app.use(express.json());
    const requireAuth: express.RequestHandler = (_req, res) => {
      res.status(401).json({ message: "Not logged in" });
    };
    const requireAdmin: express.RequestHandler = (req, _res, next) => {
      (req as any).adminStaff = { id: 7, displayName: "Elena Vance" };
      next();
    };
    const fakePool = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool;

    registerChatRoutes(app, fakePool, requireAdmin, requireAuth);
    const server = app.listen(0);
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Unauthenticated visitor starts with inactive session
      const initial = await (await fetch(`${baseUrl}/api/public/chat/session`)).json();
      assert.equal(initial.active, false);
      assert.deepEqual(initial.messages, []);

      // Reject message before starting session
      const unauthedMsgRes = await fetch(`${baseUrl}/api/public/chat/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Locked out" }),
      });
      assert.equal(unauthedMsgRes.status, 401);

      // Guest A starts a pre-login password reset chat
      const startARes = await fetch(`${baseUrl}/api/public/chat/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Jordan Mercer",
          email: "Jordan.Mercer@Example.com",
          clientRef: "VW-440FR",
          topic: "password_reset",
          initialMessage: "I need a password reset link before I can log in.",
        }),
      });
      assert.equal(startARes.status, 201);
      const cookieA = startARes.headers.get("set-cookie");
      assert.ok(cookieA?.includes("vw_guest_chat="));
      assert.ok(cookieA?.includes("HttpOnly"));
      const startAJson = await startARes.json();
      assert.equal(startAJson.active, true);
      assert.equal(startAJson.session.topic, "password_reset");
      assert.equal(startAJson.session.guestEmail, "jordan.mercer@example.com");
      assert.equal(startAJson.messages.length, 1);
      const tokenA = startAJson.token as string;
      const sessionAId = startAJson.session.id as number;

      // Guest B starts a separate session (must never see Guest A's messages)
      const startBRes = await fetch(`${baseUrl}/api/public/chat/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Taylor Chen",
          email: "taylor@example.com",
          topic: "kyc_verification",
          initialMessage: "Need help checking KYC steps.",
        }),
      });
      assert.equal(startBRes.status, 201);
      const startBJson = await startBRes.json();
      const tokenB = startBJson.token as string;
      assert.notEqual(startBJson.session.id, sessionAId);

      const getB = await (
        await fetch(`${baseUrl}/api/public/chat/session`, {
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).json();
      assert.equal(getB.messages.length, 1);
      assert.equal(getB.messages[0].body, "Need help checking KYC steps.");

      // Admin sees guestThreads and unread counts
      const threadsJson = await (await fetch(`${baseUrl}/api/admin/chat/threads`)).json();
      const guestThreadA = threadsJson.guestThreads.find((g: any) => g.sessionId === sessionAId);
      assert.ok(guestThreadA);
      assert.equal(guestThreadA.unreadCount, 1);
      assert.equal(guestThreadA.topic, "password_reset");

      // Admin reads & replies to Guest A
      await fetch(`${baseUrl}/api/admin/guest-chat/${sessionAId}/read`, { method: "POST" });
      const adminReplyRes = await fetch(`${baseUrl}/api/admin/guest-chat/${sessionAId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "We have verified your request and sent a new link." }),
      });
      assert.equal(adminReplyRes.status, 201);

      const getA = await (
        await fetch(`${baseUrl}/api/public/chat/session`, {
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).json();
      assert.equal(getA.messages.length, 2);
      assert.equal(getA.unreadCount, 1);
      assert.equal(getA.messages[1].senderName, "Elena Vance");

      // Guest A marks reply read -> unreadCount becomes 0
      await fetch(`${baseUrl}/api/public/chat/read`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const getAAfterRead = await (
        await fetch(`${baseUrl}/api/public/chat/session`, {
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).json();
      assert.equal(getAAfterRead.unreadCount, 0);

      // Admin deletes Guest A conversation -> Guest A session becomes inactive
      const delRes = await fetch(`${baseUrl}/api/admin/guest-chat/${sessionAId}`, {
        method: "DELETE",
      });
      assert.equal(delRes.status, 200);
      const getAAfterDelete = await (
        await fetch(`${baseUrl}/api/public/chat/session`, {
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).json();
      assert.equal(getAAfterDelete.active, false);
    } finally {
      server.close();
    }
  });
});

describe("Auto-featured transfer details & insufficient-balance client notifications", () => {
  it("builds insufficient-balance decline subjects/messages with full transfer details & ref", async () => {
    const details = {
      reference: "TXN-701",
      amount: "USD $4,500.00",
      transactionType: "payment",
      fromAccountName: "Checking Account (1002394812)",
      toAccountName: null,
      payeeName: "Horizon Logistics LLC (Chase Bank)",
      description: "Q4 supplier settlement",
      evidenceRef: "WIRE-2026-88",
    };

    assert.equal(isInsufficientBalanceReason("Insufficient available balance in the source account"), true);
    assert.equal(isInsufficientBalanceReason("Insufficient cleared funds — pending deposits must settle before transfer"), true);
    assert.equal(isInsufficientBalanceReason("Beneficiary details require verification or update"), false);

    const declineSubject = buildTransferDeclineSubject({
      reason: "Insufficient available balance in the source account",
      details,
    });
    assert.match(declineSubject, /Insufficient Balance/i);
    assert.match(declineSubject, /TXN-701/);
    assert.match(declineSubject, /USD \$4,500\.00/);

    const declineBody = buildTransferDeclineMessage({
      reason: "Insufficient available balance in the source account",
      details,
    });
    assert.match(declineBody, /TXN-701/);
    assert.match(declineBody, /USD \$4,500\.00/);
    assert.match(declineBody, /Checking Account \(1002394812\)/);
    assert.match(declineBody, /Horizon Logistics LLC \(Chase Bank\)/);
    assert.match(declineBody, /Q4 supplier settlement/);
    assert.match(declineBody, /WIRE-2026-88/);
    assert.doesNotMatch(declineSubject, /\badmin(?:istrator)?\b/i);
    assert.doesNotMatch(declineBody, /\badmin(?:istrator)?\b/i);

    const approveSubject = buildTransferApprovedSubject({ details });
    assert.match(approveSubject, /TXN-701/);
    const approveBody = buildTransferApprovedMessage({
      details,
      confirmationNote: "Processed by admin desk",
    });
    assert.match(approveBody, /TXN-701/);
    assert.match(approveBody, /Horizon Logistics LLC \(Chase Bank\)/);
    assert.doesNotMatch(approveBody, /\badmin(?:istrator)?\b/i);

    if (hasDatabaseConfig) {
      return;
    }

    const app = express();
    app.use(express.json());
    let targetUserId = 0;
    const noop: express.RequestHandler = (_req, _res, next) => next();
    const requireAuth: express.RequestHandler = (req, _res, next) => {
      (req as any).user = {
        id: targetUserId,
        username: `client_${targetUserId}`,
        name: "Marcus Vance",
        email: "marcus.vance@example.com",
        clientRef: "VW-701",
      };
      next();
    };
    const fakePool = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool;
    registerAdminControlRoutes(app, fakePool, noop, requireAuth, {
      requireActivatedClient: noop,
      requireFundsAccess: noop,
      requireNoLiquidation: noop,
    });
    registerNotificationRoutes(app, fakePool, noop, requireAuth);

    const server = app.listen(0);
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const createUserRes = await fetch(`${baseUrl}/api/admin/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Marcus Vance",
          email: "marcus.vance@example.com",
          displayCurrency: "USD",
          accountType: "Brokerage Account",
        }),
      });
      assert.equal(createUserRes.status, 201);
      const created = (await createUserRes.json()) as { user: { id: number } };
      targetUserId = created.user.id;

      const declinedRec = await sendTransactionDeclinedNotification(fakePool, targetUserId, {
        transactionId: 701,
        formattedAmount: "USD $4,500.00",
        reason: "Insufficient available balance in the source account",
        channels: ["in_app"],
        sentByStaffName: "Configured Administrator",
        transferDetails: {
          transactionType: "payment",
          fromAccountName: "Checking Account (1002394812)",
          payeeName: "Horizon Logistics LLC (Chase Bank)",
          description: "Q4 supplier settlement",
        },
      });
      assert.ok(declinedRec);
      assert.equal(declinedRec.templateKey, "transfer_declined_insufficient_balance");
      assert.match(declinedRec.subject, /Insufficient Balance/);
      assert.match(declinedRec.subject, /TXN-701/);
      assert.match(declinedRec.body, /Checking Account \(1002394812\)/);
      assert.match(declinedRec.body, /Horizon Logistics LLC \(Chase Bank\)/);

      // Even if a custom message omits TXN-702, backend auto-appends the full transfer details block
      const customDeclinedRec = await sendTransactionDeclinedNotification(fakePool, targetUserId, {
        transactionId: 702,
        formattedAmount: "USD $950.00",
        reason: "Beneficiary details require verification or update",
        clientMessage: "Please verify your beneficiary routing details and resubmit.",
        channels: ["in_app"],
        transferDetails: {
          transactionType: "transfer",
          fromAccountName: "Savings Account (2001928374)",
          toAccountName: "Brokerage Account (3001928374)",
        },
      });
      assert.ok(customDeclinedRec);
      assert.equal(customDeclinedRec.templateKey, "transfer_declined");
      assert.match(customDeclinedRec.body, /TXN-702/);
      assert.match(customDeclinedRec.body, /Savings Account \(2001928374\)/);
      assert.match(customDeclinedRec.body, /Brokerage Account \(3001928374\)/);

      const approvedRec = await sendTransactionApprovedNotification(fakePool, targetUserId, {
        transactionId: 703,
        formattedAmount: "USD $12,500.00",
        channels: ["in_app"],
        transferDetails: {
          transactionType: "deposit",
          toAccountName: "Brokerage Account (3001928374)",
          description: "Incoming brokerage funding",
        },
      });
      assert.ok(approvedRec);
      assert.equal(approvedRec.templateKey, "transfer_posted_available");
      assert.match(approvedRec.subject, /TXN-703/);
      assert.match(approvedRec.body, /TXN-703/);
      assert.match(approvedRec.body, /USD \$12,500\.00/);
      assert.match(approvedRec.body, /Brokerage Account \(3001928374\)/);
      assert.match(approvedRec.body, /Incoming brokerage funding/);

      const inbox = (await (await fetch(`${baseUrl}/api/notifications`)).json()) as {
        items: Array<{ subject: string; body: string; sentByStaffName: string }>;
      };
      assert.equal(inbox.items.length, 3);
      for (const item of inbox.items) {
        assert.equal(item.sentByStaffName, "Veritas Support");
        assert.doesNotMatch(item.subject, /\badmin(?:istrator)?\b/i);
        assert.doesNotMatch(item.body, /\badmin(?:istrator)?\b/i);
      }
    } finally {
      server.close();
    }
  });
});

describe("Veritas Bot full client UI snapshot & fixed-term comprehension", () => {
  it("reads fixed-term holdings, fees, cards, notifications, and current route while respecting privacy & terminology", () => {
    assert.equal(normalizeClientCurrentRoute("/investments"), "/investments");
    assert.equal(normalizeClientCurrentRoute("/transfers?tab=deposit"), "/transfers?tab=deposit");
    assert.equal(normalizeClientCurrentRoute("/admin"), null);
    assert.equal(normalizeClientCurrentRoute("//evil.example/phish"), null);

    const asOf = new Date("2026-12-13T00:00:00Z");
    const baseUser = {
      id: 77,
      username: "alex_mercer",
      password: "hashed-password",
      name: "Alex Mercer",
      email: "alex@example.com",
      clientRef: "VW-077",
      displayCurrency: "USD",
      kycStatus: "verified",
      initialDepositStatus: "completed",
      accountFrozen: false,
      twoFactorEnabled: true,
      theme: "dark",
      preferredLanguage: "en",
    } as any;

    const snapshot = buildClientUiSnapshot(
      {
        user: baseUser,
        platform: { ...DEFAULT_PLATFORM_SETTINGS },
        features: { ...DEFAULT_CLIENT_FEATURE_FLAGS },
        notice: {
          enabled: true,
          title: "Admin Review Notice",
          message: "Please confirm with Administrator before large international wires.",
          severity: "warning",
          requireAcknowledge: false,
          acknowledgedAt: null,
        },
        kycStatus: "verified",
        currentRoute: "/investments",
        visibleAccounts: [
          {
            id: 10,
            userId: 77,
            accountNumber: "482910573412",
            accountType: "Brokerage Account",
            displayName: "Core Equity Custody",
            balance: "125000.00",
            currency: "USD",
            isHiddenFromClient: false,
            isFrozen: false,
            blockOutgoingTransfers: false,
            blockTrading: false,
            statusNote: null,
          } as any,
          {
            id: 11,
            userId: 77,
            accountNumber: "999900001111",
            accountType: "Trust Account",
            displayName: "Hidden Internal Reserve",
            balance: "999999.00",
            currency: "USD",
            isHiddenFromClient: true,
          } as any,
        ],
        holdings: [
          {
            id: 501,
            accountId: 10,
            symbol: "AAPL",
            shares: "100",
            purchasePrice: "200.00",
            currentPrice: "235.00",
            fixedTermProductId: 3,
            fixedTermLabel: "24-Month Custody Lock",
            fixedTermMonths: 24,
            fixedTermApy: "6.50",
            fixedTermStartDate: new Date("2026-12-13T00:00:00Z"),
            fixedTermMaturityDate: new Date("2028-12-13T00:00:00Z"),
            fixedTermLocked: true,
            fixedTermAdminNotes: "Locked by admin under 2-year custody mandate.",
            fixedTermAgreedAt: new Date("2026-12-13T00:00:00Z"),
            earlyReleaseStatus: "requested",
            earlyReleaseReason: "Need funds after administrator review",
            earlyReleaseRequestedAt: new Date("2026-12-13T00:00:00Z"),
          } as any,
        ],
        fixedTermProducts: DEFAULT_FIXED_TERM_PRODUCTS.map((p, idx) => ({
          ...p,
          id: idx + 1,
          createdAt: asOf.toISOString(),
          updatedAt: asOf.toISOString(),
        })) as any,
        recentTransactions: [
          {
            id: 901,
            fromAccountId: 10,
            toAccountId: null,
            amount: "1200.00",
            description: "Wire transfer declined — insufficient balance",
            transactionType: "wire",
            status: "failed",
            createdAt: asOf,
          } as any,
        ],
        activeNotifications: [
          {
            subject: "Wire Declined (Ref: TXN-901)",
            category: "security",
            priority: "high",
            body: "Your wire of USD $1,200.00 was declined due to insufficient balance.",
            createdAt: asOf,
          },
        ],
        cards: [
          {
            label: "Primary Virtual Card",
            cardKind: "virtual",
            last4: "4419",
            network: "Visa",
            status: "active",
            dailyLimit: "5000",
            onlinePayments: true,
            internationalSpend: false,
            fraudProtection: true,
          },
        ],
        beneficiaries: [
          {
            name: "Daniel Mercer",
            type: "individual",
            bankName: "JPMorgan Chase Bank, N.A.",
            country: "United States",
            currency: "USD",
            status: "approved",
          },
        ],
        accountRequests: [],
        institutionalTransfers: [],
        feeSummary: {
          accounts: [],
          totalUnpaid: "381.00",
          totalOverdraft: "0.00",
          totalOwed: "381.00",
        },
        fundsAccessStatus: {
          locked: false,
          requiresPayment: false,
          paymentRecorded: false,
          totalOwed: "381.00",
          paymentAccountId: null,
          paymentAccountName: null,
          debtRestrictionConfirmed: false,
        },
      },
      asOf,
    );

    assert.equal(snapshot.currentUiRoute, "/investments");
    assert.equal(snapshot.accounts.length, 1);
    assert.equal(snapshot.accounts[0].label, "Core Equity Custody");
    assert.equal(snapshot.holdings.length, 1);
    assert.equal(snapshot.holdings[0].fixedTerm?.termShort, "2Y");
    assert.equal(snapshot.holdings[0].fixedTerm?.maturityDate, "2028-12-13");
    assert.equal(snapshot.holdings[0].fixedTerm?.remainingCountdown, "2Y");
    assert.equal(snapshot.holdings[0].fixedTerm?.isLockedForSelling, true);
    assert.equal(snapshot.holdings[0].fixedTerm?.compactBadgeDisplay, "2Y · 2028-12-13 (2Y)");
    assert.equal(snapshot.holdings[0].fixedTerm?.earlyReleaseStatus, "requested");
    assert.doesNotMatch(snapshot.holdings[0].fixedTerm?.earlyReleaseReason || "", /\badmin(?:istrator)?\b/i);
    assert.equal(snapshot.portalPolicy.featureAccess.requestEarlyFixedTermExit, true);
    assert.doesNotMatch(snapshot.holdings[0].fixedTerm?.note || "", /\badmin(?:istrator)?\b/i);
    assert.doesNotMatch(snapshot.activeClientNotice?.title || "", /\badmin(?:istrator)?\b/i);
    assert.doesNotMatch(snapshot.activeClientNotice?.message || "", /\badmin(?:istrator)?\b/i);
    assert.ok(snapshot.availableFixedTermProducts.length >= 5);
    assert.equal(snapshot.cards.length, 1);
    assert.equal(snapshot.activeNotifications.length, 1);
    assert.equal(snapshot.feeSummary?.hasAnyBalanceOwed, true);

    // Respects forceHideBalances and disabled tabs
    const hiddenSnapshot = buildClientUiSnapshot(
      {
        user: baseUser,
        platform: { ...DEFAULT_PLATFORM_SETTINGS },
        features: {
          ...DEFAULT_CLIENT_FEATURE_FLAGS,
          forceHideBalances: true,
          canAccessCards: false,
          canViewTransactions: false,
        },
        kycStatus: "verified",
        currentRoute: "/dashboard",
        visibleAccounts: [
          {
            id: 10,
            userId: 77,
            accountNumber: "482910573412",
            accountType: "Brokerage Account",
            balance: "125000.00",
            currency: "USD",
            isHiddenFromClient: false,
          } as any,
        ],
        holdings: [],
        fixedTermProducts: [],
        recentTransactions: [
          { id: 1, fromAccountId: 10, toAccountId: null, amount: "100.00", description: "Secret", transactionType: "wire", status: "completed", createdAt: asOf } as any,
        ],
        activeNotifications: [],
        cards: [
          { label: "Hidden Card", cardKind: "virtual", last4: "9999", network: "Visa", status: "active", dailyLimit: "5000", onlinePayments: true, internationalSpend: true, fraudProtection: true },
        ],
        beneficiaries: [],
        accountRequests: [],
        institutionalTransfers: [],
        feeSummary: null,
        fundsAccessStatus: null,
      },
      asOf,
    );
    assert.equal(hiddenSnapshot.accounts[0].balance, "[Hidden by profile privacy setting]");
    assert.deepEqual(hiddenSnapshot.cards, []);
    assert.deepEqual(hiddenSnapshot.recentTransactions, []);
  });
});



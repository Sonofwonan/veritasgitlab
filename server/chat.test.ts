import assert from "node:assert/strict";
import { describe, it } from "node:test";
import express from "express";
import type { Pool } from "pg";
import { DEFAULT_CLIENT_FEATURE_FLAGS } from "@shared/client-controls";
import { isRoutePermittedForClient, sanitizeSuggestedRoutes } from "./chat-ai";
import { registerChatRoutes } from "./chat";
import { hasDatabaseConfig } from "./db";
import {
  ADMIN_UPDATE_TEMPLATE_KEYS,
  dispatchNotificationToClient,
  registerNotificationRoutes,
  sanitizeClientStaffName,
} from "./notifications";
import { upsertClientActiveSession, markSessionRevoked } from "./security/store";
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
});

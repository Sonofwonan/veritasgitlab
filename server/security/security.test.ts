import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import express from "express";
import session from "express-session";
import passport from "passport";
import type { Pool } from "pg";
import { generate } from "otplib";
import { SecurityError, hashPassword } from "./crypto";
import {
  getClientExtraVerificationConfig,
  getSecurity,
  rateLimit,
  registerMemorySecurityUserAdapter,
  resetMemorySecurityState,
  updateClientExtraVerificationConfig,
  verifyAndClearExtraVerification,
} from "./store";
import { registerSecurityRoutes } from "./routes";
import { securityPaths } from "@shared/security";
import { setupAdminAuth } from "../admin-auth";

const PREVIOUS_MFA_KEY = process.env.MFA_ENCRYPTION_KEY;
const TEST_MFA_KEY = randomBytes(32).toString("base64");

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

class CookieJar {
  private cookies = new Map<string, string>();

  updateFrom(res: Response) {
    const rawList =
      typeof (res.headers as any).getSetCookie === "function"
        ? ((res.headers as any).getSetCookie() as string[])
        : res.headers.get("set-cookie")
          ? [res.headers.get("set-cookie") as string]
          : [];
    for (const raw of rawList) {
      const pair = raw.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) {
        this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  }

  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

describe("Security, Rate Limiting & 2FA Lifecycle", () => {
  beforeEach(() => {
    process.env.MFA_ENCRYPTION_KEY = TEST_MFA_KEY;
    resetMemorySecurityState();
    registerMemorySecurityUserAdapter(null);
  });

  after(() => {
    resetMemorySecurityState();
    registerMemorySecurityUserAdapter(null);
    if (PREVIOUS_MFA_KEY === undefined) {
      delete process.env.MFA_ENCRYPTION_KEY;
    } else {
      process.env.MFA_ENCRYPTION_KEY = PREVIOUS_MFA_KEY;
    }
  });

  it("enforces in-memory rate limits and rejects excess attempts with HTTP 429", async () => {
    const bucket = `test-bucket-${Date.now()}`;
    for (let i = 0; i < 10; i++) {
      await rateLimit(bucket, 10);
    }
    await assert.rejects(
      () => rateLimit(bucket, 10),
      (err: unknown) => err instanceof SecurityError && err.status === 429,
    );
  });

  it("rate-limits /api/admin/verify and /api/admin/auth/bootstrap after repeated attempts", async () => {
    const app = express();
    app.use(express.json());
    await setupAdminAuth(app, {} as Pool);

    await withServer(app, async (base) => {
      // Trigger admin login rate limit (10 attempts per user bucket)
      for (let i = 0; i < 10; i++) {
        const res = await fetch(`${base}/api/admin/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.55" },
          body: JSON.stringify({ username: "ratelimit_admin", password: "WrongPassword123!" }),
        });
        assert.notEqual(res.status, 429);
      }

      const lockedRes = await fetch(`${base}/api/admin/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.55" },
        body: JSON.stringify({ username: "ratelimit_admin", password: "WrongPassword123!" }),
      });
      assert.equal(lockedRes.status, 429);
    });
  });

  it("completes full TOTP 2FA setup, skew diagnostics, extra-verification step-up, and disable lifecycle", async () => {
    const userId = 8101;
    const passwordPlain = "VeritasVault!2026Strong";
    const passwordHash = await hashPassword(passwordPlain);
    const userStore = new Map<number, any>([
      [
        userId,
        {
          id: userId,
          username: "totp_client",
          name: "Arthur Pendelton",
          email: "arthur@veritas-test.example",
          clientRef: "VW-8101",
          password: passwordHash,
          twoFactorEnabled: false,
          accountFrozen: false,
          loginRestricted: false,
        },
      ],
    ]);

    registerMemorySecurityUserAdapter({
      getUser: (id) => userStore.get(id),
      updateUser: (id, patch) => {
        const existing = userStore.get(id);
        if (existing) userStore.set(id, { ...existing, ...patch });
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      session({
        secret: randomBytes(24).toString("hex"),
        resave: false,
        saveUninitialized: false,
      }),
    );
    app.use(passport.initialize());
    app.use(passport.session());
    passport.serializeUser((user: any, done) => done(null, user.id));
    passport.deserializeUser((id: number, done) => done(null, userStore.get(id) ?? false));

    app.post("/test/login", (req, res, next) => {
      const u = userStore.get(userId);
      req.logIn(u, (err) => {
        if (err) return next(err);
        req.session.authVersion = 0;
        req.session.mfaVerified = false;
        req.session.save((saveErr) => (saveErr ? next(saveErr) : res.json({ ok: true })));
      });
    });

    registerSecurityRoutes(app);

    await withServer(app, async (base) => {
      const jar = new CookieJar();
      const post = (path: string, body: unknown, extraHeaders: Record<string, string> = {}) =>
        fetch(`${base}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: base,
            ...(jar.header() ? { Cookie: jar.header() } : {}),
            ...extraHeaders,
          },
          body: JSON.stringify(body),
        }).then((res) => {
          jar.updateFrom(res);
          return res;
        });

      const get = (path: string) =>
        fetch(`${base}${path}`, {
          headers: jar.header() ? { Cookie: jar.header() } : {},
        });

      const loginRes = await post("/test/login", {});
      assert.equal(loginRes.status, 200);

      // Reject untrusted origin on security writes
      const badOriginRes = await post(securityPaths.setup, { currentPassword: passwordPlain }, { Origin: "https://evil.example" });
      assert.equal(badOriginRes.status, 403);

      // Reject wrong password on setup
      const wrongPassRes = await post(securityPaths.setup, { currentPassword: "WrongPassword!" });
      assert.equal(wrongPassRes.status, 400);

      // Start setup with correct password
      const setupRes = await post(securityPaths.setup, { currentPassword: passwordPlain });
      assert.equal(setupRes.status, 200);
      const setupData = (await setupRes.json()) as { secret: string; qrCodeDataUrl: string; expiresAt: string };
      assert.ok(setupData.secret.length >= 16);
      assert.ok(setupData.qrCodeDataUrl.startsWith("data:image/png;base64,"));

      // Clock skew diagnostic (+180s ahead of server time)
      const nowEpoch = Math.floor(Date.now() / 1000);
      const skewedCode = await generate({ strategy: "totp", secret: setupData.secret, epoch: nowEpoch + 180 });
      const skewRes = await post(securityPaths.confirm, { code: skewedCode });
      assert.equal(skewRes.status, 400);
      const skewJson = (await skewRes.json()) as { message: string };
      assert.match(skewJson.message, /ahead of server time/i);

      // Confirm enrollment using -30s step (within tolerance, leaves now and +30s free for subsequent tests)
      const enrollCode = await generate({ strategy: "totp", secret: setupData.secret, epoch: nowEpoch - 30 });
      const confirmRes = await post(securityPaths.confirm, { code: enrollCode });
      assert.equal(confirmRes.status, 200);

      const statusRes = await get(securityPaths.status);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as { twoFactorEnabled: boolean };
      assert.equal(statusJson.twoFactorEnabled, true);
      assert.equal(userStore.get(userId).twoFactorEnabled, true);

      // Extra login step-up verification via enrolled authenticator in non-DB memory mode
      await updateClientExtraVerificationConfig(
        userId,
        { required: true, allowAuthenticator: true },
        "Chief Administrator",
      );
      const stepUpCode = await generate({ strategy: "totp", secret: setupData.secret, epoch: nowEpoch });
      await verifyAndClearExtraVerification(userId, "authenticator", stepUpCode, 60);

      const extraConfigAfter = await getClientExtraVerificationConfig(userId);
      assert.equal(extraConfigAfter.required, false);
      assert.equal(extraConfigAfter.lastClearedMethod, "authenticator");

      // Replay of same step-up requirement fails cleanly
      await assert.rejects(
        () => verifyAndClearExtraVerification(userId, "authenticator", stepUpCode, 60),
        (err: unknown) => err instanceof SecurityError && err.status === 400,
      );

      // Disable 2FA using next 30s TOTP step (+30s)
      const disableCode = await generate({ strategy: "totp", secret: setupData.secret, epoch: nowEpoch + 30 });
      const disableRes = await post(securityPaths.disable, {
        currentPassword: passwordPlain,
        code: disableCode,
      });
      assert.equal(disableRes.status, 200);

      const secStateAfterDisable = await getSecurity(userId);
      assert.equal(secStateAfterDisable.mfa_enabled, false);
      assert.equal(userStore.get(userId).twoFactorEnabled, false);
    });
  });
});

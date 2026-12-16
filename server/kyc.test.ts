import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import express from "express";
import type { Pool } from "pg";
import { getMemoryFallbackStores } from "./admin-controls";
import { registerKycRoutes } from "./kyc";
import { getEffectiveKycStatus } from "./kyc";

function createKycTestServer() {
  const { users } = getMemoryFallbackStores();
  users.set(501, {
    id: 501,
    username: "kyc_client_501",
    name: "Clara Vance",
    email: "clara.vance@example.com",
    phoneNumber: "+14155550199",
    clientRef: "VW-501",
    displayCurrency: "USD",
    kycStatus: "unverified",
    accountFrozen: false,
  });

  const app = express();
  app.use(express.json({ limit: "10mb" }));

  const requireAuth: express.RequestHandler = (req, _res, next) => {
    (req as any).user = users.get(501);
    next();
  };
  const requireAdmin: express.RequestHandler = (req, res, next) => {
    if (req.headers["x-admin-test"] !== "ok") {
      return res.status(401).json({ message: "Admin authorization required" });
    }
    (req as any).adminStaff = { id: 1, username: "compliance_lead", displayName: "Compliance Lead" };
    next();
  };

  registerKycRoutes(app, {} as Pool, requireAdmin, requireAuth);
  return { app, users };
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

describe("KYC Compliance Profile, Document Magic-Byte Validation & Admin Review", () => {
  const { users } = getMemoryFallbackStores();

  beforeEach(() => {
    users.delete(501);
  });

  afterEach(() => {
    users.delete(501);
  });

  it("validates document magic bytes, blocks disguised payloads, submits KYC profile, and enforces admin review workflow", async () => {
    const { app } = createKycTestServer();

    await withServer(app, async (base) => {
      // 1. Reject plain text / executable bytes disguised as application/pdf
      const spoofedPdf = Buffer.from("#!/bin/sh\necho malicious", "utf8").toString("base64");
      const spoofedPdfRes = await fetch(`${base}/api/kyc/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentType: "passport",
          fileName: "passport.pdf",
          mimeType: "application/pdf",
          base64Data: spoofedPdf,
        }),
      });
      assert.equal(spoofedPdfRes.status, 400);

      // 2. Reject GIF header disguised as image/png
      const spoofedPng = Buffer.from("GIF89a\x01\x00\x01\x00", "binary").toString("base64");
      const spoofedPngRes = await fetch(`${base}/api/kyc/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentType: "selfie_verification",
          fileName: "selfie.png",
          mimeType: "image/png",
          base64Data: spoofedPng,
        }),
      });
      assert.equal(spoofedPngRes.status, 400);

      // 3. Reject documents larger than 5 MB
      const oversizedPayload = Buffer.concat([
        Buffer.from("%PDF-1.4\n"),
        Buffer.alloc(5 * 1024 * 1024 + 64, 0x41),
      ]).toString("base64");
      const oversizedRes = await fetch(`${base}/api/kyc/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentType: "proof_of_address",
          fileName: "huge-statement.pdf",
          mimeType: "application/pdf",
          base64Data: oversizedPayload,
        }),
      });
      assert.equal(oversizedRes.status, 400);

      // 4. Upload valid PNG with data URL prefix and verify SHA-256 + hardened download headers
      const validPngBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      ]);
      const expectedDigest = createHash("sha256").update(validPngBytes).digest("hex");

      const validUploadRes = await fetch(`${base}/api/kyc/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentType: "passport",
          fileName: "clara passport scan.png",
          mimeType: "image/png",
          base64Data: `data:image/png;base64,${validPngBytes.toString("base64")}`,
          issuingCountry: "United Kingdom",
        }),
      });
      assert.equal(validUploadRes.status, 201);
      const uploadedJson = (await validUploadRes.json()) as { ok: boolean; document: any };
      assert.equal(uploadedJson.document.sha256Digest, expectedDigest);
      assert.equal(uploadedJson.document.fileSizeBytes, validPngBytes.length);

      const fileRes = await fetch(`${base}/api/kyc/documents/${uploadedJson.document.id}/file`);
      assert.equal(fileRes.status, 200);
      assert.equal(fileRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(fileRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");

      // 5. Submit KYC profile -> pending_review
      const submitProfRes = await fetch(`${base}/api/kyc/profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legalFullName: "Clara Victoria Vance",
          dateOfBirth: "1986-04-12",
          nationality: "British",
          taxResidencyCountry: "United Kingdom",
          idDocumentType: "passport",
          idNumberLast4: "4829",
          occupation: "Managing Partner",
          sourceOfWealth: "Corporate equity distribution and advisory income",
          expectedAnnualVolume: "$1,000,000 - $5,000,000",
          isPep: false,
          submitForReview: true,
          attested: true,
        }),
      });
      assert.equal(submitProfRes.status, 200);
      const profBody = (await submitProfRes.json()) as { ok: boolean; profile: any };
      assert.equal(profBody.profile.status, "pending_review");

      // 6. Admin approves document; approved doc cannot be deleted by client
      const docReviewRes = await fetch(`${base}/api/admin/kyc/documents/${uploadedJson.document.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({ reviewStatus: "approved" }),
      });
      assert.equal(docReviewRes.status, 200);

      const deleteApprovedRes = await fetch(`${base}/api/kyc/documents/${uploadedJson.document.id}`, {
        method: "DELETE",
      });
      assert.equal(deleteApprovedRes.status, 403);

      // 7. Admin completes full KYC review with internal reviewerNotes and verifies client omission
      const reviewRes = await fetch(`${base}/api/admin/users/501/kyc/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-test": "ok" },
        body: JSON.stringify({
          status: "verified",
          riskTier: "low",
          idVerified: true,
          addressVerified: true,
          sourceOfWealthVerified: true,
          pepSanctionsCleared: true,
          reviewerNotes: "Internal compliance memo: World-Check clean.",
          clientMessage: "Identity verification approved for full custody access.",
          notifyClient: false,
        }),
      });
      assert.equal(reviewRes.status, 200);
      const reviewJson = (await reviewRes.json()) as { ok: boolean; profile: any };
      assert.equal(reviewJson.profile.status, "verified");
      assert.ok(reviewJson.profile.expiresAt);
      assert.equal(await getEffectiveKycStatus({} as Pool, 501), "verified");

      // Client view omits internal reviewerNotes
      const clientBundleRes = await fetch(`${base}/api/kyc`);
      assert.equal(clientBundleRes.status, 200);
      const clientBundle = (await clientBundleRes.json()) as { profile: any; documents: any[] };
      assert.equal(clientBundle.profile.status, "verified");
      assert.equal(clientBundle.profile.reviewerNotes, null);

      // Admin queue exposes counts and internal notes
      const queueRes = await fetch(`${base}/api/admin/kyc`, {
        headers: { "x-admin-test": "ok" },
      });
      assert.equal(queueRes.status, 200);
      const queue = (await queueRes.json()) as any[];
      const claraRow = queue.find((item) => item.userId === 501);
      assert.ok(claraRow);
      assert.equal(claraRow.documentCount, 1);
      assert.equal(claraRow.approvedDocumentCount, 1);
      assert.equal(claraRow.reviewerNotes, "Internal compliance memo: World-Check clean.");
    });
  });
});

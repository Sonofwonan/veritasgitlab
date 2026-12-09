import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { eq } from "drizzle-orm";
import type { Pool } from "pg";
import {
  ALLOWED_CLIENT_HELP_ROUTES,
  ALLOWED_PUBLIC_HELP_ROUTES,
  GUEST_SUPPORT_TOPIC_LABELS,
  type ChatMessageRecord,
  type ChatSuggestedAction,
  type GuestChatMessageRecord,
  type GuestSupportTopic,
} from "@shared/chat";
import { DEFAULT_CLIENT_FEATURE_FLAGS, type ClientFeatureFlags } from "@shared/client-controls";
import { accounts, type User } from "@shared/schema";
import { getEffectiveClientControls } from "./admin-controls";
import { db, hasDatabaseConfig } from "./db";
import { getEffectiveKycStatus } from "./kyc";

const CHAT_AI_MODEL = "gemini-4-hydrogen";

export type ChatAiErrorCode =
  | "AI_KEY_MISSING"
  | "AI_AUTH_ERROR"
  | "AI_QUOTA_EXCEEDED"
  | "AI_MODEL_ERROR"
  | "AI_UNAVAILABLE";

export class ChatAiUnavailableError extends Error {
  readonly code: ChatAiErrorCode;
  constructor(
    message = "Veritas Bot is temporarily unavailable. Connect with Veritas Support below for live help.",
    code: ChatAiErrorCode = "AI_UNAVAILABLE",
  ) {
    super(message);
    this.name = "ChatAiUnavailableError";
    this.code = code;
  }
}

export function isChatAiConfigured(): boolean {
  return Boolean((process.env.GEMINI_API_KEY || "").trim());
}

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new ChatAiUnavailableError(
      "Veritas Bot is currently offline because the server AI key is not configured. Connect with Veritas Support below for live help.",
      "AI_KEY_MISSING",
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  return trimmed;
}

function classifyGeminiError(err: unknown): ChatAiUnavailableError {
  if (err instanceof ChatAiUnavailableError) return err;
  const status = Number((err as any)?.status ?? (err as any)?.code ?? 0);
  const msg = err instanceof Error ? err.message : String(err || "");
  if (status === 400 && /API_KEY|API key|INVALID_ARGUMENT/i.test(msg)) {
    return new ChatAiUnavailableError(
      "Veritas Bot could not authenticate with the AI service. Connect with Veritas Support below for live help.",
      "AI_AUTH_ERROR",
    );
  }
  if (status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
    return new ChatAiUnavailableError(
      "Veritas Bot could not authenticate with the AI service. Connect with Veritas Support below for live help.",
      "AI_AUTH_ERROR",
    );
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
    return new ChatAiUnavailableError(
      "Veritas Bot is temporarily busy due to AI rate limits. Try again in a moment or connect with Veritas Support below.",
      "AI_QUOTA_EXCEEDED",
    );
  }
  if (status === 404 || /NOT_FOUND/i.test(msg)) {
    return new ChatAiUnavailableError(
      "Veritas Bot's AI model is temporarily unavailable. Connect with Veritas Support below for live help.",
      "AI_MODEL_ERROR",
    );
  }
  return new ChatAiUnavailableError();
}

export function isRoutePermittedForClient(route: string, features: ClientFeatureFlags): boolean {
  if (!ALLOWED_CLIENT_HELP_ROUTES.includes(route as (typeof ALLOWED_CLIENT_HELP_ROUTES)[number])) {
    return false;
  }
  if (route === "/accounts" && !features.canViewAccounts) return false;
  if (route === "/investments" && !features.canViewInvestments) return false;
  if (route === "/cards" && !features.canAccessCards) return false;
  if (route === "/transactions" && !features.canViewTransactions) return false;
  if (
    route.startsWith("/transfers") &&
    !features.canTransferInternal &&
    !features.canWireExternal &&
    !features.canInstitutionalTransfer
  ) {
    return false;
  }
  if (route === "/settings?tab=kyc" && !features.canViewKycTab) return false;
  if (route === "/settings?tab=notifications" && !features.canViewInboxTab && !features.canEditPreferences) {
    return false;
  }
  if (route === "/settings?tab=preferences" && !features.canEditPreferences) return false;
  if (route === "/settings?tab=support" && !features.canViewSupportTab) return false;
  return true;
}

export function sanitizeSuggestedRoutes(
  rawRoutes: unknown,
  features: ClientFeatureFlags,
): ChatSuggestedAction[] {
  if (!Array.isArray(rawRoutes)) return [];
  const seen = new Set<string>();
  const out: ChatSuggestedAction[] = [];
  for (const item of rawRoutes) {
    if (!item || typeof item !== "object") continue;
    const label = typeof (item as any).label === "string" ? (item as any).label.trim() : "";
    const route = typeof (item as any).route === "string" ? (item as any).route.trim() : "";
    if (!label || !route) continue;
    if (!route.startsWith("/") || route.startsWith("//")) continue;
    if (!isRoutePermittedForClient(route, features)) continue;
    if (seen.has(route)) continue;
    seen.add(route);
    out.push({ label: label.slice(0, 48), route });
    if (out.length >= 3) break;
  }
  return out;
}

async function buildClientPlatformContext(pool: Pool, user: User) {
  const [controls, kycStatus] = await Promise.all([
    getEffectiveClientControls(pool, user.id).catch(() => ({
      effective: { ...DEFAULT_CLIENT_FEATURE_FLAGS },
    })),
    getEffectiveKycStatus(pool, user.id).catch(() => "unverified"),
  ]);
  const features = controls.effective;

  let accountSummary: Array<{ type: string; name: string | null }> = [];
  if (hasDatabaseConfig) {
    try {
      const rows = await db
        .select({
          accountType: accounts.accountType,
          displayName: accounts.displayName,
          isHiddenFromClient: accounts.isHiddenFromClient,
        })
        .from(accounts)
        .where(eq(accounts.userId, user.id));
      accountSummary = rows
        .filter((a) => !a.isHiddenFromClient)
        .map((a) => ({ type: a.accountType, name: a.displayName ?? null }));
    } catch {
      accountSummary = [];
    }
  }

  const permittedRoutes = ALLOWED_CLIENT_HELP_ROUTES.filter((r) => isRoutePermittedForClient(r, features));

  return {
    features,
    snapshot: {
      clientFirstName: (user.name || "Client").trim().split(/\s+/)[0] || "Client",
      reportingCurrency: user.displayCurrency || "CAD",
      kycStatus: kycStatus || "unverified",
      initialDepositStatus: user.initialDepositStatus || "completed",
      accountOnHold: Boolean(user.accountFrozen),
      twoFactorEnabled: Boolean(user.twoFactorEnabled),
      visibleAccountsCount: accountSummary.length,
      accountTypes: accountSummary.map((a) => (a.name ? `${a.name} (${a.type})` : a.type)),
      permittedRoutes,
      featureAccess: {
        accounts: features.canViewAccounts,
        investments: features.canViewInvestments,
        internalTransfers: features.canTransferInternal,
        wireTransfers: features.canWireExternal,
        institutionalTransfers: features.canInstitutionalTransfer,
        cards: features.canAccessCards,
        transactions: features.canViewTransactions,
        kycSettings: features.canViewKycTab,
        notificationsInbox: features.canViewInboxTab,
        preferences: features.canEditPreferences,
        contactEditing: features.canEditContactDetails,
      },
    },
  };
}

export interface GeneratedChatAiReply {
  reply: string;
  handoffRequested: boolean;
  offerSupport: boolean;
  suggestedRoutes: ChatSuggestedAction[];
}

function extractJsonObject(raw: string): string | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return raw.slice(start, end + 1);
  }
  return null;
}

function parseStructuredAiResponse(rawText: string): {
  reply: string;
  handoffRequested: boolean;
  offerSupport: boolean;
  suggestedRoutes: unknown[];
} | null {
  const cleaned = stripJsonCodeFences(rawText);
  const candidates = [cleaned];
  const embedded = extractJsonObject(cleaned);
  if (embedded && embedded !== cleaned) {
    candidates.push(embedded);
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const replyText = typeof parsed?.reply === "string" ? parsed.reply.trim() : "";
      if (replyText) {
        return {
          reply: replyText,
          handoffRequested: Boolean(parsed?.handoffRequested),
          offerSupport: Boolean(parsed?.offerSupport || parsed?.handoffRequested),
          suggestedRoutes: Array.isArray(parsed?.suggestedRoutes) ? parsed.suggestedRoutes : [],
        };
      }
    } catch {
      // Try next candidate
    }
  }

  // Fallback if model returned plain conversational text instead of JSON
  if (!cleaned.startsWith("{") && !cleaned.startsWith("[") && cleaned.length >= 2) {
    return {
      reply: cleaned,
      handoffRequested: false,
      offerSupport: false,
      suggestedRoutes: [],
    };
  }

  return null;
}

function isRetryableGeminiError(err: unknown): boolean {
  const status = Number((err as any)?.status ?? (err as any)?.code ?? 0);
  const msg = err instanceof Error ? err.message : String(err || "");
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return false;
  }
  if (status === 429 || (status >= 500 && status < 600)) {
    return true;
  }
  return (
    status === 0 ||
    /timeout|timed out|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network|Empty response|Invalid JSON/i.test(msg)
  );
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function generateClientChatAiReply(input: {
  pool: Pool;
  user: User;
  userMessage: string;
  history: ChatMessageRecord[];
}): Promise<GeneratedChatAiReply> {
  const ai = getAiClient();
  const { features, snapshot } = await buildClientPlatformContext(input.pool, input.user);

  const systemInstruction = [
    "You are Veritas Bot, the friendly, easygoing in-portal assistant inside the Veritas Wealth client portal.",
    "Your role is to help the authenticated client navigate the platform UI, configure settings, understand onboarding/KYC/deposit steps, check why a feature or transaction shows its current status, and smoothly hand off to human Veritas Support whenever the client asks for Support or needs manual human action.",
    "",
    "STRICT TERMINOLOGY & PRIVACY RULES:",
    "- Always refer to human staff as 'Veritas Support' or 'our Support team'. NEVER use the words 'admin' or 'administrator' when speaking to the client.",
    "- Never claim you can directly execute transfers, approve KYC, unlock holds, change passwords, or edit user data yourself; explain the exact page/tab in the portal where the client can do it, or offer to connect them to Veritas Support.",
    "- Never fabricate account balances, account numbers, transaction IDs, or private records not provided in the Client Context.",
    "- Keep your tone warm, conversational, clear, and easygoing (typically 2-5 short sentences or crisp numbered steps) without sounding stiff or robotic.",
    "",
    "VERITAS WEALTH PORTAL MAP (ONLY recommend routes listed in permittedRoutes):",
    "- /dashboard : Portfolio overview, total balance, accounts summary, recent transactions, holdings, Alerts & Inbox button.",
    "- /accounts : View cash/custody/trust accounts and submit new account opening requests.",
    "- /investments : Equities, ETFs, cash positions, live market watch (requires KYC verified + initial deposit completed if onboarding).",
    "- /transfers : Internal transfers between own accounts, Domestic & International SWIFT wires, Saved Beneficiaries, and Institutional Transfers.",
    "- /transfers?tab=deposit : Initial Deposit submission / status page for accounts completing onboarding activation.",
    "- /cards : Manage physical, virtual, and one-time cards (lock/unlock, fraud protection, online/international toggles, issue cards).",
    "- /transactions : Full Transaction History with search, account filter, and statuses ('pending' while undergoing compliance/second-stage review, 'completed', 'failed').",
    "- /settings?tab=contact : Update email, telephone, residential and mailing addresses (requires current password and 2FA code if enabled).",
    "- /settings?tab=kyc : KYC Verification — upload/submit identity documents and compliance profile (Step 1 of onboarding).",
    "- /settings?tab=security : Security & Sessions — change password, set up/manage 2FA authenticator app, view/revoke active sign-in sessions.",
    "- /settings?tab=chat : Full-screen Live Chat with Veritas Bot & Veritas Support.",
    "- /settings?tab=notifications : Alerts & Inbox — view portal notices (which auto-clear once read/opened) and manage security/transfer alert toggles and paperless vs mailed statement delivery.",
    "- /settings?tab=preferences : Portal & Display — Light/Dark/System theme, display text size, automatic session timeout, and reporting currency summary.",
    "- /settings?tab=support : Support desk contact details and inquiry categories.",
    "",
    "ESCALATION RULE:",
    "- Set handoffRequested=true ONLY if the client explicitly asks to speak with a human, Support team, specialist, representative, or asks you to connect/transfer them to Support.",
    "- Set offerSupport=true if human Veritas Support review would help (e.g., frozen account on hold, pending wire/KYC review updates, legal name change, reporting currency change, or complex billing/dispute).",
    "- Provide 0 to 3 suggestedRoutes strictly from snapshot.permittedRoutes with short button labels (e.g. 'Security & Sessions', 'KYC Verification', 'Alerts & Inbox').",
    "",
    `LIVE CLIENT CONTEXT: ${JSON.stringify(snapshot)}`,
  ].join("\n");

  const recentHistory = input.history
    .slice(-10)
    .map((m) => {
      const speaker =
        m.senderRole === "client"
          ? "Client"
          : m.senderRole === "admin"
            ? "Veritas Support"
            : "Veritas Bot";
      return `${speaker}: ${m.body}`;
    })
    .join("\n");

  const prompt = recentHistory
    ? `Recent conversation:\n${recentHistory}\n\nLatest client message:\n${input.userMessage}`
    : `Latest client message:\n${input.userMessage}`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      reply: {
        type: Type.STRING,
        description: "Clear, helpful response for the client in private-banking tone without mentioning 'admin'.",
      },
      handoffRequested: {
        type: Type.BOOLEAN,
        description: "True only when the client asked to be connected to human Support.",
      },
      offerSupport: {
        type: Type.BOOLEAN,
        description: "True when offering a Connect to Support action would be helpful.",
      },
      suggestedRoutes: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            label: { type: Type.STRING },
            route: { type: Type.STRING },
          },
          required: ["label", "route"],
        },
      },
    },
    required: ["reply", "handoffRequested", "offerSupport", "suggestedRoutes"],
  };

  let lastErr: unknown;
  let structuredParseFailed = false;
  const maxAttempts = 3;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const usePlainTextFallback = structuredParseFailed && attempt === maxAttempts - 1;
      const response = await withTimeout(
        ai.models.generateContent({
          model: CHAT_AI_MODEL,
          contents: prompt,
          config: usePlainTextFallback
            ? {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                systemInstruction: `${systemInstruction}\n\nRespond directly in plain conversational text (no JSON wrapper).`,
              }
            : {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                systemInstruction,
                responseMimeType: "application/json",
                responseSchema,
              },
        }),
        18_000,
        "Gemini generateContent",
      );

      const rawText = (response.text || "").trim();
      if (!rawText) {
        const finishReason = response.candidates?.[0]?.finishReason;
        structuredParseFailed = true;
        throw new Error(`Empty response from Gemini${finishReason ? ` (${finishReason})` : ""}`);
      }

      if (usePlainTextFallback) {
        const parsedFromPlain = parseStructuredAiResponse(rawText);
        return {
          reply: parsedFromPlain ? parsedFromPlain.reply : rawText,
          handoffRequested: parsedFromPlain ? parsedFromPlain.handoffRequested : false,
          offerSupport: parsedFromPlain ? parsedFromPlain.offerSupport : false,
          suggestedRoutes: parsedFromPlain
            ? sanitizeSuggestedRoutes(parsedFromPlain.suggestedRoutes, features)
            : [],
        };
      }

      const parsed = parseStructuredAiResponse(rawText);
      if (!parsed) {
        structuredParseFailed = true;
        throw new Error("Invalid JSON response from Gemini");
      }

      return {
        reply: parsed.reply,
        handoffRequested: parsed.handoffRequested,
        offerSupport: Boolean(parsed.offerSupport || parsed.handoffRequested),
        suggestedRoutes: sanitizeSuggestedRoutes(parsed.suggestedRoutes, features),
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err || "");
      console.warn(`[chat-ai] Attempt ${attempt + 1}/${maxAttempts} failed:`, msg);
      if (attempt < maxAttempts - 1 && isRetryableGeminiError(err)) {
        const backoffMs = 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      break;
    }
  }

  console.error("[chat-ai] Gemini generation failed:", lastErr instanceof Error ? lastErr.message : lastErr);
  throw classifyGeminiError(lastErr);
}

export function sanitizePublicSuggestedRoutes(rawRoutes: unknown): ChatSuggestedAction[] {
  if (!Array.isArray(rawRoutes)) return [];
  const seen = new Set<string>();
  const out: ChatSuggestedAction[] = [];
  for (const item of rawRoutes) {
    if (!item || typeof item !== "object") continue;
    const label = typeof (item as any).label === "string" ? (item as any).label.trim() : "";
    const route = typeof (item as any).route === "string" ? (item as any).route.trim() : "";
    if (!label || !route) continue;
    if (!ALLOWED_PUBLIC_HELP_ROUTES.includes(route as (typeof ALLOWED_PUBLIC_HELP_ROUTES)[number])) continue;
    if (seen.has(route)) continue;
    seen.add(route);
    out.push({ label: label.slice(0, 48), route });
    if (out.length >= 2) break;
  }
  return out;
}

export async function generatePublicSupportAiReply(input: {
  guestName: string;
  topic: GuestSupportTopic;
  userMessage: string;
  history: GuestChatMessageRecord[];
}): Promise<GeneratedChatAiReply> {
  const ai = getAiClient();
  const topicLabel = GUEST_SUPPORT_TOPIC_LABELS[input.topic] || "General Support";
  const firstName = (input.guestName || "Guest").trim().split(/\s+/)[0] || "there";

  const systemInstruction = [
    "You are Veritas Bot, assisting an unauthenticated visitor or client BEFORE login at the Veritas Wealth public portal.",
    "STRICT PRIVACY & SECURITY RULES:",
    "- This visitor is NOT signed in yet. NEVER confirm whether any account, Client Reference, or email exists.",
    "- NEVER quote account balances, KYC state, hold reasons, or reset tokens. NEVER ask for passwords or 2FA secrets in chat.",
    "- Always refer to human staff as 'Veritas Support' or 'our Support team' — NEVER use the words 'admin' or 'administrator'.",
    "- Only suggest public portal routes from this allow-list: /auth (Client Sign-In & Onboarding Application), /activate (One-Time Activation & Password Reset page), /company (About Veritas Wealth), / (Home).",
    "",
    "COMMON PRE-LOGIN HELP TOPICS:",
    "- Password Reset: Explain that one-time reset links open on /activate and are issued by Veritas Support after identity confirmation. Invite them to share their name/email in Live Support so our Support team can verify and issue a link.",
    "- Locked Out / Account Hold / Additional Verification: Explain that account holds, login lockouts, or clearance codes require live review by Veritas Support directly in this Support chat.",
    "- 2FA / Login Verification: Explain that authenticator resets or email/SMS code delivery help are handled safely by Veritas Support once verified.",
    "- KYC Verification: Explain that identity verification happens inside /auth → signed-in Settings → KYC Verification, and Veritas Support can assist if they cannot access their login first.",
    "- Onboarding / Activation: Explain that prospective clients can submit an application on /auth ('Open an investment account'), and approved applicants complete setup on /activate.",
    "",
    "ESCALATION RULE:",
    "- Set handoffRequested=true if they ask for a human, ask to reset a password, ask to unlock/unfreeze an account, or need manual verification/KYC review.",
    "- Set offerSupport=true whenever connecting with Veritas Support directly is appropriate (which is most pre-login lockout/reset/KYC requests).",
    `Visitor first name: ${firstName}. Selected topic: ${topicLabel}.`,
  ].join("\n");

  const recentHistory = input.history
    .slice(-10)
    .map((m) => {
      const speaker =
        m.senderRole === "guest"
          ? "Visitor"
          : m.senderRole === "admin"
            ? "Veritas Support"
            : "Veritas Bot";
      return `${speaker}: ${m.body}`;
    })
    .join("\n");

  const prompt = recentHistory
    ? `Recent conversation:\n${recentHistory}\n\nLatest visitor message:\n${input.userMessage}`
    : `Latest visitor message:\n${input.userMessage}`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      reply: { type: Type.STRING },
      handoffRequested: { type: Type.BOOLEAN },
      offerSupport: { type: Type.BOOLEAN },
      suggestedRoutes: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            label: { type: Type.STRING },
            route: { type: Type.STRING },
          },
          required: ["label", "route"],
        },
      },
    },
    required: ["reply", "handoffRequested", "offerSupport", "suggestedRoutes"],
  };

  let lastErr: unknown;
  let structuredParseFailed = false;
  const maxAttempts = 2;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const usePlainTextFallback = structuredParseFailed && attempt === maxAttempts - 1;
      const response = await withTimeout(
        ai.models.generateContent({
          model: CHAT_AI_MODEL,
          contents: prompt,
          config: usePlainTextFallback
            ? {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                systemInstruction: `${systemInstruction}\n\nRespond directly in plain conversational text (no JSON wrapper).`,
              }
            : {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                systemInstruction,
                responseMimeType: "application/json",
                responseSchema,
              },
        }),
        18_000,
        "Gemini public generateContent",
      );

      const rawText = (response.text || "").trim();
      if (!rawText) {
        structuredParseFailed = true;
        throw new Error("Empty response from Gemini");
      }

      const parsed = parseStructuredAiResponse(rawText);
      if (!parsed && !usePlainTextFallback) {
        structuredParseFailed = true;
        throw new Error("Invalid JSON response from Gemini");
      }
      if (!parsed) {
        return {
          reply: rawText,
          handoffRequested: false,
          offerSupport: true,
          suggestedRoutes: [],
        };
      }
      return {
        reply: parsed.reply,
        handoffRequested: parsed.handoffRequested,
        offerSupport: Boolean(parsed.offerSupport || parsed.handoffRequested),
        suggestedRoutes: sanitizePublicSuggestedRoutes(parsed.suggestedRoutes),
      };
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts - 1 && isRetryableGeminiError(err)) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      break;
    }
  }

  throw classifyGeminiError(lastErr);
}

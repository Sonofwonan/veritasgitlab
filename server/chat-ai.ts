import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { desc, eq, inArray, or } from "drizzle-orm";
import type { Pool } from "pg";
import { accountLabel, maskAccountNumber } from "@shared/account-display";
import { accountCurrency, formatBalance, transactionDescription, type BalanceCurrency } from "@shared/balance-currency";
import {
  ALLOWED_CLIENT_HELP_ROUTES,
  ALLOWED_PUBLIC_HELP_ROUTES,
  GUEST_SUPPORT_TOPIC_LABELS,
  type ChatMessageRecord,
  type ChatSuggestedAction,
  type GuestChatMessageRecord,
  type GuestSupportTopic,
} from "@shared/chat";
import {
  DEFAULT_CLIENT_FEATURE_FLAGS,
  DEFAULT_PLATFORM_SETTINGS,
  resolveEffectiveLiveValuation,
  type ClientFeatureFlags,
  type ClientNotice,
  type PlatformSettings,
} from "@shared/client-controls";
import {
  MIN_FIXED_TERM_MONTHS,
  formatCompactRemainingCountdown,
  formatCompactTermShort,
  type FixedTermPosition,
  type FixedTermProduct,
} from "@shared/fixed-terms";
import type { FundsAccess } from "@shared/funds-access";
import type { ClientFeeSummary } from "@shared/fees";
import {
  accountOpeningRequests,
  accounts,
  clientCards,
  institutionalTransfers,
  investments,
  payees,
  transactions,
  type Account,
  type Investment,
  type Transaction,
  type User,
} from "@shared/schema";
import { getEffectiveClientControls } from "./admin-controls";
import { db, hasDatabaseConfig } from "./db";
import { FeeService } from "./fees/service";
import { listClientFixedTermPositions, listFixedTermProducts } from "./fixed-terms";
import { fundsAccess } from "./funds-access";
import { getEffectiveKycStatus } from "./kyc";
import { isInvestmentFixedTermLocked } from "./storage";

const CHAT_AI_MODEL = "gemini-4-hydrogen";

const SUPPRESSED_NOTIFICATION_TEMPLATE_KEYS = [
  "2fa_expiration_extended",
  "kyc_verified",
  "kyc_action_required",
  "kyc_rejected",
  "kyc_expiring_soon",
];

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

export function sanitizeTextForClientBot(raw: string | null | undefined, maxLen = 280): string {
  if (typeof raw !== "string") return "";
  const normalized = raw
    .replace(/\badministrators?\b/gi, "Veritas Support")
    .replace(/\badmins?\b/gi, "Veritas Support")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized;
}

export function normalizeClientCurrentRoute(rawRoute?: string | null): string | null {
  if (typeof rawRoute !== "string") return null;
  const trimmed = rawRoute.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (trimmed === "/admin" || trimmed.startsWith("/admin/")) return null;
  if (!/^\/[a-zA-Z0-9/_?=&%-]{0,160}$/.test(trimmed)) return null;
  return trimmed;
}

function toIsoDateOnly(dt: string | Date | null | undefined): string | null {
  if (!dt) return null;
  const d = new Date(dt);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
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

export interface ClientSnapshotInput {
  user: User;
  platform: PlatformSettings;
  features: ClientFeatureFlags;
  notice?: ClientNotice | null;
  kycStatus: string;
  currentRoute?: string | null;
  visibleAccounts: Account[];
  holdings: Investment[];
  fixedTermProducts: FixedTermProduct[];
  fixedTermPositions?: FixedTermPosition[];
  recentTransactions: Transaction[];
  activeNotifications: Array<{
    subject: string;
    category: string;
    priority: string;
    body: string;
    createdAt: string | Date | null;
  }>;
  cards: Array<{
    label: string;
    cardKind: string;
    last4: string;
    network: string;
    status: string;
    dailyLimit: string | number;
    onlinePayments: boolean;
    internationalSpend: boolean;
    fraudProtection: boolean;
  }>;
  beneficiaries: Array<{
    name: string;
    type: string;
    bankName: string | null;
    country: string | null;
    currency: string | null;
    status: string;
  }>;
  accountRequests: Array<{
    accountType: string;
    requestedDisplayName: string | null;
    status: string;
    adminNotes: string | null;
    createdAt: string | Date | null;
  }>;
  institutionalTransfers: Array<{
    institutionName: string;
    transferType: string;
    transferScope: string;
    status: string;
    estimatedCompletionDate: string | Date | null;
    adminNotes: string | null;
  }>;
  feeSummary: ClientFeeSummary | null;
  fundsAccessStatus: FundsAccess | null;
}

export function buildClientUiSnapshot(input: ClientSnapshotInput, asOfDate: Date = new Date()) {
  const { user, platform, features, notice } = input;
  const reportingCurr = (user.displayCurrency || "CAD") as BalanceCurrency;
  const hideBalances = Boolean(features.forceHideBalances);
  const maskedValue = "[Hidden by profile privacy setting]";
  const permittedRoutes = ALLOWED_CLIENT_HELP_ROUTES.filter((r) => isRoutePermittedForClient(r, features));
  const currentUiRoute = normalizeClientCurrentRoute(input.currentRoute);

  const visibleAccounts = input.visibleAccounts.filter((a) => !(a as any).isHiddenFromClient);
  const accountById = new Map<number, Account>(visibleAccounts.map((a) => [a.id, a]));

  const formattedAccounts = features.canViewAccounts
    ? visibleAccounts.map((acc) => {
        const curr = accountCurrency(acc, user);
        const rawBal = Number(acc.balance ?? 0);
        return {
          id: acc.id,
          label: accountLabel(acc),
          accountType: acc.accountType,
          maskedNumber: maskAccountNumber(acc.accountNumber),
          currency: curr,
          balance: hideBalances ? maskedValue : formatBalance(acc.balance ?? "0", curr),
          isOverdraftNegative: Number.isFinite(rawBal) && rawBal < 0,
          isFrozen: Boolean((acc as any).isFrozen),
          blockOutgoingTransfers: Boolean((acc as any).blockOutgoingTransfers),
          blockTrading: Boolean((acc as any).blockTrading),
          statusNote: sanitizeTextForClientBot((acc as any).statusNote, 180) || null,
        };
      })
    : [];

  const formattedHoldings = features.canViewInvestments
    ? input.holdings.map((inv) => {
        const acc = accountById.get(inv.accountId);
        const hCurr = accountCurrency(acc, user);
        const sharesNum = Number(inv.shares ?? 0);
        const unitPrice = Number(inv.currentPrice ?? inv.purchasePrice ?? 0);
        const estMarketValue = Number.isFinite(sharesNum) && Number.isFinite(unitPrice) ? sharesNum * unitPrice : 0;
        const hasFixedTerm = Boolean(inv.fixedTermMonths != null || inv.fixedTermMaturityDate != null);
        const countdown = hasFixedTerm
          ? formatCompactRemainingCountdown(inv.fixedTermMaturityDate, asOfDate)
          : null;
        const termShort = inv.fixedTermMonths != null ? formatCompactTermShort(inv.fixedTermMonths) : null;
        const isLockedForSelling = isInvestmentFixedTermLocked(inv, asOfDate);

        return {
          id: inv.id,
          symbol: inv.symbol,
          accountLabel: acc ? accountLabel(acc) : `Account #${inv.accountId}`,
          currency: hCurr,
          shares: Number.isFinite(sharesNum) ? Number(sharesNum.toFixed(6)) : inv.shares,
          purchasePrice: hideBalances ? maskedValue : formatBalance(inv.purchasePrice ?? "0", hCurr),
          currentPrice: hideBalances
            ? maskedValue
            : formatBalance(inv.currentPrice ?? inv.purchasePrice ?? "0", hCurr),
          estimatedValue: hideBalances ? maskedValue : formatBalance(estMarketValue, hCurr),
          hasFixedTerm,
          fixedTerm: hasFixedTerm
            ? {
                label: inv.fixedTermLabel || (termShort ? `${termShort} Fixed-Term Custody` : "Fixed-Term Custody"),
                termShort: termShort ?? "Term",
                termMonths: inv.fixedTermMonths ?? null,
                apyPercent: inv.fixedTermApy ? `${Number(inv.fixedTermApy).toFixed(2)}%` : null,
                startDate: toIsoDateOnly(inv.fixedTermStartDate),
                maturityDate: countdown?.maturityShort ?? toIsoDateOnly(inv.fixedTermMaturityDate),
                remainingCountdown: countdown?.compact ?? "—",
                remainingDays: countdown?.totalDays ?? 0,
                isMatured: countdown?.isMatured ?? false,
                isLockedForSelling,
                statusBadge: isLockedForSelling ? "Locked" : countdown?.isMatured ? "Matured" : "Unlocked",
                compactBadgeDisplay: `${termShort ?? "Term"} · ${countdown?.maturityShort ?? "—"} (${countdown?.compact ?? "—"})`,
                note: sanitizeTextForClientBot(inv.fixedTermAdminNotes, 180) || null,
                earlyReleaseStatus: (inv as any).earlyReleaseStatus ?? "none",
                earlyReleaseReason: sanitizeTextForClientBot((inv as any).earlyReleaseReason, 220) || null,
                earlyReleaseRequestedAt: toIsoDateOnly((inv as any).earlyReleaseRequestedAt),
                earlyReleaseDecisionReason: sanitizeTextForClientBot((inv as any).earlyReleaseDecisionReason, 220) || null,
                earlyWithdrawalAllowed: (inv as any).earlyWithdrawalAllowed !== false,
                earlyPenaltyPercent:
                  (inv as any).earlyPenaltyPercent != null
                    ? `${Number((inv as any).earlyPenaltyPercent).toFixed(2)}%`
                    : `${Number(platform.earlyReleasePolicy?.defaultHoldingPenaltyPercent ?? 2.5).toFixed(2)}%`,
                earlyReleasePenaltyWaived: Boolean((inv as any).earlyReleasePenaltyWaived),
                earlyReleasePenaltyAmount:
                  (inv as any).earlyReleasePenaltyAmount != null
                    ? hideBalances
                      ? maskedValue
                      : formatBalance(
                          String((inv as any).earlyReleasePenaltyAmount),
                          ((inv as any).earlyReleasePenaltyCurrency || hCurr) as BalanceCurrency,
                        )
                    : null,
              }
            : null,
        };
      })
    : [];

  const availableFixedTermProducts = features.canViewInvestments
    ? input.fixedTermProducts
        .filter((p) => p.isActive && p.termMonths >= MIN_FIXED_TERM_MONTHS)
        .slice(0, 12)
        .map((p) => ({
          name: p.name,
          category: p.category,
          termMonths: p.termMonths,
          termShort: formatCompactTermShort(p.termMonths),
          apyPercent: `${Number(p.apyPercent).toFixed(2)}%`,
          currency: p.currency,
          earlyWithdrawalAllowed: p.earlyWithdrawalAllowed,
          summary: sanitizeTextForClientBot(p.summary, 180),
        }))
    : [];

  const formattedTransactions = features.canViewTransactions
    ? input.recentTransactions.slice(0, 12).map((txn) => {
        const fromAcc = txn.fromAccountId != null ? accountById.get(txn.fromAccountId) : undefined;
        const toAcc = txn.toAccountId != null ? accountById.get(txn.toAccountId) : undefined;
        const txnCurr = accountCurrency(fromAcc ?? toAcc, user);
        return {
          id: txn.id,
          type: txn.transactionType || "transfer",
          status: txn.status,
          amount: hideBalances ? maskedValue : formatBalance(txn.amount ?? "0", txnCurr),
          description: sanitizeTextForClientBot(
            transactionDescription(txn.description, reportingCurr, txn.transactionType),
            200,
          ),
          fromAccount: fromAcc ? accountLabel(fromAcc) : null,
          toAccount: toAcc ? accountLabel(toAcc) : null,
          date: toIsoDateOnly(txn.createdAt),
        };
      })
    : [];

  const canSeeNotifications = features.canViewInboxTab || features.canEditPreferences;
  const formattedNotifications = canSeeNotifications
    ? input.activeNotifications.slice(0, 8).map((n) => ({
        subject: sanitizeTextForClientBot(n.subject, 120),
        category: n.category,
        priority: n.priority,
        body: sanitizeTextForClientBot(n.body, 260),
        date: toIsoDateOnly(n.createdAt),
      }))
    : [];

  const formattedCards = features.canAccessCards
    ? input.cards.slice(0, 10).map((c) => ({
        label: c.label,
        cardKind: c.cardKind,
        last4: c.last4,
        network: c.network,
        status: c.status,
        dailyLimit: hideBalances ? maskedValue : formatBalance(c.dailyLimit ?? "0", reportingCurr),
        onlinePayments: c.onlinePayments,
        internationalSpend: c.internationalSpend,
        fraudProtection: c.fraudProtection,
      }))
    : [];

  const formattedBeneficiaries =
    features.canWireExternal || features.canTransferInternal
      ? input.beneficiaries.slice(0, 15).map((b) => ({
          name: b.name,
          type: b.type,
          bankName: b.bankName,
          country: b.country,
          currency: b.currency,
          status: b.status,
        }))
      : [];

  const formattedAccountRequests = features.canViewAccounts
    ? input.accountRequests.slice(0, 6).map((r) => ({
        accountType: r.accountType,
        requestedName: r.requestedDisplayName,
        status: r.status,
        note: sanitizeTextForClientBot(r.adminNotes, 160) || null,
        date: toIsoDateOnly(r.createdAt),
      }))
    : [];

  const formattedInstitutionalTransfers = features.canInstitutionalTransfer
    ? input.institutionalTransfers.slice(0, 6).map((t) => ({
        institutionName: t.institutionName,
        transferType: t.transferType,
        transferScope: t.transferScope,
        status: t.status,
        estimatedCompletionDate: toIsoDateOnly(t.estimatedCompletionDate),
        note: sanitizeTextForClientBot(t.adminNotes, 160) || null,
      }))
    : [];

  const formattedCashFixedTerms =
    features.canViewInvestments && (input.fixedTermPositions?.length ?? 0) > 0
      ? input.fixedTermPositions!.slice(0, 8).map((p) => ({
          productName: p.productName,
          termMonths: p.termMonths,
          termShort: formatCompactTermShort(p.termMonths),
          apyPercent: `${Number(p.apyPercent).toFixed(2)}%`,
          status: p.status,
          maturityDate: toIsoDateOnly(p.maturityDate),
          lockedBySupport: Boolean(p.lockedByAdmin),
          principalAmount: hideBalances
            ? maskedValue
            : formatBalance(p.principalAmount, (p.currency || reportingCurr) as BalanceCurrency),
        }))
      : [];

  return {
    currentUiRoute,
    profile: {
      clientFirstName: (user.name || "Client").trim().split(/\s+/)[0] || "Client",
      clientRef: user.clientRef || null,
      reportingCurrency: reportingCurr,
      kycStatus: input.kycStatus || "unverified",
      initialDepositStatus: user.initialDepositStatus || "completed",
      accountOnHold: Boolean(user.accountFrozen),
      twoFactorEnabled: Boolean(user.twoFactorEnabled),
      forcePasswordChange: Boolean(features.forcePasswordChange),
      require2faEnrollment: Boolean(features.require2faEnrollment),
      theme: user.theme || "system",
    },
    activeClientNotice:
      notice?.enabled && notice?.message
        ? {
            title: sanitizeTextForClientBot(notice.title, 100),
            message: sanitizeTextForClientBot(notice.message, 260),
            severity: notice.severity,
          }
        : null,
    portalPolicy: {
      marketTradingEnabled: Boolean(platform.marketTradingEnabled),
      liveValuationActive: resolveEffectiveLiveValuation(platform, features),
      forceHideBalances: hideBalances,
      autoApproveWires: Boolean(features.autoApproveWires),
      autoApproveBeneficiaries: Boolean(features.autoApproveBeneficiaries),
      autoApproveAccountRequests: Boolean(features.autoApproveAccountRequests),
      earlyReleasePolicy: {
        enabled: platform.earlyReleasePolicy?.enabled ?? true,
        defaultHoldingPenaltyPercent: `${Number(platform.earlyReleasePolicy?.defaultHoldingPenaltyPercent ?? 2.5).toFixed(2)}%`,
        defaultPositionPenaltyPercent: `${Number(platform.earlyReleasePolicy?.defaultPositionPenaltyPercent ?? 2.5).toFixed(2)}%`,
        forfeitAccruedYieldOnEarlyExit: Boolean(platform.earlyReleasePolicy?.forfeitAccruedYieldOnEarlyExit),
        minHoldDaysBeforeRequest: platform.earlyReleasePolicy?.minHoldDaysBeforeRequest ?? 0,
        summary: sanitizeTextForClientBot(platform.earlyReleasePolicy?.clientPolicySummary, 240) || null,
      },
      limits: {
        dailyWireLimit: features.dailyWireLimit,
        maxSingleWireAmount: features.maxSingleWireAmount,
        dailyInternalTransferLimit: features.dailyInternalTransferLimit,
        maxSavedBeneficiaries: features.maxSavedBeneficiaries,
        maxTradeAmount: features.maxTradeAmount,
        maxCardDailyLimit: features.maxCardDailyLimit,
      },
      permittedRoutes,
      featureAccess: {
        accounts: features.canViewAccounts,
        openAccounts: features.canOpenAccounts,
        closeAccounts: features.canCloseOwnAccounts,
        investments: features.canViewInvestments,
        buyInvestments: features.canBuyInvestments,
        sellInvestments: features.canSellInvestments,
        requestEarlyFixedTermExit: features.canRequestEarlyFixedTermExit,
        marketWatch: features.canViewMarketWatch,
        internalTransfers: features.canTransferInternal,
        wireTransfers: features.canWireExternal,
        domesticWires: features.canWireDomestic,
        internationalWires: features.canWireInternational,
        addBeneficiaries: features.canAddBeneficiaries,
        institutionalTransfers: features.canInstitutionalTransfer,
        cards: features.canAccessCards,
        manageCards: features.canManageOwnCards,
        requestCards: features.canRequestNewCards,
        transactions: features.canViewTransactions,
        feeStatements: features.canViewFeeStatements,
        kycSettings: features.canViewKycTab,
        notificationsInbox: features.canViewInboxTab,
        preferences: features.canEditPreferences,
        contactEditing: features.canEditContactDetails,
        securityActivity: features.canViewSecurityActivity,
        changePassword: features.canChangePassword,
      },
    },
    accounts: formattedAccounts,
    holdings: formattedHoldings,
    availableFixedTermProducts,
    fixedTermCashPositions: formattedCashFixedTerms,
    recentTransactions: formattedTransactions,
    activeNotifications: formattedNotifications,
    cards: formattedCards,
    savedBeneficiaries: formattedBeneficiaries,
    accountOpeningRequests: formattedAccountRequests,
    institutionalTransfers: formattedInstitutionalTransfers,
    feeSummary: features.canViewFeeStatements && input.feeSummary
      ? {
          totalUnpaidFees: hideBalances
            ? maskedValue
            : formatBalance(input.feeSummary.totalUnpaid ?? "0.00", reportingCurr),
          totalOverdraft: hideBalances
            ? maskedValue
            : formatBalance(input.feeSummary.totalOverdraft ?? "0.00", reportingCurr),
          totalOwed: hideBalances
            ? maskedValue
            : formatBalance(input.feeSummary.totalOwed ?? "0.00", reportingCurr),
          hasAnyBalanceOwed: Number(input.feeSummary.totalOwed ?? 0) > 0,
        }
      : null,
    fundsAccessStatus: input.fundsAccessStatus
      ? {
          locked: Boolean(input.fundsAccessStatus.locked),
          requiresPayment: Boolean(input.fundsAccessStatus.requiresPayment),
          paymentRecorded: Boolean(input.fundsAccessStatus.paymentRecorded),
          totalOwed: hideBalances
            ? maskedValue
            : formatBalance(input.fundsAccessStatus.totalOwed, reportingCurr),
          paymentAccountName: input.fundsAccessStatus.paymentAccountName || null,
          debtRestrictionConfirmed: Boolean(input.fundsAccessStatus.debtRestrictionConfirmed),
        }
      : null,
  };
}

export async function buildClientPlatformContext(
  pool: Pool,
  user: User,
  currentRoute?: string | null,
) {
  const [controls, kycStatus, accessStatus, feeSummary, fixedProducts, fixedPositions] = await Promise.all([
    getEffectiveClientControls(pool, user.id).catch(() => ({
      platform: { ...DEFAULT_PLATFORM_SETTINGS },
      features: { ...DEFAULT_CLIENT_FEATURE_FLAGS },
      notice: null,
      effective: { ...DEFAULT_CLIENT_FEATURE_FLAGS },
    })),
    getEffectiveKycStatus(pool, user.id).catch(() => "unverified"),
    fundsAccess(pool, user.id).catch(() => null),
    hasDatabaseConfig ? new FeeService(pool).clientSummary(user.id).catch(() => null) : Promise.resolve(null),
    listFixedTermProducts(pool, { includeInactive: false }).catch(() => []),
    listClientFixedTermPositions(pool, user.id).catch(() => []),
  ]);

  const features = controls.effective;
  let visibleAccounts: Account[] = [];
  let holdings: Investment[] = [];
  let recentTransactions: Transaction[] = [];
  let activeNotifications: ClientSnapshotInput["activeNotifications"] = [];
  let cards: ClientSnapshotInput["cards"] = [];
  let beneficiaries: ClientSnapshotInput["beneficiaries"] = [];
  let accountRequests: ClientSnapshotInput["accountRequests"] = [];
  let instTransfers: ClientSnapshotInput["institutionalTransfers"] = [];

  if (hasDatabaseConfig) {
    try {
      const accountRows = await db
        .select()
        .from(accounts)
        .where(eq(accounts.userId, user.id))
        .orderBy(accounts.id);
      visibleAccounts = accountRows.filter((a) => !a.isHiddenFromClient);
    } catch {
      visibleAccounts = [];
    }

    const visibleIds = visibleAccounts.map((a) => a.id);

    const [
      holdingRows,
      txnRows,
      notifRows,
      cardRows,
      payeeRows,
      reqRows,
      instRows,
    ] = await Promise.all([
      visibleIds.length > 0 && features.canViewInvestments
        ? db
            .select()
            .from(investments)
            .where(inArray(investments.accountId, visibleIds))
            .orderBy(desc(investments.id))
            .catch(() => [])
        : Promise.resolve([]),
      visibleIds.length > 0 && features.canViewTransactions
        ? db
            .select()
            .from(transactions)
            .where(
              or(
                inArray(transactions.fromAccountId, visibleIds),
                inArray(transactions.toAccountId, visibleIds),
              ),
            )
            .orderBy(desc(transactions.createdAt), desc(transactions.id))
            .limit(12)
            .catch(() => [])
        : Promise.resolve([]),
      features.canViewInboxTab || features.canEditPreferences
        ? pool
            .query(
              `SELECT subject, category, priority, body, created_at AS "createdAt"
               FROM client_notifications
               WHERE user_id = $1
                 AND 'in_app' = ANY(channels_requested)
                 AND read_at IS NULL
                 AND (template_key IS NULL OR template_key <> ALL($2::text[]))
               ORDER BY created_at DESC, id DESC
               LIMIT 8`,
              [user.id, SUPPRESSED_NOTIFICATION_TEMPLATE_KEYS],
            )
            .then((r) => r.rows as ClientSnapshotInput["activeNotifications"])
            .catch(() => [])
        : Promise.resolve([]),
      features.canAccessCards
        ? db
            .select({
              label: clientCards.label,
              cardKind: clientCards.cardKind,
              last4: clientCards.last4,
              network: clientCards.network,
              status: clientCards.status,
              dailyLimit: clientCards.dailyLimit,
              onlinePayments: clientCards.onlinePayments,
              internationalSpend: clientCards.internationalSpend,
              fraudProtection: clientCards.fraudProtection,
            })
            .from(clientCards)
            .where(eq(clientCards.userId, user.id))
            .orderBy(desc(clientCards.id))
            .limit(10)
            .catch(() => [])
        : Promise.resolve([]),
      db
        .select({
          name: payees.name,
          type: payees.type,
          bankName: payees.bankName,
          country: payees.country,
          currency: payees.currency,
          status: payees.status,
        })
        .from(payees)
        .where(eq(payees.userId, user.id))
        .orderBy(desc(payees.id))
        .limit(15)
        .catch(() => []),
      features.canViewAccounts
        ? db
            .select({
              accountType: accountOpeningRequests.accountType,
              requestedDisplayName: accountOpeningRequests.requestedDisplayName,
              status: accountOpeningRequests.status,
              adminNotes: accountOpeningRequests.adminNotes,
              createdAt: accountOpeningRequests.createdAt,
            })
            .from(accountOpeningRequests)
            .where(eq(accountOpeningRequests.userId, user.id))
            .orderBy(desc(accountOpeningRequests.id))
            .limit(6)
            .catch(() => [])
        : Promise.resolve([]),
      features.canInstitutionalTransfer
        ? db
            .select({
              institutionName: institutionalTransfers.institutionName,
              transferType: institutionalTransfers.transferType,
              transferScope: institutionalTransfers.transferScope,
              status: institutionalTransfers.status,
              estimatedCompletionDate: institutionalTransfers.estimatedCompletionDate,
              adminNotes: institutionalTransfers.adminNotes,
            })
            .from(institutionalTransfers)
            .where(eq(institutionalTransfers.userId, user.id))
            .orderBy(desc(institutionalTransfers.id))
            .limit(6)
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    holdings = holdingRows;
    recentTransactions = txnRows;
    activeNotifications = notifRows;
    cards = cardRows;
    beneficiaries = payeeRows;
    accountRequests = reqRows;
    instTransfers = instRows;
  }

  const snapshot = buildClientUiSnapshot({
    user,
    platform: controls.platform ?? DEFAULT_PLATFORM_SETTINGS,
    features,
    notice: (controls as any).notice ?? null,
    kycStatus: kycStatus || "unverified",
    currentRoute,
    visibleAccounts,
    holdings,
    fixedTermProducts: fixedProducts,
    fixedTermPositions: fixedPositions,
    recentTransactions,
    activeNotifications,
    cards,
    beneficiaries,
    accountRequests,
    institutionalTransfers: instTransfers,
    feeSummary,
    fundsAccessStatus: accessStatus,
  });

  return { features, snapshot };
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
          reply: sanitizeTextForClientBot(replyText, 2400) || replyText,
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
      reply: sanitizeTextForClientBot(cleaned, 2400) || cleaned,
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
  currentRoute?: string | null;
}): Promise<GeneratedChatAiReply> {
  const ai = getAiClient();
  const { features, snapshot } = await buildClientPlatformContext(input.pool, input.user, input.currentRoute);

  const systemInstruction = [
    "You are Veritas Bot, the friendly, knowledgeable private-client assistant inside the Veritas Wealth portal.",
    "You can read the client's LIVE CLIENT CONTEXT (every visible account, investment holding, fixed-term maturity schedule, recent transaction, fee/debt notice, card, beneficiary, institutional transfer, account request, and active page route) to accurately explain ANYTHING shown on their client UI.",
    "",
    "STRICT TERMINOLOGY, ACCURACY & PRIVACY RULES:",
    "- Always refer to staff/operations as 'Veritas Support' or 'our Custody / Support team'. NEVER say 'admin', 'administrator', or internal DB/system names.",
    "- Never claim you can directly execute transfers, approve KYC, unlock holds, attach/modify fixed terms, or edit user data yourself; explain where in the portal the client can act, or offer 'Connect to Support' whenever Veritas Support action is required.",
    "- Ground every explanation of balances, holdings, fixed-term maturity dates/countdowns, fees, cards, notifications, and transactions strictly in LIVE CLIENT CONTEXT. If `forceHideBalances` is true, state that balances are hidden under their privacy setting and do not guess amounts.",
    "- Keep replies warm, clear, accurate, and easy to scan (typically 2–6 concise sentences or crisp numbered points).",
    "",
    "FULL VERITAS WEALTH PLATFORM & RECENT UI UPDATES KNOWLEDGE BASE:",
    "1. TOP BAR & NAVIGATION:",
    "- Top header shows the active page title, the Notification Bell icon (opens /settings?tab=notifications with unread count), and the Profile avatar button (opens /profile).",
    "- Left sidebar (desktop) / slide-out menu (mobile) contains: Dashboard (/dashboard), Accounts (/accounts), Investments (/investments), Transfers (/transfers), Cards (/cards), Transaction history (/transactions), and Settings (/settings).",
    "- Note: There is NO standalone /fixed-terms page, NO Dashboard Alerts & Inbox button, and NO top-bar Move funds button; fixed-term information lives directly inside /investments and notifications live under the top-bar Bell icon.",
    "2. DASHBOARD (/dashboard):",
    "- Shows Portfolio Total Balance (Cash + Investments in reporting currency), Cash & Investments split, visible Accounts summary, Total Owed / Debt & Overdraft summary if any, Quick Actions (Transfer, Invest, Accounts), Recent Activity (tap a row for full modal details), Live Market Benchmarks (S&P 500, Nasdaq, TSX, Gold), and onboarding KYC/Initial Deposit banners if pending.",
    "3. ACCOUNTS (/accounts & /accounts/:id):",
    "- Displays Brokerage, Retirement (Traditional/Roth IRA, 401(k)/403(b), 529), and Trust accounts with masked account numbers, currency overrides, and any account-level locks (Frozen, Outgoing Transfers Locked, Trading Locked, plus status note).",
    "- Clients can submit Account Opening Requests (pending / approved / rejected) or close eligible accounts if enabled.",
    "- Clicking an account opens /accounts/:id showing Service Fee Enrollments, Management Fee Contracts & Valuations, Fee Assessments, and Fee Consent dialogs.",
    "4. INVESTMENTS & FIXED-TERM CUSTODY (/investments):",
    "- Tabs: Stocks, ETFs, and Cash, plus Live Market Watch charts/benchmarks. Valuation reflects live market pricing when `liveValuationActive` is true, or purchase cost otherwise.",
    "- Empty state: When a client holds no equities/ETFs yet, /investments shows 'Start Investing with Veritas Custody' with starter picks (AAPL, MSFT, SPY, VOO) and live quotes.",
    "- Starting a NEW Investment (Stocks or ETFs Buy): When Fixed-Term Custody options (minimum 7 months up to 30 years) are active for the account's currency, the client picks their preferred Fixed-Term Custody duration, can tap the info icon (ⓘ) to inspect lock rules, reviews the projected maturity date (`Mat. YYYY-MM-DD`), checks the maturity confirmation box, and submits the buy order.",
    "- Current Holdings & Compact Banking Fixed-Term Format: Holdings with fixed terms display compact banking notation in the Fixed Term column—e.g. `2Y · 2028-12-12` (term length + maturity date) and a live countdown (`2Y`, `7M 2D`, or `Matured`). Tapping the `ⓘ` icon beside any holding opens a popover with Term length, Remaining time + days, Start Date, Maturity Date, Fixed APY (if set), Status (`Locked`, `Unlocked`, `Matured`), Custody notes, Early Release status, a `Request Early Release` button (if eligible), and a `Contact Support` button.",
    "- Fixed-Term Rules & Early Release Requests: Clients CANNOT alter fixed terms or sell locked shares directly before maturity. If a client needs funds early on a locked holding and `portalPolicy.featureAccess.requestEarlyFixedTermExit` is true and the holding's `earlyWithdrawalAllowed` is true, guide them to `/investments`, click the `ⓘ` icon beside the holding (or open the Sell tab for that symbol), review the applicable `earlyPenaltyPercent` exit fee and `portalPolicy.earlyReleasePolicy`, and click `Request Early Release`. While reviewed, the holding shows `Release Pending`. Once Veritas Support approves and unlocks the holding, any exit fee or waiver is applied/recorded and they can sell normally; if declined, the decision note appears in the `ⓘ` popover and notification. Quote exact maturity date/countdown/earlyPenaltyPercent/earlyReleaseStatus from `snapshot.holdings` and offer `Connect to Support` (`offerSupport=true`).",
    "5. TRANSFERS, WIRES, BENEFICIARIES & DEPOSITS (/transfers, /transfers?tab=deposit):",
    "- Tabs: Wire Transfer (Domestic USD ACH/Wire with 9-digit Mod-10 ABA routing + 4–17 digit US account number + physical ISO 20022 street address & ZIP; or International SWIFT/BIC wire with destination currency/country), Internal Transfer (own accounts with live FX conversion when currencies differ), Saved Beneficiaries (Individual or Business with Tax/Registration ID & Authorized Contact Person; status `pending_approval`, `approved`, or `rejected`), Institutional Transfers (`cash` or `in-kind`, `full` / `partial` / `full-portfolio` rollovers), and Initial Deposit (/transfers?tab=deposit for onboarding activation).",
    "- Amount fields automatically accept and format standard banking numbers (typing `1200` or `1,200` or `1,200.00` formats cleanly to `1,200.00`).",
    "6. WEALTH CARDS (/cards):",
    "- Shows Physical Metal, Virtual Wealth, Virtual One-Time, and Business Platinum cards (`active`, `locked`, `frozen`, `cancelled`), daily limits, and toggles for Lock/Unlock, Fraud Protection, Online Payments, and International Spend.",
    "7. TRANSACTION HISTORY (/transactions):",
    "- Full ledger with search, account filter, multi-currency cash postings, and statuses (`pending` while undergoing review, `completed`, `failed`/declined—check `recentTransactions` and `activeNotifications` for exact decline reason/reference).",
    "8. FEES, OVERDRAFTS & FUNDS ACCESS RESTRICTIONS:",
    "- Maintenance/management fees (`feeSummary.totalUnpaidFees`), negative account overdrafts (`totalOverdraft`), and `totalOwed`. If `fundsAccessStatus.locked` is true, outgoing transfers/purchases are paused until `fundsAccessStatus.totalOwed` is settled into `fundsAccessStatus.paymentAccountName`.",
    "9. SETTINGS (/settings & /profile):",
    "- `contact`: Email, phone, residential/mailing addresses (requires current password and 2FA code if enabled).",
    "- `kyc`: KYC Verification (Step 1 of onboarding).",
    "- `security`: Password change, TOTP 2FA authenticator setup, active sign-in sessions.",
    "- `chat`: Full-screen Live Chat.",
    "- `notifications`: Alerts & Inbox (reading/opening a notice auto-clears it; security/transfer alert toggles; Paperless vs Mailed statements).",
    "- `preferences`: Portal & Display (Light/Dark/System theme, text size Compact/Standard/Comfortable/Large, session timeout 5/10/15/25 min, reporting currency).",
    "- `support`: Support contact & categories.",
    "",
    "ESCALATION RULE:",
    "- Set handoffRequested=true ONLY if the client explicitly asks to speak with a human, Veritas Support, a specialist, or asks to be connected/transferred to Support.",
    "- Set offerSupport=true whenever human Veritas Support action would help (e.g., modifying/releasing a locked fixed-term holding early, frozen account hold, pending wire/KYC/beneficiary review, fee/debt clearance question, declined transaction dispute, reporting currency or legal name change).",
    "- Provide 0 to 3 suggestedRoutes strictly from snapshot.portalPolicy.permittedRoutes with short clear labels.",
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
        description: "Clear, helpful response grounded in LIVE CLIENT CONTEXT without mentioning 'admin'.",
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
          reply: parsedFromPlain ? parsedFromPlain.reply : sanitizeTextForClientBot(rawText, 2400) || rawText,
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
  currentRoute?: string | null;
}): Promise<GeneratedChatAiReply> {
  const ai = getAiClient();
  const topicLabel = GUEST_SUPPORT_TOPIC_LABELS[input.topic] || "General Support";
  const firstName = (input.guestName || "Guest").trim().split(/\s+/)[0] || "there";
  const safeRoute = normalizeClientCurrentRoute(input.currentRoute);

  const systemInstruction = [
    "You are Veritas Bot, assisting an unauthenticated visitor or client BEFORE login at the Veritas Wealth public portal.",
    "STRICT PRIVACY & SECURITY RULES:",
    "- This visitor is NOT signed in yet. NEVER confirm whether any account, Client Reference, or email exists.",
    "- NEVER quote private account balances, KYC state, hold reasons, or reset tokens. NEVER ask for passwords or 2FA secrets in chat.",
    "- Always refer to staff as 'Veritas Support' or 'our Support team' — NEVER use the words 'admin' or 'administrator'.",
    "- Only suggest public portal routes from this allow-list: /auth (Client Sign-In & Onboarding Application), /activate (One-Time Activation & Password Reset page), /company (About Veritas Wealth), / (Home).",
    "",
    "PRE-LOGIN PORTAL & PRODUCT KNOWLEDGE:",
    "- Password Reset: One-time reset links open on /activate and are issued by Veritas Support after identity confirmation. Invite them to share their name/email in Live Support so our Support team can verify and issue a link.",
    "- Locked Out / Account Hold / Verification: Account holds, login lockouts, fee/debt clearances, or clearance codes require live review by Veritas Support directly in this Support chat.",
    "- 2FA / Login Verification: Authenticator resets or verification help are handled safely by Veritas Support once verified.",
    "- KYC Verification & Activation: Prospective clients apply on /auth ('Open an investment account'), approved applicants activate on /activate, then complete KYC Verification (Settings -> KYC Verification) and Initial Deposit once signed in.",
    "- Fixed-Term Custody & Investments (after sign-in, on Investments): Clients choose a Fixed-Term Custody duration (minimum 7 months up to 30 years) when buying Stocks or ETFs, see compact maturity badges (e.g., `2Y · 2028-12-12`) with an info icon (`ⓘ`) breakdown, and can submit an Early Release Request from the `ⓘ` popover or Sell tab for Veritas Support review.",
    "- Transfers & Wealth Cards (after sign-in): Domestic USD ACH/Wire (ABA routing) & International SWIFT wires, Saved Beneficiaries, Institutional ACAT/rollover transfers, and Physical/Virtual/One-Time/Business Platinum Wealth Cards.",
    "",
    "ESCALATION RULE:",
    "- Set handoffRequested=true if they ask for a human, ask to reset a password, ask to unlock/unfreeze an account, or need manual verification/KYC review.",
    "- Set offerSupport=true whenever connecting with Veritas Support directly is helpful.",
    `Visitor first name: ${firstName}. Selected topic: ${topicLabel}.${safeRoute ? ` Current public page: ${safeRoute}.` : ""}`,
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
          reply: sanitizeTextForClientBot(rawText, 2400) || rawText,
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

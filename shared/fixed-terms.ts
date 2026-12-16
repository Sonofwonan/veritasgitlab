import { z } from "zod";
import { BALANCE_CURRENCIES } from "./balance-currency";
import { centsToMoney, moneyToCents } from "./fees";

export const FIXED_TERM_CATEGORIES = [
  "term_deposit",
  "fixed_bond",
  "annuity_myga",
  "private_credit",
  "private_equity",
  "trust_stewardship",
] as const;

export type FixedTermCategory = (typeof FIXED_TERM_CATEGORIES)[number];

export const fixedTermCategorySchema = z.enum(FIXED_TERM_CATEGORIES);

export const FIXED_TERM_CATEGORY_LABELS: Record<FixedTermCategory, string> = {
  term_deposit: "Fixed-Term Deposit / CD",
  fixed_bond: "Sovereign & Corporate Bond",
  annuity_myga: "Multi-Year Fixed Annuity (MYGA)",
  private_credit: "Private Credit Mandate",
  private_equity: "Private Equity & Infrastructure",
  trust_stewardship: "Ultra-Long Trust Lock-Up",
};

export const FIXED_TERM_COMPOUNDING_MODES = ["annual", "monthly", "simple"] as const;
export type FixedTermCompounding = (typeof FIXED_TERM_COMPOUNDING_MODES)[number];
export const fixedTermCompoundingSchema = z.enum(FIXED_TERM_COMPOUNDING_MODES);

export const FIXED_TERM_COMPOUNDING_LABELS: Record<FixedTermCompounding, string> = {
  annual: "Annual Compounding (APY)",
  monthly: "Monthly Compounding",
  simple: "Simple Coupon / Flat Rate",
};

export const FIXED_TERM_PAYOUT_FREQUENCIES = ["at_maturity", "monthly", "quarterly", "annual"] as const;
export type FixedTermPayoutFrequency = (typeof FIXED_TERM_PAYOUT_FREQUENCIES)[number];

export const FIXED_TERM_RISK_RATINGS = ["Low", "Low-Moderate", "Moderate", "Institutional"] as const;
export type FixedTermRiskRating = (typeof FIXED_TERM_RISK_RATINGS)[number];

export const FIXED_TERM_POSITION_STATUSES = [
  "active",
  "paused",
  "early_exit_requested",
  "matured",
  "redeemed",
  "early_redeemed",
  "cancelled",
] as const;

export type FixedTermPositionStatus = (typeof FIXED_TERM_POSITION_STATUSES)[number];
export const fixedTermPositionStatusSchema = z.enum(FIXED_TERM_POSITION_STATUSES);

export const FIXED_TERM_STATUS_LABELS: Record<FixedTermPositionStatus, string> = {
  active: "Locked & Active",
  paused: "Paused by Admin",
  early_exit_requested: "Early Exit Requested",
  matured: "Matured · Ready",
  redeemed: "Redeemed at Maturity",
  early_redeemed: "Early Redeemed",
  cancelled: "Cancelled / Void",
};

export const HOLDING_EARLY_RELEASE_STATUSES = [
  "none",
  "requested",
  "approved",
  "declined",
] as const;

export type HoldingEarlyReleaseStatus = (typeof HOLDING_EARLY_RELEASE_STATUSES)[number];
export const holdingEarlyReleaseStatusSchema = z.enum(HOLDING_EARLY_RELEASE_STATUSES);

export const HOLDING_PENALTY_MODES = ["deduct_account_cash", "record_only", "waive_by_default"] as const;
export type HoldingPenaltyMode = (typeof HOLDING_PENALTY_MODES)[number];
export const holdingPenaltyModeSchema = z.enum(HOLDING_PENALTY_MODES);

export const EARLY_RELEASE_NOTIFICATION_CHANNELS = ["in_app", "email", "sms", "whatsapp"] as const;
export type EarlyReleaseNotificationChannel = (typeof EARLY_RELEASE_NOTIFICATION_CHANNELS)[number];

export const earlyReleasePolicySchema = z.object({
  enabled: z.boolean().default(true),
  defaultHoldingPenaltyPercent: z.coerce.number().finite().min(0).max(100).default(2.5),
  defaultPositionPenaltyPercent: z.coerce.number().finite().min(0).max(100).default(2.5),
  holdingPenaltyMode: holdingPenaltyModeSchema.default("deduct_account_cash"),
  forfeitAccruedYieldOnEarlyExit: z.boolean().default(false),
  minHoldDaysBeforeRequest: z.coerce.number().int().min(0).max(3650).default(0),
  requireClientReason: z.boolean().default(true),
  minReasonLength: z.coerce.number().int().min(1).max(200).default(5),
  defaultApprovalChannels: z
    .array(z.enum(EARLY_RELEASE_NOTIFICATION_CHANNELS))
    .min(1)
    .default(["in_app", "email"]),
  defaultDeclineChannels: z
    .array(z.enum(EARLY_RELEASE_NOTIFICATION_CHANNELS))
    .min(1)
    .default(["in_app", "email"]),
  defaultApprovalNote: z
    .string()
    .trim()
    .max(500)
    .default("Early release approved and custody lock lifted by Veritas Support."),
  defaultDeclineNote: z
    .string()
    .trim()
    .max(500)
    .default("Early release request declined under active fixed-term custody terms."),
  clientPolicySummary: z
    .string()
    .trim()
    .max(500)
    .default("Early release before maturity requires review by Veritas Support and may incur an early exit penalty."),
});

export type EarlyReleasePolicySettings = z.infer<typeof earlyReleasePolicySchema>;

export const DEFAULT_EARLY_RELEASE_POLICY: EarlyReleasePolicySettings = {
  enabled: true,
  defaultHoldingPenaltyPercent: 2.5,
  defaultPositionPenaltyPercent: 2.5,
  holdingPenaltyMode: "deduct_account_cash",
  forfeitAccruedYieldOnEarlyExit: false,
  minHoldDaysBeforeRequest: 0,
  requireClientReason: true,
  minReasonLength: 5,
  defaultApprovalChannels: ["in_app", "email"],
  defaultDeclineChannels: ["in_app", "email"],
  defaultApprovalNote: "Early release approved and custody lock lifted by Veritas Support.",
  defaultDeclineNote: "Early release request declined under active fixed-term custody terms.",
  clientPolicySummary:
    "Early release before maturity requires review by Veritas Support and may incur an early exit penalty.",
};

export function calculateHoldingEarlyExitPenalty(params: {
  shares: string | number;
  unitPrice: string | number;
  penaltyPercent: string | number;
}): {
  marketValueCents: bigint;
  marketValueFormatted: string;
  penaltyPercent: number;
  penaltyCents: bigint;
  penaltyFormatted: string;
  netValueAfterPenaltyCents: bigint;
  netValueAfterPenaltyFormatted: string;
} {
  const sharesNum = Number(params.shares || 0);
  const priceNum = Number(params.unitPrice || 0);
  const rawValue = Number.isFinite(sharesNum) && Number.isFinite(priceNum) && sharesNum > 0 && priceNum > 0
    ? sharesNum * priceNum
    : 0;
  const marketValueCents = moneyToCents(rawValue.toFixed(2));
  const rawPct = Number(params.penaltyPercent ?? 0);
  const penaltyPercent = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
  const penaltyCents = BigInt(Math.round(Number(marketValueCents) * (penaltyPercent / 100)));
  const netCents = marketValueCents > penaltyCents ? marketValueCents - penaltyCents : 0n;
  return {
    marketValueCents,
    marketValueFormatted: centsToMoney(marketValueCents),
    penaltyPercent,
    penaltyCents,
    penaltyFormatted: centsToMoney(penaltyCents),
    netValueAfterPenaltyCents: netCents,
    netValueAfterPenaltyFormatted: centsToMoney(netCents),
  };
}

export const FIXED_TERM_CURRENCY_OPTIONS = ["MULTI", ...BALANCE_CURRENCIES] as const;
export type FixedTermCurrencyOption = (typeof FIXED_TERM_CURRENCY_OPTIONS)[number];

export const MIN_FIXED_TERM_MONTHS = 7;
export const MAX_FIXED_TERM_MONTHS = 1200; // Up to 100-year institutional mandates

export type FixedTermProduct = {
  id: number;
  slug: string;
  name: string;
  category: FixedTermCategory;
  termMonths: number;
  apyPercent: string;
  compounding: FixedTermCompounding;
  payoutFrequency: FixedTermPayoutFrequency;
  currency: FixedTermCurrencyOption;
  minAmount: string;
  maxAmount: string | null;
  earlyWithdrawalAllowed: boolean;
  earlyPenaltyPercent: string;
  autoRenewAllowed: boolean;
  riskRating: FixedTermRiskRating;
  summary: string;
  agreementText: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type FixedTermPosition = {
  id: number;
  userId: number;
  accountId: number | null;
  productId: number | null;
  productName: string;
  category: FixedTermCategory;
  currency: string;
  principalAmount: string;
  apyPercent: string;
  termMonths: number;
  compounding: FixedTermCompounding;
  payoutFrequency?: FixedTermPayoutFrequency;
  lastInterestPayoutAt?: string | null;
  lastPayoutAmount?: string | null;
  payoutOverride: string | null;
  earlyWithdrawalAllowed: boolean;
  earlyPenaltyPercent: string;
  autoRenew: boolean;
  lockedByAdmin: boolean;
  status: FixedTermPositionStatus;
  startDate: string;
  maturityDate: string;
  redeemedAt: string | null;
  redeemedAmount: string | null;
  sourceTransactionId: number | null;
  payoutTransactionId: number | null;
  agreementAcceptedAt: string | null;
  agreementSnapshot: string | null;
  earlyExitReason: string | null;
  earlyExitRequestedAt: string | null;
  adminNotes: string | null;
  createdByStaffName: string | null;
  updatedByStaffName: string | null;
  createdAt: string;
  updatedAt: string;
  // Enriched fields returned by server queries
  userName?: string;
  userEmail?: string;
  userClientRef?: string | null;
  accountLabel?: string | null;
  accountNumber?: string | null;
  projectedMaturityValue?: string;
  projectedInterest?: string;
  accruedInterestToDate?: string;
  estimatedEarlyExitPayout?: string;
  estimatedEarlyPenaltyAmount?: string;
  isMaturedByDate?: boolean;
  daysRemaining?: number;
};

export function formatTermDurationLabel(termMonths: number): string {
  const m = Math.max(1, Math.round(Number(termMonths) || 0));
  if (m < 12) return `${m} Month${m === 1 ? "" : "s"}`;
  if (m % 12 === 0) {
    const years = m / 12;
    return `${years} Year${years === 1 ? "" : "s"} (${m} Months)`;
  }
  const years = Math.floor(m / 12);
  const rem = m % 12;
  return `${years}Y ${rem}M (${m} Months)`;
}

export function addMonthsUtc(baseDate: Date, months: number): Date {
  const d = new Date(baseDate.getTime());
  const wholeMonths = Math.max(0, Math.round(months));
  const targetMonth = d.getUTCMonth() + wholeMonths;
  const origDay = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(targetMonth);
  const maxDayInMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(origDay, maxDayInMonth));
  return d;
}

export function formatCompactTermShort(termMonths: number): string {
  const m = Math.max(1, Math.round(Number(termMonths) || 0));
  if (m >= 12 && m % 12 === 0) return `${m / 12}Y`;
  return `${m}M`;
}

export function formatCompactRemainingCountdown(
  maturityDateInput: string | Date | null | undefined,
  asOfDate: Date = new Date(),
): {
  isMatured: boolean;
  totalDays: number;
  compact: string;
  maturityShort: string;
} {
  if (!maturityDateInput) {
    return { isMatured: false, totalDays: 0, compact: "—", maturityShort: "—" };
  }
  const mat = new Date(maturityDateInput);
  if (Number.isNaN(mat.getTime())) {
    return { isMatured: false, totalDays: 0, compact: "—", maturityShort: "—" };
  }
  const maturityShort = mat.toISOString().slice(0, 10);
  const diffMs = mat.getTime() - asOfDate.getTime();
  if (diffMs <= 0) {
    return { isMatured: true, totalDays: 0, compact: "Matured", maturityShort };
  }
  const totalDays = Math.max(1, Math.ceil(diffMs / 86_400_000));
  if (totalDays >= 365) {
    const years = Math.floor(totalDays / 365);
    const remMonths = Math.floor((totalDays % 365) / 30);
    return {
      isMatured: false,
      totalDays,
      compact: remMonths > 0 ? `${years}Y ${remMonths}M` : `${years}Y`,
      maturityShort,
    };
  }
  if (totalDays >= 30) {
    const months = Math.floor(totalDays / 30);
    const remDays = totalDays % 30;
    return {
      isMatured: false,
      totalDays,
      compact: remDays > 0 ? `${months}M ${remDays}D` : `${months}M`,
      maturityShort,
    };
  }
  return {
    isMatured: false,
    totalDays,
    compact: `${totalDays}D`,
    maturityShort,
  };
}

export function calculateMaturityValue(params: {
  principalAmount: string | number;
  apyPercent: string | number;
  termMonths: number;
  compounding?: FixedTermCompounding;
  payoutOverride?: string | number | null;
}): {
  principalCents: bigint;
  maturityValueCents: bigint;
  interestCents: bigint;
  principalFormatted: string;
  maturityValueFormatted: string;
  interestFormatted: string;
} {
  const principalCents = moneyToCents(String(params.principalAmount ?? "0"));
  if (params.payoutOverride !== null && params.payoutOverride !== undefined && String(params.payoutOverride).trim() !== "") {
    const overrideCents = moneyToCents(String(params.payoutOverride));
    const safeOverride = overrideCents >= 0n ? overrideCents : principalCents;
    const interest = safeOverride - principalCents;
    return {
      principalCents,
      maturityValueCents: safeOverride,
      interestCents: interest,
      principalFormatted: centsToMoney(principalCents),
      maturityValueFormatted: centsToMoney(safeOverride),
      interestFormatted: centsToMoney(interest > 0n ? interest : 0n),
    };
  }
  const ratePct = Number(params.apyPercent || 0);
  const months = Math.max(1, Number(params.termMonths || 1));
  const years = months / 12;
  const r = Number.isFinite(ratePct) && ratePct > 0 ? ratePct / 100 : 0;
  const mode = params.compounding ?? "annual";

  let factor = 1;
  if (r > 0) {
    if (mode === "monthly") {
      factor = Math.pow(1 + r / 12, months);
    } else if (mode === "simple") {
      factor = 1 + r * years;
    } else {
      factor = Math.pow(1 + r, years);
    }
  }
  const maturityFloat = Number(principalCents) * factor;
  const maturityValueCents = BigInt(Math.round(maturityFloat));
  const interestCents = maturityValueCents >= principalCents ? maturityValueCents - principalCents : 0n;
  return {
    principalCents,
    maturityValueCents,
    interestCents,
    principalFormatted: centsToMoney(principalCents),
    maturityValueFormatted: centsToMoney(maturityValueCents),
    interestFormatted: centsToMoney(interestCents),
  };
}

export function calculatePositionAccrualAndEarlyExit(
  pos: {
    principalAmount: string | number;
    apyPercent: string | number;
    termMonths: number;
    compounding?: FixedTermCompounding;
    payoutOverride?: string | number | null;
    earlyPenaltyPercent?: string | number;
    startDate: string | Date;
    maturityDate: string | Date;
    status: string;
  },
  asOfDate: Date = new Date(),
  options?: { forfeitAccruedYield?: boolean },
): {
  projectedMaturityValue: string;
  projectedInterest: string;
  accruedInterestToDate: string;
  estimatedEarlyPenaltyAmount: string;
  estimatedEarlyExitPayout: string;
  isMaturedByDate: boolean;
  daysRemaining: number;
} {
  const matCalc = calculateMaturityValue({
    principalAmount: pos.principalAmount,
    apyPercent: pos.apyPercent,
    termMonths: pos.termMonths,
    compounding: pos.compounding,
    payoutOverride: pos.payoutOverride,
  });

  const startMs = new Date(pos.startDate).getTime();
  const matMs = new Date(pos.maturityDate).getTime();
  const nowMs = asOfDate.getTime();
  const totalSpanMs = Math.max(1, matMs - startMs);
  const elapsedMs = Math.max(0, Math.min(totalSpanMs, nowMs - startMs));
  const progress = nowMs >= matMs ? 1 : elapsedMs / totalSpanMs;

  const accruedCents = BigInt(Math.round(Number(matCalc.interestCents) * progress));
  const penaltyRatePct = Math.max(0, Math.min(100, Number(pos.earlyPenaltyPercent || 0)));
  const penaltyCents = BigInt(Math.round(Number(matCalc.principalCents) * (penaltyRatePct / 100)));
  const effectiveAccruedForExit = options?.forfeitAccruedYield ? 0n : accruedCents;
  const rawEarlyPayout = matCalc.principalCents + effectiveAccruedForExit - penaltyCents;
  const earlyPayoutCents = rawEarlyPayout > 0n ? rawEarlyPayout : 0n;

  const msRemaining = matMs - nowMs;
  const daysRemaining = msRemaining <= 0 ? 0 : Math.ceil(msRemaining / (24 * 60 * 60 * 1000));
  const isMaturedByDate = nowMs >= matMs || pos.status === "matured";

  return {
    projectedMaturityValue: matCalc.maturityValueFormatted,
    projectedInterest: matCalc.interestFormatted,
    accruedInterestToDate: centsToMoney(accruedCents),
    estimatedEarlyPenaltyAmount: centsToMoney(penaltyCents),
    estimatedEarlyExitPayout: centsToMoney(earlyPayoutCents),
    isMaturedByDate,
    daysRemaining,
  };
}

export const fixedTermProductInputSchema = z.object({
  name: z.string().trim().min(3).max(120),
  slug: z.string().trim().min(2).max(80).regex(/^[a-z0-9-]+$/).optional(),
  category: fixedTermCategorySchema,
  termMonths: z.coerce.number().int().min(MIN_FIXED_TERM_MONTHS).max(MAX_FIXED_TERM_MONTHS),
  apyPercent: z.coerce.number().finite().min(0).max(100),
  compounding: fixedTermCompoundingSchema.default("annual"),
  payoutFrequency: z.enum(FIXED_TERM_PAYOUT_FREQUENCIES).default("at_maturity"),
  currency: z.enum(FIXED_TERM_CURRENCY_OPTIONS).default("MULTI"),
  minAmount: z.coerce.number().finite().positive(),
  maxAmount: z.coerce.number().finite().positive().nullable().optional().default(null),
  earlyWithdrawalAllowed: z.boolean().default(false),
  earlyPenaltyPercent: z.coerce.number().finite().min(0).max(100).default(2.5),
  autoRenewAllowed: z.boolean().default(true),
  riskRating: z.enum(FIXED_TERM_RISK_RATINGS).default("Low"),
  summary: z.string().trim().min(5).max(500),
  agreementText: z.string().trim().min(10).max(4000),
  isActive: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(100),
});

export type FixedTermProductInput = z.infer<typeof fixedTermProductInputSchema>;

export const DEFAULT_FIXED_TERM_PRODUCTS: Array<Omit<FixedTermProduct, "id" | "createdAt" | "updatedAt">> = [
  {
    slug: "term-7m-private-deposit",
    name: "7-Month Private Fixed-Term Deposit",
    category: "term_deposit",
    termMonths: 7,
    apyPercent: "4.85",
    compounding: "annual",
    payoutFrequency: "at_maturity",
    currency: "MULTI",
    minAmount: "1000.00",
    maxAmount: "2000000.00",
    earlyWithdrawalAllowed: true,
    earlyPenaltyPercent: "1.50",
    autoRenewAllowed: true,
    riskRating: "Low",
    summary: "Short-bridge institutional fixed deposit locking capital for 7 months with guaranteed APY and optional early exit subject to fee.",
    agreementText:
      "By subscribing, you lock the designated principal for exactly 7 calendar months from execution. Yield accrues at the stated fixed APY and settles at maturity. Early exit prior to maturity requires administrative review and incurs the stated early redemption fee against principal/accrued yield.",
    isActive: true,
    sortOrder: 10,
  },
  {
    slug: "term-12m-senior-certificate",
    name: "12-Month Senior Fixed Certificate",
    category: "term_deposit",
    termMonths: 12,
    apyPercent: "5.25",
    compounding: "annual",
    payoutFrequency: "at_maturity",
    currency: "MULTI",
    minAmount: "2500.00",
    maxAmount: "5000000.00",
    earlyWithdrawalAllowed: true,
    earlyPenaltyPercent: "2.25",
    autoRenewAllowed: true,
    riskRating: "Low",
    summary: "Full 1-year senior custody deposit certificate backed by cash-equivalent sovereign reserves with fixed rate lock.",
    agreementText:
      "Principal is committed for a 12-month fixed term. Yield is fixed for the entire 12-month period. Early liquidation before the maturity date is subject to compliance clearance and the stated early withdrawal penalty.",
    isActive: true,
    sortOrder: 20,
  },
  {
    slug: "term-18m-sovereign-note",
    name: "18-Month Sovereign Yield Note",
    category: "fixed_bond",
    termMonths: 18,
    apyPercent: "5.55",
    compounding: "annual",
    payoutFrequency: "at_maturity",
    currency: "MULTI",
    minAmount: "5000.00",
    maxAmount: "10000000.00",
    earlyWithdrawalAllowed: true,
    earlyPenaltyPercent: "2.75",
    autoRenewAllowed: true,
    riskRating: "Low",
    summary: "1.5-year fixed-rate treasury note capturing medium-curve sovereign yield without daily equity market volatility.",
    agreementText:
      "Subscribing commits funds to an 18-month sovereign fixed-rate note held in segregated custody. Principal and accumulated coupon settle at maturity unless redeemed early under penalty terms.",
    isActive: true,
    sortOrder: 30,
  },
  {
    slug: "term-24m-guaranteed-myga",
    name: "24-Month Guaranteed Multi-Year Fixed Lock (MYGA)",
    category: "annuity_myga",
    termMonths: 24,
    apyPercent: "5.90",
    compounding: "annual",
    payoutFrequency: "at_maturity",
    currency: "MULTI",
    minAmount: "10000.00",
    maxAmount: "15000000.00",
    earlyWithdrawalAllowed: false,
    earlyPenaltyPercent: "4.00",
    autoRenewAllowed: true,
    riskRating: "Low-Moderate",
    summary: "Strict 2-year (24-month) locked multi-year guaranteed fixed contract protecting capital and rate across rate cycles.",
    agreementText:
      "This 24-month (2-year) Multi-Year Guaranteed contract enforces a full lock-up until maturity. Self-service early withdrawal is disabled for the full 24-month duration unless an administrator grants an institutional exception.",
    isActive: true,
    sortOrder: 40,
  },
  {
    slug: "term-36m-private-credit",
    name: "36-Month Institutional Private Credit Mandate",
    category: "private_credit",
    termMonths: 36,
    apyPercent: "7.40",
    compounding: "annual",
    payoutFrequency: "annual",
    currency: "MULTI",
    minAmount: "25000.00",
    maxAmount: "25000000.00",
    earlyWithdrawalAllowed: false,
    earlyPenaltyPercent: "5.00",
    autoRenewAllowed: false,
    riskRating: "Moderate",
    summary: "3-year senior-secured private credit allocation delivering enhanced fixed yield over an illiquidity premium horizon.",
    agreementText:
      "Funds allocated to the 36-month Private Credit Mandate are locked for 3 full years to support senior-secured institutional credit facilities. Withdrawals prior to maturity are strictly restricted and require extraordinary administrative approval.",
    isActive: true,
    sortOrder: 50,
  },
  {
    slug: "term-60m-corporate-bond-mandate",
    name: "60-Month Investment-Grade Fixed Bond Mandate",
    category: "fixed_bond",
    termMonths: 60,
    apyPercent: "6.65",
    compounding: "annual",
    payoutFrequency: "annual",
    currency: "MULTI",
    minAmount: "10000.00",
    maxAmount: "25000000.00",
    earlyWithdrawalAllowed: true,
    earlyPenaltyPercent: "4.00",
    autoRenewAllowed: true,
    riskRating: "Low-Moderate",
    summary: "5-year fixed-income corporate and government bond ladder held to maturity with predictable annual compounding.",
    agreementText:
      "This 60-month (5-year) fixed-bond allocation locks principal to maturity to insulate yield from interim bond price fluctuations. Early redemption is only processed upon review with a 4.00% duration exit adjustment.",
    isActive: true,
    sortOrder: 60,
  },
  {
    slug: "term-120m-private-equity-infra",
    name: "120-Month Private Equity & Infrastructure Fund",
    category: "private_equity",
    termMonths: 120,
    apyPercent: "9.80",
    compounding: "annual",
    payoutFrequency: "at_maturity",
    currency: "MULTI",
    minAmount: "50000.00",
    maxAmount: null,
    earlyWithdrawalAllowed: false,
    earlyPenaltyPercent: "7.50",
    autoRenewAllowed: false,
    riskRating: "Institutional",
    summary: "10-year institutional private equity and core infrastructure commitment designed for long-horizon compounding.",
    agreementText:
      "Subscriptions enter a binding 120-month (10-year) capital lock-up aligned with private equity and infrastructure deployment cycles. Capital cannot be redeemed before maturity except by exceptional secondary administrative release.",
    isActive: true,
    sortOrder: 70,
  },
  {
    slug: "term-360m-sovereign-stewardship",
    name: "360-Month Sovereign & Trust Stewardship Lock-Up",
    category: "trust_stewardship",
    termMonths: 360,
    apyPercent: "7.25",
    compounding: "annual",
    payoutFrequency: "at_maturity",
    currency: "MULTI",
    minAmount: "100000.00",
    maxAmount: null,
    earlyWithdrawalAllowed: false,
    earlyPenaltyPercent: "8.00",
    autoRenewAllowed: false,
    riskRating: "Institutional",
    summary: "30-year generational sovereign/trust lock-up representing the longest standard institutional maturity horizon.",
    agreementText:
      "This 360-month (30-year) Ultra-Long Stewardship Lock-Up binds principal in segregated fiduciary custody until the 30-year maturity date. Only an authorized administrator may modify maturity or grant emergency release.",
    isActive: true,
    sortOrder: 80,
  },
];

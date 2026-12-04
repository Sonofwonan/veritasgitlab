import { z } from "zod";
import type { Account } from "./schema";

export interface ClientAccountSnapshot {
  accounts: Account[];
  feeSummary: ClientFeeSummary;
}

export const BILLING_TIME_ZONE = "America/Toronto";
export const DEFAULT_FEE_TERMS = "Monthly CAD service pricing for the listed services. You authorize deductions only from available cash recorded in this application, not an external bank account. No investment sales, overdraft, interest, late penalties, or partial charges. Insufficient cash leaves an unpaid assessment. You may end enrollment at any time to stop future fees; already assessed fees remain visible and may be waived by an administrator. No proration of a completed monthly period. Taxes are not calculated or represented as included. Applicable service eligibility and disclosures must be confirmed before offering this plan.";
export const OVERDRAFT_FEE_TERMS = "Monthly CAD service pricing for this account only. You explicitly authorize full fee debits to this account's application cash ledger, including when cash is zero or negative; this can create or increase a fee overdraft. Later deposits and refunds reduce that actual negative balance. No interest, penalties, external-bank debit, investment sale, or partial charge. Ending enrollment stops future fees, not previously posted charges. Annual discretionary-management fees, if separately accepted, are additional. No monthly proration. Taxes are not calculated. Account-specific eligibility must be confirmed.";
export const MANAGEMENT_TERMS = "CAD discretionary-management fees are additional to monthly service fees. Each completed annual period is billed in arrears on its opening anniversary at the greater of the annual AUM percentage or annual minimum, rounded half-up to cents. AUM uses a documented end-of-period holdings valuation, excluding cash and fee debt. An empty holdings ledger can be snapshotted automatically on the anniversary itself; other valuations require administrator-confirmed evidence. No historical market values are inferred. Missing valuation blocks posting. Zero holdings do not close the contract or stop its annual minimum. You authorize fee overdraft debits to this account only. No interest, penalties, external-bank debit, or investment liquidation. Pausing skips unbilled anniversary dates during the pause on resumption, without proration. Explicit termination stops future assessments; historical charges remain. Taxes are not calculated.";
export const DEFAULT_FEE_COMPONENTS = [
  { name: "Base maintenance", amount: "100.00", serviceDescription: "Account ledger maintenance and agreed account facilities." },
  { name: "Private relationship service", amount: "200.00", serviceDescription: "The agreed dedicated relationship service." },
  { name: "Administration / custody", amount: "63.64", serviceDescription: "Administration of agreed account and custody facilities." },
];

export const FEE_CURRENCIES = ["CAD", "USD", "GBP", "EUR", "CHF", "AUD"] as const;
export type FeeCurrency = (typeof FEE_CURRENCIES)[number];

export const FEE_CATEGORIES = [
  "maintenance",
  "custody",
  "advisory",
  "administration",
  "wire_transfer",
  "onboarding",
  "custom",
] as const;
export type FeeCategory = (typeof FEE_CATEGORIES)[number];

export const BILLING_FREQUENCIES = ["monthly", "quarterly", "annual", "one_time"] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export const CONTRACT_TYPES = [
  "discretionary_aum",
  "advisory_retainer",
  "trust_stewardship",
  "custody_mandate",
  "performance_advisory",
] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const CONTRACT_PRICING_MODELS = [
  "greater_of_aum_or_min",
  "flat_retainer",
  "aum_percentage_only",
] as const;
export type ContractPricingModel = (typeof CONTRACT_PRICING_MODELS)[number];

export const CONTRACT_INTERACTIONS = ["additive", "replaces_monthly"] as const;
export type ContractPricingInteraction = (typeof CONTRACT_INTERACTIONS)[number];

export const FEE_ACCOUNT_TYPE_OPTIONS = [
  "ANY",
  "Brokerage Account",
  "Traditional IRA",
  "Roth IRA",
  "401(k) / 403(b)",
  "529 Savings Plan",
  "Trust Account",
] as const;

export const FEE_OWNERSHIP_STRUCTURE_OPTIONS = [
  "ANY",
  "Individual",
  "Joint Tenancy",
  "Living / Family Trust",
  "Corporate / Entity",
  "Custodial",
] as const;

const moneyInput = z.string().regex(/^(0|[1-9]\d{0,5})(\.\d{1,2})?$/, "Enter a non-negative amount with at most two decimal places");
const optionalLargeMoneyInput = z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/, "Enter a valid decimal amount").nullable().optional();

export const feeComponentInput = z.object({
  name: z.string().trim().min(2).max(100),
  amount: moneyInput,
  serviceDescription: z.string().trim().min(5).max(1000),
}).strict();

export const feeScheduleInput = z.object({
  name: z.string().trim().min(3).max(100),
  components: z.array(feeComponentInput).min(1, "Include at least one fee component").max(10, "Maximum 10 fee components"),
  terms: z.string().trim().min(25).max(6000),
  funding: z.enum(["cash_only", "fee_overdraft"]).default("cash_only"),
  feeCategory: z.enum(FEE_CATEGORIES).default("maintenance"),
  billingFrequency: z.enum(BILLING_FREQUENCIES).default("monthly"),
  currency: z.enum(FEE_CURRENCIES).default("CAD"),
  waiveIfBalanceAbove: optionalLargeMoneyInput,
  gracePeriodCycles: z.number().int().min(0).max(24).default(0),
}).strict();

export const feeScheduleUpdateInput = z.object({
  name: z.string().trim().min(3).max(100).optional(),
  components: z.array(feeComponentInput).min(1).max(10).optional(),
  terms: z.string().trim().min(25).max(6000).optional(),
  funding: z.enum(["cash_only", "fee_overdraft"]).optional(),
  feeCategory: z.enum(FEE_CATEGORIES).optional(),
  billingFrequency: z.enum(BILLING_FREQUENCIES).optional(),
  currency: z.enum(FEE_CURRENCIES).optional(),
  waiveIfBalanceAbove: optionalLargeMoneyInput,
  gracePeriodCycles: z.number().int().min(0).max(24).optional(),
  applyToExistingEnrollments: z.boolean().default(false),
  reason: z.string().trim().min(3).max(1000),
  confirmed: z.literal(true),
}).strict();

export const managementOfferInput = z.object({
  accountId: z.number().int().positive(),
  openingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  annualMinimum: moneyInput,
  annualRatePercent: z.string().regex(/^(0|[1-9]\d?)(\.\d{1,2})?$|^100(\.0{1,2})?$/),
  terms: z.string().trim().min(25).max(6000),
  eligibilityConfirmed: z.literal(true),
  contractType: z.enum(CONTRACT_TYPES).default("discretionary_aum"),
  pricingModel: z.enum(CONTRACT_PRICING_MODELS).default("greater_of_aum_or_min"),
  billingFrequency: z.enum(["monthly", "quarterly", "annual"]).default("annual"),
  funding: z.enum(["cash_only", "fee_overdraft"]).default("fee_overdraft"),
  pricingInteraction: z.enum(CONTRACT_INTERACTIONS).default("additive"),
  currency: z.enum(FEE_CURRENCIES).default("CAD"),
  autoActivate: z.boolean().default(false),
  templateId: z.number().int().positive().nullable().optional(),
}).strict();

export const managementContractUpdateInput = z.object({
  contractType: z.enum(CONTRACT_TYPES).optional(),
  pricingModel: z.enum(CONTRACT_PRICING_MODELS).optional(),
  billingFrequency: z.enum(["monthly", "quarterly", "annual"]).optional(),
  annualMinimum: moneyInput.optional(),
  annualRatePercent: z.string().regex(/^(0|[1-9]\d?)(\.\d{1,2})?$|^100(\.0{1,2})?$/).optional(),
  funding: z.enum(["cash_only", "fee_overdraft"]).optional(),
  pricingInteraction: z.enum(CONTRACT_INTERACTIONS).optional(),
  currency: z.enum(FEE_CURRENCIES).optional(),
  terms: z.string().trim().min(25).max(6000).optional(),
  reason: z.string().trim().min(3).max(1000),
  confirmed: z.literal(true),
}).strict();

export const managementTemplateInput = z.object({
  name: z.string().trim().min(3).max(120),
  contractType: z.enum(CONTRACT_TYPES).default("discretionary_aum"),
  accountTypeFilter: z.string().trim().min(1).max(80).default("ANY"),
  ownershipStructureFilter: z.string().trim().min(1).max(80).default("ANY"),
  pricingModel: z.enum(CONTRACT_PRICING_MODELS).default("greater_of_aum_or_min"),
  billingFrequency: z.enum(["monthly", "quarterly", "annual"]).default("annual"),
  annualMinimum: moneyInput,
  annualRatePercent: z.string().regex(/^(0|[1-9]\d?)(\.\d{1,2})?$|^100(\.0{1,2})?$/),
  funding: z.enum(["cash_only", "fee_overdraft"]).default("fee_overdraft"),
  pricingInteraction: z.enum(CONTRACT_INTERACTIONS).default("additive"),
  currency: z.enum(FEE_CURRENCIES).default("CAD"),
  terms: z.string().trim().min(25).max(6000),
  isActive: z.boolean().default(true),
}).strict();

export const feeStructureRuleInput = z.object({
  ruleName: z.string().trim().min(2).max(120),
  accountType: z.string().trim().min(1).max(80).default("ANY"),
  ownershipStructure: z.string().trim().min(1).max(80).default("ANY"),
  scheduleId: z.number().int().positive().nullable().optional(),
  managementTemplateId: z.number().int().positive().nullable().optional(),
  fundingOverride: z.enum(["inherit", "cash_only", "fee_overdraft"]).default("inherit"),
  exemptByDefault: z.boolean().default(false),
  autoOfferManagement: z.boolean().default(false),
  waiveBalanceThreshold: optionalLargeMoneyInput,
  gracePeriodCycles: z.number().int().min(0).max(24).default(0),
  wireFeeAmount: optionalLargeMoneyInput,
  setupFeeAmount: optionalLargeMoneyInput,
  priority: z.number().int().min(0).max(1000).default(10),
  isActive: z.boolean().default(true),
}).strict();

export const customFeeChargeInput = z.object({
  accountId: z.number().int().positive(),
  feeCategory: z.enum(FEE_CATEGORIES).default("custom"),
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(5).max(500),
  amount: moneyInput,
  funding: z.enum(["cash_only", "fee_overdraft"]).default("fee_overdraft"),
  reason: z.string().trim().min(3).max(1000),
  confirmed: z.literal(true),
}).strict();

export const managementValuationInput = z.object({
  period: z.number().int().nonnegative(),
  aum: z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/),
  evidence: z.string().trim().min(10).max(2000),
  confirmed: z.literal(true),
}).strict();
export const feeOfferInput = z.object({
  accountId: z.number().int().positive(),
  scheduleId: z.number().int().positive(),
  firstChargeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  servicesConfirmed: z.literal(true),
}).strict();
export const feeAcceptanceInput = z.object({
  scheduleId: z.number().int().positive(),
  accepted: z.literal(true),
}).strict();
export const feeSettingsUpdateInput = z.object({
  enabled: z.boolean().optional(),
  enforceAllAccounts: z.boolean().optional(),
  allowOverdraft: z.boolean().optional(),
  autoEnrollNewAccounts: z.boolean().optional(),
  chargeOnOpeningDay: z.boolean().optional(),
  defaultScheduleId: z.number().int().positive().nullable().optional(),
  defaultWireFee: optionalLargeMoneyInput,
  defaultSetupFee: optionalLargeMoneyInput,
  confirmed: z.literal(true),
}).strict();
export const enforceAccountsInput = z.object({
  scheduleId: z.number().int().positive().optional(),
  accountIds: z.array(z.number().int().positive()).max(5000).optional(),
  accountType: z.string().trim().min(1).max(80).optional(),
  ownershipStructure: z.string().trim().min(1).max(80).optional(),
  useStructureRules: z.boolean().default(true),
  funding: z.enum(["cash_only", "fee_overdraft"]).optional(),
  firstChargeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  backfillFromOpening: z.boolean().default(false),
  upgradeExistingCashOnly: z.boolean().default(true),
  includePausedOrEnded: z.boolean().default(false),
  runImmediately: z.boolean().default(true),
  confirmed: z.literal(true),
}).strict();
export const accountMaintenanceControlInput = z.object({
  action: z.enum(["enroll_or_update", "pause", "resume", "exempt", "unexempt", "charge_now", "set_structure"]),
  scheduleId: z.number().int().positive().optional(),
  funding: z.enum(["cash_only", "fee_overdraft"]).optional(),
  ownershipStructure: z.string().trim().min(1).max(80).nullable().optional(),
  firstChargeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  backfillFromOpening: z.boolean().optional(),
  reason: z.string().trim().min(3).max(1000).optional(),
}).strict();

export interface FeeComponent { name: string; amount: string; serviceDescription: string }
export interface FeeSchedule {
  id: number; name: string; version: number; currency: FeeCurrency | string; components: FeeComponent[];
  total: string; terms: string; createdAt: string; funding?: "cash_only" | "fee_overdraft";
  feeCategory?: FeeCategory; billingFrequency?: BillingFrequency;
  waiveIfBalanceAbove?: string | null; gracePeriodCycles?: number;
}
export interface FeeStructureRule {
  id: number;
  ruleName: string;
  accountType: string;
  ownershipStructure: string;
  scheduleId: number | null;
  managementTemplateId: number | null;
  fundingOverride: "inherit" | "cash_only" | "fee_overdraft";
  exemptByDefault: boolean;
  autoOfferManagement: boolean;
  waiveBalanceThreshold: string | null;
  gracePeriodCycles: number;
  wireFeeAmount: string | null;
  setupFeeAmount: string | null;
  priority: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface ManagementContractTemplate {
  id: number;
  name: string;
  contractType: ContractType;
  accountTypeFilter: string;
  ownershipStructureFilter: string;
  pricingModel: ContractPricingModel;
  billingFrequency: "monthly" | "quarterly" | "annual";
  annualMinimum: string;
  annualRatePercent: string;
  funding: "cash_only" | "fee_overdraft";
  pricingInteraction: ContractPricingInteraction;
  currency: FeeCurrency | string;
  terms: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface FeeEnrollment {
  id: number; accountId: number; userId: number; scheduleId: number;
  state: "offered" | "active" | "paused" | "ended";
  firstChargeDate: string; nextPeriod: number; acceptedAt: string | null; createdAt: string;
  nextChargeDate: string | null; schedule: FeeSchedule; accountName: string; userName?: string;
}
export interface FeeAssessment {
  id: number; enrollmentId: number | null; accountId: number; period: number; dueDate: string;
  contractId?: number | null; kind?: "monthly" | "management" | "custom"; funding?: "cash_only" | "fee_overdraft";
  calculation?: Record<string, unknown>;
  components: FeeComponent[]; total: string;
  status: "paid" | "unpaid" | "skipped" | "refunded" | "waived";
  reason: string | null; transactionId: number | null; refundTransactionId: number | null; createdAt: string;
}
export interface FeeAudit {
  id: number; enrollmentId: number | null; assessmentId: number | null; actor: string;
  action: string; detail: Record<string, unknown>; createdAt: string;
}
export interface FeeSettings {
  enabled: boolean;
  timeZone: string;
  enforceAllAccounts?: boolean;
  allowOverdraft?: boolean;
  autoEnrollNewAccounts?: boolean;
  chargeOnOpeningDay?: boolean;
  defaultScheduleId?: number | null;
  defaultWireFee?: string | null;
  defaultSetupFee?: string | null;
}
export interface FeeOverviewAccount {
  id: number;
  userId: number;
  accountType: string;
  ownershipStructure?: string | null;
  displayName?: string | null;
  accountNumber?: string | null;
  balance: string;
  userName: string;
  createdAt?: string;
  maintenanceFeeExempt?: boolean;
  enrollmentId?: number | null;
  enrollmentState?: "offered" | "active" | "paused" | "ended" | null;
  enrollmentFunding?: "cash_only" | "fee_overdraft" | null;
  enrollmentScheduleId?: number | null;
  enrollmentScheduleName?: string | null;
  enrollmentTotal?: string | null;
  enrollmentFrequency?: BillingFrequency | null;
  nextChargeDate?: string | null;
}
export interface FeeOverview {
  settings: FeeSettings; schedules: FeeSchedule[]; enrollments: FeeEnrollment[];
  assessments: FeeAssessment[]; audit: FeeAudit[];
  accounts: FeeOverviewAccount[];
  contracts?: ManagementContract[];
  valuations?: ManagementValuation[];
  structureRules?: FeeStructureRule[];
  managementTemplates?: ManagementContractTemplate[];
}
export interface ClientFees {
  settings: FeeSettings; enrollments: FeeEnrollment[]; assessments: FeeAssessment[];
  contracts?: ManagementContract[];
  valuations?: ManagementValuation[];
  balance?: string;
}
export interface ManagementContract {
  id: number; accountId: number; userId: number; accountName: string; userName?: string;
  state: "offered" | "active" | "paused" | "ended"; openingDate: string;
  annualMinimum: string; annualRatePercent: string; terms: string;
  nextPeriod: number; nextChargeDate: string | null; acceptedAt: string | null;
  createdAt: string; funding: "cash_only" | "fee_overdraft"; pricingInteraction: ContractPricingInteraction;
  contractType?: ContractType;
  pricingModel?: ContractPricingModel;
  billingFrequency?: "monthly" | "quarterly" | "annual";
  currency?: FeeCurrency | string;
  templateId?: number | null;
}
export interface ManagementValuation {
  id: number; contractId: number; period: number; valuationDate: string; aum: string; evidence: string; createdAt: string;
}
export interface ClientFeeSummary {
  /** Verified unposted unpaid fee assessments only. */
  totalUnpaid: string;
  /** All negative cash balances, regardless of origin; totalOwed adds totalUnpaid. */
  totalOverdraft?: string; totalOwed?: string;
  accounts: { accountId: number; accountName?: string; unpaidTotal: string; unpaidCount: number; overdraft?: string; amountOwed?: string }[];
}
export interface FeePreview {
  enabled: boolean; timeZone: string; today: string; previewToken: string;
   charges: { enrollmentId: number | null; contractId?: number; kind?: "monthly" | "management" | "custom"; funding?: "cash_only" | "fee_overdraft"; accountId: number; userName: string; period: number; dueDate: string; total: string;
    outcome: "payable" | "unpaid" | "skipped"; reason: string | null }[];
}
export interface FeeRunResult { results: FeeAssessment[] }
export interface EnforceAccountsResult {
  enrolledCount: number;
  upgradedCount: number;
  retriedUnpaidCount: number;
  results: FeeAssessment[];
}

export function moneyToCents(value: string): bigint {
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) throw new Error("Invalid monetary precision");
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return negative ? -cents : cents;
}

// Ledger balances can retain fractional cents (for example investment sale proceeds).
// Floor only the spendable comparison value; never round or rewrite the stored balance.
// For a whole-cent fee, floor(balance * 100) >= feeCents is exactly equivalent to
// PostgreSQL's decimal comparison balance >= fee. Non-finite ledger values are ineligible.
export function availableCashCents(value: string): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return null;
  const fraction = match[3] || "";
  const cents = BigInt(match[2]) * 100n + BigInt((fraction + "00").slice(0, 2));
  return match[1] ? -cents - (/[1-9]/.test(fraction.slice(2)) ? 1n : 0n) : cents;
}
export function centsToMoney(cents: bigint): string {
  const negative = cents < 0n;
  const n = negative ? -cents : cents;
  return `${negative ? "-" : ""}${n / 100n}.${String(n % 100n).padStart(2, "0")}`;
}
export function formatFeeMoney(amount: string | number, currency = "CAD"): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "Unavailable";
  const code = (currency || "CAD").toUpperCase();
  try {
    return `${code} ${new Intl.NumberFormat("en-CA", { style: "currency", currency: code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
  } catch {
    return `${code} ${n.toFixed(2)}`;
  }
}
export function formatCAD(amount: string | number): string {
  return formatFeeMoney(amount, "CAD");
}

export function billingToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BILLING_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
export function validateBillingDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}
export function periodDate(anchor: string, period: number): string {
  if (!validateBillingDate(anchor) || !Number.isInteger(period) || period < 0) throw new Error("Invalid billing period");
  const [year, month, day] = anchor.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1 + period, 1));
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  start.setUTCDate(Math.min(day, lastDay));
  return start.toISOString().slice(0, 10);
}
export function monthsPerBillingCycle(frequency?: BillingFrequency | string | null): number {
  if (frequency === "quarterly") return 3;
  if (frequency === "annual") return 12;
  return 1;
}
export function scheduledPeriodDate(anchor: string, period: number, frequency?: BillingFrequency | string | null): string {
  if (frequency === "one_time") {
    return periodDate(anchor, period);
  }
  return periodDate(anchor, period * monthsPerBillingCycle(frequency));
}
export function firstPeriodOnOrAfter(anchor: string, date: string, frequency?: BillingFrequency | string | null): number {
  const step = monthsPerBillingCycle(frequency);
  const [y, m] = date.split("-").map(Number);
  const [ay, am] = anchor.split("-").map(Number);
  let period = Math.max(0, Math.floor(((y - ay) * 12 + m - am) / step));
  while (periodDate(anchor, period * step) < date) period++;
  return period;
}

export function annualDate(opening: string, period: number): string {
  return periodDate(opening, (period + 1) * 12);
}
export function managementDueDate(opening: string, period: number, frequency?: "monthly" | "quarterly" | "annual" | string | null): string {
  const step = frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : 12;
  return periodDate(opening, (period + 1) * step);
}
export function managementFee(
  aum: string,
  ratePercent: string,
  minimum: string,
  pricingModel: ContractPricingModel = "greater_of_aum_or_min",
  billingFrequency: "monthly" | "quarterly" | "annual" = "annual",
): string {
  const basisPoints = moneyToCents(ratePercent);
  const product = moneyToCents(aum) * basisPoints;
  const aumFee = (product + 5000n) / 10000n;
  const floor = moneyToCents(minimum);
  let annualCents: bigint;
  if (pricingModel === "flat_retainer") {
    annualCents = floor;
  } else if (pricingModel === "aum_percentage_only") {
    annualCents = aumFee;
  } else {
    annualCents = aumFee > floor ? aumFee : floor;
  }
  if (billingFrequency === "quarterly") {
    return centsToMoney((annualCents + 2n) / 4n);
  }
  if (billingFrequency === "monthly") {
    return centsToMoney((annualCents + 6n) / 12n);
  }
  return centsToMoney(annualCents);
}

import { z } from "zod";
import { BALANCE_CURRENCIES } from "./balance-currency";

// ── Standing Orders / Recurring Transfers ───────────────────────────────────
export const STANDING_FREQUENCIES = ["weekly", "biweekly", "monthly"] as const;
export type StandingFrequency = (typeof STANDING_FREQUENCIES)[number];

export const standingOrderCreateSchema = z.object({
  fromAccountId: z.coerce.number().int().positive(),
  toAccountId: z.coerce.number().int().positive(),
  amount: z.union([z.string(), z.number()]),
  frequency: z.enum(STANDING_FREQUENCIES),
  startDate: z.string().optional(),
  memo: z.string().trim().max(160).optional(),
}).strict();

export type StandingOrderRecord = {
  id: number;
  userId: number;
  fromAccountId: number;
  toAccountId: number;
  fromAccountLabel: string;
  toAccountLabel: string;
  currency: string;
  amount: string;
  frequency: StandingFrequency;
  status: "active" | "paused" | "cancelled";
  nextRunAt: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastError: string | null;
  runCount: number;
  memo: string | null;
  createdAt: string;
  updatedAt: string;
};

// ── Transaction Disputes & Compliance Flags ─────────────────────────────────
export const DISPUTE_CATEGORIES = [
  "unrecognized_transaction",
  "incorrect_amount",
  "duplicate_charge",
  "wire_recall_request",
  "other",
] as const;
export type DisputeCategory = (typeof DISPUTE_CATEGORIES)[number];

export const transactionDisputeCreateSchema = z.object({
  category: z.enum(DISPUTE_CATEGORIES),
  reason: z.string().trim().min(5, "Describe the issue in at least 5 characters").max(600),
}).strict();

export type TransactionDisputeRecord = {
  id: number;
  transactionId: number;
  userId: number;
  userName?: string;
  userEmail?: string;
  userClientRef?: string | null;
  category: DisputeCategory;
  reason: string;
  status: "open" | "under_review" | "resolved" | "dismissed";
  resolutionNote: string | null;
  reviewedByStaffName: string | null;
  reviewedAt: string | null;
  transactionAmount?: string | null;
  transactionDescription?: string | null;
  createdAt: string;
};

// ── Equity Orders (Limit / Stop / Market) & Watchlists & Tax Lots ───────────
export const ORDER_TYPES = ["market", "limit", "stop"] as const;
export type InvestmentOrderType = (typeof ORDER_TYPES)[number];

export const investmentOrderCreateSchema = z.object({
  accountId: z.coerce.number().int().positive(),
  symbol: z.string().trim().min(1).max(15),
  side: z.enum(["buy", "sell"]),
  orderType: z.enum(ORDER_TYPES),
  shares: z.coerce.number().positive(),
  limitPrice: z.coerce.number().positive().nullable().optional(),
  stopPrice: z.coerce.number().positive().nullable().optional(),
  timeInForce: z.enum(["gtc", "day"]).default("gtc"),
  costBasisMethod: z.enum(["fifo", "lifo", "average"]).default("fifo"),
}).strict();

export type InvestmentOrderRecord = {
  id: number;
  userId: number;
  accountId: number;
  accountLabel?: string;
  symbol: string;
  side: "buy" | "sell";
  orderType: InvestmentOrderType;
  shares: string;
  limitPrice: string | null;
  stopPrice: string | null;
  timeInForce: "gtc" | "day";
  costBasisMethod: "fifo" | "lifo" | "average";
  status: "open" | "executed" | "cancelled" | "expired";
  executedPrice: string | null;
  executedAt: string | null;
  transactionId: number | null;
  createdAt: string;
};

export type WatchlistItemRecord = {
  id: number;
  userId: number;
  symbol: string;
  targetAlertPrice: string | null;
  notes: string | null;
  createdAt: string;
};

export type TaxLotRecord = {
  id: number;
  userId: number;
  accountId: number;
  symbol: string;
  originalShares: string;
  remainingShares: string;
  costPerShare: string;
  currency: string;
  acquiredAt: string;
  realizedEvents: Array<{
    soldShares: string;
    proceedsPerShare: string;
    realizedPnl: string;
    method: string;
    soldAt: string;
  }>;
};

export type DividendDistributionRecord = {
  id: number;
  symbol: string;
  dividendPerShare: string;
  currency: string;
  exDate: string;
  memo: string | null;
  holdersCredited: number;
  totalAmountCredited: string;
  createdByStaffName: string | null;
  createdAt: string;
};

// ── Card Lifecycle (Activity, PIN, Shipping, Step-Up Reveal) ────────────────
export type CardShippingStatus = "ordered" | "produced" | "shipped" | "delivered" | "activated";

export type CardActivityRecord = {
  id: number;
  cardId: number;
  userId: number;
  merchant: string;
  category: string;
  amount: string;
  currency: string;
  status: "settled" | "pending" | "declined";
  createdAt: string;
};

// ── Beneficiaries, Authorized Viewers & Client Document Vault ───────────────
export const beneficiaryCreateSchema = z.object({
  accountId: z.coerce.number().int().positive().nullable().optional(),
  fullName: z.string().trim().min(2).max(120),
  relationship: z.string().trim().min(2).max(60),
  designation: z.enum(["primary", "contingent"]).default("primary"),
  allocationPercent: z.coerce.number().min(1).max(100),
  dateOfBirth: z.string().trim().max(30).optional(),
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
}).strict();

export type BeneficiaryRecord = {
  id: number;
  userId: number;
  accountId: number | null;
  accountLabel?: string | null;
  fullName: string;
  relationship: string;
  designation: "primary" | "contingent";
  allocationPercent: number;
  dateOfBirth: string | null;
  email: string | null;
  verificationStatus: "pending" | "verified";
  createdAt: string;
};

export const authorizedViewerCreateSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  relationship: z.string().trim().min(2).max(80),
  accessScope: z.enum(["read_only_statements", "full_read_only", "tax_advisor"]).default("read_only_statements"),
}).strict();

export type AuthorizedViewerRecord = {
  id: number;
  userId: number;
  fullName: string;
  email: string;
  relationship: string;
  accessScope: "read_only_statements" | "full_read_only" | "tax_advisor";
  status: "active" | "revoked";
  createdAt: string;
};

export type ClientDocumentRecord = {
  id: number;
  userId: number;
  accountId: number | null;
  title: string;
  category: "statement" | "tax_letter" | "wire_receipt" | "advisory" | "compliance";
  periodLabel: string | null;
  summary: string | null;
  documentPayload: Record<string, unknown>;
  uploadedByStaffName: string | null;
  createdAt: string;
};

// ── Payee Verification & Paper Statement Queue ──────────────────────────────
export type PaperStatementFulfillmentRecord = {
  id: number;
  userId: number;
  userName?: string;
  userEmail?: string;
  userClientRef?: string | null;
  accountId: number | null;
  periodLabel: string;
  deliveryMethod: "electronic" | "electronic_and_mail";
  status: "queued" | "generated" | "mailed";
  mailingAddressSummary: string | null;
  createdAt: string;
  fulfilledAt: string | null;
};

// ── Dual-Admin Sensitive Approvals & Scheduler Job Logs ─────────────────────
export type SensitiveActionKind =
  | "account_freeze"
  | "account_unfreeze"
  | "kyc_decision"
  | "currency_switch"
  | "fixed_term_early_release";

export type DualApprovalRequestRecord = {
  id: number;
  actionKind: SensitiveActionKind;
  targetUserId: number;
  targetUserName?: string;
  targetClientRef?: string | null;
  summary: string;
  payload: Record<string, unknown>;
  status: "pending_second_admin" | "approved" | "rejected";
  requestedByStaffId: number | null;
  requestedByStaffName: string;
  reviewedByStaffId: number | null;
  reviewedByStaffName: string | null;
  rejectionReason: string | null;
  createdAt: string;
  reviewedAt: string | null;
};

export type SchedulerJobRunRecord = {
  id: number;
  jobName: string;
  triggerSource: "scheduler" | "manual_admin";
  status: "completed" | "failed" | "skipped";
  itemsProcessed: number;
  summary: string;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string;
};

// ── Self-Service Forgot Password ────────────────────────────────────────────
export const forgotPasswordRequestSchema = z.object({
  clientRef: z.string().trim().min(2).max(64),
  email: z.string().trim().email().max(254),
}).strict();

export const forgotPasswordCompleteSchema = z.object({
  clientRef: z.string().trim().min(2).max(64),
  email: z.string().trim().email().max(254),
  resetCode: z.string().trim().min(4).max(32),
  totpCode: z.string().trim().max(32).optional(),
  newPassword: z.string().min(8, "Password must be at least 8 characters").max(128),
}).strict();

export const CURRENCY_LIST = BALANCE_CURRENCIES;

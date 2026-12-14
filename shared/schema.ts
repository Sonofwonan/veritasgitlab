import { pgTable, text, serial, integer, boolean, timestamp, numeric, pgEnum } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { relations, sql } from "drizzle-orm";
import { BALANCE_CURRENCIES } from "./balance-currency";

export const accountTypeEnum = pgEnum('account_type', [
  // Investment/Retirement accounts only
  'Brokerage Account',
  'Traditional IRA',
  'Roth IRA',
  '401(k) / 403(b)',
  '529 Savings Plan',
  'Trust Account',
]);
export const transactionTypeEnum = pgEnum('transaction_type', ['transfer', 'buy', 'sell', 'payment', 'withdrawal', 'fee', 'fee_refund']);
export const transactionStatusEnum = pgEnum('transaction_status', ['completed', 'pending', 'failed']);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  clientRef: text("client_ref").unique(),
  displayCurrency: text("display_currency", { enum: BALANCE_CURRENCIES }).notNull().default("CAD"),
  debtClearanceRequired: boolean("debt_clearance_required").notNull().default(false),
  debtPaymentAccountId: integer("debt_payment_account_id"),
  debtPaymentConfirmedAt: timestamp("debt_payment_confirmed_at"),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  password: text("password").notNull(),
  phoneNumber: text("phone_number"),
  avatarUrl: text("avatar_url"),
  twoFactorEnabled: boolean("two_factor_enabled").default(false),
  marketingEmails: boolean("marketing_emails").default(true),
  securityAlerts: boolean("security_alerts").default(true),
  theme: text("theme").default("light"),
  loginRestricted: boolean("login_restricted").default(false),
  loginRestrictionMessage: text("login_restriction_message"),
  accountFrozen: boolean("account_frozen").default(false),
  freezeReason: text("freeze_reason"),
  frozenAt: timestamp("frozen_at"),
  initialDepositStatus: text("initial_deposit_status", { enum: ["required", "pending_review", "completed"] }).notNull().default("completed"),
  selectedInitialDeposit: text("selected_initial_deposit"),
  advisorNotes: text("advisor_notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Presentation designations are independent of financial and fee-plan records.
export const clientDisplayCurrencyAudit = pgTable("client_display_currency_audit", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  actor: text("actor").notNull(),
  previousCurrency: text("previous_currency", { enum: BALANCE_CURRENCIES }).notNull(),
  displayCurrency: text("display_currency", { enum: BALANCE_CURRENCIES }).notNull(),
  reason: text("reason").notNull(),
  confirmed: boolean("confirmed").notNull(),
  presentationOnly: boolean("presentation_only").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const accounts = pgTable("accounts", {
  id: serial("id").primaryKey(),
  accountNumber: text("account_number").notNull().unique().default(sql`'4018' || lpad((abs(('x' || substr(md5(gen_random_uuid()::text), 1, 10))::bit(40)::bigint) % 100000000)::text, 8, '0')`),
  userId: integer("user_id").notNull(),
  accountType: text("account_type").notNull(),
  ownershipStructure: text("ownership_structure"),
  displayName: text("display_name"),
  balance: numeric("balance").notNull().default("0"),
  currency: text("currency", { enum: BALANCE_CURRENCIES }),
  isHiddenFromClient: boolean("is_hidden_from_client").notNull().default(false),
  isFrozen: boolean("is_frozen").notNull().default(false),
  blockOutgoingTransfers: boolean("block_outgoing_transfers").notNull().default(false),
  blockTrading: boolean("block_trading").notNull().default(false),
  statusNote: text("status_note"),
  isDemo: boolean("is_demo").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const transactions = pgTable("transactions", {
  id: serial("id").primaryKey(),
  fromAccountId: integer("from_account_id"),
  toAccountId: integer("to_account_id"),
  payeeId: integer("payee_id"),
  amount: numeric("amount").notNull(),
  description: text("description"),
  transactionType: transactionTypeEnum("transaction_type").notNull(),
  status: transactionStatusEnum("status").notNull().default('completed'),
  cashDebitDeferred: boolean("cash_debit_deferred").notNull().default(false),
  entryOrigin: text("entry_origin").notNull().default('client'),
  createdByStaffId: integer("created_by_staff_id"),
  createdByStaffName: text("created_by_staff_name"),
  approvedByStaffId: integer("approved_by_staff_id"),
  approvedByStaffName: text("approved_by_staff_name"),
  approvedAt: timestamp("approved_at"),
  evidenceRef: text("evidence_ref"),
  auditReason: text("audit_reason"),
  reversalOfTransactionId: integer("reversal_of_transaction_id"),
  replacesTransactionId: integer("replaces_transaction_id"),
  adminNotes: text("admin_notes"),
  isDemo: boolean("is_demo").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const staffAdmins = pgTable("staff_admins", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  createdByStaffId: integer("created_by_staff_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const adminPostingRequests = pgTable("admin_posting_requests", {
  id: serial("id").primaryKey(),
  actionKind: text("action_kind").notNull(), // 'posting' | 'reversal'
  postingType: text("posting_type").notNull(), // 'deposit' | 'transfer' | 'reversal' | 'reversal_and_replacement'
  transactionType: text("transaction_type").notNull().default("transfer"),
  clientUserId: integer("client_user_id").notNull(),
  fromAccountId: integer("from_account_id"),
  toAccountId: integer("to_account_id"),
  amount: numeric("amount").notNull(),
  effectiveDate: timestamp("effective_date").notNull(),
  reason: text("reason").notNull(),
  evidenceRef: text("evidence_ref").notNull(),
  description: text("description"),
  targetTransactionId: integer("target_transaction_id"),
  replacementPayload: text("replacement_payload"),
  status: text("status").notNull().default("pending_second_admin"), // pending_second_admin | approved | rejected
  createdByStaffId: integer("created_by_staff_id").notNull(),
  createdByStaffUsername: text("created_by_staff_username").notNull(),
  createdByStaffName: text("created_by_staff_name").notNull(),
  reviewedByStaffId: integer("reviewed_by_staff_id"),
  reviewedByStaffUsername: text("reviewed_by_staff_username"),
  reviewedByStaffName: text("reviewed_by_staff_name"),
  reviewedAt: timestamp("reviewed_at"),
  rejectionReason: text("rejection_reason"),
  postedTransactionId: integer("posted_transaction_id"),
  reversalTransactionId: integer("reversal_transaction_id"),
  replacementTransactionId: integer("replacement_transaction_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const transactionAuditTrail = pgTable("transaction_audit_trail", {
  id: serial("id").primaryKey(),
  transactionId: integer("transaction_id"),
  postingRequestId: integer("posting_request_id"),
  entryOrigin: text("entry_origin").notNull(), // 'client' | 'staff'
  action: text("action").notNull(),
  actorType: text("actor_type").notNull(), // 'client' | 'staff' | 'system'
  actorStaffId: integer("actor_staff_id"),
  actorName: text("actor_name").notNull(),
  reason: text("reason").notNull(),
  evidenceRef: text("evidence_ref"),
  metadata: text("metadata"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const payees = pgTable("payees", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  accountNumber: text("account_number"),
  routingNumber: text("routing_number"),
  bankName: text("bank_name"),
  country: text("country"),
  currency: text("currency"),
  type: text("type").notNull().default("individual"), // individual, business
  addressLine1: text("address_line_1"),
  addressLine2: text("address_line_2"),
  city: text("city"),
  stateProvince: text("state_province"),
  postalCode: text("postal_code"),
  businessRegistrationId: text("business_registration_id"),
  contactPerson: text("contact_person"),
  status: text("status").notNull().default("pending_approval"), // pending_approval | approved | rejected
  adminNotes: text("admin_notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const investments = pgTable("investments", {
  id: serial("id").primaryKey(),
  accountId: integer("account_id").notNull(),
  symbol: text("symbol").notNull(),
  shares: numeric("shares").notNull(),
  purchasePrice: numeric("purchase_price").notNull(),
  currentPrice: numeric("current_price"), // For tracking current value
  fixedTermProductId: integer("fixed_term_product_id"),
  fixedTermLabel: text("fixed_term_label"),
  fixedTermMonths: integer("fixed_term_months"),
  fixedTermApy: numeric("fixed_term_apy"),
  fixedTermStartDate: timestamp("fixed_term_start_date"),
  fixedTermMaturityDate: timestamp("fixed_term_maturity_date"),
  fixedTermLocked: boolean("fixed_term_locked").notNull().default(false),
  fixedTermAdminNotes: text("fixed_term_admin_notes"),
  fixedTermAgreedAt: timestamp("fixed_term_agreed_at"),
  earlyReleaseStatus: text("early_release_status").notNull().default("none"), // none | requested | approved | declined
  earlyReleaseReason: text("early_release_reason"),
  earlyReleaseRequestedAt: timestamp("early_release_requested_at"),
  earlyReleaseReviewedAt: timestamp("early_release_reviewed_at"),
  earlyReleaseReviewedBy: text("early_release_reviewed_by"),
  earlyReleaseDecisionReason: text("early_release_decision_reason"),
  earlyWithdrawalAllowed: boolean("early_withdrawal_allowed").notNull().default(true),
  earlyPenaltyPercent: numeric("early_penalty_percent").notNull().default("2.50"),
  earlyReleasePenaltyWaived: boolean("early_release_penalty_waived").notNull().default(false),
  earlyReleasePenaltyAmount: numeric("early_release_penalty_amount"),
  earlyReleasePenaltyCurrency: text("early_release_penalty_currency"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const usersRelations = relations(users, ({ many }) => ({
  accounts: many(accounts),
}));

export const accountsRelations = relations(accounts, ({ one, many }) => ({
  user: one(users, {
    fields: [accounts.userId],
    references: [users.id],
  }),
  investments: many(investments),
  outgoingTransactions: many(transactions, { relationName: 'fromAccount' }),
  incomingTransactions: many(transactions, { relationName: 'toAccount' }),
}));

export const payeesRelations = relations(payees, ({ one, many }) => ({
  user: one(users, {
    fields: [payees.userId],
    references: [users.id],
  }),
  transactions: many(transactions, { relationName: 'payee' }),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  fromAccount: one(accounts, {
    fields: [transactions.fromAccountId],
    references: [accounts.id],
    relationName: 'fromAccount'
  }),
  toAccount: one(accounts, {
    fields: [transactions.toAccountId],
    references: [accounts.id],
    relationName: 'toAccount'
  }),
  payee: one(payees, {
    fields: [transactions.payeeId],
    references: [payees.id],
    relationName: 'payee'
  }),
}));

export const investmentsRelations = relations(investments, ({ one }) => ({
  account: one(accounts, {
    fields: [investments.accountId],
    references: [accounts.id],
  }),
}));

export const institutionalTransfers = pgTable("institutional_transfers", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  accountId: integer("account_id"),
  institutionName: text("institution_name").notNull(),
  institutionCountry: text("institution_country"), // nullable for legacy requests
  destinationDetails: text("destination_details"),
  institutionAccountNumber: text("institution_account_number").notNull(),
  accountType: text("account_type").notNull(),
  transferType: text("transfer_type").notNull(), // "cash" | "in-kind"
  transferScope: text("transfer_scope").notNull(), // "full" | "partial" | "full-portfolio"
  partialAmount: numeric("partial_amount"),
  portfolioSnapshot: text("portfolio_snapshot"), // JSON array of accounts for full-portfolio transfers
  accountHolderType: text("account_holder_type"), // "own" | "other"
  accountHolderName: text("account_holder_name"), // name if "other"
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  estimatedCompletionDate: timestamp("estimated_completion_date"),
  adminNotes: text("admin_notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type InstitutionalTransfer = typeof institutionalTransfers.$inferSelect;
export const insertInstitutionalTransferSchema = createInsertSchema(institutionalTransfers).omit({
  id: true, createdAt: true, status: true, estimatedCompletionDate: true, adminNotes: true,
});
export type InsertInstitutionalTransfer = z.infer<typeof insertInstitutionalTransferSchema>;

export const applications = pgTable("applications", {
  id: serial("id").primaryKey(),
  fullName: text("full_name").notNull(),
  email: text("email").notNull(),
  phone: text("phone").notNull(),
  dateOfBirth: text("date_of_birth").notNull(),
  nationality: text("nationality"),
  address: text("address"),
  city: text("city"),
  country: text("country"),
  employmentStatus: text("employment_status"),
  annualIncome: text("annual_income"),
  investmentExperience: text("investment_experience"),
  riskTolerance: text("risk_tolerance"),
  investmentGoal: text("investment_goal"),
  initialDeposit: text("initial_deposit"),
  sourceOfFunds: text("source_of_funds"),
  preferredCurrency: text("preferred_currency").default("CAD"),
  password: text("password"),
  status: text("status").notNull().default("pending"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type Application = typeof applications.$inferSelect;
export const insertApplicationSchema = createInsertSchema(applications).omit({ id: true, createdAt: true, status: true, notes: true });
export type InsertApplication = z.infer<typeof insertApplicationSchema>;

export const accountSetupTokens = pgTable("account_setup_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  purpose: text("purpose").notNull().default("activation"),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const accountOpeningRequests = pgTable("account_opening_requests", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  accountType: text("account_type").notNull(),
  requestedDisplayName: text("requested_display_name"),
  ownershipStructure: text("ownership_structure").notNull(),
  investmentObjective: text("investment_objective").notNull(),
  riskTolerance: text("risk_tolerance").notNull(),
  fundingSource: text("funding_source").notNull(),
  expectedInitialFunding: text("expected_initial_funding").notNull(),
  jurisdiction: text("jurisdiction").notNull(),
  additionalNotes: text("additional_notes"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  adminNotes: text("admin_notes"),
  createdAccountId: integer("created_account_id"),
  reviewedByStaffName: text("reviewed_by_staff_name"),
  reviewedAt: timestamp("reviewed_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type AccountOpeningRequest = typeof accountOpeningRequests.$inferSelect;
export const insertAccountOpeningRequestSchema = createInsertSchema(accountOpeningRequests).omit({
  id: true,
  userId: true,
  status: true,
  adminNotes: true,
  createdAccountId: true,
  reviewedByStaffName: true,
  reviewedAt: true,
  createdAt: true,
});
export type InsertAccountOpeningRequest = z.infer<typeof insertAccountOpeningRequestSchema>;

export const insertUserSchema = createInsertSchema(users, {
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.string().email("Invalid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
}).omit({ id: true, createdAt: true });
export const insertAccountSchema = createInsertSchema(accounts, {
  userId: z.number().optional(),
  balance: z.string().min(1, "Initial deposit is required").refine((val) => Number.isFinite(Number(val)) && Number(val) >= 0, "Initial deposit must be a finite amount of at least 0"),
}).omit({ id: true, createdAt: true, accountNumber: true });
export const insertPayeeSchema = createInsertSchema(payees).omit({ id: true, createdAt: true });
export const insertTransactionSchema = createInsertSchema(transactions).omit({ id: true, createdAt: true, cashDebitDeferred: true });
export const insertInvestmentSchema = createInsertSchema(investments).omit({ id: true, createdAt: true });

export type User = typeof users.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Payee = typeof payees.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type Investment = typeof investments.$inferSelect;

export type InsertUser = z.infer<typeof insertUserSchema>;
export type InsertAccount = z.infer<typeof insertAccountSchema>;
export type InsertPayee = z.infer<typeof insertPayeeSchema>;
export type InsertTransaction = z.infer<typeof insertTransactionSchema>;
export type InsertInvestment = z.infer<typeof insertInvestmentSchema>;

export const platformSettings = pgTable("platform_settings", {
  id: integer("id").primaryKey().default(1),
  settingsJson: text("settings_json").notNull(),
  updatedByStaffName: text("updated_by_staff_name"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const clientControls = pgTable("client_controls", {
  userId: integer("user_id").primaryKey(),
  featuresJson: text("features_json").notNull(),
  noticeJson: text("notice_json").notNull(),
  updatedByStaffName: text("updated_by_staff_name"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const clientCards = pgTable("client_cards", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  accountId: integer("account_id"),
  cardKind: text("card_kind").notNull().default("virtual"),
  label: text("label").notNull(),
  last4: text("last4").notNull(),
  expiry: text("expiry").notNull(),
  network: text("network").notNull().default("Visa"),
  status: text("status").notNull().default("active"),
  fraudProtection: boolean("fraud_protection").notNull().default(true),
  dailyLimit: numeric("daily_limit").notNull().default("10000"),
  onlinePayments: boolean("online_payments").notNull().default(true),
  internationalSpend: boolean("international_spend").notNull().default(true),
  adminNotes: text("admin_notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const fixedTermProducts = pgTable("fixed_term_products", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  category: text("category").notNull().default("term_deposit"),
  termMonths: integer("term_months").notNull(),
  apyPercent: numeric("apy_percent").notNull(),
  compounding: text("compounding").notNull().default("annual"),
  payoutFrequency: text("payout_frequency").notNull().default("at_maturity"),
  currency: text("currency").notNull().default("MULTI"),
  minAmount: numeric("min_amount").notNull().default("1000"),
  maxAmount: numeric("max_amount"),
  earlyWithdrawalAllowed: boolean("early_withdrawal_allowed").notNull().default(false),
  earlyPenaltyPercent: numeric("early_penalty_percent").notNull().default("2.50"),
  autoRenewAllowed: boolean("auto_renew_allowed").notNull().default(true),
  riskRating: text("risk_rating").notNull().default("Low"),
  summary: text("summary").notNull(),
  agreementText: text("agreement_text").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(100),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const fixedTermPositions = pgTable("fixed_term_positions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  accountId: integer("account_id"),
  productId: integer("product_id"),
  productName: text("product_name").notNull(),
  category: text("category").notNull().default("term_deposit"),
  currency: text("currency").notNull().default("CAD"),
  principalAmount: numeric("principal_amount").notNull(),
  apyPercent: numeric("apy_percent").notNull(),
  termMonths: integer("term_months").notNull(),
  compounding: text("compounding").notNull().default("annual"),
  payoutOverride: numeric("payout_override"),
  earlyWithdrawalAllowed: boolean("early_withdrawal_allowed").notNull().default(false),
  earlyPenaltyPercent: numeric("early_penalty_percent").notNull().default("2.50"),
  autoRenew: boolean("auto_renew").notNull().default(false),
  lockedByAdmin: boolean("locked_by_admin").notNull().default(false),
  status: text("status").notNull().default("active"),
  startDate: timestamp("start_date").notNull().defaultNow(),
  maturityDate: timestamp("maturity_date").notNull(),
  redeemedAt: timestamp("redeemed_at"),
  redeemedAmount: numeric("redeemed_amount"),
  sourceTransactionId: integer("source_transaction_id"),
  payoutTransactionId: integer("payout_transaction_id"),
  agreementAcceptedAt: timestamp("agreement_accepted_at"),
  agreementSnapshot: text("agreement_snapshot"),
  earlyExitReason: text("early_exit_reason"),
  earlyExitRequestedAt: timestamp("early_exit_requested_at"),
  adminNotes: text("admin_notes"),
  createdByStaffName: text("created_by_staff_name"),
  updatedByStaffName: text("updated_by_staff_name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export * from "./fee-schema";

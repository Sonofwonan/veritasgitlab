export function accountLabel(account: { accountType: string; displayName?: string | null }) {
  return account.displayName || account.accountType;
}

// Combined debt includes all overdrafts plus unposted unpaid fee assessments.
// A balance or past fee charge alone cannot establish the origin of current debt.
// Reserve fee-specific wording for verified fee records, not combined balances.
export const TOTAL_OWED_LABEL = "Total owed";

export type CashPosting = {
  accountId: number;
  accountName: string;
  accountNumber: string;
  balanceAfter: string;
  currency?: string | null;
};

export type TransactionWithCashPostings<T extends object = Record<string, unknown>> = T & {
  cashPostings?: CashPosting[];
};

export function maskAccountNumber(value?: string | null) {
  if (!value?.trim()) return "Account number unavailable";
  const normalized = value.trim();
  const suffix = normalized.replace(/\W/g, "").slice(-4);
  return suffix ? `•••• ${suffix}` : "••••";
}

// Statement dates are Toronto calendar dates, independent of the viewer's timezone.
export function transactionDate(value: string | Date, withTime = false) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto", year: "numeric", month: "long", day: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } as const : {}),
  }).format(new Date(value));
}

export const ADMIN_TRANSACTION_TYPES = [
  { value: "transfer", label: "Transfer" },
  { value: "payment", label: "External Wire / Payment" },
  { value: "withdrawal", label: "Withdrawal" },
  { value: "buy", label: "Investment Buy" },
  { value: "sell", label: "Investment Sell" },
  { value: "fee", label: "Service Fee" },
  { value: "fee_refund", label: "Fee Refund" },
] as const;

export type AdminTransactionType = (typeof ADMIN_TRANSACTION_TYPES)[number]["value"];

const TRANSACTION_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  ADMIN_TRANSACTION_TYPES.map((t) => [t.value, t.label]),
);

export function transactionTypeLabel(value?: string | null): string {
  if (!value) return "Transfer";
  return TRANSACTION_TYPE_LABELS[value] ?? value.replace(/_/g, " ");
}

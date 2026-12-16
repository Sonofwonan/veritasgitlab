import { Link } from "wouter";
import type { FundsAccess } from "@shared/funds-access";

export function DebtRestrictionStatus({ requiresPayment, data, error, retry }: {
  requiresPayment: boolean; data?: FundsAccess; error?: boolean; retry?: () => void;
}) {
  if (!requiresPayment) return null;
  // Failures or legacy policies lacking admin provenance do not establish a reason.
  if (error || !data) {
    return <div role="status" data-testid="debt-restriction-unavailable"
      className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card px-4 py-3 text-xs text-muted-foreground">
      {error ? "We couldn't check access to your funds. Please retry." : "Checking access to your funds…"}
      {error && <button type="button" onClick={retry} className="ml-2 min-h-11 underline">Retry</button>}
    </div>;
  }
  if (!data.locked || !data.debtRestrictionConfirmed) return null;
  return <div role="status" data-testid="debt-restriction-status"
    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300/70 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 text-sm text-foreground">
    <span>Transfers and investing are on hold. Please contact your advisor about your account payment.</span>
    <Link href="/accounts" className="text-xs font-semibold text-primary hover:underline whitespace-nowrap shrink-0">
      Review &amp; Settle Fees
    </Link>
  </div>;
}

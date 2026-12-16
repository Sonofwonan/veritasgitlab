import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Info, FileDown, XCircle, AlertTriangle, CheckCircle2, Clock, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatBalance, transactionDescription, type BalanceCurrency } from "@shared/balance-currency";
import { transactionDate, type CashPosting } from "@shared/account-display";
import { downloadWireReceiptPdf } from "@/lib/pdf-documents";
import { useToast } from "@/hooks/use-toast";

export interface TransactionDetailItem {
  id: number;
  fromAccountId: number | null;
  toAccountId: number | null;
  amount: string | number;
  description: string | null;
  transactionType?: string;
  status: string;
  createdAt: string | Date | null;
  cashPostings?: CashPosting[];
  fxRate?: string | null;
  fxFromCurrency?: string | null;
  fxToCurrency?: string | null;
  fxCreditedAmount?: string | null;
}

const DISPUTE_CATEGORIES = [
  { value: "unrecognized_transaction", label: "Unrecognized activity" },
  { value: "duplicate_charge", label: "Duplicate debit or charge" },
  { value: "incorrect_amount", label: "Incorrect transfer amount" },
  { value: "wire_recall_request", label: "Wire recall / settlement delay" },
  { value: "other", label: "Other compliance inquiry" },
] as const;

export function TransactionDetailModal({
  transaction,
  open,
  onOpenChange,
  holderName,
  accountLabelText,
  currency,
  displayAmount,
  scopedAccountId,
  hideBalances = false,
}: {
  transaction: TransactionDetailItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  holderName: string;
  accountLabelText: string;
  currency: BalanceCurrency;
  displayAmount: string;
  scopedAccountId?: number;
  hideBalances?: boolean;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeCategory, setDisputeCategory] = useState<string>(DISPUTE_CATEGORIES[0].value);
  const [disputeDetails, setDisputeDetails] = useState("");

  const cancelMutation = useMutation({
    mutationFn: async (txnId: number) => {
      const res = await fetch(`/api/transactions/${txnId}/cancel`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || "Unable to cancel transfer");
      return body;
    },
    onSuccess: () => {
      toast({ title: "Transfer cancelled", description: "Funds have been released back to your source account." });
      void queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/accounts"] });
      onOpenChange(false);
    },
    onError: (err: Error) => {
      toast({ title: "Cancellation failed", description: err.message, variant: "destructive" });
    },
  });

  const disputeMutation = useMutation({
    mutationFn: async (txnId: number) => {
      const label = DISPUTE_CATEGORIES.find((c) => c.value === disputeCategory)?.label ?? "Compliance inquiry";
      const res = await fetch(`/api/transactions/${txnId}/dispute`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: disputeCategory,
          reason: disputeDetails.trim().length >= 5
            ? disputeDetails.trim()
            : `${label} — flagged for compliance review`,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || "Unable to submit dispute");
      return body;
    },
    onSuccess: () => {
      toast({
        title: "Dispute flagged for compliance",
        description: "Our Private Client Operations desk has logged your inquiry.",
      });
      setDisputeOpen(false);
      setDisputeDetails("");
    },
    onError: (err: Error) => {
      toast({ title: "Dispute failed", description: err.message, variant: "destructive" });
    },
  });

  if (!transaction) return null;

  const statusLower = String(transaction.status || "pending").toLowerCase();
  const isCompleted = statusLower === "completed";
  const isFailed = statusLower === "failed" || statusLower === "cancelled";
  const isPending = statusLower === "pending";

  const steps = [
    { label: "Submitted", done: true },
    { label: "Compliance Review", done: isCompleted || isFailed || isPending, active: isPending },
    { label: "Clearing & FX", done: isCompleted },
    { label: isFailed ? (statusLower === "cancelled" ? "Cancelled" : "Declined") : "Settled", done: isCompleted, failed: isFailed },
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setDisputeOpen(false);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90dvh] max-w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-lg border-slate-200 dark:border-border bg-white dark:bg-card">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-sans font-semibold text-xl">
            <Info className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
            Transaction Provenance &amp; Settlement
          </DialogTitle>
          <DialogDescription className="text-xs font-mono">
            Reference #VW-TXN-{String(transaction.id).padStart(8, "0")}
          </DialogDescription>
        </DialogHeader>

        {/* Settlement Timeline */}
        <div className="rounded-md border border-slate-200 dark:border-border bg-slate-50/80 dark:bg-muted/20 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-muted-foreground mb-2.5">
            Clearing &amp; Settlement Timeline
          </p>
          <div className="grid grid-cols-4 gap-2">
            {steps.map((s) => (
              <div key={s.label} className="space-y-1">
                <div className="flex items-center gap-1.5">
                  {s.failed ? (
                    <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                  ) : s.done && !s.active ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  ) : s.active ? (
                    <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                  ) : (
                    <span className="h-3 w-3 rounded-full border border-slate-300 dark:border-border shrink-0" />
                  )}
                  <span className={cn(
                    "text-[11px] font-medium leading-tight",
                    s.failed
                      ? "text-rose-700 dark:text-rose-400"
                      : s.done
                        ? "text-slate-900 dark:text-foreground"
                        : "text-slate-400 dark:text-muted-foreground",
                  )}>
                    {s.label}
                  </span>
                </div>
                <div className={cn(
                  "h-1 rounded-full",
                  s.failed
                    ? "bg-rose-500"
                    : s.done && !s.active
                      ? "bg-emerald-600"
                      : s.active
                        ? "bg-amber-500"
                        : "bg-slate-200 dark:bg-border",
                )} />
              </div>
            ))}
          </div>
        </div>

        <div className="min-w-0 divide-y divide-slate-100 dark:divide-border py-1">
          <div className="flex min-w-0 flex-col gap-1 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <span className="shrink-0 text-xs text-slate-500 dark:text-muted-foreground">Description</span>
            <span className="break-words text-sm font-medium sm:text-right">
              {transactionDescription(transaction.description, currency, transaction.transactionType)}
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="shrink-0 text-xs text-slate-500 dark:text-muted-foreground">Account</span>
            <span className="break-words text-xs font-medium sm:text-right">{accountLabelText}</span>
          </div>
          <div className="flex min-w-0 flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="shrink-0 text-xs text-slate-500 dark:text-muted-foreground">Amount</span>
            <span className={cn(
              "whitespace-nowrap font-sans text-base font-semibold tabular-nums sm:text-right",
              isPending ? "text-amber-700 dark:text-amber-300" : isFailed ? "text-rose-700 dark:text-rose-400" : "text-slate-900 dark:text-foreground",
            )}>
              {displayAmount}
            </span>
          </div>
          {!hideBalances && (transaction.cashPostings || [])
            .filter((p) => (scopedAccountId ? p.accountId === scopedAccountId : true))
            .map((posting) => (
              <div key={posting.accountId} className="flex min-w-0 flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <span className="shrink-0 text-xs text-slate-500 dark:text-muted-foreground">
                  Balance after ({posting.accountName || `Acct #${posting.accountId}`})
                </span>
                <span className="font-sans text-sm font-semibold tabular-nums sm:text-right">
                  {formatBalance(posting.balanceAfter, currency)}
                </span>
              </div>
            ))}
          {transaction.fxRate && transaction.fxFromCurrency && transaction.fxToCurrency && (
            <div className="flex min-w-0 flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span className="shrink-0 text-xs text-slate-500 dark:text-muted-foreground">FX Conversion</span>
              <span className="font-mono text-xs sm:text-right">
                1 {transaction.fxFromCurrency} = {transaction.fxRate} {transaction.fxToCurrency}
                {transaction.fxCreditedAmount ? ` (${transaction.fxCreditedAmount} ${transaction.fxToCurrency})` : ""}
              </span>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="shrink-0 text-xs text-slate-500 dark:text-muted-foreground">Status</span>
            <span className={cn(
              "text-xs font-semibold capitalize",
              isCompleted ? "text-emerald-700 dark:text-emerald-400" : isFailed ? "text-rose-700 dark:text-rose-400" : "text-amber-700 dark:text-amber-400",
            )}>
              {transaction.status}
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="shrink-0 text-xs text-slate-500 dark:text-muted-foreground">Timestamp</span>
            <span className="font-sans tabular-nums text-xs sm:text-right">
              {transaction.createdAt ? transactionDate(transaction.createdAt, true) : "—"}
            </span>
          </div>
        </div>

        {disputeOpen && (
          <div className="space-y-3 rounded-md border border-amber-300/70 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/20 p-3.5">
            <p className="text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5" />
              Flag Transaction for Compliance Review
            </p>
            <select
              value={disputeCategory}
              onChange={(e) => setDisputeCategory(e.target.value)}
              className="w-full h-9 rounded-md border border-slate-300 dark:border-border bg-white dark:bg-background px-2.5 text-xs"
            >
              {DISPUTE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
            <Textarea
              value={disputeDetails}
              onChange={(e) => setDisputeDetails(e.target.value)}
              placeholder="Provide context for our compliance officer (optional)..."
              rows={2}
              className="text-xs bg-white dark:bg-background"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setDisputeOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={disputeMutation.isPending}
                onClick={() => disputeMutation.mutate(transaction.id)}
                data-testid="submit-dispute-btn"
              >
                {disputeMutation.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                Submit Flag
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              data-testid="download-wire-receipt-btn"
              onClick={() =>
                downloadWireReceiptPdf(
                  {
                    id: transaction.id,
                    transactionType: transaction.transactionType || "transfer",
                    status: transaction.status,
                    amount: String(transaction.amount),
                    description: transactionDescription(transaction.description, currency, transaction.transactionType),
                    createdAt: transaction.createdAt ? new Date(transaction.createdAt).toISOString() : new Date().toISOString(),
                    fromAccountId: transaction.fromAccountId,
                    toAccountId: transaction.toAccountId,
                    currency,
                    fxRate: transaction.fxRate,
                    fxFromCurrency: transaction.fxFromCurrency,
                    fxToCurrency: transaction.fxToCurrency,
                    fxCreditedAmount: transaction.fxCreditedAmount,
                  },
                  holderName,
                  accountLabelText,
                )
              }
            >
              <FileDown className="h-3.5 w-3.5" />
              Wire Receipt PDF
            </Button>
            {isPending && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                disabled={cancelMutation.isPending}
                onClick={() => cancelMutation.mutate(transaction.id)}
                data-testid="cancel-pending-txn-btn"
              >
                {cancelMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
                Cancel Pending Transfer
              </Button>
            )}
            {!disputeOpen && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 text-xs text-amber-700 dark:text-amber-300"
                onClick={() => setDisputeOpen(true)}
                data-testid="open-dispute-btn"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                Flag / Dispute
              </Button>
            )}
          </div>
          <Button
            type="button"
            onClick={() => onOpenChange(false)}
            className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md text-xs"
          >
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Clock, FileText, XCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { generateWireReceiptPdf, triggerPdfDownload } from "@/lib/pdf-generator";
import { cn } from "@/lib/utils";
import { accountCurrency, formatBalance, transactionDescription, type BalanceCurrency } from "@shared/balance-currency";
import { accountLabel, transactionDate, type CashPosting } from "@shared/account-display";

export type DetailTransaction = {
  id: number;
  fromAccountId: number | null;
  toAccountId: number | null;
  amount: string | number;
  description: string | null;
  transactionType?: string;
  status: string;
  createdAt: string | Date | null;
  cashPostings?: CashPosting[];
};

export type DisputeRecord = {
  id: number;
  transactionId: number;
  userId: number;
  category: string;
  reason: string;
  status: string;
  adminNotes: string | null;
  reviewedByStaffName: string | null;
  reviewedAt: string | null;
  createdAt: string;
};

const DISPUTE_CATEGORY_LABELS: Record<string, string> = {
  unauthorized: "Unauthorized activity",
  incorrect_amount: "Incorrect amount",
  duplicate: "Duplicate posting",
  settlement_delay: "Settlement delay",
  other: "Other inquiry",
};

export function TransactionDetailDialog({
  transaction,
  onClose,
  onTransactionUpdated,
  accountById,
  user,
  dispute,
  canExportStatements,
  canDisputeTransactions,
  forceHideBalances,
  focusAccountId,
}: {
  transaction: DetailTransaction | null;
  onClose: () => void;
  onTransactionUpdated?: (updated: DetailTransaction) => void;
  accountById: Map<number, any>;
  user: any;
  dispute?: DisputeRecord;
  canExportStatements: boolean;
  canDisputeTransactions: boolean;
  forceHideBalances: boolean;
  focusAccountId?: number;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [disputeCategory, setDisputeCategory] = useState("unauthorized");
  const [disputeReason, setDisputeReason] = useState("");

  const cancelMutation = useMutation({
    mutationFn: async (txnId: number) => {
      const res = await apiRequest("POST", `/api/transactions/${txnId}/cancel`, {});
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/accounts"] });
      if (focusAccountId) {
        queryClient.invalidateQueries({ queryKey: ["/api/accounts", focusAccountId, "transactions"] });
      }
      if (data?.transaction && onTransactionUpdated) {
        onTransactionUpdated(data.transaction);
      }
      toast({
        title: "Transfer cancelled",
        description: "The pending outgoing transfer has been cancelled prior to settlement.",
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Cancellation failed",
        description: err.message.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    },
  });

  const disputeMutation = useMutation({
    mutationFn: async ({ txnId, category, reason }: { txnId: number; category: string; reason: string }) => {
      const res = await apiRequest("POST", `/api/transactions/${txnId}/dispute`, { category, reason });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/transactions/disputes"] });
      setDisputeReason("");
      toast({
        title: "Dispute submitted",
        description: "Our compliance desk has recorded your inquiry for review.",
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Could not file dispute",
        description: err.message.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    },
  });

  const fromAcc = transaction?.fromAccountId != null ? accountById.get(transaction.fromAccountId) : undefined;
  const toAcc = transaction?.toAccountId != null ? accountById.get(transaction.toAccountId) : undefined;
  const selectedCurrency: BalanceCurrency = accountCurrency(
    focusAccountId ? accountById.get(focusAccountId) ?? fromAcc ?? toAcc : fromAcc ?? toAcc,
    user,
  );
  const isOutgoing = transaction?.fromAccountId != null && accountById.has(transaction.fromAccountId);

  const handleDownloadReceipt = () => {
    if (!transaction) return;
    const blob = generateWireReceiptPdf({
      clientName: user?.name || "Veritas Client",
      clientRef: user?.clientRef ?? null,
      transactionId: transaction.id,
      transactionType: transaction.transactionType || "transfer",
      status: transaction.status,
      amount: transaction.amount,
      currency: selectedCurrency,
      description: transactionDescription(transaction.description, selectedCurrency, transaction.transactionType),
      fromAccountLabel: fromAcc ? accountLabel(fromAcc) : undefined,
      toAccountLabel: toAcc ? accountLabel(toAcc) : undefined,
      createdAt: transaction.createdAt,
    });
    triggerPdfDownload(blob, `veritas-receipt-TXN-${transaction.id}.pdf`);
  };

  return (
    <Dialog
      open={Boolean(transaction)}
      onOpenChange={(open) => {
        if (!open) {
          setDisputeReason("");
          onClose();
        }
      }}
    >
      <DialogContent className="max-h-[90dvh] max-w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-lg border-slate-200 dark:border-border bg-white dark:bg-card">
        <DialogHeader>
          <DialogTitle className="font-sans text-xl font-semibold">
            Settlement Receipt · TXN-{transaction?.id}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Verified custody ledger record, settlement progress, and client controls.
          </DialogDescription>
        </DialogHeader>

        {transaction && (
          <div className="space-y-4">
            <div className="divide-y divide-slate-100 dark:divide-border text-sm">
              <div className="flex justify-between gap-4 py-2.5">
                <span className="text-xs text-slate-500 dark:text-muted-foreground">Description</span>
                <span className="text-right font-medium">
                  {transactionDescription(transaction.description, selectedCurrency, transaction.transactionType)}
                </span>
              </div>
              <div className="flex justify-between gap-4 py-2.5">
                <span className="text-xs text-slate-500 dark:text-muted-foreground">Amount</span>
                <span className="font-sans font-semibold tabular-nums">
                  {forceHideBalances ? "••••••" : formatBalance(transaction.amount, selectedCurrency)}
                </span>
              </div>
              {focusAccountId &&
                (transaction.cashPostings || [])
                  .filter((p) => p.accountId === focusAccountId)
                  .map((p) => (
                    <div key={p.accountId} className="flex justify-between gap-4 py-2.5">
                      <span className="text-xs text-slate-500 dark:text-muted-foreground">Balance after</span>
                      <span className="font-sans font-semibold tabular-nums">
                        {forceHideBalances ? "••••••" : formatBalance(p.balanceAfter, selectedCurrency)}
                      </span>
                    </div>
                  ))}
              {fromAcc && (
                <div className="flex justify-between gap-4 py-2.5">
                  <span className="text-xs text-slate-500 dark:text-muted-foreground">Source Account</span>
                  <span className="text-right font-medium">{accountLabel(fromAcc)}</span>
                </div>
              )}
              {toAcc && (
                <div className="flex justify-between gap-4 py-2.5">
                  <span className="text-xs text-slate-500 dark:text-muted-foreground">Destination Account</span>
                  <span className="text-right font-medium">{accountLabel(toAcc)}</span>
                </div>
              )}
              <div className="flex justify-between gap-4 py-2.5">
                <span className="text-xs text-slate-500 dark:text-muted-foreground">Timestamp</span>
                <span className="text-right font-sans text-xs tabular-nums">
                  {transaction.createdAt ? transactionDate(transaction.createdAt, true) : "—"}
                </span>
              </div>
            </div>

            <div className="rounded-md border border-slate-200 dark:border-border bg-slate-50/70 dark:bg-muted/20 p-3.5 space-y-2.5">
              <p className="text-xs font-semibold text-slate-700 dark:text-foreground">Settlement Timeline</p>
              <div className="space-y-2 text-xs">
                <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>1. Instruction submitted &amp; authenticated</span>
                </div>
                <div
                  className={cn(
                    "flex items-center gap-2",
                    transaction.status === "failed"
                      ? "text-rose-700 dark:text-rose-400"
                      : "text-emerald-700 dark:text-emerald-400",
                  )}
                >
                  {transaction.status === "failed" ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>2. Compliance screening &amp; balance check</span>
                </div>
                <div
                  className={cn(
                    "flex items-center gap-2",
                    transaction.status === "completed"
                      ? "text-emerald-700 dark:text-emerald-400"
                      : transaction.status === "failed"
                        ? "text-rose-700 dark:text-rose-400"
                        : "text-amber-700 dark:text-amber-300",
                  )}
                >
                  {transaction.status === "completed" ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : transaction.status === "failed" ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>
                    {transaction.status === "completed"
                      ? "3. Final institutional clearing completed"
                      : transaction.status === "failed"
                        ? "3. Closed / Cancelled prior to clearing"
                        : "3. Awaiting institutional clearing"}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {canExportStatements && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadReceipt}
                  data-testid="button-download-wire-receipt"
                  className="min-h-9 gap-1.5 rounded-md border-slate-200 dark:border-border text-xs"
                >
                  <FileText className="h-3.5 w-3.5" />
                  Wire Receipt (PDF)
                </Button>
              )}
              {transaction.status === "pending" && isOutgoing && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate(transaction.id)}
                  data-testid="button-cancel-pending-txn"
                  className="min-h-9 rounded-md text-xs"
                >
                  {cancelMutation.isPending ? "Cancelling..." : "Cancel Pending Transfer"}
                </Button>
              )}
            </div>

            {dispute ? (
              <div className="rounded-md border border-amber-300/60 bg-amber-50/70 dark:bg-amber-950/20 p-3.5 space-y-1 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>Dispute Recorded · {dispute.status}</span>
                </div>
                <p className="text-slate-600 dark:text-muted-foreground">
                  Category: {DISPUTE_CATEGORY_LABELS[dispute.category] || dispute.category}
                </p>
                <p className="text-slate-800 dark:text-foreground">{dispute.reason}</p>
                {dispute.adminNotes && (
                  <p className="pt-1 border-t border-amber-200/60 text-slate-700 dark:text-muted-foreground">
                    Advisor review: {dispute.adminNotes}
                  </p>
                )}
              </div>
            ) : canDisputeTransactions ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  disputeMutation.mutate({
                    txnId: transaction.id,
                    category: disputeCategory,
                    reason: disputeReason.trim(),
                  });
                }}
                className="rounded-md border border-slate-200 dark:border-border p-3.5 space-y-3"
                data-testid="form-dispute-transaction"
              >
                <p className="text-xs font-semibold text-slate-800 dark:text-foreground">
                  Flag or Dispute Transaction
                </p>
                <div className="space-y-2">
                  <select
                    value={disputeCategory}
                    onChange={(e) => setDisputeCategory(e.target.value)}
                    aria-label="Dispute category"
                    className="w-full h-9 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-2.5 text-xs"
                  >
                    <option value="unauthorized">Unauthorized activity</option>
                    <option value="incorrect_amount">Incorrect amount</option>
                    <option value="duplicate">Duplicate posting</option>
                    <option value="settlement_delay">Settlement delay</option>
                    <option value="other">Other inquiry</option>
                  </select>
                  <textarea
                    rows={2}
                    value={disputeReason}
                    onChange={(e) => setDisputeReason(e.target.value)}
                    placeholder="Describe the discrepancy (minimum 10 characters)"
                    className="w-full rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background p-2.5 text-xs"
                    required
                    minLength={10}
                  />
                </div>
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={disputeMutation.isPending || disputeReason.trim().length < 10}
                  data-testid="button-submit-dispute"
                  className="min-h-9 rounded-md border-slate-200 dark:border-border text-xs"
                >
                  {disputeMutation.isPending ? "Submitting..." : "Submit Dispute for Review"}
                </Button>
              </form>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PencilLine } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { invalidateAllAdminQueries } from "./admin-bulk-undo";
import { accountLabel } from "@shared/account-display";
import { accountCurrency, formatBalance, type BalanceCurrency } from "@shared/balance-currency";

const TRANSACTION_TYPES = [
  { value: "transfer", label: "Transfer" },
  { value: "payment", label: "External Wire / Payment" },
  { value: "withdrawal", label: "Withdrawal" },
  { value: "buy", label: "Investment Buy" },
  { value: "sell", label: "Investment Sell" },
  { value: "fee", label: "Service Fee" },
  { value: "fee_refund", label: "Fee Refund" },
] as const;

const TRANSACTION_STATUSES = [
  { value: "completed", label: "Completed" },
  { value: "pending", label: "Pending" },
  { value: "failed", label: "Failed / Declined" },
] as const;

function toLocalDatetimeInput(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(d.getTime())) return "";
  const offsetMs = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offsetMs).toISOString().slice(0, 16);
}

export type EditableAdminTransaction = {
  id: number;
  fromAccountId?: number | null;
  toAccountId?: number | null;
  amount: string | number;
  description?: string | null;
  transactionType: string;
  status: string;
  cashDebitDeferred?: boolean;
  createdAt?: string | Date | null;
  evidenceRef?: string | null;
  adminNotes?: string | null;
  entryOrigin?: string | null;
  userName?: string | null;
  fromAccountLabel?: string | null;
  fromAccountNumber?: string | null;
  fromAccountCurrency?: string | null;
  toAccountLabel?: string | null;
  toAccountNumber?: string | null;
  toAccountCurrency?: string | null;
  fromUserDisplayCurrency?: string | null;
  toUserDisplayCurrency?: string | null;
};

export type EditTransactionAccountOption = {
  id: number;
  accountNumber?: string;
  accountType: string;
  displayName?: string | null;
  currency?: string | null;
  displayCurrency?: string | null;
  userId?: number;
  userName?: string;
};

type EditTransactionDialogProps = {
  transaction: EditableAdminTransaction | null;
  onOpenChange: (open: boolean) => void;
  adminKey: string;
  accounts: EditTransactionAccountOption[];
  currency?: BalanceCurrency;
  onSaved?: () => void;
};

function computeSignedEffect(
  status: string,
  deferred: boolean,
  amount: number,
  fromId: number | null,
  toId: number | null,
): Map<number, number> {
  const map = new Map<number, number>();
  if (!Number.isFinite(amount) || amount <= 0) return map;
  if (status === "completed") {
    if (fromId != null && fromId !== toId) map.set(fromId, (map.get(fromId) ?? 0) - amount);
    if (toId != null && toId !== fromId) map.set(toId, (map.get(toId) ?? 0) + amount);
  } else if (status === "pending" && !deferred && fromId != null) {
    map.set(fromId, (map.get(fromId) ?? 0) - amount);
  }
  return map;
}

export function EditTransactionDialog({
  transaction,
  onOpenChange,
  adminKey,
  accounts,
  currency = "CAD",
  onSaved,
}: EditTransactionDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [description, setDescription] = useState("");
  const [transactionType, setTransactionType] = useState<string>("transfer");
  const [status, setStatus] = useState<string>("completed");
  const [amount, setAmount] = useState("");
  const [fromAccountId, setFromAccountId] = useState<string>("");
  const [toAccountId, setToAccountId] = useState<string>("");
  const [createdAtLocal, setCreatedAtLocal] = useState("");
  const [initialDateLocal, setInitialDateLocal] = useState("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [adminNotes, setAdminNotes] = useState("");
  const [editReason, setEditReason] = useState("");
  const [syncBalances, setSyncBalances] = useState(true);

  useEffect(() => {
    if (!transaction) return;
    const localDate = toLocalDatetimeInput(transaction.createdAt);
    setDescription(transaction.description || "");
    setTransactionType(transaction.transactionType || "transfer");
    setStatus(transaction.status || "completed");
    const numericAmt = Number(transaction.amount);
    setAmount(Number.isFinite(numericAmt) ? numericAmt.toFixed(2) : String(transaction.amount ?? ""));
    setFromAccountId(transaction.fromAccountId != null ? String(transaction.fromAccountId) : "");
    setToAccountId(transaction.toAccountId != null ? String(transaction.toAccountId) : "");
    setCreatedAtLocal(localDate);
    setInitialDateLocal(localDate);
    setEvidenceRef(transaction.evidenceRef || "");
    setAdminNotes(transaction.adminNotes || "");
    setEditReason("");
    setSyncBalances(true);
  }, [transaction]);

  const accountOptions = useMemo(() => {
    const byId = new Map<number, { id: number; label: string }>();
    for (const acc of accounts) {
      const ownerPrefix = acc.userName ? `${acc.userName} · ` : "";
      const numSuffix = acc.accountNumber ? ` (${acc.accountNumber})` : "";
      byId.set(acc.id, {
        id: acc.id,
        label: `${ownerPrefix}${accountLabel(acc)}${numSuffix}`,
      });
    }
    if (transaction?.fromAccountId != null && !byId.has(transaction.fromAccountId)) {
      byId.set(transaction.fromAccountId, {
        id: transaction.fromAccountId,
        label: `${transaction.fromAccountLabel || `Account #${transaction.fromAccountId}`}${
          transaction.fromAccountNumber ? ` (${transaction.fromAccountNumber})` : ""
        }`,
      });
    }
    if (transaction?.toAccountId != null && !byId.has(transaction.toAccountId)) {
      byId.set(transaction.toAccountId, {
        id: transaction.toAccountId,
        label: `${transaction.toAccountLabel || `Account #${transaction.toAccountId}`}${
          transaction.toAccountNumber ? ` (${transaction.toAccountNumber})` : ""
        }`,
      });
    }
    return Array.from(byId.values());
  }, [accounts, transaction]);

  const parsedFromId = fromAccountId ? Number(fromAccountId) : null;
  const parsedToId = toAccountId ? Number(toAccountId) : null;
  const resolveAccountCurr = (accId: number | null): BalanceCurrency => {
    if (accId != null) {
      const accOpt = accounts.find((a) => a.id === accId);
      if (accOpt) {
        return accountCurrency(accOpt, { displayCurrency: accOpt.displayCurrency ?? currency });
      }
      if (transaction?.fromAccountId === accId) {
        return accountCurrency(
          { currency: transaction.fromAccountCurrency },
          { displayCurrency: transaction.fromUserDisplayCurrency ?? currency },
        );
      }
      if (transaction?.toAccountId === accId) {
        return accountCurrency(
          { currency: transaction.toAccountCurrency },
          { displayCurrency: transaction.toUserDisplayCurrency ?? currency },
        );
      }
    }
    return currency;
  };
  const fromCurr = parsedFromId != null ? resolveAccountCurr(parsedFromId) : currency;
  const toCurr = parsedToId != null ? resolveAccountCurr(parsedToId) : currency;
  const activeEditCurrency =
    parsedFromId != null ? fromCurr : parsedToId != null ? toCurr : currency;
  const isCrossCurrencyPair = Boolean(parsedFromId != null && parsedToId != null && fromCurr !== toCurr);
  const cleanedAmount = amount.trim().replace(/[,\s]/g, "");
  const amountValid = /^\d+(\.\d{1,2})?$/.test(cleanedAmount) && Number(cleanedAmount) > 0;
  const accountsValid =
    (parsedFromId != null || parsedToId != null) &&
    !(parsedFromId != null && parsedToId != null && parsedFromId === parsedToId);

  const previewDeltas = useMemo(() => {
    if (!transaction || !syncBalances || !amountValid || !accountsValid) return [];
    const oldAmount = Number(transaction.amount || 0);
    const oldFrom = transaction.fromAccountId ?? null;
    const oldTo = transaction.toAccountId ?? null;
    const oldEffects = computeSignedEffect(
      transaction.status,
      Boolean(transaction.cashDebitDeferred),
      oldAmount,
      oldFrom,
      oldTo,
    );
    const newDeferred =
      status === "pending"
        ? transaction.status === "pending"
          ? Boolean(transaction.cashDebitDeferred)
          : true
        : false;
    const newEffects = computeSignedEffect(
      status,
      newDeferred,
      Number(cleanedAmount),
      parsedFromId,
      parsedToId,
    );
    const ids = Array.from(new Set([...Array.from(oldEffects.keys()), ...Array.from(newEffects.keys())]));
    return ids
      .map((id) => {
        const delta = (newEffects.get(id) ?? 0) - (oldEffects.get(id) ?? 0);
        const label = accountOptions.find((a) => a.id === id)?.label || `Account #${id}`;
        const accCurrency = resolveAccountCurr(id);
        return { id, label, delta, accCurrency };
      })
      .filter((item) => Math.abs(item.delta) >= 0.005);
  }, [transaction, syncBalances, amountValid, accountsValid, status, cleanedAmount, parsedFromId, parsedToId, accountOptions, accounts, currency]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!transaction) throw new Error("No transaction selected");
      const payload: Record<string, unknown> = {
        description: description.trim() || null,
        transactionType,
        status,
        amount: cleanedAmount,
        fromAccountId: parsedFromId,
        toAccountId: parsedToId,
        evidenceRef: evidenceRef.trim() || null,
        adminNotes: adminNotes.trim() || null,
        editReason: editReason.trim() || undefined,
        syncBalances,
      };
      if (createdAtLocal && createdAtLocal !== initialDateLocal) {
        const parsed = new Date(createdAtLocal);
        if (!Number.isFinite(parsed.getTime())) {
          throw new Error("Enter a valid date and time");
        }
        payload.createdAt = parsed.toISOString();
      }
      const res = await fetch(`/api/admin/transactions/${transaction.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminKey}`,
          "x-admin-key": adminKey,
        },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || `Failed to update transaction (HTTP ${res.status})`);
      return body;
    },
    onSuccess: (body) => {
      onOpenChange(false);
      invalidateAllAdminQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/transactions", "pending"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/postings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-trail"] });
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/accounts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/accounts/snapshot"] });
      onSaved?.();
      toast({
        title: `Transaction TXN-${transaction?.id} Updated`,
        description: body?.balanceSyncApplied
          ? "Transaction details and affected account balances updated."
          : "Transaction details saved.",
      });
    },
    onError: (err: any) =>
      toast({
        title: "Failed to Update Transaction",
        description: err?.message || "Could not update transaction.",
        variant: "destructive",
      }),
  });

  return (
    <Dialog
      open={Boolean(transaction)}
      onOpenChange={(open) => {
        if (!open && !saveMutation.isPending) onOpenChange(false);
      }}
    >
      <DialogContent
        className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90vh] overflow-y-auto"
        data-testid="dialog-edit-transaction"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-white">
            <PencilLine className="w-4 h-4 text-emerald-400" />
            Edit Transaction {transaction ? `TXN-${transaction.id}` : ""}
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400">
            {transaction
              ? `${transaction.userName || "Client"} · ${
                  transaction.entryOrigin === "staff" ? "Staff Entry" : "Client Entry"
                } · Currently ${transaction.status}`
              : ""}
          </DialogDescription>
        </DialogHeader>

        {transaction && (
          <div className="space-y-3.5 py-1 text-xs">
            <div className="space-y-1.5">
              <label htmlFor="edit-txn-description" className="text-slate-300 font-medium block">
                Description / Memo
              </label>
              <Input
                id="edit-txn-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={250}
                placeholder="Transaction description"
                data-testid="input-edit-txn-description"
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-type" className="text-slate-300 font-medium block">
                  Transaction Type
                </label>
                <select
                  id="edit-txn-type"
                  value={transactionType}
                  onChange={(e) => setTransactionType(e.target.value)}
                  data-testid="select-edit-txn-type"
                  className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                >
                  {TRANSACTION_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-status" className="text-slate-300 font-medium block">
                  Status
                </label>
                <select
                  id="edit-txn-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  data-testid="select-edit-txn-status"
                  className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                >
                  {TRANSACTION_STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-amount" className="text-slate-300 font-medium block">
                  Amount ({activeEditCurrency})
                </label>
                <Input
                  id="edit-txn-amount"
                  type="text"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  data-testid="input-edit-txn-amount"
                  className="h-9 bg-slate-900 border-slate-700 text-white font-mono tabular-nums text-xs"
                />
                {amount.trim().length > 0 && !amountValid && (
                  <p className="text-[11px] text-rose-400">
                    Enter a positive numeric amount with up to 2 decimal places (e.g. 2500.00).
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-date" className="text-slate-300 font-medium block">
                  Posting Date &amp; Time
                </label>
                <Input
                  id="edit-txn-date"
                  type="datetime-local"
                  value={createdAtLocal}
                  onChange={(e) => setCreatedAtLocal(e.target.value)}
                  data-testid="input-edit-txn-date"
                  className="h-9 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-from" className="text-slate-300 font-medium block">
                  From Account (Debit)
                </label>
                <select
                  id="edit-txn-from"
                  value={fromAccountId}
                  onChange={(e) => setFromAccountId(e.target.value)}
                  data-testid="select-edit-txn-from"
                  className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                >
                  <option value="">None (External / Deposit)</option>
                  {accountOptions.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-to" className="text-slate-300 font-medium block">
                  To Account (Credit)
                </label>
                <select
                  id="edit-txn-to"
                  value={toAccountId}
                  onChange={(e) => setToAccountId(e.target.value)}
                  data-testid="select-edit-txn-to"
                  className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                >
                  <option value="">None (External / Wire)</option>
                  {accountOptions.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!accountsValid && (
              <p className="text-[11px] text-rose-400">
                Select at least one account, and keep source and destination accounts distinct.
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-evidence" className="text-slate-300 font-medium block">
                  Evidence / Reference <span className="text-slate-500 font-normal">(optional)</span>
                </label>
                <Input
                  id="edit-txn-evidence"
                  value={evidenceRef}
                  onChange={(e) => setEvidenceRef(e.target.value)}
                  maxLength={250}
                  placeholder="Wire ref or ticket ID"
                  data-testid="input-edit-txn-evidence"
                  className="h-9 bg-slate-900 border-slate-700 text-white font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="edit-txn-notes" className="text-slate-300 font-medium block">
                  Internal Admin Notes <span className="text-slate-500 font-normal">(optional)</span>
                </label>
                <Input
                  id="edit-txn-notes"
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  maxLength={500}
                  placeholder="Internal note"
                  data-testid="input-edit-txn-notes"
                  className="h-9 bg-slate-900 border-slate-700 text-white text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="edit-txn-reason" className="text-slate-300 font-medium block">
                Audit Reason <span className="text-slate-500 font-normal">(optional)</span>
              </label>
              <Input
                id="edit-txn-reason"
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                maxLength={500}
                placeholder="e.g. Corrected settlement amount and posting timestamp"
                data-testid="input-edit-txn-reason"
                className="h-9 bg-slate-900 border-slate-700 text-white text-xs"
              />
            </div>

            <label
              htmlFor="edit-txn-sync-balances"
              className="flex items-start gap-2.5 rounded-md border border-slate-800 bg-slate-950/60 p-3 text-slate-300 cursor-pointer"
            >
              <Checkbox
                id="edit-txn-sync-balances"
                checked={syncBalances}
                onCheckedChange={(v) => setSyncBalances(v === true)}
                data-testid="checkbox-edit-txn-sync-balances"
                className="mt-0.5"
              />
              <span className="leading-relaxed">
                Automatically reconcile affected account cash balances when amount, status, or accounts change.
              </span>
            </label>

            {isCrossCurrencyPair && syncBalances && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                Source ({fromCurr}) and destination ({toCurr}) use different currencies. Disable automatic balance reconciliation below to edit metadata only, or adjust accounts separately via Staff Posting / FX reversal.
              </div>
            )}

            {previewDeltas.length > 0 && !isCrossCurrencyPair && (
              <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 text-[11px]">
                <p className="font-medium text-slate-300">Projected Account Balance Impact</p>
                {previewDeltas.map((item) => (
                  <div key={item.id} className="flex items-center justify-between gap-3">
                    <span className="text-slate-400 truncate">{item.label}</span>
                    <span
                      className={`font-mono tabular-nums font-semibold whitespace-nowrap ${
                        item.delta >= 0 ? "text-emerald-300" : "text-rose-400"
                      }`}
                    >
                      {item.delta >= 0 ? "+" : "-"}
                      {formatBalance(Math.abs(item.delta), item.accCurrency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saveMutation.isPending}
            onClick={() => onOpenChange(false)}
            className="border-slate-700 text-slate-300 whitespace-nowrap shrink-0"
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!amountValid || !accountsValid || saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
            data-testid="button-confirm-edit-txn"
            className="bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0"
          >
            {saveMutation.isPending ? "Saving…" : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Loader2, Pause, Play, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { accountLabel } from "@shared/account-display";
import { accountCurrency, formatBalance } from "@shared/balance-currency";
import { formatBankingAmountOnBlur, validatePositiveAmount } from "@shared/banking-validation";

type RecurringTransfer = {
  id: number;
  userId: number;
  fromAccountId: number;
  toAccountId: number;
  amount: string;
  frequency: "weekly" | "biweekly" | "monthly" | "quarterly";
  description: string | null;
  status: "active" | "paused" | "completed" | "cancelled";
  nextRunAt: string;
  lastRunAt: string | null;
  endDate: string | null;
  runCount: number;
  lastError: string | null;
  fromAccountLabel?: string;
  toAccountLabel?: string;
};

export function RecurringTransfersPanel({
  accounts,
  user,
  forceHideBalances,
  blocked,
}: {
  accounts: any[];
  user: any;
  forceHideBalances: boolean;
  blocked: boolean;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [amount, setAmount] = useState("");
  const [frequency, setFrequency] = useState<"weekly" | "biweekly" | "monthly" | "quarterly">("monthly");
  const [startDate, setStartDate] = useState("");
  const [description, setDescription] = useState("");

  useEffect(() => {
    if (accounts.length >= 2) {
      if (!fromId) setFromId(String(accounts[0].id));
      if (!toId) setToId(String(accounts[1].id));
    }
  }, [accounts, fromId, toId]);

  const { data: schedules = [], isLoading } = useQuery<RecurringTransfer[]>({
    queryKey: ["/api/recurring-transfers"],
  });

  const createMutation = useMutation({
    mutationFn: async (payload: {
      fromAccountId: number;
      toAccountId: number;
      amount: string;
      frequency: string;
      startDate?: string;
      description?: string;
    }) => {
      const res = await apiRequest("POST", "/api/recurring-transfers", payload);
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/recurring-transfers"] });
      setAmount("");
      setDescription("");
      toast({ title: "Standing order scheduled", description: "Automated recurring internal transfers are now active." });
    },
    onError: (err: Error) => {
      toast({ title: "Could not schedule standing order", description: err.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "active" | "paused" }) => {
      const res = await apiRequest("PATCH", `/api/recurring-transfers/${id}`, { status });
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/recurring-transfers"] });
    },
    onError: (err: Error) => {
      toast({ title: "Update failed", description: err.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("DELETE", `/api/recurring-transfers/${id}`);
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/recurring-transfers"] });
      toast({ title: "Standing order cancelled" });
    },
    onError: (err: Error) => {
      toast({ title: "Cancellation failed", description: err.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
    },
  });

  const fieldClass =
    "w-full h-10 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";
  const labelClass = "text-xs font-medium text-slate-600 dark:text-muted-foreground block";

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromId || !toId || fromId === toId) {
      toast({ title: "Select two distinct accounts", variant: "destructive" });
      return;
    }
    const check = validatePositiveAmount(amount, { label: "Scheduled amount" });
    if (!check.valid) {
      toast({ title: "Invalid amount", description: check.message, variant: "destructive" });
      return;
    }
    createMutation.mutate({
      fromAccountId: Number(fromId),
      toAccountId: Number(toId),
      amount: check.canonical,
      frequency,
      ...(startDate ? { startDate: new Date(`${startDate}T09:00:00Z`).toISOString() } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
    });
  };

  return (
    <Card className="border border-slate-200/90 dark:border-border bg-white dark:bg-card rounded-lg shadow-xs overflow-hidden">
      <CardHeader className="border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-4">
        <CardTitle className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-[var(--site-brand)] dark:text-primary" />
          Recurring Standing Orders
        </CardTitle>
      </CardHeader>
      <CardContent className="p-5 sm:p-6 space-y-6">
        {accounts.length < 2 ? (
          <p className="text-xs text-slate-500 dark:text-muted-foreground">
            At least two active accounts are required to schedule standing orders.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4" data-testid="form-recurring-transfer">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="space-y-1.5">
                <label htmlFor="rec-from" className={labelClass}>From Account</label>
                <select id="rec-from" value={fromId} onChange={(e) => setFromId(e.target.value)} className={fieldClass} required>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {accountLabel(acc)} ({accountCurrency(acc, user)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rec-to" className={labelClass}>To Account</label>
                <select id="rec-to" value={toId} onChange={(e) => setToId(e.target.value)} className={fieldClass} required>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {accountLabel(acc)} ({accountCurrency(acc, user)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rec-amount" className={labelClass}>Amount</label>
                <Input
                  id="rec-amount"
                  type="text"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  onBlur={() => setAmount((prev) => formatBankingAmountOnBlur(prev))}
                  placeholder="0.00"
                  className="h-10 rounded-md border-slate-200 dark:border-border font-sans tabular-nums"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rec-frequency" className={labelClass}>Cadence</label>
                <select
                  id="rec-frequency"
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as any)}
                  className={fieldClass}
                >
                  <option value="weekly">Weekly</option>
                  <option value="biweekly">Bi-weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label htmlFor="rec-start" className={labelClass}>First Execution Date (optional)</label>
                <Input
                  id="rec-start"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rec-desc" className={labelClass}>Memo (optional)</label>
                <Input
                  id="rec-desc"
                  maxLength={180}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. Monthly brokerage contribution"
                  className="h-10 rounded-md border-slate-200 dark:border-border"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <Button
                type="submit"
                disabled={blocked || createMutation.isPending || !amount.trim()}
                data-testid="button-create-recurring-transfer"
                className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white rounded-md min-h-9 text-xs"
              >
                {createMutation.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Schedule Standing Order
              </Button>
            </div>
          </form>
        )}

        <div className="border-t border-slate-100 dark:border-border pt-4 space-y-2">
          <p className="text-xs font-semibold text-slate-700 dark:text-foreground">Active &amp; Paused Schedules</p>
          {isLoading ? (
            <p className="text-xs text-slate-500 dark:text-muted-foreground py-3">Loading standing orders...</p>
          ) : schedules.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-muted-foreground py-3">No standing orders scheduled yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-border">
              {schedules.map((s) => {
                const fromAcc = accounts.find((a) => a.id === s.fromAccountId);
                const curr = accountCurrency(fromAcc, user);
                return (
                  <div
                    key={s.id}
                    data-testid={`recurring-row-${s.id}`}
                    className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium text-slate-900 dark:text-foreground">
                        {s.fromAccountLabel || `Account #${s.fromAccountId}`} → {s.toAccountLabel || `Account #${s.toAccountId}`}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-muted-foreground">
                        <span className="capitalize">{s.frequency}</span>
                        {" · "}
                        <span className="capitalize font-semibold">{s.status}</span>
                        {" · "}
                        <span>Next run {new Date(s.nextRunAt).toLocaleDateString()}</span>
                        {" · "}
                        <span className="tabular-nums">{s.runCount} runs</span>
                      </p>
                      {s.lastError && (
                        <p className="text-xs text-rose-700 dark:text-rose-400">{s.lastError}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-sans text-sm font-semibold tabular-nums mr-2">
                        {forceHideBalances ? "••••••" : formatBalance(s.amount, curr)}
                      </span>
                      {(s.status === "active" || s.status === "paused") && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={toggleStatusMutation.isPending}
                            onClick={() =>
                              toggleStatusMutation.mutate({
                                id: s.id,
                                status: s.status === "active" ? "paused" : "active",
                              })
                            }
                            className="min-h-8 text-xs gap-1"
                          >
                            {s.status === "active" ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                            {s.status === "active" ? "Pause" : "Resume"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={cancelMutation.isPending}
                            onClick={() => cancelMutation.mutate(s.id)}
                            className="min-h-8 text-xs text-rose-700 hover:text-rose-800 gap-1"
                          >
                            <Trash2 className="w-3 h-3" />
                            Cancel
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Globe, RefreshCw } from "lucide-react";
import { accountLabel } from "@shared/account-display";
import {
  BALANCE_CURRENCIES,
  BALANCE_CURRENCY_INFO,
  accountCurrency,
  accountHasCurrencyOverride,
  clientBalanceCurrency,
  formatBalance,
  type BalanceCurrency,
} from "@shared/balance-currency";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { adminFetch } from "./admin-status";
import { invalidateAllAdminQueries } from "./admin-bulk-undo";

export type SwitchCurrencyAccount = {
  id: number;
  accountType: string;
  accountNumber?: string | null;
  displayName?: string | null;
  currency?: string | null;
  balance?: string | number | null;
};

export type SwitchCurrencyUser = {
  id: number;
  name?: string | null;
  displayCurrency?: string | null;
};

export function SwitchAccountCurrencyDialog({
  account,
  user,
  adminKey,
  holdingsCount = 0,
  onClose,
  onSuccess,
}: {
  account: SwitchCurrencyAccount | null;
  user: SwitchCurrencyUser | null | undefined;
  adminKey: string;
  holdingsCount?: number;
  onClose: () => void;
  onSuccess?: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const defaultCurrency = clientBalanceCurrency(user || undefined);

  const [target, setTarget] = useState<string>("USD");
  const [mode, setMode] = useState<"convert" | "relabel">("convert");
  const [rate, setRate] = useState<string>("1");
  const [rateFetching, setRateFetching] = useState(false);
  const [rateUnavailable, setRateUnavailable] = useState(false);
  const [convertHoldings, setConvertHoldings] = useState(true);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!account) return;
    const currentAccCurr = accountCurrency(account, user || undefined);
    setTarget(currentAccCurr);
    setMode(Math.abs(Number(account.balance || 0)) > 0 ? "convert" : "relabel");
    setRate("1");
    setRateUnavailable(false);
    setConvertHoldings(true);
    setReason("");
  }, [account?.id]);

  useEffect(() => {
    if (!account) return;
    const prevCurr = accountCurrency(account, user || undefined);
    const nextCurr: BalanceCurrency =
      target === "__inherit__" ? defaultCurrency : (target as BalanceCurrency);
    if (prevCurr === nextCurr) {
      setRate("1");
      setRateUnavailable(false);
      setRateFetching(false);
      return;
    }
    let cancelled = false;
    setRateFetching(true);
    setRateUnavailable(false);
    adminFetch(
      `/api/admin/fx-rate?from=${encodeURIComponent(prevCurr)}&to=${encodeURIComponent(nextCurr)}`,
      adminKey,
    )
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (
          res.ok &&
          body?.available &&
          typeof body.rate === "number" &&
          Number.isFinite(body.rate) &&
          body.rate > 0
        ) {
          setRate(String(body.rate));
          setRateUnavailable(false);
        } else {
          setRate("");
          setRateUnavailable(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRate("");
          setRateUnavailable(true);
        }
      })
      .finally(() => {
        if (!cancelled) setRateFetching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account?.id, target, defaultCurrency, adminKey]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!account) throw new Error("No account selected");
      const targetOverride = target === "__inherit__" ? null : (target as BalanceCurrency);
      const res = await adminFetch(`/api/admin/accounts/${account.id}/currency`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          currency: targetOverride,
          mode,
          customRate: mode === "convert" && rate.trim() ? Number(rate.trim()) : undefined,
          convertHoldings,
          reason: reason.trim() || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "Failed to switch account currency");
      return body;
    },
    onSuccess: (body) => {
      const label = account ? accountLabel(account) : "Account";
      onClose();
      if (user?.id) {
        queryClient.invalidateQueries({ queryKey: ["/api/admin/users", user.id, "details"] });
        queryClient.invalidateQueries({ queryKey: ["/api/admin/users", user.id, "accounts"] });
        queryClient.invalidateQueries({ queryKey: ["/api/admin/fees/clients", user.id, "summary"] });
      }
      invalidateAllAdminQueries(queryClient);
      onSuccess?.();
      toast({
        title: "Account Currency Updated",
        description: `${label}: ${body.previousCurrency} → ${body.newCurrency} (${formatBalance(body.newBalance ?? 0, body.newCurrency)})`,
      });
    },
    onError: (err: any) =>
      toast({
        title: "Currency switch failed",
        description: err?.message || "Could not switch account currency.",
        variant: "destructive",
      }),
  });

  return (
    <Dialog
      open={Boolean(account)}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
    >
      <DialogContent
        className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto"
        data-testid="dialog-switch-account-currency"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-white">
            <Globe className="w-4 h-4 text-amber-400" />
            Switch Account Currency
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400">
            {account
              ? `${accountLabel(account)}${account.accountNumber ? ` · ${account.accountNumber}` : ` · #${account.id}`}`
              : ""}
          </DialogDescription>
        </DialogHeader>
        {account &&
          (() => {
            const currentAccCurr = accountCurrency(account, user || undefined);
            const hasExplicitOverride = accountHasCurrencyOverride(account);
            const nextCurrency: BalanceCurrency =
              target === "__inherit__" ? defaultCurrency : (target as BalanceCurrency);
            const currentBalNum = Number(account.balance || 0);
            const isSameEffectiveCurrency = currentAccCurr === nextCurrency;
            const rateNum = Number(rate);
            const hasValidRate =
              isSameEffectiveCurrency ||
              mode === "relabel" ||
              (rate.trim() !== "" && Number.isFinite(rateNum) && rateNum > 0);
            const projectedBalanceNum =
              isSameEffectiveCurrency || mode === "relabel"
                ? currentBalNum
                : hasValidRate
                  ? currentBalNum * rateNum
                  : null;
            const willChangeOverride =
              (target === "__inherit__" && hasExplicitOverride) ||
              (target !== "__inherit__" && target !== (account.currency || "")) ||
              !isSameEffectiveCurrency;

            return (
              <div className="space-y-4 py-2 text-xs">
                <div className="grid grid-cols-2 gap-3 rounded-md border border-slate-800 bg-slate-950/60 p-3">
                  <div>
                    <p className="text-[11px] text-slate-400">Current Account Currency</p>
                    <p className="mt-0.5 font-semibold text-white">
                      {currentAccCurr} · {BALANCE_CURRENCY_INFO[currentAccCurr]?.name}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] text-slate-400">Current Cash Balance</p>
                    <p className="mt-0.5 font-mono tabular-nums font-semibold text-white">
                      {formatBalance(currentBalNum, currentAccCurr)}
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="switch-account-target-currency" className="text-slate-300 font-medium block">
                    Target Account Currency
                  </label>
                  <select
                    id="switch-account-target-currency"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    data-testid="select-switch-account-currency"
                    className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-white"
                  >
                    <option value="__inherit__">
                      Use client default ({defaultCurrency} — {BALANCE_CURRENCY_INFO[defaultCurrency]?.name})
                    </option>
                    {BALANCE_CURRENCIES.map((code) => (
                      <option key={code} value={code}>
                        {code} ({BALANCE_CURRENCY_INFO[code].symbol}) — {BALANCE_CURRENCY_INFO[code].name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <span className="text-slate-300 font-medium block">Balance Handling</span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setMode("convert")}
                      data-testid="button-currency-mode-convert"
                      className={`rounded-md border p-2.5 text-left transition-colors ${
                        mode === "convert"
                          ? "border-emerald-500/60 bg-emerald-500/10 text-white"
                          : "border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      <p className="font-semibold">Convert Balance via FX Rate</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Converts cash balance &amp; holdings from {currentAccCurr} into {nextCurrency}.
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode("relabel")}
                      data-testid="button-currency-mode-relabel"
                      className={`rounded-md border p-2.5 text-left transition-colors ${
                        mode === "relabel"
                          ? "border-amber-500/60 bg-amber-500/10 text-white"
                          : "border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      <p className="font-semibold">Switch Currency Label Only</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Keeps exact balance number ({currentBalNum.toFixed(2)}) in {nextCurrency}.
                      </p>
                    </button>
                  </div>
                </div>

                {mode === "convert" && !isSameEffectiveCurrency && (
                  <div className="space-y-3 rounded-md border border-slate-800 bg-slate-950/60 p-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="switch-currency-fx-rate" className="text-slate-300 font-medium">
                          FX Rate (1 {currentAccCurr} = ? {nextCurrency})
                        </label>
                        {rateFetching && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <RefreshCw className="w-3 h-3 animate-spin" /> Fetching live FX…
                          </span>
                        )}
                      </div>
                      <Input
                        id="switch-currency-fx-rate"
                        type="text"
                        inputMode="decimal"
                        value={rate}
                        onChange={(e) => setRate(e.target.value)}
                        placeholder="e.g. 0.7250"
                        data-testid="input-switch-currency-fx-rate"
                        className="h-9 bg-slate-900 border-slate-700 text-white font-mono tabular-nums"
                      />
                      {rateUnavailable && !rate.trim() && (
                        <p className="text-[11px] text-amber-300">
                          Live market FX quote unavailable. Enter a custom rate or choose &ldquo;Switch Currency Label Only&rdquo;.
                        </p>
                      )}
                    </div>

                    {holdingsCount > 0 && (
                      <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                        <Checkbox
                          checked={convertHoldings}
                          onCheckedChange={(v) => setConvertHoldings(v === true)}
                        />
                        <span>
                          Also convert cost basis &amp; market prices for {holdingsCount} holding
                          {holdingsCount === 1 ? "" : "s"} in this account
                        </span>
                      </label>
                    )}
                  </div>
                )}

                <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 font-mono text-[11px]">
                  <div className="flex justify-between text-slate-400">
                    <span>Before ({currentAccCurr})</span>
                    <span className="tabular-nums text-slate-200">{formatBalance(currentBalNum, currentAccCurr)}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-800 pt-1.5 font-semibold text-xs">
                    <span className="text-slate-300">After ({nextCurrency})</span>
                    <span className="tabular-nums text-emerald-300" data-testid="text-switch-currency-preview">
                      {projectedBalanceNum == null ? "Enter valid FX rate" : formatBalance(projectedBalanceNum, nextCurrency)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="switch-currency-reason" className="text-slate-300 font-medium block">
                    Audit Reason / Note <span className="text-slate-500 font-normal">(optional)</span>
                  </label>
                  <Input
                    id="switch-currency-reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Client requested USD custody settlement account"
                    className="h-9 bg-slate-900 border-slate-700 text-white text-xs"
                  />
                </div>

                <DialogFooter className="gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={mutation.isPending}
                    onClick={onClose}
                    className="border-slate-700 text-slate-300"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!willChangeOverride || !hasValidRate || rateFetching || mutation.isPending}
                    onClick={() => mutation.mutate()}
                    data-testid="button-confirm-switch-account-currency"
                    className="bg-amber-600 hover:bg-amber-500 text-white"
                  >
                    {mutation.isPending ? "Switching…" : `Switch to ${nextCurrency}`}
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, Globe, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import { accountLabel } from "@shared/account-display";
import {
  BALANCE_CURRENCIES,
  BALANCE_CURRENCY_INFO,
  accountCurrency,
  accountHasCurrencyOverride,
  balanceCurrencyLabel,
  clientBalanceCurrency,
  formatBalance,
  type BalanceCurrency,
} from "@shared/balance-currency";
import type { ClientFeeSummary } from "@shared/fees";
import { AccountFeeBalance, FeeLiability } from "@/components/fees/fee-liability";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { SwitchAccountCurrencyDialog } from "./switch-account-currency-dialog";

type ClientUser = {
  id: number;
  name: string;
  email?: string;
  clientRef?: string | null;
  displayCurrency?: string | null;
  totalBalance?: string | number;
};

type ClientAccount = {
  id: number;
  accountType: string;
  displayName?: string | null;
  currency?: string | null;
  balance?: string | number;
  unpaidFees?: string;
  unpaidTotal?: string;
  overdraft?: string;
};

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.message || `Request failed (${response.status})`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return data as T;
}

export function ClientCurrencyPanel({
  user,
  adminKey,
  open,
  onOpenChange,
}: {
  user: ClientUser | null;
  adminKey: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [currency, setCurrency] = useState<BalanceCurrency>("CAD");
  const [currencySearch, setCurrencySearch] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshedDisplayCurrency, setRefreshedDisplayCurrency] = useState<BalanceCurrency | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: "account"; id: number; label: string }
    | { kind: "audit"; id: number; label: string }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [currencySwitchAccount, setCurrencySwitchAccount] = useState<ClientAccount | null>(null);
  const authHeaders = {
    "Authorization": `Bearer ${adminKey}`,
    "x-admin-key": adminKey,
  };
  const auditQuery = useQuery<Array<{
    id: number; actor: string; previousCurrency: BalanceCurrency; displayCurrency: BalanceCurrency;
    reason: string; createdAt: string;
  }>>({
    queryKey: ["/api/admin/users", user?.id, "display-currency", "audit"],
    enabled: open && !!user,
    staleTime: 0,
    queryFn: async () => readResponse(await fetch(`/api/admin/users/${user!.id}/display-currency/audit`, {
      headers: authHeaders,
    })),
  });

  useEffect(() => {
    if (open && user) {
      setCurrency(clientBalanceCurrency(user));
      setCurrencySearch("");
      setReason("");
      setConfirmed(false);
      setHidden(false);
      setSaveError("");
      setRefreshedDisplayCurrency(null);
      setDeleteTarget(null);
      setDeleteError("");
      setCurrencySwitchAccount(null);
    }
  }, [open, user?.id]);

  const accountsQuery = useQuery<ClientAccount[]>({
    queryKey: ["/api/admin/users", user?.id, "accounts"],
    enabled: open && !!user,
    staleTime: 0,
    queryFn: async () => {
      const response = await fetch(`/api/admin/users/${user!.id}/accounts`, {
        headers: authHeaders,
      });
      const result = await readResponse<ClientAccount[] | { accounts: ClientAccount[] }>(response);
      return Array.isArray(result) ? result : result.accounts;
    },
  });

  const feesQuery = useQuery<ClientFeeSummary>({
    queryKey: ["/api/admin/fees/clients", user?.id, "summary"],
    enabled: open && !!user,
    staleTime: 0,
    queryFn: async () => {
      const response = await fetch(`/api/admin/fees/clients/${user!.id}/summary`, {
        headers: authHeaders,
      });
      return readResponse<ClientFeeSummary>(response);
    },
    retry: false,
  });
  const feeSummary = feesQuery.isError ? undefined : feesQuery.data;
  const displayCurrency = refreshedDisplayCurrency || clientBalanceCurrency(user || undefined);

  const confirmDelete = async () => {
    if (!deleteTarget || !user) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const path = deleteTarget.kind === "account"
        ? `/api/admin/accounts/${deleteTarget.id}`
        : `/api/admin/display-currency/audit/${deleteTarget.id}`;
      await readResponse(await fetch(path, {
        method: "DELETE",
        headers: authHeaders,
      }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/admin/users", user.id, "accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/users", user.id, "display-currency", "audit"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/transactions"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/postings"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/stats"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/fees"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-trail"] }),
      ]);
      setDeleteTarget(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Could not delete the record.");
    } finally {
      setDeleting(false);
    }
  };

  const saveCurrency = async () => {
    if (!user || !confirmed || !reason.trim() || reason.trim().length > 500) return;
    setSaving(true);
    setSaveError("");
    try {
      const response = await fetch(`/api/admin/users/${user.id}/display-currency`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({
          displayCurrency: currency,
          expectedDisplayCurrency: refreshedDisplayCurrency || user.displayCurrency || "CAD",
          confirmed: true,
          reason: reason.trim(),
        }),
      });
      await readResponse<{ id: number; displayCurrency: BalanceCurrency }>(response);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/admin/fees"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/user"] }),
      ]);
      onOpenChange(false);
    } catch (error) {
      const status = (error as Error & { status?: number }).status;
      setConfirmed(false);
      if (status === 409) {
        await queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
        const refreshedUsers = queryClient.getQueryData<ClientUser[]>(["/api/admin/users"]);
        const refreshedUser = refreshedUsers?.find(item => item.id === user.id);
        if (refreshedUser) {
          const latest = clientBalanceCurrency(refreshedUser);
          setRefreshedDisplayCurrency(latest);
          setCurrency(latest);
        }
        setSaveError("This preference changed elsewhere. The client list has been refreshed; close and reopen this panel before trying again.");
      } else {
        setSaveError(error instanceof Error ? error.message : "Could not save the display preference.");
      }
    } finally {
      setSaving(false);
    }
  };

  const money = (amount: string | number | undefined) =>
    amount === undefined || amount === null ? "Unavailable" : hidden ? "••••••" : formatBalance(amount, displayCurrency);

  return (
    <Dialog open={open} onOpenChange={value => { if (!saving) onOpenChange(value); }}>
      <DialogContent className="w-[calc(100dvw_-_2rem)] min-w-0 max-w-[calc(100dvw_-_2rem)] max-h-[90dvh] overflow-x-hidden overflow-y-auto border-slate-700 bg-slate-900 text-white sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Client display currency</DialogTitle>
          <DialogDescription className="min-w-0 [overflow-wrap:anywhere] text-slate-400">
            {user?.name} {user?.clientRef ? `· ${user.clientRef}` : ""} {user?.email ? `· ${user.email}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border border-slate-700 bg-slate-800/50 p-3">
            <div>
              <p className="text-xs uppercase tracking-wide text-slate-400">Current preference</p>
              <p className="mt-1 font-medium">
                {BALANCE_CURRENCY_INFO[displayCurrency].name} ({displayCurrency} · {BALANCE_CURRENCY_INFO[displayCurrency].symbol})
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" className="border-slate-600 text-slate-200 whitespace-nowrap shrink-0" onClick={() => setHidden(value => !value)}>
              {hidden ? <Eye className="mr-2 h-4 w-4" /> : <EyeOff className="mr-2 h-4 w-4" />}
              {hidden ? "Show balances" : "Hide balances"}
            </Button>
          </div>

          <div className="border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
            <p className="flex items-center gap-2 font-semibold"><ShieldAlert className="h-4 w-4 shrink-0" /> Presentation only — no conversion</p>
            <p className="mt-1 leading-relaxed text-amber-100/80">
              This changes how balances are displayed only. It does not convert amounts. Ledger amounts, historical records, pricing agreements, and the currency used for actual transfer settlement remain untouched.
            </p>
          </div>

          <fieldset className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <legend className="text-sm font-medium text-slate-200">
                Set client display preference ({BALANCE_CURRENCIES.length} currencies)
              </legend>
              <input
                type="search"
                value={currencySearch}
                onChange={event => setCurrencySearch(event.target.value)}
                placeholder="Filter by code or currency name…"
                aria-label="Filter currencies"
                className="w-full sm:w-56 border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-primary focus:outline-none"
                data-testid="input-currency-filter"
              />
            </div>
            <div className="grid max-h-56 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
              {BALANCE_CURRENCIES.filter(code => {
                const q = currencySearch.trim().toLowerCase();
                if (!q) return true;
                const info = BALANCE_CURRENCY_INFO[code];
                return code.toLowerCase().includes(q) || info.name.toLowerCase().includes(q) || info.symbol.toLowerCase().includes(q);
              }).map(code => {
                const info = BALANCE_CURRENCY_INFO[code];
                return (
                  <button
                    key={code}
                    type="button"
                    aria-pressed={currency === code}
                    disabled={saving}
                    onClick={() => { setCurrency(code); setConfirmed(false); }}
                    data-testid={`button-currency-${code}`}
                    className={`border p-2.5 text-left transition-colors ${currency === code ? "border-primary bg-primary/15 text-white" : "border-slate-700 bg-slate-800/40 text-slate-200 hover:border-slate-500"}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-sm font-semibold">{code}</span>
                      <span className="font-mono text-xs text-slate-300">{info.symbol}</span>
                    </div>
                    <span className="mt-1 block truncate text-xs text-slate-400">{info.name}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          <section className="space-y-3 border-t border-slate-700 pt-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">Client accounts</h3>
                <p className="text-xs text-slate-400">Amounts use the current saved display preference; full digits are retained. Fee-plan prices remain in their recorded currency.</p>
              </div>
              {accountsQuery.isFetching && <RefreshCw className="h-4 w-4 animate-spin text-slate-400" aria-label="Loading accounts" />}
            </div>
            {accountsQuery.isError ? (
              <div role="alert" className="border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">
                Could not load this client’s accounts. {accountsQuery.error instanceof Error ? accountsQuery.error.message : ""}
                <Button type="button" variant="ghost" className="ml-1 h-auto p-0 text-red-200 underline" onClick={() => accountsQuery.refetch()}>Retry</Button>
              </div>
            ) : accountsQuery.isLoading ? (
              <div className="space-y-2" aria-label="Loading account balances">
                <div className="h-14 animate-pulse bg-slate-800" />
                <div className="h-14 animate-pulse bg-slate-800" />
              </div>
            ) : (
              <div className="space-y-2">
                {(accountsQuery.data || []).map(account => {
                  const fee = feeSummary?.accounts.find(item => item.accountId === account.id);
                  const accCurr = accountCurrency(account, { displayCurrency });
                  const hasOverride = accountHasCurrencyOverride(account);
                  return (
                    <div key={account.id} className="border border-slate-700 bg-slate-800/30 p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-medium text-slate-100">{accountLabel(account)}</p>
                          <p className="text-xs text-slate-400">
                            {account.accountType} · #{account.id}
                            {hasOverride && (
                              <span className="ml-1.5 text-amber-300">
                                · Account currency: {accCurr} (independent of display currency)
                              </span>
                            )}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-mono text-sm font-semibold tabular-nums">
                            {account.balance === undefined || account.balance === null
                              ? "Unavailable"
                              : hidden
                                ? "••••••"
                                : formatBalance(account.balance, accCurr)}
                          </p>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={saving || deleting}
                            className="h-7 border-amber-500/40 px-2.5 text-xs text-amber-200 hover:bg-amber-500/10 whitespace-nowrap shrink-0 gap-1"
                            data-testid={`button-panel-switch-currency-${account.id}`}
                            onClick={() => setCurrencySwitchAccount(account)}
                          >
                            <Globe className="h-3.5 w-3.5" />
                            Switch Currency
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={saving || deleting}
                            className="h-7 border-red-500/40 px-2 text-xs text-red-300 hover:bg-red-500/10"
                            data-testid={`button-delete-account-${account.id}`}
                            onClick={() => {
                              setDeleteError("");
                              setDeleteTarget({ kind: "account", id: account.id, label: `${accountLabel(account)} (#${account.id})` });
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                      {fee && account.balance !== undefined && (
                        <AccountFeeBalance
                          cash={String(account.balance)}
                          unpaid={fee.unpaidTotal}
                          overdraft={fee.overdraft}
                          hidden={hidden}
                          dark
                          currency={accCurr}
                        />
                      )}
                    </div>
                  );
                })}
                {(accountsQuery.data || []).length === 0 && <p className="border border-slate-700 p-4 text-sm text-slate-400">No accounts are associated with this client.</p>}
              </div>
            )}
            {feesQuery.isLoading && <p className="text-xs text-slate-500">Checking fee liabilities…</p>}
            {(feeSummary || feesQuery.isError) && (
              <FeeLiability
                summary={feeSummary}
                hidden={hidden}
                currency={displayCurrency}
                accounts={accountsQuery.data}
                separateFromBalance
                 accountLinks={false}
                 error={feesQuery.isError}
                 retry={() => void feesQuery.refetch()}
              />
            )}
          </section>

          <div className="space-y-3 border-t border-slate-700 pt-4">
            <label htmlFor="display-currency-reason" className="block text-sm font-medium text-slate-200">Reason for change</label>
            <Textarea
              id="display-currency-reason"
              value={reason}
              maxLength={500}
              disabled={saving}
              onChange={event => setReason(event.target.value)}
              placeholder="Document why the display preference is being updated."
              className="min-h-20 border-slate-700 bg-slate-800 text-white placeholder:text-slate-500"
            />
            <p className="text-right text-xs text-slate-500">{reason.length}/500</p>
            <label className="flex items-start gap-2 text-sm text-slate-300">
              <Checkbox disabled={saving} checked={confirmed} onCheckedChange={value => setConfirmed(value === true)} className="mt-0.5 border-slate-500 data-[state=checked]:border-primary" />
              <span>I confirm this is a presentation preference only and does not change ledger or settlement currency.</span>
            </label>
          </div>

          {saveError && <p role="alert" className="border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{saveError}</p>}
          <section className="border-t border-slate-700 pt-4">
            <h3 className="text-sm font-semibold">Display preference history</h3>
            {auditQuery.isLoading ? <p className="text-sm text-slate-400">Loading history…</p>
              : auditQuery.isError ? <p role="alert" className="text-sm text-red-200">Could not load preference history. <button className="underline" onClick={() => void auditQuery.refetch()}>Retry</button></p>
              : !auditQuery.data?.length ? <p className="text-sm text-slate-400">No staff changes recorded.</p>
              : <ul className="mt-2 space-y-2 text-sm text-slate-300">{auditQuery.data.map(entry =>
                <li key={entry.id} className="border border-slate-700 p-2">
                  <div className="flex items-start justify-between gap-2">
                    <span>{balanceCurrencyLabel(entry.previousCurrency)} → {balanceCurrencyLabel(entry.displayCurrency)} · {entry.actor} · {new Date(entry.createdAt).toLocaleString()}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={saving || deleting}
                      className="h-6 px-1.5 text-red-300 hover:bg-red-500/10 hover:text-red-200"
                      data-testid={`button-delete-currency-audit-${entry.id}`}
                      onClick={() => {
                        setDeleteError("");
                        setDeleteTarget({ kind: "audit", id: entry.id, label: `Currency audit entry #${entry.id}` });
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <p className="mt-1 break-words">{entry.reason}</p>
                  <p className="text-xs text-slate-500">Confirmed · Presentation only</p>
                </li>)}</ul>}
          </section>
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" disabled={saving} variant="ghost" className="text-slate-300" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            type="button"
            disabled={!confirmed || !reason.trim() || reason.trim().length > 500 || saving || currency === displayCurrency}
            onClick={saveCurrency}
          >
            {saving && <RefreshCw className="mr-2 h-4 w-4 animate-spin" />}
            Save display preference
          </Button>
        </DialogFooter>
      </DialogContent>

      <Dialog open={!!deleteTarget} onOpenChange={next => { if (!next && !deleting) setDeleteTarget(null); }}>
        <DialogContent className="border-slate-700 bg-slate-900 text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-300">Confirm permanent deletion</DialogTitle>
            <DialogDescription className="text-slate-300">
              {deleteTarget?.kind === "account"
                ? `Delete account ${deleteTarget.label}? This permanently removes the account along with all associated transactions, holdings, institutional transfers, historical imports, and fee records.`
                : `Delete ${deleteTarget?.label}? This permanently removes this display preference audit log entry from the database.`}
            </DialogDescription>
          </DialogHeader>
          {deleteError && <p role="alert" className="text-sm text-red-300">{deleteError}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" disabled={deleting} className="text-slate-300" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button type="button" disabled={deleting} className="bg-red-600 text-white hover:bg-red-700" onClick={() => void confirmDelete()}>
              {deleting && <RefreshCw className="mr-2 h-4 w-4 animate-spin" />}
              Delete permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SwitchAccountCurrencyDialog
        account={currencySwitchAccount}
        user={user}
        adminKey={adminKey}
        onClose={() => setCurrencySwitchAccount(null)}
        onSuccess={() => {
          void accountsQuery.refetch();
          void feesQuery.refetch();
        }}
      />
    </Dialog>
  );
}

import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useAccounts, usePortfolioTransactions } from "@/hooks/use-finances";
import { useAuth } from "@/hooks/use-auth";
import { useClientControls } from "@/hooks/use-client-controls";
import { LayoutShell } from "@/components/layout-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, ArrowLeftRight, RotateCcw, Download, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { accountCurrency, clientBalanceCurrency, formatBalance, transactionDescription } from "@shared/balance-currency";
import { accountLabel, transactionDate, type CashPosting } from "@shared/account-display";
import { TransactionAmountBalance } from "@/components/transaction-amount-balance";
import { TransactionDetailModal, type TransactionDetailItem } from "@/components/transaction-detail-modal";
import { downloadMonthlyStatementPdf } from "@/lib/pdf-documents";

const PAGE_SIZE = 20;
type Transaction = TransactionDetailItem;

function dateSortValue(value: string | Date | null) {
  if (!value) return Number.NEGATIVE_INFINITY;
  const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
}

export default function TransactionsPage() {
  const { user } = useAuth();
  const { features } = useClientControls();
  const [, setLocation] = useLocation();
  const currency = clientBalanceCurrency(user);
  const { data: accounts, isLoading: accountsLoading, isError: accountsError, refetch: refetchAccounts } = useAccounts();
  const { data: transactions, isLoading: transactionsLoading, isError: transactionsError, refetch: refetchTransactions } = usePortfolioTransactions();
  const [search, setSearch] = useState("");
  const [accountFilter, setAccountFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedTxn, setSelectedTxn] = useState<{
    txn: Transaction;
    accountText: string;
    rowCurrency: ReturnType<typeof accountCurrency>;
    amountText: string;
  } | null>(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!features.canViewTransactions) {
      setLocation("/dashboard");
    }
  }, [features.canViewTransactions, setLocation]);

  const ownedAccounts = useMemo(() => (accounts ?? []).filter((a: any) => !a.isHiddenFromClient), [accounts]);
  const accountById = useMemo(() => new Map(ownedAccounts.map(account => [account.id, account])), [ownedAccounts]);

  const filteredTransactions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const fromMs = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : null;
    const toMs = toDate ? new Date(`${toDate}T23:59:59.999`).getTime() : null;
    return [...(transactions ?? []) as Transaction[]]
      .filter(transaction => {
        const from = transaction.fromAccountId == null ? undefined : accountById.get(transaction.fromAccountId);
        const to = transaction.toAccountId == null ? undefined : accountById.get(transaction.toAccountId);
        const accountMatches = accountFilter === "all" ||
          transaction.fromAccountId === Number(accountFilter) ||
          transaction.toAccountId === Number(accountFilter);
        const txType = String(transaction.transactionType || "transfer").toLowerCase();
        const typeMatches = typeFilter === "all" || txType === typeFilter ||
          (typeFilter === "wire" && /wire|external/i.test(`${txType} ${transaction.description || ""}`)) ||
          (typeFilter === "dividend" && /dividend/i.test(transaction.description || "")) ||
          (typeFilter === "interest" && /interest/i.test(`${txType} ${transaction.description || ""}`));
        const statusMatches = statusFilter === "all" || String(transaction.status || "").toLowerCase() === statusFilter;
        const ts = transaction.createdAt ? new Date(transaction.createdAt).getTime() : NaN;
        const dateMatches = (!fromMs || (Number.isFinite(ts) && ts >= fromMs)) && (!toMs || (Number.isFinite(ts) && ts <= toMs));
        const searchable = [
          transactionDescription(transaction.description, currency, transaction.transactionType),
          from ? accountLabel(from) : "",
          to ? accountLabel(to) : "",
        ].join(" ").toLocaleLowerCase();
        return accountMatches && typeMatches && statusMatches && dateMatches && (!query || searchable.includes(query));
      })
      .sort((a, b) => dateSortValue(b.createdAt) - dateSortValue(a.createdAt) || b.id - a.id);
  }, [transactions, accountById, accountFilter, typeFilter, statusFilter, fromDate, toDate, search, currency]);

  useEffect(() => setPage(1), [search, accountFilter, typeFilter, statusFilter, fromDate, toDate]);

  const pageCount = Math.max(1, Math.ceil(filteredTransactions.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleTransactions = filteredTransactions.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const retry = () => {
    if (accountsError) void refetchAccounts();
    if (transactionsError) void refetchTransactions();
  };

  const handleExportCsv = () => {
    const headers = ["Date", "Type", "Status", "Account", "Description", "Amount", "Currency"];
    const rows = filteredTransactions.map((tx) => {
      const from = tx.fromAccountId == null ? undefined : accountById.get(tx.fromAccountId);
      const to = tx.toAccountId == null ? undefined : accountById.get(tx.toAccountId);
      const rel = from ?? to;
      const rowCurr = accountCurrency(rel, user);
      const acctTxt = from && to ? `${accountLabel(from)} -> ${accountLabel(to)}` : rel ? accountLabel(rel) : "";
      const desc = transactionDescription(tx.description, rowCurr, tx.transactionType).replace(/"/g, '""');
      const dt = tx.createdAt ? new Date(tx.createdAt).toISOString() : "";
      return [dt, tx.transactionType || "transfer", tx.status, `"${acctTxt.replace(/"/g, '""')}"`, `"${desc}"`, tx.amount, rowCurr].join(",");
    });
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `veritas-transactions-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportPdf = () => {
    downloadMonthlyStatementPdf({
      statementPeriod: fromDate || toDate ? `${fromDate || "Start"} to ${toDate || "Present"}` : new Date().toISOString().slice(0, 7),
      generatedAt: new Date().toISOString(),
      client: { name: user?.name || "Client", email: user?.email || "" },
      accounts: ownedAccounts.map((a) => ({
        id: a.id,
        accountNumber: a.accountNumber,
        accountType: a.accountType,
        displayName: a.displayName,
        currency: accountCurrency(a, user),
        balance: String(a.balance || "0.00"),
      })),
      transactions: filteredTransactions.map((tx) => {
        const from = tx.fromAccountId == null ? undefined : accountById.get(tx.fromAccountId);
        const to = tx.toAccountId == null ? undefined : accountById.get(tx.toAccountId);
        const rowCurr = accountCurrency(from ?? to, user);
        return {
          id: tx.id,
          transactionType: tx.transactionType || "transfer",
          status: tx.status,
          amount: String(tx.amount),
          currency: rowCurr,
          description: transactionDescription(tx.description, rowCurr, tx.transactionType),
          createdAt: tx.createdAt ? new Date(tx.createdAt).toISOString() : new Date().toISOString(),
          fxRate: tx.fxRate,
          fxFromCurrency: tx.fxFromCurrency,
          fxToCurrency: tx.fxToCurrency,
        };
      }),
    });
  };

  if (!features.canViewTransactions) {
    return null;
  }

  return (
    <LayoutShell>
      <section className="space-y-5" data-testid="transactions-page" aria-labelledby="transactions-title">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between px-0.5">
          <div>
            <h1 id="transactions-title" className="font-sans text-[28px] sm:text-[32px] font-semibold tracking-tight text-slate-900 dark:text-foreground">
              Transaction History
            </h1>
            <p className="mt-1 text-xs text-slate-600 dark:text-muted-foreground">
              Recorded ledger activity across your accounts · Click any row for settlement provenance &amp; receipts
            </p>
          </div>
          {features.canExportStatements && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleExportCsv}
                disabled={filteredTransactions.length === 0}
                data-testid="transactions-export-csv"
                className="gap-1.5 text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleExportPdf}
                disabled={ownedAccounts.length === 0}
                data-testid="transactions-export-pdf"
                className="gap-1.5 text-xs"
              >
                <FileText className="h-3.5 w-3.5" />
                Statement PDF
              </Button>
            </div>
          )}
        </header>

        <div className="bg-white dark:bg-card border border-slate-200/90 dark:border-border rounded-lg p-3 shadow-xs space-y-2.5">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-muted-foreground" />
              <Input
                data-testid="transactions-search"
                aria-label="Search descriptions and account names"
                placeholder="Search descriptions or accounts"
                value={search}
                onChange={event => setSearch(event.target.value)}
                className="h-9 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background pl-9 text-xs"
              />
            </div>
            <label className="flex h-9 items-center gap-2 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 focus-within:ring-2 focus-within:ring-ring">
              <span className="shrink-0 text-xs font-medium text-slate-500 dark:text-muted-foreground">Account</span>
              <select
                data-testid="transactions-account-filter"
                aria-label="Filter by account"
                value={accountFilter}
                onChange={event => setAccountFilter(event.target.value)}
                disabled={accountsLoading || accountsError}
                className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none disabled:cursor-not-allowed disabled:opacity-60"
              >
                <option value="all">All accounts</option>
                {ownedAccounts.map(account => (
                  <option key={account.id} value={String(account.id)}>{accountLabel(account)}</option>
                ))}
              </select>
            </label>
            <label className="flex h-9 items-center gap-2 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3">
              <span className="shrink-0 text-xs font-medium text-slate-500 dark:text-muted-foreground">Type</span>
              <select
                data-testid="transactions-type-filter"
                value={typeFilter}
                onChange={e => setTypeFilter(e.target.value)}
                className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
              >
                <option value="all">All types</option>
                <option value="transfer">Transfers</option>
                <option value="wire">Wires</option>
                <option value="buy">Investments (Buy)</option>
                <option value="sell">Investments (Sell)</option>
                <option value="fee">Fees</option>
                <option value="dividend">Dividends</option>
                <option value="interest">Fixed-Term Yield</option>
              </select>
            </label>
            <label className="flex h-9 items-center gap-2 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3">
              <span className="shrink-0 text-xs font-medium text-slate-500 dark:text-muted-foreground">Status</span>
              <select
                data-testid="transactions-status-filter"
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
              >
                <option value="all">All statuses</option>
                <option value="completed">Completed</option>
                <option value="pending">Pending</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <label className="flex items-center gap-1.5 text-slate-500 dark:text-muted-foreground">
              <span>From</span>
              <input
                type="date"
                value={fromDate}
                onChange={e => setFromDate(e.target.value)}
                className="h-8 rounded border border-slate-200 dark:border-border bg-white dark:bg-background px-2 text-xs text-foreground"
              />
            </label>
            <label className="flex items-center gap-1.5 text-slate-500 dark:text-muted-foreground">
              <span>To</span>
              <input
                type="date"
                value={toDate}
                onChange={e => setToDate(e.target.value)}
                className="h-8 rounded border border-slate-200 dark:border-border bg-white dark:bg-background px-2 text-xs text-foreground"
              />
            </label>
            {(search || accountFilter !== "all" || typeFilter !== "all" || statusFilter !== "all" || fromDate || toDate) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  setSearch("");
                  setAccountFilter("all");
                  setTypeFilter("all");
                  setStatusFilter("all");
                  setFromDate("");
                  setToDate("");
                }}
              >
                Reset filters
              </Button>
            )}
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs">
          {accountsLoading || transactionsLoading ? (
            <div className="space-y-0 divide-y divide-slate-100 dark:divide-border/50" data-testid="transactions-loading" role="status" aria-label="Loading transaction history">
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="flex items-center gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/5" />
                    <Skeleton className="h-3 w-3/5" />
                  </div>
                  <Skeleton className="h-5 w-24" />
                </div>
              ))}
            </div>
          ) : accountsError || transactionsError ? (
            <div className="px-5 py-12 text-center" role="alert" data-testid="transactions-error">
              <p className="font-medium text-slate-900 dark:text-foreground">
                {transactionsError && accountsError
                  ? "Your transaction history and account details aren’t available right now."
                  : transactionsError
                    ? "Your transaction history isn’t available right now."
                    : "Your account details couldn’t be loaded."}
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-slate-500 dark:text-muted-foreground">
                {accountsError && !transactionsError
                  ? "Account names and filters depend on this information. Please retry, or contact your advisor if the problem continues."
                  : "Please retry. If the problem continues, contact your advisor."}
              </p>
              <Button variant="outline" className="mt-4 gap-2 rounded-md border-slate-200 dark:border-border" onClick={retry} data-testid="transactions-retry">
                <RotateCcw className="h-3.5 w-3.5" /> Retry
              </Button>
            </div>
          ) : (transactions ?? []).length === 0 ? (
            <div className="px-5 py-14 text-center" data-testid="transactions-empty">
              <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-md bg-slate-100 dark:bg-muted/60 text-slate-500 dark:text-muted-foreground">
                <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-slate-900 dark:text-foreground">No transactions yet</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">Your account activity will appear here.</p>
            </div>
          ) : filteredTransactions.length === 0 ? (
            <div className="px-5 py-14 text-center" data-testid="transactions-no-results">
              <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-md bg-slate-100 dark:bg-muted/60 text-slate-500 dark:text-muted-foreground">
                <Search className="h-4 w-4" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-slate-900 dark:text-foreground">No matching transactions</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">Try another search or account.</p>
              {(search || accountFilter !== "all") && (
                <Button variant="outline" size="sm" className="mt-3 rounded-md border-slate-200 dark:border-border text-xs" onClick={() => { setSearch(""); setAccountFilter("all"); }}>
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="hidden md:grid md:grid-cols-[130px_minmax(0,1fr)_100px_minmax(150px,auto)] gap-4 border-b border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-5 py-3 text-xs font-semibold text-slate-600 dark:text-muted-foreground">
                <span>Date</span>
                <span>Activity &amp; Account</span>
                <span>Status</span>
                <span className="text-right">Amount</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-border/50" role="list" aria-label="Transactions">
                {visibleTransactions.map(transaction => {
                  const fromAccount = transaction.fromAccountId == null ? undefined : accountById.get(transaction.fromAccountId);
                  const toAccount = transaction.toAccountId == null ? undefined : accountById.get(transaction.toAccountId);
                  const isInternal = Boolean(fromAccount && toAccount);
                  const isIncoming = Boolean(toAccount && !fromAccount);
                  const direction = accountFilter !== "all"
                    ? transaction.toAccountId === Number(accountFilter) ? "incoming" : "outgoing"
                    : isInternal ? "internal" : isIncoming ? "incoming" : fromAccount ? "outgoing" : "unknown";
                  const amountPrefix = direction === "internal" ? "↔ " : direction === "incoming" ? "+" : direction === "outgoing" ? "−" : "";
                  const accountText = isInternal
                    ? `${accountLabel(fromAccount!)} to ${accountLabel(toAccount!)}`
                    : fromAccount || toAccount
                      ? accountLabel((fromAccount || toAccount)!)
                      : "Account details unavailable";
                  const relevantAccount = accountFilter !== "all"
                    ? (fromAccount?.id === Number(accountFilter) ? fromAccount : toAccount)
                    : (fromAccount ?? toAccount);
                  const rowCurrency = accountCurrency(relevantAccount, user);
                  const description = transactionDescription(transaction.description, rowCurrency, transaction.transactionType);
                  const formattedDate = transaction.createdAt ? transactionDate(transaction.createdAt) : "Date unavailable";
                  const isPending = transaction.status === "pending";
                  const amountDisplay = features.forceHideBalances ? "••••••" : `${amountPrefix}${formatBalance(transaction.amount, rowCurrency)}`;
                  return (
                    <article
                      key={transaction.id}
                      role="button"
                      tabIndex={0}
                      data-testid={`transaction-row-${transaction.id}`}
                      onClick={() => setSelectedTxn({ txn: transaction, accountText, rowCurrency, amountText: amountDisplay })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedTxn({ txn: transaction, accountText, rowCurrency, amountText: amountDisplay });
                        }
                      }}
                      className="cursor-pointer grid min-w-0 grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[130px_minmax(0,1fr)_100px_minmax(150px,auto)] items-start md:items-center gap-x-4 gap-y-1 px-5 py-4 transition-colors hover:bg-slate-50/70 dark:hover:bg-muted/20"
                    >
                      <div className="hidden md:block font-sans tabular-nums text-xs text-slate-500 dark:text-muted-foreground whitespace-nowrap">
                        {formattedDate}
                      </div>

                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium text-slate-900 dark:text-foreground [overflow-wrap:anywhere]">
                          {description || "Transaction"}
                        </p>
                        <p className="mt-1 break-words text-xs text-slate-500 dark:text-muted-foreground [overflow-wrap:anywhere]">
                          <span>{accountText}</span>
                          <span className="md:hidden">
                            <span aria-hidden="true"> · </span>
                            <span className="font-sans tabular-nums">{formattedDate}</span>
                            <span aria-hidden="true"> · </span>
                            <span className={cn(
                              "font-semibold capitalize",
                              isPending
                                ? "text-amber-700 dark:text-amber-300"
                                : transaction.status === "failed"
                                  ? "text-rose-700 dark:text-rose-400"
                                  : "text-slate-600 dark:text-muted-foreground"
                            )}>
                              {transaction.status}
                            </span>
                          </span>
                        </p>
                      </div>

                      <div className="hidden md:block">
                        <span className={cn(
                          "text-xs font-semibold capitalize",
                          isPending
                            ? "text-amber-700 dark:text-amber-300"
                            : transaction.status === "completed"
                              ? "text-emerald-700 dark:text-emerald-400"
                              : transaction.status === "failed"
                                ? "text-rose-700 dark:text-rose-400"
                                : "text-slate-600 dark:text-muted-foreground"
                        )}>
                          {transaction.status}
                        </span>
                      </div>

                      <div className="flex min-w-0 shrink-0 flex-col items-end text-right">
                        <TransactionAmountBalance
                          amount={features.forceHideBalances ? "••••••" : `${amountPrefix}${formatBalance(transaction.amount, rowCurrency)}`}
                          currency={rowCurrency}
                          postings={features.forceHideBalances ? [] : (transaction.cashPostings || []).filter(posting =>
                            accountFilter === "all" || posting.accountId === Number(accountFilter)
                          )}
                          amountClassName={cn(
                            "text-sm font-semibold",
                            isPending ? "text-amber-700 dark:text-amber-300" :
                              direction === "incoming" ? "text-emerald-700 dark:text-emerald-400" :
                                direction === "outgoing" ? "text-slate-900 dark:text-foreground" : "text-slate-600 dark:text-muted-foreground"
                          )}
                          showAccountNames={isInternal && accountFilter === "all"}
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
              <footer className="flex flex-col gap-3 border-t border-slate-100 dark:border-border bg-slate-50/70 dark:bg-muted/15 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-slate-500 dark:text-muted-foreground" aria-live="polite" data-testid="transactions-pagination-summary">
                  Showing {(currentPage - 1) * PAGE_SIZE + 1}–{Math.min(currentPage * PAGE_SIZE, filteredTransactions.length)} of {filteredTransactions.length}
                </p>
                <nav className="flex items-center justify-between gap-2 sm:justify-end" aria-label="Transaction pages" data-testid="transactions-pagination">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-9 rounded-md border-slate-200 dark:border-border text-xs"
                    disabled={currentPage <= 1}
                    onClick={() => setPage(value => Math.max(1, value - 1))}
                    data-testid="transactions-previous-page"
                  >
                    Previous
                  </Button>
                  <span className="min-w-20 text-center text-xs tabular-nums text-slate-500 dark:text-muted-foreground">
                    Page {currentPage} of {pageCount}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-9 rounded-md border-slate-200 dark:border-border text-xs"
                    disabled={currentPage >= pageCount}
                    onClick={() => setPage(value => Math.min(pageCount, value + 1))}
                    data-testid="transactions-next-page"
                  >
                    Next
                  </Button>
                </nav>
              </footer>
            </>
          )}
        </div>
      </section>
      <TransactionDetailModal
        transaction={selectedTxn?.txn ?? null}
        open={Boolean(selectedTxn)}
        onOpenChange={(open) => {
          if (!open) setSelectedTxn(null);
        }}
        holderName={user?.name || "Client"}
        accountLabelText={selectedTxn?.accountText || ""}
        currency={selectedTxn?.rowCurrency ?? currency}
        displayAmount={selectedTxn?.amountText || ""}
        scopedAccountId={accountFilter === "all" ? undefined : Number(accountFilter)}
        hideBalances={features.forceHideBalances}
      />
    </LayoutShell>
  );
}

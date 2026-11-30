import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ArchiveRestore, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { adminRecoveryRequestPath } from "@shared/client-settings";
import { adminFetch } from "./admin-status";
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
import { ToastAction } from "@/components/ui/toast";

export type DeletedArchiveEntry = {
  id: number;
  entityKind: string;
  entityId: string;
  batchId: string | null;
  title: string;
  summary: string | null;
  reverseBalance: boolean;
  deletedByStaffName: string | null;
  deletedAt: string;
};

export function invalidateAllAdminQueries(qc: QueryClient) {
  const keys = [
    ["/api/admin/users"],
    ["/api/admin/accounts"],
    ["/api/admin/applications"],
    ["/api/admin/transactions"],
    ["/api/admin/transactions", "pending"],
    ["/api/admin/postings"],
    ["/api/admin/institutional-transfers"],
    ["/api/admin/payees"],
    ["/api/admin/account-requests"],
    ["/api/admin/investments"],
    ["/api/admin/cards"],
    ["/api/admin/audit-trail"],
    ["/api/admin/stats"],
    ["/api/admin/deleted-records"],
    ["/api/admin/fees"],
    [adminRecoveryRequestPath],
  ];
  for (const queryKey of keys) {
    void qc.invalidateQueries({ queryKey });
  }
}

export async function restoreDeletedArchive({
  adminKey,
  undoId,
  batchId,
  qc,
  toast,
}: {
  adminKey: string;
  undoId?: number | null;
  batchId?: string | null;
  qc: QueryClient;
  toast: (opts: any) => any;
}) {
  try {
    const endpoint = batchId
      ? "/api/admin/deleted-records/restore-batch"
      : `/api/admin/deleted-records/${undoId}/restore`;
    const res = await adminFetch(endpoint, adminKey, {
      method: "POST",
      ...(batchId ? { body: JSON.stringify({ batchId }) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || "Could not restore deleted record");
    invalidateAllAdminQueries(qc);
    toast({
      title: batchId ? "Deleted Batch Restored" : "Record Restored",
      description: batchId
        ? `Restored ${data.restoredCount ?? ""} record(s) from the archive.`
        : `${data.title || "Record"} has been restored.`,
    });
  } catch (err: any) {
    toast({
      title: "Restore Failed",
      description: err?.message || "Unable to restore deleted record.",
      variant: "destructive",
    });
  }
}

export function notifyAdminDeleteSuccess({
  toast,
  title,
  description,
  adminKey,
  undoId,
  batchId,
  qc,
}: {
  toast: (opts: any) => any;
  title: string;
  description: string;
  adminKey: string;
  undoId?: number | null;
  batchId?: string | null;
  qc: QueryClient;
}) {
  const canUndo = Boolean(batchId || (typeof undoId === "number" && undoId > 0));
  toast({
    title,
    description,
    action: canUndo ? (
      <ToastAction
        altText="Undo delete"
        onClick={() => void restoreDeletedArchive({ adminKey, undoId, batchId, qc, toast })}
        data-testid="button-toast-undo-delete"
      >
        <RotateCcw className="w-3.5 h-3.5 mr-1" />
        Undo
      </ToastAction>
    ) : undefined,
  });
}

export function AdminBulkBar({
  totalCount,
  selectedCount,
  allSelected,
  onToggleAll,
  onClear,
  onDeleteSelected,
  isDeleting,
  label = "row(s)",
  testIdPrefix,
}: {
  totalCount: number;
  selectedCount: number;
  allSelected: boolean;
  onToggleAll: () => void;
  onClear: () => void;
  onDeleteSelected: () => void;
  isDeleting?: boolean;
  label?: string;
  testIdPrefix: string;
}) {
  if (totalCount === 0) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700/80 bg-slate-900/60 px-3.5 py-2 text-xs"
      data-testid={`${testIdPrefix}-bulk-bar`}
    >
      <div className="flex items-center gap-2.5">
        <Checkbox
          checked={allSelected}
          onCheckedChange={() => onToggleAll()}
          aria-label={`Select all ${label}`}
          data-testid={`${testIdPrefix}-select-all`}
        />
        <span className="text-slate-300 font-medium">
          {selectedCount > 0 ? `${selectedCount} of ${totalCount} ${label} selected` : `Select all (${totalCount})`}
        </span>
      </div>
      {selectedCount > 0 && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onClear}
            className="h-7 px-2 text-xs text-slate-400 hover:text-white"
          >
            Clear
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={isDeleting}
            onClick={onDeleteSelected}
            data-testid={`${testIdPrefix}-bulk-delete`}
            className="h-7 px-3 text-xs gap-1.5"
          >
            {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            Delete Selected ({selectedCount})
          </Button>
        </div>
      )}
    </div>
  );
}

export function AdminBulkConfirmDialog({
  open,
  onOpenChange,
  count,
  entityLabel,
  showReverseBalanceOption = false,
  reverseBalance,
  onReverseBalanceChange,
  onConfirm,
  isPending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count: number;
  entityLabel: string;
  showReverseBalanceOption?: boolean;
  reverseBalance?: boolean;
  onReverseBalanceChange?: (next: boolean) => void;
  onConfirm: () => void;
  isPending: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!isPending) onOpenChange(next); }}>
      <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-white">
            Delete {count} {entityLabel}?
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400 leading-relaxed">
            This removes {count} selected {entityLabel} from active records. A restorable snapshot will be saved to the
            Admin Restore Archive so you can undo this deletion if needed.
          </DialogDescription>
        </DialogHeader>
        {showReverseBalanceOption && onReverseBalanceChange && (
          <label className="flex items-start gap-2.5 rounded-md border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-300 cursor-pointer">
            <Checkbox
              checked={Boolean(reverseBalance)}
              onCheckedChange={(v) => onReverseBalanceChange(v === true)}
              className="mt-0.5"
            />
            <span>
              Reverse completed balance impact on affected client accounts when deleting these transactions.
            </span>
          </label>
        )}
        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={() => onOpenChange(false)}
            className="border-slate-700 text-slate-300"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isPending}
            onClick={onConfirm}
            data-testid="button-confirm-bulk-delete"
          >
            {isPending && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
            Delete {count} Selected
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DeletedArchiveModal({
  open,
  onOpenChange,
  adminKey,
  toast,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adminKey: string;
  toast: (opts: any) => any;
}) {
  const qc = useQueryClient();
  const [kindFilter, setKindFilter] = useState("all");

  const archiveQuery = useQuery<DeletedArchiveEntry[]>({
    queryKey: ["/api/admin/deleted-records"],
    enabled: open,
    queryFn: async () => {
      const res = await adminFetch("/api/admin/deleted-records", adminKey);
      const data = await res.json().catch(() => []);
      if (!res.ok) throw new Error(data?.message || "Failed to load deleted archive");
      return data;
    },
  });

  const restoreOneMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/deleted-records/${id}/restore`, adminKey, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Restore failed");
      return data;
    },
    onSuccess: (data) => {
      invalidateAllAdminQueries(qc);
      void archiveQuery.refetch();
      toast({
        title: "Record Restored",
        description: `${data.title || "Record"} restored to active records.`,
      });
    },
    onError: (err: any) => toast({ title: "Restore Failed", description: err.message, variant: "destructive" }),
  });

  const restoreBatchMutation = useMutation({
    mutationFn: async (batchId: string) => {
      const res = await adminFetch("/api/admin/deleted-records/restore-batch", adminKey, {
        method: "POST",
        body: JSON.stringify({ batchId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Batch restore failed");
      return data;
    },
    onSuccess: (data) => {
      invalidateAllAdminQueries(qc);
      void archiveQuery.refetch();
      toast({
        title: "Batch Restored",
        description: `Restored ${data.restoredCount ?? ""} record(s).`,
      });
    },
    onError: (err: any) => toast({ title: "Batch Restore Failed", description: err.message, variant: "destructive" }),
  });

  const purgeMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/deleted-records/${id}`, adminKey, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Purge failed");
      return data;
    },
    onSuccess: () => {
      void archiveQuery.refetch();
      toast({ title: "Snapshot Purged" });
    },
    onError: (err: any) => toast({ title: "Purge Failed", description: err.message, variant: "destructive" }),
  });

  const rows = archiveQuery.data ?? [];
  const kinds = Array.from(new Set(rows.map((r) => r.entityKind))).sort();
  const filtered = kindFilter === "all" ? rows : rows.filter((r) => r.entityKind === kindFilter);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="bg-[#0E1623] border-slate-800 text-white sm:max-w-3xl max-h-[88dvh] flex flex-col"
        data-testid="deleted-archive-modal"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-white">
            <ArchiveRestore className="w-4 h-4 text-emerald-400" />
            Deleted Records Restore Archive
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400">
            Restore accidentally deleted clients, accounts, transfers, applications, beneficiaries, cards, holdings, or recovery requests.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            className="h-8 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
            aria-label="Filter archive by record type"
          >
            <option value="all">All record types ({rows.length})</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {k.replace(/_/g, " ")}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void archiveQuery.refetch()}
            className="h-8 border-slate-700 text-xs text-slate-200"
          >
            Refresh
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/80 pr-1">
          {archiveQuery.isLoading ? (
            <div className="py-10 text-center text-xs text-slate-400">Loading deleted archive…</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              No restorable deleted records in the archive.
            </div>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.id}
                data-testid={`archive-entry-${entry.id}`}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                      {entry.entityKind.replace(/_/g, " ")}
                    </span>
                    <span className="text-sm font-medium text-white break-words">{entry.title}</span>
                    {entry.reverseBalance && (
                      <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        Balance Reversed
                      </span>
                    )}
                  </div>
                  {entry.summary && <p className="text-xs text-slate-400 break-words">{entry.summary}</p>}
                  <p className="text-[11px] text-slate-500">
                    Deleted {new Date(entry.deletedAt).toLocaleString()}
                    {entry.deletedByStaffName ? ` by ${entry.deletedByStaffName}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {entry.batchId && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={restoreBatchMutation.isPending || restoreOneMutation.isPending}
                      onClick={() => restoreBatchMutation.mutate(entry.batchId!)}
                      className="h-7 px-2.5 text-xs border-sky-500/40 text-sky-300 hover:bg-sky-500/10"
                    >
                      Restore Batch
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    disabled={restoreOneMutation.isPending || restoreBatchMutation.isPending}
                    onClick={() => restoreOneMutation.mutate(entry.id)}
                    data-testid={`button-restore-archive-${entry.id}`}
                    className="h-7 px-2.5 text-xs bg-emerald-600 hover:bg-emerald-500 text-white gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={purgeMutation.isPending}
                    onClick={() => purgeMutation.mutate(entry.id)}
                    title="Permanently discard snapshot"
                    className="h-7 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-950/30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

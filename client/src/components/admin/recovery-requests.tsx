import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { adminRecoveryRequestPath, type RecoveryRequest } from "@shared/client-settings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import {
  AdminBulkBar,
  AdminBulkConfirmDialog,
  invalidateAllAdminQueries,
  notifyAdminDeleteSuccess,
} from "./admin-bulk-undo";

export function AdminRecoveryRequests({ adminKey }: { adminKey: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<RecoveryRequest | null>(null);
  const [verified, setVerified] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<RecoveryRequest | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);

  const request = async (path: string, body?: object, method?: "GET" | "POST" | "DELETE") => {
    const resolvedMethod = method ?? (body ? "POST" : "GET");
    const response = await fetch(path, {
      method: resolvedMethod,
      headers: {
        "Authorization": `Bearer ${adminKey}`,
        "x-admin-key": adminKey,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "The request could not be completed.");
    return result;
  };
  const requests = useQuery<RecoveryRequest[]>({
    queryKey: [adminRecoveryRequestPath],
    queryFn: () => request(adminRecoveryRequestPath),
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 30000,
  });

  useEffect(() => {
    const validIds = new Set((requests.data ?? []).map((r) => r.id));
    setSelectedIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [requests.data]);

  const review = useMutation({
    gcTime: 0,
    mutationFn: async (action: "issue" | "reject") =>
      request(`${adminRecoveryRequestPath}/${selected!.id}/${action}`, { identityVerified: verified }, "POST"),
    onSuccess: result => {
      if (result.recoveryCodes) setCodes(result.recoveryCodes);
      else setSelected(null);
      review.reset();
      void requests.refetch();
    },
    onError: (e: Error) => setError(e.message),
  });
  const deleteMutation = useMutation({
    gcTime: 0,
    mutationFn: async (id: number) => request(`${adminRecoveryRequestPath}/${id}`, undefined, "DELETE"),
    onSuccess: (data, id) => {
      setDeleteTarget(null);
      setDeleteError("");
      setSelectedIds((prev) => prev.filter((x) => x !== id));
      invalidateAllAdminQueries(qc);
      void requests.refetch();
      notifyAdminDeleteSuccess({
        toast,
        title: "Recovery request deleted",
        description: data?.message || "Recovery request archived and removed.",
        adminKey,
        undoId: data?.undoId,
        qc,
      });
    },
    onError: (e: Error) => setDeleteError(e.message),
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: number[]) =>
      request("/api/admin/bulk-delete", { kind: "recovery_request", ids }, "POST"),
    onSuccess: (data) => {
      setBulkConfirmOpen(false);
      setSelectedIds([]);
      invalidateAllAdminQueries(qc);
      void requests.refetch();
      notifyAdminDeleteSuccess({
        toast,
        title: "Recovery requests deleted",
        description: `Removed ${data?.deletedCount ?? 0} recovery request(s).`,
        adminKey,
        batchId: data?.batchId,
        qc,
      });
    },
    onError: (e: Error) => {
      toast({ title: "Bulk delete failed", description: e.message, variant: "destructive" });
    },
  });

  const close = () => { setSelected(null); setVerified(false); setCodes(null); setError(""); review.reset(); };
  const rows = requests.data ?? [];
  const allSelected = rows.length > 0 && rows.every((r) => selectedIds.includes(r.id));

  return (
    <Card className="border-slate-700 bg-slate-800/40">
      <CardHeader className="p-3.5 sm:p-6"><CardTitle>Recovery-code requests</CardTitle>
        <p className="text-sm text-slate-300">Verify the client's identity before issuing codes. Never send them through public messages or ordinary email.</p>
      </CardHeader>
      <CardContent className="p-3.5 sm:p-6 pt-0 sm:pt-0 space-y-3">
        {rows.length > 0 && (
          <AdminBulkBar
            totalCount={rows.length}
            selectedCount={selectedIds.length}
            allSelected={allSelected}
            onToggleAll={() => setSelectedIds(allSelected ? [] : rows.map((r) => r.id))}
            onClear={() => setSelectedIds([])}
            onDeleteSelected={() => setBulkConfirmOpen(true)}
            isDeleting={bulkDeleteMutation.isPending}
            label="recovery request(s)"
            testIdPrefix="recovery"
          />
        )}
        {requests.isLoading ? <p role="status">Loading requests…</p> : requests.isError ? (
          <p role="alert">Requests could not be loaded. <Button variant="outline" onClick={() => void requests.refetch()}>Try again</Button></p>
        ) : !rows.length ? <p>No recovery-code requests.</p> : (
          <div className="divide-y divide-slate-700">
            {rows.map(item => (
              <div key={item.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3.5 sm:py-4" data-testid={`recovery-request-${item.id}`}>
                <div className="flex items-start gap-3 min-w-0">
                  <Checkbox
                    checked={selectedIds.includes(item.id)}
                    onCheckedChange={(checked) =>
                      setSelectedIds((prev) =>
                        checked === true ? Array.from(new Set([...prev, item.id])) : prev.filter((x) => x !== item.id),
                      )
                    }
                    aria-label={`Select recovery request ${item.id}`}
                    data-testid={`checkbox-recovery-${item.id}`}
                    className="mt-1 shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="font-medium truncate">{item.name}</p>
                    <p className="text-sm text-slate-300">{item.clientRef} · {new Date(item.createdAt).toLocaleDateString("en-GB")}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto pl-7 sm:pl-0">
                  {item.status === "pending" ? <Button size="sm" onClick={() => { setSelected(item); setVerified(false); setError(""); }}>Review request</Button>
                    : <span className="text-sm capitalize">{item.status}</span>}
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-red-500/40 text-red-400 hover:bg-red-500/10"
                    data-testid={`button-delete-recovery-${item.id}`}
                    onClick={() => { setDeleteError(""); setDeleteTarget(item); }}
                  >
                    <Trash2 className="mr-1 h-3.5 w-3.5" />
                    Delete
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
        <Dialog open={selected !== null} onOpenChange={open => { if (!open && !review.isPending) close(); }}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" onInteractOutside={event => { if (review.isPending) event.preventDefault(); }}>
            <DialogHeader><DialogTitle>{codes ? "One-time recovery codes" : "Review recovery-code request"}</DialogTitle>
              <DialogDescription>{selected?.name} · {selected?.clientRef}</DialogDescription>
            </DialogHeader>
            {codes ? <>
              <p className="text-sm">These codes are shown only once. Save them for secure delivery to the verified client. Old recovery codes have been replaced and the client's signed-in sessions have ended.</p>
              <div aria-label="One-time recovery codes" className="grid grid-cols-2 gap-2">
                {codes.map(code => <code key={code} className="break-all border border-border p-2 text-center text-sm">{code}</code>)}
              </div>
              <Button onClick={close}>Done</Button>
            </> : <>
              <p className="text-sm">Issuing codes replaces the old set and signs the client out of all devices. It does not disable their authenticator.</p>
              <div className="flex items-start gap-3">
                <Checkbox id="recovery-identity-verified" checked={verified} onCheckedChange={value => setVerified(value === true)} />
                <Label htmlFor="recovery-identity-verified">I have verified this client's identity through our approved process.</Label>
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <div className="flex flex-col-reverse sm:flex-row sm:flex-wrap gap-2">
                <Button className="w-full sm:w-auto" variant="ghost" disabled={review.isPending} onClick={close}>Cancel</Button>
                <Button className="w-full sm:w-auto" variant="outline" disabled={review.isPending} onClick={() => { setError(""); review.mutate("reject"); }}>Decline request</Button>
                <Button className="w-full sm:w-auto" disabled={!verified || review.isPending} onClick={() => { setError(""); review.mutate("issue"); }}>Issue recovery codes</Button>
              </div>
            </>}
          </DialogContent>
        </Dialog>

        <Dialog open={deleteTarget !== null} onOpenChange={open => { if (!open && !deleteMutation.isPending) setDeleteTarget(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Delete recovery-code request?</DialogTitle>
              <DialogDescription>
                {deleteTarget ? `Permanently delete recovery request #${deleteTarget.id} for ${deleteTarget.name} (${deleteTarget.clientRef})?` : ""}
              </DialogDescription>
            </DialogHeader>
            {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
            <DialogFooter className="gap-2">
              <Button variant="ghost" disabled={deleteMutation.isPending} onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button variant="destructive" disabled={deleteMutation.isPending} onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}>
                Delete permanently
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <AdminBulkConfirmDialog
          open={bulkConfirmOpen}
          onOpenChange={setBulkConfirmOpen}
          count={selectedIds.length}
          entityLabel="recovery request(s)"
          onConfirm={() => bulkDeleteMutation.mutate(selectedIds)}
          isPending={bulkDeleteMutation.isPending}
        />
      </CardContent>
    </Card>
  );
}

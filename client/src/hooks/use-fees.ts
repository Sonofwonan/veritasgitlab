import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiRequest } from "@/lib/queryClient";
import type { ClientFees, ClientFeeSummary, ClientAccountSnapshot, FeeOverview, FeePreview, FeeRunResult } from "@shared/fees";
import { useAuth } from "@/hooks/use-auth";

export function useClientFeeSummary() {
  const { user } = useAuth();
  const query = useQuery<ClientFeeSummary>({
    queryKey: ["/api/fees", "summary", user?.id],
    queryFn: async () => (await apiRequest("GET", "/api/fees/summary")).json(),
    enabled: !!user,
    refetchInterval: 30000,
  });
  return query;
}

export function useClientAccountSnapshot() {
  const { user } = useAuth();
  return useQuery<ClientAccountSnapshot>({
    // Existing balance-changing mutations invalidate the /api/accounts prefix.
    // Keep this response whole; never copy either half into independent caches.
    queryKey: ["/api/accounts", "snapshot", user?.id],
    queryFn: async ({ signal }) =>
      (await apiRequest("GET", "/api/accounts/snapshot", undefined, signal)).json(),
    enabled: !!user,
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
  });
}

export function useClientFees(accountId: number) {
  const client = useQueryClient();
  const query = useQuery<ClientFees>({
    queryKey: ["/api/fees", accountId],
    queryFn: async () => (await apiRequest("GET", `/api/accounts/${accountId}/fees`)).json(),
    enabled: Number.isInteger(accountId) && accountId > 0,
    refetchInterval: 30000,
  });
  useEffect(() => {
    if (!query.data?.assessments) return;
    // A production worker/admin can settle or refund while this client is viewing the account.
    // React Query structural sharing prevents unchanged polling responses triggering more fetches.
    void client.invalidateQueries({ queryKey: ["/api/accounts", accountId, "transactions"] });
    void client.invalidateQueries({ queryKey: ["/api/accounts"], exact: true });
  }, [query.data?.assessments, accountId, client]);
  return query;
}
export function useClientFeeAction(accountId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ enrollmentId, action, scheduleId }: { enrollmentId: number; action: "accept" | "end"; scheduleId?: number }) =>
      (await apiRequest("POST", `/api/fees/enrollments/${enrollmentId}/${action}`,
        action === "accept" ? { scheduleId, accepted: true } : {})).json(),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["/api/fees", accountId] });
      client.invalidateQueries({ queryKey: ["/api/fees", "summary"] });
      client.invalidateQueries({ queryKey: ["/api/accounts"] });
    },
  });
}
export function useClientManagementAction(accountId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ contractId, action }: { contractId: number; action: "accept" | "end" }) =>
      (await apiRequest("POST", `/api/fees/management/${contractId}/${action}`,
        action === "accept" ? { accepted: true } : {})).json(),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["/api/fees", accountId] });
      client.invalidateQueries({ queryKey: ["/api/fees", "summary"] });
      client.invalidateQueries({ queryKey: ["/api/accounts"] });
    },
  });
}
async function feeAdminRequest<T>(key: string, path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/admin/fees${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${key}`,
      "x-admin-key": key,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || "Fee request failed");
  return data;
}
export function useAdminFees(adminKey: string) {
  return useQuery<FeeOverview>({
    queryKey: ["/api/admin/fees"],
    queryFn: () => feeAdminRequest(adminKey, ""),
    refetchInterval: 30000,
  });
}
export function useFeePreview(adminKey: string) {
  return useQuery<FeePreview>({
    queryKey: ["/api/admin/fees/preview"],
    queryFn: () => feeAdminRequest(adminKey, "/preview"),
    refetchInterval: 30000,
  });
}
// POST paths: /schedules, /offers, /structure-rules, /structure-rules/:id/apply, /structure-rules/apply-all,
// /management/templates, /management/offers, /custom-charge, /settings, /enforce-all, /accounts/:id/control, /run,
// /enrollments/:id/state, /assessments/:id/retry|waive|refund.
// PATCH paths: /schedules/:id, /structure-rules/:id, /management/templates/:id, /management/:id.
// DELETE paths: /schedules/:id, /structure-rules/:id, /management/templates/:id, /enrollments/:id, /management/:id, /assessments/:id, /audit/:id.
export function useAdminFeeAction(adminKey: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body, method = "POST" }: { path: string; body?: unknown; method?: "POST" | "PATCH" | "DELETE" }) =>
      feeAdminRequest<FeeRunResult | unknown>(adminKey, path, method, body),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["/api/admin/fees"] });
      client.invalidateQueries({ queryKey: ["/api/admin/fees/preview"] });
      client.invalidateQueries({ queryKey: ["/api/admin/transactions"] });
      client.invalidateQueries({ queryKey: ["/api/admin/users"] });
      client.invalidateQueries({ queryKey: ["/api/admin/clients"] });
      client.invalidateQueries({ queryKey: ["/api/admin/accounts"] });
      client.invalidateQueries({ queryKey: ["/api/admin/stats"] });
      client.invalidateQueries({ queryKey: ["/api/admin/audit-trail"] });
      client.invalidateQueries({ queryKey: ["/api/accounts"] });
      client.invalidateQueries({ queryKey: ["/api/fees"] });
    },
  });
}

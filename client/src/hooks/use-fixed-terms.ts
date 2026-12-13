import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FixedTermPosition, FixedTermProduct } from "@shared/fixed-terms";
import { api } from "@shared/routes";
import { apiRequest } from "@/lib/queryClient";

export function useFixedTermProducts(enabled = true) {
  return useQuery<FixedTermProduct[]>({
    queryKey: ["/api/fixed-terms/products"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/fixed-terms/products");
      return res.json();
    },
    enabled,
    refetchInterval: 60000,
  });
}

export function useFixedTermPositions(enabled = true) {
  return useQuery<FixedTermPosition[]>({
    queryKey: ["/api/fixed-terms/positions"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/fixed-terms/positions");
      return res.json();
    },
    enabled,
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
  });
}

export function useSubscribeFixedTerm() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      productId: number;
      accountId: number;
      amount: string;
      autoRenew?: boolean;
      agreedToTerms: true;
    }) => {
      const res = await apiRequest("POST", "/api/fixed-terms/subscribe", data);
      return (await res.json()) as FixedTermPosition;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/fixed-terms/positions"] });
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/accounts/snapshot"] });
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
    },
  });
}

export function useToggleFixedTermAutoRenew() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, autoRenew }: { id: number; autoRenew: boolean }) => {
      const res = await apiRequest("PATCH", `/api/fixed-terms/positions/${id}/auto-renew`, { autoRenew });
      return (await res.json()) as FixedTermPosition;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/fixed-terms/positions"] });
    },
  });
}

export function useRequestEarlyExitFixedTerm() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: number; reason: string }) => {
      const res = await apiRequest("POST", `/api/fixed-terms/positions/${id}/request-early-exit`, { reason });
      return (await res.json()) as FixedTermPosition;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/fixed-terms/positions"] });
    },
  });
}

export function useRedeemMaturedFixedTerm() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, destinationAccountId }: { id: number; destinationAccountId?: number }) => {
      const res = await apiRequest("POST", `/api/fixed-terms/positions/${id}/redeem`, { destinationAccountId });
      return (await res.json()) as FixedTermPosition;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/fixed-terms/positions"] });
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/accounts/snapshot"] });
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
    },
  });
}

export function useRequestHoldingEarlyRelease() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: number; reason: string }) => {
      const res = await apiRequest("POST", `/api/investments/${id}/request-early-release`, { reason });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.investments.list.path] });
    },
  });
}

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@shared/routes";
import { apiRequest } from "@/lib/queryClient";

// ACCOUNTS
export function useAccounts() {
  return useQuery({
    queryKey: [api.accounts.list.path],
    queryFn: async () => {
      const res = await apiRequest("GET", api.accounts.list.path);
      return api.accounts.list.responses[200].parse(await res.json());
    },
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
  });
}

export type AccountOpeningRequestItem = {
  id: number;
  userId: number;
  accountType: string;
  requestedDisplayName: string | null;
  ownershipStructure: string;
  investmentObjective: string;
  riskTolerance: string;
  fundingSource: string;
  expectedInitialFunding: string;
  jurisdiction: string;
  additionalNotes: string | null;
  status: "pending" | "approved" | "rejected";
  adminNotes: string | null;
  createdAccountId: number | null;
  createdAccountNumber: string | null;
  createdAccountLabel: string | null;
  reviewedAt: string | null;
  createdAt: string;
};

export type CreateAccountOpeningRequestInput = {
  accountType: string;
  requestedDisplayName?: string;
  ownershipStructure: string;
  investmentObjective: string;
  riskTolerance: string;
  fundingSource: string;
  expectedInitialFunding: string;
  jurisdiction: string;
  additionalNotes?: string;
  clientDeclarationAccepted: true;
};

export function useAccountRequests() {
  return useQuery<AccountOpeningRequestItem[]>({
    queryKey: ["/api/account-requests"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/account-requests");
      return res.json();
    },
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
  });
}

export function useCreateAccountRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: CreateAccountOpeningRequestInput) => {
      const res = await apiRequest("POST", "/api/account-requests", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/account-requests"] });
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
    },
  });
}

export function useDeleteAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", api.accounts.get.path.replace(":id", id.toString()));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
    },
  });
}

// INVESTMENTS
export function useInvestments() {
  return useQuery({
    queryKey: [api.investments.list.path],
    queryFn: async () => {
      const res = await apiRequest("GET", api.investments.list.path);
      return api.investments.list.responses[200].parse(await res.json());
    },
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
  });
}

export function useBuyInvestment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      accountId: number;
      symbol: string;
      amount: string;
      fixedTermProductId?: number;
      agreedToFixedTerm?: boolean;
    }) => {
      const res = await apiRequest(api.investments.buy.method, api.investments.buy.path, data);
      return api.investments.buy.responses[201].parse(await res.json());
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.investments.list.path] });
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
    },
  });
}

export function useSellInvestment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: { accountId: number; symbol: string; shares: string; investmentId?: number; costBasisMethod?: "fifo" | "lifo" | "average" }) => {
      const res = await apiRequest(api.investments.sell.method, api.investments.sell.path, data);
      return api.investments.sell.responses[201].parse(await res.json());
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.investments.list.path] });
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/investments/tax-lots"] });
      queryClient.invalidateQueries({ queryKey: ["/api/investments/analytics"] });
    },
  });
}

// TRANSACTIONS
export function usePortfolioTransactions() {
  return useQuery<any[]>({
    queryKey: ["/api/transactions"],
    queryFn: async () => (await apiRequest("GET", "/api/transactions")).json(),
    refetchInterval: 30000,
  });
}

export function useAccountTransactions(accountId: number) {
  return useQuery<any[]>({
    queryKey: ['/api/accounts', accountId, 'transactions'],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/accounts/${accountId}/transactions`);
      return res.json();
    },
    enabled: !!accountId,
    refetchInterval: 30000,
  });
}

export function useTransfer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      fromAccountId: number;
      toAccountId: number;
      amount: string;
      fundingMethod?: string;
      senderBankName?: string;
      senderReference?: string;
      notes?: string;
    }) => {
      const res = await apiRequest(api.transactions.transfer.method, api.transactions.transfer.path, data);
      return api.transactions.transfer.responses[201].parse(await res.json());
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
      queryClient.invalidateQueries({ queryKey: [api.auth.me.path] });
    },
  });
}

// PAYEES
export function usePayees() {
  return useQuery<any[]>({
    queryKey: ['/api/payees'],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/payees");
      return res.json();
    },
  });
}

export function useCreatePayee() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: any) => {
      const res = await apiRequest("POST", "/api/payees", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/payees'] });
    },
  });
}

export function useDeletePayee() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/payees/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/payees'] });
    },
  });
}

export function usePayment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: any) => {
      const res = await apiRequest("POST", "/api/transactions/payment", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.accounts.list.path] });
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
    },
  });
}

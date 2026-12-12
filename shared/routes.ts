import { z } from 'zod';
import { marketUnavailableSchema } from './market';
import type { KycStatus } from './kyc';
import { insertUserSchema, insertAccountSchema, insertTransactionSchema, insertInvestmentSchema, users, accounts, transactions, investments } from './schema';

export * from './schema';
export type PublicUser = Omit<typeof users.$inferSelect, "password"> & {
  twoFactorEnabled?: boolean;
  kycStatus?: KycStatus;
};

export const errorSchemas = {
  validation: z.object({
    message: z.string(),
    field: z.string().optional(),
  }),
  notFound: z.object({
    message: z.string(),
  }),
  internal: z.object({
    message: z.string(),
  }),
};

export const api = {
  auth: {
    register: {
      method: 'POST' as const,
      path: '/api/register',
      input: insertUserSchema,
      responses: {
        201: z.custom<PublicUser>(),
        400: errorSchemas.validation,
      },
    },
    login: {
      method: 'POST' as const,
      path: '/api/login',
      input: z.object({ userId: z.string().min(1).max(128), password: z.string().min(1).max(128) }),
      responses: {
        200: z.custom<PublicUser>(),
        401: errorSchemas.validation,
      },
    },
    logout: {
      method: 'POST' as const,
      path: '/api/logout',
      responses: {
        200: z.void(),
      },
    },
    me: {
      method: 'GET' as const,
      path: '/api/user',
      responses: {
        200: z.custom<PublicUser>(),
        401: z.void(),
      },
    },
  },
  accounts: {
    list: {
      method: 'GET' as const,
      path: '/api/accounts',
      responses: {
        200: z.array(z.custom<typeof accounts.$inferSelect>()),
      },
    },
    create: {
      method: 'POST' as const,
      path: '/api/accounts',
      input: insertAccountSchema,
      responses: {
        201: z.custom<typeof accounts.$inferSelect>(),
      },
    },
    get: {
      method: 'GET' as const,
      path: '/api/accounts/:id',
      responses: {
        200: z.custom<typeof accounts.$inferSelect>(),
        404: errorSchemas.notFound,
      },
    },
  },
  transactions: {
    transfer: {
      method: 'POST' as const,
      path: '/api/transactions/transfer',
      input: z.object({
        fromAccountId: z.number(),
        toAccountId: z.number(),
        amount: z.string(),
        fundingMethod: z.string().trim().max(120).optional(),
        senderBankName: z.string().trim().max(160).optional(),
        senderReference: z.string().trim().max(120).optional(),
        notes: z.string().trim().max(500).optional(),
      }),
      responses: {
        201: z.custom<typeof transactions.$inferSelect>(),
        400: errorSchemas.validation,
      },
    },
  },
  investments: {
    list: {
      method: 'GET' as const,
      path: '/api/investments',
      responses: {
        200: z.array(z.custom<typeof investments.$inferSelect>()),
      },
    },
    buy: {
      method: 'POST' as const,
      path: '/api/investments/buy',
      input: z.object({
        accountId: z.number(),
        symbol: z.string(),
        amount: z.string(),
        fixedTermProductId: z.coerce.number().int().positive().optional(),
        agreedToFixedTerm: z.boolean().optional(),
      }),
      responses: {
        201: z.custom<typeof investments.$inferSelect>(),
        400: errorSchemas.validation,
        503: marketUnavailableSchema,
      },
    },
    sell: {
      method: 'POST' as const,
      path: '/api/investments/sell',
      input: z.object({
        accountId: z.number(),
        symbol: z.string(),
        shares: z.string(),
        investmentId: z.coerce.number().int().positive().optional(),
      }),
      responses: {
        201: z.custom<typeof investments.$inferSelect>(),
        400: errorSchemas.validation,
        503: marketUnavailableSchema,
      },
    },
  },
  market: {
    quote: {
      method: 'GET' as const,
      path: '/api/market/quote/:symbol',
      responses: {
        401: errorSchemas.validation,
        503: marketUnavailableSchema,
      },
    },
  },
};

export function buildUrl(path: string, params?: Record<string, string | number>): string {
  let url = path;
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (url.includes(`:${key}`)) {
        url = url.replace(`:${key}`, String(value));
      }
    });
  }
  return url;
}

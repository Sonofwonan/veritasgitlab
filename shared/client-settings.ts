import { z } from "zod";
import {
  validateCityName,
  validatePostalCodeForCountry,
  validateStreetAddress,
  validateStrictEmail,
} from "./banking-validation";

export const addressSchema = z
  .object({
    line1: z.string().trim().min(1, "Enter your street address.").max(140),
    line2: z.string().trim().max(120).default(""),
    city: z.string().trim().min(1, "Enter your town or city.").max(80),
    region: z.string().trim().max(80).default(""),
    postalCode: z.string().trim().min(1, "Enter your postcode or postal code.").max(20),
    country: z.string().trim().min(2, "Enter your country.").max(80),
  })
  .strict()
  .superRefine((val, ctx) => {
    const street = validateStreetAddress(val.line1, { label: "Street address" });
    if (!street.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["line1"], message: street.message });
    }
    const city = validateCityName(val.city, "City");
    if (!city.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["city"], message: city.message });
    }
    const postal = validatePostalCodeForCountry(val.postalCode, val.country);
    if (!postal.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["postalCode"], message: postal.message });
    }
  });

export const contactDetailsSchema = z
  .object({
    email: z.string().trim().max(254),
    phoneNumber: z.string().trim().max(40),
    phoneCountry: z.string().trim().max(80).optional(),
    residentialAddress: addressSchema.nullable(),
    mailingAddress: addressSchema.nullable(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const emailRes = validateStrictEmail(val.email);
    if (!emailRes.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["email"], message: emailRes.message });
    }
  });

export type Address = z.infer<typeof addressSchema>;
export type ContactDetails = z.infer<typeof contactDetailsSchema>;
export const contactDetailsPath = "/api/client/contact-details";
export const bankingPreferencesPath = "/api/client/preferences";

export const SUPPORTED_LANGUAGES = ["en", "fr", "de", "es"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const bankingPreferencesSchema = z.object({
  statementDelivery: z.enum(["electronic", "electronic_and_mail"]),
  transactionAlerts: z.boolean(),
  loginAlerts: z.boolean(),
  sessionTimeoutMinutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(25)]),
  preferredLanguage: z.enum(SUPPORTED_LANGUAGES).optional().default("en"),
}).strict();

export type BankingPreferences = z.infer<typeof bankingPreferencesSchema>;
export const DEFAULT_BANKING_PREFERENCES: BankingPreferences = {
  statementDelivery: "electronic",
  transactionAlerts: true,
  loginAlerts: true,
  sessionTimeoutMinutes: 25,
  preferredLanguage: "en",
};

export type RecoveryRequest = {
  id: number;
  status: "pending" | "issued" | "rejected";
  createdAt: string;
  reviewedAt: string | null;
  name?: string;
  clientRef?: string;
};
export const recoveryRequestPath = "/api/security/recovery-requests";
export const adminRecoveryRequestPath = "/api/admin/security/recovery-requests";

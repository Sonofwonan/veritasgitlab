import { z } from "zod";
import { isPlaceholderText, validateDateOfBirthAdult, validatePersonName } from "./banking-validation";

export const KYC_STATUSES = [
  "unverified",
  "pending_review",
  "action_required",
  "verified",
  "rejected",
  "expired",
] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];

export const KYC_RISK_TIERS = ["low", "standard", "elevated", "high"] as const;
export type KycRiskTier = (typeof KYC_RISK_TIERS)[number];

export const KYC_DOCUMENT_TYPES = [
  "passport",
  "drivers_license",
  "national_id",
  "proof_of_address",
  "source_of_wealth",
  "tax_residency",
  "selfie_verification",
] as const;
export type KycDocumentType = (typeof KYC_DOCUMENT_TYPES)[number];

export const KYC_DOCUMENT_LABELS: Record<KycDocumentType, string> = {
  passport: "Passport",
  drivers_license: "Driver's License / State ID",
  national_id: "National Identity Card",
  proof_of_address: "Proof of Residential Address (Utility / Bank Statement)",
  source_of_wealth: "Source of Wealth / Funds Statement",
  tax_residency: "Tax Residency / W-8BEN / CRS Form",
  selfie_verification: "Identity Selfie / Liveness Photo",
};

export const KYC_STATUS_LABELS: Record<KycStatus, string> = {
  unverified: "Unverified",
  pending_review: "Pending Review",
  action_required: "Action Required",
  verified: "Verified",
  rejected: "Rejected",
  expired: "Expired",
};

export const KYC_ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const;
export type KycAllowedMimeType = (typeof KYC_ALLOWED_MIME_TYPES)[number];

export const MAX_KYC_DOCUMENT_BYTES = 5 * 1024 * 1024; // 5 MB

export const kycProfileSubmissionSchema = z
  .object({
    legalFullName: z.string().trim().min(2, "Enter your full legal name.").max(160),
    dateOfBirth: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format for date of birth."),
    nationality: z.string().trim().min(2, "Enter your nationality.").max(100),
    taxResidencyCountry: z.string().trim().min(2, "Enter your tax residency country.").max(100),
    idDocumentType: z.enum(["passport", "drivers_license", "national_id"]),
    idNumberLast4: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9]{2,8}$/, "Enter the last 2–8 characters of your ID number."),
    occupation: z.string().trim().min(2, "Enter your occupation or business role.").max(160),
    sourceOfWealth: z.string().trim().min(2, "Describe your primary source of wealth.").max(200),
    expectedAnnualVolume: z.string().trim().min(2, "Select or enter expected annual volume.").max(100),
    isPep: z.boolean().default(false),
    submitForReview: z.boolean().default(true),
    attested: z.literal(true, {
      errorMap: () => ({ message: "Confirm that the information and documents provided are accurate." }),
    }),
  })
  .strict()
  .superRefine((val, ctx) => {
    const nameRes = validatePersonName(val.legalFullName, { requireFullName: true, label: "Legal full name" });
    if (!nameRes.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["legalFullName"], message: nameRes.message });
    }
    const dobRes = validateDateOfBirthAdult(val.dateOfBirth);
    if (!dobRes.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["dateOfBirth"], message: dobRes.message });
    }
    if (isPlaceholderText(val.occupation)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["occupation"], message: "Enter your real occupation or business role." });
    }
  });

export const kycDocumentUploadSchema = z
  .object({
    documentType: z.enum(KYC_DOCUMENT_TYPES),
    fileName: z.string().trim().min(1).max(180),
    mimeType: z.enum(KYC_ALLOWED_MIME_TYPES),
    base64Data: z.string().min(16).max(8_000_000),
    issuingCountry: z.string().trim().max(100).optional().nullable(),
    documentExpiryDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format.")
      .optional()
      .nullable()
      .or(z.literal("")),
  })
  .strict();

export const adminKycReviewSchema = z
  .object({
    status: z.enum(KYC_STATUSES),
    riskTier: z.enum(KYC_RISK_TIERS).default("standard"),
    idVerified: z.boolean().default(false),
    addressVerified: z.boolean().default(false),
    sourceOfWealthVerified: z.boolean().default(false),
    pepSanctionsCleared: z.boolean().default(false),
    expiresAt: z.string().trim().max(64).nullable().optional(),
    reviewerNotes: z.string().trim().max(1500).nullable().optional(),
    clientMessage: z.string().trim().max(1000).nullable().optional(),
    notifyClient: z.boolean().default(true),
  })
  .strict();

export const adminKycDocumentReviewSchema = z
  .object({
    reviewStatus: z.enum(["pending", "approved", "rejected"]),
    rejectionReason: z.string().trim().max(400).nullable().optional(),
  })
  .strict();

export type KycDocumentRecord = {
  id: number;
  userId: number;
  documentType: KycDocumentType;
  fileName: string;
  mimeType: KycAllowedMimeType;
  fileSizeBytes: number;
  sha256Digest: string;
  issuingCountry: string | null;
  documentExpiryDate: string | null;
  reviewStatus: "pending" | "approved" | "rejected";
  rejectionReason: string | null;
  reviewedByStaffName: string | null;
  reviewedAt: string | null;
  uploadedAt: string;
};

export type KycProfileRecord = {
  userId: number;
  status: KycStatus;
  riskTier: KycRiskTier;
  legalFullName: string | null;
  dateOfBirth: string | null;
  nationality: string | null;
  taxResidencyCountry: string | null;
  idDocumentType: "passport" | "drivers_license" | "national_id" | null;
  idNumberLast4: string | null;
  occupation: string | null;
  sourceOfWealth: string | null;
  expectedAnnualVolume: string | null;
  isPep: boolean;
  idVerified: boolean;
  addressVerified: boolean;
  sourceOfWealthVerified: boolean;
  pepSanctionsCleared: boolean;
  reviewerNotes: string | null;
  clientMessage: string | null;
  reviewedByStaffName: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  expiresAt: string | null;
  updatedAt: string | null;
};

export type ClientKycBundle = {
  profile: KycProfileRecord;
  documents: KycDocumentRecord[];
};

export type AdminKycQueueItem = KycProfileRecord & {
  userName: string;
  userEmail: string;
  userPhone: string | null;
  userClientRef: string | null;
  documentCount: number;
  pendingDocumentCount: number;
  approvedDocumentCount: number;
};

import { z } from "zod";

export const NOTIFICATION_CHANNELS = ["in_app", "email", "sms", "whatsapp"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_CATEGORIES = [
  "security",
  "kyc",
  "account",
  "transfer",
  "advisory",
  "general",
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_PRIORITIES = ["normal", "high", "urgent"] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];

export const notificationChannelSchema = z.enum(NOTIFICATION_CHANNELS);
export const notificationCategorySchema = z.enum(NOTIFICATION_CATEGORIES);
export const notificationPrioritySchema = z.enum(NOTIFICATION_PRIORITIES);

export const sendNotificationSchema = z
  .object({
    userIds: z.array(z.coerce.number().int().positive()).max(500).optional(),
    targetAllActive: z.boolean().optional(),
    channels: z.array(notificationChannelSchema).min(1, "Select at least one delivery channel."),
    category: notificationCategorySchema.default("advisory"),
    priority: notificationPrioritySchema.default("normal"),
    templateKey: z.string().trim().max(80).nullable().optional(),
    subject: z.string().trim().min(2, "Subject is required.").max(180),
    body: z.string().trim().min(2, "Message body is required.").max(4000),
    details: z.string().trim().max(500).optional(),
    amount: z.string().trim().max(80).optional(),
    accountName: z.string().trim().max(120).optional(),
    reference: z.string().trim().max(120).optional(),
  })
  .strict()
  .refine((val) => val.targetAllActive === true || (Array.isArray(val.userIds) && val.userIds.length > 0), {
    message: "Select at least one client recipient or choose all active clients.",
  });

export const notificationTemplateUpdateSchema = z
  .object({
    subject: z.string().trim().min(2).max(180),
    body: z.string().trim().min(2).max(4000),
    enabled: z.boolean(),
    defaultChannels: z.array(notificationChannelSchema).min(1),
  })
  .strict();

export const notificationChannelConfigSchema = z
  .object({
    inAppEnabled: z.boolean(),
    emailEnabled: z.boolean(),
    smsEnabled: z.boolean(),
    whatsappEnabled: z.boolean(),
    smtpHost: z.string().trim().max(255),
    smtpPort: z.coerce.number().int().min(1).max(65535),
    smtpSecure: z.boolean(),
    smtpUser: z.string().trim().max(255),
    fromEmail: z.string().trim().max(255),
    fromName: z.string().trim().min(1).max(120),
    replyToEmail: z.string().trim().max(255),
    twilioFromNumber: z.string().trim().max(40),
  })
  .strict();

export type NotificationChannelConfig = z.infer<typeof notificationChannelConfigSchema>;

export const DEFAULT_NOTIFICATION_CHANNEL_CONFIG: NotificationChannelConfig = {
  inAppEnabled: true,
  emailEnabled: true,
  smsEnabled: true,
  whatsappEnabled: true,
  smtpHost: "",
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: "",
  fromEmail: "noreply@veritaswealth.ca",
  fromName: "Veritas Wealth Private Client",
  replyToEmail: "veritaswealth@accountant.com",
  twilioFromNumber: "",
};

export type ChannelDeliveryResult = {
  status: "delivered" | "sent" | "not_configured" | "skipped" | "failed";
  target?: string | null;
  messageId?: string | null;
  detail?: string | null;
  timestamp: string;
};

export type NotificationTemplateRecord = {
  key: string;
  name: string;
  category: NotificationCategory;
  subject: string;
  body: string;
  defaultChannels: NotificationChannel[];
  enabled: boolean;
  updatedAt: string;
};

export type ClientNotificationRecord = {
  id: number;
  userId: number;
  userName?: string;
  userEmail?: string;
  userPhone?: string | null;
  userClientRef?: string | null;
  category: NotificationCategory;
  priority: NotificationPriority;
  templateKey: string | null;
  subject: string;
  body: string;
  channelsRequested: NotificationChannel[];
  deliveryResults: Partial<Record<NotificationChannel, ChannelDeliveryResult>>;
  sentByStaffName: string | null;
  readAt: string | null;
  createdAt: string;
};

export type NotificationTransportStatus = {
  config: NotificationChannelConfig;
  envStatus: {
    smtpHostConfigured: boolean;
    smtpUserConfigured: boolean;
    smtpPassConfigured: boolean;
    smtpReady: boolean;
    twilioSidConfigured: boolean;
    twilioTokenConfigured: boolean;
    twilioSmsFromConfigured: boolean;
    twilioSmsReady: boolean;
    twilioWhatsappConfigured: boolean;
    twilioWhatsappReady: boolean;
  };
};

export const TRANSFER_DECLINE_REASON_PRESETS = [
  "Insufficient available balance in the source account",
  "Insufficient cleared funds — pending deposits must settle before transfer",
  "Transfer amount plus applicable fees exceeds available balance",
  "Funds were not received by settlement cutoff",
  "Originating bank trace could not be verified",
  "Beneficiary details require verification or update",
  "Compliance documentation required before funds release",
] as const;

export type TransferNotificationDetails = {
  reference: string;
  amount: string;
  transactionType?: string | null;
  fromAccountName?: string | null;
  toAccountName?: string | null;
  payeeName?: string | null;
  description?: string | null;
  evidenceRef?: string | null;
};

export function isInsufficientBalanceReason(reason: string): boolean {
  const normalized = reason.trim().toLowerCase();
  if (!normalized) return false;
  return (
    /insufficient\s+(available\s+|cleared\s+)?(balance|funds)/i.test(normalized) ||
    /exceeds\s+(available\s+)?balance/i.test(normalized)
  );
}

export function formatTransferTypeLabel(transactionType?: string | null): string {
  const raw = (transactionType || "").trim().toLowerCase();
  if (!raw) return "Transfer";
  if (raw === "payment") return "Wire / External Payment";
  if (raw === "transfer") return "Funds Transfer";
  if (raw === "deposit") return "Account Deposit";
  if (raw === "withdrawal") return "Withdrawal";
  if (raw === "adjustment") return "Account Adjustment";
  if (raw === "cash") return "Cash Institutional Transfer";
  if (raw === "in_kind") return "In-Kind Institutional Transfer";
  return raw.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatTransferDetailsBlock(details: TransferNotificationDetails): string {
  const lines: string[] = ["Transfer Details:", `• Reference: ${details.reference}`];
  if (details.transactionType) {
    lines.push(`• Type: ${formatTransferTypeLabel(details.transactionType)}`);
  }
  if (details.amount) {
    lines.push(`• Amount: ${details.amount}`);
  }
  if (details.fromAccountName) {
    lines.push(`• From Account: ${details.fromAccountName}`);
  }
  if (details.toAccountName) {
    lines.push(`• To Account: ${details.toAccountName}`);
  }
  if (details.payeeName) {
    lines.push(`• Beneficiary / Payee: ${details.payeeName}`);
  }
  if (details.description) {
    lines.push(`• Description: ${details.description}`);
  }
  if (details.evidenceRef && details.evidenceRef.trim() && details.evidenceRef.trim() !== details.reference) {
    lines.push(`• External Reference: ${details.evidenceRef.trim()}`);
  }
  return lines.join("\n");
}

export function buildTransferDeclineSubject({
  reason,
  details,
}: {
  reason: string;
  details: TransferNotificationDetails;
}): string {
  if (isInsufficientBalanceReason(reason)) {
    return `Transfer Declined — Insufficient Balance (${details.reference} · ${details.amount})`;
  }
  return `Transaction Declined — ${details.reference} (${details.amount})`;
}

export function buildTransferDeclineMessage({
  reason,
  details,
}: {
  reason: string;
  details: TransferNotificationDetails;
}): string {
  const cleanReason = reason.trim() || "Declined during compliance and settlement review.";
  const summary = formatTransferDetailsBlock(details);
  if (isInsufficientBalanceReason(cleanReason)) {
    return (
      `Your transfer request (${details.reference}) for ${details.amount} could not be processed due to insufficient available balance in the source account.\n\n` +
      `Reason: ${cleanReason}\n\n` +
      `${summary}\n\n` +
      `Please fund your source account or allow pending deposits to settle before submitting a new transfer request.`
    );
  }
  return (
    `Your transfer request (${details.reference}) for ${details.amount} could not be completed and has been declined.\n\n` +
    `Reason: ${cleanReason}\n\n` +
    `${summary}\n\n` +
    `If you have questions or would like to submit an updated request, please message Veritas Support or contact your advisor.`
  );
}

export function buildTransferApprovedSubject({
  details,
}: {
  details: TransferNotificationDetails;
}): string {
  return `Transfer Approved & Processed — ${details.reference} (${details.amount})`;
}

export function buildTransferApprovedMessage({
  details,
  confirmationNote,
}: {
  details: TransferNotificationDetails;
  confirmationNote?: string | null;
}): string {
  const cleanNote = confirmationNote?.trim();
  const safeNote = cleanNote && !/\badmin(?:istrator)?\b/i.test(cleanNote) ? cleanNote : "";
  const summary = formatTransferDetailsBlock(details);
  return (
    `Your transfer request (${details.reference}) for ${details.amount} has been approved and processed.\n\n` +
    `${summary}` +
    (safeNote ? `\n\nConfirmation Note: ${safeNote}` : "") +
    `\n\nYou can view the updated balance and transaction record in your Veritas Wealth client portal.`
  );
}

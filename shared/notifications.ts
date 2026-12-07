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

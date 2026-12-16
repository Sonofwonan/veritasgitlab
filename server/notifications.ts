import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import nodemailer from "nodemailer";
import twilio from "twilio";
import { z } from "zod";
import {
  buildTransferApprovedMessage,
  buildTransferApprovedSubject,
  buildTransferDeclineMessage,
  buildTransferDeclineSubject,
  DEFAULT_NOTIFICATION_CHANNEL_CONFIG,
  formatTransferDetailsBlock,
  isInsufficientBalanceReason,
  notificationChannelConfigSchema,
  notificationTemplateUpdateSchema,
  sendNotificationSchema,
  type ChannelDeliveryResult,
  type ClientNotificationRecord,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationChannelConfig,
  type NotificationPriority,
  type NotificationTemplateRecord,
  type NotificationTransportStatus,
  type TransferNotificationDetails,
} from "@shared/notifications";
import { users, type User } from "@shared/schema";
import { db, hasDatabaseConfig } from "./db";
import { eq } from "drizzle-orm";
import { audit, recordComplianceAudit } from "./security/store";
import { getClientBankingPreferences, getMemoryUsersForAdmin } from "./admin-controls";
import { broadcastNotificationToClient } from "./chat";

export type PushNotificationHook = (
  userId: number,
  payload: { title: string; body: string; category: string; url?: string },
) => Promise<void>;

let registeredPushNotifier: PushNotificationHook | null = null;

export function setPushNotifier(fn: PushNotificationHook | null) {
  registeredPushNotifier = fn;
}

const DEFAULT_TEMPLATES: Array<Omit<NotificationTemplateRecord, "updatedAt">> = [
  {
    key: "2fa_expiration_extended",
    name: "2FA Verification Window Extended",
    category: "security",
    subject: "Two-Factor Authentication Window Updated",
    body: "Hello {{clientName}},\n\nYour Veritas Wealth advisor has updated your two-factor authentication verification windows: {{details}}.\n\nIf you did not request this adjustment, please contact your Private Client Advisory Desk immediately.",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
  {
    key: "kyc_submitted",
    name: "KYC Submission Received",
    category: "kyc",
    subject: "KYC Identity Package Received",
    body: "Hello {{clientName}},\n\nWe have received your KYC verification details and supporting documents for compliance review. Our onboarding desk typically completes verification within 1–2 business days.",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
  {
    key: "kyc_verified",
    name: "KYC Verification Approved",
    category: "kyc",
    subject: "Identity & KYC Verification Complete",
    body: "Hello {{clientName}},\n\nYour Veritas Wealth identity and KYC compliance review is now verified. {{details}}",
    defaultChannels: ["in_app", "email", "sms"],
    enabled: true,
  },
  {
    key: "kyc_action_required",
    name: "KYC Additional Documentation Needed",
    category: "kyc",
    subject: "Action Required: KYC Documentation Update",
    body: "Hello {{clientName}},\n\nPlease sign in to your Veritas Wealth Settings → KYC Verification tab to provide updated documentation: {{details}}",
    defaultChannels: ["in_app", "email", "sms"],
    enabled: true,
  },
  {
    key: "kyc_rejected",
    name: "KYC Review Declined",
    category: "kyc",
    subject: "Important: KYC Verification Update",
    body: "Hello {{clientName}},\n\nYour recent KYC verification submission could not be approved. Reason: {{details}}\n\nPlease review and resubmit clear documentation or contact your private advisor.",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
  {
    key: "kyc_expiring_soon",
    name: "KYC Periodic Re-Verification Notice",
    category: "kyc",
    subject: "Periodic KYC Re-Verification Notice",
    body: "Hello {{clientName}},\n\nAs part of regulatory custody maintenance, your KYC profile requires periodic renewal: {{details}}.",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
  {
    key: "wire_status_update",
    name: "Wire & Transfer Status Notice",
    category: "transfer",
    subject: "Wire Instruction Update",
    body: "Hello {{clientName}},\n\nThere is an update regarding your transfer or wire instruction: {{details}}",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
  {
    key: "security_alert",
    name: "Account Security Notice",
    category: "security",
    subject: "Account Security Notice",
    body: "Hello {{clientName}},\n\n{{details}}\n\nPlease review your Security & Sessions activity in your Veritas Wealth portal.",
    defaultChannels: ["in_app", "email", "sms"],
    enabled: true,
  },
  {
    key: "custom_advisory",
    name: "Private Client Advisory Message",
    category: "advisory",
    subject: "Message from Veritas Wealth Advisory",
    body: "Hello {{clientName}},\n\n{{details}}\n\nWarm regards,\nVeritas Wealth Private Client Desk",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
  {
    key: "transfer_incoming_pending",
    name: "Incoming Transfer Alert",
    category: "transfer",
    subject: "Incoming Transfer — {{amount}}",
    body: "An incoming transfer of {{amount}} to your {{accountName}} has been initiated (Ref: {{reference}}).",
    defaultChannels: ["in_app"],
    enabled: true,
  },
  {
    key: "transfer_pending_review",
    name: "Transfer Pending Review Alert",
    category: "transfer",
    subject: "Transfer Pending Review — {{amount}}",
    body: "Your incoming transfer of {{amount}} for {{accountName}} ({{reference}}) is currently pending review. You will be notified once it is posted and available in your account.",
    defaultChannels: ["in_app"],
    enabled: true,
  },
  {
    key: "transfer_posted_available",
    name: "Transfer Posted & Available Alert",
    category: "transfer",
    subject: "Transfer Posted & Available — {{amount}}",
    body: "Your transfer of {{amount}} ({{reference}}) has been reviewed and posted. The funds are now available in your {{accountName}}.",
    defaultChannels: ["in_app"],
    enabled: true,
  },
  {
    key: "transfer_declined",
    name: "Transaction / Transfer Declined",
    category: "transfer",
    subject: "Transaction Declined — {{amount}}",
    body: "Hello {{clientName}},\n\nYour recent transaction request ({{reference}}) for {{amount}} could not be completed and has been declined.\n\nReason: {{details}}\n\nIf you have questions or would like to submit an updated request, please message Veritas Support or contact your advisor.",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
  {
    key: "transfer_declined_insufficient_balance",
    name: "Transfer Declined — Insufficient Balance",
    category: "transfer",
    subject: "Transfer Declined — Insufficient Balance ({{amount}})",
    body: "Your transfer request of {{amount}} from {{accountName}} ({{reference}}) could not be completed due to insufficient available balance in the source account. Please fund the account or allow pending deposits to settle before retrying.",
    defaultChannels: ["in_app", "email"],
    enabled: true,
  },
];

export const ADMIN_UPDATE_TEMPLATE_KEYS = new Set<string>([
  "2fa_expiration_extended",
  "kyc_verified",
  "kyc_action_required",
  "kyc_rejected",
  "kyc_expiring_soon",
]);

export const OPTIONAL_TRANSFER_ALERT_TEMPLATE_KEYS = new Set<string>([
  "transfer_incoming_pending",
  "transfer_pending_review",
  "transfer_posted_available",
  "standing_order_executed",
]);

let memoryChannelConfig: NotificationChannelConfig = { ...DEFAULT_NOTIFICATION_CHANNEL_CONFIG };
const memoryTemplates = new Map<string, NotificationTemplateRecord>(
  DEFAULT_TEMPLATES.map((t) => [t.key, { ...t, updatedAt: new Date().toISOString() }]),
);
const memoryNotifications: ClientNotificationRecord[] = [];
let memoryNotificationNextId = 1;

export async function clearNotificationsForUser(
  pool: Pool,
  userId: number,
  createdAtOrBefore?: Date | string,
): Promise<number> {
  const cutoffDate =
    createdAtOrBefore === undefined
      ? null
      : createdAtOrBefore instanceof Date
        ? createdAtOrBefore
        : new Date(createdAtOrBefore);
  const hasCutoff = Boolean(cutoffDate && !Number.isNaN(cutoffDate.getTime()));

  if (!hasDatabaseConfig) {
    const cutoffMs = hasCutoff && cutoffDate ? cutoffDate.getTime() : Infinity;
    let removed = 0;
    for (let i = memoryNotifications.length - 1; i >= 0; i--) {
      const n = memoryNotifications[i];
      if (n.userId !== userId) continue;
      if (!hasCutoff || new Date(n.createdAt).getTime() <= cutoffMs) {
        memoryNotifications.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  if (hasCutoff && cutoffDate) {
    const { rowCount } = await pool.query(
      `DELETE FROM client_notifications WHERE user_id = $1 AND created_at <= $2`,
      [userId, cutoffDate],
    );
    return rowCount ?? 0;
  }
  const { rowCount } = await pool.query(
    `DELETE FROM client_notifications WHERE user_id = $1`,
    [userId],
  );
  return rowCount ?? 0;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderTemplateText(text: string, vars: Record<string, string>): string {
  return text
    .replace(/\s*[—–-]\s*\{\{\s*clientRef\s*\}\}/g, "")
    .replace(/\s*for Account\s*\{\{\s*clientRef\s*\}\}/gi, "")
    .replace(/\{\{\s*clientRef\s*\}\}/g, "Private Client")
    .replace(/\{\{\s*clientName\s*\}\}/g, vars.clientName || "Valued Client")
    .replace(/\{\{\s*amount\s*\}\}/g, vars.amount || "scheduled funds")
    .replace(/\{\{\s*accountName\s*\}\}/g, vars.accountName || "designated account")
    .replace(/\{\{\s*reference\s*\}\}/g, vars.reference || "Pending")
    .replace(/\{\{\s*details\s*\}\}/g, vars.details || "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/:\s*\./g, ".")
    .trim();
}

function buildEmailHtml(subject: string, body: string, fromName: string): string {
  const safeSubject = escapeHtml(subject);
  const safeFrom = escapeHtml(fromName);
  const paragraphs = body
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px;line-height:1.6;color:#1e293b;">${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`)
    .join("");
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
      <div style="background:#0b2218;padding:18px 24px;border-bottom:2px solid #c6a15b;">
        <div style="font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#c6a15b;">Veritas Wealth Management</div>
        <div style="font-size:16px;font-weight:600;color:#ffffff;margin-top:4px;">${safeSubject}</div>
      </div>
      <div style="padding:24px;font-size:14px;">${paragraphs}</div>
      <div style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
        Sent by ${safeFrom}. Please sign in directly at your official Veritas Wealth client portal to take action.
      </div>
    </div>
  </body>
</html>`;
}

function normalizePhoneNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("+")) {
    const cleaned = "+" + trimmed.slice(1).replace(/\D/g, "");
    return cleaned.length >= 8 ? cleaned : null;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  return null;
}

export async function ensureNotificationTables(pool: Pool): Promise<void> {
  if (!hasDatabaseConfig) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notification_channel_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      config_json TEXT NOT NULL,
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS notification_templates (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      default_channels TEXT[] NOT NULL DEFAULT ARRAY['in_app','email']::TEXT[],
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS client_notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT 'general',
      priority TEXT NOT NULL DEFAULT 'normal',
      template_key TEXT,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      channels_requested TEXT[] NOT NULL DEFAULT ARRAY['in_app']::TEXT[],
      delivery_results JSONB NOT NULL DEFAULT '{}'::jsonb,
      sent_by_staff_name TEXT,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS client_notifications_user_idx ON client_notifications(user_id, created_at DESC, id DESC);
  `);

  for (const tpl of DEFAULT_TEMPLATES) {
    await pool.query(
      `INSERT INTO notification_templates (key, name, category, subject, body, default_channels, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (key) DO NOTHING`,
      [tpl.key, tpl.name, tpl.category, tpl.subject, tpl.body, tpl.defaultChannels, tpl.enabled],
    );
  }

  await pool.query(`
    UPDATE notification_templates
    SET subject = CASE
      WHEN key = 'security_alert' AND subject ~* 'for Account\\s*\\{\\{\\s*clientRef\\s*\\}\\}' THEN 'Account Security Notice'
      ELSE regexp_replace(regexp_replace(subject, '\\s*[—–-]\\s*\\{\\{\\s*clientRef\\s*\\}\\}', '', 'g'), '\\{\\{\\s*clientRef\\s*\\}\\}', 'Private Client', 'g')
    END
    WHERE subject ~ '\\{\\{\\s*clientRef\\s*\\}\\}';
  `);
  await pool.query(`
    UPDATE notification_templates
    SET body = regexp_replace(body, '\\{\\{\\s*clientRef\\s*\\}\\}', 'Private Client', 'g')
    WHERE body ~ '\\{\\{\\s*clientRef\\s*\\}\\}';
  `);
}

export async function getChannelConfig(pool: Pool): Promise<NotificationChannelConfig> {
  if (!hasDatabaseConfig) {
    return { ...memoryChannelConfig };
  }
  try {
    const { rows } = await pool.query(`SELECT config_json FROM notification_channel_settings WHERE id = 1`);
    if (!rows[0]) return { ...DEFAULT_NOTIFICATION_CHANNEL_CONFIG };
    const parsed = notificationChannelConfigSchema.safeParse(JSON.parse(rows[0].config_json));
    return parsed.success ? parsed.data : { ...DEFAULT_NOTIFICATION_CHANNEL_CONFIG };
  } catch {
    return { ...DEFAULT_NOTIFICATION_CHANNEL_CONFIG };
  }
}

export async function updateChannelConfig(
  pool: Pool,
  next: NotificationChannelConfig,
  staffName: string,
): Promise<NotificationChannelConfig> {
  const valid = notificationChannelConfigSchema.parse(next);
  if (!hasDatabaseConfig) {
    memoryChannelConfig = valid;
    return valid;
  }
  await pool.query(
    `INSERT INTO notification_channel_settings (id, config_json, updated_by, updated_at)
     VALUES (1, $1, $2, NOW())
     ON CONFLICT (id) DO UPDATE
       SET config_json = $1, updated_by = $2, updated_at = NOW()`,
    [JSON.stringify(valid), staffName],
  );
  return valid;
}

export async function getTransportStatus(pool: Pool): Promise<NotificationTransportStatus> {
  const config = await getChannelConfig(pool);
  const smtpHost = (config.smtpHost || process.env.SMTP_HOST || "").trim();
  const smtpUser = (config.smtpUser || process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  const twilioSid = (process.env.TWILIO_ACCOUNT_SID || "").trim();
  const twilioToken = (process.env.TWILIO_AUTH_TOKEN || "").trim();
  const twilioSmsFrom = (config.twilioFromNumber || process.env.TWILIO_PHONE_NUMBER || "").trim();
  const twilioWaFrom = (process.env.TWILIO_WHATSAPP_NUMBER || "").trim();

  return {
    config,
    envStatus: {
      smtpHostConfigured: Boolean(smtpHost),
      smtpUserConfigured: Boolean(smtpUser),
      smtpPassConfigured: Boolean(smtpPass),
      smtpReady: Boolean(smtpHost && smtpUser && smtpPass),
      twilioSidConfigured: Boolean(twilioSid),
      twilioTokenConfigured: Boolean(twilioToken),
      twilioSmsFromConfigured: Boolean(twilioSmsFrom),
      twilioSmsReady: Boolean(twilioSid && twilioToken && twilioSmsFrom),
      twilioWhatsappConfigured: Boolean(twilioWaFrom),
      twilioWhatsappReady: Boolean(twilioSid && twilioToken && twilioWaFrom),
    },
  };
}

async function deliverEmailChannel(
  config: NotificationChannelConfig,
  toEmail: string | null | undefined,
  subject: string,
  body: string,
  ignoreChannelToggle = false,
): Promise<ChannelDeliveryResult> {
  const now = new Date().toISOString();
  if (!ignoreChannelToggle && !config.emailEnabled) {
    return { status: "skipped", target: toEmail ?? null, detail: "Email channel is disabled in settings.", timestamp: now };
  }
  if (!toEmail || !toEmail.includes("@")) {
    return { status: "failed", target: null, detail: "Client has no valid email address on file.", timestamp: now };
  }
  const host = (config.smtpHost || process.env.SMTP_HOST || "").trim();
  const port = config.smtpHost ? config.smtpPort : Number(process.env.SMTP_PORT || config.smtpPort || 587);
  const secure = config.smtpHost ? config.smtpSecure : process.env.SMTP_SECURE === "true" || port === 465;
  const user = (config.smtpUser || process.env.SMTP_USER || "").trim();
  const pass = (process.env.SMTP_PASS || "").trim();

  if (!host || !user || !pass) {
    return {
      status: "not_configured",
      target: toEmail,
      detail: "SMTP transport not configured (requires SMTP_HOST, SMTP_USER, and SMTP_PASS env secret).",
      timestamp: now,
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
    });
    const fromEmail = (config.fromEmail || process.env.SMTP_FROM || user).trim();
    const fromName = (config.fromName || "Veritas Wealth").trim();
    const info = await transporter.sendMail({
      from: `"${fromName.replace(/"/g, "")}" <${fromEmail}>`,
      to: toEmail,
      replyTo: config.replyToEmail?.trim() || undefined,
      subject,
      text: body,
      html: buildEmailHtml(subject, body, fromName),
    });
    return {
      status: "sent",
      target: toEmail,
      messageId: info.messageId || null,
      detail: "Dispatched via SMTP relay.",
      timestamp: now,
    };
  } catch (err: any) {
    return {
      status: "failed",
      target: toEmail,
      detail: err?.message || "SMTP delivery failed.",
      timestamp: now,
    };
  }
}

async function deliverSmsOrWhatsappChannel(
  channel: "sms" | "whatsapp",
  config: NotificationChannelConfig,
  rawPhone: string | null | undefined,
  subject: string,
  body: string,
  ignoreChannelToggle = false,
): Promise<ChannelDeliveryResult> {
  const now = new Date().toISOString();
  if (!ignoreChannelToggle && channel === "sms" && !config.smsEnabled) {
    return { status: "skipped", target: rawPhone ?? null, detail: "SMS channel is disabled in settings.", timestamp: now };
  }
  if (!ignoreChannelToggle && channel === "whatsapp" && !config.whatsappEnabled) {
    return { status: "skipped", target: rawPhone ?? null, detail: "WhatsApp channel is disabled in settings.", timestamp: now };
  }

  const normalizedTo = normalizePhoneNumber(rawPhone);
  if (!normalizedTo) {
    return { status: "failed", target: rawPhone ?? null, detail: "Client has no valid E.164 phone number on file.", timestamp: now };
  }

  const accountSid = (process.env.TWILIO_ACCOUNT_SID || "").trim();
  const authToken = (process.env.TWILIO_AUTH_TOKEN || "").trim();
  const fromRaw =
    channel === "sms"
      ? (config.twilioFromNumber || process.env.TWILIO_PHONE_NUMBER || "").trim()
      : (process.env.TWILIO_WHATSAPP_NUMBER || "").trim();

  if (!accountSid || !authToken || !fromRaw) {
    return {
      status: "not_configured",
      target: normalizedTo,
      detail:
        channel === "sms"
          ? "Twilio SMS not configured (requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER)."
          : "Twilio WhatsApp not configured (requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_WHATSAPP_NUMBER).",
      timestamp: now,
    };
  }

  try {
    const client = twilio(accountSid, authToken);
    const fromFormatted =
      channel === "whatsapp"
        ? fromRaw.startsWith("whatsapp:")
          ? fromRaw
          : `whatsapp:${fromRaw}`
        : fromRaw;
    const toFormatted = channel === "whatsapp" ? `whatsapp:${normalizedTo}` : normalizedTo;
    const textMessage = `${subject}\n\n${body}`.slice(0, 1500);

    const msg = await client.messages.create({
      body: textMessage,
      from: fromFormatted,
      to: toFormatted,
    });
    return {
      status: "sent",
      target: normalizedTo,
      messageId: msg.sid,
      detail: `Dispatched via Twilio ${channel.toUpperCase()}.`,
      timestamp: now,
    };
  } catch (err: any) {
    return {
      status: "failed",
      target: normalizedTo,
      detail: err?.message || `Twilio ${channel.toUpperCase()} delivery failed.`,
      timestamp: now,
    };
  }
}

export async function dispatchNotificationToClient(
  pool: Pool,
  targetUser: { id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null },
  input: {
    channels: NotificationChannel[];
    category: NotificationCategory;
    priority?: NotificationPriority;
    templateKey?: string | null;
    subject: string;
    body: string;
    details?: string;
    amount?: string;
    accountName?: string;
    reference?: string;
    sentByStaffName?: string | null;
    suppressInApp?: boolean;
  },
): Promise<ClientNotificationRecord> {
  const config = await getChannelConfig(pool);
  const vars = {
    clientName: targetUser.name || "Valued Client",
    details: input.details || "",
    amount: input.amount || "",
    accountName: input.accountName || "",
    reference: input.reference || "",
  };
  const renderedSubject = redactClientRefFromText(renderTemplateText(input.subject, vars), targetUser.clientRef);
  const renderedBody = redactClientRefFromText(renderTemplateText(input.body, vars), targetUser.clientRef);
  const now = new Date().toISOString();

  const isAdminUpdateTemplate = Boolean(
    input.suppressInApp || (input.templateKey && ADMIN_UPDATE_TEMPLATE_KEYS.has(input.templateKey)),
  );

  if (
    input.category === "transfer" &&
    input.templateKey &&
    OPTIONAL_TRANSFER_ALERT_TEMPLATE_KEYS.has(input.templateKey) &&
    !input.sentByStaffName
  ) {
    const prefs = await getClientBankingPreferences(pool, targetUser.id).catch(() => null);
    if (prefs && prefs.transactionAlerts === false) {
      return {
        id: 0,
        userId: targetUser.id,
        userName: targetUser.name,
        userEmail: targetUser.email,
        userPhone: targetUser.phoneNumber ?? null,
        userClientRef: targetUser.clientRef ?? null,
        category: input.category,
        priority: input.priority || "normal",
        templateKey: input.templateKey ?? null,
        subject: renderedSubject,
        body: renderedBody,
        channelsRequested: [],
        deliveryResults: {},
        sentByStaffName: sanitizeClientStaffName(input.sentByStaffName),
        readAt: null,
        createdAt: now,
      };
    }
  }

  const deliveryResults: Partial<Record<NotificationChannel, ChannelDeliveryResult>> = {};
  const uniqueChannels = Array.from(new Set(input.channels)).filter((ch) => !(isAdminUpdateTemplate && ch === "in_app"));

  if (uniqueChannels.includes("in_app")) {
    deliveryResults.in_app = config.inAppEnabled
      ? { status: "delivered", target: targetUser.email || "Portal Inbox", detail: "Delivered to client portal inbox.", timestamp: now }
      : { status: "skipped", detail: "In-app inbox channel disabled.", timestamp: now };
  }
  if (uniqueChannels.includes("email")) {
    deliveryResults.email = await deliverEmailChannel(config, targetUser.email, renderedSubject, renderedBody);
  }
  if (uniqueChannels.includes("sms")) {
    deliveryResults.sms = await deliverSmsOrWhatsappChannel("sms", config, targetUser.phoneNumber, renderedSubject, renderedBody);
  }
  if (uniqueChannels.includes("whatsapp")) {
    deliveryResults.whatsapp = await deliverSmsOrWhatsappChannel("whatsapp", config, targetUser.phoneNumber, renderedSubject, renderedBody);
  }

  if (isAdminUpdateTemplate && uniqueChannels.length === 0) {
    return {
      id: 0,
      userId: targetUser.id,
      userName: targetUser.name,
      userEmail: targetUser.email,
      userPhone: targetUser.phoneNumber ?? null,
      userClientRef: targetUser.clientRef ?? null,
      category: input.category,
      priority: input.priority || "normal",
      templateKey: input.templateKey ?? null,
      subject: renderedSubject,
      body: renderedBody,
      channelsRequested: [],
      deliveryResults,
      sentByStaffName: sanitizeClientStaffName(input.sentByStaffName),
      readAt: null,
      createdAt: now,
    };
  }

  if (!hasDatabaseConfig) {
    const record: ClientNotificationRecord = {
      id: memoryNotificationNextId++,
      userId: targetUser.id,
      userName: targetUser.name,
      userEmail: targetUser.email,
      userPhone: targetUser.phoneNumber ?? null,
      userClientRef: targetUser.clientRef ?? null,
      category: input.category,
      priority: input.priority || "normal",
      templateKey: input.templateKey ?? null,
      subject: renderedSubject,
      body: renderedBody,
      channelsRequested: uniqueChannels,
      deliveryResults,
      sentByStaffName: input.sentByStaffName ?? "Veritas System",
      readAt: null,
      createdAt: now,
    };
    memoryNotifications.unshift(record);
    if (memoryNotifications.length > 500) memoryNotifications.length = 500;
    if (uniqueChannels.includes("in_app") && config.inAppEnabled) {
      broadcastNotificationToClient(targetUser.id, {
        id: record.id,
        subject: redactClientRefFromText(record.subject, targetUser.clientRef),
        category: record.category,
        priority: record.priority,
        createdAt: record.createdAt,
      });
      if (registeredPushNotifier) {
        void registeredPushNotifier(targetUser.id, {
          title: redactClientRefFromText(record.subject, targetUser.clientRef),
          body: redactClientRefFromText(record.body, targetUser.clientRef).slice(0, 180),
          category: record.category,
          url: "/dashboard",
        }).catch(() => {});
      }
    }
    return record;
  }

  const { rows: [row] } = await pool.query(
    `INSERT INTO client_notifications
      (user_id, category, priority, template_key, subject, body, channels_requested, delivery_results, sent_by_staff_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     RETURNING id, user_id AS "userId", category, priority, template_key AS "templateKey",
               subject, body, channels_requested AS "channelsRequested",
               delivery_results AS "deliveryResults", sent_by_staff_name AS "sentByStaffName",
               read_at AS "readAt", created_at AS "createdAt"`,
    [
      targetUser.id,
      input.category,
      input.priority || "normal",
      input.templateKey ?? null,
      renderedSubject,
      renderedBody,
      uniqueChannels,
      JSON.stringify(deliveryResults),
      input.sentByStaffName ?? "Veritas System",
    ],
  );

  const createdRecord: ClientNotificationRecord = {
    ...row,
    userName: targetUser.name,
    userEmail: targetUser.email,
    userPhone: targetUser.phoneNumber ?? null,
    userClientRef: targetUser.clientRef ?? null,
    readAt: row.readAt ? new Date(row.readAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
  };

  if (uniqueChannels.includes("in_app") && config.inAppEnabled) {
    broadcastNotificationToClient(targetUser.id, {
      id: createdRecord.id,
      subject: redactClientRefFromText(createdRecord.subject, targetUser.clientRef),
      category: createdRecord.category,
      priority: createdRecord.priority,
      createdAt: createdRecord.createdAt,
    });
    if (registeredPushNotifier) {
      void registeredPushNotifier(targetUser.id, {
        title: redactClientRefFromText(createdRecord.subject, targetUser.clientRef),
        body: redactClientRefFromText(createdRecord.body, targetUser.clientRef).slice(0, 180),
        category: createdRecord.category,
        url: "/dashboard",
      }).catch(() => {});
    }
  }

  return createdRecord;
}

export async function sendTemplatedNotification(
  pool: Pool,
  userId: number,
  templateKey: string,
  details: string,
  sentByStaffName?: string | null,
): Promise<ClientNotificationRecord | null> {
  try {
    let tpl: NotificationTemplateRecord | undefined;
    if (!hasDatabaseConfig) {
      tpl = memoryTemplates.get(templateKey);
    } else {
      const { rows } = await pool.query(
        `SELECT key, name, category, subject, body, default_channels AS "defaultChannels", enabled, updated_at AS "updatedAt"
         FROM notification_templates WHERE key = $1`,
        [templateKey],
      );
      if (rows[0]) {
        tpl = { ...rows[0], updatedAt: new Date(rows[0].updatedAt).toISOString() };
      }
    }
    if (!tpl || !tpl.enabled) return null;

    let target: { id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null } | undefined;
    if (!hasDatabaseConfig) {
      target = getMemoryUsersForAdmin().find((u) => u.id === userId);
    } else {
      const [u] = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          phoneNumber: users.phoneNumber,
          clientRef: users.clientRef,
        })
        .from(users)
        .where(eq(users.id, userId));
      target = u;
    }
    if (!target) return null;

    return await dispatchNotificationToClient(pool, target, {
      channels: tpl.defaultChannels,
      category: tpl.category,
      priority:
        tpl.category === "security" ||
        tpl.key === "transfer_incoming_pending" ||
        tpl.key === "transfer_posted_available" ||
        tpl.key === "transfer_declined"
          ? "high"
          : "normal",
      templateKey: tpl.key,
      subject: tpl.subject,
      body: tpl.body,
      details,
      sentByStaffName: sentByStaffName ?? "Veritas Support",
    });
  } catch {
    return null;
  }
}

export async function sendTransactionDeclinedNotification(
  pool: Pool,
  userId: number,
  params: {
    transactionId: number;
    formattedAmount: string;
    accountName?: string | null;
    reason: string;
    clientMessage?: string | null;
    customSubject?: string;
    channels?: NotificationChannel[];
    sentByStaffName?: string | null;
    transferDetails?: Omit<TransferNotificationDetails, "reference" | "amount">;
  },
): Promise<ClientNotificationRecord | null> {
  const isInsufficientBalance = isInsufficientBalanceReason(params.reason);
  const templateKey = isInsufficientBalance
    ? "transfer_declined_insufficient_balance"
    : "transfer_declined";

  let tpl: NotificationTemplateRecord | undefined;
  if (!hasDatabaseConfig) {
    tpl = memoryTemplates.get(templateKey) ?? memoryTemplates.get("transfer_declined");
  } else {
    const { rows } = await pool.query(
      `SELECT key, name, category, subject, body, default_channels AS "defaultChannels", enabled, updated_at AS "updatedAt"
       FROM notification_templates WHERE key = $1`,
      [templateKey],
    );
    if (rows[0]) {
      tpl = { ...rows[0], updatedAt: new Date(rows[0].updatedAt).toISOString() };
    }
  }
  const fallbackTpl =
    DEFAULT_TEMPLATES.find((t) => t.key === templateKey) ??
    DEFAULT_TEMPLATES.find((t) => t.key === "transfer_declined")!;
  const activeTpl = tpl || { ...fallbackTpl, updatedAt: new Date().toISOString() };

  let target: { id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null } | undefined;
  if (!hasDatabaseConfig) {
    target = getMemoryUsersForAdmin().find((u) => u.id === userId);
  } else {
    const [u] = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        phoneNumber: users.phoneNumber,
        clientRef: users.clientRef,
      })
      .from(users)
      .where(eq(users.id, userId));
    target = u;
  }
  if (!target) return null;

  const requestedChannels: NotificationChannel[] =
    params.channels && params.channels.length > 0
      ? params.channels
      : activeTpl.defaultChannels.length > 0
        ? activeTpl.defaultChannels
        : ["in_app", "email"];

  const refTag = `TXN-${params.transactionId}`;
  const detailsObj: TransferNotificationDetails = {
    reference: refTag,
    amount: params.formattedAmount,
    transactionType: params.transferDetails?.transactionType ?? null,
    fromAccountName: params.transferDetails?.fromAccountName ?? null,
    toAccountName:
      params.transferDetails?.toAccountName ??
      (!params.transferDetails?.fromAccountName ? params.accountName ?? null : null),
    payeeName: params.transferDetails?.payeeName ?? null,
    description: params.transferDetails?.description ?? null,
    evidenceRef: params.transferDetails?.evidenceRef ?? null,
  };

  const trimmedCustomMessage = params.clientMessage?.trim();
  const autoSubject = buildTransferDeclineSubject({ reason: params.reason, details: detailsObj });
  let finalBody: string;
  if (trimmedCustomMessage) {
    finalBody = trimmedCustomMessage.includes(refTag)
      ? trimmedCustomMessage
      : `${trimmedCustomMessage}\n\n${formatTransferDetailsBlock(detailsObj)}`;
  } else {
    finalBody = buildTransferDeclineMessage({ reason: params.reason, details: detailsObj });
  }

  return await dispatchNotificationToClient(pool, target, {
    channels: requestedChannels,
    category: "transfer",
    priority: "high",
    templateKey,
    subject: params.customSubject?.trim() || autoSubject,
    body: finalBody,
    details: params.reason.trim(),
    amount: params.formattedAmount,
    accountName:
      params.accountName?.trim() ||
      detailsObj.fromAccountName ||
      detailsObj.toAccountName ||
      "your account",
    reference: refTag,
    sentByStaffName: params.sentByStaffName ?? "Veritas Support",
  });
}

export async function sendTransactionApprovedNotification(
  pool: Pool,
  userId: number,
  params: {
    transactionId: number;
    formattedAmount: string;
    accountName?: string | null;
    confirmationNote?: string | null;
    clientMessage?: string | null;
    customSubject?: string;
    channels?: NotificationChannel[];
    sentByStaffName?: string | null;
    transferDetails?: Omit<TransferNotificationDetails, "reference" | "amount">;
  },
): Promise<ClientNotificationRecord | null> {
  let target: { id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null } | undefined;
  if (!hasDatabaseConfig) {
    target = getMemoryUsersForAdmin().find((u) => u.id === userId);
  } else {
    const [u] = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        phoneNumber: users.phoneNumber,
        clientRef: users.clientRef,
      })
      .from(users)
      .where(eq(users.id, userId));
    target = u;
  }
  if (!target) return null;

  const requestedChannels: NotificationChannel[] =
    params.channels && params.channels.length > 0 ? params.channels : ["in_app", "email"];

  const refTag = `TXN-${params.transactionId}`;
  const detailsObj: TransferNotificationDetails = {
    reference: refTag,
    amount: params.formattedAmount,
    transactionType: params.transferDetails?.transactionType ?? null,
    fromAccountName: params.transferDetails?.fromAccountName ?? null,
    toAccountName:
      params.transferDetails?.toAccountName ??
      (!params.transferDetails?.fromAccountName ? params.accountName ?? null : null),
    payeeName: params.transferDetails?.payeeName ?? null,
    description: params.transferDetails?.description ?? null,
    evidenceRef: params.transferDetails?.evidenceRef ?? null,
  };

  const trimmedCustomMessage = params.clientMessage?.trim();
  const autoSubject = buildTransferApprovedSubject({ details: detailsObj });
  let finalBody: string;
  if (trimmedCustomMessage) {
    finalBody = trimmedCustomMessage.includes(refTag)
      ? trimmedCustomMessage
      : `${trimmedCustomMessage}\n\n${formatTransferDetailsBlock(detailsObj)}`;
  } else {
    finalBody = buildTransferApprovedMessage({
      details: detailsObj,
      confirmationNote: params.confirmationNote,
    });
  }

  return await dispatchNotificationToClient(pool, target, {
    channels: requestedChannels,
    category: "transfer",
    priority: "high",
    templateKey: "transfer_posted_available",
    subject: params.customSubject?.trim() || autoSubject,
    body: finalBody,
    details: params.confirmationNote?.trim() || "",
    amount: params.formattedAmount,
    accountName:
      params.accountName?.trim() ||
      detailsObj.toAccountName ||
      detailsObj.fromAccountName ||
      "your account",
    reference: refTag,
    sentByStaffName: params.sentByStaffName ?? "Veritas Support",
  });
}

export async function dispatchSecurityVerificationOtp(
  pool: Pool,
  targetUser: { id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null },
  channel: "email" | "sms" | "whatsapp",
  otpCode: string,
  noticeTitle: string,
): Promise<ChannelDeliveryResult> {
  const config = await getChannelConfig(pool);
  const subject = `Veritas Wealth Security Verification Code`;
  const body =
    `Hello ${targetUser.name || "Valued Client"},\n\n` +
    `Notice: ${noticeTitle}\n\n` +
    `Your one-time security verification code is: ${otpCode}\n\n` +
    `This code expires in 10 minutes. Never share this code with anyone, including staff.`;
  if (channel === "email") {
    return deliverEmailChannel(config, targetUser.email, subject, body, true);
  }
  return deliverSmsOrWhatsappChannel(channel, config, targetUser.phoneNumber, subject, body, true);
}

export function sanitizeClientStaffName(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || /configured administrator|private client advisory desk|\badmin\b/i.test(trimmed)) {
    return "Veritas Support";
  }
  return trimmed;
}

function redactClientRefFromText(text: string, clientRef: string | null | undefined): string {
  const ref = typeof clientRef === "string" ? clientRef.trim() : "";
  if (!ref) return text;
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .replace(new RegExp(`\\s*[—–-]\\s*${escaped}`, "gi"), "")
    .replace(new RegExp(`\\s*\\(${escaped}\\)`, "gi"), "")
    .replace(new RegExp(`\\b${escaped}\\b`, "gi"), "Private Client")
    .trim();
}

function sanitizeNotificationForClient(
  n: ClientNotificationRecord,
  clientRef: string | null | undefined,
): ClientNotificationRecord {
  const { userClientRef: _omitRef, ...rest } = n;
  return {
    ...rest,
    userClientRef: null,
    deliveryResults: {},
    subject: redactClientRefFromText(n.subject, clientRef),
    body: redactClientRefFromText(n.body, clientRef),
    sentByStaffName: sanitizeClientStaffName(n.sentByStaffName),
  };
}

export function registerNotificationRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireAuth: RequestHandler,
) {
  const staffLabel = (req: any) =>
    req.adminStaff ? `${req.adminStaff.displayName} (@${req.adminStaff.username})` : "Veritas Support";

  // ── Client Notification Inbox Routes ────────────────────────────────────────
  app.get("/api/notifications", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const currentUser = req.user as User;
    const userId = currentUser.id;
    const blockedTemplates = Array.from(ADMIN_UPDATE_TEMPLATE_KEYS);
    try {
      if (!hasDatabaseConfig) {
        const items = memoryNotifications
          .filter(
            (n) =>
              n.userId === userId &&
              n.channelsRequested.includes("in_app") &&
              !n.readAt &&
              (!n.templateKey || !ADMIN_UPDATE_TEMPLATE_KEYS.has(n.templateKey)),
          )
          .slice(0, 60)
          .map((n) => sanitizeNotificationForClient(n, currentUser.clientRef));
        return res.json({ items, unreadCount: items.length });
      }
      const { rows } = await pool.query(
        `SELECT id, user_id AS "userId", category, priority, template_key AS "templateKey",
                subject, body, channels_requested AS "channelsRequested",
                delivery_results AS "deliveryResults", sent_by_staff_name AS "sentByStaffName",
                read_at AS "readAt", created_at AS "createdAt"
         FROM client_notifications
         WHERE user_id = $1
           AND 'in_app' = ANY(channels_requested)
           AND read_at IS NULL
           AND (template_key IS NULL OR template_key <> ALL($2::text[]))
         ORDER BY created_at DESC, id DESC
         LIMIT 60`,
        [userId, blockedTemplates],
      );
      const items = rows.map((r: any) =>
        sanitizeNotificationForClient(
          {
            ...r,
            readAt: r.readAt ? new Date(r.readAt).toISOString() : null,
            createdAt: new Date(r.createdAt).toISOString(),
          },
          currentUser.clientRef,
        ),
      );
      return res.json({ items, unreadCount: items.length });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load notifications" });
    }
  });

  app.post("/api/notifications/:id/read", requireAuth, async (req, res) => {
    const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!parsedId.success) return res.status(400).json({ message: "Invalid notification ID" });
    const currentUser = req.user as User;
    const userId = currentUser.id;
    try {
      if (!hasDatabaseConfig) {
        const idx = memoryNotifications.findIndex((n) => n.id === parsedId.data && n.userId === userId);
        if (idx === -1) return res.status(404).json({ message: "Notification not found" });
        const [removed] = memoryNotifications.splice(idx, 1);
        await audit(pool, userId, "client_notification_read_deleted", {
          req,
          category: "security",
          actorType: "client",
          metadata: { notificationId: parsedId.data, category: removed.category },
        }).catch(() => {});
        return res.json({
          ok: true,
          deleted: true,
          deletedId: parsedId.data,
          notification: sanitizeNotificationForClient(removed, currentUser.clientRef),
        });
      }
      const { rows } = await pool.query(
        `DELETE FROM client_notifications
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id AS "userId", category, priority, template_key AS "templateKey",
                   subject, body, channels_requested AS "channelsRequested",
                   delivery_results AS "deliveryResults", sent_by_staff_name AS "sentByStaffName",
                   read_at AS "readAt", created_at AS "createdAt"`,
        [parsedId.data, userId],
      );
      if (!rows[0]) return res.status(404).json({ message: "Notification not found" });
      const removed = sanitizeNotificationForClient(
        {
          ...rows[0],
          readAt: rows[0].readAt ? new Date(rows[0].readAt).toISOString() : null,
          createdAt: new Date(rows[0].createdAt).toISOString(),
        },
        currentUser.clientRef,
      );
      await audit(pool, userId, "client_notification_read_deleted", {
        req,
        category: "security",
        actorType: "client",
        metadata: { notificationId: parsedId.data, category: removed.category },
      }).catch(() => {});
      return res.json({ ok: true, deleted: true, deletedId: parsedId.data, notification: removed });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to open and remove notification" });
    }
  });

  app.post("/api/notifications/read-all", requireAuth, async (req, res) => {
    const userId = (req.user as User).id;
    try {
      if (!hasDatabaseConfig) {
        let deletedCount = 0;
        for (let i = memoryNotifications.length - 1; i >= 0; i--) {
          if (memoryNotifications[i].userId === userId) {
            memoryNotifications.splice(i, 1);
            deletedCount++;
          }
        }
        await audit(pool, userId, "client_notifications_cleared_all", {
          req,
          category: "security",
          actorType: "client",
          metadata: { deletedCount },
        }).catch(() => {});
        return res.json({ ok: true, deleted: true, deletedCount });
      }
      const { rowCount } = await pool.query(
        `DELETE FROM client_notifications WHERE user_id = $1`,
        [userId],
      );
      const deletedCount = rowCount ?? 0;
      await audit(pool, userId, "client_notifications_cleared_all", {
        req,
        category: "security",
        actorType: "client",
        metadata: { deletedCount },
      }).catch(() => {});
      return res.json({ ok: true, deleted: true, deletedCount });
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to clear notifications" });
    }
  });

  // ── Admin Notification Center Routes ────────────────────────────────────────
  app.get("/api/admin/notifications/status", requireAdmin, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      res.json(await getTransportStatus(pool));
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load notification transport status" });
    }
  });

  app.patch("/api/admin/notifications/config", requireAdmin, async (req, res) => {
    try {
      const parsed = notificationChannelConfigSchema.parse(req.body);
      const saved = await updateChannelConfig(pool, parsed, staffLabel(req));
      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_notification_config_updated",
        severity: "info",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: staffLabel(req),
        metadata: {
          emailEnabled: saved.emailEnabled,
          smsEnabled: saved.smsEnabled,
          whatsappEnabled: saved.whatsappEnabled,
          inAppEnabled: saved.inAppEnabled,
          smtpHost: saved.smtpHost || null,
          smtpPort: saved.smtpPort,
          fromEmail: saved.fromEmail,
        },
      });
      res.json({ ok: true, config: saved, status: await getTransportStatus(pool) });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid notification config" });
      }
      return res.status(500).json({ message: err?.message || "Failed to update notification config" });
    }
  });

  app.post("/api/admin/notifications/test", requireAdmin, async (req, res) => {
    try {
      const input = z
        .object({
          channel: z.enum(["email", "sms", "whatsapp"]),
          recipient: z.string().trim().min(3).max(255),
          subject: z.string().trim().min(2).max(160).default("Veritas Wealth Notification Transport Test"),
          body: z.string().trim().min(2).max(1000).default("This is a live test notification from the Veritas Wealth Admin Control Plane."),
        })
        .strict()
        .parse(req.body);

      const config = await getChannelConfig(pool);
      const result =
        input.channel === "email"
          ? await deliverEmailChannel(config, input.recipient, input.subject, input.body)
          : await deliverSmsOrWhatsappChannel(input.channel, config, input.recipient, input.subject, input.body);

      await recordComplianceAudit({
        req,
        category: "admin_action",
        action: "admin_notification_transport_tested",
        outcome: result.status === "sent" ? "success" : "failed",
        severity: "info",
        actorType: "admin",
        actorId: req.adminStaff ? String(req.adminStaff.id) : null,
        actorLabel: staffLabel(req),
        metadata: { channel: input.channel, status: result.status, detail: result.detail ?? null },
      });

      res.json({ ok: result.status === "sent", result });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid test notification request" });
      }
      return res.status(500).json({ message: err?.message || "Transport test failed" });
    }
  });

  app.get("/api/admin/notifications/templates", requireAdmin, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!hasDatabaseConfig) {
        return res.json(Array.from(memoryTemplates.values()));
      }
      const { rows } = await pool.query(
        `SELECT key, name, category, subject, body, default_channels AS "defaultChannels", enabled, updated_at AS "updatedAt"
         FROM notification_templates
         ORDER BY category, name`,
      );
      return res.json(rows.map((r: any) => ({ ...r, updatedAt: new Date(r.updatedAt).toISOString() })));
    } catch (err: any) {
      return res.status(500).json({ message: err?.message || "Failed to load templates" });
    }
  });

  app.patch("/api/admin/notifications/templates/:key", requireAdmin, async (req, res) => {
    const key = z.string().trim().min(2).max(80).safeParse(req.params.key);
    if (!key.success) return res.status(400).json({ message: "Invalid template key" });
    try {
      const input = notificationTemplateUpdateSchema.parse(req.body);
      if (!hasDatabaseConfig) {
        const existing = memoryTemplates.get(key.data);
        if (!existing) return res.status(404).json({ message: "Template not found" });
        const updated: NotificationTemplateRecord = { ...existing, ...input, updatedAt: new Date().toISOString() };
        memoryTemplates.set(key.data, updated);
        return res.json({ ok: true, template: updated });
      }
      const { rows } = await pool.query(
        `UPDATE notification_templates
         SET subject = $2, body = $3, enabled = $4, default_channels = $5, updated_at = NOW()
         WHERE key = $1
         RETURNING key, name, category, subject, body, default_channels AS "defaultChannels", enabled, updated_at AS "updatedAt"`,
        [key.data, input.subject, input.body, input.enabled, input.defaultChannels],
      );
      if (!rows[0]) return res.status(404).json({ message: "Template not found" });
      return res.json({ ok: true, template: { ...rows[0], updatedAt: new Date(rows[0].updatedAt).toISOString() } });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid template data" });
      }
      return res.status(500).json({ message: err?.message || "Failed to update template" });
    }
  });

  app.get("/api/admin/notifications/logs", requireAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const userIdFilter = req.query.userId ? z.coerce.number().int().positive().parse(req.query.userId) : null;
      const limit = req.query.limit ? z.coerce.number().int().min(1).max(300).parse(req.query.limit) : 120;

      if (!hasDatabaseConfig) {
        const items = memoryNotifications
          .filter((n) => (!userIdFilter ? true : n.userId === userIdFilter))
          .slice(0, limit);
        return res.json(items);
      }
      const params: any[] = [];
      let where = "";
      if (userIdFilter) {
        params.push(userIdFilter);
        where = `WHERE n.user_id = $1`;
      }
      params.push(limit);
      const { rows } = await pool.query(
        `SELECT n.id, n.user_id AS "userId", u.name AS "userName", u.email AS "userEmail",
                u.phone_number AS "userPhone", u.client_ref AS "userClientRef",
                n.category, n.priority, n.template_key AS "templateKey", n.subject, n.body,
                n.channels_requested AS "channelsRequested", n.delivery_results AS "deliveryResults",
                n.sent_by_staff_name AS "sentByStaffName", n.read_at AS "readAt", n.created_at AS "createdAt"
         FROM client_notifications n
         LEFT JOIN users u ON u.id = n.user_id
         ${where}
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT $${params.length}`,
        params,
      );
      return res.json(
        rows.map((r: any) => ({
          ...r,
          readAt: r.readAt ? new Date(r.readAt).toISOString() : null,
          createdAt: new Date(r.createdAt).toISOString(),
        })),
      );
    } catch (err: any) {
      return res.status(400).json({ message: err?.message || "Failed to load notification logs" });
    }
  });

  app.post("/api/admin/notifications/send", requireAdmin, async (req, res) => {
    try {
      const input = sendNotificationSchema.parse(req.body);
      let recipients: Array<{ id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null }> = [];

      if (!hasDatabaseConfig) {
        const memUsers = getMemoryUsersForAdmin();
        recipients = input.targetAllActive
          ? memUsers.filter((u) => !u.accountFrozen)
          : memUsers.filter((u) => input.userIds?.includes(u.id));
      } else if (input.targetAllActive) {
        recipients = await db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            phoneNumber: users.phoneNumber,
            clientRef: users.clientRef,
          })
          .from(users)
          .where(eq(users.accountFrozen, false));
      } else {
        const { rows } = await pool.query(
          `SELECT id, name, email, phone_number AS "phoneNumber", client_ref AS "clientRef"
           FROM users WHERE id = ANY($1::int[])`,
          [input.userIds],
        );
        recipients = rows;
      }

      if (recipients.length === 0) {
        return res.status(404).json({ message: "No matching client recipients found." });
      }

      const staff = staffLabel(req);
      const sentRecords: ClientNotificationRecord[] = [];
      for (const target of recipients) {
        const rec = await dispatchNotificationToClient(pool, target, {
          channels: input.channels,
          category: input.category,
          priority: input.priority,
          templateKey: input.templateKey ?? null,
          subject: input.subject,
          body: input.body,
          details: input.details,
          amount: input.amount,
          accountName: input.accountName,
          reference: input.reference,
          sentByStaffName: staff,
        });
        sentRecords.push(rec);
      }

      if (recipients.length === 1) {
        await audit(pool, recipients[0].id, "admin_notification_dispatched", {
          req,
          category: "admin_action",
          actorType: "admin",
          actorLabel: staff,
          targetClientRef: recipients[0].clientRef ?? null,
          metadata: {
            channels: input.channels,
            notificationCategory: input.category,
            deliveryResults: sentRecords[0]?.deliveryResults ?? {},
          },
        });
      } else {
        await recordComplianceAudit({
          req,
          category: "admin_action",
          action: "admin_bulk_notification_dispatched",
          severity: "info",
          actorType: "admin",
          actorId: req.adminStaff ? String(req.adminStaff.id) : null,
          actorLabel: staff,
          metadata: {
            recipientCount: recipients.length,
            channels: input.channels,
            notificationCategory: input.category,
          },
        });
      }

      res.status(201).json({
        ok: true,
        recipientCount: sentRecords.length,
        records: sentRecords,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0]?.message || "Invalid notification payload" });
      }
      return res.status(500).json({ message: err?.message || "Failed to dispatch notification" });
    }
  });
}

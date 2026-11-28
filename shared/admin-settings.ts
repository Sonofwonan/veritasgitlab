import { z } from "zod";

export const ADMIN_THEME_IDS = ["obsidian", "classical", "emerald"] as const;
export type AdminThemeId = (typeof ADMIN_THEME_IDS)[number];

export const ADMIN_REFRESH_OPTIONS = [15, 30, 60, 0] as const;
export type AdminRefreshSeconds = (typeof ADMIN_REFRESH_OPTIONS)[number];

export const ADMIN_LANDING_SECTIONS = [
  "overview",
  "users",
  "applications",
  "transactions",
  "wire",
  "platform",
  "admin-settings",
] as const;
export type AdminLandingSection = (typeof ADMIN_LANDING_SECTIONS)[number];

export interface AdminPreferences {
  theme: AdminThemeId;
  compactTables: boolean;
  refreshIntervalSeconds: AdminRefreshSeconds;
  defaultSection: AdminLandingSection;
}

export const DEFAULT_ADMIN_PREFERENCES: AdminPreferences = {
  theme: "obsidian",
  compactTables: false,
  refreshIntervalSeconds: 30,
  defaultSection: "overview",
};

export const adminPreferencesSchema = z
  .object({
    theme: z.enum(ADMIN_THEME_IDS).optional(),
    compactTables: z.boolean().optional(),
    refreshIntervalSeconds: z
      .number()
      .int()
      .refine((v): v is AdminRefreshSeconds => (ADMIN_REFRESH_OPTIONS as readonly number[]).includes(v), {
        message: "Unsupported refresh interval",
      })
      .optional(),
    defaultSection: z.enum(ADMIN_LANDING_SECTIONS).optional(),
  })
  .strict();

export const adminProfileUpdateSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, "Display name must be at least 2 characters")
      .max(100, "Display name must be 100 characters or fewer"),
  })
  .strict();

export const adminPasswordChangeSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required").max(200),
    newPassword: z.string().min(10, "New password must be at least 10 characters").max(200),
    revokeOtherSessions: z.boolean().optional().default(true),
  })
  .strict();

export function normalizeAdminPreferences(raw: unknown): AdminPreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_ADMIN_PREFERENCES };
  const candidate = raw as Record<string, unknown>;
  const theme = ADMIN_THEME_IDS.includes(candidate.theme as AdminThemeId)
    ? (candidate.theme as AdminThemeId)
    : DEFAULT_ADMIN_PREFERENCES.theme;
  const compactTables =
    typeof candidate.compactTables === "boolean"
      ? candidate.compactTables
      : DEFAULT_ADMIN_PREFERENCES.compactTables;
  const refreshIntervalSeconds = (ADMIN_REFRESH_OPTIONS as readonly number[]).includes(
    Number(candidate.refreshIntervalSeconds),
  )
    ? (Number(candidate.refreshIntervalSeconds) as AdminRefreshSeconds)
    : DEFAULT_ADMIN_PREFERENCES.refreshIntervalSeconds;
  const defaultSection = ADMIN_LANDING_SECTIONS.includes(candidate.defaultSection as AdminLandingSection)
    ? (candidate.defaultSection as AdminLandingSection)
    : DEFAULT_ADMIN_PREFERENCES.defaultSection;

  return { theme, compactTables, refreshIntervalSeconds, defaultSection };
}

import {
  ADMIN_THEME_IDS,
  DEFAULT_ADMIN_PREFERENCES,
  normalizeAdminPreferences,
  type AdminPreferences,
  type AdminThemeId,
} from "@shared/admin-settings";

export const ADMIN_THEME_STORAGE_KEY = "veritas_admin_theme";
export const ADMIN_PREFS_STORAGE_KEY = "veritas_admin_preferences";

export interface AdminThemeDefinition {
  id: AdminThemeId;
  name: string;
  subtitle: string;
  description: string;
  swatches: {
    sidebar: string;
    canvas: string;
    surface: string;
    primary: string;
    accent: string;
  };
}

export const ADMIN_THEMES: Record<AdminThemeId, AdminThemeDefinition> = {
  obsidian: {
    id: "obsidian",
    name: "Obsidian Control",
    subtitle: "Dark Operations",
    description: "Deep obsidian slate workspace with emerald dual-control accents for low-light monitoring.",
    swatches: {
      sidebar: "#080D15",
      canvas: "#080D15",
      surface: "#0E1623",
      primary: "#059669",
      accent: "#C6A15B",
    },
  },
  classical: {
    id: "classical",
    name: "Classical Heritage",
    subtitle: "Navy · Limestone · Terracotta",
    description: "Deep classical navy navigation, crisp white cards on warm limestone, and terracotta action controls.",
    swatches: {
      sidebar: "#003B73",
      canvas: "#F6F3EC",
      surface: "#FFFFFF",
      primary: "#C24D24",
      accent: "#003B73",
    },
  },
  emerald: {
    id: "emerald",
    name: "Heritage Emerald",
    subtitle: "Private Bank Daylight",
    description: "Alabaster stone surfaces with Veritas Heritage Forest emerald navigation and brushed gold accents.",
    swatches: {
      sidebar: "#0B2218",
      canvas: "#F6F7F8",
      surface: "#FFFFFF",
      primary: "#0B2218",
      accent: "#C6A15B",
    },
  },
};

export function normalizeAdminThemeId(raw: unknown): AdminThemeId {
  return ADMIN_THEME_IDS.includes(raw as AdminThemeId) ? (raw as AdminThemeId) : "obsidian";
}

export function loadStoredAdminPreferences(): AdminPreferences {
  if (typeof window === "undefined") return { ...DEFAULT_ADMIN_PREFERENCES };
  try {
    const rawPrefs = window.localStorage.getItem(ADMIN_PREFS_STORAGE_KEY);
    if (rawPrefs) {
      return normalizeAdminPreferences(JSON.parse(rawPrefs));
    }
    const rawTheme = window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY);
    if (rawTheme) {
      return { ...DEFAULT_ADMIN_PREFERENCES, theme: normalizeAdminThemeId(rawTheme) };
    }
  } catch {
    // Ignore storage read errors
  }
  return { ...DEFAULT_ADMIN_PREFERENCES };
}

export function saveStoredAdminPreferences(prefs: AdminPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, prefs.theme);
    window.localStorage.setItem(ADMIN_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage write errors
  }
}

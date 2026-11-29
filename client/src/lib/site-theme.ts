import { SITE_THEMES, type SiteThemeId } from "@shared/client-controls";

const SITE_THEME_STORAGE_KEY = "veritas_site_theme";
export const DEFAULT_SITE_THEME: SiteThemeId = "swiss-navy";

export interface SiteThemeDefinition {
  id: SiteThemeId;
  numberLabel: string;
  label: string;
  subtitle: string;
  description: string;
  swatches: {
    brand: string;
    canvas: string;
    card: string;
    accent: string;
    muted: string;
  };
}

export const SITE_THEME_DEFINITIONS: Record<SiteThemeId, SiteThemeDefinition> = {
  "swiss-navy": {
    id: "swiss-navy",
    numberLabel: "Palette 01",
    label: "Swiss Sovereign Navy & Platinum",
    subtitle: "Classic Zurich private bank",
    description: "Deep midnight navy anchor panels on cool alabaster stone with burnished brass details.",
    swatches: {
      brand: "#0A1D37",
      canvas: "#F7F9FC",
      card: "#FFFFFF",
      accent: "#B88E4A",
      muted: "#5B6B82",
    },
  },
  classical: {
    id: "classical",
    numberLabel: "Palette 02",
    label: "Classical Navy, Limestone & Terracotta",
    subtitle: "Heritage sovereign institutional architecture",
    description: "Classical navy headers framed against warm limestone, architectural terracotta, and parchment highlights.",
    swatches: {
      brand: "#003B73",
      canvas: "#F6F3EC",
      card: "#FFFFFF",
      accent: "#C24D24",
      muted: "#F6D59E",
    },
  },
  "obsidian-champagne": {
    id: "obsidian-champagne",
    numberLabel: "Palette 03",
    label: "Obsidian Graphite & Champagne",
    subtitle: "Ultra-high-net-worth family office",
    description: "Deep obsidian graphite authority paired with warm porcelain stone and crisp champagne gold.",
    swatches: {
      brand: "#141619",
      canvas: "#F8F7F4",
      card: "#FFFFFF",
      accent: "#C49B54",
      muted: "#4B5563",
    },
  },
  emerald: {
    id: "emerald",
    numberLabel: "Classic",
    label: "Heritage Forest Emerald & Cream",
    subtitle: "Original Veritas house palette",
    description: "Deep forest emerald anchor panels set on warm heritage cream and brushed champagne gold.",
    swatches: {
      brand: "#0B2218",
      canvas: "#F6F1E8",
      card: "#FFFFFF",
      accent: "#C6A15B",
      muted: "#2D4A38",
    },
  },
};

export function normalizeSiteThemeId(value?: string | null): SiteThemeId {
  if (value && (SITE_THEMES as readonly string[]).includes(value)) {
    return value as SiteThemeId;
  }
  return DEFAULT_SITE_THEME;
}

export function loadStoredSiteTheme(): SiteThemeId {
  if (typeof window === "undefined") return DEFAULT_SITE_THEME;
  try {
    return normalizeSiteThemeId(window.localStorage.getItem(SITE_THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_SITE_THEME;
  }
}

export function saveStoredSiteTheme(theme: SiteThemeId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SITE_THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function applySiteTheme(theme: SiteThemeId, persist = true): SiteThemeId {
  const normalized = normalizeSiteThemeId(theme);
  if (typeof document === "undefined") return normalized;
  const root = document.documentElement;
  root.setAttribute("data-site-theme", normalized);
  if (persist) {
    saveStoredSiteTheme(normalized);
  }
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute("content", SITE_THEME_DEFINITIONS[normalized].swatches.brand);
  }
  return normalized;
}

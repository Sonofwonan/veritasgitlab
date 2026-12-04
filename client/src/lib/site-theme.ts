import { SITE_THEMES, type SiteThemeId } from "@shared/client-controls";
import {
  buildVeritasCrestSvg,
  SITE_THEME_PALETTES,
  type SiteThemePaletteMeta,
} from "@shared/site-theme-palette";

const SITE_THEME_STORAGE_KEY = "veritas_site_theme";
export const DEFAULT_SITE_THEME: SiteThemeId = "swiss-navy";

export type SiteThemeDefinition = SiteThemePaletteMeta;

export const SITE_THEME_DEFINITIONS: Record<SiteThemeId, SiteThemeDefinition> =
  SITE_THEME_PALETTES;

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

  const palette = SITE_THEME_DEFINITIONS[normalized];
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute("content", palette.swatches.brand);
  }

  // Keep browser favicon dynamically matched to the active platform theme
  const svgFaviconHref = `data:image/svg+xml,${encodeURIComponent(
    buildVeritasCrestSvg(normalized, { tone: "on-dark", withBadge: true }),
  )}`;
  const iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (iconLink) {
    iconLink.type = "image/svg+xml";
    iconLink.removeAttribute("sizes");
    iconLink.href = svgFaviconHref;
  }

  // Keep client-side social share meta tags synced with the active theme as well
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  if (origin) {
    const shareCardUrl = `${origin}/og/veritas-share-${normalized}.jpg`;
    const ogImage = document.querySelector('meta[property="og:image"]');
    if (ogImage) ogImage.setAttribute("content", shareCardUrl);
    const ogSecure = document.querySelector('meta[property="og:image:secure_url"]');
    if (ogSecure) ogSecure.setAttribute("content", shareCardUrl);
    const twitterImage = document.querySelector('meta[name="twitter:image"]');
    if (twitterImage) twitterImage.setAttribute("content", shareCardUrl);
  }

  return normalized;
}

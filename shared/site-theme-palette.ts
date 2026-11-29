import type { SiteThemeId } from "./client-controls";

export interface SiteThemePaletteMeta {
  id: SiteThemeId;
  numberLabel: string;
  label: string;
  subtitle: string;
  description: string;
  swatches: {
    brand: string;
    brandMid: string;
    brandDeep: string;
    canvas: string;
    card: string;
    accent: string;
    accentOnDark: string;
    accentOnLight: string;
    muted: string;
  };
  logo: {
    onLightPrimary: string;
    onLightPrimaryMid: string;
    onLightSecondary: string;
    onLightSecondaryEdge: string;
    onLightAccent: string;
    onLightFlameInner: string;
    onDarkPrimary: string;
    onDarkPrimaryMid: string;
    onDarkSecondary: string;
    onDarkSecondaryEdge: string;
    onDarkAccent: string;
    onDarkFlameInner: string;
  };
}

export const SITE_THEME_PALETTES: Record<SiteThemeId, SiteThemePaletteMeta> = {
  "swiss-navy": {
    id: "swiss-navy",
    numberLabel: "Palette 01",
    label: "Swiss Sovereign Navy & Platinum",
    subtitle: "Classic Zurich private bank",
    description:
      "Deep midnight navy anchor panels on cool alabaster stone with burnished brass details.",
    swatches: {
      brand: "#0A1D37",
      brandMid: "#16325C",
      brandDeep: "#071529",
      canvas: "#F7F9FC",
      card: "#FFFFFF",
      accent: "#B88E4A",
      accentOnDark: "#D9B675",
      accentOnLight: "#8A6526",
      muted: "#5B6B82",
    },
    logo: {
      onLightPrimary: "#0A1D37",
      onLightPrimaryMid: "#16325C",
      onLightSecondary: "#CFD7E3",
      onLightSecondaryEdge: "#94A3B8",
      onLightAccent: "#B88E4A",
      onLightFlameInner: "#D9B675",
      onDarkPrimary: "#F7F9FC",
      onDarkPrimaryMid: "#CBD5E1",
      onDarkSecondary: "#94A3B8",
      onDarkSecondaryEdge: "#64748B",
      onDarkAccent: "#D9B675",
      onDarkFlameInner: "#F7F9FC",
    },
  },
  classical: {
    id: "classical",
    numberLabel: "Palette 02",
    label: "Classical Navy, Limestone & Terracotta",
    subtitle: "Heritage sovereign institutional architecture",
    description:
      "Classical navy headers framed against warm limestone, architectural terracotta, and parchment highlights.",
    swatches: {
      brand: "#003B73",
      brandMid: "#0B4D8A",
      brandDeep: "#002852",
      canvas: "#F6F3EC",
      card: "#FFFFFF",
      accent: "#C24D24",
      accentOnDark: "#F6D59E",
      accentOnLight: "#A83E1A",
      muted: "#F6D59E",
    },
    logo: {
      onLightPrimary: "#003B73",
      onLightPrimaryMid: "#0B4D8A",
      onLightSecondary: "#DFD9CA",
      onLightSecondaryEdge: "#B8AF9B",
      onLightAccent: "#C24D24",
      onLightFlameInner: "#F6D59E",
      onDarkPrimary: "#F6F3EC",
      onDarkPrimaryMid: "#C8D8EA",
      onDarkSecondary: "#9BB7D4",
      onDarkSecondaryEdge: "#6B8EB3",
      onDarkAccent: "#F6D59E",
      onDarkFlameInner: "#E36C41",
    },
  },
  "obsidian-champagne": {
    id: "obsidian-champagne",
    numberLabel: "Palette 03",
    label: "Obsidian Graphite & Champagne",
    subtitle: "Ultra-high-net-worth family office",
    description:
      "Deep obsidian graphite authority paired with warm porcelain stone and crisp champagne gold.",
    swatches: {
      brand: "#141619",
      brandMid: "#2A2E35",
      brandDeep: "#0B0D0F",
      canvas: "#F8F7F4",
      card: "#FFFFFF",
      accent: "#C49B54",
      accentOnDark: "#E0BE7D",
      accentOnLight: "#876425",
      muted: "#4B5563",
    },
    logo: {
      onLightPrimary: "#141619",
      onLightPrimaryMid: "#2B3038",
      onLightSecondary: "#D7D4CC",
      onLightSecondaryEdge: "#A39F95",
      onLightAccent: "#C49B54",
      onLightFlameInner: "#E0BE7D",
      onDarkPrimary: "#F8F7F4",
      onDarkPrimaryMid: "#D1D5DB",
      onDarkSecondary: "#9CA3AF",
      onDarkSecondaryEdge: "#6B7280",
      onDarkAccent: "#E0BE7D",
      onDarkFlameInner: "#F8F7F4",
    },
  },
  emerald: {
    id: "emerald",
    numberLabel: "Classic",
    label: "Heritage Forest Emerald & Cream",
    subtitle: "Original Veritas house palette",
    description:
      "Deep forest emerald anchor panels set on warm heritage cream and brushed champagne gold.",
    swatches: {
      brand: "#0B2218",
      brandMid: "#1B4633",
      brandDeep: "#081A12",
      canvas: "#F6F1E8",
      card: "#FFFFFF",
      accent: "#C6A15B",
      accentOnDark: "#DFBD76",
      accentOnLight: "#78551F",
      muted: "#2D4A38",
    },
    logo: {
      onLightPrimary: "#0B2218",
      onLightPrimaryMid: "#1D4935",
      onLightSecondary: "#D0D8D3",
      onLightSecondaryEdge: "#96A89E",
      onLightAccent: "#C6A15B",
      onLightFlameInner: "#DFBD76",
      onDarkPrimary: "#F6F1E8",
      onDarkPrimaryMid: "#C5D4CC",
      onDarkSecondary: "#95ADA1",
      onDarkSecondaryEdge: "#678476",
      onDarkAccent: "#DFBD76",
      onDarkFlameInner: "#F6F1E8",
    },
  },
};

export interface VeritasCrestColors {
  primary: string;
  primaryMid: string;
  secondary: string;
  secondaryEdge: string;
  accent: string;
  flameInner: string;
}

export function getVeritasCrestColors(
  themeId: SiteThemeId,
  tone: "on-light" | "on-dark" = "on-light",
): VeritasCrestColors {
  const palette = SITE_THEME_PALETTES[themeId] ?? SITE_THEME_PALETTES["swiss-navy"];
  if (tone === "on-dark") {
    return {
      primary: palette.logo.onDarkPrimary,
      primaryMid: palette.logo.onDarkPrimaryMid,
      secondary: palette.logo.onDarkSecondary,
      secondaryEdge: palette.logo.onDarkSecondaryEdge,
      accent: palette.logo.onDarkAccent,
      flameInner: palette.logo.onDarkFlameInner,
    };
  }
  return {
    primary: palette.logo.onLightPrimary,
    primaryMid: palette.logo.onLightPrimaryMid,
    secondary: palette.logo.onLightSecondary,
    secondaryEdge: palette.logo.onLightSecondaryEdge,
    accent: palette.logo.onLightAccent,
    flameInner: palette.logo.onLightFlameInner,
  };
}

/**
 * Generates a standalone SVG string of the Veritas Wealth crest colored specifically
 * for a given theme (for favicons, browser tabs, static SVG icons, and social PNG rendering).
 */
export function buildVeritasCrestSvg(
  themeId: SiteThemeId,
  options: { tone?: "on-light" | "on-dark"; withBadge?: boolean; size?: number } = {},
): string {
  const tone = options.tone ?? (options.withBadge ? "on-dark" : "on-light");
  const colors = getVeritasCrestColors(themeId, tone);
  const palette = SITE_THEME_PALETTES[themeId] ?? SITE_THEME_PALETTES["swiss-navy"];
  const sizeAttr = options.size ? ` width="${options.size}" height="${options.size}"` : "";

  const badge = options.withBadge
    ? `<rect x="4" y="4" width="112" height="112" rx="22" fill="${palette.swatches.brand}"/><rect x="6.5" y="6.5" width="107" height="107" rx="19.5" fill="none" stroke="${colors.accent}" stroke-opacity="0.45" stroke-width="1.5"/>`
    : "";

  const transformOpen = options.withBadge ? `<g transform="translate(13, 12) scale(0.785)">` : "";
  const transformClose = options.withBadge ? `</g>` : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"${sizeAttr} fill="none">
  ${badge}${transformOpen}
  <!-- Left & Right Column Pedestals -->
  <g>
    <rect x="24" y="76" width="17" height="27" rx="1" fill="${colors.primary}" />
    <path d="M27.5 78 V101 M32.5 78 V101 M37.5 78 V101" stroke="${colors.accent}" stroke-width="1.6" stroke-linecap="round" />
    <rect x="20" y="103" width="25" height="4.5" rx="1.2" fill="${colors.primaryMid}" />
    <rect x="16.5" y="107.5" width="32" height="5" rx="1.5" fill="${colors.primary}" />
    <rect x="20" y="102.2" width="25" height="1.2" fill="${colors.accent}" />

    <rect x="69" y="76" width="17" height="27" rx="1" fill="${colors.primary}" />
    <path d="M72.5 78 V101 M77.5 78 V101 M82.5 78 V101" stroke="${colors.accent}" stroke-width="1.6" stroke-linecap="round" />
    <rect x="65" y="103" width="25" height="4.5" rx="1.2" fill="${colors.primaryMid}" />
    <rect x="61.5" y="107.5" width="32" height="5" rx="1.5" fill="${colors.primary}" />
    <rect x="65" y="102.2" width="25" height="1.2" fill="${colors.accent}" />
  </g>

  <!-- Central Torch Pedestal & Brazier -->
  <g>
    <path d="M49.5 38 H60.5 L59 54 H51 Z" fill="${colors.primary}" />
    <path d="M52.5 40 V52 M57.5 40 V52" stroke="${colors.accent}" stroke-width="1.2" stroke-linecap="round" opacity="0.85" />
    <path d="M44 31 H66 L63 36.2 H47 Z" fill="${colors.primary}" />
    <rect x="46.5" y="36.2" width="17" height="2.2" rx="1" fill="${colors.accent}" />
  </g>

  <!-- Flame & Radiant Sparks -->
  <g>
    <path d="M55 7.5 C58.5 13 62.5 17 62.5 22.2 C62.5 26.8 59.1 29.8 55 29.8 C50.9 29.8 47.5 26.8 47.5 22.2 C47.5 17 52.5 13.5 55 7.5 Z" fill="${colors.primary}" />
    <path d="M55 15.2 C57.2 18.8 58.6 21.3 58.6 23.8 C58.6 26.2 57 28 55 28 C53 28 51.4 26.2 51.4 23.8 C51.4 21.2 53.3 18.7 55 15.2 Z" fill="${colors.accent}" />
    <circle cx="54.2" cy="24.8" r="2.1" fill="${colors.flameInner}" />
    <path d="M35 20.5 L41.5 19 L43 21.5 L36.5 22.5 Z" fill="${colors.accent}" />
    <path d="M40.5 11.5 L45.5 14.8 L44 17 L39.2 13.2 Z" fill="${colors.accent}" />
    <path d="M75 20.5 L68.5 19 L67 21.5 L73.5 22.5 Z" fill="${colors.accent}" />
    <path d="M69.5 11.5 L64.5 14.8 L66 17 L70.8 13.2 Z" fill="${colors.accent}" />
  </g>

  <!-- Right Metallic Wing of W -->
  <g>
    <path d="M50 56 L66 86 C68.5 90.5 76.5 90.5 79.5 85.5 L100 41 L90.5 41 L74.2 76.5 C73 79 71 79 69.8 76.5 L57.5 53 Z" fill="${colors.secondary}" />
    <path d="M51.5 60.5 L66.5 87.2 C69.2 91.5 77 91.2 80.2 86 L99 44.5" stroke="${colors.accent}" stroke-width="2.1" stroke-linecap="round" />
    <path d="M90.5 41 L74.2 76.5 C73 79 71 79 69.8 76.5" stroke="${colors.secondaryEdge}" stroke-width="1.2" stroke-linecap="round" opacity="0.7" />
  </g>

  <!-- Left Primary V of W -->
  <g>
    <path d="M12.5 53 H31.5 L29.2 56.2 L34.2 71.5 C35 74 37.2 74 38.4 71.5 L48.5 51.5 L56.2 55.2 L42.8 83 C39.6 89.6 31.2 89.6 28 83 L17.5 60.5 L12.5 56 Z" fill="${colors.primary}" />
    <path d="M16.5 56.8 L27.8 81.8 C31.2 88.8 39.8 88.8 43.2 81.8 L56.8 55" stroke="${colors.accent}" stroke-width="2.1" stroke-linecap="round" />
  </g>

  <!-- Ascending Growth Arrow -->
  <g>
    <path d="M12 96.5 L49.5 48.8 C51.2 46.8 54 47 55.8 48.6 L62.4 54.4 C63.6 55.4 65.4 55.2 66.5 54 L92.5 27 L84.5 22 L106.5 14.5 L103 37 L96.2 31.2 L69.8 60.2 C66.6 63.6 61.4 64 57.8 60.8 L52.2 56 L13.8 97.8 C12.8 98.8 11.2 97.6 12 96.5 Z" fill="${colors.primaryMid}" />
    <path d="M12 96.5 L49.5 48.8 C51.2 46.8 54 47 55.8 48.6 L62.4 54.4 C63.6 55.4 65.4 55.2 66.5 54 L91 28.6" stroke="${colors.primary}" stroke-width="2.4" stroke-linecap="round" />
    <path d="M14 97.5 L52 57.5 L57.8 62.2 C61.5 65.2 67 64.8 70.4 61.2 L96.5 32.6 L102.8 37.6" stroke="${colors.accent}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M85.2 22 L106.5 14.5 L94.2 28 Z" fill="${colors.primary}" />
  </g>${transformClose}
</svg>`;
}

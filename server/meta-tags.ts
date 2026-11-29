import type { Request } from "express";
import { SITE_THEMES, type SiteThemeId } from "../shared/client-controls";
import { SITE_THEME_PALETTES } from "../shared/site-theme-palette";
import { getPlatformSettings } from "./admin-controls";
import { pool } from "./db";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeTheme(value?: string | null): SiteThemeId {
  if (value && (SITE_THEMES as readonly string[]).includes(value)) {
    return value as SiteThemeId;
  }
  return "swiss-navy";
}

export function resolveRequestOrigin(req: Request): string {
  const configured = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;

  const rawProto = (req.get("x-forwarded-proto") || req.protocol || "https")
    .split(",")[0]
    .trim();
  const proto = rawProto === "http" || rawProto === "https" ? rawProto : "https";
  const host = (req.get("x-forwarded-host") || req.get("host") || "")
    .split(",")[0]
    .trim();

  if (!host) return "";
  return `${proto}://${host}`;
}

export function resolvePageMetadata(pathname: string, portalName?: string | null) {
  const brand = (portalName || "").trim() || "Veritas Wealth";
  const normalizedPath = pathname.split("?")[0] || "/";

  if (normalizedPath === "/company" || normalizedPath.startsWith("/company/")) {
    return {
      siteName: brand,
      title: `About ${brand} — Global Private Banking Firm`,
      description: `Discover ${brand}’s regulated private banking divisions, institutional custody architecture, and global advisory desks.`,
      path: "/company",
    };
  }

  if (normalizedPath === "/auth" || normalizedPath.startsWith("/auth/")) {
    return {
      siteName: brand,
      title: `Client Portal Sign In & Onboarding — ${brand}`,
      description: `Access your ${brand} private banking portfolio or submit an institutional client onboarding application online.`,
      path: "/auth",
    };
  }

  return {
    siteName: brand,
    title: `${brand} — Private Banking & Global Custody`,
    description:
      "Private wealth management, multi-currency banking, and segregated global custody for individuals, families, and institutions.",
    path: normalizedPath === "/" ? "/" : normalizedPath,
  };
}

export async function injectDynamicBrandAndSeo(html: string, req: Request): Promise<string> {
  let themeId: SiteThemeId = "swiss-navy";
  let portalName = "Veritas Wealth";

  try {
    const settings = await getPlatformSettings(pool);
    themeId = normalizeTheme(settings?.siteTheme);
    if (settings?.portalName?.trim()) {
      portalName = settings.portalName.trim();
    }
  } catch {
    // Fall back to default theme cleanly if database is temporarily unavailable
  }

  const palette = SITE_THEME_PALETTES[themeId];
  const origin = resolveRequestOrigin(req);
  const meta = resolvePageMetadata(req.originalUrl || req.path || "/", portalName);
  const canonicalUrl = origin ? `${origin}${meta.path}` : meta.path;
  const ogImageUrl = origin
    ? `${origin}/og/veritas-share-${themeId}.png`
    : `/og/veritas-share-${themeId}.png`;
  const logo512Url = origin
    ? `${origin}/icons/veritas-512-${themeId}.png`
    : `/icons/veritas-512-${themeId}.png`;
  const iconSvgPath = `/icons/veritas-icon-${themeId}.svg`;
  const icon192Path = `/icons/veritas-192-${themeId}.png`;
  const appleTouchPath = `/icons/veritas-apple-${themeId}.png`;

  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "FinancialService",
    name: meta.siteName,
    description: meta.description,
    url: canonicalUrl,
    logo: logo512Url,
    image: ogImageUrl,
    areaServed: ["Zurich", "London", "Singapore", "New York"],
    serviceType: [
      "Private Banking",
      "Global Custody",
      "Multi-Currency Wealth Management",
      "Discretionary Portfolio Advisory",
    ],
  }).replace(/</g, "\\u003c");

  const metaTagsBlock = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${escapeHtml(meta.siteName)}" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:image" content="${escapeHtml(ogImageUrl)}" />`,
    ...(ogImageUrl.startsWith("https://")
      ? [`<meta property="og:image:secure_url" content="${escapeHtml(ogImageUrl)}" />`]
      : []),
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${escapeHtml(meta.siteName)} — Private Banking & Global Custody" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(meta.siteName)} — Private Banking & Global Custody" />`,
    `<link rel="icon" type="image/svg+xml" href="${escapeHtml(iconSvgPath)}" />`,
    `<link rel="alternate icon" type="image/png" sizes="192x192" href="${escapeHtml(icon192Path)}" />`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${escapeHtml(appleTouchPath)}" />`,
    `<meta name="theme-color" content="${escapeHtml(palette.swatches.brand)}" />`,
    `<script type="application/ld+json">${jsonLd}</script>`,
    `<script>window.__VERITAS_SERVER_SITE_THEME__=${JSON.stringify(themeId)};</script>`,
  ].join("\n    ");

  let output = html.replace(
    /<html\b([^>]*)>/i,
    `<html lang="en" data-site-theme="${themeId}">`,
  );

  if (output.includes("<!-- VERITAS_META_START -->") && output.includes("<!-- VERITAS_META_END -->")) {
    output = output.replace(
      /<!-- VERITAS_META_START -->[\s\S]*?<!-- VERITAS_META_END -->/,
      `<!-- VERITAS_META_START -->\n    ${metaTagsBlock}\n    <!-- VERITAS_META_END -->`,
    );
  }

  return output;
}

export async function buildDynamicWebManifest(req: Request) {
  let themeId: SiteThemeId = "swiss-navy";
  let portalName = "Veritas Wealth";
  try {
    const settings = await getPlatformSettings(pool);
    themeId = normalizeTheme(settings?.siteTheme);
    if (settings?.portalName?.trim()) {
      portalName = settings.portalName.trim();
    }
  } catch {
    // Fallback cleanly
  }

  const palette = SITE_THEME_PALETTES[themeId];
  return {
    id: "/",
    name: portalName,
    short_name: portalName,
    description:
      "Private wealth management, multi-currency banking, and segregated global custody for individuals, families, and institutions.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: palette.swatches.canvas,
    theme_color: palette.swatches.brand,
    icons: [
      {
        src: `/icons/veritas-192-${themeId}.png`,
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `/icons/veritas-512-${themeId}.png`,
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `/icons/veritas-icon-${themeId}.svg`,
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
}

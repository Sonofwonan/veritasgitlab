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

function isLocalHost(host: string): boolean {
  const bare = host.split(":")[0]?.toLowerCase() || "";
  return (
    bare === "localhost" ||
    bare === "127.0.0.1" ||
    bare === "::1" ||
    bare === "[::1]" ||
    bare === "0.0.0.0"
  );
}

export function resolveRequestOrigin(req: Request): string {
  const rawProto = (req.get("x-forwarded-proto") || req.protocol || "https")
    .split(",")[0]
    .trim();
  const proto = rawProto === "http" || rawProto === "https" ? rawProto : "https";
  const host = (req.get("x-forwarded-host") || req.get("host") || "")
    .split(",")[0]
    .trim();

  // Prefer the actual public request host so shared links on preview, Render, or custom domains
  // never emit og:image URLs pointing at an auth-gated dev origin.
  if (host && !isLocalHost(host)) {
    return `${proto}://${host}`;
  }

  const configured = (process.env.SITE_URL || process.env.APP_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (configured) return configured;

  if (!host) return "";
  return `${proto}://${host}`;
}

export function resolvePageMetadata(pathname: string, portalName?: string | null) {
  const brand = (portalName || "").trim() || "Veritas Wealth";
  const normalizedPath = pathname.split("?")[0] || "/";

  if (normalizedPath === "/company" || normalizedPath.startsWith("/company/")) {
    return {
      siteName: brand,
      title: `About ${brand} — Global Private Bank & Custody`,
      description: `Learn about ${brand}’s regulated private banking divisions, segregated custody architecture, and global desks in Zurich, London, Singapore, and New York.`,
      path: "/company",
    };
  }

  if (normalizedPath === "/auth" || normalizedPath.startsWith("/auth/")) {
    return {
      siteName: brand,
      title: `${brand} Portal — Private Banking Sign In & Onboarding`,
      description: `Sign in to your ${brand} private banking portal or apply for multi-currency brokerage, trust, and segregated custody accounts online.`,
      path: "/auth",
    };
  }

  if (normalizedPath === "/investments" || normalizedPath.startsWith("/investments/")) {
    return {
      siteName: brand,
      title: `Wealth & Custody — ${brand}`,
      description: `Live market intelligence, multi-currency holdings, and discretionary custody portfolios at ${brand}.`,
      path: "/investments",
    };
  }

  return {
    siteName: brand,
    title: `${brand} — Private Banking & Global Custody`,
    description: `${brand} is a global private bank offering multi-currency accounts, discretionary portfolio advisory, and segregated custody for families and institutions.`,
    path: normalizedPath === "/" ? "/" : normalizedPath,
  };
}

async function resolveBrandState() {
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

  return { themeId, portalName };
}

export async function injectDynamicBrandAndSeo(html: string, req: Request): Promise<string> {
  const { themeId, portalName } = await resolveBrandState();

  const palette = SITE_THEME_PALETTES[themeId];
  const origin = resolveRequestOrigin(req);
  const meta = resolvePageMetadata(req.originalUrl || req.path || "/", portalName);
  const canonicalUrl = origin ? `${origin}${meta.path}` : meta.path;
  const ogImageUrl = origin
    ? `${origin}/og/veritas-share-${themeId}.jpg`
    : `/og/veritas-share-${themeId}.jpg`;
  const logo512Url = origin
    ? `${origin}/icons/veritas-512-${themeId}.png`
    : `/icons/veritas-512-${themeId}.png`;
  const icon192Url = origin
    ? `${origin}/icons/veritas-192-${themeId}.png`
    : `/icons/veritas-192-${themeId}.png`;
  const icon32Url = origin
    ? `${origin}/icons/veritas-32.png`
    : `/icons/veritas-32.png`;
  const iconSvgUrl = origin
    ? `${origin}/icons/veritas-icon-${themeId}.svg`
    : `/icons/veritas-icon-${themeId}.svg`;
  const appleTouchUrl = origin
    ? `${origin}/icons/veritas-apple-${themeId}.png`
    : `/icons/veritas-apple-${themeId}.png`;
  const oembedUrl = origin
    ? `${origin}/api/oembed?url=${encodeURIComponent(canonicalUrl)}`
    : `/api/oembed?url=${encodeURIComponent(canonicalUrl)}`;

  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": ["FinancialService", "BankOrCreditUnion"],
    name: meta.siteName,
    description: meta.description,
    url: canonicalUrl,
    logo: {
      "@type": "ImageObject",
      url: logo512Url,
      width: 512,
      height: 512,
    },
    image: {
      "@type": "ImageObject",
      url: ogImageUrl,
      width: 1200,
      height: 630,
    },
    areaServed: ["Zurich", "London", "Singapore", "New York", "Toronto"],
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
    `<meta name="application-name" content="${escapeHtml(meta.siteName)}" />`,
    `<meta name="apple-mobile-web-app-title" content="${escapeHtml(meta.siteName)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    `<link rel="alternate" type="application/json+oembed" href="${escapeHtml(oembedUrl)}" title="${escapeHtml(meta.title)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${escapeHtml(meta.siteName)}" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:logo" content="${escapeHtml(logo512Url)}" />`,
    `<meta property="og:image" content="${escapeHtml(ogImageUrl)}" />`,
    ...(ogImageUrl.startsWith("https://")
      ? [`<meta property="og:image:secure_url" content="${escapeHtml(ogImageUrl)}" />`]
      : []),
    `<meta property="og:image:type" content="image/jpeg" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${escapeHtml(meta.siteName)} — Private Banking & Global Custody" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(meta.siteName)} — Private Banking & Global Custody" />`,
    `<link rel="icon" type="image/png" sizes="192x192" href="${escapeHtml(icon192Url)}" />`,
    `<link rel="icon" type="image/png" sizes="32x32" href="${escapeHtml(icon32Url)}" />`,
    `<link rel="icon" type="image/svg+xml" href="${escapeHtml(iconSvgUrl)}" />`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${escapeHtml(appleTouchUrl)}" />`,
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

export async function buildOEmbedPayload(req: Request) {
  const { themeId, portalName } = await resolveBrandState();
  const origin = resolveRequestOrigin(req);

  let targetPath = "/";
  const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl, origin || "https://veritaswealth.vercel.app");
      targetPath = parsed.pathname || "/";
    } catch {
      targetPath = "/";
    }
  }

  const meta = resolvePageMetadata(targetPath, portalName);
  const thumbnailUrl = origin
    ? `${origin}/og/veritas-share-${themeId}.jpg`
    : `/og/veritas-share-${themeId}.jpg`;
  const providerUrl = origin || "/";

  return {
    version: "1.0",
    type: "link",
    title: meta.title,
    description: meta.description,
    author_name: meta.siteName,
    provider_name: meta.siteName,
    provider_url: providerUrl,
    thumbnail_url: thumbnailUrl,
    thumbnail_width: 1200,
    thumbnail_height: 630,
  };
}

export async function buildDynamicWebManifest(req: Request) {
  const { themeId, portalName } = await resolveBrandState();

  const palette = SITE_THEME_PALETTES[themeId];
  return {
    id: "/",
    name: portalName,
    short_name: portalName,
    description:
      `${portalName} is a global private bank offering multi-currency accounts, discretionary portfolio advisory, and segregated custody for families and institutions.`,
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

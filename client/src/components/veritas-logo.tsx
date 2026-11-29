import type { HTMLAttributes } from "react";
import type { SiteThemeId } from "@shared/client-controls";
import { getVeritasCrestColors } from "@shared/site-theme-palette";

export interface VeritasLogoProps extends Omit<HTMLAttributes<SVGSVGElement>, "color"> {
  /**
   * "on-light": for light stone/cream/alabaster canvases (uses theme brand color as primary)
   * "on-dark": for dark brand panels, sidebars, drawers, and metallic cards (uses luminous cream/platinum + theme accent)
   * "auto": follows CSS theme variables including dark mode
   */
  tone?: "auto" | "on-light" | "on-dark";
  /**
   * Optional explicit theme ID (useful for theme preview cards in Admin Console).
   */
  themeOverride?: SiteThemeId;
  /**
   * Optional badge frame behind the crest using the active theme's brand color.
   */
  withBadge?: boolean;
  /**
   * Accessible label when decorative=false. Defaults to "Veritas Wealth".
   */
  label?: string;
  decorative?: boolean;
}

export function VeritasLogo({
  tone = "auto",
  themeOverride,
  withBadge = false,
  label = "Veritas Wealth",
  decorative = false,
  className,
  ...rest
}: VeritasLogoProps) {
  const effectiveTone = tone === "auto" ? "on-light" : tone;
  const colors = themeOverride
    ? getVeritasCrestColors(themeOverride, effectiveTone)
    : tone === "on-dark"
      ? {
          primary: "var(--site-logo-dark-primary, #F7F9FC)",
          primaryMid: "var(--site-logo-dark-primary-mid, #CBD5E1)",
          secondary: "var(--site-logo-dark-secondary, #94A3B8)",
          secondaryEdge: "var(--site-logo-dark-secondary-edge, #64748B)",
          accent: "var(--site-logo-dark-accent, var(--site-accent-on-dark, #D9B675))",
          flameInner: "var(--site-logo-dark-flame-inner, #F7F9FC)",
        }
      : tone === "on-light"
        ? {
            primary: "var(--site-logo-light-primary, var(--site-brand, #0A1D37))",
            primaryMid: "var(--site-logo-light-primary-mid, var(--site-brand-mid, #16325C))",
            secondary: "var(--site-logo-light-secondary, #CFD7E3)",
            secondaryEdge: "var(--site-logo-light-secondary-edge, #94A3B8)",
            accent: "var(--site-logo-light-accent, var(--site-accent, #B88E4A))",
            flameInner: "var(--site-logo-light-flame-inner, var(--site-accent-on-dark, #D9B675))",
          }
        : {
            primary: "var(--site-logo-primary, var(--site-brand, #0A1D37))",
            primaryMid: "var(--site-logo-primary-mid, var(--site-brand-mid, #16325C))",
            secondary: "var(--site-logo-secondary, #CFD7E3)",
            secondaryEdge: "var(--site-logo-secondary-edge, #94A3B8)",
            accent: "var(--site-logo-accent, var(--site-accent, #B88E4A))",
            flameInner: "var(--site-logo-flame-inner, var(--site-accent-on-dark, #D9B675))",
          };

  const badgeColors = themeOverride
    ? getVeritasCrestColors(themeOverride, "on-dark")
    : colors;

  const badgeFill = themeOverride
    ? effectiveTone === "on-dark"
      ? "transparent"
      : undefined
    : "var(--site-brand, #0A1D37)";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 120 120"
      fill="none"
      className={className}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? true : undefined}
      {...rest}
    >
      {withBadge && (
        <>
          <rect
            x="4"
            y="4"
            width="112"
            height="112"
            rx="22"
            fill={badgeFill || "var(--site-brand, #0A1D37)"}
          />
          <rect
            x="6.5"
            y="6.5"
            width="107"
            height="107"
            rx="19.5"
            stroke={badgeColors.accent}
            strokeOpacity="0.45"
            strokeWidth="1.5"
          />
        </>
      )}

      <g transform={withBadge ? "translate(13, 12) scale(0.785)" : undefined}>
        {/* Left & Right Column Pedestals */}
        <g>
          <rect x="24" y="76" width="17" height="27" rx="1" fill={colors.primary} />
          <path
            d="M27.5 78 V101 M32.5 78 V101 M37.5 78 V101"
            stroke={colors.accent}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <rect x="20" y="103" width="25" height="4.5" rx="1.2" fill={colors.primaryMid} />
          <rect x="16.5" y="107.5" width="32" height="5" rx="1.5" fill={colors.primary} />
          <rect x="20" y="102.2" width="25" height="1.2" fill={colors.accent} />

          <rect x="69" y="76" width="17" height="27" rx="1" fill={colors.primary} />
          <path
            d="M72.5 78 V101 M77.5 78 V101 M82.5 78 V101"
            stroke={colors.accent}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <rect x="65" y="103" width="25" height="4.5" rx="1.2" fill={colors.primaryMid} />
          <rect x="61.5" y="107.5" width="32" height="5" rx="1.5" fill={colors.primary} />
          <rect x="65" y="102.2" width="25" height="1.2" fill={colors.accent} />
        </g>

        {/* Central Torch Pedestal & Brazier */}
        <g>
          <path d="M49.5 38 H60.5 L59 54 H51 Z" fill={colors.primary} />
          <path
            d="M52.5 40 V52 M57.5 40 V52"
            stroke={colors.accent}
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.85"
          />
          <path d="M44 31 H66 L63 36.2 H47 Z" fill={colors.primary} />
          <rect x="46.5" y="36.2" width="17" height="2.2" rx="1" fill={colors.accent} />
        </g>

        {/* Flame & Radiant Sparks */}
        <g>
          <path
            d="M55 7.5 C58.5 13 62.5 17 62.5 22.2 C62.5 26.8 59.1 29.8 55 29.8 C50.9 29.8 47.5 26.8 47.5 22.2 C47.5 17 52.5 13.5 55 7.5 Z"
            fill={colors.primary}
          />
          <path
            d="M55 15.2 C57.2 18.8 58.6 21.3 58.6 23.8 C58.6 26.2 57 28 55 28 C53 28 51.4 26.2 51.4 23.8 C51.4 21.2 53.3 18.7 55 15.2 Z"
            fill={colors.accent}
          />
          <circle cx="54.2" cy="24.8" r="2.1" fill={colors.flameInner} />
          <path d="M35 20.5 L41.5 19 L43 21.5 L36.5 22.5 Z" fill={colors.accent} />
          <path d="M40.5 11.5 L45.5 14.8 L44 17 L39.2 13.2 Z" fill={colors.accent} />
          <path d="M75 20.5 L68.5 19 L67 21.5 L73.5 22.5 Z" fill={colors.accent} />
          <path d="M69.5 11.5 L64.5 14.8 L66 17 L70.8 13.2 Z" fill={colors.accent} />
        </g>

        {/* Right Metallic Wing of W */}
        <g>
          <path
            d="M50 56 L66 86 C68.5 90.5 76.5 90.5 79.5 85.5 L100 41 L90.5 41 L74.2 76.5 C73 79 71 79 69.8 76.5 L57.5 53 Z"
            fill={colors.secondary}
          />
          <path
            d="M51.5 60.5 L66.5 87.2 C69.2 91.5 77 91.2 80.2 86 L99 44.5"
            stroke={colors.accent}
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M90.5 41 L74.2 76.5 C73 79 71 79 69.8 76.5"
            stroke={colors.secondaryEdge}
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.7"
          />
        </g>

        {/* Left Primary V of W */}
        <g>
          <path
            d="M12.5 53 H31.5 L29.2 56.2 L34.2 71.5 C35 74 37.2 74 38.4 71.5 L48.5 51.5 L56.2 55.2 L42.8 83 C39.6 89.6 31.2 89.6 28 83 L17.5 60.5 L12.5 56 Z"
            fill={colors.primary}
          />
          <path
            d="M16.5 56.8 L27.8 81.8 C31.2 88.8 39.8 88.8 43.2 81.8 L56.8 55"
            stroke={colors.accent}
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </g>

        {/* Ascending Growth Arrow */}
        <g>
          <path
            d="M12 96.5 L49.5 48.8 C51.2 46.8 54 47 55.8 48.6 L62.4 54.4 C63.6 55.4 65.4 55.2 66.5 54 L92.5 27 L84.5 22 L106.5 14.5 L103 37 L96.2 31.2 L69.8 60.2 C66.6 63.6 61.4 64 57.8 60.8 L52.2 56 L13.8 97.8 C12.8 98.8 11.2 97.6 12 96.5 Z"
            fill={colors.primaryMid}
          />
          <path
            d="M12 96.5 L49.5 48.8 C51.2 46.8 54 47 55.8 48.6 L62.4 54.4 C63.6 55.4 65.4 55.2 66.5 54 L91 28.6"
            stroke={colors.primary}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M14 97.5 L52 57.5 L57.8 62.2 C61.5 65.2 67 64.8 70.4 61.2 L96.5 32.6 L102.8 37.6"
            stroke={colors.accent}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M85.2 22 L106.5 14.5 L94.2 28 Z" fill={colors.primary} />
        </g>
      </g>
    </svg>
  );
}

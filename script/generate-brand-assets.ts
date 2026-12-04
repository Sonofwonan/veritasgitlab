import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { SITE_THEMES, type SiteThemeId } from "../shared/client-controls";
import { buildVeritasCrestSvg, SITE_THEME_PALETTES } from "../shared/site-theme-palette";

const OUT_OG_DIR = path.resolve(import.meta.dirname, "..", "client", "public", "og");
const OUT_ICONS_DIR = path.resolve(import.meta.dirname, "..", "client", "public", "icons");

function buildShareCardHtml(themeId: SiteThemeId): string {
  const palette = SITE_THEME_PALETTES[themeId];
  const crestSvg = buildVeritasCrestSvg(themeId, { tone: "on-dark" }).replace(
    "<svg ",
    '<svg style="width: 148px; height: 148px; display: block;" ',
  );
  const badgeCrestSvg = buildVeritasCrestSvg(themeId, { tone: "on-light" }).replace(
    "<svg ",
    '<svg style="width: 34px; height: 34px; display: block;" ',
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 1200px;
      height: 630px;
      overflow: hidden;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: ${palette.swatches.brand};
      color: #ffffff;
      position: relative;
      display: flex;
      align-items: stretch;
    }
    .bg-gradient {
      position: absolute;
      inset: 0;
      background:
        radial-gradient(circle at 88% 18%, ${palette.swatches.accentOnDark}22 0%, transparent 48%),
        linear-gradient(145deg, ${palette.swatches.brandMid} 0%, ${palette.swatches.brand} 52%, ${palette.swatches.brandDeep} 100%);
    }
    .grid-lines {
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(to right, rgba(255,255,255,0.035) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(255,255,255,0.035) 1px, transparent 1px);
      background-size: 72px 72px;
      mask-image: radial-gradient(circle at 75% 40%, black 20%, transparent 80%);
    }
    .outer-frame {
      position: relative;
      z-index: 2;
      flex: 1;
      margin: 28px;
      border: 1px solid ${palette.swatches.accentOnDark}40;
      padding: 52px 60px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      background: linear-gradient(180deg, rgba(255,255,255,0.025) 0%, rgba(0,0,0,0.08) 100%);
    }
    .top-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .eyebrow {
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.24em;
      text-transform: uppercase;
      color: ${palette.swatches.accentOnDark};
    }
    .jurisdictions {
      font-size: 13px;
      font-weight: 500;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgba(255,255,255,0.68);
    }
    .main-row {
      display: flex;
      align-items: center;
      gap: 48px;
      margin: 10px 0;
    }
    .crest-box {
      width: 196px;
      height: 196px;
      flex-shrink: 0;
      border-radius: 24px;
      background: rgba(255, 255, 255, 0.05);
      border: 1.5px solid ${palette.swatches.accentOnDark}55;
      box-shadow: 0 24px 56px rgba(0,0,0,0.28), inset 0 1px 0 rgba(255,255,255,0.12);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .copy {
      flex: 1;
      min-width: 0;
    }
    .brand-title {
      font-size: 56px;
      font-weight: 600;
      letter-spacing: -0.03em;
      line-height: 1.05;
      color: #ffffff;
    }
    .accent-rule {
      width: 76px;
      height: 3px;
      background: ${palette.swatches.accentOnDark};
      margin: 20px 0 20px;
    }
    .about-text {
      font-size: 22px;
      font-weight: 400;
      line-height: 1.48;
      color: rgba(255,255,255,0.88);
      max-width: 760px;
    }
    .bottom-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-top: 24px;
      border-top: 1px solid rgba(255,255,255,0.14);
    }
    .pillars {
      display: flex;
      align-items: center;
      gap: 32px;
      font-size: 14px;
      font-weight: 500;
      color: rgba(255,255,255,0.78);
    }
    .pillar {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: ${palette.swatches.accentOnDark};
    }
    .pill-seal {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 8px 16px;
      border-radius: 6px;
      background: ${palette.swatches.canvas};
      color: ${palette.swatches.brand};
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.04em;
    }
  </style>
</head>
<body>
  <div class="bg-gradient"></div>
  <div class="grid-lines"></div>
  <div class="outer-frame">
    <div class="top-bar">
      <div class="eyebrow">Private Banking &amp; Global Custody</div>
      <div class="jurisdictions">Zurich &middot; London &middot; Singapore &middot; New York</div>
    </div>

    <div class="main-row">
      <div class="crest-box">${crestSvg}</div>
      <div class="copy">
        <div class="brand-title">Veritas Wealth</div>
        <div class="accent-rule"></div>
        <p class="about-text">
          Global private banking, segregated institutional custody, and multi-currency wealth management for individuals, families, and endowments.
        </p>
      </div>
    </div>

    <div class="bottom-bar">
      <div class="pillars">
        <span class="pillar"><span class="dot"></span>18 Settlement Currencies</span>
        <span class="pillar"><span class="dot"></span>Regulated Custody</span>
        <span class="pillar"><span class="dot"></span>Private Advisory</span>
      </div>
      <div class="pill-seal">
        ${badgeCrestSvg}
        <span>VERITAS WEALTH PORTAL</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildAppIconHtml(themeId: SiteThemeId, size: number): string {
  const svg = buildVeritasCrestSvg(themeId, { tone: "on-dark", withBadge: true, size });
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;width:${size}px;height:${size}px;overflow:hidden;background:transparent;">
  ${svg}
</body>
</html>`;
}

async function main() {
  fs.mkdirSync(OUT_OG_DIR, { recursive: true });
  fs.mkdirSync(OUT_ICONS_DIR, { recursive: true });

  const fallbackExecutable = "/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell";
  const executablePath = fs.existsSync(fallbackExecutable) ? fallbackExecutable : undefined;
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
    });

    for (const themeId of SITE_THEMES) {
      // 1. Static SVG favicon per theme
      const svgIcon = buildVeritasCrestSvg(themeId, { tone: "on-dark", withBadge: true });
      fs.writeFileSync(path.join(OUT_ICONS_DIR, `veritas-icon-${themeId}.svg`), svgIcon, "utf-8");

      // 2. High-res lightweight 1200x630 JPEG Social Share Card per theme (<150 KB for WhatsApp & Outlook)
      const oldPngPath = path.join(OUT_OG_DIR, `veritas-share-${themeId}.png`);
      if (fs.existsSync(oldPngPath)) {
        fs.unlinkSync(oldPngPath);
      }
      const page = await context.newPage();
      await page.setViewportSize({ width: 1200, height: 630 });
      await page.setContent(buildShareCardHtml(themeId), { waitUntil: "load" });
      await page.screenshot({
        path: path.join(OUT_OG_DIR, `veritas-share-${themeId}.jpg`),
        type: "jpeg",
        quality: 88,
      });

      // 3. Theme-matched PNG icons (180, 192, 512)
      for (const [label, size] of [
        [`veritas-apple-${themeId}.png`, 180],
        [`veritas-192-${themeId}.png`, 192],
        [`veritas-512-${themeId}.png`, 512],
      ] as const) {
        await page.setViewportSize({ width: size, height: size });
        await page.setContent(buildAppIconHtml(themeId, size), { waitUntil: "load" });
        await page.screenshot({
          path: path.join(OUT_ICONS_DIR, label),
          type: "png",
          omitBackground: true,
        });
      }

      await page.close();
      console.log(`Generated OG share card & icons for theme: ${themeId}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

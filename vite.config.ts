import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

function resolveBuildShareOrigin(): string {
  const explicit = (process.env.SITE_URL || process.env.VITE_SITE_URL || "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const vercelHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "").trim();
  if (vercelHost) {
    return vercelHost.startsWith("http") ? vercelHost.replace(/\/+$/, "") : `https://${vercelHost}`;
  }
  return "https://veritaswealth.vercel.app";
}

export default defineConfig({
  plugins: [
    react(),
    {
      name: "veritas-static-og-origin",
      apply: "build",
      transformIndexHtml(html) {
        const origin = resolveBuildShareOrigin();
        if (origin === "https://veritaswealth.vercel.app") return html;
        return html
          .replaceAll("https%3A%2F%2Fveritaswealth.vercel.app", encodeURIComponent(origin))
          .replaceAll("https://veritaswealth.vercel.app", origin);
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  root: path.resolve(import.meta.dirname, "client"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    hmr: process.env.DISABLE_HMR !== "true",
    watch: process.env.DISABLE_HMR === "true" ? null : {},
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});

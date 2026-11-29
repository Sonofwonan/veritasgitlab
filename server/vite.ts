import { type Express } from "express";
import { createServer as createViteServer, createLogger } from "vite";
import { type Server } from "http";
import viteConfig from "../vite.config";
import fs from "fs";
import path from "path";
import { randomBytes } from "node:crypto";
import { injectDynamicBrandAndSeo } from "./meta-tags";

const viteLogger = createLogger();

export async function setupVite(server: Server, app: Express) {
  const serverOptions = {
    middlewareMode: true,
    hmr: process.env.DISABLE_HMR === "true" ? false : { server, path: "/vite-hmr" },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...viteConfig,
    // Isolated browser servers must not invalidate the preview server's dependency cache.
    cacheDir: process.env.NODE_ENV === "test" && process.env.BALANCE_E2E_EVIDENCE
      ? path.join(process.env.BALANCE_E2E_EVIDENCE, "vite-cache")
      : viteConfig.cacheDir,
    configFile: false,
    customLogger: {
      ...viteLogger,
      error: (msg, options) => {
        viteLogger.error(msg, options);
        process.exit(1);
      },
    },
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);

  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        import.meta.dirname,
        "..",
        "client",
        "index.html",
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${randomBytes(6).toString("hex")}"`,
      );
      const transformed = await vite.transformIndexHtml(url, template);
      const page = await injectDynamicBrandAndSeo(transformed, req);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

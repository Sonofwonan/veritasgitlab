import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { injectDynamicBrandAndSeo } from "./meta-tags";

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  const indexPath = path.resolve(distPath, "index.html");
  const indexTemplate = fs.readFileSync(indexPath, "utf-8");

  app.use(express.static(distPath, { index: false }));

  // fall through to dynamically enriched index.html so shared links always get live theme & OG metadata
  app.use("*", async (req, res, next) => {
    try {
      const page = await injectDynamicBrandAndSeo(indexTemplate, req);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (err) {
      next(err);
    }
  });
}

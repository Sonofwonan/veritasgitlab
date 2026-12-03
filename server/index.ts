import express, { type Request, Response, NextFunction } from "express";
import cors from "cors";
import { verifyDatabaseConnection } from "./db";
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import { createServer } from "http";
import { isTrustedOrigin } from "./security/origins";
import { buildDynamicWebManifest, buildOEmbedPayload } from "./meta-tags";

const app = express();
const httpServer = createServer(app);

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

// Set trust proxy for cross-domain cookies
if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
  app.set("trust proxy", "loopback, linklocal, uniquelocal");
}

// Bounded evidence documents can exceed the standard API's 100 kB limit.
// Handle this route's parse errors without propagating them to the crash handler.
const historyJson = express.json({ limit: "1mb" });
app.use("/api/admin/history", (req, res, next) => {
  historyJson(req, res, error => {
    if (error) return res.status(error.status || 400).json({ message: "History evidence must be valid JSON and no larger than 1 MB." });
    next();
  });
});

const kycJson = express.json({ limit: "8mb" });
app.use(["/api/kyc", "/api/admin/kyc"], (req, res, next) => {
  kycJson(req, res, error => {
    if (error) return res.status(error.status || 400).json({ message: "KYC document payload must be valid JSON and no larger than 8 MB." });
    next();
  });
});

app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.urlencoded({ extended: false }));

// Configure CORS to allow the frontend (Vercel) to call the API and include cookies
const trustedCors = cors({ credentials: true, origin: true });
app.use((req, res, next) => {
  if (!isTrustedOrigin(req.get("origin"), req)) {
    return res.status(403).json({ message: "This address is not allowed to access the application." });
  }
  return trustedCors(req, res, next);
});

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  // Dedicated security responses can contain one-time enrollment material.
  if (path.startsWith("/api/security/") || path.startsWith("/api/admin/security/") || path === "/api/client/contact-details" || path === "/api/client/preferences") {
    res.setHeader("Cache-Control", "no-store");
    return next();
  }
  const redactResponseBody = /^\/api\/admin\/applications\/\d+\/approve$/.test(path)
    || path.startsWith("/api/admin/fees") || path.startsWith("/api/admin/history") || path.startsWith("/api/fees") || /^\/api\/accounts\/\d+\/fees$/.test(path)
    || path === "/api/accounts/snapshot" || path === "/api/login" || path === "/api/user";
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    if (!redactResponseBody) capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (capturedJsonResponse) {
        logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  await verifyDatabaseConnection();
  await registerRoutes(httpServer, app);

  app.get("/api/oembed", async (req, res, next) => {
    try {
      const payload = await buildOEmbedPayload(req);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=300");
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ message: "API endpoint not found." });
  });

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err?.status || err?.statusCode || 500;
    const isClientError = status >= 400 && status < 500;
    const message = isClientError
      ? err?.message || "Invalid request."
      : process.env.NODE_ENV === "production"
        ? "Internal Server Error"
        : err?.message || "Internal Server Error";

    if (!isClientError) {
      console.error("[express] Unhandled error:", err);
    }
    if (!res.headersSent) {
      res.status(status).json({ message });
    }
  });

  app.get(["/og/*", "/icons/*", "/robots.txt"], (_req, res, next) => {
    res.setHeader("Cache-Control", "public, max-age=3600");
    next();
  });

  app.get("/site.webmanifest", async (req, res, next) => {
    try {
      const manifest = await buildDynamicWebManifest(req);
      res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.json(manifest);
    } catch (err) {
      next(err);
    }
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port =
    process.env.PORT && process.env.PORT !== process.env.NGINX_PORT
      ? parseInt(process.env.PORT, 10)
      : parseInt(process.env.DEFAULT_APP_PORT || "3000", 10);
  httpServer.listen(
    {
      port,
      host: "0.0.0.0",
    },
    () => {
      log(`serving on port ${port}`);
    },
  );
})();

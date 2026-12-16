import type { Express, RequestHandler } from "express";
import type { Pool } from "pg";
import { z, ZodError } from "zod";
import { FeeError, FeeService } from "./service";
import { initializeFeeTables } from "./migration";
import { hasDatabaseConfig } from "../db";
import { getEffectiveClientControls } from "../admin-controls";

const positiveId = z.coerce.number().int().positive();
const confirmedAction = z.object({ confirmed: z.literal(true), reason: z.string().trim().min(3).max(1000) }).strict();

let registeredFeePool: Pool | null = null;
let registeredFeeService: FeeService | null = null;

export async function enrollAccountMaintenanceIfConfigured(accountId: number) {
  if (!hasDatabaseConfig || !registeredFeePool || !registeredFeeService) return null;
  try {
    return await registeredFeeService.enrollNewAccountIfConfigured(accountId);
  } catch (error) {
    console.error("[fees] Auto-enrollment failed for account", accountId, error instanceof Error ? error.message : "Unknown error");
    return null;
  }
}

export async function registerFeeRoutes(
  app: Express,
  pool: Pool,
  requireAdmin: RequestHandler,
  requireAccountRead: RequestHandler,
  options?: { enableAutoEnforcement?: boolean; enableScheduler?: boolean },
) {
  if (hasDatabaseConfig || options === undefined) {
    await initializeFeeTables(pool);
  }
  const service = new FeeService(pool);
  registeredFeePool = pool;
  registeredFeeService = service;

  const endpoint = (work: (req: any) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await work(req)); }
    catch (error) {
      if (error instanceof ZodError) return void res.status(400).json({ message: error.issues.map(i => i.message).join("; ") });
      if (error instanceof FeeError) return void res.status(error.status).json({ message: error.message });
      console.error("[fees] Operation failed", error instanceof Error ? error.message : "Unknown error");
      res.status(500).json({ message: "The fee operation failed. No partial charge was applied." });
    }
  };
  // Preserve existing admin authentication but never accept its legacy fallback for billing.
  const feeAdmin: RequestHandler = (req, res, next) => {
    requireAdmin(req, res, () => {
      if (!process.env.ADMIN_PASSWORD && !req.adminStaff) {
        return void res.status(503).json({ message: "Billing administrator authentication is not configured" });
      }
      next();
    });
  };
  const feeClient: RequestHandler = (req, res, next) => {
    if (!req.isAuthenticated()) return void res.status(401).json({ message: "Sign in to review your service fees" });
    const lastActivity = (req.session as any)?.lastActivity;
    if (lastActivity && Date.now() - lastActivity > 25 * 60 * 1000) {
      req.session.destroy(() => {});
      return void res.status(401).json({ message: "Session expired due to inactivity" });
    }
    if (req.method !== "GET" && !req.is("application/json")) return void res.status(415).json({ message: "JSON is required for fee authorization" });
    next();
  };
  app.get("/api/admin/fees", feeAdmin, endpoint(() => service.overview()));
  app.get("/api/admin/fees/preview", feeAdmin, endpoint(() => service.preview()));
  app.post("/api/admin/fees/schedules", feeAdmin, endpoint(req => service.createSchedule(req.body)));
  app.patch("/api/admin/fees/schedules/:id", feeAdmin, endpoint(req => service.updateSchedule(positiveId.parse(req.params.id), req.body)));
  app.post("/api/admin/fees/offers", feeAdmin, endpoint(req => service.offer(req.body)));
  app.post("/api/admin/fees/structure-rules", feeAdmin, endpoint(req => service.createStructureRule(req.body)));
  app.patch("/api/admin/fees/structure-rules/:id", feeAdmin, endpoint(req => service.updateStructureRule(positiveId.parse(req.params.id), req.body)));
  app.delete("/api/admin/fees/structure-rules/:id", feeAdmin, endpoint(req => service.deleteStructureRule(positiveId.parse(req.params.id))));
  app.post("/api/admin/fees/structure-rules/:id/apply", feeAdmin, endpoint(req => service.applyStructureRule("admin", positiveId.parse(req.params.id), req.body)));
  app.post("/api/admin/fees/structure-rules/apply-all", feeAdmin, endpoint(req => service.applyStructureRule("admin", undefined, req.body)));
  app.post("/api/admin/fees/management/templates", feeAdmin, endpoint(req => service.createManagementTemplate(req.body)));
  app.patch("/api/admin/fees/management/templates/:id", feeAdmin, endpoint(req => service.updateManagementTemplate(positiveId.parse(req.params.id), req.body)));
  app.delete("/api/admin/fees/management/templates/:id", feeAdmin, endpoint(req => service.deleteManagementTemplate(positiveId.parse(req.params.id))));
  app.post("/api/admin/fees/management/offers", feeAdmin, endpoint(req => service.offerManagement(req.body)));
  app.patch("/api/admin/fees/management/:id", feeAdmin, endpoint(req => service.updateManagementContract(positiveId.parse(req.params.id), req.body)));
  app.post("/api/admin/fees/management/:id/valuations", feeAdmin, endpoint(req =>
    service.recordValuation(positiveId.parse(req.params.id), req.body)));
  app.post("/api/admin/fees/management/:id/state", feeAdmin, endpoint(req => {
    const { state } = z.object({ state: z.enum(["active", "paused", "ended"]) }).strict().parse(req.body);
    return service.managementState(positiveId.parse(req.params.id), state);
  }));
  app.post("/api/admin/fees/custom-charge", feeAdmin, endpoint(req => service.assessCustomFee("admin", req.body)));
  app.post("/api/admin/fees/settings", feeAdmin, endpoint(req => service.settingsUpdate(req.body)));
  app.post("/api/admin/fees/enforce-all", feeAdmin, endpoint(req => service.enforceAccounts("admin", req.body)));
  app.post("/api/admin/fees/accounts/:id/control", feeAdmin, endpoint(req =>
    service.controlAccountMaintenance(positiveId.parse(req.params.id), req.body)));
  app.post("/api/admin/fees/run", feeAdmin, endpoint(req => {
    const { previewToken } = z.object({ confirmed: z.literal(true), previewToken: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
    return service.run("admin", previewToken);
  }));
  app.post("/api/admin/fees/enrollments/:id/state", feeAdmin, endpoint(req => {
    const { state } = z.object({ state: z.enum(["active", "paused", "ended"]) }).strict().parse(req.body);
    return service.changeState(positiveId.parse(req.params.id), state);
  }));
  for (const action of ["retry", "waive", "refund"] as const) {
    app.post(`/api/admin/fees/assessments/:id/${action}`, feeAdmin, endpoint(req => {
      const { reason } = confirmedAction.parse(req.body);
      return service.assessmentAction(positiveId.parse(req.params.id), action, reason);
    }));
  }
  const requireFeeStatementsAccess = async (userId: number) => {
    const controls = await getEffectiveClientControls(pool, userId);
    if (!controls.effective.canViewFeeStatements) {
      throw new FeeError("Fee statements and service agreements are disabled for your profile.", 403);
    }
  };
  app.get("/api/fees/summary", feeClient, endpoint(req => service.clientSummary(req.user.id)));
  app.get("/api/accounts/snapshot", feeClient, requireAccountRead, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  }, endpoint(req => service.clientAccountSnapshot(req.user.id)));
  app.get("/api/accounts/:id/fees", feeClient, endpoint(async (req) => {
    await requireFeeStatementsAccess(req.user.id);
    return service.clientView(req.user.id, positiveId.parse(req.params.id));
  }));
  app.post("/api/fees/enrollments/:id/accept", feeClient, endpoint(async (req) => {
    await requireFeeStatementsAccess(req.user.id);
    return service.accept(req.user.id, positiveId.parse(req.params.id), req.body);
  }));
  app.post("/api/fees/enrollments/:id/end", feeClient, endpoint(async (req) => {
    await requireFeeStatementsAccess(req.user.id);
    return service.changeState(positiveId.parse(req.params.id), "ended", req.user.id);
  }));
  app.post("/api/fees/management/:id/accept", feeClient, endpoint(async (req) => {
    await requireFeeStatementsAccess(req.user.id);
    return service.acceptManagement(req.user.id, positiveId.parse(req.params.id), req.body);
  }));
  app.post("/api/fees/management/:id/end", feeClient, endpoint(async (req) => {
    await requireFeeStatementsAccess(req.user.id);
    return service.managementState(positiveId.parse(req.params.id), "ended", req.user.id);
  }));
  app.post("/api/fees/pay", feeClient, endpoint(async (req) => {
    await requireFeeStatementsAccess(req.user.id);
    const { accountId, assessmentId } = z.object({
      accountId: positiveId,
      assessmentId: positiveId.optional(),
    }).strict().parse(req.body);
    return service.payUnpaidFees(req.user.id, accountId, assessmentId);
  }));

  if (options?.enableAutoEnforcement && hasDatabaseConfig) {
    try {
      await service.initializeMandatoryMaintenanceOnBoot();
    } catch (error) {
      console.error("[fees] Startup maintenance enforcement failed", error instanceof Error ? error.message : "Unknown error");
    }
  }

  const runScheduler = options?.enableScheduler ?? process.env.NODE_ENV === "production";
  if (runScheduler && process.env.DISABLE_FEE_SCHEDULER !== "true") {
    let running = false;
    const timer = setInterval(async () => {
      if (running || !hasDatabaseConfig) return;
      running = true;
      try {
        const { rows: [settings] } = await pool.query("SELECT enabled, enforce_all_accounts FROM fee_settings WHERE id=1");
        if (settings?.enabled) {
          if (settings.enforce_all_accounts) {
            await service.enforceAccounts("scheduler", {
              backfillFromOpening: false,
              upgradeExistingCashOnly: false,
              includePausedOrEnded: false,
              runImmediately: false,
              confirmed: true,
            });
          }
          await service.run("scheduler");
        }
      } catch (error) { console.error("[fees] Scheduled processing failed", error instanceof Error ? error.message : "Unknown error"); }
      finally { running = false; }
    }, 60_000);
    timer.unref();
  }
}

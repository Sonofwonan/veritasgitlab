import type { Pool, PoolClient } from "pg";
import { createHash } from "node:crypto";
import {
  BILLING_TIME_ZONE, DEFAULT_FEE_COMPONENTS, DEFAULT_FEE_TERMS, OVERDRAFT_FEE_TERMS,
  billingToday, centsToMoney, feeAcceptanceInput, feeOfferInput, feeScheduleInput,
  feeScheduleUpdateInput, feeSettingsUpdateInput, enforceAccountsInput, accountMaintenanceControlInput,
  availableCashCents, firstPeriodOnOrAfter, moneyToCents, periodDate, scheduledPeriodDate, validateBillingDate,
  annualDate, managementDueDate, managementFee, managementOfferInput, managementContractUpdateInput,
  managementTemplateInput, feeStructureRuleInput, customFeeChargeInput, managementValuationInput,
  type BillingFrequency, type ClientFees, type ClientFeeSummary, type ClientAccountSnapshot,
  type ContractPricingInteraction, type ContractPricingModel, type EnforceAccountsResult,
  type FeeAssessment, type FeeEnrollment, type FeeOverview, type FeePreview, type FeeSettings,
  type FeeStructureRule, type ManagementContract, type ManagementContractTemplate,
} from "../../shared/fees";

export class FeeError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const camel = (row: Record<string, any>) => Object.fromEntries(
  Object.entries(row).map(([key, value]) => [
    key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
    value instanceof Date ? value.toISOString() : value,
  ]),
);
type EnrollmentRow = {
  id: number; account_id: number; user_id: number; schedule_id: number; state: string;
  first_charge_date: string; next_period: number; accepted_at: Date | null;
};
type ContractRow = EnrollmentRow & {
  opening_date: string;
  annual_minimum: string;
  annual_rate_percent: string;
  terms?: string;
  contract_type?: string;
  pricing_model?: ContractPricingModel;
  billing_frequency?: "monthly" | "quarterly" | "annual";
  funding?: "cash_only" | "fee_overdraft";
  pricing_interaction?: ContractPricingInteraction;
  currency?: string;
  template_id?: number | null;
};
type FeeSettingsRow = {
  enabled: boolean;
  time_zone: string;
  enforce_all_accounts: boolean;
  allow_overdraft: boolean;
  auto_enroll_new_accounts: boolean;
  charge_on_opening_day: boolean;
  default_schedule_id: number | null;
  default_wire_fee: string | null;
  default_setup_fee: string | null;
};
type StructureRuleRow = {
  id: number;
  rule_name: string;
  account_type: string;
  ownership_structure: string;
  schedule_id: number | null;
  management_template_id: number | null;
  funding_override: "inherit" | "cash_only" | "fee_overdraft";
  exempt_by_default: boolean;
  auto_offer_management: boolean;
  waive_balance_threshold: string | null;
  grace_period_cycles: number;
  wire_fee_amount: string | null;
  setup_fee_amount: string | null;
  priority: number;
  is_active: boolean;
};

// Preserve fractional-cent ledger precision when reporting current debt.
function exactAdd(a: string, b: string): string {
  if (![a, b].every(v => /^-?\d+(\.\d+)?$/.test(v))) throw new FeeError("Cash ledger balance is not a finite decimal", 409);
  const scale = Math.max(2, ...[a, b].map(v => v.split(".")[1]?.length || 0));
  const units = (v: string) => {
    const [whole, fraction = ""] = v.replace(/^-/, "").split(".");
    return (v.startsWith("-") ? -1n : 1n) * BigInt(whole + fraction.padEnd(scale, "0"));
  };
  const n = units(a) + units(b), abs = (n < 0n ? -n : n).toString().padStart(scale + 1, "0");
  return `${n < 0n ? "-" : ""}${abs.slice(0, -scale)}.${abs.slice(-scale)}`;
}

export class FeeService {
  constructor(private pool: Pool, private now: () => Date = () => new Date()) {}
  private today() { return billingToday(this.now()); }
  private async atomic<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Shared by settings, enrollment changes, jobs, retries, waivers and refunds across instances.
      await client.query("SELECT pg_advisory_xact_lock(7429, 1)");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK"); throw error;
    } finally { client.release(); }
  }
  private async audit(c: PoolClient, actor: string, action: string, detail: unknown, enrollmentId?: number, assessmentId?: number, contractId?: number) {
    await c.query(`INSERT INTO fee_audit(actor,action,detail,enrollment_id,assessment_id,contract_id) VALUES($1,$2,$3::jsonb,$4,$5,$6)`,
      [actor, action, JSON.stringify(detail), enrollmentId ?? null, assessmentId ?? null, contractId ?? null]);
  }
  private async enrollment(c: PoolClient, id: number, userId?: number): Promise<EnrollmentRow> {
    const { rows: [row] } = await c.query("SELECT * FROM fee_enrollments WHERE id=$1 FOR UPDATE", [id]);
    if (!row || (userId !== undefined && row.user_id !== userId)) throw new FeeError("Enrollment not found", 404);
    return row;
  }
  private async enabled(c: PoolClient) {
    const { rows: [s] } = await c.query("SELECT enabled FROM fee_settings WHERE id=1");
    if (!s?.enabled) throw new FeeError("Fee processing is disabled");
  }
  private async readSettings(source: Pool | PoolClient = this.pool): Promise<FeeSettingsRow> {
    const { rows: [s] } = await source.query(
      `SELECT enabled, time_zone, enforce_all_accounts, allow_overdraft,
              auto_enroll_new_accounts, charge_on_opening_day, default_schedule_id,
              default_wire_fee::text AS default_wire_fee,
              default_setup_fee::text AS default_setup_fee
       FROM fee_settings WHERE id=1`,
    );
    return s || {
      enabled: false,
      time_zone: BILLING_TIME_ZONE,
      enforce_all_accounts: true,
      allow_overdraft: true,
      auto_enroll_new_accounts: true,
      charge_on_opening_day: true,
      default_schedule_id: null,
      default_wire_fee: null,
      default_setup_fee: null,
    };
  }
  private async enrollments(userId?: number, accountId?: number): Promise<FeeEnrollment[]> {
    const { rows } = await this.pool.query(`SELECT e.*, row_to_json(s.*)::jsonb || jsonb_build_object('total',s.total::text) AS schedule, COALESCE(a.display_name,a.account_type) AS account_name,
      u.name AS user_name FROM fee_enrollments e JOIN fee_schedules s ON s.id=e.schedule_id
      JOIN accounts a ON a.id=e.account_id JOIN users u ON u.id=e.user_id
      WHERE ($1::integer IS NULL OR e.user_id=$1) AND ($2::integer IS NULL OR e.account_id=$2)
      ORDER BY e.id DESC`, [userId ?? null, accountId ?? null]);
    return rows.map(row => {
      const freq = row.schedule?.billing_frequency as BillingFrequency | undefined;
      const doneOneTime = freq === "one_time" && Number(row.next_period) > 0;
      return {
        ...camel(row),
        schedule: camel(row.schedule),
        nextChargeDate: row.state === "active" && !doneOneTime
          ? scheduledPeriodDate(row.first_charge_date, row.next_period, freq)
          : null,
      } as FeeEnrollment;
    });
  }
  private async contracts(userId?: number, accountId?: number): Promise<ManagementContract[]> {
    const { rows } = await this.pool.query(`SELECT m.*,COALESCE(a.display_name,a.account_type) AS account_name,u.name AS user_name
      FROM management_contracts m JOIN accounts a ON a.id=m.account_id JOIN users u ON u.id=m.user_id
      WHERE ($1::integer IS NULL OR m.user_id=$1) AND ($2::integer IS NULL OR m.account_id=$2) ORDER BY m.id DESC`,
    [userId ?? null, accountId ?? null]);
    return rows.map(row => ({
      ...camel(row),
      nextChargeDate: row.state === "active"
        ? managementDueDate(row.opening_date, row.next_period, row.billing_frequency)
        : null,
    })) as ManagementContract[];
  }
  async overview(): Promise<FeeOverview> {
    const [settings, schedules, enrollments, assessments, audit, accounts, contracts, valuations, structureRules, managementTemplates] = await Promise.all([
      this.readSettings(),
      this.pool.query("SELECT * FROM fee_schedules ORDER BY version DESC"),
      this.enrollments(),
      this.pool.query("SELECT * FROM fee_assessments ORDER BY id DESC LIMIT 500"),
      this.pool.query("SELECT * FROM fee_audit ORDER BY id DESC LIMIT 100"),
      this.pool.query(`
        SELECT a.*, u.name AS user_name,
          e.id AS enrollment_id,
          e.state AS enrollment_state,
          e.schedule_id AS enrollment_schedule_id,
          e.first_charge_date,
          e.next_period,
          s.funding AS enrollment_funding,
          s.name AS enrollment_schedule_name,
          s.billing_frequency AS enrollment_frequency,
          s.total::text AS enrollment_total
        FROM accounts a
        JOIN users u ON u.id=a.user_id
        LEFT JOIN LATERAL (
          SELECT fe.*
          FROM fee_enrollments fe
          WHERE fe.account_id=a.id
          ORDER BY (fe.state <> 'ended') DESC, fe.id DESC
          LIMIT 1
        ) e ON TRUE
        LEFT JOIN fee_schedules s ON s.id=e.schedule_id
        ORDER BY a.id
      `),
      this.contracts(),
      this.pool.query("SELECT * FROM management_valuations ORDER BY id DESC"),
      this.pool.query("SELECT * FROM fee_structure_rules ORDER BY priority DESC, id DESC"),
      this.pool.query("SELECT * FROM management_contract_templates ORDER BY id DESC"),
    ]);
    return {
      settings: camel(settings) as unknown as FeeSettings,
      schedules: schedules.rows.map(camel),
      enrollments,
      assessments: assessments.rows.map(camel),
      audit: audit.rows.map(camel),
      accounts: accounts.rows.map(row => {
        const mapped = camel(row) as any;
        const doneOneTime = row.enrollment_frequency === "one_time" && Number(row.next_period ?? 0) > 0;
        mapped.nextChargeDate = row.enrollment_state === "active" && row.first_charge_date && !doneOneTime
          ? scheduledPeriodDate(row.first_charge_date, row.next_period ?? 0, row.enrollment_frequency)
          : null;
        return mapped;
      }),
      contracts,
      valuations: valuations.rows.map(camel),
      structureRules: structureRules.rows.map(camel) as FeeStructureRule[],
      managementTemplates: managementTemplates.rows.map(camel) as ManagementContractTemplate[],
    } as FeeOverview;
  }
  async clientView(userId: number, accountId: number): Promise<ClientFees> {
    const { rows } = await this.pool.query("SELECT id,balance FROM accounts WHERE id=$1 AND user_id=$2", [accountId, userId]);
    if (!rows.length) throw new FeeError("Account not found", 404);
    const [enrollments, assessments, settings, contracts, valuations] = await Promise.all([
      this.enrollments(userId, accountId),
      this.pool.query(`SELECT f.* FROM fee_assessments f JOIN accounts a ON a.id=f.account_id
        WHERE a.user_id=$1 AND a.id=$2 ORDER BY f.due_date DESC,f.id DESC`, [userId, accountId]),
      this.readSettings(),
      this.contracts(userId, accountId),
      this.pool.query(`SELECT v.* FROM management_valuations v JOIN management_contracts m ON m.id=v.contract_id
        WHERE m.user_id=$1 AND m.account_id=$2 ORDER BY v.id DESC`, [userId, accountId]),
    ]);
    return { enrollments, assessments: assessments.rows.map(camel), settings: camel(settings) as unknown as FeeSettings, contracts,
      valuations: valuations.rows.map(camel), balance: rows[0].balance } as ClientFees;
  }
  async clientAccountSnapshot(userId: number): Promise<ClientAccountSnapshot> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { rows } = await client.query("SELECT * FROM accounts WHERE user_id=$1 ORDER BY id", [userId]);
      const feeSummary = await this.clientSummary(userId, client);
      await client.query("COMMIT");
      return { accounts: rows.map(camel) as ClientAccountSnapshot["accounts"], feeSummary };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async clientSummary(userId: number, reader: Pick<PoolClient, "query"> = this.pool): Promise<ClientFeeSummary> {
    const { rows } = await reader.query(`SELECT a.id AS account_id,
      COALESCE(NULLIF(a.display_name,''),a.account_type) AS account_name,
      COALESCE(SUM(f.total) FILTER (WHERE f.status='unpaid'),0)::text AS unpaid_total,
      COUNT(f.id) FILTER (WHERE f.status='unpaid')::integer AS unpaid_count,
      GREATEST(-a.balance,0)::text AS overdraft
      FROM accounts a LEFT JOIN fee_assessments f ON f.account_id=a.id
      WHERE a.user_id=$1 GROUP BY a.id ORDER BY a.id`, [userId]);
    const accounts = rows.map(row => ({
      accountId: row.account_id, accountName: row.account_name, unpaidTotal: centsToMoney(moneyToCents(row.unpaid_total)), unpaidCount: row.unpaid_count,
      overdraft: row.overdraft,
      amountOwed: exactAdd(row.overdraft, row.unpaid_total),
    }));
    return {
      accounts,
      totalUnpaid: centsToMoney(accounts.reduce((sum, account) => sum + moneyToCents(account.unpaidTotal), 0n)),
      totalOverdraft: accounts.reduce((sum, account) => exactAdd(sum, account.overdraft), "0.00"),
      totalOwed: accounts.reduce((sum, account) => exactAdd(sum, account.amountOwed), "0.00"),
    };
  }
  async createSchedule(input: unknown) {
    const data = feeScheduleInput.parse(input);
    if (data.funding === "fee_overdraft" && (!/authoriz(?:e|ation)[^.]*overdraft/i.test(data.terms) ||
      /\bno\b[^.]*\boverdraft\b/i.test(data.terms))) throw new FeeError("Overdraft terms must explicitly authorize overdrafts and must not retain cash-only/no-overdraft language");
    const total = data.components.reduce((sum, item) => sum + moneyToCents(item.amount), 0n);
    if (total <= 0n || data.components.some(item => moneyToCents(item.amount) < 0n)) throw new FeeError("Schedule total must be positive and line items cannot be negative");
    if (data.components.length === 3 && data.components.some(item => moneyToCents(item.amount) === 0n) && total <= 0n) {
      throw new FeeError("All service fees must be positive");
    }
    const components = data.components.map(item => ({ ...item, amount: centsToMoney(moneyToCents(item.amount)) }));
    return this.atomic(async c => {
      const { rows: [row] } = await c.query(`INSERT INTO fee_schedules(name,version,currency,components,total,terms,funding,fee_category,billing_frequency,waive_if_balance_above,grace_period_cycles)
        SELECT $1,COALESCE(MAX(version),0)+1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10 FROM fee_schedules RETURNING *`,
      [
        data.name,
        data.currency,
        JSON.stringify(components),
        centsToMoney(total),
        data.terms,
        data.funding,
        data.feeCategory,
        data.billingFrequency,
        data.waiveIfBalanceAbove ?? null,
        data.gracePeriodCycles ?? 0,
      ]);
      await this.audit(c, "admin", "schedule_created", {
        scheduleId: row.id, version: row.version, total: row.total, currency: row.currency,
        feeCategory: row.fee_category, billingFrequency: row.billing_frequency,
      });
      return camel(row);
    });
  }
  async updateSchedule(id: number, input: unknown) {
    const data = feeScheduleUpdateInput.parse(input);
    return this.atomic(async c => {
      const { rows: [existing] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1 FOR UPDATE", [id]);
      if (!existing) throw new FeeError("Fee schedule not found", 404);
      const nextFunding = data.funding ?? existing.funding;
      const nextTerms = data.terms ?? existing.terms;
      if (nextFunding === "fee_overdraft" && (!/authoriz(?:e|ation)[^.]*overdraft/i.test(nextTerms) ||
        /\bno\b[^.]*\boverdraft\b/i.test(nextTerms))) {
        throw new FeeError("Overdraft terms must explicitly authorize overdrafts and must not retain cash-only/no-overdraft language");
      }
      const nextComponentsRaw = data.components ?? existing.components;
      const totalCents = nextComponentsRaw.reduce((sum: bigint, item: any) => sum + moneyToCents(String(item.amount)), 0n);
      if (totalCents <= 0n) throw new FeeError("Schedule total must be positive");
      const nextComponents = nextComponentsRaw.map((item: any) => ({ ...item, amount: centsToMoney(moneyToCents(String(item.amount))) }));
      const nextTotal = centsToMoney(totalCents);

      await c.query("SET LOCAL veritas.admin_schedule_edit = 'on'");
      const { rows: [updated] } = await c.query(
        `UPDATE fee_schedules
         SET name=$2, currency=$3, components=$4::jsonb, total=$5, terms=$6, funding=$7,
             fee_category=$8, billing_frequency=$9, waive_if_balance_above=$10, grace_period_cycles=$11
         WHERE id=$1 RETURNING *`,
        [
          id,
          data.name ?? existing.name,
          data.currency ?? existing.currency,
          JSON.stringify(nextComponents),
          nextTotal,
          nextTerms,
          nextFunding,
          data.feeCategory ?? existing.fee_category,
          data.billingFrequency ?? existing.billing_frequency,
          data.waiveIfBalanceAbove !== undefined ? data.waiveIfBalanceAbove : existing.waive_if_balance_above,
          data.gracePeriodCycles ?? existing.grace_period_cycles ?? 0,
        ],
      );
      await this.audit(c, "admin", "schedule_updated", {
        scheduleId: id,
        previousTotal: existing.total,
        newTotal: nextTotal,
        currency: updated.currency,
        billingFrequency: updated.billing_frequency,
        applyToExistingEnrollments: data.applyToExistingEnrollments,
        reason: data.reason,
      });
      if (data.applyToExistingEnrollments && nextFunding === "fee_overdraft") {
        const { rows: enrollments } = await c.query(
          "SELECT * FROM fee_enrollments WHERE schedule_id=$1 AND state='active'",
          [id],
        );
        for (const e of enrollments) {
          const { rows: unpaid } = await c.query(
            `UPDATE fee_assessments SET funding='fee_overdraft'
             WHERE enrollment_id=$1 AND kind='monthly' AND status='unpaid' RETURNING *`,
            [e.id],
          );
          for (const a of unpaid) {
            await this.settle(c, e, a, "admin");
          }
        }
      }
      return camel(updated);
    });
  }

  async offer(input: unknown) {
    const data = feeOfferInput.parse(input);
    if (!validateBillingDate(data.firstChargeDate) || data.firstChargeDate <= this.today()) throw new FeeError("First charge date must be a future Toronto calendar date");
    return this.atomic(async c => {
      const { rows: [account] } = await c.query("SELECT * FROM accounts WHERE id=$1 FOR UPDATE", [data.accountId]);
      if (!account) throw new FeeError("Account not found", 404);
      const { rows: [schedule] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [data.scheduleId]);
      if (!schedule) throw new FeeError("Schedule not found", 404);
      const { rows: existing } = await c.query("SELECT id FROM fee_enrollments WHERE account_id=$1 AND state<>'ended'", [data.accountId]);
      if (existing.length) throw new FeeError("End the existing enrollment before offering a new version", 409);
      const { rows: assessedPeriods } = await c.query(`SELECT e.first_charge_date,a.period,s.billing_frequency
        FROM fee_assessments a JOIN fee_enrollments e ON e.id=a.enrollment_id JOIN fee_schedules s ON s.id=e.schedule_id WHERE a.account_id=$1`, [data.accountId]);
      const earliest = assessedPeriods.reduce((latest, a) => {
        const end = scheduledPeriodDate(a.first_charge_date, a.period + 1, a.billing_frequency);
        return end > latest ? end : latest;
      }, "");
      if (earliest && data.firstChargeDate < earliest) throw new FeeError(`An existing assessed monthly period runs until ${earliest}. Choose that date or later to avoid overlapping charges.`, 409);
      const { rows: [row] } = await c.query(`INSERT INTO fee_enrollments(account_id,user_id,schedule_id,first_charge_date)
        VALUES($1,$2,$3,$4) RETURNING *`, [account.id, account.user_id, data.scheduleId, data.firstChargeDate]);
      await this.audit(c, "admin", "plan_offered", { scheduleId: data.scheduleId, firstChargeDate: data.firstChargeDate, servicesConfirmed: true }, row.id);
      return camel(row);
    });
  }
  async accept(userId: number, id: number, input: unknown) {
    const data = feeAcceptanceInput.parse(input);
    return this.atomic(async c => {
      const e = await this.enrollment(c, id, userId);
      if (e.state !== "offered" || data.scheduleId !== e.schedule_id) throw new FeeError("The offered schedule is no longer available", 409);
      if (e.first_charge_date < this.today()) throw new FeeError("The first charge date has passed. Request a new offer.");
      const { rows: [row] } = await c.query(`UPDATE fee_enrollments SET state='active',accepted_at=$2,accepted_by=$3 WHERE id=$1 RETURNING *`,
        [id, this.now(), userId]);
      await this.audit(c, `client:${userId}`, "plan_accepted", { scheduleId: e.schedule_id, firstChargeDate: e.first_charge_date, debitAuthorized: true }, id);
      return camel(row);
    });
  }
  async changeState(id: number, state: "active" | "paused" | "ended", userId?: number) {
    return this.atomic(async c => {
      const e = await this.enrollment(c, id, userId);
      if (userId !== undefined && state !== "ended") throw new FeeError("Clients may only end enrollment", 403);
      if (e.state === "ended") throw new FeeError("Enrollment already ended", 409);
      if (state === "active" && e.state !== "paused") throw new FeeError("Only a client-accepted paused plan can resume");
      if (state === "paused" && e.state !== "active") throw new FeeError("Only an active plan can be paused");
      const { rows: [sch] } = await c.query("SELECT billing_frequency FROM fee_schedules WHERE id=$1", [e.schedule_id]);
      const nextPeriod = state === "active"
        ? Math.max(e.next_period, firstPeriodOnOrAfter(e.first_charge_date, this.today(), sch?.billing_frequency))
        : e.next_period;
      const { rows: [row] } = await c.query("UPDATE fee_enrollments SET state=$2,next_period=$3 WHERE id=$1 RETURNING *", [id, state, nextPeriod]);
      await this.audit(c, userId === undefined ? "admin" : `client:${userId}`, `enrollment_${state}`, { previousState: e.state, nextPeriod }, id);
      return camel(row);
    });
  }
  async settings(enabled: boolean) {
    return this.settingsUpdate({ enabled, confirmed: true });
  }
  async settingsUpdate(input: unknown): Promise<FeeSettings> {
    const data = feeSettingsUpdateInput.parse(input);
    return this.atomic(async c => {
      if (data.defaultScheduleId !== undefined && data.defaultScheduleId !== null) {
        const { rows: [sch] } = await c.query("SELECT id FROM fee_schedules WHERE id=$1", [data.defaultScheduleId]);
        if (!sch) throw new FeeError("Selected default maintenance schedule not found", 404);
      }
      const current = await this.readSettings(c);
      const next = {
        enabled: data.enabled ?? current.enabled,
        enforceAllAccounts: data.enforceAllAccounts ?? current.enforce_all_accounts,
        allowOverdraft: data.allowOverdraft ?? current.allow_overdraft,
        autoEnrollNewAccounts: data.autoEnrollNewAccounts ?? current.auto_enroll_new_accounts,
        chargeOnOpeningDay: data.chargeOnOpeningDay ?? current.charge_on_opening_day,
        defaultScheduleId: data.defaultScheduleId !== undefined ? data.defaultScheduleId : current.default_schedule_id,
        defaultWireFee: data.defaultWireFee !== undefined ? data.defaultWireFee : current.default_wire_fee,
        defaultSetupFee: data.defaultSetupFee !== undefined ? data.defaultSetupFee : current.default_setup_fee,
      };
      await c.query(
        `UPDATE fee_settings
         SET enabled=$1,
             enforce_all_accounts=$2,
             allow_overdraft=$3,
             auto_enroll_new_accounts=$4,
             charge_on_opening_day=$5,
             default_schedule_id=$6,
             default_wire_fee=$7,
             default_setup_fee=$8
         WHERE id=1`,
        [
          next.enabled,
          next.enforceAllAccounts,
          next.allowOverdraft,
          next.autoEnrollNewAccounts,
          next.chargeOnOpeningDay,
          next.defaultScheduleId,
          next.defaultWireFee,
          next.defaultSetupFee,
        ],
      );
      await this.audit(c, "admin", "processing_settings", next);
      return { ...next, timeZone: BILLING_TIME_ZONE };
    });
  }

  // Account Type & Ownership Structure Pricing Rules
  async createStructureRule(input: unknown): Promise<FeeStructureRule> {
    const data = feeStructureRuleInput.parse(input);
    return this.atomic(async c => {
      if (data.scheduleId) {
        const { rows: [s] } = await c.query("SELECT id FROM fee_schedules WHERE id=$1", [data.scheduleId]);
        if (!s) throw new FeeError("Selected fee schedule not found", 404);
      }
      if (data.managementTemplateId) {
        const { rows: [t] } = await c.query("SELECT id FROM management_contract_templates WHERE id=$1", [data.managementTemplateId]);
        if (!t) throw new FeeError("Selected management template not found", 404);
      }
      const { rows: [row] } = await c.query(
        `INSERT INTO fee_structure_rules(
           rule_name, account_type, ownership_structure, schedule_id, management_template_id,
           funding_override, exempt_by_default, auto_offer_management, waive_balance_threshold,
           grace_period_cycles, wire_fee_amount, setup_fee_amount, priority, is_active
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [
          data.ruleName, data.accountType, data.ownershipStructure, data.scheduleId ?? null,
          data.managementTemplateId ?? null, data.fundingOverride, data.exemptByDefault,
          data.autoOfferManagement, data.waiveBalanceThreshold ?? null, data.gracePeriodCycles,
          data.wireFeeAmount ?? null, data.setupFeeAmount ?? null, data.priority, data.isActive,
        ],
      );
      await this.audit(c, "admin", "structure_rule_created", { ruleId: row.id, ...data });
      return camel(row) as FeeStructureRule;
    });
  }

  async updateStructureRule(id: number, input: unknown): Promise<FeeStructureRule> {
    const data = feeStructureRuleInput.partial().parse(input);
    return this.atomic(async c => {
      const { rows: [existing] } = await c.query("SELECT * FROM fee_structure_rules WHERE id=$1 FOR UPDATE", [id]);
      if (!existing) throw new FeeError("Structure pricing rule not found", 404);
      const nextScheduleId = data.scheduleId !== undefined ? data.scheduleId : existing.schedule_id;
      const nextTemplateId = data.managementTemplateId !== undefined ? data.managementTemplateId : existing.management_template_id;
      if (nextScheduleId) {
        const { rows: [s] } = await c.query("SELECT id FROM fee_schedules WHERE id=$1", [nextScheduleId]);
        if (!s) throw new FeeError("Selected fee schedule not found", 404);
      }
      if (nextTemplateId) {
        const { rows: [t] } = await c.query("SELECT id FROM management_contract_templates WHERE id=$1", [nextTemplateId]);
        if (!t) throw new FeeError("Selected management template not found", 404);
      }
      const { rows: [updated] } = await c.query(
        `UPDATE fee_structure_rules
         SET rule_name=$2, account_type=$3, ownership_structure=$4, schedule_id=$5,
             management_template_id=$6, funding_override=$7, exempt_by_default=$8,
             auto_offer_management=$9, waive_balance_threshold=$10, grace_period_cycles=$11,
             wire_fee_amount=$12, setup_fee_amount=$13, priority=$14, is_active=$15, updated_at=NOW()
         WHERE id=$1 RETURNING *`,
        [
          id,
          data.ruleName ?? existing.rule_name,
          data.accountType ?? existing.account_type,
          data.ownershipStructure ?? existing.ownership_structure,
          nextScheduleId,
          nextTemplateId,
          data.fundingOverride ?? existing.funding_override,
          data.exemptByDefault ?? existing.exempt_by_default,
          data.autoOfferManagement ?? existing.auto_offer_management,
          data.waiveBalanceThreshold !== undefined ? data.waiveBalanceThreshold : existing.waive_balance_threshold,
          data.gracePeriodCycles ?? existing.grace_period_cycles,
          data.wireFeeAmount !== undefined ? data.wireFeeAmount : existing.wire_fee_amount,
          data.setupFeeAmount !== undefined ? data.setupFeeAmount : existing.setup_fee_amount,
          data.priority ?? existing.priority,
          data.isActive ?? existing.is_active,
        ],
      );
      await this.audit(c, "admin", "structure_rule_updated", { ruleId: id, ...data });
      return camel(updated) as FeeStructureRule;
    });
  }

  async deleteStructureRule(id: number) {
    return this.atomic(async c => {
      const { rows: [deleted] } = await c.query("DELETE FROM fee_structure_rules WHERE id=$1 RETURNING *", [id]);
      if (!deleted) throw new FeeError("Structure pricing rule not found", 404);
      await this.audit(c, "admin", "structure_rule_deleted", { ruleId: id, ruleName: deleted.rule_name });
      return { deleted: true, id };
    });
  }

  private async matchStructureRule(
    c: PoolClient,
    accountType?: string | null,
    ownershipStructure?: string | null,
  ): Promise<StructureRuleRow | null> {
    const typeVal = (accountType || "").trim();
    const structVal = (ownershipStructure || "").trim();
    const { rows: [rule] } = await c.query(
      `SELECT *
       FROM fee_structure_rules
       WHERE is_active = TRUE
         AND (account_type = 'ANY' OR LOWER(account_type) = LOWER($1))
         AND (ownership_structure = 'ANY' OR LOWER(ownership_structure) = LOWER($2))
       ORDER BY
         (CASE WHEN LOWER(account_type) = LOWER($1) AND account_type <> 'ANY' THEN 1 ELSE 0 END) DESC,
         (CASE WHEN LOWER(ownership_structure) = LOWER($2) AND ownership_structure <> 'ANY' THEN 1 ELSE 0 END) DESC,
         priority DESC,
         id DESC
       LIMIT 1`,
      [typeVal, structVal],
    );
    return rule || null;
  }

  async applyStructureRule(
    actor: string,
    ruleId?: number,
    options?: { backfillFromOpening?: boolean; runImmediately?: boolean; includePausedOrEnded?: boolean },
  ) {
    return this.atomic(async c => {
      let specificRule: StructureRuleRow | null = null;
      if (ruleId !== undefined) {
        const { rows: [r] } = await c.query("SELECT * FROM fee_structure_rules WHERE id=$1", [ruleId]);
        if (!r) throw new FeeError("Structure pricing rule not found", 404);
        specificRule = r;
      }
      const settings = await this.readSettings(c);
      if (options?.runImmediately && !settings.enabled) {
        await c.query("UPDATE fee_settings SET enabled=TRUE WHERE id=1");
        settings.enabled = true;
      }
      const { rows: accounts } = await c.query("SELECT * FROM accounts ORDER BY id FOR UPDATE");
      let matchedAccounts = 0;
      let exemptedCount = 0;
      let enrolledOrUpdatedCount = 0;
      let contractsCreatedCount = 0;
      const results: FeeAssessment[] = [];

      for (const account of accounts) {
        let rule: StructureRuleRow | null = null;
        if (specificRule) {
          const typeMatch = specificRule.account_type === "ANY" ||
            specificRule.account_type.toLowerCase() === String(account.account_type || "").toLowerCase();
          const structMatch = specificRule.ownership_structure === "ANY" ||
            specificRule.ownership_structure.toLowerCase() === String(account.ownership_structure || "").toLowerCase();
          if (!typeMatch || !structMatch) continue;
          rule = specificRule;
        } else {
          rule = await this.matchStructureRule(c, account.account_type, account.ownership_structure);
        }
        if (!rule) continue;
        matchedAccounts++;

        if (rule.exempt_by_default) {
          await c.query("UPDATE accounts SET maintenance_fee_exempt=TRUE WHERE id=$1", [account.id]);
          await c.query("UPDATE fee_enrollments SET state='ended' WHERE account_id=$1 AND state<>'ended'", [account.id]);
          exemptedCount++;
        } else if (rule.schedule_id) {
          const { rows: [sch] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [rule.schedule_id]);
          if (sch) {
            await c.query("UPDATE accounts SET maintenance_fee_exempt=FALSE WHERE id=$1", [account.id]);
            const targetFunding = rule.funding_override !== "inherit" ? rule.funding_override : sch.funding;
            const targetSchedule = sch.funding === targetFunding
              ? sch
              : await this.resolveTargetSchedule(c, settings, sch.id, targetFunding);

            const { rows: [cur] } = await c.query("SELECT * FROM fee_enrollments WHERE account_id=$1 AND state<>'ended' FOR UPDATE", [account.id]);
            const opening = billingToday(account.created_at ? new Date(account.created_at) : this.now());
            let firstDate = options?.backfillFromOpening
              ? (settings.charge_on_opening_day ? opening : periodDate(opening, 1))
              : (settings.charge_on_opening_day ? this.today() : periodDate(this.today(), 1));
            const earliest = await this.earliestAvailableStart(c, account.id);
            if (earliest && firstDate < earliest) firstDate = earliest;

            let activeEnrollment: EnrollmentRow | null = null;
            if (cur) {
              if (cur.state === "paused" && !options?.includePausedOrEnded) {
                activeEnrollment = null;
              } else if (cur.schedule_id !== targetSchedule.id || cur.state === "offered" || cur.state === "paused") {
                const nextDate = cur.state === "active"
                  ? scheduledPeriodDate(cur.first_charge_date, cur.next_period, targetSchedule.billing_frequency)
                  : firstDate;
                const safeNextDate = earliest && nextDate < earliest ? earliest : nextDate;
                await c.query("UPDATE fee_enrollments SET state='ended' WHERE id=$1", [cur.id]);
                const { rows: [created] } = await c.query(
                  `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
                   VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
                  [account.id, account.user_id, targetSchedule.id, safeNextDate, this.acceptedAtForFirstCharge(safeNextDate)],
                );
                activeEnrollment = created;
                enrolledOrUpdatedCount++;
              } else {
                activeEnrollment = cur;
              }
            } else {
              const { rows: priorEnded } = await c.query("SELECT id FROM fee_enrollments WHERE account_id=$1 AND state='ended' LIMIT 1", [account.id]);
              if (!priorEnded.length || options?.includePausedOrEnded) {
                const { rows: [created] } = await c.query(
                  `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
                   VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
                  [account.id, account.user_id, targetSchedule.id, firstDate, this.acceptedAtForFirstCharge(firstDate)],
                );
                activeEnrollment = created;
                enrolledOrUpdatedCount++;
              }
            }
            if (activeEnrollment && options?.runImmediately && settings.enabled) {
              const settled = await this.settleEnrollmentDuePeriods(c, activeEnrollment, targetSchedule, actor);
              results.push(...settled);
            }
          }
        }

        if (rule.auto_offer_management && rule.management_template_id) {
          const { rows: [tpl] } = await c.query("SELECT * FROM management_contract_templates WHERE id=$1", [rule.management_template_id]);
          const { rows: [existingContract] } = await c.query("SELECT id FROM management_contracts WHERE account_id=$1 AND state<>'ended'", [account.id]);
          if (tpl && !existingContract) {
            const nextDay = periodDate(this.today(), 0);
            const futureDay = (() => {
              const d = new Date(`${nextDay}T00:00:00Z`);
              d.setUTCDate(d.getUTCDate() + 1);
              return d.toISOString().slice(0, 10);
            })();
            await c.query(
              `INSERT INTO management_contracts(
                 account_id, user_id, opening_date, annual_minimum, annual_rate_percent, terms,
                 funding, pricing_interaction, contract_type, pricing_model, billing_frequency, currency, template_id
               ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
              [
                account.id, account.user_id, futureDay, tpl.annual_minimum, tpl.annual_rate_percent, tpl.terms,
                tpl.funding, tpl.pricing_interaction, tpl.contract_type, tpl.pricing_model, tpl.billing_frequency,
                tpl.currency, tpl.id,
              ],
            );
            contractsCreatedCount++;
          }
        }
      }

      await this.audit(c, actor, "structure_rules_applied", {
        ruleId: ruleId ?? null,
        matchedAccounts,
        exemptedCount,
        enrolledOrUpdatedCount,
        contractsCreatedCount,
        assessmentsPosted: results.length,
      });
      return { matchedAccounts, exemptedCount, enrolledOrUpdatedCount, contractsCreatedCount, results };
    });
  }

  // Management Contract Templates
  async createManagementTemplate(input: unknown): Promise<ManagementContractTemplate> {
    const data = managementTemplateInput.parse(input);
    return this.atomic(async c => {
      const { rows: [row] } = await c.query(
        `INSERT INTO management_contract_templates(
           name, contract_type, account_type_filter, ownership_structure_filter,
           pricing_model, billing_frequency, annual_minimum, annual_rate_percent,
           funding, pricing_interaction, currency, terms, is_active
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [
          data.name, data.contractType, data.accountTypeFilter, data.ownershipStructureFilter,
          data.pricingModel, data.billingFrequency, data.annualMinimum, data.annualRatePercent,
          data.funding, data.pricingInteraction, data.currency, data.terms, data.isActive,
        ],
      );
      await this.audit(c, "admin", "management_template_created", { templateId: row.id, name: data.name, contractType: data.contractType });
      return camel(row) as ManagementContractTemplate;
    });
  }

  async updateManagementTemplate(id: number, input: unknown): Promise<ManagementContractTemplate> {
    const data = managementTemplateInput.partial().parse(input);
    return this.atomic(async c => {
      const { rows: [existing] } = await c.query("SELECT * FROM management_contract_templates WHERE id=$1 FOR UPDATE", [id]);
      if (!existing) throw new FeeError("Management contract template not found", 404);
      const { rows: [updated] } = await c.query(
        `UPDATE management_contract_templates
         SET name=$2, contract_type=$3, account_type_filter=$4, ownership_structure_filter=$5,
             pricing_model=$6, billing_frequency=$7, annual_minimum=$8, annual_rate_percent=$9,
             funding=$10, pricing_interaction=$11, currency=$12, terms=$13, is_active=$14, updated_at=NOW()
         WHERE id=$1 RETURNING *`,
        [
          id,
          data.name ?? existing.name,
          data.contractType ?? existing.contract_type,
          data.accountTypeFilter ?? existing.account_type_filter,
          data.ownershipStructureFilter ?? existing.ownership_structure_filter,
          data.pricingModel ?? existing.pricing_model,
          data.billingFrequency ?? existing.billing_frequency,
          data.annualMinimum ?? existing.annual_minimum,
          data.annualRatePercent ?? existing.annual_rate_percent,
          data.funding ?? existing.funding,
          data.pricingInteraction ?? existing.pricing_interaction,
          data.currency ?? existing.currency,
          data.terms ?? existing.terms,
          data.isActive ?? existing.is_active,
        ],
      );
      await this.audit(c, "admin", "management_template_updated", { templateId: id, ...data });
      return camel(updated) as ManagementContractTemplate;
    });
  }

  async deleteManagementTemplate(id: number) {
    return this.atomic(async c => {
      const { rows: [deleted] } = await c.query("DELETE FROM management_contract_templates WHERE id=$1 RETURNING *", [id]);
      if (!deleted) throw new FeeError("Management contract template not found", 404);
      await this.audit(c, "admin", "management_template_deleted", { templateId: id, name: deleted.name });
      return { deleted: true, id };
    });
  }

  private async managementContract(c: PoolClient, id: number, userId?: number): Promise<ContractRow> {
    const { rows: [m] } = await c.query("SELECT * FROM management_contracts WHERE id=$1 FOR UPDATE", [id]);
    if (!m || (userId !== undefined && m.user_id !== userId)) throw new FeeError("Management contract not found", 404);
    return m;
  }
  async offerManagement(input: unknown) {
    const data = managementOfferInput.parse(input);
    if (!validateBillingDate(data.openingDate) || (!data.autoActivate && data.openingDate <= this.today())) {
      throw new FeeError("Management opening date must be a future Toronto calendar date");
    }
    if (data.pricingModel !== "aum_percentage_only" && moneyToCents(data.annualMinimum) <= 0n) {
      throw new FeeError("Annual minimum must be positive");
    }
    if (data.funding === "fee_overdraft" && (!/authoriz(?:e|ation)[^.]*overdraft/i.test(data.terms) || /\bno\b[^.]*\boverdraft\b/i.test(data.terms))) {
      throw new FeeError("Management terms must disclose overdraft authorization without contradictory no-overdraft language");
    }
    if (data.pricingInteraction === "additive" && !/additional/i.test(data.terms)) {
      throw new FeeError("Additive management terms must disclose additional pricing");
    }
    return this.atomic(async c => {
      const { rows: [account] } = await c.query("SELECT * FROM accounts WHERE id=$1 FOR UPDATE", [data.accountId]);
      if (!account) throw new FeeError("Account not found", 404);
      const { rows: current } = await c.query("SELECT id FROM management_contracts WHERE account_id=$1 AND state<>'ended'", [data.accountId]);
      if (current.length) throw new FeeError("End the existing management contract before offering another", 409);
      const { rows: covered } = await c.query(`SELECT m.opening_date,m.billing_frequency,f.period FROM fee_assessments f
        JOIN management_contracts m ON m.id=f.contract_id WHERE f.account_id=$1`, [data.accountId]);
      const lastEnd = covered.reduce((end, row) => {
        const date = managementDueDate(row.opening_date, row.period, row.billing_frequency);
        return date > end ? date : end;
      }, "");
      if (data.openingDate < lastEnd) throw new FeeError(`Annual management coverage overlaps; choose ${lastEnd} or later`, 409);

      const state = data.autoActivate ? "active" : "offered";
      const acceptedAt = data.autoActivate ? this.acceptedAtForFirstCharge(data.openingDate) : null;
      const acceptedBy = data.autoActivate ? account.user_id : null;
      const { rows: [m] } = await c.query(
        `INSERT INTO management_contracts(
           account_id, user_id, opening_date, annual_minimum, annual_rate_percent, terms,
           funding, pricing_interaction, contract_type, pricing_model, billing_frequency, currency,
           template_id, state, accepted_at, accepted_by
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [
          account.id, account.user_id, data.openingDate, data.annualMinimum, data.annualRatePercent, data.terms,
          data.funding, data.pricingInteraction, data.contractType, data.pricingModel, data.billingFrequency,
          data.currency, data.templateId ?? null, state, acceptedAt, acceptedBy,
        ],
      );
      await this.audit(c, "admin", data.autoActivate ? "management_activated_by_admin" : "management_offered", {
        ...data,
        firstChargeDate: managementDueDate(data.openingDate, 0, data.billingFrequency),
      }, undefined, undefined, m.id);
      return camel(m);
    });
  }

  async updateManagementContract(id: number, input: unknown) {
    const data = managementContractUpdateInput.parse(input);
    return this.atomic(async c => {
      const m = await this.managementContract(c, id);
      const nextFunding = data.funding ?? m.funding ?? "fee_overdraft";
      const nextTerms = data.terms ?? m.terms ?? "";
      if (nextFunding === "fee_overdraft" && (!/authoriz(?:e|ation)[^.]*overdraft/i.test(nextTerms) || /\bno\b[^.]*\boverdraft\b/i.test(nextTerms))) {
        throw new FeeError("Overdraft contracts must explicitly authorize overdrafts without contradictory no-overdraft language");
      }
      await c.query("SET LOCAL veritas.admin_contract_edit = 'on'");
      const { rows: [updated] } = await c.query(
        `UPDATE management_contracts
         SET contract_type=$2, pricing_model=$3, billing_frequency=$4, annual_minimum=$5,
             annual_rate_percent=$6, funding=$7, pricing_interaction=$8, currency=$9, terms=$10
         WHERE id=$1 RETURNING *`,
        [
          id,
          data.contractType ?? m.contract_type ?? "discretionary_aum",
          data.pricingModel ?? m.pricing_model ?? "greater_of_aum_or_min",
          data.billingFrequency ?? m.billing_frequency ?? "annual",
          data.annualMinimum ?? m.annual_minimum,
          data.annualRatePercent ?? m.annual_rate_percent,
          nextFunding,
          data.pricingInteraction ?? m.pricing_interaction ?? "additive",
          data.currency ?? m.currency ?? "CAD",
          nextTerms,
        ],
      );
      await this.audit(c, "admin", "management_contract_updated", {
        contractId: id,
        previous: {
          contractType: m.contract_type,
          pricingModel: m.pricing_model,
          billingFrequency: m.billing_frequency,
          annualMinimum: m.annual_minimum,
          annualRatePercent: m.annual_rate_percent,
          funding: m.funding,
          pricingInteraction: m.pricing_interaction,
          currency: m.currency,
        },
        updated: data,
        reason: data.reason,
      }, undefined, undefined, id);
      return camel(updated);
    });
  }

  async acceptManagement(userId: number, id: number, input: unknown) {
    if (!input || Object.keys(input as object).length !== 1 || (input as any).accepted !== true) throw new FeeError("Explicit acceptance of this exact management contract is required");
    return this.atomic(async c => {
      const m = await this.managementContract(c, id, userId);
      if (m.state !== "offered") throw new FeeError("Management offer is no longer available", 409);
      if (m.opening_date < this.today()) throw new FeeError("Management opening date has passed. Request a new offer.");
      const { rows: [row] } = await c.query("UPDATE management_contracts SET state='active',accepted_at=$2,accepted_by=$3 WHERE id=$1 RETURNING *", [id, this.now(), userId]);
      await this.audit(c, `client:${userId}`, "management_accepted", {
        annualMinimum: m.annual_minimum,
        annualRatePercent: m.annual_rate_percent,
        openingDate: m.opening_date,
        funding: m.funding || "fee_overdraft",
        pricingInteraction: m.pricing_interaction || "additive",
      }, undefined, undefined, id);
      return camel(row);
    });
  }
  async managementState(id: number, state: "active" | "paused" | "ended", userId?: number) {
    return this.atomic(async c => {
      const m = await this.managementContract(c, id, userId);
      if (userId !== undefined && state !== "ended") throw new FeeError("Clients may only end management contracts", 403);
      if (m.state === "ended") throw new FeeError("Management contract already ended", 409);
      if (state === "active" && m.state !== "paused") throw new FeeError("Only an accepted paused management contract can resume");
      if (state === "paused" && m.state !== "active") throw new FeeError("Only an active management contract can pause");
      let next = m.next_period;
      if (state === "active") while (managementDueDate(m.opening_date, next, m.billing_frequency) < this.today()) next++;
      const { rows: [row] } = await c.query("UPDATE management_contracts SET state=$2,next_period=$3 WHERE id=$1 RETURNING *", [id, state, next]);
      await this.audit(c, userId === undefined ? "admin" : `client:${userId}`, `management_${state}`, { previousState: m.state, nextPeriod: next }, undefined, undefined, id);
      return camel(row);
    });
  }
  async recordValuation(id: number, input: unknown) {
    const data = managementValuationInput.parse(input);
    return this.atomic(async c => {
      const m = await this.managementContract(c, id);
      if (!["active", "paused"].includes(m.state)) throw new FeeError("An accepted, open management contract is required");
      const date = managementDueDate(m.opening_date, data.period, m.billing_frequency);
      if (date > this.today()) throw new FeeError("Future anniversary valuations cannot be recorded");
      const { rows: existing } = await c.query("SELECT id FROM management_valuations WHERE contract_id=$1 AND period=$2", [id, data.period]);
      if (existing.length) throw new FeeError("This annual valuation is already recorded and immutable", 409);
      const { rows: [v] } = await c.query(`INSERT INTO management_valuations(contract_id,period,valuation_date,aum,evidence)
        VALUES($1,$2,$3,$4,$5) RETURNING *`, [id, data.period, date, data.aum, data.evidence]);
      await this.audit(c, "admin", "management_valuation_recorded", { ...data, valuationDate: date, valuationId: v.id, convention: "End-of-period holdings, excluding cash and debt" }, undefined, undefined, id);
      return camel(v);
    });
  }
  private async annualValuation(source: Pool | PoolClient, m: ContractRow, p: number, persist = false) {
    if (persist) {
      await source.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [m.user_id]);
      await source.query("SELECT id FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE", [m.account_id, m.user_id]);
    }
    const { rows: [existing] } = await source.query("SELECT * FROM management_valuations WHERE contract_id=$1 AND period=$2", [m.id, p]);
    if (existing) return existing;
    const date = managementDueDate(m.opening_date, p, m.billing_frequency);
    if (date !== this.today()) return null;
    const { rows: [holdings] } = await source.query("SELECT COUNT(*)::integer AS n FROM investments WHERE account_id=$1 AND shares<>0", [m.account_id]);
    if (holdings.n !== 0) return null;
    const evidence = "Empty holdings ledger observed on the billing anniversary; excludes cash and fee debt.";
    if (!persist) return { id: null, aum: "0.00", valuation_date: date, evidence };
    const { rows: [v] } = await source.query(`INSERT INTO management_valuations(contract_id,period,valuation_date,aum,evidence)
      VALUES($1,$2,$3,0,$4) RETURNING *`, [m.id, p, date, evidence]);
    await this.audit(source as PoolClient, "scheduler", "management_zero_holdings_snapshot", { valuationId: v.id, valuationDate: date, aum: "0.00" }, undefined, undefined, m.id);
    return v;
  }
  private async lockedReason(c: PoolClient, e: { user_id: number }): Promise<string | null> {
    const { rows: [u] } = await c.query("SELECT account_frozen FROM users WHERE id=$1 FOR UPDATE", [e.user_id]);
    if (!u || u.account_frozen) return "Account is frozen";
    const { rows } = await c.query(`SELECT id FROM institutional_transfers WHERE user_id=$1
      AND status IN ('approved','liquidating','transfer_out')`, [e.user_id]);
    return rows.length ? "Account is locked by an institutional transfer" : null;
  }
  async preview(connection?: PoolClient): Promise<FeePreview> {
    const source = connection || this.pool;
    const { rows: [settings] } = await source.query("SELECT enabled FROM fee_settings WHERE id=1");
    const { rows } = await source.query(`SELECT e.*, s.total, s.funding, s.billing_frequency, s.waive_if_balance_above, s.grace_period_cycles,
      a.balance, u.name AS user_name, u.account_frozen,
      EXISTS(SELECT 1 FROM institutional_transfers t WHERE t.user_id=e.user_id AND t.status IN ('approved','liquidating','transfer_out')) AS transfer_locked,
      EXISTS(SELECT 1 FROM management_contracts mc WHERE mc.account_id=e.account_id AND mc.state='active' AND mc.pricing_interaction='replaces_monthly') AS replaced_by_management
      FROM fee_enrollments e JOIN fee_schedules s ON s.id=e.schedule_id JOIN accounts a ON a.id=e.account_id
      JOIN users u ON u.id=e.user_id WHERE e.state='active' ORDER BY e.id`);
    const charges: FeePreview["charges"] = [];
    for (const e of rows) {
      let balance = availableCashCents(e.balance);
      let p = e.next_period;
      const freq = e.billing_frequency as BillingFrequency | undefined;
      for (let n = 0; n < 120 && scheduledPeriodDate(e.first_charge_date, p, freq) <= this.today(); n++, p++) {
        if (freq === "one_time" && p > 0) break;
        const inGrace = Number(e.grace_period_cycles || 0) > p;
        const threshold = e.waive_if_balance_above !== null && e.waive_if_balance_above !== undefined
          ? moneyToCents(String(e.waive_if_balance_above))
          : null;
        const balanceWaived = threshold !== null && balance !== null && balance >= threshold;
        const reason = e.account_frozen ? "Account is frozen"
          : e.transfer_locked ? "Account is locked by an institutional transfer"
          : e.replaced_by_management ? "Covered by active management contract"
          : inGrace ? "Introductory grace period"
          : balanceWaived ? "Minimum balance waiver threshold met"
          : balance === null ? "Cash ledger balance is not a finite decimal"
          : e.funding !== "fee_overdraft" && balance < moneyToCents(e.total) ? "Insufficient available cash" : null;
        const outcome = e.account_frozen || e.transfer_locked || balance === null || e.replaced_by_management || inGrace || balanceWaived
          ? "skipped" : reason ? "unpaid" : "payable";
        if (outcome === "payable" && balance !== null) balance -= moneyToCents(e.total);
        charges.push({
          enrollmentId: e.id,
          kind: "monthly",
          funding: e.funding,
          accountId: e.account_id,
          userName: e.user_name,
          period: p,
          dueDate: scheduledPeriodDate(e.first_charge_date, p, freq),
          total: e.total,
          outcome,
          reason,
        });
      }
    }
    const { rows: contracts } = await source.query(`SELECT m.*,a.balance,u.name AS user_name,u.account_frozen,
      EXISTS(SELECT 1 FROM institutional_transfers t WHERE t.user_id=m.user_id AND t.status IN ('approved','liquidating','transfer_out')) AS transfer_locked
      FROM management_contracts m JOIN accounts a ON a.id=m.account_id JOIN users u ON u.id=m.user_id
      WHERE m.state='active' ORDER BY m.id`);
    for (const m of contracts) {
      const freq = (m.billing_frequency || "annual") as "monthly" | "quarterly" | "annual";
      const pricingModel = (m.pricing_model || "greater_of_aum_or_min") as ContractPricingModel;
      const funding = (m.funding || "fee_overdraft") as "cash_only" | "fee_overdraft";
      let balance = availableCashCents(m.balance);
      for (let p = m.next_period, n = 0; n < 120 && managementDueDate(m.opening_date, p, freq) <= this.today(); n++, p++) {
        const v = pricingModel === "flat_retainer"
          ? { id: null, aum: "0.00", valuation_date: managementDueDate(m.opening_date, p, freq), evidence: "Flat retainer contract" }
          : await this.annualValuation(source, m, p);
        const total = v
          ? managementFee(v.aum, m.annual_rate_percent, m.annual_minimum, pricingModel, freq)
          : managementFee("0.00", "0.00", m.annual_minimum, "greater_of_aum_or_min", freq);
        const reason = m.account_frozen ? "Account is frozen"
          : m.transfer_locked ? "Account is locked by an institutional transfer"
          : balance === null ? "Cash ledger balance is not a finite decimal"
          : !v ? "Documented anniversary holdings valuation required; no charge will post"
          : funding !== "fee_overdraft" && balance < moneyToCents(total) ? "Insufficient available cash"
          : null;
        const outcome = m.account_frozen || m.transfer_locked || balance === null || !v ? "skipped" : reason ? "unpaid" : "payable";
        if (outcome === "payable" && balance !== null) balance -= moneyToCents(total);
        charges.push({
          enrollmentId: null,
          contractId: m.id,
          kind: "management",
          funding,
          accountId: m.account_id,
          userName: m.user_name,
          period: p,
          dueDate: managementDueDate(m.opening_date, p, freq),
          total,
          outcome,
          reason,
        });
        if (!v) break;
      }
    }
    const result = { enabled: settings.enabled, timeZone: BILLING_TIME_ZONE, today: this.today(), charges };
    return { ...result, previewToken: createHash("sha256").update(JSON.stringify(result)).digest("hex") };
  }
  private async settle(c: PoolClient, e: { id?: number | null; account_id: number; user_id: number }, assessment: any, actor: string, currency = "CAD"): Promise<FeeAssessment> {
    let reason = await this.lockedReason(c, e);
    const { rows: [account] } = await c.query("SELECT * FROM accounts WHERE id=$1 FOR UPDATE", [e.account_id]);
    if (!account || account.user_id !== e.user_id) throw new FeeError("Billing account unavailable", 409);
    if (availableCashCents(account.balance) === null) reason ||= "Cash ledger balance is not a finite decimal";
    let status = reason ? "skipped" : "unpaid";
    let message = reason || "Insufficient available cash";
    let transactionId: number | null = null;
    if (!reason) {
      const result = await c.query(`UPDATE accounts SET balance=balance-$2::numeric WHERE id=$1 AND ($3::boolean OR balance >= $2::numeric) RETURNING id`,
        [e.account_id, assessment.total, assessment.funding === "fee_overdraft"]);
      if (result.rows.length) {
        const isHistoricalPeriod = typeof assessment.due_date === "string" && assessment.due_date < this.today();
        const txQuery = isHistoricalPeriod
          ? `INSERT INTO transactions(from_account_id,amount,description,transaction_type,status,is_demo,created_at)
             VALUES($1,$2,$3,'fee','completed',false,($4::date + time '12:00:00') AT TIME ZONE 'America/Toronto') RETURNING id`
          : `INSERT INTO transactions(from_account_id,amount,description,transaction_type,status,is_demo,created_at)
             VALUES($1,$2,$3,'fee','completed',false,$4::timestamptz) RETURNING id`;
        const txTimestamp = isHistoricalPeriod ? assessment.due_date : this.now().toISOString();
        const feeDescLabel = assessment.kind === "management"
          ? "discretionary-management fee"
          : assessment.kind === "custom"
            ? (assessment.components?.[0]?.name || "custom administrative fee")
            : "monthly service fee";
        const { rows: [transaction] } = await c.query(txQuery,
          [e.account_id, assessment.total, `${currency} ${feeDescLabel} · ${assessment.due_date} · Assessment ${assessment.id} · ${assessment.funding === "fee_overdraft" ? "Authorized fee overdraft" : "Available cash"}`, txTimestamp]);
        transactionId = transaction.id; status = "paid"; message = "";
        await c.query("SELECT record_cash_posting($1::integer,$2::integer)", [transaction.id, e.account_id]);
      }
    }
    const { rows: [row] } = await c.query(`UPDATE fee_assessments SET status=$2,reason=$3,transaction_id=$4 WHERE id=$1 RETURNING *`,
      [assessment.id, status, message || null, transactionId]);
    await this.audit(c, actor, `assessment_${status}`, { total: row.total, reason: row.reason, transactionId, funding: assessment.funding, kind: assessment.kind, currency },
      assessment.enrollment_id ?? undefined, row.id, assessment.contract_id ?? undefined);
    return camel(row) as FeeAssessment;
  }

  async assessCustomFee(actor: string, input: unknown): Promise<FeeAssessment> {
    const data = customFeeChargeInput.parse(input);
    return this.atomic(async c => {
      const { rows: [account] } = await c.query("SELECT * FROM accounts WHERE id=$1 FOR UPDATE", [data.accountId]);
      if (!account) throw new FeeError("Account not found", 404);
      const components = [{ name: data.title, amount: centsToMoney(moneyToCents(data.amount)), serviceDescription: data.description }];
      const total = centsToMoney(moneyToCents(data.amount));
      const { rows: [assessment] } = await c.query(
        `INSERT INTO fee_assessments(enrollment_id,contract_id,account_id,period,due_date,components,total,status,kind,funding,calculation,reason)
         VALUES(NULL,NULL,$1,0,$2,$3::jsonb,$4,'unpaid','custom',$5,$6::jsonb,$7) RETURNING *`,
        [
          account.id,
          this.today(),
          JSON.stringify(components),
          total,
          data.funding,
          JSON.stringify({ feeCategory: data.feeCategory, reason: data.reason, issuedBy: actor }),
          data.reason,
        ],
      );
      await this.audit(c, actor, "custom_fee_assessed", {
        accountId: account.id,
        feeCategory: data.feeCategory,
        title: data.title,
        total,
        funding: data.funding,
        reason: data.reason,
      }, undefined, assessment.id);
      return this.settle(c, { account_id: account.id, user_id: account.user_id }, assessment, actor, "CAD");
    });
  }

  async run(actor = "admin", previewToken?: string) {
    return this.atomic(async c => {
      await this.enabled(c);
      if (previewToken && (await this.preview(c)).previewToken !== previewToken) throw new FeeError("The preview has changed. Refresh it and review the current charges before running.", 409);
      const { rows: enrollments } = await c.query("SELECT * FROM fee_enrollments WHERE state='active' ORDER BY id FOR UPDATE");
      const results: FeeAssessment[] = [];
      for (const e of enrollments as EnrollmentRow[]) {
        const { rows: [schedule] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [e.schedule_id]);
        if (!e.accepted_at || e.first_charge_date < billingToday(e.accepted_at)) throw new FeeError("Invalid billing authorization", 409);
        const settled = await this.settleEnrollmentDuePeriods(c, e, schedule, actor);
        results.push(...settled);
      }
      const { rows: contracts } = await c.query("SELECT * FROM management_contracts WHERE state='active' ORDER BY id FOR UPDATE");
      for (const m of contracts as ContractRow[]) {
        if (!m.accepted_at || m.opening_date < billingToday(m.accepted_at)) throw new FeeError("Invalid management authorization", 409);
        const freq = (m.billing_frequency || "annual") as "monthly" | "quarterly" | "annual";
        const pricingModel = (m.pricing_model || "greater_of_aum_or_min") as ContractPricingModel;
        const funding = (m.funding || "fee_overdraft") as "cash_only" | "fee_overdraft";
        const pricingInteraction = (m.pricing_interaction || "additive") as ContractPricingInteraction;
        const currency = m.currency || "CAD";
        let p = m.next_period;
        for (let n = 0; n < 120 && managementDueDate(m.opening_date, p, freq) <= this.today(); n++, p++) {
          const dueDate = managementDueDate(m.opening_date, p, freq);
          const v = pricingModel === "flat_retainer"
            ? { id: null, aum: "0.00", valuation_date: dueDate, evidence: "Flat retainer contract" }
            : await this.annualValuation(c, m, p, true);
          if (!v) break;
          const total = managementFee(v.aum, m.annual_rate_percent, m.annual_minimum, pricingModel, freq);
          const calculation = {
            coverageStart: periodDate(m.opening_date, p * (freq === "monthly" ? 1 : freq === "quarterly" ? 3 : 12)),
            coverageEnd: dueDate,
            valuationDate: v.valuation_date,
            valuationId: v.id,
            aum: v.aum,
            annualRatePercent: m.annual_rate_percent,
            annualMinimum: m.annual_minimum,
            pricingModel,
            billingFrequency: freq,
            contractType: m.contract_type || "discretionary_aum",
            convention: "End-of-period holdings, excluding cash and debt",
            pricingInteraction,
            rounding: "Half-up to cents",
          };
          const components = [{
            name: m.contract_type === "advisory_retainer" ? "Advisory retainer" : "Discretionary management",
            amount: total,
            serviceDescription: `${freq} management fee (${pricingModel.replace(/_/g, " ")}); ${pricingInteraction === "replaces_monthly" ? "replaces monthly service fees" : "additional to monthly service fees"}.`,
          }];
          const { rows: [a] } = await c.query(`INSERT INTO fee_assessments(contract_id,account_id,period,due_date,components,total,status,kind,funding,calculation)
            VALUES($1,$2,$3,$4,$5::jsonb,$6,'unpaid','management',$7,$8::jsonb)
            ON CONFLICT DO NOTHING RETURNING *`, [m.id, m.account_id, p, dueDate, JSON.stringify(components), total, funding, JSON.stringify(calculation)]);
          if (a) results.push(await this.settle(c, m, a, actor, currency));
        }
        await c.query("UPDATE management_contracts SET next_period=$2 WHERE id=$1", [m.id, p]);
      }
      if (results.length || actor !== "scheduler") await this.audit(c, actor, "processing_run", { assessed: results.length });
      return { results };
    });
  }
  async assessmentAction(id: number, action: "retry" | "waive" | "refund", reason: string) {
    return this.atomic(async c => {
      const { rows: [a] } = await c.query("SELECT * FROM fee_assessments WHERE id=$1 FOR UPDATE", [id]);
      if (!a) throw new FeeError("Assessment not found", 404);
      let e: { id?: number | null; account_id: number; user_id: number; state?: string; accepted_at?: Date | null };
      let currency = "CAD";
      if (a.contract_id) {
        const m = await this.managementContract(c, a.contract_id);
        e = m;
        currency = m.currency || "CAD";
      } else if (a.enrollment_id) {
        const enr = await this.enrollment(c, a.enrollment_id);
        e = enr;
        const { rows: [sch] } = await c.query("SELECT currency FROM fee_schedules WHERE id=$1", [enr.schedule_id]);
        currency = sch?.currency || "CAD";
      } else {
        const { rows: [acc] } = await c.query("SELECT id, user_id FROM accounts WHERE id=$1 FOR UPDATE", [a.account_id]);
        if (!acc) throw new FeeError("Account not found", 404);
        e = { account_id: acc.id, user_id: acc.user_id, state: "active", accepted_at: this.now() };
      }

      if (action === "retry") {
        if (a.kind !== "custom") {
          await this.enabled(c);
          if (e.state !== "active") throw new FeeError("Enrollment must be active before retry");
          if (!e.accepted_at || a.due_date < billingToday(e.accepted_at) || a.due_date > this.today()) throw new FeeError("Invalid assessment date", 409);
        }
        if (!["unpaid", "skipped"].includes(a.status)) throw new FeeError("Only unpaid or skipped fees can be retried", 409);
        await this.audit(c, "admin", "retry_requested", { reason }, a.enrollment_id ?? undefined, id, a.contract_id ?? undefined);
        return this.settle(c, e, a, "admin", currency);
      }
      if (action === "waive") {
        if (!["unpaid", "skipped"].includes(a.status)) throw new FeeError("Only unpaid or skipped fees can be waived", 409);
        const { rows: [row] } = await c.query("UPDATE fee_assessments SET status='waived',reason=$2 WHERE id=$1 RETURNING *", [id, reason]);
        await this.audit(c, "admin", "assessment_waived", { reason }, a.enrollment_id ?? undefined, id, a.contract_id ?? undefined);
        return camel(row);
      }
      if (a.status !== "paid" || a.refund_transaction_id) throw new FeeError("Only a paid, unrefunded assessment can be refunded", 409);
      const result = await c.query("UPDATE accounts SET balance=balance+$2::numeric WHERE id=$1 AND balance::text NOT IN ('NaN','Infinity','-Infinity') RETURNING id", [a.account_id, a.total]);
      if (!result.rows.length) throw new FeeError("Refund account unavailable or its cash balance is not finite", 409);
      const { rows: [t] } = await c.query(`INSERT INTO transactions(to_account_id,amount,description,transaction_type,status,is_demo)
        VALUES($1,$2,$3,'fee_refund','completed',false) RETURNING id`,
      [a.account_id, a.total, `${currency} ${a.kind === "management" ? "annual management" : a.kind === "custom" ? "custom administrative" : "monthly service"} fee refund · Assessment ${id}`]);
      await c.query("SELECT record_cash_posting($1::integer,$2::integer)", [t.id, a.account_id]);
      const { rows: [row] } = await c.query("UPDATE fee_assessments SET status='refunded',reason=$2,refund_transaction_id=$3 WHERE id=$1 RETURNING *", [id, reason, t.id]);
      await this.audit(c, "admin", "assessment_refunded", { reason, refundTransactionId: t.id, originalTransactionId: a.transaction_id, total: a.total }, a.enrollment_id ?? undefined, id, a.contract_id ?? undefined);
      return camel(row);
    });
  }

  private acceptedAtForFirstCharge(firstChargeDate: string): Date {
    const noonUtc = new Date(`${firstChargeDate}T16:00:00.000Z`);
    return noonUtc.getTime() <= this.now().getTime() ? noonUtc : this.now();
  }

  private async resolveTargetSchedule(
    c: PoolClient,
    settings: FeeSettingsRow,
    preferredScheduleId?: number,
    preferredFunding?: "cash_only" | "fee_overdraft",
    account?: { account_type?: string | null; ownership_structure?: string | null },
  ) {
    if (preferredScheduleId !== undefined) {
      const { rows: [explicit] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [preferredScheduleId]);
      if (!explicit) throw new FeeError("Schedule not found", 404);
      if (!preferredFunding || explicit.funding === preferredFunding) return explicit;
    }
    if (account && preferredScheduleId === undefined) {
      const rule = await this.matchStructureRule(c, account.account_type, account.ownership_structure);
      if (rule?.schedule_id) {
        const { rows: [ruleSch] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [rule.schedule_id]);
        const effectiveFunding = preferredFunding ?? (rule.funding_override !== "inherit" ? rule.funding_override : undefined);
        if (ruleSch && (!effectiveFunding || ruleSch.funding === effectiveFunding)) {
          return ruleSch;
        }
      }
    }
    const desiredFunding: "cash_only" | "fee_overdraft" = preferredFunding ?? (settings.allow_overdraft ? "fee_overdraft" : "cash_only");
    if (settings.default_schedule_id) {
      const { rows: [def] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [settings.default_schedule_id]);
      if (def && def.funding === desiredFunding) return def;
    }
    const { rows: [matching] } = await c.query("SELECT * FROM fee_schedules WHERE funding=$1 ORDER BY version DESC LIMIT 1", [desiredFunding]);
    if (matching) return matching;
    const { rows: [latest] } = await c.query("SELECT * FROM fee_schedules ORDER BY version DESC LIMIT 1");
    const components = latest?.components ?? DEFAULT_FEE_COMPONENTS;
    const total = latest?.total ?? "363.64";
    const terms = desiredFunding === "fee_overdraft" ? OVERDRAFT_FEE_TERMS : DEFAULT_FEE_TERMS;
    const name = desiredFunding === "fee_overdraft" ? "Mandatory account maintenance plan" : "Monthly service plan";
    const { rows: [created] } = await c.query(
      `INSERT INTO fee_schedules(name,version,components,total,terms,funding)
       SELECT $1,COALESCE(MAX(version),0)+1,$2::jsonb,$3,$4,$5 FROM fee_schedules RETURNING *`,
      [name, JSON.stringify(components), total, terms, desiredFunding],
    );
    return created;
  }

  private async earliestAvailableStart(c: PoolClient, accountId: number): Promise<string> {
    const { rows: assessedPeriods } = await c.query(
      `SELECT e.first_charge_date, a.period, s.billing_frequency
       FROM fee_assessments a
       JOIN fee_enrollments e ON e.id = a.enrollment_id
       JOIN fee_schedules s ON s.id = e.schedule_id
       WHERE a.account_id = $1`,
      [accountId],
    );
    return assessedPeriods.reduce((latest, row) => {
      const end = scheduledPeriodDate(row.first_charge_date, row.period + 1, row.billing_frequency);
      return end > latest ? end : latest;
    }, "");
  }

  private async settleEnrollmentDuePeriods(c: PoolClient, e: EnrollmentRow, schedule: any, actor: string): Promise<FeeAssessment[]> {
    const settled: FeeAssessment[] = [];
    const freq = (schedule?.billing_frequency || "monthly") as BillingFrequency;
    const currency = schedule?.currency || "CAD";
    const graceCycles = Number(schedule?.grace_period_cycles || 0);
    const waiveThreshold = schedule?.waive_if_balance_above !== null && schedule?.waive_if_balance_above !== undefined
      ? moneyToCents(String(schedule.waive_if_balance_above))
      : null;

    let p = e.next_period;
    for (let n = 0; n < 120 && scheduledPeriodDate(e.first_charge_date, p, freq) <= this.today(); n++, p++) {
      if (freq === "one_time" && p > 0) break;
      const dueDate = scheduledPeriodDate(e.first_charge_date, p, freq);
      const { rows: [replacingContract] } = await c.query(
        `SELECT id FROM management_contracts WHERE account_id=$1 AND state='active' AND pricing_interaction='replaces_monthly' LIMIT 1`,
        [e.account_id],
      );
      const { rows: [acct] } = await c.query("SELECT balance FROM accounts WHERE id=$1 FOR UPDATE", [e.account_id]);
      const cashCents = acct ? availableCashCents(String(acct.balance)) : null;

      let waiverReason: string | null = null;
      if (replacingContract) {
        waiverReason = "Covered by active management contract";
      } else if (p < graceCycles) {
        waiverReason = "Introductory grace period";
      } else if (waiveThreshold !== null && cashCents !== null && cashCents >= waiveThreshold) {
        waiverReason = "Balance meets minimum fee-waiver threshold";
      }

      if (waiverReason) {
        const { rows: [waived] } = await c.query(
          `INSERT INTO fee_assessments(enrollment_id,account_id,period,due_date,components,total,status,funding,reason)
           VALUES($1,$2,$3,$4,$5::jsonb,$6,'waived',$7,$8) ON CONFLICT(enrollment_id,period) DO NOTHING RETURNING *`,
          [e.id, e.account_id, p, dueDate, JSON.stringify(schedule.components), schedule.total, schedule.funding, waiverReason],
        );
        if (waived) {
          await this.audit(c, actor, "assessment_waived", { reason: waiverReason, period: p, automatic: true }, e.id, waived.id);
          settled.push(camel(waived) as FeeAssessment);
        }
        continue;
      }

      const { rows: [assessment] } = await c.query(
        `INSERT INTO fee_assessments(enrollment_id,account_id,period,due_date,components,total,status,funding)
         VALUES($1,$2,$3,$4,$5::jsonb,$6,'unpaid',$7) ON CONFLICT(enrollment_id,period) DO NOTHING RETURNING *`,
        [e.id, e.account_id, p, dueDate, JSON.stringify(schedule.components), schedule.total, schedule.funding],
      );
      if (assessment) settled.push(await this.settle(c, e, assessment, actor, currency));
    }
    if (p !== e.next_period) {
      await c.query("UPDATE fee_enrollments SET next_period=$2 WHERE id=$1", [e.id, p]);
    }
    return settled;
  }

  async enrollNewAccountIfConfigured(
    accountId: number,
    options?: { force?: boolean; scheduleId?: number; firstChargeDate?: string },
  ): Promise<{ enrollment: FeeEnrollment | null; assessments: FeeAssessment[] }> {
    return this.atomic(async c => {
      const settings = await this.readSettings(c);
      if (!options?.force && !settings.auto_enroll_new_accounts && !settings.enforce_all_accounts) {
        return { enrollment: null, assessments: [] };
      }
      const { rows: [account] } = await c.query("SELECT * FROM accounts WHERE id=$1 FOR UPDATE", [accountId]);
      if (!account) return { enrollment: null, assessments: [] };
      if (account.maintenance_fee_exempt && !options?.force) return { enrollment: null, assessments: [] };

      const matchedRule = await this.matchStructureRule(c, account.account_type, account.ownership_structure);
      if (matchedRule?.exempt_by_default && !options?.force) {
        await c.query("UPDATE accounts SET maintenance_fee_exempt=TRUE WHERE id=$1", [account.id]);
        await this.audit(c, "system", "account_maintenance_exempted", {
          accountId: account.id, reason: `Exempted by structure rule: ${matchedRule.rule_name}`,
        });
        return { enrollment: null, assessments: [] };
      }

      const { rows: existing } = await c.query("SELECT id FROM fee_enrollments WHERE account_id=$1 AND state<>'ended' FOR UPDATE", [accountId]);
      if (existing.length) return { enrollment: null, assessments: [] };

      const preferredFunding = matchedRule && matchedRule.funding_override !== "inherit" ? matchedRule.funding_override : undefined;
      const schedule = await this.resolveTargetSchedule(c, settings, options?.scheduleId ?? matchedRule?.schedule_id ?? undefined, preferredFunding, account);
      let firstChargeDate = options?.firstChargeDate ?? (settings.charge_on_opening_day ? this.today() : periodDate(this.today(), 1));
      const earliest = await this.earliestAvailableStart(c, accountId);
      if (earliest && firstChargeDate < earliest) firstChargeDate = earliest;
      const acceptedAt = this.acceptedAtForFirstCharge(firstChargeDate);

      const { rows: [row] } = await c.query(
        `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
         VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
        [account.id, account.user_id, schedule.id, firstChargeDate, acceptedAt],
      );
      await this.audit(c, "system", "auto_enrolled_on_opening", {
        accountId: account.id,
        scheduleId: schedule.id,
        funding: schedule.funding,
        firstChargeDate,
        chargeOnOpeningDay: settings.charge_on_opening_day,
        matchedRuleId: matchedRule?.id ?? null,
      }, row.id);

      let assessments: FeeAssessment[] = [];
      if (settings.enabled && firstChargeDate <= this.today()) {
        assessments = await this.settleEnrollmentDuePeriods(c, row, schedule, "system");
      }

      if (matchedRule?.auto_offer_management && matchedRule.management_template_id) {
        const { rows: [tpl] } = await c.query("SELECT * FROM management_contract_templates WHERE id=$1", [matchedRule.management_template_id]);
        const { rows: [curM] } = await c.query("SELECT id FROM management_contracts WHERE account_id=$1 AND state<>'ended'", [account.id]);
        if (tpl && !curM) {
          const d = new Date(`${this.today()}T00:00:00Z`);
          d.setUTCDate(d.getUTCDate() + 1);
          const futureDate = d.toISOString().slice(0, 10);
          await c.query(
            `INSERT INTO management_contracts(
               account_id, user_id, opening_date, annual_minimum, annual_rate_percent, terms,
               funding, pricing_interaction, contract_type, pricing_model, billing_frequency, currency, template_id
             ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [
              account.id, account.user_id, futureDate, tpl.annual_minimum, tpl.annual_rate_percent, tpl.terms,
              tpl.funding, tpl.pricing_interaction, tpl.contract_type, tpl.pricing_model, tpl.billing_frequency,
              tpl.currency, tpl.id,
            ],
          );
        }
      }

      return {
        enrollment: {
          ...camel(row),
          schedule: camel(schedule),
          accountName: account.display_name || account.account_type,
          nextChargeDate: scheduledPeriodDate(row.first_charge_date, assessments.length, schedule.billing_frequency),
        } as FeeEnrollment,
        assessments,
      };
    });
  }

  async enforceAccounts(actor: string, input: unknown): Promise<EnforceAccountsResult> {
    const data = enforceAccountsInput.parse(input);
    return this.atomic(async c => {
      let settings = await this.readSettings(c);
      if (data.runImmediately && !settings.enabled && actor !== "system_startup") {
        await c.query("UPDATE fee_settings SET enabled=TRUE WHERE id=1");
        settings = await this.readSettings(c);
        await this.audit(c, actor, "processing_settings", { enabled: true, reason: "Enabled during mandatory maintenance enforcement" });
      }
      const defaultSchedule = await this.resolveTargetSchedule(c, settings, data.scheduleId, data.funding);
      const { rows: targetAccounts } = await c.query(
        `SELECT * FROM accounts
         WHERE ($1::integer[] IS NULL OR id = ANY($1::integer[]))
           AND ($2::text IS NULL OR LOWER(account_type) = LOWER($2))
           AND ($3::text IS NULL OR LOWER(COALESCE(ownership_structure, '')) = LOWER($3))
         ORDER BY id FOR UPDATE`,
        [
          data.accountIds && data.accountIds.length ? data.accountIds : null,
          data.accountType && data.accountType !== "ANY" ? data.accountType : null,
          data.ownershipStructure && data.ownershipStructure !== "ANY" ? data.ownershipStructure : null,
        ],
      );
      const { rows: correctedRows } = await c.query(
        `SELECT DISTINCT (detail->>'trustAccountId')::integer AS id
         FROM fee_audit
         WHERE action='fictional_legacy_trust_fees_corrected' AND detail ? 'trustAccountId'`,
      );
      const protectedLegacyIds = new Set<number>(correctedRows.map(r => Number(r.id)).filter(Number.isInteger));

      let enrolledCount = 0;
      let upgradedCount = 0;
      let retriedUnpaidCount = 0;
      const results: FeeAssessment[] = [];

      for (const account of targetAccounts) {
        if (account.maintenance_fee_exempt) continue;
        if ((!data.accountIds || !data.accountIds.length) && protectedLegacyIds.has(account.id)) continue;

        let schedule = defaultSchedule;
        if (!data.scheduleId && data.useStructureRules !== false) {
          const rule = await this.matchStructureRule(c, account.account_type, account.ownership_structure);
          if (rule?.exempt_by_default) continue;
          if (rule?.schedule_id) {
            const preferredFunding = data.funding ?? (rule.funding_override !== "inherit" ? rule.funding_override : undefined);
            schedule = await this.resolveTargetSchedule(c, settings, rule.schedule_id, preferredFunding, account);
          }
        }

        const { rows: [currentEnrollment] } = await c.query(
          "SELECT * FROM fee_enrollments WHERE account_id=$1 AND state<>'ended' FOR UPDATE",
          [account.id],
        );

        const openingDate = billingToday(account.created_at ? new Date(account.created_at) : this.now());
        const defaultFirstDate = data.firstChargeDate
          ? data.firstChargeDate
          : data.backfillFromOpening
            ? (settings.charge_on_opening_day ? openingDate : periodDate(openingDate, 1))
            : (settings.charge_on_opening_day ? this.today() : periodDate(this.today(), 1));

        let activeEnrollment: EnrollmentRow | null = null;

        if (currentEnrollment) {
          const { rows: [currentSchedule] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [currentEnrollment.schedule_id]);
          if (currentEnrollment.state === "offered") {
            let safeDate = defaultFirstDate;
            const earliest = await this.earliestAvailableStart(c, account.id);
            if (earliest && safeDate < earliest) safeDate = earliest;
            const acceptedAt = this.acceptedAtForFirstCharge(safeDate);
            const { rows: [updated] } = await c.query(
              `UPDATE fee_enrollments
               SET state='active', schedule_id=$2, first_charge_date=$3, next_period=0, accepted_at=$4, accepted_by=$5
               WHERE id=$1 RETURNING *`,
              [currentEnrollment.id, schedule.id, safeDate, acceptedAt, account.user_id],
            );
            activeEnrollment = updated;
            enrolledCount++;
            await this.audit(c, actor, "mandatory_maintenance_enforced", {
              accountId: account.id, previousState: "offered", scheduleId: schedule.id, funding: schedule.funding, firstChargeDate: safeDate,
            }, updated.id);
          } else if (
            currentEnrollment.state === "active" &&
            data.upgradeExistingCashOnly &&
            currentSchedule &&
            currentSchedule.id !== schedule.id &&
            ((currentSchedule.funding !== "fee_overdraft" && schedule.funding === "fee_overdraft") || data.scheduleId !== undefined || data.funding !== undefined)
          ) {
            let nextDate = scheduledPeriodDate(currentEnrollment.first_charge_date, currentEnrollment.next_period, currentSchedule.billing_frequency);
            const earliest = await this.earliestAvailableStart(c, account.id);
            if (earliest && nextDate < earliest) nextDate = earliest;
            await c.query("UPDATE fee_enrollments SET state='ended' WHERE id=$1", [currentEnrollment.id]);
            const acceptedAt = this.acceptedAtForFirstCharge(nextDate);
            const { rows: [created] } = await c.query(
              `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
               VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
              [account.id, account.user_id, schedule.id, nextDate, acceptedAt],
            );
            activeEnrollment = created;
            upgradedCount++;
            await this.audit(c, actor, "enrollment_upgraded_to_maintenance", {
              accountId: account.id, previousEnrollmentId: currentEnrollment.id, previousScheduleId: currentSchedule.id,
              newScheduleId: schedule.id, funding: schedule.funding, nextChargeDate: nextDate,
            }, created.id);

            if (schedule.funding === "fee_overdraft" && data.runImmediately && settings.enabled) {
              const { rows: unpaid } = await c.query(
                `UPDATE fee_assessments
                 SET funding='fee_overdraft'
                 WHERE account_id=$1 AND enrollment_id=$2 AND kind='monthly' AND status='unpaid'
                 RETURNING *`,
                [account.id, currentEnrollment.id],
              );
              for (const assessment of unpaid) {
                const settled = await this.settle(c, currentEnrollment, assessment, actor, schedule.currency || "CAD");
                results.push(settled);
                if (settled.status === "paid") retriedUnpaidCount++;
              }
            }
          } else if (currentEnrollment.state === "paused" && data.includePausedOrEnded) {
            const nextPeriod = Math.max(currentEnrollment.next_period, firstPeriodOnOrAfter(currentEnrollment.first_charge_date, this.today(), currentSchedule?.billing_frequency));
            const { rows: [resumed] } = await c.query(
              "UPDATE fee_enrollments SET state='active', next_period=$2 WHERE id=$1 RETURNING *",
              [currentEnrollment.id, nextPeriod],
            );
            activeEnrollment = resumed;
            enrolledCount++;
            await this.audit(c, actor, "enrollment_active", { previousState: "paused", nextPeriod, enforced: true }, resumed.id);
          } else if (currentEnrollment.state === "active") {
            activeEnrollment = currentEnrollment;
          }
        } else {
          const { rows: priorEnded } = await c.query(
            "SELECT id FROM fee_enrollments WHERE account_id=$1 AND state='ended' LIMIT 1",
            [account.id],
          );
          if (priorEnded.length && !data.includePausedOrEnded) continue;
          let safeDate = defaultFirstDate;
          const earliest = await this.earliestAvailableStart(c, account.id);
          if (earliest && safeDate < earliest) safeDate = earliest;
          const acceptedAt = this.acceptedAtForFirstCharge(safeDate);
          const { rows: [created] } = await c.query(
            `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
             VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
            [account.id, account.user_id, schedule.id, safeDate, acceptedAt],
          );
          activeEnrollment = created;
          enrolledCount++;
          await this.audit(c, actor, "mandatory_maintenance_enforced", {
            accountId: account.id, scheduleId: schedule.id, funding: schedule.funding, firstChargeDate: safeDate,
            backfillFromOpening: data.backfillFromOpening,
          }, created.id);
        }

        if (activeEnrollment && data.runImmediately && settings.enabled) {
          const { rows: [activeSchedule] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [activeEnrollment.schedule_id]);
          if (activeSchedule) {
            if (activeSchedule.funding === "fee_overdraft") {
              const { rows: unpaid } = await c.query(
                `UPDATE fee_assessments
                 SET funding='fee_overdraft'
                 WHERE account_id=$1 AND enrollment_id=$2 AND kind='monthly' AND status='unpaid'
                 RETURNING *`,
                [account.id, activeEnrollment.id],
              );
              for (const assessment of unpaid) {
                const settled = await this.settle(c, activeEnrollment, assessment, actor, activeSchedule.currency || "CAD");
                results.push(settled);
                if (settled.status === "paid") retriedUnpaidCount++;
              }
            }
            const dueAssessments = await this.settleEnrollmentDuePeriods(c, activeEnrollment, activeSchedule, actor);
            results.push(...dueAssessments);
          }
        }
      }

      if (enrolledCount || upgradedCount || results.length || actor !== "system_startup") {
        await this.audit(c, actor, "bulk_maintenance_enforced", {
          enrolledCount,
          upgradedCount,
          retriedUnpaidCount,
          assessmentsPosted: results.length,
          scheduleId: defaultSchedule.id,
          funding: defaultSchedule.funding,
          backfillFromOpening: data.backfillFromOpening,
        });
      }

      return { enrolledCount, upgradedCount, retriedUnpaidCount, results };
    });
  }

  async controlAccountMaintenance(accountId: number, input: unknown) {
    const data = accountMaintenanceControlInput.parse(input);
    const reason = data.reason || "Administrator updated account maintenance fee control";
    return this.atomic(async c => {
      const { rows: [account] } = await c.query("SELECT * FROM accounts WHERE id=$1 FOR UPDATE", [accountId]);
      if (!account) throw new FeeError("Account not found", 404);
      const settings = await this.readSettings(c);
      const { rows: [currentEnrollment] } = await c.query(
        "SELECT * FROM fee_enrollments WHERE account_id=$1 AND state<>'ended' FOR UPDATE",
        [accountId],
      );

      if (data.action === "set_structure") {
        const nextStructure = data.ownershipStructure ? data.ownershipStructure.trim() : null;
        await c.query("UPDATE accounts SET ownership_structure=$2 WHERE id=$1", [accountId, nextStructure]);
        await this.audit(c, "admin", "account_structure_updated", { accountId, ownershipStructure: nextStructure, reason });
        return { accountId, action: "set_structure", ownershipStructure: nextStructure, assessments: [] as FeeAssessment[] };
      }

      if (data.action === "exempt") {
        await c.query("UPDATE accounts SET maintenance_fee_exempt=TRUE WHERE id=$1", [accountId]);
        if (currentEnrollment) {
          await c.query("UPDATE fee_enrollments SET state='ended' WHERE id=$1", [currentEnrollment.id]);
        }
        await this.audit(c, "admin", "account_maintenance_exempted", { accountId, reason }, currentEnrollment?.id);
        return { accountId, maintenanceFeeExempt: true, action: "exempt", assessments: [] as FeeAssessment[] };
      }

      if (data.action === "unexempt") {
        await c.query("UPDATE accounts SET maintenance_fee_exempt=FALSE WHERE id=$1", [accountId]);
        await this.audit(c, "admin", "account_maintenance_unexempted", { accountId, reason });
        if (!currentEnrollment && (settings.enforce_all_accounts || data.scheduleId || data.funding)) {
          const schedule = await this.resolveTargetSchedule(c, settings, data.scheduleId, data.funding, account);
          let firstChargeDate = data.firstChargeDate || (settings.charge_on_opening_day ? this.today() : periodDate(this.today(), 1));
          const earliest = await this.earliestAvailableStart(c, accountId);
          if (earliest && firstChargeDate < earliest) firstChargeDate = earliest;
          const acceptedAt = this.acceptedAtForFirstCharge(firstChargeDate);
          const { rows: [created] } = await c.query(
            `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
             VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
            [account.id, account.user_id, schedule.id, firstChargeDate, acceptedAt],
          );
          await this.audit(c, "admin", "mandatory_maintenance_enforced", { accountId, scheduleId: schedule.id, funding: schedule.funding, firstChargeDate }, created.id);
          const assessments = settings.enabled && firstChargeDate <= this.today()
            ? await this.settleEnrollmentDuePeriods(c, created, schedule, "admin")
            : [];
          return { accountId, maintenanceFeeExempt: false, action: "unexempt", enrollment: camel(created), assessments };
        }
        return { accountId, maintenanceFeeExempt: false, action: "unexempt", assessments: [] as FeeAssessment[] };
      }

      if (data.action === "pause") {
        if (!currentEnrollment || currentEnrollment.state !== "active") {
          throw new FeeError("Only an active maintenance enrollment can be paused", 409);
        }
        const { rows: [updated] } = await c.query("UPDATE fee_enrollments SET state='paused' WHERE id=$1 RETURNING *", [currentEnrollment.id]);
        await this.audit(c, "admin", "enrollment_paused", { accountId, previousState: currentEnrollment.state, reason }, updated.id);
        return { accountId, action: "pause", enrollment: camel(updated), assessments: [] as FeeAssessment[] };
      }

      if (data.action === "resume") {
        if (!currentEnrollment || currentEnrollment.state !== "paused") {
          throw new FeeError("Only a paused maintenance enrollment can be resumed", 409);
        }
        const { rows: [sch] } = await c.query("SELECT billing_frequency FROM fee_schedules WHERE id=$1", [currentEnrollment.schedule_id]);
        const nextPeriod = Math.max(currentEnrollment.next_period, firstPeriodOnOrAfter(currentEnrollment.first_charge_date, this.today(), sch?.billing_frequency));
        const { rows: [updated] } = await c.query("UPDATE fee_enrollments SET state='active', next_period=$2 WHERE id=$1 RETURNING *", [currentEnrollment.id, nextPeriod]);
        await this.audit(c, "admin", "enrollment_active", { accountId, previousState: "paused", nextPeriod, reason }, updated.id);
        return { accountId, action: "resume", enrollment: camel(updated), assessments: [] as FeeAssessment[] };
      }

      if (data.action === "enroll_or_update") {
        await c.query("UPDATE accounts SET maintenance_fee_exempt=FALSE WHERE id=$1", [accountId]);
        const schedule = await this.resolveTargetSchedule(c, settings, data.scheduleId, data.funding, account);
        const openingDate = billingToday(account.created_at ? new Date(account.created_at) : this.now());
        let firstChargeDate = data.firstChargeDate
          ? data.firstChargeDate
          : data.backfillFromOpening
            ? (settings.charge_on_opening_day ? openingDate : periodDate(openingDate, 1))
            : currentEnrollment
              ? scheduledPeriodDate(currentEnrollment.first_charge_date, currentEnrollment.next_period, schedule.billing_frequency)
              : (settings.charge_on_opening_day ? this.today() : periodDate(this.today(), 1));

        if (currentEnrollment) {
          await c.query("UPDATE fee_enrollments SET state='ended' WHERE id=$1", [currentEnrollment.id]);
        }
        const earliest = await this.earliestAvailableStart(c, accountId);
        if (earliest && firstChargeDate < earliest) firstChargeDate = earliest;
        const acceptedAt = this.acceptedAtForFirstCharge(firstChargeDate);
        const { rows: [created] } = await c.query(
          `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
           VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
          [account.id, account.user_id, schedule.id, firstChargeDate, acceptedAt],
        );
        await this.audit(c, "admin", "account_maintenance_configured", {
          accountId, scheduleId: schedule.id, funding: schedule.funding, firstChargeDate, reason,
        }, created.id);
        const assessments = settings.enabled && firstChargeDate <= this.today()
          ? await this.settleEnrollmentDuePeriods(c, created, schedule, "admin")
          : [];
        return { accountId, action: "enroll_or_update", enrollment: camel(created), assessments };
      }

      // action === "charge_now"
      if (account.maintenance_fee_exempt) {
        throw new FeeError("Account is exempt from maintenance fees. Re-enable maintenance before charging.", 409);
      }
      if (!settings.enabled) {
        await c.query("UPDATE fee_settings SET enabled=TRUE WHERE id=1");
        await this.audit(c, "admin", "processing_settings", { enabled: true, reason: "Enabled for immediate maintenance charge" });
      }
      let targetEnrollment = currentEnrollment;
      let schedule: any = null;
      if (!targetEnrollment) {
        schedule = await this.resolveTargetSchedule(c, settings, data.scheduleId, data.funding, account);
        let firstChargeDate = this.today();
        const earliest = await this.earliestAvailableStart(c, accountId);
        if (earliest && firstChargeDate < earliest) firstChargeDate = earliest;
        const acceptedAt = this.acceptedAtForFirstCharge(firstChargeDate);
        const { rows: [created] } = await c.query(
          `INSERT INTO fee_enrollments(account_id,user_id,schedule_id,state,first_charge_date,next_period,accepted_at,accepted_by)
           VALUES($1,$2,$3,'active',$4,0,$5,$2) RETURNING *`,
          [account.id, account.user_id, schedule.id, firstChargeDate, acceptedAt],
        );
        targetEnrollment = created;
        await this.audit(c, "admin", "mandatory_maintenance_enforced", { accountId, scheduleId: schedule.id, funding: schedule.funding, firstChargeDate }, created.id);
      } else {
        if (targetEnrollment.state === "offered") {
          const acceptedAt = this.acceptedAtForFirstCharge(targetEnrollment.first_charge_date);
          const { rows: [activated] } = await c.query(
            "UPDATE fee_enrollments SET state='active', accepted_at=$2, accepted_by=$3 WHERE id=$1 RETURNING *",
            [targetEnrollment.id, acceptedAt, account.user_id],
          );
          targetEnrollment = activated;
        } else if (targetEnrollment.state === "paused") {
          throw new FeeError("Resume this paused enrollment before charging a fee", 409);
        }
        const { rows: [sch] } = await c.query("SELECT * FROM fee_schedules WHERE id=$1", [data.scheduleId ?? targetEnrollment.schedule_id]);
        schedule = sch;
      }

      const assessments: FeeAssessment[] = [];
      if (schedule.funding === "fee_overdraft") {
        const { rows: unpaid } = await c.query(
          `UPDATE fee_assessments SET funding='fee_overdraft'
           WHERE account_id=$1 AND kind='monthly' AND status='unpaid' RETURNING *`,
          [accountId],
        );
        for (const a of unpaid) {
          assessments.push(await this.settle(c, targetEnrollment!, a, "admin", schedule.currency || "CAD"));
        }
      }
      assessments.push(...await this.settleEnrollmentDuePeriods(c, targetEnrollment!, schedule, "admin"));
      if (assessments.length === 0) {
        const { rows: [latestEnrollment] } = await c.query("SELECT * FROM fee_enrollments WHERE id=$1 FOR UPDATE", [targetEnrollment!.id]);
        const p = latestEnrollment.next_period;
        const { rows: [assessment] } = await c.query(
          `INSERT INTO fee_assessments(enrollment_id,account_id,period,due_date,components,total,status,funding)
           VALUES($1,$2,$3,$4,$5::jsonb,$6,'unpaid',$7) ON CONFLICT(enrollment_id,period) DO NOTHING RETURNING *`,
          [latestEnrollment.id, accountId, p, this.today(), JSON.stringify(schedule.components), schedule.total, schedule.funding],
        );
        if (assessment) {
          assessments.push(await this.settle(c, latestEnrollment, assessment, "admin", schedule.currency || "CAD"));
          await c.query("UPDATE fee_enrollments SET next_period=$2 WHERE id=$1", [latestEnrollment.id, p + 1]);
        }
      }
      return { accountId, action: "charge_now", assessments };
    });
  }

  async initializeMandatoryMaintenanceOnBoot(): Promise<void> {
    const shouldEnforce = await this.atomic(async c => {
      const { rows: initialized } = await c.query(
        "SELECT id FROM fee_audit WHERE action='mandatory_maintenance_policy_initialized' LIMIT 1",
      );
      if (!initialized.length) {
        const { rows: [overdraftSchedule] } = await c.query(
          "SELECT id FROM fee_schedules WHERE funding='fee_overdraft' ORDER BY version DESC LIMIT 1",
        );
        await c.query(
          `UPDATE fee_settings
           SET enabled=TRUE,
               enforce_all_accounts=TRUE,
               allow_overdraft=TRUE,
               auto_enroll_new_accounts=TRUE,
               charge_on_opening_day=TRUE,
               default_schedule_id=COALESCE($1, default_schedule_id)
           WHERE id=1`,
          [overdraftSchedule?.id ?? null],
        );
        await this.audit(c, "system", "mandatory_maintenance_policy_initialized", {
          enabled: true,
          enforceAllAccounts: true,
          allowOverdraft: true,
          autoEnrollNewAccounts: true,
          chargeOnOpeningDay: true,
          defaultScheduleId: overdraftSchedule?.id ?? null,
        });
      }
      const settings = await this.readSettings(c);
      return settings.enabled && settings.enforce_all_accounts;
    });

    if (shouldEnforce) {
      await this.enforceAccounts("system_startup", {
        backfillFromOpening: true,
        upgradeExistingCashOnly: true,
        includePausedOrEnded: false,
        runImmediately: true,
        confirmed: true,
      });
    }
  }

  async payUnpaidFees(userId: number, paymentAccountId: number, assessmentId?: number) {
    return this.atomic(async c => {
      const { rows: [u] } = await c.query("SELECT id, account_frozen, debt_clearance_required FROM users WHERE id=$1 FOR UPDATE", [userId]);
      if (!u) throw new FeeError("Client not found", 404);
      if (u.account_frozen) throw new FeeError("Account profile is frozen", 403);

      const { rows: [paymentAccount] } = await c.query(
        "SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [paymentAccountId, userId],
      );
      if (!paymentAccount) throw new FeeError("Payment account not found", 404);
      if (paymentAccount.is_frozen) throw new FeeError("Selected payment account is frozen", 403);

      const availCents = availableCashCents(paymentAccount.balance);
      if (availCents === null) throw new FeeError("Payment account balance is not a finite decimal", 409);

      const { rows: unpaidRows } = await c.query(
        `SELECT f.*
         FROM fee_assessments f
         JOIN accounts a ON a.id = f.account_id
         WHERE a.user_id = $1
           AND f.status = 'unpaid'
           AND ($2::integer IS NULL OR f.id = $2)
         ORDER BY f.id
         FOR UPDATE OF f`,
        [userId, assessmentId ?? null],
      );
      if (unpaidRows.length === 0) {
        throw new FeeError("There are no unpaid fee assessments to settle.", 400);
      }

      const totalCents = unpaidRows.reduce((sum, r) => sum + moneyToCents(String(r.total)), 0n);
      if (totalCents <= 0n) {
        throw new FeeError("Unpaid fee balance is already settled.", 400);
      }
      if (availCents < totalCents) {
        throw new FeeError(`Insufficient available cash in selected account (${centsToMoney(totalCents)} required).`, 400);
      }

      const totalFormatted = centsToMoney(totalCents);
      await c.query("UPDATE accounts SET balance = balance - $2::numeric WHERE id = $1", [paymentAccountId, totalFormatted]);

      const assessmentIds = unpaidRows.map(r => Number(r.id));
      const accCurrency = String(paymentAccount.currency || "CAD");
      const { rows: [txn] } = await c.query(
        `INSERT INTO transactions(from_account_id, amount, description, transaction_type, status, is_demo)
         VALUES($1, $2, $3, 'fee', 'completed', false)
         RETURNING id`,
        [
          paymentAccountId,
          totalFormatted,
          `${accCurrency} self-service fee settlement · ${unpaidRows.length} assessment(s) (${assessmentIds.join(",")})`,
        ],
      );
      await c.query("SELECT record_cash_posting($1::integer, $2::integer)", [txn.id, paymentAccountId]);

      await c.query(
        `UPDATE fee_assessments
         SET status = 'paid', reason = NULL, transaction_id = $2
         WHERE id = ANY($1::integer[])`,
        [assessmentIds, txn.id],
      );

      for (const row of unpaidRows) {
        await this.audit(
          c,
          `client:${userId}`,
          "assessment_paid",
          {
            total: row.total,
            transactionId: txn.id,
            paymentAccountId,
            kind: row.kind,
            selfService: true,
          },
          row.enrollment_id ?? undefined,
          row.id,
          row.contract_id ?? undefined,
        );
      }

      const { rows: [owedRow] } = await c.query(
        `SELECT
           (SELECT COALESCE(SUM(GREATEST(-a.balance,0)),0) FROM accounts a WHERE a.user_id=$1) +
           (SELECT COALESCE(SUM(f.total),0) FROM fee_assessments f JOIN accounts a ON a.id=f.account_id
             WHERE a.user_id=$1 AND f.status='unpaid') AS owed`,
        [userId],
      );
      const remainingOwed = String(owedRow?.owed ?? "0");
      if (u.debt_clearance_required && Number(remainingOwed) <= 0) {
        await c.query("UPDATE users SET debt_payment_confirmed_at = COALESCE(debt_payment_confirmed_at, NOW()) WHERE id = $1", [userId]);
      }

      return {
        ok: true,
        transactionId: Number(txn.id),
        paidCount: unpaidRows.length,
        paidTotal: totalFormatted,
        remainingOwed: centsToMoney(moneyToCents(remainingOwed)),
      };
    });
  }
}

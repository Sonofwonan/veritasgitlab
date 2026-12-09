import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  CircleDollarSign,
  Clock3,
  Edit3,
  FilePlus2,
  Layers,
  Loader2,
  Plus,
  Receipt,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  BILLING_FREQUENCIES,
  BILLING_TIME_ZONE,
  CONTRACT_INTERACTIONS,
  CONTRACT_PRICING_MODELS,
  CONTRACT_TYPES,
  DEFAULT_FEE_COMPONENTS,
  DEFAULT_FEE_TERMS,
  FEE_ACCOUNT_TYPE_OPTIONS,
  FEE_CATEGORIES,
  FEE_CURRENCIES,
  FEE_OWNERSHIP_STRUCTURE_OPTIONS,
  MANAGEMENT_TERMS,
  OVERDRAFT_FEE_TERMS,
  billingToday,
  formatCAD,
  formatFeeMoney,
  managementDueDate,
  validateBillingDate,
  type BillingFrequency,
  type ContractPricingInteraction,
  type ContractPricingModel,
  type ContractType,
  type EnforceAccountsResult,
  type FeeAssessment,
  type FeeCategory,
  type FeeComponent,
  type FeeEnrollment,
  type FeeOverviewAccount,
  type FeeSchedule,
  type FeeStructureRule,
  type ManagementContract,
  type ManagementContractTemplate,
} from "@shared/fees";
import { useAdminFeeAction, useAdminFees, useFeePreview } from "@/hooks/use-fees";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { accountLabel } from "@shared/account-display";

const inputClass =
  "vw-input min-h-10 w-full border-0 border-b border-white/25 bg-transparent px-0 text-sm text-white placeholder:text-white/30 focus-visible:ring-0 focus-visible:ring-offset-0";

const selectClass =
  "mt-1 w-full border-b border-slate-600 bg-slate-900 py-2 text-xs text-white focus:outline-none";

function dateLabel(value: string | null | undefined) {
  if (!value) return "Not scheduled";
  const parsed = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric" });
}

function titleCaseEnum(value: string | null | undefined) {
  if (!value) return "";
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const MONEY_REGEX = /^(0|[1-9]\d{0,5})(\.\d{1,2})?$/;
const OPTIONAL_LARGE_MONEY_REGEX = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;
const RATE_REGEX = /^(0|[1-9]\d?)(\.\d{1,2})?$|^100(\.0{1,2})?$/;

type ConfirmAction = {
  path: string;
  body?: unknown;
  method?: "POST" | "PATCH" | "DELETE";
  title: string;
  consequence: string;
  requireReason?: boolean;
} | null;

export function AdminFees({ adminKey }: { adminKey: string }) {
  const fees = useAdminFees(adminKey);
  const preview = useFeePreview(adminKey);
  const action = useAdminFeeAction(adminKey);

  // ── Schedule Builder ────────────────────────────────────────────────────────
  const [schedule, setSchedule] = useState<{
    name: string;
    feeCategory: FeeCategory;
    billingFrequency: BillingFrequency;
    currency: string;
    waiveIfBalanceAbove: string;
    gracePeriodCycles: number;
    components: FeeComponent[];
    terms: string;
    funding: "cash_only" | "fee_overdraft";
  }>({
    name: "Monthly service fee schedule",
    feeCategory: "maintenance",
    billingFrequency: "monthly",
    currency: "CAD",
    waiveIfBalanceAbove: "",
    gracePeriodCycles: 0,
    components: DEFAULT_FEE_COMPONENTS.map((item) => ({ ...item })),
    terms: DEFAULT_FEE_TERMS,
    funding: "cash_only",
  });

  // Inline schedule edit state
  const [editingScheduleId, setEditingScheduleId] = useState<number | null>(null);
  const [editScheduleDraft, setEditScheduleDraft] = useState<{
    name: string;
    feeCategory: FeeCategory;
    billingFrequency: BillingFrequency;
    currency: string;
    waiveIfBalanceAbove: string;
    gracePeriodCycles: number;
    funding: "cash_only" | "fee_overdraft";
    components: FeeComponent[];
    terms: string;
    applyToExistingEnrollments: boolean;
    reason: string;
  } | null>(null);

  // ── Offer Form ──────────────────────────────────────────────────────────────
  const [selectedSchedule, setSelectedSchedule] = useState("");
  const [accountId, setAccountId] = useState("");
  const [firstChargeDate, setFirstChargeDate] = useState("");
  const [servicesConfirmed, setServicesConfirmed] = useState(false);

  // ── Confirmation Modal & Status ─────────────────────────────────────────────
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [reason, setReason] = useState("");
  const [openTerms, setOpenTerms] = useState<number | null>(null);
  const [operationError, setOperationError] = useState("");
  const [runResults, setRunResults] = useState<FeeAssessment[] | null>(null);
  const [enforceResult, setEnforceResult] = useState<EnforceAccountsResult | null>(null);

  // ── Global Settings & Targeted Enforcement ──────────────────────────────────
  const [wireFeeDraft, setWireFeeDraft] = useState("");
  const [setupFeeDraft, setSetupFeeDraft] = useState("");
  const [enforceAccountType, setEnforceAccountType] = useState("ANY");
  const [enforceStructure, setEnforceStructure] = useState("ANY");
  const [useStructureRulesOnEnforce, setUseStructureRulesOnEnforce] = useState(true);
  const [upgradeExistingCashOnly, setUpgradeExistingCashOnly] = useState(true);
  const [backfillFromOpening, setBackfillFromOpening] = useState(true);
  const [includePausedOrEnded, setIncludePausedOrEnded] = useState(false);

  // ── Structure Rules Matrix State ────────────────────────────────────────────
  const [editingRuleId, setEditingRuleId] = useState<number | null>(null);
  const [ruleDraft, setRuleDraft] = useState<{
    ruleName: string;
    accountType: string;
    ownershipStructure: string;
    scheduleId: string;
    managementTemplateId: string;
    fundingOverride: "inherit" | "cash_only" | "fee_overdraft";
    exemptByDefault: boolean;
    autoOfferManagement: boolean;
    waiveBalanceThreshold: string;
    gracePeriodCycles: number;
    wireFeeAmount: string;
    setupFeeAmount: string;
    priority: number;
    isActive: boolean;
  }>({
    ruleName: "",
    accountType: "ANY",
    ownershipStructure: "ANY",
    scheduleId: "",
    managementTemplateId: "",
    fundingOverride: "inherit",
    exemptByDefault: false,
    autoOfferManagement: false,
    waiveBalanceThreshold: "",
    gracePeriodCycles: 0,
    wireFeeAmount: "",
    setupFeeAmount: "",
    priority: 10,
    isActive: true,
  });

  // ── One-time / Custom Charge Form ───────────────────────────────────────────
  const [customCharge, setCustomCharge] = useState<{
    accountId: string;
    feeCategory: FeeCategory;
    title: string;
    description: string;
    amount: string;
    funding: "cash_only" | "fee_overdraft";
    reason: string;
  }>({
    accountId: "",
    feeCategory: "wire_transfer",
    title: "",
    description: "",
    amount: "45.00",
    funding: "fee_overdraft",
    reason: "",
  });

  // ── Management Templates & Offers & Contract Editor ─────────────────────────
  const [editingTemplateId, setEditingTemplateId] = useState<number | null>(null);
  const [templateDraft, setTemplateDraft] = useState<{
    name: string;
    contractType: ContractType;
    accountTypeFilter: string;
    ownershipStructureFilter: string;
    pricingModel: ContractPricingModel;
    billingFrequency: "monthly" | "quarterly" | "annual";
    annualMinimum: string;
    annualRatePercent: string;
    funding: "cash_only" | "fee_overdraft";
    pricingInteraction: ContractPricingInteraction;
    currency: string;
    terms: string;
    isActive: boolean;
  }>({
    name: "",
    contractType: "discretionary_aum",
    accountTypeFilter: "ANY",
    ownershipStructureFilter: "ANY",
    pricingModel: "greater_of_aum_or_min",
    billingFrequency: "annual",
    annualMinimum: "381.00",
    annualRatePercent: "1.7",
    funding: "fee_overdraft",
    pricingInteraction: "additive",
    currency: "CAD",
    terms: MANAGEMENT_TERMS,
    isActive: true,
  });

  const [managementAccount, setManagementAccount] = useState("");
  const [openingDate, setOpeningDate] = useState("2025-01-01");
  const [annualMinimum, setAnnualMinimum] = useState("381.00");
  const [annualRate, setAnnualRate] = useState("1.7");
  const [contractType, setContractType] = useState<ContractType>("discretionary_aum");
  const [pricingModel, setPricingModel] = useState<ContractPricingModel>("greater_of_aum_or_min");
  const [contractFrequency, setContractFrequency] = useState<"monthly" | "quarterly" | "annual">("annual");
  const [contractFunding, setContractFunding] = useState<"cash_only" | "fee_overdraft">("fee_overdraft");
  const [pricingInteraction, setPricingInteraction] = useState<ContractPricingInteraction>("additive");
  const [contractCurrency, setContractCurrency] = useState("CAD");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [autoActivateContract, setAutoActivateContract] = useState(false);
  const [managementTerms, setManagementTerms] = useState(MANAGEMENT_TERMS);
  const [managementEligibility, setManagementEligibility] = useState(false);

  const [editingContractId, setEditingContractId] = useState<number | null>(null);
  const [editContractDraft, setEditContractDraft] = useState<{
    contractType: ContractType;
    pricingModel: ContractPricingModel;
    billingFrequency: "monthly" | "quarterly" | "annual";
    annualMinimum: string;
    annualRatePercent: string;
    funding: "cash_only" | "fee_overdraft";
    pricingInteraction: ContractPricingInteraction;
    currency: string;
    terms: string;
    reason: string;
  } | null>(null);

  const [valuationInputs, setValuationInputs] = useState<
    Record<number, { aum: string; evidence: string; period: string }>
  >({});

  // ── Coverage Filters & Per-Row Controls ─────────────────────────────────────
  const [coverageFilter, setCoverageFilter] = useState<"all" | "active" | "unenrolled" | "overdraft" | "exempt">(
    "all",
  );
  const [coverageSearch, setCoverageSearch] = useState("");
  const [rowScheduleOverrides, setRowScheduleOverrides] = useState<Record<number, string>>({});

  const total = useMemo(
    () => schedule.components.reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    [schedule.components],
  );
  const overview = fees.data;
  const nameForAccount = (id: number) => {
    const account = overview?.accounts.find((account) => account.id === id);
    return account ? accountLabel(account) : "Account details unavailable";
  };
  const mutationBusy = action.isPending;
  const minDate = (() => {
    const date = new Date(`${billingToday()}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
  })();

  const submitAction = async (
    path: string,
    body?: unknown,
    method: "POST" | "PATCH" | "DELETE" = "POST",
  ) => {
    setOperationError("");
    try {
      const result = await action.mutateAsync({ path, body, method });
      return result;
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : "The fee request could not be completed.");
      return null;
    }
  };
  const askConfirm = (next: NonNullable<ConfirmAction>) => {
    setReason("");
    setConfirmAction(next);
    setOperationError("");
  };
  const needsModalReason = (item: NonNullable<ConfirmAction>) =>
    Boolean(item.requireReason) ||
    ["retry", "waive", "refund"].some((actionName) => item.path.endsWith(`/${actionName}`));

  const runConfirmedAction = async (bodyOverride?: unknown) => {
    if (!confirmAction) return;
    if (needsModalReason(confirmAction) && reason.trim().length < 3) {
      setOperationError("Enter a clear reason before continuing.");
      return;
    }
    const result = await submitAction(
      confirmAction.path,
      bodyOverride ?? confirmAction.body,
      confirmAction.method ?? "POST",
    );
    if (result !== null) {
      if (confirmAction.path === "/run") {
        const maybeResults = (result as { results?: FeeAssessment[] })?.results;
        setRunResults(Array.isArray(maybeResults) ? maybeResults : []);
      }
      if (confirmAction.path === "/enforce-all" || confirmAction.path.includes("/structure-rules/")) {
        if ((result as EnforceAccountsResult)?.results) {
          setEnforceResult(result as EnforceAccountsResult);
        }
      }
      if (
        confirmAction.method === "DELETE" &&
        confirmAction.path.startsWith("/schedules/") &&
        confirmAction.path.endsWith(`/${selectedSchedule}`)
      ) {
        setSelectedSchedule("");
      }
      setConfirmAction(null);
      setReason("");
    }
  };

  if (fees.isLoading || preview.isLoading) {
    return (
      <section className="mt-5 space-y-4" aria-label="Loading service fees">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-28 animate-pulse border border-slate-700 bg-slate-800/40" />
        ))}
      </section>
    );
  }
  if (fees.isError || !overview) {
    return (
      <div className="mt-5 border border-rose-400/25 bg-rose-400/5 p-6 text-slate-200">
        <p className="font-semibold">Fee records could not be loaded.</p>
        <p className="mt-1 text-sm text-slate-400">
          No changes have been made. Try again to retrieve the current service-fee ledger.
        </p>
        <Button
          variant="outline"
          className="mt-4 border-slate-600 text-white"
          onClick={() => {
            void fees.refetch();
            void preview.refetch();
          }}
        >
          <RefreshCw className="mr-2 h-4 w-4" /> Retry
        </Button>
      </div>
    );
  }

  const structureRules: FeeStructureRule[] = overview.structureRules ?? [];
  const managementTemplates: ManagementContractTemplate[] = overview.managementTemplates ?? [];

  const startEditSchedule = (s: FeeSchedule) => {
    setEditingScheduleId(s.id);
    setEditScheduleDraft({
      name: s.name,
      feeCategory: s.feeCategory ?? "maintenance",
      billingFrequency: s.billingFrequency ?? "monthly",
      currency: s.currency || "CAD",
      waiveIfBalanceAbove: s.waiveIfBalanceAbove ?? "",
      gracePeriodCycles: s.gracePeriodCycles ?? 0,
      funding: s.funding ?? "cash_only",
      components: s.components.map((c) => ({ ...c })),
      terms: s.terms,
      applyToExistingEnrollments: true,
      reason: "",
    });
  };

  const startEditRule = (rule: FeeStructureRule) => {
    setEditingRuleId(rule.id);
    setRuleDraft({
      ruleName: rule.ruleName,
      accountType: rule.accountType,
      ownershipStructure: rule.ownershipStructure,
      scheduleId: rule.scheduleId ? String(rule.scheduleId) : "",
      managementTemplateId: rule.managementTemplateId ? String(rule.managementTemplateId) : "",
      fundingOverride: rule.fundingOverride,
      exemptByDefault: rule.exemptByDefault,
      autoOfferManagement: rule.autoOfferManagement,
      waiveBalanceThreshold: rule.waiveBalanceThreshold ?? "",
      gracePeriodCycles: rule.gracePeriodCycles ?? 0,
      wireFeeAmount: rule.wireFeeAmount ?? "",
      setupFeeAmount: rule.setupFeeAmount ?? "",
      priority: rule.priority,
      isActive: rule.isActive,
    });
  };

  const resetRuleDraft = () => {
    setEditingRuleId(null);
    setRuleDraft({
      ruleName: "",
      accountType: "ANY",
      ownershipStructure: "ANY",
      scheduleId: "",
      managementTemplateId: "",
      fundingOverride: "inherit",
      exemptByDefault: false,
      autoOfferManagement: false,
      waiveBalanceThreshold: "",
      gracePeriodCycles: 0,
      wireFeeAmount: "",
      setupFeeAmount: "",
      priority: 10,
      isActive: true,
    });
  };

  const loadTemplateIntoOffer = (tplId: string) => {
    setSelectedTemplateId(tplId);
    const tpl = managementTemplates.find((t) => String(t.id) === tplId);
    if (!tpl) return;
    setContractType(tpl.contractType);
    setPricingModel(tpl.pricingModel);
    setContractFrequency(tpl.billingFrequency);
    setAnnualMinimum(tpl.annualMinimum);
    setAnnualRate(tpl.annualRatePercent);
    setContractFunding(tpl.funding);
    setPricingInteraction(tpl.pricingInteraction);
    setContractCurrency(tpl.currency || "CAD");
    setManagementTerms(tpl.terms);
  };

  const startEditTemplate = (tpl: ManagementContractTemplate) => {
    setEditingTemplateId(tpl.id);
    setTemplateDraft({
      name: tpl.name,
      contractType: tpl.contractType,
      accountTypeFilter: tpl.accountTypeFilter,
      ownershipStructureFilter: tpl.ownershipStructureFilter,
      pricingModel: tpl.pricingModel,
      billingFrequency: tpl.billingFrequency,
      annualMinimum: tpl.annualMinimum,
      annualRatePercent: tpl.annualRatePercent,
      funding: tpl.funding,
      pricingInteraction: tpl.pricingInteraction,
      currency: tpl.currency || "CAD",
      terms: tpl.terms,
      isActive: tpl.isActive,
    });
  };

  const resetTemplateDraft = () => {
    setEditingTemplateId(null);
    setTemplateDraft({
      name: "",
      contractType: "discretionary_aum",
      accountTypeFilter: "ANY",
      ownershipStructureFilter: "ANY",
      pricingModel: "greater_of_aum_or_min",
      billingFrequency: "annual",
      annualMinimum: "381.00",
      annualRatePercent: "1.7",
      funding: "fee_overdraft",
      pricingInteraction: "additive",
      currency: "CAD",
      terms: MANAGEMENT_TERMS,
      isActive: true,
    });
  };

  const startEditContract = (contract: ManagementContract) => {
    setEditingContractId(contract.id);
    setEditContractDraft({
      contractType: contract.contractType ?? "discretionary_aum",
      pricingModel: contract.pricingModel ?? "greater_of_aum_or_min",
      billingFrequency: contract.billingFrequency ?? "annual",
      annualMinimum: contract.annualMinimum,
      annualRatePercent: contract.annualRatePercent,
      funding: contract.funding ?? "fee_overdraft",
      pricingInteraction: contract.pricingInteraction ?? "additive",
      currency: contract.currency || "CAD",
      terms: contract.terms,
      reason: "",
    });
  };

  const effectiveWireFee = wireFeeDraft || overview.settings.defaultWireFee || "";
  const effectiveSetupFee = setupFeeDraft || overview.settings.defaultSetupFee || "";

  return (
    <div className="mt-4 space-y-6 text-slate-200">
      {(operationError || action.isError || preview.isError) && (
        <div
          role="alert"
          className="flex items-start gap-2 border border-rose-400/25 bg-rose-400/5 p-3 text-sm text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {operationError ||
              (action.error instanceof Error ? action.error.message : "The preview could not be refreshed.")}
          </span>
        </div>
      )}

      {/* ── SECTION 1: Global Controls, Policy Switches, Structure Push & Schedule Builder ── */}
      <section className="border border-slate-700 bg-slate-800/30">
        <div className="flex flex-col gap-4 border-b border-slate-700 p-3.5 sm:p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="label-caps text-slate-400">Service-fee processing &amp; pricing control plane</p>
            <h2 className="mt-1 font-serif text-xl sm:text-2xl text-white">Fee controls</h2>
            <p className="mt-1 text-xs sm:text-sm text-slate-400">
              Configure fee types, billing cycles, currencies, balance waivers, ownership-structure rules, mandatory enforcement, and contract rates.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-between sm:justify-start gap-3 border border-slate-700 px-3.5 py-2.5 sm:px-4 sm:py-3 w-full sm:w-auto shrink-0">
            <div className="flex items-center gap-3">
              <span className={`h-2.5 w-2.5 rounded-full ${overview.settings.enabled ? "bg-emerald-400" : "bg-slate-500"}`} />
              <div>
                <p className="label-caps text-slate-400">Processing</p>
                <p className="text-sm font-semibold text-white">{overview.settings.enabled ? "Enabled" : "Disabled"}</p>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={mutationBusy}
              className="sm:ml-2 border-slate-600 text-white"
              onClick={() =>
                askConfirm({
                  path: "/settings",
                  body: { enabled: !overview.settings.enabled, confirmed: true },
                  title: overview.settings.enabled ? "Disable fee processing?" : "Enable fee processing?",
                  consequence: overview.settings.enabled
                    ? "No scheduled fee runs will process while disabled. Existing assessments remain recorded."
                    : "Scheduled fee processing will be enabled for eligible active enrollments.",
                })
              }
            >
              {overview.settings.enabled ? "Disable" : "Enable"}
            </Button>
          </div>
        </div>

        {/* Mandatory Enforcement & Global Wire/Setup Fee Policy */}
        <div className="space-y-5 border-b border-slate-700 bg-slate-900/35 p-3.5 sm:p-5" data-testid="section-maintenance-policy">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="max-w-2xl">
              <p className="label-caps text-amber-300">Mandatory Maintenance Enforcement</p>
              <h3 className="mt-1 font-semibold text-white">Global account enforcement, overdraft &amp; base transaction fees</h3>
              <p className="mt-1 text-xs text-slate-400">
                When enabled, service fees apply to non-exempt new and existing accounts (resolved by Account Type × Structure rules first, then fallback default schedule).
              </p>
            </div>
            <div className="grid w-full gap-3 sm:grid-cols-3 lg:w-[34rem] shrink-0">
              <div>
                <label className="label-caps text-slate-400" htmlFor="default-mandatory-schedule">
                  Fallback schedule
                </label>
                <select
                  id="default-mandatory-schedule"
                  data-testid="select-default-mandatory-schedule"
                  disabled={mutationBusy}
                  value={overview.settings.defaultScheduleId ?? ""}
                  onChange={(e) => {
                    const nextId = e.target.value ? Number(e.target.value) : null;
                    void submitAction("/settings", { defaultScheduleId: nextId, confirmed: true });
                  }}
                  className={selectClass}
                >
                  <option value="">Automatic (latest overdraft schedule)</option>
                  {overview.schedules.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · v{s.version} · {formatFeeMoney(s.total, s.currency)} · {s.billingFrequency || "monthly"} ·{" "}
                      {s.funding === "fee_overdraft" ? "Overdraft" : "Cash-only"}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="default-wire-fee">
                  Default wire fee
                </label>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="default-wire-fee"
                    inputMode="decimal"
                    placeholder={overview.settings.defaultWireFee ?? "45.00"}
                    value={wireFeeDraft}
                    onChange={(e) => setWireFeeDraft(e.target.value)}
                    className={`${inputClass} font-mono tabular-nums`}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={mutationBusy || (effectiveWireFee !== "" && !OPTIONAL_LARGE_MONEY_REGEX.test(effectiveWireFee))}
                    onClick={() =>
                      void submitAction("/settings", {
                        defaultWireFee: wireFeeDraft.trim() ? wireFeeDraft.trim() : null,
                        confirmed: true,
                      })
                    }
                    className="h-7 px-2 text-[11px] border-slate-600 text-slate-200"
                  >
                    Save
                  </Button>
                </div>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="default-setup-fee">
                  Default setup fee
                </label>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="default-setup-fee"
                    inputMode="decimal"
                    placeholder={overview.settings.defaultSetupFee ?? "0.00"}
                    value={setupFeeDraft}
                    onChange={(e) => setSetupFeeDraft(e.target.value)}
                    className={`${inputClass} font-mono tabular-nums`}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={mutationBusy || (effectiveSetupFee !== "" && !OPTIONAL_LARGE_MONEY_REGEX.test(effectiveSetupFee))}
                    onClick={() =>
                      void submitAction("/settings", {
                        defaultSetupFee: setupFeeDraft.trim() ? setupFeeDraft.trim() : null,
                        confirmed: true,
                      })
                    }
                    className="h-7 px-2 text-[11px] border-slate-600 text-slate-200"
                  >
                    Save
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(
              [
                {
                  key: "enforceAllAccounts" as const,
                  label: "Enforce All Accounts",
                  desc: "Keep every non-exempt account enrolled",
                  value: Boolean(overview.settings.enforceAllAccounts),
                  testId: "toggle-enforce-all-accounts",
                },
                {
                  key: "allowOverdraft" as const,
                  label: "Overdraft When Empty",
                  desc: "Post negative balance if cash is $0.00",
                  value: overview.settings.allowOverdraft !== false,
                  testId: "toggle-allow-overdraft",
                },
                {
                  key: "autoEnrollNewAccounts" as const,
                  label: "Auto-Enroll New Accounts",
                  desc: "Enroll immediately upon account opening",
                  value: overview.settings.autoEnrollNewAccounts !== false,
                  testId: "toggle-auto-enroll-new",
                },
                {
                  key: "chargeOnOpeningDay" as const,
                  label: "Charge Month 1 on Opening",
                  desc: "Assess first fee on opening day vs +1 cycle",
                  value: overview.settings.chargeOnOpeningDay !== false,
                  testId: "toggle-charge-opening-day",
                },
              ] as const
            ).map((policy) => (
              <div
                key={policy.key}
                className="flex items-start justify-between gap-3 border border-slate-700 bg-slate-900/50 p-3.5"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">{policy.label}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-400">{policy.desc}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={mutationBusy}
                  data-testid={policy.testId}
                  onClick={() => void submitAction("/settings", { [policy.key]: !policy.value, confirmed: true })}
                  className={`h-7 px-2.5 text-[11px] whitespace-nowrap shrink-0 ${
                    policy.value
                      ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                      : "border-slate-600 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  {policy.value ? "On" : "Off"}
                </Button>
              </div>
            ))}
          </div>

          <div className="space-y-4 border border-slate-700 bg-slate-950/50 p-3.5 sm:p-4">
            <div className="grid grid-cols-2 gap-3 border-b border-slate-800 pb-3.5 text-xs sm:grid-cols-5">
              <div>
                <p className="label-caps text-slate-500">Total accounts</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums text-white">
                  {overview.accounts.length}
                </p>
              </div>
              <div>
                <p className="label-caps text-slate-500">Active overdraft</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums text-emerald-300">
                  {
                    overview.accounts.filter(
                      (a) => a.enrollmentState === "active" && a.enrollmentFunding === "fee_overdraft",
                    ).length
                  }
                </p>
              </div>
              <div>
                <p className="label-caps text-slate-500">Pending / Cash-only</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums text-amber-300">
                  {
                    overview.accounts.filter(
                      (a) =>
                        !a.maintenanceFeeExempt &&
                        (a.enrollmentState !== "active" || a.enrollmentFunding !== "fee_overdraft"),
                    ).length
                  }
                </p>
              </div>
              <div>
                <p className="label-caps text-slate-500">Overdrawn</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums text-rose-300">
                  {overview.accounts.filter((a) => Number(a.balance || 0) < 0).length}
                </p>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <p className="label-caps text-slate-500">Exempt</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-300">
                  {overview.accounts.filter((a) => Boolean(a.maintenanceFeeExempt)).length}
                </p>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <div>
                <label className="label-caps text-slate-400" htmlFor="enforce-filter-account-type">
                  Target account type
                </label>
                <select
                  id="enforce-filter-account-type"
                  value={enforceAccountType}
                  onChange={(e) => setEnforceAccountType(e.target.value)}
                  className={selectClass}
                >
                  {FEE_ACCOUNT_TYPE_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t === "ANY" ? "All account types" : t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="enforce-filter-structure">
                  Target ownership structure
                </label>
                <select
                  id="enforce-filter-structure"
                  value={enforceStructure}
                  onChange={(e) => setEnforceStructure(e.target.value)}
                  className={selectClass}
                >
                  {FEE_OWNERSHIP_STRUCTURE_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s === "ANY" ? "All ownership structures" : s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-end gap-4 sm:col-span-2">
                <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={useStructureRulesOnEnforce}
                    onChange={(e) => setUseStructureRulesOnEnforce(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Respect Account Type × Structure rules
                </label>
              </div>
            </div>

            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-300">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={upgradeExistingCashOnly}
                    onChange={(e) => setUpgradeExistingCashOnly(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Upgrade cash-only accounts to overdraft
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={backfillFromOpening}
                    onChange={(e) => setBackfillFromOpening(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Backfill missed cycles from opening
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includePausedOrEnded}
                    onChange={(e) => setIncludePausedOrEnded(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Include paused/ended enrollments
                </label>
              </div>
              <Button
                type="button"
                disabled={mutationBusy}
                data-testid="button-enforce-all-accounts"
                className="bg-amber-500 text-slate-950 hover:bg-amber-400 whitespace-nowrap shrink-0"
                onClick={() =>
                  askConfirm({
                    path: "/enforce-all",
                    body: {
                      scheduleId: overview.settings.defaultScheduleId ?? undefined,
                      accountType: enforceAccountType !== "ANY" ? enforceAccountType : undefined,
                      ownershipStructure: enforceStructure !== "ANY" ? enforceStructure : undefined,
                      useStructureRules: useStructureRulesOnEnforce,
                      funding: overview.settings.allowOverdraft === false ? "cash_only" : "fee_overdraft",
                      backfillFromOpening,
                      upgradeExistingCashOnly,
                      includePausedOrEnded,
                      runImmediately: true,
                      confirmed: true,
                    },
                    title: "Enforce fee schedules & post due fees?",
                    consequence:
                      "Enrolls matching non-exempt accounts (applying Account Type × Structure pricing rules if enabled), updates funding policy, optionally backfills missed cycles, and posts due fees to ledger history.",
                  })
                }
              >
                <CheckSquare className="mr-2 h-4 w-4" /> Enforce on all accounts &amp; post due fees
              </Button>
            </div>

            {enforceResult && (
              <div
                className="border border-emerald-700/50 bg-emerald-950/25 p-3 text-xs text-emerald-100"
                aria-live="polite"
                data-testid="enforce-all-result"
              >
                <span className="font-semibold">Enforcement completed:</span>{" "}
                <span className="font-mono tabular-nums">
                  {enforceResult.enrolledCount} enrolled · {enforceResult.upgradedCount} upgraded ·{" "}
                  {enforceResult.retriedUnpaidCount} unpaid retried · {enforceResult.results.length} assessments processed
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Schedule Builder & Versioned Schedule Offers */}
        <div className="grid gap-5 p-5 md:grid-cols-[1.15fr_.85fr]">
          <div>
            <div className="mb-4 flex items-center justify-between gap-2 text-white">
              <div className="flex items-center gap-2">
                <FilePlus2 className="h-4 w-4 text-amber-400" />
                <h3 className="font-semibold">Create schedule version</h3>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={schedule.components.length >= 10}
                onClick={() =>
                  setSchedule({
                    ...schedule,
                    components: [
                      ...schedule.components,
                      {
                        name: "Additional service component",
                        amount: "25.00",
                        serviceDescription: "Additional agreed account or administrative service.",
                      },
                    ],
                  })
                }
                className="h-7 px-2.5 text-[11px] border-slate-600 text-slate-200"
              >
                <Plus className="mr-1 h-3 w-3" /> Add line item
              </Button>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="label-caps text-slate-400" htmlFor="fee-schedule-name">
                  Schedule name
                </label>
                <Input
                  id="fee-schedule-name"
                  className={inputClass}
                  value={schedule.name}
                  onChange={(e) => setSchedule({ ...schedule, name: e.target.value })}
                />
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="fee-schedule-category">
                  Fee category
                </label>
                <select
                  id="fee-schedule-category"
                  value={schedule.feeCategory}
                  onChange={(e) => setSchedule({ ...schedule, feeCategory: e.target.value as FeeCategory })}
                  className={selectClass}
                >
                  {FEE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {titleCaseEnum(cat)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="fee-schedule-frequency">
                  Billing frequency
                </label>
                <select
                  id="fee-schedule-frequency"
                  value={schedule.billingFrequency}
                  onChange={(e) =>
                    setSchedule({ ...schedule, billingFrequency: e.target.value as BillingFrequency })
                  }
                  className={selectClass}
                >
                  {BILLING_FREQUENCIES.map((freq) => (
                    <option key={freq} value={freq}>
                      {titleCaseEnum(freq)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="fee-schedule-currency">
                  Currency
                </label>
                <select
                  id="fee-schedule-currency"
                  value={schedule.currency}
                  onChange={(e) => setSchedule({ ...schedule, currency: e.target.value })}
                  className={selectClass}
                >
                  {FEE_CURRENCIES.map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label-caps text-slate-400" htmlFor="fee-schedule-waive">
                    Waive if cash ≥
                  </label>
                  <Input
                    id="fee-schedule-waive"
                    inputMode="decimal"
                    placeholder="Optional"
                    value={schedule.waiveIfBalanceAbove}
                    onChange={(e) => setSchedule({ ...schedule, waiveIfBalanceAbove: e.target.value })}
                    className={`${inputClass} font-mono tabular-nums`}
                  />
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="fee-schedule-grace">
                    Grace cycles
                  </label>
                  <Input
                    id="fee-schedule-grace"
                    type="number"
                    min={0}
                    max={24}
                    value={schedule.gracePeriodCycles}
                    onChange={(e) =>
                      setSchedule({
                        ...schedule,
                        gracePeriodCycles: Math.max(0, Math.min(24, Number(e.target.value || 0))),
                      })
                    }
                    className={`${inputClass} font-mono tabular-nums`}
                  />
                </div>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              {schedule.components.map((component, index) => (
                <div key={index} className="grid gap-2 border-t border-slate-700 pt-3 sm:grid-cols-[1fr_120px_auto]">
                  <div>
                    <label className="label-caps text-slate-500" htmlFor={`fee-component-${index}`}>
                      Service {index + 1} of {schedule.components.length}
                    </label>
                    <Input
                      id={`fee-component-${index}`}
                      className={inputClass}
                      value={component.name}
                      onChange={(e) =>
                        setSchedule({
                          ...schedule,
                          components: schedule.components.map((c, i) =>
                            i === index ? { ...c, name: e.target.value } : c,
                          ),
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className="label-caps text-slate-500" htmlFor={`fee-amount-${index}`}>
                      {schedule.currency} amount
                    </label>
                    <Input
                      id={`fee-amount-${index}`}
                      inputMode="decimal"
                      className={`${inputClass} font-mono tabular-nums`}
                      value={component.amount}
                      onChange={(e) =>
                        setSchedule({
                          ...schedule,
                          components: schedule.components.map((c, i) =>
                            i === index ? { ...c, amount: e.target.value } : c,
                          ),
                        })
                      }
                    />
                  </div>
                  <div className="flex items-end pb-1">
                    {schedule.components.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setSchedule({
                            ...schedule,
                            components: schedule.components.filter((_, i) => i !== index),
                          })
                        }
                        className="h-7 px-2 text-rose-300 hover:bg-rose-500/10"
                        aria-label={`Remove service ${index + 1}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  <Textarea
                    aria-label={`${component.name || `Service ${index + 1}`} description`}
                    className="min-h-14 border-slate-700 bg-slate-900/40 text-sm text-slate-200 sm:col-span-3"
                    value={component.serviceDescription}
                    onChange={(e) =>
                      setSchedule({
                        ...schedule,
                        components: schedule.components.map((c, i) =>
                          i === index ? { ...c, serviceDescription: e.target.value } : c,
                        ),
                      })
                    }
                  />
                </div>
              ))}
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-slate-700 pt-3">
              <span className="text-sm text-slate-400">
                {titleCaseEnum(schedule.billingFrequency)} total · {schedule.currency}
              </span>
              <span className="font-mono text-lg tabular-nums text-amber-300">
                {formatFeeMoney(total, schedule.currency)}
              </span>
            </div>

            <label className="label-caps mt-4 block text-slate-400" htmlFor="fee-funding">
              Funding authorization for new version
            </label>
            <select
              id="fee-funding"
              value={schedule.funding}
              onChange={(e) => {
                const funding = e.target.value as "cash_only" | "fee_overdraft";
                setSchedule({
                  ...schedule,
                  funding,
                  terms: funding === "fee_overdraft" ? OVERDRAFT_FEE_TERMS : DEFAULT_FEE_TERMS,
                });
              }}
              className="mt-1 w-full border-b border-slate-600 bg-slate-900 py-2 text-sm text-white"
            >
              <option value="cash_only">Cash only — insufficient cash stays unpaid</option>
              <option value="fee_overdraft">Explicit fee overdraft — charge to negative account cash</option>
            </select>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              {schedule.funding === "fee_overdraft"
                ? "New clients must separately consent to the exact account-specific schedule and overdraft terms. Existing immutable versions and accepted terms are not changed."
                : "Fees are charged only when the account has available recorded cash. No overdraft is authorized."}
            </p>
            <label className="label-caps mt-4 block text-slate-400" htmlFor="fee-terms">
              Client terms
            </label>
            <Textarea
              id="fee-terms"
              aria-label="New schedule terms (version-specific)"
              className="mt-2 min-h-32 border-slate-700 bg-slate-900/40 text-sm leading-relaxed text-slate-200"
              value={schedule.terms}
              onChange={(e) => setSchedule({ ...schedule, terms: e.target.value })}
            />
            <Button
              className="mt-4 bg-amber-500 text-slate-950 hover:bg-amber-400"
              disabled={
                mutationBusy ||
                schedule.name.trim().length < 3 ||
                schedule.components.some(
                  (c) => !c.name.trim() || c.serviceDescription.trim().length < 5 || !MONEY_REGEX.test(c.amount),
                ) ||
                schedule.terms.trim().length < 25
              }
              onClick={() =>
                void submitAction("/schedules", {
                  name: schedule.name.trim(),
                  components: schedule.components,
                  terms: schedule.terms.trim(),
                  funding: schedule.funding,
                  feeCategory: schedule.feeCategory,
                  billingFrequency: schedule.billingFrequency,
                  currency: schedule.currency,
                  waiveIfBalanceAbove: schedule.waiveIfBalanceAbove.trim()
                    ? schedule.waiveIfBalanceAbove.trim()
                    : null,
                  gracePeriodCycles: schedule.gracePeriodCycles,
                })
              }
            >
              {mutationBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FilePlus2 className="mr-2 h-4 w-4" />}{" "}
              Save immutable version
            </Button>
          </div>

          <div className="border-t border-slate-700 pt-5 md:border-l md:border-t-0 md:pl-5 md:pt-0">
            <div className="mb-4 flex items-center gap-2 text-white">
              <ShieldCheck className="h-4 w-4 text-amber-400" />
              <h3 className="font-semibold">Offer a version &amp; manage schedules</h3>
            </div>
            <p className="mb-4 text-sm leading-relaxed text-slate-400">
              The client must review and accept this exact version. An offer alone does not authorize a charge.
            </p>
            <label className="label-caps text-slate-400" htmlFor="fee-offer-version">
              Fee schedule
            </label>
            <select
              id="fee-offer-version"
              value={selectedSchedule}
              onChange={(e) => {
                setSelectedSchedule(e.target.value);
                setServicesConfirmed(false);
              }}
              className="mt-1 w-full border-b border-slate-600 bg-slate-900 py-2 text-sm text-white"
            >
              <option value="">Choose a saved version</option>
              {overview.schedules.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · v{s.version} · {formatFeeMoney(s.total, s.currency)} · {s.billingFrequency || "monthly"}
                </option>
              ))}
            </select>
            <label className="label-caps mt-4 block text-slate-400" htmlFor="fee-offer-account">
              Existing account
            </label>
            <select
              id="fee-offer-account"
              value={accountId}
              onChange={(e) => {
                setAccountId(e.target.value);
                setServicesConfirmed(false);
              }}
              className="mt-1 w-full border-b border-slate-600 bg-slate-900 py-2 text-sm text-white"
            >
              <option value="">Select an account</option>
              {overview.accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.userName} · {accountLabel(account)} · {formatCAD(account.balance)}
                </option>
              ))}
            </select>
            <label className="label-caps mt-4 block text-slate-400" htmlFor="fee-first-date">
              Prospective first charge date · Toronto
            </label>
            <Input
              id="fee-first-date"
              type="date"
              min={minDate}
              value={firstChargeDate}
              onChange={(e) => setFirstChargeDate(e.target.value)}
              className={inputClass}
            />
            <label className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-slate-300">
              <input
                type="checkbox"
                checked={servicesConfirmed}
                onChange={(e) => setServicesConfirmed(e.target.checked)}
                className="mt-0.5 accent-amber-500"
              />
              I confirm the listed services and eligibility have been reviewed for this selected account; the client must independently review and explicitly consent before enrollment.
            </label>
            <p className="mt-3 border-l-2 border-amber-500/50 pl-3 text-xs leading-relaxed text-slate-400">
              {overview.schedules.find((s) => String(s.id) === selectedSchedule)?.funding === "fee_overdraft"
                ? "This version authorizes full account-cash debits even when cash is zero or negative. Client consent is required before enrollment."
                : "Cash-only schedule: insufficient cash leaves an unpaid assessment, with no overdraft."}
            </p>
            <Button
              className="mt-4 w-full bg-white text-slate-900 hover:bg-slate-200"
              disabled={
                mutationBusy ||
                !selectedSchedule ||
                !accountId ||
                !firstChargeDate ||
                firstChargeDate < minDate ||
                !servicesConfirmed
              }
              onClick={() =>
                void submitAction("/offers", {
                  accountId: Number(accountId),
                  scheduleId: Number(selectedSchedule),
                  firstChargeDate,
                  servicesConfirmed: true,
                })
              }
            >
              Offer to client
            </Button>
            <p className="mt-3 text-[11px] text-slate-500">
              Default currency: CAD · Billing timezone: {BILLING_TIME_ZONE}. The next date is calculated by the service.
            </p>

            {overview.schedules.length > 0 && (
              <div className="mt-4 border-t border-slate-700 pt-3">
                <p className="label-caps text-slate-400">Saved schedule versions (edit amounts or delete)</p>
                <div className="mt-2 max-h-72 space-y-2 overflow-y-auto pr-1">
                  {overview.schedules.map((s) => (
                    <div key={s.id} className="border border-slate-700/80 bg-slate-900/40 p-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-white">
                            {s.name} · v{s.version} · {formatFeeMoney(s.total, s.currency)}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            {titleCaseEnum(s.feeCategory || "maintenance")} ·{" "}
                            {titleCaseEnum(s.billingFrequency || "monthly")} ·{" "}
                            {s.funding === "fee_overdraft" ? "Overdraft" : "Cash-only"}
                            {s.waiveIfBalanceAbove ? ` · waive ≥ ${formatFeeMoney(s.waiveIfBalanceAbove, s.currency)}` : ""}
                            {s.gracePeriodCycles ? ` · ${s.gracePeriodCycles} grace` : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={mutationBusy}
                            data-testid={`button-edit-schedule-${s.id}`}
                            onClick={() => (editingScheduleId === s.id ? setEditingScheduleId(null) : startEditSchedule(s))}
                            className="h-6 px-2 text-amber-300 hover:bg-amber-500/10"
                          >
                            <Edit3 className="mr-1 h-3 w-3" /> Edit
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={mutationBusy}
                            className="h-6 px-2 text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
                            data-testid={`button-delete-schedule-${s.id}`}
                            onClick={() =>
                              askConfirm({
                                path: `/schedules/${s.id}`,
                                method: "DELETE",
                                title: `Delete schedule "${s.name} v${s.version}"?`,
                                consequence:
                                  "This permanently deletes this fee schedule version along with any dependent enrollments, fee assessments, and linked fee audit entries.",
                              })
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>

                      {editingScheduleId === s.id && editScheduleDraft && (
                        <div
                          className="mt-3 space-y-3 border-t border-slate-700 pt-3"
                          data-testid={`edit-schedule-panel-${s.id}`}
                        >
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Input
                              value={editScheduleDraft.name}
                              onChange={(e) =>
                                setEditScheduleDraft({ ...editScheduleDraft, name: e.target.value })
                              }
                              placeholder="Schedule name"
                              className={inputClass}
                            />
                            <select
                              value={editScheduleDraft.funding}
                              onChange={(e) =>
                                setEditScheduleDraft({
                                  ...editScheduleDraft,
                                  funding: e.target.value as "cash_only" | "fee_overdraft",
                                })
                              }
                              className={selectClass}
                            >
                              <option value="cash_only">Cash only</option>
                              <option value="fee_overdraft">Fee overdraft</option>
                            </select>
                            <select
                              value={editScheduleDraft.feeCategory}
                              onChange={(e) =>
                                setEditScheduleDraft({
                                  ...editScheduleDraft,
                                  feeCategory: e.target.value as FeeCategory,
                                })
                              }
                              className={selectClass}
                            >
                              {FEE_CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                  {titleCaseEnum(c)}
                                </option>
                              ))}
                            </select>
                            <select
                              value={editScheduleDraft.billingFrequency}
                              onChange={(e) =>
                                setEditScheduleDraft({
                                  ...editScheduleDraft,
                                  billingFrequency: e.target.value as BillingFrequency,
                                })
                              }
                              className={selectClass}
                            >
                              {BILLING_FREQUENCIES.map((f) => (
                                <option key={f} value={f}>
                                  {titleCaseEnum(f)}
                                </option>
                              ))}
                            </select>
                            <select
                              value={editScheduleDraft.currency}
                              onChange={(e) =>
                                setEditScheduleDraft({ ...editScheduleDraft, currency: e.target.value })
                              }
                              className={selectClass}
                            >
                              {FEE_CURRENCIES.map((cur) => (
                                <option key={cur} value={cur}>
                                  {cur}
                                </option>
                              ))}
                            </select>
                            <div className="grid grid-cols-2 gap-2">
                              <Input
                                inputMode="decimal"
                                placeholder="Waive ≥"
                                value={editScheduleDraft.waiveIfBalanceAbove}
                                onChange={(e) =>
                                  setEditScheduleDraft({
                                    ...editScheduleDraft,
                                    waiveIfBalanceAbove: e.target.value,
                                  })
                                }
                                className={inputClass}
                              />
                              <Input
                                type="number"
                                min={0}
                                max={24}
                                value={editScheduleDraft.gracePeriodCycles}
                                onChange={(e) =>
                                  setEditScheduleDraft({
                                    ...editScheduleDraft,
                                    gracePeriodCycles: Math.max(0, Math.min(24, Number(e.target.value || 0))),
                                  })
                                }
                                className={inputClass}
                              />
                            </div>
                          </div>

                          <div className="space-y-2">
                            {editScheduleDraft.components.map((c, idx) => (
                              <div key={idx} className="grid gap-2 sm:grid-cols-[1fr_100px_auto]">
                                <Input
                                  value={c.name}
                                  onChange={(e) =>
                                    setEditScheduleDraft({
                                      ...editScheduleDraft,
                                      components: editScheduleDraft.components.map((row, i) =>
                                        i === idx ? { ...row, name: e.target.value } : row,
                                      ),
                                    })
                                  }
                                  className={inputClass}
                                />
                                <Input
                                  inputMode="decimal"
                                  value={c.amount}
                                  onChange={(e) =>
                                    setEditScheduleDraft({
                                      ...editScheduleDraft,
                                      components: editScheduleDraft.components.map((row, i) =>
                                        i === idx ? { ...row, amount: e.target.value } : row,
                                      ),
                                    })
                                  }
                                  className={`${inputClass} font-mono tabular-nums`}
                                />
                                {editScheduleDraft.components.length > 1 && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                      setEditScheduleDraft({
                                        ...editScheduleDraft,
                                        components: editScheduleDraft.components.filter((_, i) => i !== idx),
                                      })
                                    }
                                    className="h-7 px-1.5 text-rose-300"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </Button>
                                )}
                              </div>
                            ))}
                          </div>

                          <Textarea
                            value={editScheduleDraft.terms}
                            onChange={(e) =>
                              setEditScheduleDraft({ ...editScheduleDraft, terms: e.target.value })
                            }
                            className="min-h-20 border-slate-700 bg-slate-950/60 text-xs text-slate-200"
                          />
                          <Input
                            value={editScheduleDraft.reason}
                            onChange={(e) =>
                              setEditScheduleDraft({ ...editScheduleDraft, reason: e.target.value })
                            }
                            placeholder="Audit reason for schedule edit (required)"
                            className={inputClass}
                          />
                          <label className="flex items-center gap-2 text-[11px] text-slate-300">
                            <input
                              type="checkbox"
                              checked={editScheduleDraft.applyToExistingEnrollments}
                              onChange={(e) =>
                                setEditScheduleDraft({
                                  ...editScheduleDraft,
                                  applyToExistingEnrollments: e.target.checked,
                                })
                              }
                              className="accent-amber-500"
                            />
                            Apply changes immediately &amp; retry unpaid assessments if overdraft authorized
                          </label>
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setEditingScheduleId(null);
                                setEditScheduleDraft(null);
                              }}
                              className="h-7 border-slate-600 text-xs text-slate-200"
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={
                                mutationBusy ||
                                editScheduleDraft.reason.trim().length < 3 ||
                                editScheduleDraft.components.some((c) => !MONEY_REGEX.test(c.amount))
                              }
                              onClick={async () => {
                                const res = await submitAction(
                                  `/schedules/${s.id}`,
                                  {
                                    name: editScheduleDraft.name.trim(),
                                    feeCategory: editScheduleDraft.feeCategory,
                                    billingFrequency: editScheduleDraft.billingFrequency,
                                    currency: editScheduleDraft.currency,
                                    waiveIfBalanceAbove: editScheduleDraft.waiveIfBalanceAbove.trim() || null,
                                    gracePeriodCycles: editScheduleDraft.gracePeriodCycles,
                                    funding: editScheduleDraft.funding,
                                    components: editScheduleDraft.components,
                                    terms: editScheduleDraft.terms.trim(),
                                    applyToExistingEnrollments: editScheduleDraft.applyToExistingEnrollments,
                                    reason: editScheduleDraft.reason.trim(),
                                    confirmed: true,
                                  },
                                  "PATCH",
                                );
                                if (res) {
                                  setEditingScheduleId(null);
                                  setEditScheduleDraft(null);
                                }
                              }}
                              className="h-7 bg-amber-500 text-xs text-slate-950 hover:bg-amber-400"
                            >
                              Save edits
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ── SECTION 2: Account Type & Ownership Structure Pricing Matrix ── */}
      <section className="border border-slate-700 bg-slate-800/30" data-testid="section-fee-structure-rules">
        <div className="flex flex-col gap-3 border-b border-slate-700 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="label-caps text-amber-300">Account type × ownership structure matrix</p>
            <h2 className="mt-1 font-serif text-2xl text-white">Structure pricing rules</h2>
            <p className="mt-1 text-xs text-slate-400">
              Automatically assign preferred fee schedules, balance waivers, grace periods, wire/setup amounts, exemptions, and contract templates by Account Type and Ownership Structure.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={mutationBusy || structureRules.length === 0}
            data-testid="button-apply-all-structure-rules"
            onClick={() =>
              askConfirm({
                path: "/structure-rules/apply-all",
                body: { confirmed: true, runImmediately: true, backfillFromOpening: true },
                title: "Push all active structure pricing rules to matching accounts?",
                consequence:
                  "Evaluates each client account against active Account Type × Structure rules, updates maintenance exemptions/schedules, and posts due charges.",
              })
            }
            className="border-amber-500/40 text-amber-200 hover:bg-amber-500/10 whitespace-nowrap shrink-0"
          >
            <Layers className="mr-2 h-4 w-4" /> Push all active rules
          </Button>
        </div>

        <div className="grid gap-5 p-5 lg:grid-cols-[1fr_1.1fr]">
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">
                {editingRuleId ? `Edit pricing rule #${editingRuleId}` : "Create pricing rule"}
              </h3>
              {editingRuleId && (
                <Button type="button" size="sm" variant="ghost" onClick={resetRuleDraft} className="h-7 text-slate-300">
                  Cancel edit
                </Button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="label-caps text-slate-400" htmlFor="rule-name">
                  Rule name
                </label>
                <Input
                  id="rule-name"
                  value={ruleDraft.ruleName}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, ruleName: e.target.value })}
                  placeholder="e.g. Family Trust Custody Tier"
                  className={inputClass}
                />
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-account-type">
                  Account type
                </label>
                <select
                  id="rule-account-type"
                  value={ruleDraft.accountType}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, accountType: e.target.value })}
                  className={selectClass}
                >
                  {FEE_ACCOUNT_TYPE_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t === "ANY" ? "Any Account Type" : t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-structure">
                  Ownership structure
                </label>
                <select
                  id="rule-structure"
                  value={ruleDraft.ownershipStructure}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, ownershipStructure: e.target.value })}
                  className={selectClass}
                >
                  {FEE_OWNERSHIP_STRUCTURE_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s === "ANY" ? "Any Ownership Structure" : s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-schedule">
                  Preferred fee schedule
                </label>
                <select
                  id="rule-schedule"
                  value={ruleDraft.scheduleId}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, scheduleId: e.target.value })}
                  className={selectClass}
                >
                  <option value="">Default / Fallback schedule</option>
                  {overview.schedules.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} v{s.version} ({formatFeeMoney(s.total, s.currency)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-mgmt-template">
                  Preferred contract template
                </label>
                <select
                  id="rule-mgmt-template"
                  value={ruleDraft.managementTemplateId}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, managementTemplateId: e.target.value })}
                  className={selectClass}
                >
                  <option value="">None</option>
                  {managementTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.annualRatePercent}% / {formatFeeMoney(t.annualMinimum, t.currency)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-funding">
                  Funding override
                </label>
                <select
                  id="rule-funding"
                  value={ruleDraft.fundingOverride}
                  onChange={(e) =>
                    setRuleDraft({
                      ...ruleDraft,
                      fundingOverride: e.target.value as "inherit" | "cash_only" | "fee_overdraft",
                    })
                  }
                  className={selectClass}
                >
                  <option value="inherit">Inherit from schedule / global</option>
                  <option value="fee_overdraft">Force Fee Overdraft</option>
                  <option value="cash_only">Force Cash-Only</option>
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-priority">
                  Priority (higher wins)
                </label>
                <Input
                  id="rule-priority"
                  type="number"
                  min={0}
                  max={1000}
                  value={ruleDraft.priority}
                  onChange={(e) =>
                    setRuleDraft({
                      ...ruleDraft,
                      priority: Math.max(0, Math.min(1000, Number(e.target.value || 0))),
                    })
                  }
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-waive">
                  Waive fee if cash ≥
                </label>
                <Input
                  id="rule-waive"
                  inputMode="decimal"
                  placeholder="Optional threshold"
                  value={ruleDraft.waiveBalanceThreshold}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, waiveBalanceThreshold: e.target.value })}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-grace">
                  Grace cycles
                </label>
                <Input
                  id="rule-grace"
                  type="number"
                  min={0}
                  max={24}
                  value={ruleDraft.gracePeriodCycles}
                  onChange={(e) =>
                    setRuleDraft({
                      ...ruleDraft,
                      gracePeriodCycles: Math.max(0, Math.min(24, Number(e.target.value || 0))),
                    })
                  }
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-wire-fee">
                  Wire fee override
                </label>
                <Input
                  id="rule-wire-fee"
                  inputMode="decimal"
                  placeholder="Optional"
                  value={ruleDraft.wireFeeAmount}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, wireFeeAmount: e.target.value })}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="rule-setup-fee">
                  Setup fee override
                </label>
                <Input
                  id="rule-setup-fee"
                  inputMode="decimal"
                  placeholder="Optional"
                  value={ruleDraft.setupFeeAmount}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, setupFeeAmount: e.target.value })}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 pt-1 text-slate-300">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={ruleDraft.exemptByDefault}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, exemptByDefault: e.target.checked })}
                  className="accent-amber-500"
                />
                Exempt matching accounts
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={ruleDraft.autoOfferManagement}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, autoOfferManagement: e.target.checked })}
                  className="accent-amber-500"
                />
                Auto-offer template contract
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={ruleDraft.isActive}
                  onChange={(e) => setRuleDraft({ ...ruleDraft, isActive: e.target.checked })}
                  className="accent-amber-500"
                />
                Rule active
              </label>
            </div>

            <Button
              type="button"
              disabled={mutationBusy || ruleDraft.ruleName.trim().length < 2}
              data-testid="button-save-structure-rule"
              className="bg-amber-500 text-slate-950 hover:bg-amber-400"
              onClick={async () => {
                const payload = {
                  ruleName: ruleDraft.ruleName.trim(),
                  accountType: ruleDraft.accountType,
                  ownershipStructure: ruleDraft.ownershipStructure,
                  scheduleId: ruleDraft.scheduleId ? Number(ruleDraft.scheduleId) : null,
                  managementTemplateId: ruleDraft.managementTemplateId ? Number(ruleDraft.managementTemplateId) : null,
                  fundingOverride: ruleDraft.fundingOverride,
                  exemptByDefault: ruleDraft.exemptByDefault,
                  autoOfferManagement: ruleDraft.autoOfferManagement,
                  waiveBalanceThreshold: ruleDraft.waiveBalanceThreshold.trim() || null,
                  gracePeriodCycles: ruleDraft.gracePeriodCycles,
                  wireFeeAmount: ruleDraft.wireFeeAmount.trim() || null,
                  setupFeeAmount: ruleDraft.setupFeeAmount.trim() || null,
                  priority: ruleDraft.priority,
                  isActive: ruleDraft.isActive,
                };
                const res = editingRuleId
                  ? await submitAction(`/structure-rules/${editingRuleId}`, payload, "PATCH")
                  : await submitAction("/structure-rules", payload, "POST");
                if (res) resetRuleDraft();
              }}
            >
              {editingRuleId ? "Update structure rule" : "Save structure rule"}
            </Button>
          </div>

          <div className="border-t border-slate-700 pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
            <h3 className="text-sm font-semibold text-white">Active &amp; saved structure rules ({structureRules.length})</h3>
            {structureRules.length === 0 ? (
              <p className="mt-3 border border-slate-700 p-5 text-xs text-slate-400">
                No structure pricing rules configured yet. Create rules by Account Type and Ownership Structure on the left.
              </p>
            ) : (
              <div className="mt-3 max-h-[28rem] divide-y divide-slate-700 overflow-y-auto border border-slate-700">
                {structureRules.map((rule) => {
                  const matchedSchedule = overview.schedules.find((s) => s.id === rule.scheduleId);
                  return (
                    <div key={rule.id} className="p-3.5 text-xs space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-white">{rule.ruleName}</span>
                            <span className="label-caps border border-slate-600 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {rule.isActive ? `Priority ${rule.priority}` : "Inactive"}
                            </span>
                            {rule.exemptByDefault && (
                              <span className="label-caps border border-amber-500/40 px-1.5 py-0.5 text-[10px] text-amber-300">
                                Exempt
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-slate-300">
                            {rule.accountType} × {rule.ownershipStructure}
                            {matchedSchedule
                              ? ` · ${matchedSchedule.name} (${formatFeeMoney(matchedSchedule.total, matchedSchedule.currency)})`
                              : " · Fallback schedule"}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            Funding: {titleCaseEnum(rule.fundingOverride)}
                            {rule.waiveBalanceThreshold ? ` · Waive ≥ ${formatCAD(rule.waiveBalanceThreshold)}` : ""}
                            {rule.gracePeriodCycles ? ` · ${rule.gracePeriodCycles} grace` : ""}
                            {rule.wireFeeAmount ? ` · Wire ${formatCAD(rule.wireFeeAmount)}` : ""}
                            {rule.setupFeeAmount ? ` · Setup ${formatCAD(rule.setupFeeAmount)}` : ""}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={mutationBusy}
                            onClick={() =>
                              askConfirm({
                                path: `/structure-rules/${rule.id}/apply`,
                                body: { confirmed: true, runImmediately: true, backfillFromOpening: false },
                                title: `Push "${rule.ruleName}" to matching accounts?`,
                                consequence:
                                  "Applies this rule's schedule, funding override, or exemption to all existing accounts matching its Account Type and Ownership Structure.",
                              })
                            }
                            className="h-7 px-2 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                          >
                            Push rule
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={mutationBusy}
                            onClick={() => startEditRule(rule)}
                            className="h-7 px-2 text-[11px] border-slate-600 text-slate-200"
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={mutationBusy}
                            onClick={() =>
                              askConfirm({
                                path: `/structure-rules/${rule.id}`,
                                method: "DELETE",
                                title: `Delete structure rule "${rule.ruleName}"?`,
                                consequence: "Removes this pricing rule. Existing client enrollments remain until updated.",
                              })
                            }
                            className="h-7 px-2 text-rose-300 hover:bg-rose-500/10"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ── SECTION 3: Account Maintenance Coverage & Structure Assignment ── */}
      <AccountMaintenanceCoverageSection
        accounts={overview.accounts}
        schedules={overview.schedules}
        defaultScheduleId={overview.settings.defaultScheduleId ?? null}
        filter={coverageFilter}
        setFilter={setCoverageFilter}
        search={coverageSearch}
        setSearch={setCoverageSearch}
        busy={mutationBusy}
        rowScheduleOverrides={rowScheduleOverrides}
        setRowScheduleOverrides={setRowScheduleOverrides}
        onConfirmAction={askConfirm}
      />

      {/* ── SECTION 4: One-Time / Custom Fee Assessment ── */}
      <section className="border border-slate-700 bg-slate-800/30 p-5" data-testid="section-custom-fee-charge">
        <div className="mb-4 flex items-center gap-2 text-white">
          <Receipt className="h-4 w-4 text-amber-400" />
          <div>
            <p className="label-caps text-slate-400">Ad-hoc &amp; transaction billing</p>
            <h2 className="font-serif text-xl text-white">Assess one-time or custom fee</h2>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div>
            <label className="label-caps text-slate-400" htmlFor="custom-charge-account">
              Client account
            </label>
            <select
              id="custom-charge-account"
              value={customCharge.accountId}
              onChange={(e) => setCustomCharge({ ...customCharge, accountId: e.target.value })}
              className={selectClass}
            >
              <option value="">Select an account</option>
              {overview.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.userName} · {accountLabel(a)} · {formatCAD(a.balance)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label-caps text-slate-400" htmlFor="custom-charge-category">
              Fee category
            </label>
            <select
              id="custom-charge-category"
              value={customCharge.feeCategory}
              onChange={(e) => setCustomCharge({ ...customCharge, feeCategory: e.target.value as FeeCategory })}
              className={selectClass}
            >
              {FEE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {titleCaseEnum(c)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label-caps text-slate-400" htmlFor="custom-charge-amount">
              Amount · CAD
            </label>
            <Input
              id="custom-charge-amount"
              inputMode="decimal"
              value={customCharge.amount}
              onChange={(e) => setCustomCharge({ ...customCharge, amount: e.target.value })}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className="label-caps text-slate-400" htmlFor="custom-charge-funding">
              Funding mode
            </label>
            <select
              id="custom-charge-funding"
              value={customCharge.funding}
              onChange={(e) =>
                setCustomCharge({ ...customCharge, funding: e.target.value as "cash_only" | "fee_overdraft" })
              }
              className={selectClass}
            >
              <option value="fee_overdraft">Fee overdraft (debit ledger)</option>
              <option value="cash_only">Cash only (unpaid if insufficient)</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="label-caps text-slate-400" htmlFor="custom-charge-title">
              Fee line item title
            </label>
            <Input
              id="custom-charge-title"
              value={customCharge.title}
              onChange={(e) => setCustomCharge({ ...customCharge, title: e.target.value })}
              placeholder="e.g. International Wire Handling Fee"
              className={inputClass}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label-caps text-slate-400" htmlFor="custom-charge-reason">
              Audit reason
            </label>
            <Input
              id="custom-charge-reason"
              value={customCharge.reason}
              onChange={(e) => setCustomCharge({ ...customCharge, reason: e.target.value })}
              placeholder="Reason recorded in fee audit trail"
              className={inputClass}
            />
          </div>
          <div className="sm:col-span-4">
            <label className="label-caps text-slate-400" htmlFor="custom-charge-desc">
              Statement description
            </label>
            <Input
              id="custom-charge-desc"
              value={customCharge.description}
              onChange={(e) => setCustomCharge({ ...customCharge, description: e.target.value })}
              placeholder="Detailed service description visible in fee history"
              className={inputClass}
            />
          </div>
        </div>
        <Button
          type="button"
          className="mt-4 bg-amber-500 text-slate-950 hover:bg-amber-400"
          disabled={
            mutationBusy ||
            !customCharge.accountId ||
            customCharge.title.trim().length < 3 ||
            customCharge.description.trim().length < 5 ||
            customCharge.reason.trim().length < 3 ||
            !MONEY_REGEX.test(customCharge.amount)
          }
          data-testid="button-assess-custom-fee"
          onClick={() =>
            askConfirm({
              path: "/custom-charge",
              body: {
                accountId: Number(customCharge.accountId),
                feeCategory: customCharge.feeCategory,
                title: customCharge.title.trim(),
                description: customCharge.description.trim(),
                amount: customCharge.amount,
                funding: customCharge.funding,
                reason: customCharge.reason.trim(),
                confirmed: true,
              },
              title: `Post one-time ${formatCAD(customCharge.amount)} fee to ${nameForAccount(Number(customCharge.accountId))}?`,
              consequence:
                customCharge.funding === "fee_overdraft"
                  ? "Immediately debits the account ledger (into overdraft if cash is insufficient) and writes an assessment and audit record."
                  : "Immediately debits available cash or records an unpaid assessment if funds are insufficient.",
            })
          }
        >
          <CircleDollarSign className="mr-2 h-4 w-4" /> Assess custom fee
        </Button>
      </section>

      {/* ── SECTION 5: Discretionary Management Contracts & Reusable Contract Templates ── */}
      <section className="border border-slate-700 bg-slate-800/30">
        <div className="border-b border-slate-700 p-5">
          <p className="label-caps text-slate-400">Mandates · pricing models &amp; contract templates</p>
          <h2 className="mt-1 font-serif text-2xl text-white">Discretionary management contracts</h2>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-400">
            Configure management contract types, pricing models, billing cadence, fee interaction, and reusable templates. Edit rates on active contracts with an audited reason.
          </p>
        </div>

        {/* Reusable Contract Templates Subpanel */}
        <div className="border-b border-slate-700 bg-slate-900/35 p-5" data-testid="section-contract-templates">
          <div className="grid gap-5 lg:grid-cols-[1fr_1.1fr]">
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  {editingTemplateId ? `Edit contract template #${editingTemplateId}` : "Reusable management contract template"}
                </h3>
                {editingTemplateId && (
                  <Button type="button" size="sm" variant="ghost" onClick={resetTemplateDraft} className="h-7 text-slate-300">
                    Cancel
                  </Button>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="label-caps text-slate-400" htmlFor="tpl-name">
                    Template name
                  </label>
                  <Input
                    id="tpl-name"
                    value={templateDraft.name}
                    onChange={(e) => setTemplateDraft({ ...templateDraft, name: e.target.value })}
                    placeholder="e.g. Institutional Trust Mandate 1.25%"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-type">
                    Contract type
                  </label>
                  <select
                    id="tpl-type"
                    value={templateDraft.contractType}
                    onChange={(e) =>
                      setTemplateDraft({ ...templateDraft, contractType: e.target.value as ContractType })
                    }
                    className={selectClass}
                  >
                    {CONTRACT_TYPES.map((ct) => (
                      <option key={ct} value={ct}>
                        {titleCaseEnum(ct)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-model">
                    Pricing model
                  </label>
                  <select
                    id="tpl-model"
                    value={templateDraft.pricingModel}
                    onChange={(e) =>
                      setTemplateDraft({ ...templateDraft, pricingModel: e.target.value as ContractPricingModel })
                    }
                    className={selectClass}
                  >
                    {CONTRACT_PRICING_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {titleCaseEnum(m)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-account-filter">
                    Target account type
                  </label>
                  <select
                    id="tpl-account-filter"
                    value={templateDraft.accountTypeFilter}
                    onChange={(e) => setTemplateDraft({ ...templateDraft, accountTypeFilter: e.target.value })}
                    className={selectClass}
                  >
                    {FEE_ACCOUNT_TYPE_OPTIONS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-structure-filter">
                    Target structure
                  </label>
                  <select
                    id="tpl-structure-filter"
                    value={templateDraft.ownershipStructureFilter}
                    onChange={(e) =>
                      setTemplateDraft({ ...templateDraft, ownershipStructureFilter: e.target.value })
                    }
                    className={selectClass}
                  >
                    {FEE_OWNERSHIP_STRUCTURE_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-min">
                    Annual minimum
                  </label>
                  <Input
                    id="tpl-min"
                    inputMode="decimal"
                    value={templateDraft.annualMinimum}
                    onChange={(e) => setTemplateDraft({ ...templateDraft, annualMinimum: e.target.value })}
                    className={`${inputClass} font-mono tabular-nums`}
                  />
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-rate">
                    Annual AUM rate %
                  </label>
                  <Input
                    id="tpl-rate"
                    inputMode="decimal"
                    value={templateDraft.annualRatePercent}
                    onChange={(e) => setTemplateDraft({ ...templateDraft, annualRatePercent: e.target.value })}
                    className={`${inputClass} font-mono tabular-nums`}
                  />
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-freq">
                    Billing cadence
                  </label>
                  <select
                    id="tpl-freq"
                    value={templateDraft.billingFrequency}
                    onChange={(e) =>
                      setTemplateDraft({
                        ...templateDraft,
                        billingFrequency: e.target.value as "monthly" | "quarterly" | "annual",
                      })
                    }
                    className={selectClass}
                  >
                    <option value="annual">Annual</option>
                    <option value="quarterly">Quarterly</option>
                    <option value="monthly">Monthly</option>
                  </select>
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-interaction">
                    Monthly fee interaction
                  </label>
                  <select
                    id="tpl-interaction"
                    value={templateDraft.pricingInteraction}
                    onChange={(e) =>
                      setTemplateDraft({
                        ...templateDraft,
                        pricingInteraction: e.target.value as ContractPricingInteraction,
                      })
                    }
                    className={selectClass}
                  >
                    {CONTRACT_INTERACTIONS.map((ci) => (
                      <option key={ci} value={ci}>
                        {ci === "additive" ? "Additive to monthly fees" : "Replaces monthly maintenance fees"}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-funding">
                    Funding mode
                  </label>
                  <select
                    id="tpl-funding"
                    value={templateDraft.funding}
                    onChange={(e) =>
                      setTemplateDraft({
                        ...templateDraft,
                        funding: e.target.value as "cash_only" | "fee_overdraft",
                      })
                    }
                    className={selectClass}
                  >
                    <option value="fee_overdraft">Fee overdraft</option>
                    <option value="cash_only">Cash only</option>
                  </select>
                </div>
                <div>
                  <label className="label-caps text-slate-400" htmlFor="tpl-currency">
                    Currency
                  </label>
                  <select
                    id="tpl-currency"
                    value={templateDraft.currency}
                    onChange={(e) => setTemplateDraft({ ...templateDraft, currency: e.target.value })}
                    className={selectClass}
                  >
                    {FEE_CURRENCIES.map((cur) => (
                      <option key={cur} value={cur}>
                        {cur}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <Textarea
                value={templateDraft.terms}
                onChange={(e) => setTemplateDraft({ ...templateDraft, terms: e.target.value })}
                className="min-h-20 border-slate-700 bg-slate-950/60 text-xs text-slate-200"
              />
              <Button
                type="button"
                size="sm"
                disabled={
                  mutationBusy ||
                  templateDraft.name.trim().length < 3 ||
                  !MONEY_REGEX.test(templateDraft.annualMinimum) ||
                  !RATE_REGEX.test(templateDraft.annualRatePercent) ||
                  templateDraft.terms.trim().length < 25
                }
                data-testid="button-save-contract-template"
                className="bg-amber-500 text-slate-950 hover:bg-amber-400"
                onClick={async () => {
                  const payload = {
                    ...templateDraft,
                    name: templateDraft.name.trim(),
                    terms: templateDraft.terms.trim(),
                  };
                  const res = editingTemplateId
                    ? await submitAction(`/management/templates/${editingTemplateId}`, payload, "PATCH")
                    : await submitAction("/management/templates", payload, "POST");
                  if (res) resetTemplateDraft();
                }}
              >
                {editingTemplateId ? "Update contract template" : "Save contract template"}
              </Button>
            </div>

            <div className="border-t border-slate-700 pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0 text-xs">
              <h3 className="text-sm font-semibold text-white">Saved contract templates ({managementTemplates.length})</h3>
              {managementTemplates.length === 0 ? (
                <p className="mt-3 border border-slate-700 p-5 text-slate-400">
                  No contract templates created yet. Save templates to quickly load pre-approved mandates and link them to structure rules.
                </p>
              ) : (
                <div className="mt-3 max-h-80 divide-y divide-slate-700 overflow-y-auto border border-slate-700">
                  {managementTemplates.map((tpl) => (
                    <div key={tpl.id} className="p-3 space-y-1.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold text-white">{tpl.name}</p>
                          <p className="text-slate-300">
                            {titleCaseEnum(tpl.contractType)} · {tpl.annualRatePercent}% /{" "}
                            {formatFeeMoney(tpl.annualMinimum, tpl.currency)} min · {titleCaseEnum(tpl.billingFrequency)}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {tpl.accountTypeFilter} × {tpl.ownershipStructureFilter} ·{" "}
                            {tpl.pricingInteraction === "replaces_monthly" ? "Replaces monthly" : "Additive"} ·{" "}
                            {tpl.funding === "fee_overdraft" ? "Overdraft" : "Cash-only"}
                          </p>
                        </div>
                        <div className="flex gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => loadTemplateIntoOffer(String(tpl.id))}
                            className="h-7 px-2 text-[11px] border-amber-500/40 text-amber-200"
                          >
                            Use
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => startEditTemplate(tpl)}
                            className="h-7 px-2 text-[11px] border-slate-600 text-slate-200"
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              askConfirm({
                                path: `/management/templates/${tpl.id}`,
                                method: "DELETE",
                                title: `Delete template "${tpl.name}"?`,
                                consequence: "Deletes this contract template. Existing issued contracts remain unchanged.",
                              })
                            }
                            className="h-7 px-2 text-rose-300 hover:bg-rose-500/10"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="grid gap-5 p-5 md:grid-cols-[.9fr_1.1fr]">
          <div>
            <h3 className="font-semibold text-white">Create management offer</h3>
            {managementTemplates.length > 0 && (
              <div className="mt-3">
                <label className="label-caps text-slate-400" htmlFor="management-load-template">
                  Load from contract template
                </label>
                <select
                  id="management-load-template"
                  value={selectedTemplateId}
                  onChange={(e) => loadTemplateIntoOffer(e.target.value)}
                  className={selectClass}
                >
                  <option value="">Custom contract terms…</option>
                  {managementTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} · {tpl.annualRatePercent}% / {formatFeeMoney(tpl.annualMinimum, tpl.currency)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <label className="label-caps mt-4 block text-slate-400" htmlFor="management-account">
              Client account
            </label>
            <select
              id="management-account"
              value={managementAccount}
              onChange={(e) => setManagementAccount(e.target.value)}
              className="mt-1 w-full border-b border-slate-600 bg-slate-900 py-2 text-sm text-white"
            >
              <option value="">Select an account</option>
              {overview.accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.userName} · {accountLabel(account)} · {formatCAD(account.balance)}
                </option>
              ))}
            </select>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-contract-type">
                  Contract type
                </label>
                <select
                  id="management-contract-type"
                  value={contractType}
                  onChange={(e) => setContractType(e.target.value as ContractType)}
                  className={selectClass}
                >
                  {CONTRACT_TYPES.map((ct) => (
                    <option key={ct} value={ct}>
                      {titleCaseEnum(ct)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-pricing-model">
                  Pricing model
                </label>
                <select
                  id="management-pricing-model"
                  value={pricingModel}
                  onChange={(e) => setPricingModel(e.target.value as ContractPricingModel)}
                  className={selectClass}
                >
                  {CONTRACT_PRICING_MODELS.map((m) => (
                    <option key={m} value={m}>
                      {titleCaseEnum(m)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-frequency">
                  Billing frequency
                </label>
                <select
                  id="management-frequency"
                  value={contractFrequency}
                  onChange={(e) =>
                    setContractFrequency(e.target.value as "monthly" | "quarterly" | "annual")
                  }
                  className={selectClass}
                >
                  <option value="annual">Annual</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-interaction">
                  Monthly fee interaction
                </label>
                <select
                  id="management-interaction"
                  value={pricingInteraction}
                  onChange={(e) =>
                    setPricingInteraction(e.target.value as ContractPricingInteraction)
                  }
                  className={selectClass}
                >
                  <option value="additive">Additive to monthly fees</option>
                  <option value="replaces_monthly">Replaces monthly fees</option>
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-funding">
                  Funding authorization
                </label>
                <select
                  id="management-funding"
                  value={contractFunding}
                  onChange={(e) => setContractFunding(e.target.value as "cash_only" | "fee_overdraft")}
                  className={selectClass}
                >
                  <option value="fee_overdraft">Fee overdraft</option>
                  <option value="cash_only">Cash only</option>
                </select>
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-currency">
                  Currency
                </label>
                <select
                  id="management-currency"
                  value={contractCurrency}
                  onChange={(e) => setContractCurrency(e.target.value)}
                  className={selectClass}
                >
                  {FEE_CURRENCIES.map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="label-caps mt-4 block text-slate-400" htmlFor="management-opening-date">
              Prospective contract opening date
            </label>
            <Input
              id="management-opening-date"
              type="date"
              min={minDate}
              value={openingDate}
              onChange={(e) => setOpeningDate(e.target.value)}
              className={inputClass}
            />
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-minimum">
                  Annual minimum · {contractCurrency}
                </label>
                <Input
                  id="management-minimum"
                  inputMode="decimal"
                  value={annualMinimum}
                  onChange={(e) => setAnnualMinimum(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="label-caps text-slate-400" htmlFor="management-rate">
                  Annual AUM rate · %
                </label>
                <Input
                  id="management-rate"
                  inputMode="decimal"
                  value={annualRate}
                  onChange={(e) => setAnnualRate(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <div className="mt-4 border-l-2 border-amber-500/50 bg-slate-900/40 p-3 text-xs leading-relaxed text-slate-300">
              <p className="font-semibold text-amber-200">
                Next charge:{" "}
                {validateBillingDate(openingDate)
                  ? dateLabel(managementDueDate(openingDate, 0, contractFrequency))
                  : "Not scheduled"}
              </p>
              <p className="mt-1">
                Arrears calculation ({titleCaseEnum(contractFrequency)} · {titleCaseEnum(pricingModel)}): valuation excludes cash and fee debt. Missing valuations block posting.
              </p>
            </div>
            <label className="label-caps mt-4 block text-slate-400" htmlFor="management-terms">
              New contract terms
            </label>
            <Textarea
              id="management-terms"
              value={managementTerms}
              onChange={(e) => setManagementTerms(e.target.value)}
              className="mt-2 min-h-32 border-slate-700 bg-slate-900/40 text-sm leading-relaxed text-slate-200"
            />
            <label className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-slate-300">
              <input
                type="checkbox"
                checked={autoActivateContract}
                onChange={(e) => setAutoActivateContract(e.target.checked)}
                className="mt-0.5 accent-amber-500"
              />
              Activate contract immediately (admin-authorized mandate without pending client click)
            </label>
            <label className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-slate-300">
              <input
                type="checkbox"
                checked={managementEligibility}
                onChange={(e) => setManagementEligibility(e.target.checked)}
                className="mt-0.5 accent-amber-500"
              />
              I confirm eligibility and account-specific disclosures have been reviewed. The client must independently accept this separate contract.
            </label>
            <Button
              className="mt-4 bg-amber-500 text-slate-950 hover:bg-amber-400"
              disabled={
                mutationBusy ||
                !managementAccount ||
                !openingDate ||
                !MONEY_REGEX.test(annualMinimum) ||
                !RATE_REGEX.test(annualRate) ||
                managementTerms.trim().length < 25 ||
                !managementEligibility
              }
              onClick={() =>
                void submitAction("/management/offers", {
                  accountId: Number(managementAccount),
                  openingDate,
                  annualMinimum,
                  annualRatePercent: annualRate,
                  terms: managementTerms.trim(),
                  eligibilityConfirmed: true,
                  contractType,
                  pricingModel,
                  billingFrequency: contractFrequency,
                  funding: contractFunding,
                  pricingInteraction,
                  currency: contractCurrency,
                  autoActivate: autoActivateContract,
                  templateId: selectedTemplateId ? Number(selectedTemplateId) : null,
                })
              }
            >
              {autoActivateContract ? "Create & activate contract" : "Offer separate contract"}
            </Button>
          </div>

          <div className="border-t border-slate-700 pt-5 md:border-l md:border-t-0 md:pl-5 md:pt-0">
            <h3 className="font-semibold text-white">Contract lifecycle &amp; evidence</h3>
            {(overview.contracts || []).length === 0 ? (
              <p className="mt-3 border border-slate-700 p-5 text-sm text-slate-400">
                No management contracts or offers have been recorded.
              </p>
            ) : (
              <div className="mt-3 divide-y divide-slate-700">
                {(overview.contracts || []).map((contract: ManagementContract) => {
                  const input = valuationInputs[contract.id] || {
                    aum: "",
                    evidence: "",
                    period: String(contract.nextPeriod),
                  };
                  const valuations = (overview.valuations || []).filter((value) => value.contractId === contract.id);
                  const cCurrency = contract.currency || "CAD";
                  return (
                    <article key={contract.id} className="py-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:justify-between">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold text-white">{contract.accountName}</p>
                            <span className="label-caps border border-slate-600 px-2 py-1">{contract.state}</span>
                            {contract.contractType && (
                              <span className="text-[11px] text-amber-300">
                                {titleCaseEnum(contract.contractType)}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-400">
                            {contract.userName || `Client ${contract.userId}`} · {contract.annualRatePercent}% /{" "}
                            {formatFeeMoney(contract.annualMinimum, cCurrency)}{" "}
                            {contract.billingFrequency || "annual"} · next {dateLabel(contract.nextChargeDate)}
                          </p>
                          <p className="mt-1 text-xs text-slate-500">
                            Opened {dateLabel(contract.openingDate)} ·{" "}
                            {contract.pricingInteraction === "replaces_monthly" ? "replaces monthly" : "additive"} ·{" "}
                            {contract.funding === "cash_only" ? "cash-only" : "fee overdraft"} · accepted{" "}
                            {dateLabel(contract.acceptedAt)}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={mutationBusy}
                            data-testid={`button-edit-management-${contract.id}`}
                            className="border-amber-500/40 text-amber-200 hover:bg-amber-500/10"
                            onClick={() =>
                              editingContractId === contract.id
                                ? setEditingContractId(null)
                                : startEditContract(contract)
                            }
                          >
                            <Edit3 className="mr-1 h-3.5 w-3.5" /> Edit
                          </Button>
                          {contract.state === "active" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={mutationBusy}
                              className="border-slate-600 text-white"
                              onClick={() =>
                                askConfirm({
                                  path: `/management/${contract.id}/state`,
                                  body: { state: "paused" },
                                  title: "Pause management contract?",
                                  consequence:
                                    "Pausing skips unbilled anniversary dates during the pause on resumption. No proration; recorded assessments remain unchanged.",
                                })
                              }
                            >
                              Pause
                            </Button>
                          )}
                          {contract.state === "paused" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={mutationBusy}
                              className="border-slate-600 text-white"
                              onClick={() =>
                                askConfirm({
                                  path: `/management/${contract.id}/state`,
                                  body: { state: "active" },
                                  title: "Resume management contract?",
                                  consequence:
                                    "The contract resumes prospectively. Anniversary dates skipped while paused are not billed; no proration applies.",
                                })
                              }
                            >
                              Resume
                            </Button>
                          )}
                          {contract.state !== "ended" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={mutationBusy}
                              className="border-rose-900 text-rose-200"
                              onClick={() =>
                                askConfirm({
                                  path: `/management/${contract.id}/state`,
                                  body: { state: "ended" },
                                  title: "End management contract?",
                                  consequence:
                                    "Future management assessments stop. Historical charges remain in the account ledger.",
                                })
                              }
                            >
                              End
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={mutationBusy}
                            className="border-rose-500/40 text-rose-300 hover:bg-rose-500/10"
                            data-testid={`button-delete-management-${contract.id}`}
                            onClick={() =>
                              askConfirm({
                                path: `/management/${contract.id}`,
                                method: "DELETE",
                                title: `Delete management contract #${contract.id}?`,
                                consequence:
                                  "This permanently deletes the management contract, its recorded valuations, and dependent management fee assessments and audit entries.",
                              })
                            }
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                          </Button>
                        </div>
                      </div>

                      {editingContractId === contract.id && editContractDraft && (
                        <div
                          className="mt-3 space-y-3 border border-slate-700 bg-slate-900/50 p-3 text-xs"
                          data-testid={`edit-contract-panel-${contract.id}`}
                        >
                          <p className="label-caps text-amber-300">Edit contract terms &amp; rates</p>
                          <div className="grid gap-3 sm:grid-cols-2">
                            <select
                              value={editContractDraft.contractType}
                              onChange={(e) =>
                                setEditContractDraft({
                                  ...editContractDraft,
                                  contractType: e.target.value as ContractType,
                                })
                              }
                              className={selectClass}
                            >
                              {CONTRACT_TYPES.map((ct) => (
                                <option key={ct} value={ct}>
                                  {titleCaseEnum(ct)}
                                </option>
                              ))}
                            </select>
                            <select
                              value={editContractDraft.pricingModel}
                              onChange={(e) =>
                                setEditContractDraft({
                                  ...editContractDraft,
                                  pricingModel: e.target.value as ContractPricingModel,
                                })
                              }
                              className={selectClass}
                            >
                              {CONTRACT_PRICING_MODELS.map((m) => (
                                <option key={m} value={m}>
                                  {titleCaseEnum(m)}
                                </option>
                              ))}
                            </select>
                            <select
                              value={editContractDraft.billingFrequency}
                              onChange={(e) =>
                                setEditContractDraft({
                                  ...editContractDraft,
                                  billingFrequency: e.target.value as "monthly" | "quarterly" | "annual",
                                })
                              }
                              className={selectClass}
                            >
                              <option value="annual">Annual</option>
                              <option value="quarterly">Quarterly</option>
                              <option value="monthly">Monthly</option>
                            </select>
                            <select
                              value={editContractDraft.pricingInteraction}
                              onChange={(e) =>
                                setEditContractDraft({
                                  ...editContractDraft,
                                  pricingInteraction: e.target.value as ContractPricingInteraction,
                                })
                              }
                              className={selectClass}
                            >
                              <option value="additive">Additive</option>
                              <option value="replaces_monthly">Replaces monthly</option>
                            </select>
                            <Input
                              inputMode="decimal"
                              value={editContractDraft.annualMinimum}
                              onChange={(e) =>
                                setEditContractDraft({ ...editContractDraft, annualMinimum: e.target.value })
                              }
                              placeholder="Annual minimum"
                              className={`${inputClass} font-mono tabular-nums`}
                            />
                            <Input
                              inputMode="decimal"
                              value={editContractDraft.annualRatePercent}
                              onChange={(e) =>
                                setEditContractDraft({ ...editContractDraft, annualRatePercent: e.target.value })
                              }
                              placeholder="Annual AUM rate %"
                              className={`${inputClass} font-mono tabular-nums`}
                            />
                          </div>
                          <Textarea
                            value={editContractDraft.terms}
                            onChange={(e) =>
                              setEditContractDraft({ ...editContractDraft, terms: e.target.value })
                            }
                            className="min-h-20 border-slate-700 bg-slate-950/60 text-xs text-slate-200"
                          />
                          <Input
                            value={editContractDraft.reason}
                            onChange={(e) =>
                              setEditContractDraft({ ...editContractDraft, reason: e.target.value })
                            }
                            placeholder="Audit reason for contract modification (required)"
                            className={inputClass}
                          />
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setEditingContractId(null);
                                setEditContractDraft(null);
                              }}
                              className="h-7 border-slate-600 text-slate-200"
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={
                                mutationBusy ||
                                editContractDraft.reason.trim().length < 3 ||
                                !MONEY_REGEX.test(editContractDraft.annualMinimum) ||
                                !RATE_REGEX.test(editContractDraft.annualRatePercent)
                              }
                              onClick={async () => {
                                const res = await submitAction(
                                  `/management/${contract.id}`,
                                  {
                                    contractType: editContractDraft.contractType,
                                    pricingModel: editContractDraft.pricingModel,
                                    billingFrequency: editContractDraft.billingFrequency,
                                    annualMinimum: editContractDraft.annualMinimum,
                                    annualRatePercent: editContractDraft.annualRatePercent,
                                    funding: editContractDraft.funding,
                                    pricingInteraction: editContractDraft.pricingInteraction,
                                    currency: editContractDraft.currency,
                                    terms: editContractDraft.terms.trim(),
                                    reason: editContractDraft.reason.trim(),
                                    confirmed: true,
                                  },
                                  "PATCH",
                                );
                                if (res) {
                                  setEditingContractId(null);
                                  setEditContractDraft(null);
                                }
                              }}
                              className="h-7 bg-amber-500 text-slate-950 hover:bg-amber-400"
                            >
                              Save contract updates
                            </Button>
                          </div>
                        </div>
                      )}

                      <details className="mt-3">
                        <summary className="cursor-pointer text-xs text-slate-400">Full contract terms</summary>
                        <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-400">
                          {contract.terms}
                        </p>
                      </details>
                      {contract.state === "active" && (
                        <div className="mt-4 border border-slate-700 bg-slate-900/40 p-3">
                          <p className="label-caps text-amber-200">
                            Record immutable holdings valuation · period {Number(input.period) + 1}
                          </p>
                          <p className="mt-1 text-xs text-slate-400">
                            Evidence-based period-end holdings only; exclude cash and fee debt. Missing valuation blocks this charge.
                          </p>
                          <div className="mt-3 grid gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label-caps text-slate-500" htmlFor={`valuation-aum-${contract.id}`}>
                                Confirmed AUM · {cCurrency}
                              </label>
                              <Input
                                id={`valuation-aum-${contract.id}`}
                                value={input.aum}
                                inputMode="decimal"
                                className={inputClass}
                                onChange={(e) =>
                                  setValuationInputs((v) => ({
                                    ...v,
                                    [contract.id]: { ...input, aum: e.target.value },
                                  }))
                                }
                              />
                            </div>
                            <div>
                              <label className="label-caps text-slate-500" htmlFor={`valuation-evidence-${contract.id}`}>
                                Evidence reference
                              </label>
                              <Input
                                id={`valuation-evidence-${contract.id}`}
                                value={input.evidence}
                                className={inputClass}
                                onChange={(e) =>
                                  setValuationInputs((v) => ({
                                    ...v,
                                    [contract.id]: { ...input, evidence: e.target.value },
                                  }))
                                }
                              />
                            </div>
                          </div>
                          <Button
                            size="sm"
                            className="mt-3 bg-amber-500 text-slate-950 hover:bg-amber-400"
                            disabled={
                              mutationBusy ||
                              !OPTIONAL_LARGE_MONEY_REGEX.test(input.aum) ||
                              input.evidence.trim().length < 10 ||
                              !/^\d+$/.test(input.period)
                            }
                            onClick={() =>
                              void submitAction(`/management/${contract.id}/valuations`, {
                                period: Number(input.period),
                                aum: input.aum,
                                evidence: input.evidence.trim(),
                                confirmed: true,
                              })
                            }
                          >
                            Record confirmed valuation
                          </Button>
                        </div>
                      )}
                      {valuations.length > 0 && (
                        <div className="mt-3 space-y-2">
                          {valuations.map((value) => (
                            <div key={value.id} className="border-l border-emerald-500/50 pl-3 text-xs text-slate-400">
                              <p>
                                Period {value.period + 1} · {dateLabel(value.valuationDate)} · holdings{" "}
                                {formatFeeMoney(value.aum, cCurrency)}
                              </p>
                              <p>Evidence: {value.evidence}</p>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ── SECTION 6: Scheduled Assessment Run Preview ── */}
      <section className="border border-slate-700 bg-slate-800/30">
        <div className="flex flex-col gap-3 border-b border-slate-700 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="label-caps text-slate-400">Scheduled assessment</p>
            <h2 className="mt-1 font-serif text-2xl text-white">Run preview</h2>
            <p className="mt-1 text-sm text-slate-400">Review every due enrollment before confirming the run.</p>
          </div>
          <Button
            variant="outline"
            disabled={preview.isFetching}
            onClick={() => void preview.refetch()}
            className="border-slate-600 text-white"
          >
            <RefreshCw className={`mr-2 h-4 w-4 ${preview.isFetching ? "animate-spin" : ""}`} /> Refresh preview
          </Button>
        </div>
        {preview.data ? (
          <>
            <div className="grid grid-cols-1 divide-y divide-slate-700 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              {(["payable", "unpaid", "skipped"] as const).map((kind) => {
                const items = preview.data.charges.filter((charge) => charge.outcome === kind);
                return (
                  <div key={kind} className="p-4">
                    <p className="label-caps text-slate-500">
                      {kind} · {items.length}
                    </p>
                    <p className="mt-1 font-mono text-lg tabular-nums text-white">
                      {formatCAD(items.reduce((sum, row) => sum + Number(row.total), 0))}
                    </p>
                  </div>
                );
              })}
            </div>
            <div className="divide-y divide-slate-700">
              {preview.data.charges.length === 0 ? (
                <p className="p-5 text-sm text-slate-400">No enrollments are due on {dateLabel(preview.data.today)}.</p>
              ) : (
                preview.data.charges.map((charge, i) => (
                  <div
                    key={`${charge.contractId ? `contract-${charge.contractId}` : `enrollment-${charge.enrollmentId}`}-${charge.dueDate}-${i}`}
                    className="grid gap-2 p-4 sm:grid-cols-[1fr_auto] sm:items-center"
                  >
                    <div>
                      <p className="text-sm font-semibold text-white">
                        {charge.userName} <span className="text-slate-500">· {nameForAccount(charge.accountId)}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-slate-400">
                        {charge.kind === "management"
                          ? `Management contract ${charge.contractId}`
                          : `Enrollment ${charge.enrollmentId}`}{" "}
                        · period {charge.period + 1} · due {dateLabel(charge.dueDate)} ·{" "}
                        {charge.funding === "fee_overdraft" ? "fee overdraft" : "cash-only"}
                        {charge.reason ? ` · ${charge.reason}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                      <span
                        className={`label-caps ${
                          charge.outcome === "payable"
                            ? "text-emerald-300"
                            : charge.outcome === "unpaid"
                              ? "text-amber-300"
                              : "text-slate-400"
                        }`}
                      >
                        {charge.outcome}
                      </span>
                      <span className="font-mono text-sm tabular-nums text-white">{formatCAD(charge.total)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="flex flex-col gap-3 border-t border-slate-700 p-5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-slate-400">
                Preview status: {preview.data.enabled ? "processing enabled" : "processing disabled"} ·{" "}
                {preview.data.timeZone}
              </p>
              <Button
                disabled={mutationBusy || !preview.data.enabled || preview.data.charges.length === 0}
                className="bg-amber-500 text-slate-950 hover:bg-amber-400"
                onClick={() =>
                  askConfirm({
                    path: "/run",
                    body: { confirmed: true, previewToken: preview.data.previewToken },
                    title: "Run the displayed fee assessment?",
                    consequence: `This will attempt reviewed due assessments using the recorded account cash ledgers. A changed preview must be refreshed and reviewed again. ${
                      preview.data.charges.some((charge) => charge.funding === "fee_overdraft")
                        ? "An overdraft-funded charge posts its full amount to the specifically authorized account ledger; cash-only assessments still require available funds."
                        : "Cash-only assessments require available funds; unavailable funds remain unpaid or skipped."
                    } No external-bank debit, investment sale, or forced liquidation will occur.`,
                  })
                }
              >
                <CircleDollarSign className="mr-2 h-4 w-4" /> Confirm and run
              </Button>
            </div>
          </>
        ) : (
          <p className="p-5 text-sm text-slate-400">Preview is unavailable. Retry before running charges.</p>
        )}
      </section>

      {runResults && (
        <section className="border border-emerald-700/50 bg-emerald-950/20 p-5" aria-live="polite">
          <h3 className="font-serif text-xl text-white">Run results</h3>
          {runResults.length ? (
            <div className="mt-3 divide-y divide-emerald-900/60">
              {runResults.map((row) => (
                <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <span>
                    {nameForAccount(row.accountId)} · period {row.period + 1} · {dateLabel(row.dueDate)}
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatCAD(row.total)} · {row.status}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-sm text-emerald-100/70">
              The service returned no assessment rows. Refresh the ledger to confirm the recorded outcome.
            </p>
          )}
        </section>
      )}

      {/* ── SECTION 7: Enrollments ── */}
      <section className="border border-slate-700 bg-slate-800/30">
        <div className="border-b border-slate-700 p-5">
          <p className="label-caps text-slate-400">Consent and lifecycle</p>
          <h2 className="mt-1 font-serif text-2xl text-white">Enrollments</h2>
        </div>
        {overview.enrollments.length === 0 ? (
          <div className="p-7 text-center">
            <Clock3 className="mx-auto h-6 w-6 text-slate-500" />
            <p className="mt-2 text-sm text-slate-400">No fee plans have been offered.</p>
            <p className="mt-1 text-xs text-slate-500">
              Offering a plan never enrolls the client; acceptance is recorded by the client only.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-700">
            {overview.enrollments.map((enrollment: FeeEnrollment) => (
              <div key={enrollment.id} className="p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold text-white">{enrollment.accountName}</h3>
                      <span className="label-caps border border-slate-600 px-2 py-1 text-slate-300">
                        {enrollment.state}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {enrollment.userName || `Client ${enrollment.userId}`} · {enrollment.schedule.name} v
                      {enrollment.schedule.version} ·{" "}
                      {formatFeeMoney(enrollment.schedule.total, enrollment.schedule.currency)} /{" "}
                      {enrollment.schedule.billingFrequency || "month"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      First date {dateLabel(enrollment.firstChargeDate)} · next date{" "}
                      {dateLabel(enrollment.nextChargeDate)} ·{" "}
                      {enrollment.acceptedAt
                        ? `client accepted ${dateLabel(enrollment.acceptedAt)}`
                        : "awaiting client consent"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {enrollment.state === "active" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={mutationBusy}
                        className="border-slate-600 text-white"
                        onClick={() =>
                          askConfirm({
                            path: `/enrollments/${enrollment.id}/state`,
                            body: { state: "paused" },
                            title: "Pause enrollment?",
                            consequence:
                              "Future fee processing will stop for this enrollment until it is resumed. Existing assessments are unchanged.",
                          })
                        }
                      >
                        Pause
                      </Button>
                    )}
                    {enrollment.state === "paused" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={mutationBusy}
                        className="border-slate-600 text-white"
                        onClick={() =>
                          askConfirm({
                            path: `/enrollments/${enrollment.id}/state`,
                            body: { state: "active" },
                            title: "Resume enrollment?",
                            consequence:
                              "This enrollment will again be eligible for future scheduled assessments under its accepted schedule.",
                          })
                        }
                      >
                        Resume
                      </Button>
                    )}
                    {enrollment.state !== "ended" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={mutationBusy}
                        className="border-rose-900 text-rose-200"
                        onClick={() =>
                          askConfirm({
                            path: `/enrollments/${enrollment.id}/state`,
                            body: { state: "ended" },
                            title: "End this enrollment?",
                            consequence:
                              "This stops future fees for this enrollment. Existing assessed charges remain in the ledger and are not automatically waived.",
                          })
                        }
                      >
                        End
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={mutationBusy}
                      className="border-rose-500/40 text-rose-300 hover:bg-rose-500/10"
                      data-testid={`button-delete-enrollment-${enrollment.id}`}
                      onClick={() =>
                        askConfirm({
                          path: `/enrollments/${enrollment.id}`,
                          method: "DELETE",
                          title: `Delete enrollment #${enrollment.id}?`,
                          consequence:
                            "This permanently removes this fee enrollment along with its dependent fee assessments and fee audit entries.",
                        })
                      }
                    >
                      <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                    </Button>
                  </div>
                </div>
                <button
                  type="button"
                  className="mt-3 flex items-center gap-1 text-xs text-slate-400 hover:text-white"
                  onClick={() => setOpenTerms(openTerms === enrollment.id ? null : enrollment.id)}
                >
                  {openTerms === enrollment.id ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}{" "}
                  {openTerms === enrollment.id ? "Hide" : "View"} accepted schedule terms
                </button>
                {openTerms === enrollment.id && (
                  <div className="mt-3 border-l border-amber-500/50 pl-4">
                    <div className="divide-y divide-slate-700">
                      {enrollment.schedule.components.map((component) => (
                        <div key={component.name} className="py-2">
                          <div className="flex justify-between gap-3 text-sm">
                            <span className="font-medium">{component.name}</span>
                            <span className="font-mono tabular-nums">
                              {formatFeeMoney(component.amount, enrollment.schedule.currency)}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-400">{component.serviceDescription}</p>
                        </div>
                      ))}
                    </div>
                    <p className="mt-3 whitespace-pre-wrap text-xs leading-relaxed text-slate-400">
                      {enrollment.schedule.terms}
                    </p>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── SECTION 8: Assessments & Audit ── */}
      <section className="border border-slate-700 bg-slate-800/30">
        <div className="border-b border-slate-700 p-5">
          <p className="label-caps text-slate-400">Recorded fee history</p>
          <h2 className="mt-1 font-serif text-2xl text-white">Assessments &amp; audit</h2>
          <p className="mt-1 text-xs text-slate-400">
            Latest 500 assessments and 100 append-only audit entries. Original transactions remain unchanged after a refund.
          </p>
        </div>
        <div className="grid lg:grid-cols-[1.15fr_.85fr]">
          <div className="divide-y divide-slate-700 lg:border-r lg:border-slate-700">
            <h3 className="label-caps px-5 py-3 text-slate-500">Assessment history</h3>
            {overview.assessments.length === 0 ? (
              <p className="p-5 text-sm text-slate-400">No assessments recorded.</p>
            ) : (
              overview.assessments.map((assessment: FeeAssessment) => (
                <AssessmentRow
                  key={assessment.id}
                  assessment={assessment}
                  accountName={nameForAccount(assessment.accountId)}
                  pending={mutationBusy}
                  onAction={(name) =>
                    askConfirm({
                      path: `/assessments/${assessment.id}/${name}`,
                      body: { confirmed: true, reason: "" },
                      title: `${name[0].toUpperCase()}${name.slice(1)} assessment ${assessment.id}?`,
                      consequence:
                        name === "retry"
                          ? "A new attempt will be made for this assessment against available recorded cash; no partial payment or overdraft."
                          : name === "waive"
                            ? "This marks the unpaid or skipped assessment as waived. It will remain in history and will not be collected."
                            : "This records a one-time refund against the paid assessment. The original payment remains visible in history.",
                    })
                  }
                  onDelete={() =>
                    askConfirm({
                      path: `/assessments/${assessment.id}`,
                      method: "DELETE",
                      title: `Delete assessment #${assessment.id}?`,
                      consequence:
                        "This permanently removes this fee assessment record and its linked fee audit entries. Linked ledger transactions, if any, remain in the main ledger unless deleted separately.",
                    })
                  }
                />
              ))
            )}
          </div>
          <div className="divide-y divide-slate-700">
            <h3 className="label-caps px-5 py-3 text-slate-500">Audit trail</h3>
            {overview.audit.length === 0 ? (
              <p className="p-5 text-sm text-slate-400">No audit events recorded.</p>
            ) : (
              [...overview.audit].reverse().map((entry) => (
                <div key={entry.id} className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <span className="text-sm font-medium text-white">{entry.action}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500">{dateLabel(entry.createdAt)}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={mutationBusy}
                        className="h-6 px-1.5 text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
                        data-testid={`button-delete-fee-audit-${entry.id}`}
                        onClick={() =>
                          askConfirm({
                            path: `/audit/${entry.id}`,
                            method: "DELETE",
                            title: `Delete fee audit entry #${entry.id}?`,
                            consequence: `This permanently removes the "${entry.action}" audit event from the database.`,
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    By {entry.actor}
                    {entry.enrollmentId ? ` · enrollment ${entry.enrollmentId}` : ""}
                    {entry.assessmentId ? ` · assessment ${entry.assessmentId}` : ""}
                  </p>
                  <pre className="mt-2 whitespace-pre-wrap break-words text-[10px] text-slate-500">
                    {JSON.stringify(entry.detail)}
                  </pre>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="fee-confirm-title"
            className="w-full max-w-lg border border-slate-600 bg-[#10221b] p-5 shadow-2xl"
          >
            <p className="label-caps text-amber-300">
              {confirmAction.method === "DELETE" ? "Confirm permanent deletion" : "Confirm fee action"}
            </p>
            <h2 id="fee-confirm-title" className="mt-2 font-serif text-2xl text-white">
              {confirmAction.title}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">{confirmAction.consequence}</p>
            {needsModalReason(confirmAction) && (
              <div className="mt-4">
                <label className="label-caps text-slate-400" htmlFor="fee-action-reason">
                  Required reason
                </label>
                <Textarea
                  id="fee-action-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="mt-1 border-slate-600 bg-slate-900 text-white"
                  placeholder="Record the reason for this action"
                />
              </div>
            )}
            {operationError && (
              <p role="alert" className="mt-3 text-sm text-rose-300">
                {operationError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Button
                variant="outline"
                className="border-slate-600 text-slate-200"
                disabled={mutationBusy}
                onClick={() => setConfirmAction(null)}
              >
                Cancel
              </Button>
              <Button
                className={
                  confirmAction.method === "DELETE"
                    ? "bg-rose-600 text-white hover:bg-rose-500"
                    : "bg-amber-500 text-slate-950 hover:bg-amber-400"
                }
                disabled={mutationBusy || (needsModalReason(confirmAction) && reason.trim().length < 3)}
                onClick={() => {
                  const isAssessmentAction = ["retry", "waive", "refund"].some((name) =>
                    confirmAction.path.endsWith(`/${name}`),
                  );
                  const body = isAssessmentAction
                    ? { confirmed: true, reason: reason.trim() }
                    : confirmAction.requireReason && confirmAction.body && typeof confirmAction.body === "object"
                      ? { ...(confirmAction.body as Record<string, unknown>), reason: reason.trim() }
                      : undefined;
                  void runConfirmedAction(body);
                }}
              >
                {mutationBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {confirmAction.method === "DELETE" ? "Delete permanently" : "Confirm action"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AssessmentRow({
  assessment,
  accountName,
  pending,
  onAction,
  onDelete,
}: {
  assessment: FeeAssessment;
  accountName: string;
  pending: boolean;
  onAction: (action: "retry" | "waive" | "refund") => void;
  onDelete: () => void;
}) {
  const kindLabel =
    assessment.kind === "management"
      ? "annual management"
      : assessment.kind === "custom"
        ? "one-time / custom"
        : "monthly services";

  return (
    <div className="p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-white">
              Assessment {assessment.id} · {kindLabel}
            </span>
            <span className="label-caps border border-slate-600 px-2 py-0.5 text-slate-300">
              {assessment.status}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            {accountName} · period {assessment.period + 1} · {dateLabel(assessment.dueDate)}
            {assessment.contractId ? ` · contract ${assessment.contractId}` : ""} ·{" "}
            {assessment.funding === "fee_overdraft" ? "authorized fee overdraft" : "cash only"}
            {assessment.transactionId ? ` · ledger transaction ${assessment.transactionId}` : ""}
          </p>
          {assessment.reason && <p className="mt-1 text-xs text-slate-500">Reason: {assessment.reason}</p>}
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm tabular-nums text-amber-300">{formatCAD(assessment.total)}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            className="h-6 px-1.5 text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
            data-testid={`button-delete-assessment-${assessment.id}`}
            onClick={onDelete}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <details className="mt-2 text-xs text-slate-400">
        <summary className="cursor-pointer">Itemization and calculation</summary>
        {assessment.components.map((item) => (
          <p key={item.name} className="mt-1 flex justify-between gap-3">
            <span>{item.name}</span>
            <span className="font-mono">{formatCAD(item.amount)}</span>
          </p>
        ))}
        {assessment.kind === "management" && (
          <pre className="mt-2 whitespace-pre-wrap break-words">{JSON.stringify(assessment.calculation, null, 2)}</pre>
        )}
      </details>
      {["unpaid", "skipped"].includes(assessment.status) && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            className="border-slate-600 text-white"
            onClick={() => onAction("retry")}
          >
            Retry
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            className="border-slate-600 text-white"
            onClick={() => onAction("waive")}
          >
            Waive
          </Button>
        </div>
      )}
      {assessment.status === "paid" && (
        <div className="mt-3">
          <Button
            size="sm"
            variant="outline"
            disabled={pending || assessment.refundTransactionId !== null}
            className="border-slate-600 text-white"
            onClick={() => onAction("refund")}
          >
            {assessment.refundTransactionId !== null ? "Refund recorded" : "Refund once"}
          </Button>
        </div>
      )}
    </div>
  );
}

function AccountMaintenanceCoverageSection({
  accounts,
  schedules,
  defaultScheduleId,
  filter,
  setFilter,
  search,
  setSearch,
  busy,
  rowScheduleOverrides,
  setRowScheduleOverrides,
  onConfirmAction,
}: {
  accounts: FeeOverviewAccount[];
  schedules: FeeSchedule[];
  defaultScheduleId: number | null;
  filter: "all" | "active" | "unenrolled" | "overdraft" | "exempt";
  setFilter: (next: "all" | "active" | "unenrolled" | "overdraft" | "exempt") => void;
  search: string;
  setSearch: (next: string) => void;
  busy: boolean;
  rowScheduleOverrides: Record<number, string>;
  setRowScheduleOverrides: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  onConfirmAction: (next: NonNullable<ConfirmAction>) => void;
}) {
  const filteredAccounts = accounts.filter((account) => {
    const isExempt = Boolean(account.maintenanceFeeExempt);
    const isActive = account.enrollmentState === "active";
    const isOverdrawn = Number(account.balance || 0) < 0;
    if (filter === "active" && (!isActive || isExempt)) return false;
    if (filter === "unenrolled" && (isExempt || isActive)) return false;
    if (filter === "overdraft" && !isOverdrawn) return false;
    if (filter === "exempt" && !isExempt) return false;
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return [
      account.userName,
      accountLabel(account),
      account.accountNumber || "",
      account.ownershipStructure || "",
      String(account.id),
    ].some((part) => part.toLowerCase().includes(query));
  });

  const statusText = (account: FeeOverviewAccount) => {
    if (account.maintenanceFeeExempt) return "Exempt";
    if (!account.enrollmentState) return "Unenrolled";
    const fundingText = account.enrollmentFunding === "fee_overdraft" ? "Fee overdraft" : "Cash only";
    const stateLabel = `${account.enrollmentState[0].toUpperCase()}${account.enrollmentState.slice(1)}`;
    return `${stateLabel} · ${fundingText}`;
  };

  return (
    <section className="border border-slate-700 bg-slate-800/30" data-testid="section-account-maintenance-coverage">
      <div className="flex flex-col gap-3 border-b border-slate-700 p-3.5 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="label-caps text-slate-400">All client accounts</p>
          <h2 className="mt-1 font-serif text-xl sm:text-2xl text-white">Account maintenance coverage</h2>
          <p className="mt-1 text-xs text-slate-400">
            Assign ownership structure, switch fee schedule per account, inspect overdraft exposure, and enforce, pause, charge, or exempt individual accounts.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center w-full lg:w-auto">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search client, structure, or account..."
            data-testid="input-fee-coverage-search"
            className="h-8 w-full border-slate-600 bg-slate-900 text-xs text-white placeholder:text-slate-500 sm:w-56"
          />
          <div className="flex items-center overflow-x-auto divide-x divide-slate-700 border border-slate-700 text-[11px] max-w-full">
            {(["all", "active", "unenrolled", "overdraft", "exempt"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`px-2.5 py-1.5 uppercase tracking-wider whitespace-nowrap shrink-0 transition-colors ${
                  filter === tab
                    ? "bg-amber-500 font-semibold text-slate-950"
                    : "bg-slate-900/60 text-slate-300 hover:bg-slate-800"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filteredAccounts.length === 0 ? (
        <div className="p-6 text-center text-sm text-slate-400">
          <ShieldAlert className="mx-auto mb-2 h-5 w-5 text-slate-500" />
          No accounts match the current maintenance filter.
        </div>
      ) : (
        <div className="max-h-[36rem] divide-y divide-slate-700 overflow-y-auto">
          {filteredAccounts.map((account) => {
            const isExempt = Boolean(account.maintenanceFeeExempt);
            const isOverdrawn = Number(account.balance || 0) < 0;
            const isActiveOverdraft =
              account.enrollmentState === "active" && account.enrollmentFunding === "fee_overdraft";
            const chosenScheduleId = rowScheduleOverrides[account.id]
              ? Number(rowScheduleOverrides[account.id])
              : account.enrollmentScheduleId ?? defaultScheduleId ?? undefined;
            return (
              <div
                key={account.id}
                data-testid={`account-maintenance-row-${account.id}`}
                className="flex flex-col gap-3 p-3.5 sm:p-4 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="text-sm font-semibold text-white">{account.userName}</span>
                    <span className="text-xs text-slate-300">{accountLabel(account)}</span>
                    <span className="text-[11px] text-slate-400">
                      {account.accountType}
                      {account.ownershipStructure ? ` · ${account.ownershipStructure}` : ""}
                    </span>
                    {account.accountNumber && (
                      <span className="font-mono text-[11px] text-slate-500">{account.accountNumber}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                    <span
                      className={
                        isExempt
                          ? "text-slate-400"
                          : isActiveOverdraft
                            ? "font-medium text-emerald-300"
                            : "font-medium text-amber-300"
                      }
                    >
                      {statusText(account)}
                    </span>
                    {account.enrollmentScheduleName && (
                      <span>
                        {account.enrollmentScheduleName} ({formatCAD(account.enrollmentTotal || "0")}/
                        {account.enrollmentFrequency || "mo"})
                      </span>
                    )}
                    {account.nextChargeDate && !isExempt && <span>Next due: {dateLabel(account.nextChargeDate)}</span>}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
                  <span
                    className={`mr-1 font-mono text-sm tabular-nums ${
                      isOverdrawn ? "font-semibold text-rose-300" : "text-white"
                    }`}
                  >
                    {formatCAD(account.balance)}
                    {isOverdrawn ? " · Overdraft" : ""}
                  </span>

                  <select
                    aria-label={`Ownership structure for ${accountLabel(account)}`}
                    disabled={busy}
                    value={account.ownershipStructure ?? ""}
                    onChange={(e) => {
                      const next = e.target.value;
                      onConfirmAction({
                        path: `/accounts/${account.id}/control`,
                        body: {
                          action: "set_structure",
                          ownershipStructure: next || null,
                        },
                        title: `Update ownership structure for ${accountLabel(account)}?`,
                        consequence:
                          "Updates the account's ownership structure classification and records an audit event.",
                      });
                    }}
                    className="h-7 w-full sm:w-auto sm:max-w-[140px] border border-slate-600 bg-slate-900 px-1.5 text-[11px] text-slate-200"
                  >
                    <option value="">Structure: Unset</option>
                    {FEE_OWNERSHIP_STRUCTURE_OPTIONS.filter((s) => s !== "ANY").map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>

                  {schedules.length > 0 && !isExempt && (
                    <select
                      aria-label={`Assign fee schedule for ${accountLabel(account)}`}
                      disabled={busy}
                      value={rowScheduleOverrides[account.id] ?? (account.enrollmentScheduleId ? String(account.enrollmentScheduleId) : "")}
                      onChange={(e) =>
                        setRowScheduleOverrides((prev) => ({
                          ...prev,
                          [account.id]: e.target.value,
                        }))
                      }
                      className="h-7 w-full sm:w-auto sm:max-w-[160px] border border-slate-600 bg-slate-900 px-1.5 text-[11px] text-slate-200"
                    >
                      <option value="">Default schedule</option>
                      {schedules.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({formatFeeMoney(s.total, s.currency)})
                        </option>
                      ))}
                    </select>
                  )}

                  {!isExempt ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy || account.enrollmentState === "paused"}
                        data-testid={`button-charge-now-${account.id}`}
                        className="h-7 px-2.5 text-[11px] border-amber-500/40 text-amber-200 hover:bg-amber-500/10 whitespace-nowrap shrink-0"
                        onClick={() =>
                          onConfirmAction({
                            path: `/accounts/${account.id}/control`,
                            body: {
                              action: "charge_now",
                              scheduleId: chosenScheduleId,
                              funding: "fee_overdraft",
                            },
                            title: `Charge service fee now for ${accountLabel(account)}?`,
                            consequence:
                              "This enrolls the account if needed, retries any unpaid assessment, or assesses the current period immediately into the ledger (posting into overdraft if cash is insufficient).",
                          })
                        }
                      >
                        Charge Now
                      </Button>
                      {!isActiveOverdraft ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          data-testid={`button-enforce-overdraft-${account.id}`}
                          className="h-7 px-2.5 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                          onClick={() =>
                            onConfirmAction({
                              path: `/accounts/${account.id}/control`,
                              body: {
                                action: "enroll_or_update",
                                scheduleId: chosenScheduleId,
                                funding: "fee_overdraft",
                                backfillFromOpening: true,
                              },
                              title: `Enforce overdraft maintenance on ${accountLabel(account)}?`,
                              consequence:
                                "Enrolls or updates this account under the selected fee-overdraft schedule and settles any due/missed maintenance fees in transaction history.",
                            })
                          }
                        >
                          Enforce Overdraft
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          className="h-7 px-2.5 text-[11px] border-slate-600 text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
                          onClick={() =>
                            onConfirmAction({
                              path: `/accounts/${account.id}/control`,
                              body: {
                                action: "enroll_or_update",
                                scheduleId: chosenScheduleId,
                                funding: "cash_only",
                              },
                              title: `Switch ${accountLabel(account)} to cash-only maintenance?`,
                              consequence:
                                "Future maintenance charges will only debit available cash and will not create an overdraft.",
                            })
                          }
                        >
                          Cash Only
                        </Button>
                      )}
                      {account.enrollmentState === "active" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          className="h-7 px-2.5 text-[11px] border-slate-600 text-slate-200 whitespace-nowrap shrink-0"
                          onClick={() =>
                            onConfirmAction({
                              path: `/accounts/${account.id}/control`,
                              body: { action: "pause" },
                              title: `Pause maintenance fees for ${accountLabel(account)}?`,
                              consequence:
                                "Future charges stop until resumed. Already posted fees remain in ledger history.",
                            })
                          }
                        >
                          Pause
                        </Button>
                      )}
                      {account.enrollmentState === "paused" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          className="h-7 px-2.5 text-[11px] border-slate-600 text-emerald-300 whitespace-nowrap shrink-0"
                          onClick={() =>
                            onConfirmAction({
                              path: `/accounts/${account.id}/control`,
                              body: { action: "resume" },
                              title: `Resume maintenance fees for ${accountLabel(account)}?`,
                              consequence:
                                "Future maintenance charges will resume on the next scheduled billing date.",
                            })
                          }
                        >
                          Resume
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        data-testid={`button-toggle-exempt-${account.id}`}
                        className="h-7 px-2.5 text-[11px] border-rose-900 text-rose-200 hover:bg-rose-950/30 whitespace-nowrap shrink-0"
                        onClick={() =>
                          onConfirmAction({
                            path: `/accounts/${account.id}/control`,
                            body: { action: "exempt" },
                            title: `Exempt ${accountLabel(account)} from maintenance fees?`,
                            consequence:
                              "Marks this account exempt from automatic maintenance fees and ends its active maintenance enrollment.",
                          })
                        }
                      >
                        Exempt
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      data-testid={`button-toggle-exempt-${account.id}`}
                      className="h-7 px-2.5 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10 whitespace-nowrap shrink-0"
                      onClick={() =>
                        onConfirmAction({
                          path: `/accounts/${account.id}/control`,
                          body: { action: "unexempt" },
                          title: `Re-enable maintenance fees for ${accountLabel(account)}?`,
                          consequence:
                            "Removes the maintenance fee exemption and re-enrolls this account if global mandatory enforcement is active.",
                        })
                      }
                    >
                      Re-enable
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

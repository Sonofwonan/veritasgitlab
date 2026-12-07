import { useState, useMemo } from "react";
import { accountCurrency, clientBalanceCurrency, formatBalance } from "@shared/balance-currency";
import { useAuth } from "@/hooks/use-auth";
import { useFundsAccess } from "@/hooks/use-funds-access";
import { accountLabel } from "@shared/account-display";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Search, ArrowRight, Building2, CheckCircle2, X } from "lucide-react";
import type { Account } from "@shared/schema";
import { DESTINATION_COUNTRIES, destinationCountryName, institutionalDestinationSchema } from "@shared/institutional-destination";
import { validateEntityName, validatePersonName } from "@shared/banking-validation";
import { useClientControls } from "@/hooks/use-client-controls";
import { Textarea } from "@/components/ui/textarea";

type Institution = { name: string; short: string; color: string; custom?: boolean };

const INSTITUTIONS = [
  { name: "RBC Dominion Securities", short: "RBC", color: "#003168" },
  { name: "TD Wealth Management", short: "TD", color: "#54B848" },
  { name: "BMO Nesbitt Burns", short: "BMO", color: "#0075BE" },
  { name: "Scotia Wealth Management", short: "BNS", color: "#EC111A" },
  { name: "CIBC Wood Gundy", short: "CIBC", color: "#8B0000" },
  { name: "National Bank Financial", short: "NBF", color: "#E31837" },
  { name: "Raymond James Canada", short: "RJ", color: "#003366" },
  { name: "Canaccord Genuity Wealth", short: "CF", color: "#003876" },
  { name: "Assante Wealth Management", short: "AW", color: "#1A5276" },
  { name: "Wealthsimple", short: "WS", color: "#00D37F" },
  { name: "Questrade", short: "QT", color: "#FF6B00" },
  { name: "Qtrade Direct Investing", short: "QTR", color: "#1B4F72" },
  { name: "HSBC InvestDirect", short: "HSBC", color: "#DB0011" },
  { name: "CI Direct Investing", short: "CI", color: "#E67E22" },
  { name: "Investia Financial Services", short: "INV", color: "#2E4057" },
  { name: "iA Financial Group", short: "iA", color: "#007A53" },
  { name: "Manulife Securities", short: "MFC", color: "#003B5C" },
  { name: "Sun Life Financial", short: "SLF", color: "#F5821F" },
  { name: "Desjardins Securities", short: "DES", color: "#009A44" },
  { name: "Fidelity Canada", short: "FID", color: "#289B48" },
  { name: "Credential Financial", short: "CRD", color: "#005B8E" },
];

function InstitutionAvatar({ inst, size = "md" }: { inst: typeof INSTITUTIONS[0]; size?: "sm" | "md" }) {
  const sz = size === "sm" ? "w-8 h-8 text-[10px]" : "w-11 h-11 text-xs";
  return (
    <div className={`${sz} rounded-lg flex items-center justify-center font-bold text-white shrink-0`} style={{ backgroundColor: inst.color }}>
      {inst.short.slice(0, 3)}
    </div>
  );
}

function InstitutionPicker({ onSelect }: { onSelect: (inst: Institution) => void }) {
  const [search, setSearch] = useState("");
  const filtered = INSTITUTIONS.filter(i =>
    i.name.toLowerCase().includes(search.toLowerCase()) ||
    i.short.toLowerCase().includes(search.toLowerCase())
  );
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">Choose a listed institution or enter another destination. Listing does not confirm transfer support.</p>
      <Button variant="outline" className="w-full" data-testid="institution-option-custom"
        onClick={() => onSelect({ name: "Other international institution", short: "Other", color: "#2E4057", custom: true })}>
        Other international institution
      </Button>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input
          placeholder="Search institution…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="pl-9"
          autoFocus
          data-testid="input-institution-search"
        />
      </div>
      <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
        {filtered.map(inst => (
          <button
            key={inst.name}
            onClick={() => onSelect(inst)}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-accent/10 transition-colors text-left group"
            data-testid={`institution-option-${inst.short}`}
          >
            <InstitutionAvatar inst={inst} size="sm" />
            <span className="text-sm font-medium group-hover:text-primary transition-colors">{inst.name}</span>
            <ArrowRight className="w-3.5 h-3.5 ml-auto text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
          </button>
        ))}
        {filtered.length === 0 && (
          <p className="text-center text-sm text-muted-foreground py-8">No institutions found</p>
        )}
      </div>
    </div>
  );
}

function TransferForm({
  institution,
  accounts,
  onBack,
  onSubmit,
  isPending,
}: {
  institution: Institution;
  accounts: Account[];
  onBack: () => void;
  onSubmit: (data: any) => void;
  isPending: boolean;
}) {
  const [portfolioId, setPortfolioId] = useState("");
  const { user } = useAuth();
  const { features } = useClientControls();
  const currency = clientBalanceCurrency(user);
  const access = useFundsAccess();
  const [transferType, setTransferType] = useState<"cash" | "in-kind">("in-kind");
  const [holderType, setHolderType] = useState<"own" | "other">("own");
  const [holderName, setHolderName] = useState("");
  const [institutionName, setInstitutionName] = useState(institution.custom ? "" : institution.name);
  const [institutionCountry, setInstitutionCountry] = useState(institution.custom ? "" : "CA");
  const [destinationDetails, setDestinationDetails] = useState("");
  const [validationError, setValidationError] = useState("");
  const destination = { institutionName, institutionCountry, destinationDetails,
    institutionAccountNumber: portfolioId, accountHolderType: holderType,
    accountHolderName: holderType === "own" ? null : holderName };

  const visibleAccounts = useMemo(
    () => accounts.filter((a: any) => !a.isHiddenFromClient),
    [accounts],
  );

  const totalValue = useMemo(() =>
    visibleAccounts.reduce((sum, a) => sum + Number(a.balance), 0),
    [visibleAccounts]
  );

  const portfolioSnapshot = visibleAccounts.map(a => ({
    id: a.id,
    accountType: a.accountType,
    balance: Number(a.balance),
  }));

  return (
    <div className="space-y-5">
      {/* Institution header */}
      <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/40 border border-border">
        <InstitutionAvatar inst={institution} />
        <div>
          <p className="font-semibold text-sm">{institution.name}</p>
          <button onClick={onBack} className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1 mt-0.5">
            <X className="w-3 h-3" /> Change institution
          </button>
        </div>
      </div>

      {institution.custom && (
        <div className="space-y-1.5">
          <Label htmlFor="destination-institution" className="text-xs font-medium text-muted-foreground">Receiving financial institution</Label>
          <Input id="destination-institution" value={institutionName} maxLength={200}
            onChange={e => setInstitutionName(e.target.value)} data-testid="input-destination-institution" />
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="destination-country" className="text-xs font-medium text-muted-foreground">Destination country or territory</Label>
        <select id="destination-country" className="w-full h-10 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          value={institutionCountry} onChange={e => setInstitutionCountry(e.target.value)} data-testid="select-destination-country">
          <option value="">Select a country or territory</option>
          {DESTINATION_COUNTRIES.map(code => ({ code, name: destinationCountryName(code) }))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="destination-details">Destination details (optional)</Label>
        <Textarea id="destination-details" value={destinationDetails} maxLength={1000}
          onChange={e => setDestinationDetails(e.target.value)} data-testid="input-destination-details" />
        <p className="text-xs text-muted-foreground">Provide verified branch, address or routing details if available. Do not include passwords, PINs or access codes. Your advisor will confirm any additional information needed.</p>
      </div>

      {/* Portfolio summary */}
      <div className="rounded-lg border border-border overflow-hidden">
        <div className="bg-muted/40 px-4 py-2.5 flex items-center justify-between border-b border-border">
          <span className="text-xs font-medium text-muted-foreground">Accounts to transfer</span>
          <span className="text-xs font-semibold tabular-nums text-foreground">
            {features.forceHideBalances ? "••••••" : `${formatBalance(totalValue,currency)} total`}
          </span>
        </div>
        <div className="divide-y divide-border/60">
          {visibleAccounts.map(a => {
            const acctCurr = accountCurrency(a, user);
            return (
              <div key={a.id} className="px-4 py-2.5 flex items-center justify-between" data-testid={`portfolio-account-row-${a.id}`}>
                <span className="text-sm text-foreground">
                  {accountLabel(a)}
                  {acctCurr !== currency && <span className="ml-1.5 text-xs font-mono text-muted-foreground">({acctCurr})</span>}
                </span>
                <span className="text-sm font-medium tabular-nums">
                  {features.forceHideBalances ? "••••••" : formatBalance(a.balance, acctCurr)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Portfolio ID */}
      <div className="space-y-1.5">
        <Label htmlFor="destination-account" className="text-xs font-medium">Receiving account or portfolio ID</Label>
        <Input
          id="destination-account"
          maxLength={100}
          placeholder="e.g. 401829401182 or GB29NWBK60161331926819"
          value={portfolioId}
          onChange={e => {
            setPortfolioId(e.target.value);
            if (validationError) setValidationError("");
          }}
          data-testid="input-institution-account-number"
        />
        <p className="text-xs text-muted-foreground">Use 4–34 alphanumeric characters (IBAN, custody ID, or brokerage account number) supplied by the receiving institution.</p>
      </div>

      {/* Account holder */}
      <div className="space-y-2">
        <Label className="text-xs">Account Holder at Receiving Institution</Label>
        <div className="grid grid-cols-2 gap-2">
          {(["own", "other"] as const).map(type => (
            <button
              key={type}
              type="button"
              onClick={() => setHolderType(type)}
              className={`p-3 rounded-lg border text-left transition-colors ${holderType === type
                ? "border-[var(--site-brand)] bg-[var(--site-soft-tint)] text-foreground dark:border-primary dark:bg-primary/15"
                : "border-border hover:border-foreground/30"}`}
              data-testid={`holder-type-${type}`}
            >
              <p className="font-semibold text-sm">{type === "own" ? "My Own Name" : "Another Person"}</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {type === "own" ? "Account registered in my name" : "Account in a third party's name"}
              </p>
            </button>
          ))}
        </div>
        {holderType === "other" && (
          <div className="space-y-1">
            <Input
              placeholder="Full legal name of account holder"
              maxLength={200}
              value={holderName}
              onChange={e => setHolderName(e.target.value)}
              data-testid="input-holder-name"
            />
            <p className="text-xs text-muted-foreground">Enter the full legal name as it appears on the receiving account.</p>
          </div>
        )}
      </div>

      {/* Transfer method */}
      <div className="space-y-2">
        <Label className="text-xs font-medium text-muted-foreground">Transfer method</Label>
        <div className="grid grid-cols-2 gap-2">
          {(["in-kind", "cash"] as const).map(type => (
            <button
              key={type}
              onClick={() => setTransferType(type)}
              className={`p-3 rounded-lg border text-left transition-colors ${transferType === type
                ? "border-[var(--site-brand)] bg-[var(--site-soft-tint)] text-foreground dark:border-primary dark:bg-primary/15"
                : "border-border hover:border-foreground/30"}`}
              data-testid={`transfer-type-${type}`}
            >
              <p className="font-semibold text-sm">{type === "in-kind" ? "In-Kind" : "Cash"}</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {type === "in-kind" ? "Securities re-registered as-is" : "Liquidate all, then wire cash"}
              </p>
            </button>
          ))}
        </div>
      </div>

      <p className="text-xs text-muted-foreground">This is a request only. Your advisor must verify the destination and transfer method before approval. Transfer support and settlement are not guaranteed.</p>
      {validationError && <p role="alert" className="text-sm text-destructive">{validationError}</p>}
      <Button
        className="w-full h-10 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
        data-funds-action=""
        disabled={isPending}
        onClick={() => {
          const instCheck = validateEntityName(institutionName, "Receiving financial institution");
          if (!instCheck.valid && !access.blocked) {
            setValidationError(instCheck.message);
            return;
          }
          const cleanPortfolioId = portfolioId.replace(/[\s-]/g, "");
          if (!/^[A-Za-z0-9]{4,34}$/.test(cleanPortfolioId) && !access.blocked) {
            setValidationError("Receiving account or portfolio ID must be 4 to 34 alphanumeric characters.");
            return;
          }
          if (holderType === "other" && !access.blocked) {
            const holderCheck = validatePersonName(holderName, {
              requireFullName: true,
              label: "Account holder name",
            });
            if (!holderCheck.valid) {
              setValidationError(holderCheck.message);
              return;
            }
          }
          const parsed = institutionalDestinationSchema.safeParse(destination);
          if (!parsed.success && !access.blocked) {
            setValidationError(parsed.error.issues[0].message);
            return;
          }
          setValidationError("");
          onSubmit({
          ...(parsed.success ? parsed.data : destination),
          accountType: "Full Portfolio",
          transferType,
          transferScope: "full-portfolio",
          partialAmount: totalValue.toFixed(2),
          portfolioSnapshot,
        }); }}
        data-testid="button-submit-institutional-transfer"
      >
        {isPending ? "Submitting…" : access.blocked ? "Transfer on hold" : features.forceHideBalances ? "Submit Transfer" : `Submit Transfer — ${formatBalance(totalValue,currency)}`}
      </Button>
    </div>
  );
}

// ─── Main Modal ───────────────────────────────────────────────────────────────
export function InstitutionalTransferModal({
  open,
  onClose,
  accounts,
  userId,
}: {
  open: boolean;
  onClose: () => void;
  accounts: Account[];
  userId: number;
}) {
  const [step, setStep] = useState<"pick" | "form" | "done">("pick");
  const [selectedInst, setSelectedInst] = useState<Institution | null>(null);
  const [submittedInstitution, setSubmittedInstitution] = useState("");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (data: any) =>
      apiRequest("POST", "/api/institutional-transfers", { ...data, userId }),
    onSuccess: (_response, data) => {
      setSubmittedInstitution(data.institutionName);
      queryClient.invalidateQueries({ queryKey: ["/api/institutional-transfers"] });
      setStep("done");
    },
    onError: (err: any) => {
      toast({ title: "Submission failed", description: err.message, variant: "destructive" });
    },
  });

  const handleClose = () => {
    setStep("pick");
    setSelectedInst(null);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={v => !v && handleClose()}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-sans text-xl font-semibold">
            <Building2 className="w-5 h-5 text-[var(--site-brand)] dark:text-primary" />
            {step === "pick" ? "Select Receiving Institution" :
             step === "form" ? "Full Portfolio Transfer" :
             "Request Submitted"}
          </DialogTitle>
        </DialogHeader>

        {step === "pick" && (
          <InstitutionPicker onSelect={inst => { setSelectedInst(inst); setStep("form"); }} />
        )}

        {step === "form" && selectedInst && (
          <TransferForm
            institution={selectedInst}
            accounts={accounts}
            onBack={() => setStep("pick")}
            onSubmit={data => mutation.mutate(data)}
            isPending={mutation.isPending}
          />
        )}

        {step === "done" && (
          <div className="text-center py-6 space-y-4">
            <div className="w-16 h-16 rounded-full bg-emerald-100 dark:bg-emerald-900/30 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8 text-emerald-600" />
            </div>
            <div>
              <h3 className="font-semibold text-lg">Transfer Request Submitted</h3>
              <p className="text-sm text-muted-foreground mt-1">
                Your full portfolio transfer to <strong>{submittedInstitution}</strong> is now pending admin review. All {accounts.length} accounts are included in this request. Transfer support and settlement remain subject to verification.
              </p>
            </div>
            <Button className="w-full" onClick={handleClose} data-testid="button-done-institutional-transfer">
              Done
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  Building2,
  Check,
  ChevronRight,
  Clock,
  Download,
  FileCheck2,
  FileText,
  FolderLock,
  Globe,
  Headphones,
  Languages,
  Laptop,
  LockKeyhole,
  LogOut,
  Mail,
  MapPin,
  MessageSquare,
  Moon,
  PencilLine,
  Plus,
  Shield,
  SlidersHorizontal,
  Sun,
  Trash2,
  UserRound,
  Users,
} from "lucide-react";
import {
  bankingPreferencesPath,
  contactDetailsPath,
  contactDetailsSchema,
  DEFAULT_BANKING_PREFERENCES,
  SUPPORTED_LANGUAGES,
  type Address,
  type BankingPreferences,
  type ContactDetails,
  type SupportedLanguage,
} from "@shared/client-settings";
import type {
  AuthorizedViewerRecord,
  BeneficiaryRecord,
  ClientDocumentRecord,
  TaxLotRecord,
} from "@shared/wealth-automation";
import { clientBalanceCurrency } from "@shared/balance-currency";
import { securityPaths } from "@shared/security";
import { ONBOARDING_COUNTRIES } from "@shared/onboarding-options";
import {
  formatPhoneHint,
  getPhoneFormatRule,
  getPostalHint,
  validateCityName,
  validatePhoneForCountry,
  validatePostalCodeForCountry,
  validateStreetAddress,
  validateStrictEmail,
} from "@shared/banking-validation";
import { CLIENT_FONT_SIZES, type ClientFontSize } from "@shared/client-controls";
import { useAuth } from "@/hooks/use-auth";
import { useClientUnreadCounts } from "@/hooks/use-chat";
import { useClientControls } from "@/hooks/use-client-controls";
import { useToast } from "@/hooks/use-toast";
import { LayoutShell } from "@/components/layout-shell";
import { SecuritySettings } from "@/components/security-settings";
import { ClientKycPanel } from "@/components/client-kyc-panel";
import { ClientNotificationsInbox } from "@/components/client-notifications-inbox";
import { ClientAdvisorChat } from "@/components/client-advisor-chat";
import { AddressLookupInput } from "@/components/address-lookup";
import { destinationCountryName } from "@shared/countries";
import { resolveCountryIsoCode } from "@shared/address-lookup";
import { apiRequest } from "@/lib/queryClient";
import { applyThemeMode, normalizeThemeMode, type ThemeMode } from "@/lib/theme";
import { downloadMonthlyStatementPdf, downloadTaxSummaryPdf } from "@/lib/pdf-documents";
import { LANGUAGE_LABELS, useLanguage } from "@/lib/i18n";
import { PWAInstallButton, useWebPush } from "@/lib/pwa";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type UserPreferences = {
  marketingEmails: boolean;
  securityAlerts: boolean;
  theme: ThemeMode;
};

type SettingsTab = "contact" | "kyc" | "security" | "custody" | "chat" | "notifications" | "preferences" | "support";

function parseSettingsTab(opts: {
  canViewKycTab: boolean;
  canViewChatTab: boolean;
  canViewNotificationsTab: boolean;
  canEditPreferences: boolean;
  canViewSupportTab: boolean;
}): SettingsTab {
  if (typeof window === "undefined") return "contact";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "kyc" && opts.canViewKycTab) return "kyc";
  if (raw === "security") return "security";
  if (raw === "custody") return "custody";
  if (raw === "chat" && opts.canViewChatTab) return "chat";
  if (raw === "notifications" && opts.canViewNotificationsTab) return "notifications";
  if (raw === "preferences" && opts.canEditPreferences) return "preferences";
  if (raw === "support" && opts.canViewSupportTab) return "support";
  return "contact";
}

type ContactPayload = ContactDetails & { currentPassword: string; code?: string; contactOtp?: string };
const blankAddress = (country = ""): Address => ({ line1: "", line2: "", city: "", region: "", postalCode: "", country });
const emptyContact = (): ContactDetails => ({ email: "", phoneNumber: "", residentialAddress: null, mailingAddress: null });

const TIMEOUT_OPTIONS: Array<{ value: BankingPreferences["sessionTimeoutMinutes"]; label: string; note: string }> = [
  { value: 5, label: "5 minutes", note: "Highest security for shared environments" },
  { value: 10, label: "10 minutes", note: "Short inactivity lock" },
  { value: 15, label: "15 minutes", note: "Balanced banking protection" },
  { value: 25, label: "25 minutes", note: "Standard private client session limit" },
];

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; description: string; icon: typeof Sun }> = [
  { value: "light", label: "Light", description: "Crisp white and stone private bank canvas", icon: Sun },
  { value: "dark", label: "Dark", description: "Deep emerald-slate palette for low light", icon: Moon },
  { value: "system", label: "System", description: "Matches your device display settings", icon: Laptop },
];

const CLIENT_FONT_SIZE_META: Record<ClientFontSize, { label: string; description: string }> = {
  compact: { label: "Compact", description: "Higher data density for tables" },
  standard: { label: "Standard", description: "Balanced institutional scale" },
  comfortable: { label: "Comfortable", description: "Clearer banking legibility" },
  large: { label: "Large", description: "Maximum reading clarity" },
};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message.replace(/^\d+:\s*/, "") : fallback;
}

function formatAddress(address: Address | null) {
  if (!address) return "Not provided";
  return [address.line1, address.line2, address.city, address.region, address.postalCode, address.country]
    .filter(Boolean)
    .join(", ");
}

function ContactInput({
  id,
  label,
  value,
  onChange,
  type = "text",
  autoComplete,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  autoComplete?: string;
  error?: string;
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id} className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type={type}
        autoComplete={autoComplete}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
      />
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function AddressFields({
  title,
  address,
  onChange,
  errors,
}: {
  title: string;
  address: Address;
  onChange: (address: Address) => void;
  errors: Record<string, string>;
}) {
  const change = (key: keyof Address, value: string) => onChange({ ...address, [key]: value });
  const prefix = title === "Residential address" ? "residentialAddress" : "mailingAddress";
  const resolvedIso = resolveCountryIsoCode(address.country);
  const selectCountryValue = resolvedIso ? destinationCountryName(resolvedIso) : address.country;

  return (
    <fieldset className="space-y-4 border-t border-slate-100 dark:border-border pt-5">
      <legend className="mb-1 pr-3 text-sm font-semibold text-slate-900 dark:text-foreground">{title}</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid min-w-0 gap-1.5 sm:col-span-2">
          <Label htmlFor={`${prefix}-country`} className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
            Country
          </Label>
          <select
            id={`${prefix}-country`}
            autoComplete="country-name"
            value={selectCountryValue}
            onChange={(event) => change("country", event.target.value)}
            data-testid={`select-${prefix}-country`}
            className="h-10 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-sm text-foreground"
          >
            <option value="">Select country first…</option>
            {ONBOARDING_COUNTRIES.map((c) => (
              <option key={c.v} value={c.v}>{c.l}</option>
            ))}
          </select>
          {errors[`${prefix}.country`] && <p className="text-xs text-destructive">{errors[`${prefix}.country`]}</p>}
        </div>

        <div className="grid min-w-0 gap-1.5 sm:col-span-2">
          <Label htmlFor={`${prefix}-line1`} className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
            Street address
          </Label>
          <AddressLookupInput
            id={`${prefix}-line1`}
            autoComplete="address-line1"
            value={address.line1}
            country={address.country}
            existingLine2={address.line2}
            onChange={(value) => change("line1", value)}
            onSelectAddress={(parts) =>
              onChange({
                ...address,
                line1: parts.line1,
                line2: parts.line2 ?? address.line2,
                city: parts.city || address.city,
                region: parts.region ?? address.region,
                postalCode: parts.postalCode || address.postalCode,
              })
            }
            data-testid={`input-${prefix}-line1`}
            className="h-10 rounded-md border-slate-200 dark:border-border bg-white dark:bg-background"
          />
          {errors[`${prefix}.line1`] && <p className="text-xs text-destructive">{errors[`${prefix}.line1`]}</p>}
        </div>

        <div className="sm:col-span-2">
          <ContactInput
            id={`${prefix}-line2`}
            label="Suite, apartment, or building (optional)"
            autoComplete="address-line2"
            value={address.line2}
            onChange={(value) => change("line2", value)}
            error={errors[`${prefix}.line2`]}
          />
        </div>
        <ContactInput
          id={`${prefix}-city`}
          label="City / town"
          autoComplete="address-level2"
          value={address.city}
          onChange={(value) => change("city", value)}
          error={errors[`${prefix}.city`]}
        />
        <ContactInput
          id={`${prefix}-region`}
          label="Province, state, or region (optional)"
          autoComplete="address-level1"
          value={address.region}
          onChange={(value) => change("region", value)}
          error={errors[`${prefix}.region`]}
        />
        <div className="sm:col-span-2">
          <ContactInput
            id={`${prefix}-postal`}
            label="Postal / ZIP code"
            autoComplete="postal-code"
            value={address.postalCode}
            onChange={(value) => change("postalCode", value)}
            error={errors[`${prefix}.postalCode`]}
          />
          <p className="mt-1 text-[11px] text-slate-600 dark:text-muted-foreground">{getPostalHint(address.country)}</p>
        </div>
      </div>
    </fieldset>
  );
}

export default function SettingsPage({
  profile = false,
  defaultTab,
}: { profile?: boolean; defaultTab?: SettingsTab } = {}) {
  const { user, logout } = useAuth();
  const { platform, features } = useClientControls();
  const { toast } = useToast();
  const { language, setLanguage, t } = useLanguage();
  const webPush = useWebPush();
  const [location] = useLocation();
  const searchString = useSearch();
  const queryClient = useQueryClient();
  const currency = clientBalanceCurrency(user);
  const advisorEmail = platform.advisorEmail || "veritaswealth@accountant.com";
  const canViewChatTab = features.canUseLiveChat && (features.canViewInboxTab || features.canViewSupportTab);
  const canViewNotificationsTab = features.canViewInboxTab || features.canEditPreferences;
  const { unreadNotifications, unreadChat } = useClientUnreadCounts(
    Boolean(user && (canViewChatTab || canViewNotificationsTab)),
  );
  const tabFlags = {
    canViewKycTab: features.canViewKycTab,
    canViewChatTab,
    canViewNotificationsTab,
    canEditPreferences: features.canEditPreferences,
    canViewSupportTab: features.canViewSupportTab,
  };
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    const parsed = parseSettingsTab(tabFlags);
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab")) {
      return parsed;
    }
    return defaultTab || parsed;
  });

  useEffect(() => {
    const allowed =
      activeTab === "contact" ||
      activeTab === "security" ||
      activeTab === "custody" ||
      (activeTab === "kyc" && features.canViewKycTab) ||
      (activeTab === "chat" && canViewChatTab) ||
      (activeTab === "notifications" && canViewNotificationsTab) ||
      (activeTab === "preferences" && features.canEditPreferences) ||
      (activeTab === "support" && features.canViewSupportTab);
    if (typeof window !== "undefined") {
      const raw = new URLSearchParams(window.location.search).get("tab");
      if (raw) {
        const nextParsed = parseSettingsTab({
          canViewKycTab: features.canViewKycTab,
          canViewChatTab,
          canViewNotificationsTab,
          canEditPreferences: features.canEditPreferences,
          canViewSupportTab: features.canViewSupportTab,
        });
        if (nextParsed !== activeTab) {
          setActiveTab(nextParsed);
        }
        return;
      }
    }
    if (!allowed) {
      setActiveTab("contact");
    }
  }, [
    location,
    searchString,
    features.canViewKycTab,
    canViewChatTab,
    canViewNotificationsTab,
    features.canEditPreferences,
    features.canViewSupportTab,
    activeTab,
  ]);

  const handleTabChange = (next: string) => {
    const allowed =
      next === "contact" ||
      next === "security" ||
      next === "custody" ||
      (next === "kyc" && features.canViewKycTab) ||
      (next === "chat" && canViewChatTab) ||
      (next === "notifications" && canViewNotificationsTab) ||
      (next === "preferences" && features.canEditPreferences) ||
      (next === "support" && features.canViewSupportTab);
    const valid = (allowed ? next : "contact") as SettingsTab;
    setActiveTab(valid);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", valid);
      window.history.replaceState({}, "", `${url.pathname}${url.search}`);
    }
  };

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ContactDetails>(emptyContact);
  const [phoneCountry, setPhoneCountry] = useState("Canada");
  const [currentPassword, setCurrentPassword] = useState("");
  const [code, setCode] = useState("");
  const [contactOtp, setContactOtp] = useState("");
  const [otpSending, setOtpSending] = useState(false);
  const [contactError, setContactError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [contactSaved, setContactSaved] = useState(false);

  // Documents & Estate State
  const nowDt = new Date();
  const [stmtYear, setStmtYear] = useState<number>(nowDt.getUTCFullYear());
  const [stmtMonth, setStmtMonth] = useState<number>(nowDt.getUTCMonth() + 1);
  const [stmtAccountId, setStmtAccountId] = useState<string>("all");
  const [stmtBusy, setStmtBusy] = useState<boolean>(false);
  const [benName, setBenName] = useState("");
  const [benRel, setBenRel] = useState("");
  const [benDesig, setBenDesig] = useState<"primary" | "contingent">("primary");
  const [benAlloc, setBenAlloc] = useState("100");
  const [viewerName, setViewerName] = useState("");
  const [viewerEmail, setViewerEmail] = useState("");
  const [viewerRel, setViewerRel] = useState("");
  const [viewerScope, setViewerScope] = useState<"read_only_statements" | "full_read_only" | "tax_advisor">("read_only_statements");
  const [docTitle, setDocTitle] = useState("");
  const [docCat, setDocCat] = useState<"statement" | "tax_letter" | "wire_receipt" | "advisory" | "compliance">("advisory");
  const [docSummary, setDocSummary] = useState("");

  const [clientFontSize, setClientFontSize] = useState<ClientFontSize>(() => {
    if (typeof window === "undefined") return "comfortable";
    const stored = window.localStorage.getItem("vw-client-font-size") as ClientFontSize | null;
    return stored && ["compact", "standard", "comfortable", "large"].includes(stored) ? stored : "comfortable";
  });

  const [userPrefs, setUserPrefs] = useState<UserPreferences>({
    marketingEmails: true,
    securityAlerts: true,
    theme: "light",
  });
  const [bankingPrefs, setBankingPrefs] = useState<BankingPreferences>(DEFAULT_BANKING_PREFERENCES);
  const [notificationsError, setNotificationsError] = useState("");
  const [notificationsSaved, setNotificationsSaved] = useState(false);
  const [portalError, setPortalError] = useState("");
  const [portalSaved, setPortalSaved] = useState(false);

  const userPrefsInitialized = useRef(false);
  const bankingPrefsInitialized = useRef(false);

  const contactQuery = useQuery<ContactDetails>({
    queryKey: [contactDetailsPath],
    queryFn: async () => (await apiRequest("GET", contactDetailsPath)).json(),
  });

  const bankingPrefsQuery = useQuery<BankingPreferences>({
    queryKey: [bankingPreferencesPath],
    queryFn: async () => (await apiRequest("GET", bankingPreferencesPath)).json(),
  });

  const accountsQuery = useQuery<any[]>({
    queryKey: ["/api/accounts"],
    queryFn: async () => (await apiRequest("GET", "/api/accounts")).json(),
    enabled: Boolean(user),
  });
  const beneficiariesQuery = useQuery<BeneficiaryRecord[]>({
    queryKey: ["/api/beneficiaries"],
    queryFn: async () => (await apiRequest("GET", "/api/beneficiaries")).json(),
    enabled: Boolean(user),
  });
  const viewersQuery = useQuery<AuthorizedViewerRecord[]>({
    queryKey: ["/api/authorized-viewers"],
    queryFn: async () => (await apiRequest("GET", "/api/authorized-viewers")).json(),
    enabled: Boolean(user),
  });
  const documentsQuery = useQuery<ClientDocumentRecord[]>({
    queryKey: ["/api/documents"],
    queryFn: async () => (await apiRequest("GET", "/api/documents")).json(),
    enabled: Boolean(user),
  });

  useEffect(() => {
    if (user && !userPrefsInitialized.current) {
      userPrefsInitialized.current = true;
      setUserPrefs({
        marketingEmails: user.marketingEmails ?? true,
        securityAlerts: user.securityAlerts ?? true,
        theme: normalizeThemeMode(user.theme),
      });
    }
  }, [user]);

  useEffect(() => {
    if (bankingPrefsQuery.data && !bankingPrefsInitialized.current) {
      bankingPrefsInitialized.current = true;
      setBankingPrefs(bankingPrefsQuery.data);
      if (bankingPrefsQuery.data.preferredLanguage) {
        setLanguage(bankingPrefsQuery.data.preferredLanguage);
      }
    }
  }, [bankingPrefsQuery.data, setLanguage]);

  const saveContact = useMutation({
    gcTime: 0,
    mutationFn: async (payload: ContactPayload) =>
      (await apiRequest("PATCH", contactDetailsPath, payload)).json() as Promise<ContactDetails>,
    onSuccess: async (saved) => {
      queryClient.setQueryData([contactDetailsPath], saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [contactDetailsPath] }),
        queryClient.invalidateQueries({ queryKey: [securityPaths.activity] }),
        queryClient.invalidateQueries({ queryKey: ["/api/user"] }),
      ]);
      setEditing(false);
      setCurrentPassword("");
      setCode("");
      setContactOtp("");
      setContactError("");
      setFieldErrors({});
      setContactSaved(true);
      saveContact.reset();
    },
    onError: (error) => {
      setContactError(errorMessage(error, "Your contact details could not be saved. Please try again."));
      saveContact.reset();
    },
  });

  const createBeneficiaryMutation = useMutation({
    mutationFn: async (payload: { fullName: string; relationship: string; designation: "primary" | "contingent"; allocationPercent: number }) =>
      (await apiRequest("POST", "/api/beneficiaries", payload)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/beneficiaries"] });
      setBenName(""); setBenRel(""); setBenAlloc("100");
      toast({ title: "Beneficiary added" });
    },
    onError: (err: any) => toast({ title: "Could not add beneficiary", description: err?.message, variant: "destructive" }),
  });

  const deleteBeneficiaryMutation = useMutation({
    mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/beneficiaries/${id}`)).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/beneficiaries"] }),
  });

  const createViewerMutation = useMutation({
    mutationFn: async (payload: { fullName: string; email: string; relationship: string; accessScope: string }) =>
      (await apiRequest("POST", "/api/authorized-viewers", payload)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/authorized-viewers"] });
      setViewerName(""); setViewerEmail(""); setViewerRel("");
      toast({ title: "Authorized viewer added" });
    },
    onError: (err: any) => toast({ title: "Could not add authorized viewer", description: err?.message, variant: "destructive" }),
  });

  const deleteViewerMutation = useMutation({
    mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/authorized-viewers/${id}`)).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/authorized-viewers"] }),
  });

  const createDocMutation = useMutation({
    mutationFn: async (payload: { title: string; category: string; summary?: string }) =>
      (await apiRequest("POST", "/api/documents", payload)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/documents"] });
      setDocTitle(""); setDocSummary("");
      toast({ title: "Document saved to vault" });
    },
    onError: (err: any) => toast({ title: "Could not save document", description: err?.message, variant: "destructive" }),
  });

  const deleteDocMutation = useMutation({
    mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/documents/${id}`)).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/documents"] }),
  });

  const saveNotificationsMutation = useMutation({
    mutationFn: async (payload: {
      marketingEmails: boolean;
      securityAlerts: boolean;
      banking: BankingPreferences;
    }) => {
      await Promise.all([
        apiRequest("PATCH", "/api/user", {
          marketingEmails: payload.marketingEmails,
          securityAlerts: payload.securityAlerts,
        }),
        apiRequest("PATCH", bankingPreferencesPath, payload.banking),
      ]);
    },
    onSuccess: async (_data, vars) => {
      queryClient.setQueryData([bankingPreferencesPath], vars.banking);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/user"] }),
        queryClient.invalidateQueries({ queryKey: [bankingPreferencesPath] }),
        queryClient.invalidateQueries({ queryKey: [securityPaths.activity] }),
      ]);
      setNotificationsError("");
      setNotificationsSaved(true);
    },
    onError: (error) =>
      setNotificationsError(errorMessage(error, "Notification and statement settings could not be saved.")),
  });

  const savePortalMutation = useMutation({
    mutationFn: async (payload: { theme: ThemeMode; banking: BankingPreferences }) => {
      await Promise.all([
        apiRequest("PATCH", "/api/user", { theme: payload.theme }),
        apiRequest("PATCH", bankingPreferencesPath, payload.banking),
      ]);
    },
    onSuccess: async (_data, vars) => {
      applyThemeMode(vars.theme);
      if (vars.banking.preferredLanguage) {
        setLanguage(vars.banking.preferredLanguage);
      }
      queryClient.setQueryData([bankingPreferencesPath], vars.banking);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/user"] }),
        queryClient.invalidateQueries({ queryKey: [bankingPreferencesPath] }),
        queryClient.invalidateQueries({ queryKey: [securityPaths.activity] }),
      ]);
      setPortalError("");
      setPortalSaved(true);
    },
    onError: (error) => setPortalError(errorMessage(error, "Portal preferences could not be saved.")),
  });

  const startEditing = () => {
    const contact = contactQuery.data ?? emptyContact();
    setDraft({
      ...contact,
      residentialAddress: contact.residentialAddress ? { ...contact.residentialAddress } : null,
      mailingAddress: contact.mailingAddress ? { ...contact.mailingAddress } : null,
    });
    setPhoneCountry(contact.residentialAddress?.country?.trim() || "Canada");
    setCurrentPassword("");
    setCode("");
    setContactOtp("");
    setContactError("");
    setFieldErrors({});
    setContactSaved(false);
    setEditing(true);
  };

  const sendContactOtp = async () => {
    setOtpSending(true);
    try {
      const res = await apiRequest("POST", "/api/client/contact-details/send-otp", { newEmail: draft.email });
      const data = await res.json();
      toast({
        title: data.sent ? "Confirmation code sent" : "Confirmation code generated",
        description: data.detail || `Dispatched to ${data.targetEmail}`,
      });
    } catch (err: any) {
      toast({ title: "Could not send code", description: err?.message, variant: "destructive" });
    } finally {
      setOtpSending(false);
    }
  };

  const submitContact = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saveContact.isPending) return;
    setContactError("");
    setFieldErrors({});
    const emailCheck = validateStrictEmail(draft.email);
    if (!emailCheck.valid) {
      setFieldErrors({ email: emailCheck.message });
      setContactError(emailCheck.message);
      return;
    }
    const parsed = contactDetailsSchema.safeParse({ ...draft, phoneCountry });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join(".");
        if (!errors[key]) errors[key] = issue.message;
      }
      setFieldErrors(errors);
      setContactError("Please review the highlighted contact details.");
      return;
    }
    for (const [kind, addr] of [
      ["residentialAddress", parsed.data.residentialAddress],
      ["mailingAddress", parsed.data.mailingAddress],
    ] as const) {
      if (!addr) continue;
      const streetCheck = validateStreetAddress(addr.line1, { rejectPoBox: kind === "residentialAddress", label: "Street address" });
      if (!streetCheck.valid) {
        setFieldErrors({ [`${kind}.line1`]: streetCheck.message });
        setContactError(streetCheck.message);
        return;
      }
      const cityCheck = validateCityName(addr.city, "City");
      if (!cityCheck.valid) {
        setFieldErrors({ [`${kind}.city`]: cityCheck.message });
        setContactError(cityCheck.message);
        return;
      }
      const postalCheck = validatePostalCodeForCountry(addr.postalCode, addr.country);
      if (!postalCheck.valid) {
        setFieldErrors({ [`${kind}.postalCode`]: postalCheck.message });
        setContactError(postalCheck.message);
        return;
      }
    }
    if (parsed.data.phoneNumber.trim()) {
      const phoneCheck = validatePhoneForCountry(parsed.data.phoneNumber, phoneCountry);
      if (!phoneCheck.valid) {
        setFieldErrors({ phoneNumber: phoneCheck.message || "Invalid phone number for selected country." });
        setContactError(phoneCheck.message || "Please enter a valid phone number for the selected country.");
        return;
      }
    }
    if (!currentPassword) {
      setContactError("Enter your current password to confirm these changes.");
      return;
    }
    const trimmedCode = code.trim();
    const compactCode = trimmedCode.replace(/[\s-]+/g, "");
    const normalizedAuthCode = /^\d{6}$/.test(compactCode) ? compactCode : trimmedCode;
    if (user?.twoFactorEnabled && !normalizedAuthCode) {
      setContactError("Enter an authenticator or recovery code to confirm these changes.");
      return;
    }
    saveContact.mutate({
      ...parsed.data,
      phoneCountry,
      currentPassword,
      ...(user?.twoFactorEnabled ? { code: normalizedAuthCode } : {}),
      ...(contactOtp.trim() ? { contactOtp: contactOtp.trim() } : {}),
    });
  };

  const setAddress = (kind: "residentialAddress" | "mailingAddress", address: Address | null) =>
    setDraft((value) => ({ ...value, [kind]: address }));

  const name = user?.name?.trim() || "Private Client";
  const accountStanding = (user as any)?.accountFrozen
    ? "On Hold"
    : user?.initialDepositStatus !== "completed" && user?.kycStatus && user.kycStatus !== "verified"
      ? "KYC Verification Required"
      : user?.initialDepositStatus === "required"
        ? "Activation Pending"
        : user?.initialDepositStatus === "pending_review"
          ? "Deposit Under Review"
          : "Active";

  return (
    <LayoutShell>
      <div className="mx-auto w-full max-w-6xl space-y-5">
        {/* ── Page Header ───────────────────────────────────────────────── */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between px-0.5">
          <div>
            <h1 className="font-sans text-[26px] sm:text-[30px] font-semibold tracking-tight text-slate-900 dark:text-foreground">
              {profile ? "Client Profile & Settings" : "Account Settings"}
            </h1>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
              Manage your verified banking identity, security credentials, statement delivery, and portal preferences.
            </p>
          </div>
          <div className="inline-flex w-fit items-center gap-1.5 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-card px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-muted-foreground">
            <LockKeyhole className="h-3.5 w-3.5 text-[var(--site-brand)] dark:text-primary" aria-hidden="true" />
            Protected client access
          </div>
        </div>

        {/* ── Client Identity Overview Strip ────────────────────────────── */}
        <section
          aria-label="Client profile summary"
          className="rounded-lg border border-slate-200/90 dark:border-border border-t-2 border-t-[var(--site-accent)]/80 bg-white dark:bg-card p-5 sm:px-6 shadow-sm"
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="flex min-w-0 items-center gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--site-brand)] text-white font-sans text-lg font-semibold">
                {name
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((part) => part[0]?.toUpperCase() || "")
                  .join("")}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="break-words text-base font-semibold text-slate-900 dark:text-foreground" data-testid="text-profile-name">
                    {name}
                  </p>
                  <span
                    className={cn(
                      "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium",
                      accountStanding === "Active"
                        ? "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300"
                        : "border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300",
                    )}
                  >
                    {accountStanding}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-muted-foreground">
                  <span>Private client</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Reporting Currency: <span className="font-mono font-medium text-slate-700 dark:text-foreground">{currency}</span>
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 gap-2 rounded-md border-slate-200 dark:border-border"
                disabled={logout.isPending}
                onClick={() => logout.mutate()}
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                {logout.isPending ? "Signing out…" : "Sign out"}
              </Button>
              {logout.isError && (
                <p role="alert" className="w-full text-xs text-destructive">
                  Could not sign out. Please try again.
                </p>
              )}
            </div>
          </div>
        </section>

        {/* ── Banking Settings Workspace (Rail + Detail Panels) ─────────── */}
        <Tabs
          value={activeTab}
          onValueChange={handleTabChange}
          className="grid grid-cols-1 gap-5 lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start"
        >
          <TabsList
            aria-label="Account settings sections"
            className="grid h-auto w-full grid-cols-2 gap-1 rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card p-1.5 sm:grid-cols-3 lg:flex lg:flex-col lg:items-stretch lg:gap-1"
          >
            {[
              { value: "contact", label: "Profile & Contact", icon: UserRound, badge: 0 },
              ...(features.canViewKycTab ? [{ value: "kyc", label: "KYC Verification", icon: FileCheck2, badge: 0 }] : []),
              { value: "security", label: "Security & Sessions", icon: Shield, badge: 0 },
              { value: "custody", label: "Documents & Estate", icon: FolderLock, badge: 0 },
              ...(canViewChatTab ? [{ value: "chat", label: "Live Chat", icon: MessageSquare, badge: unreadChat }] : []),
              ...(canViewNotificationsTab
                ? [{ value: "notifications", label: "Alerts & Inbox", icon: Bell, badge: unreadNotifications }]
                : []),
              ...(features.canEditPreferences
                ? [{ value: "preferences", label: "Portal & Display", icon: SlidersHorizontal, badge: 0 }]
                : []),
              ...(features.canViewSupportTab ? [{ value: "support", label: "Support", icon: Headphones, badge: 0 }] : []),
            ].map(({ value, label, icon: Icon, badge }) => (
              <TabsTrigger
                key={value}
                value={value}
                data-testid={`settings-tab-${value}`}
                className={cn(
                  "justify-between gap-2 rounded-md px-3 py-2.5 text-xs font-medium text-slate-600 dark:text-muted-foreground data-[state=active]:bg-[var(--site-brand)] data-[state=active]:text-white dark:data-[state=active]:bg-primary dark:data-[state=active]:text-primary-foreground data-[state=active]:shadow-none sm:text-[13px]",
                  value === "chat" && "border border-[var(--site-brand)]/20 bg-[var(--site-soft-tint)]/50 text-[var(--site-brand)] dark:border-primary/25 dark:bg-primary/5 dark:text-primary",
                )}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </span>
                {badge > 0 && (
                  <span
                    data-testid={`settings-tab-${value}-badge`}
                    className="inline-flex min-w-5 h-5 items-center justify-center rounded bg-emerald-600 px-1.5 text-[10px] font-semibold text-white tabular-nums shrink-0"
                  >
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>

          {/* ── 1. Profile & Contact ────────────────────────────────────── */}
          <TabsContent value="contact" className="m-0 space-y-5">
            <section
              aria-labelledby="identity-heading"
              className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden"
            >
              <div className="flex flex-col gap-2 border-b border-slate-100 dark:border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                <div>
                  <h2 id="identity-heading" className="text-sm font-semibold text-slate-900 dark:text-foreground">
                    Verified Legal Identity
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                    Regulatory client record verified during onboarding.
                  </p>
                </div>
                <a
                  className="inline-flex w-fit items-center gap-1.5 text-xs font-medium text-[var(--site-brand)] dark:text-primary hover:underline underline-offset-4"
                  href={`mailto:${advisorEmail}?subject=${encodeURIComponent("Legal name or KYC record update request")}`}
                >
                  Request legal name update <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>

              <dl className="divide-y divide-slate-100 dark:divide-border/60 px-5 sm:px-6">
                <div className="grid gap-1 py-4 sm:grid-cols-[12rem_1fr] sm:items-center sm:gap-5">
                  <dt className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Legal name</dt>
                  <dd className="break-words text-sm font-semibold text-slate-900 dark:text-foreground">{name}</dd>
                </div>
                <div className="grid gap-1 py-4 sm:grid-cols-[12rem_1fr] sm:items-center sm:gap-5">
                  <dt className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Account standing</dt>
                  <dd className="text-sm font-medium text-slate-900 dark:text-foreground">{accountStanding}</dd>
                </div>
              </dl>
            </section>

            <section
              aria-labelledby="contact-heading"
              className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden"
            >
              <div className="flex flex-col gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                <div>
                  <h2 id="contact-heading" className="text-sm font-semibold text-slate-900 dark:text-foreground">
                    Contact & Correspondence Details
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                    Your email, telephone number, and registered residential or mailing addresses.
                  </p>
                </div>
                {!editing && !contactQuery.isLoading && !contactQuery.isError && features.canEditContactDetails && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full gap-2 rounded-md border-slate-200 dark:border-border sm:w-auto"
                    onClick={startEditing}
                  >
                    <PencilLine className="h-3.5 w-3.5" /> Edit details
                  </Button>
                )}
              </div>

              <div className="px-5 py-4 sm:px-6">
                {contactQuery.isLoading ? (
                  <div aria-label="Loading contact details" className="space-y-4 py-2">
                    <div className="h-4 w-40 animate-pulse rounded-md bg-muted" />
                    <div className="h-4 w-64 max-w-full animate-pulse rounded-md bg-muted" />
                    <div className="h-4 w-52 max-w-full animate-pulse rounded-md bg-muted" />
                  </div>
                ) : contactQuery.isError ? (
                  <div
                    role="alert"
                    className="flex flex-col gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <p className="text-sm text-foreground">
                      Contact details could not be loaded. Your saved information has not been changed.
                    </p>
                    <Button variant="outline" size="sm" onClick={() => contactQuery.refetch()}>
                      Try again
                    </Button>
                  </div>
                ) : editing ? (
                  <form onSubmit={submitContact} className="space-y-5 py-1">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <ContactInput
                          id="contact-email"
                          label="Contact email"
                          type="email"
                          autoComplete="email"
                          value={draft.email}
                          onChange={(email) => {
                            setDraft((value) => ({ ...value, email }));
                            setContactSaved(false);
                          }}
                        />
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          {fieldErrors.email ? (
                            <p className="text-xs text-destructive">{fieldErrors.email}</p>
                          ) : <span />}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={otpSending || !draft.email.includes("@")}
                            onClick={sendContactOtp}
                            data-testid="button-send-contact-otp"
                            className="h-auto p-0 text-xs text-[var(--site-brand)] hover:bg-transparent hover:underline underline-offset-4"
                          >
                            {otpSending ? "Sending code..." : "Send Email Confirmation Code"}
                          </Button>
                        </div>
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="contact-phone-country" className="text-xs font-medium text-slate-600 dark:text-muted-foreground">
                          Phone country / region
                        </Label>
                        <select
                          id="contact-phone-country"
                          value={phoneCountry}
                          onChange={(event) => {
                            setPhoneCountry(event.target.value);
                            setContactSaved(false);
                            setFieldErrors((prev) => ({ ...prev, phoneNumber: "" }));
                          }}
                          className="h-10 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-sm text-foreground"
                        >
                          {ONBOARDING_COUNTRIES.map((c) => (
                            <option key={c.v} value={c.v}>{c.l}</option>
                          ))}
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <ContactInput
                          id="contact-phone"
                          label={`Phone number (${getPhoneFormatRule(phoneCountry)?.dialCode || "International"})`}
                          type="tel"
                          autoComplete="tel"
                          value={draft.phoneNumber}
                          onChange={(phoneNumber) => {
                            setDraft((value) => ({ ...value, phoneNumber }));
                            setContactSaved(false);
                          }}
                        />
                        <p className="mt-1 text-xs text-slate-600 dark:text-muted-foreground">
                          {formatPhoneHint(phoneCountry)}
                        </p>
                        {fieldErrors.phoneNumber && (
                          <p className="mt-1 text-xs text-destructive">{fieldErrors.phoneNumber}</p>
                        )}
                      </div>
                    </div>

                    <div className="space-y-4">
                      {draft.residentialAddress ? (
                        <AddressFields
                          title="Residential address"
                          address={draft.residentialAddress}
                          onChange={(address) => setAddress("residentialAddress", address)}
                          errors={fieldErrors}
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => setAddress("residentialAddress", blankAddress(phoneCountry || "Canada"))}
                          className="flex min-h-11 w-full items-center justify-between rounded-md border border-dashed border-slate-300 dark:border-border px-4 py-2.5 text-left text-xs font-semibold text-[var(--site-brand)] dark:text-primary hover:bg-slate-50 dark:hover:bg-muted/30"
                        >
                          <span className="inline-flex items-center gap-2">
                            <MapPin className="h-4 w-4" /> Add residential address
                          </span>
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      )}

                      {draft.mailingAddress ? (
                        <>
                          <AddressFields
                            title="Separate mailing address"
                            address={draft.mailingAddress}
                            onChange={(address) => setAddress("mailingAddress", address)}
                            errors={fieldErrors}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-xs text-slate-500 hover:text-foreground"
                            onClick={() => setAddress("mailingAddress", null)}
                          >
                            Remove separate mailing address
                          </Button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setAddress(
                              "mailingAddress",
                              draft.residentialAddress
                                ? { ...draft.residentialAddress }
                                : blankAddress(phoneCountry || "Canada"),
                            )
                          }
                          className="flex min-h-11 w-full items-center justify-between rounded-md border border-dashed border-slate-300 dark:border-border px-4 py-2.5 text-left text-xs font-semibold text-[var(--site-brand)] dark:text-primary hover:bg-slate-50 dark:hover:bg-muted/30"
                        >
                          <span className="inline-flex items-center gap-2">
                            <MapPin className="h-4 w-4" /> Add a separate mailing address
                          </span>
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      )}
                      {fieldErrors.residentialAddress && (
                        <p className="text-xs text-destructive">{fieldErrors.residentialAddress}</p>
                      )}
                      {fieldErrors.mailingAddress && (
                        <p className="text-xs text-destructive">{fieldErrors.mailingAddress}</p>
                      )}
                    </div>

                    <div className="grid gap-4 border-t border-slate-100 dark:border-border pt-5 sm:grid-cols-2">
                      <ContactInput
                        id="contact-current-password"
                        label="Current password"
                        type="password"
                        autoComplete="current-password"
                        value={currentPassword}
                        onChange={setCurrentPassword}
                      />
                      {user?.twoFactorEnabled && (
                        <ContactInput
                          id="contact-auth-code"
                          label="Authenticator or recovery code"
                          autoComplete="one-time-code"
                          value={code}
                          onChange={setCode}
                        />
                      )}
                      <ContactInput
                        id="contact-email-otp"
                        label="Email confirmation code (optional)"
                        autoComplete="one-time-code"
                        value={contactOtp}
                        onChange={setContactOtp}
                      />
                    </div>
                    <p className="text-xs text-slate-500 dark:text-muted-foreground">
                      Confirm identity with your password
                      {user?.twoFactorEnabled ? " and an authenticator or recovery code" : ""} to update contact records.
                    </p>

                    {contactError && (
                      <p role="alert" className="flex gap-2 rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        {contactError}
                      </p>
                    )}

                    <div className="flex flex-col-reverse gap-2 border-t border-slate-100 dark:border-border pt-4 sm:flex-row sm:justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        className="rounded-md"
                        disabled={saveContact.isPending}
                        onClick={() => {
                          setEditing(false);
                          setCurrentPassword("");
                          setCode("");
                          setContactError("");
                          setFieldErrors({});
                        }}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="submit"
                        className="rounded-md bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
                        disabled={saveContact.isPending}
                      >
                        {saveContact.isPending ? "Saving…" : "Save contact details"}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    {contactSaved && (
                      <p role="status" className="mb-3 flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        <Check className="h-4 w-4" />
                        Contact details saved.
                      </p>
                    )}
                    <dl className="divide-y divide-slate-100 dark:divide-border/60">
                      <div className="grid gap-1 py-3.5 sm:grid-cols-[12rem_1fr] sm:items-center sm:gap-5">
                        <dt className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Contact email</dt>
                        <dd className="break-words text-sm font-medium text-slate-900 dark:text-foreground">
                          {contactQuery.data?.email || "Not provided"}
                        </dd>
                      </div>
                      <div className="grid gap-1 py-3.5 sm:grid-cols-[12rem_1fr] sm:items-center sm:gap-5">
                        <dt className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Phone number</dt>
                        <dd className="break-words text-sm font-medium text-slate-900 dark:text-foreground">
                          {contactQuery.data?.phoneNumber || "Not provided"}
                        </dd>
                      </div>
                      <div className="grid gap-1 py-3.5 sm:grid-cols-[12rem_1fr] sm:items-start sm:gap-5">
                        <dt className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Residential address</dt>
                        <dd className="break-words text-sm font-medium leading-6 text-slate-900 dark:text-foreground">
                          {formatAddress(contactQuery.data?.residentialAddress ?? null)}
                        </dd>
                      </div>
                      <div className="grid gap-1 py-3.5 sm:grid-cols-[12rem_1fr] sm:items-start sm:gap-5">
                        <dt className="text-xs font-medium text-slate-500 dark:text-muted-foreground">Mailing address</dt>
                        <dd className="break-words text-sm font-medium leading-6 text-slate-900 dark:text-foreground">
                          {contactQuery.data?.mailingAddress
                            ? formatAddress(contactQuery.data.mailingAddress)
                            : contactQuery.data?.residentialAddress
                              ? "Same as residential address"
                              : "Not provided"}
                        </dd>
                      </div>
                    </dl>
                  </>
                )}
              </div>
            </section>
          </TabsContent>

          {/* ── 2. KYC Verification ─────────────────────────────────────── */}
          {features.canViewKycTab && (
            <TabsContent value="kyc" className="m-0">
              <ClientKycPanel />
            </TabsContent>
          )}

          {/* ── 3. Security & Sessions ──────────────────────────────────── */}
          <TabsContent value="security" className="m-0">
            <SecuritySettings />
          </TabsContent>

          {/* ── 3b. Documents, Statements, Beneficiaries & Vault ────────── */}
          <TabsContent value="custody" className="m-0 space-y-5" data-testid="settings-panel-custody">
            {/* Monthly Statements & Year-End Tax Letters */}
            <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
              <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                  <FileText className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                    {t("settings.statements", "Monthly Statements & Tax Letters")}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                    Download branded PDF account statements, Form 1099 / T5 consolidated tax letters, or queue a mailed copy.
                  </p>
                </div>
              </div>
              <div className="p-5 sm:px-6 space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Year</Label>
                    <select
                      value={stmtYear}
                      onChange={(e) => setStmtYear(Number(e.target.value))}
                      className="h-9 w-full rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-xs"
                    >
                      {[0, 1, 2, 3].map((offset) => {
                        const y = nowDt.getUTCFullYear() - offset;
                        return <option key={y} value={y}>{y}</option>;
                      })}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Month</Label>
                    <select
                      value={stmtMonth}
                      onChange={(e) => setStmtMonth(Number(e.target.value))}
                      className="h-9 w-full rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-xs"
                    >
                      {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                        <option key={m} value={m}>{new Date(Date.UTC(2025, m - 1, 1)).toLocaleDateString("en-US", { month: "long" })}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-slate-600 dark:text-muted-foreground">Account Scope</Label>
                    <select
                      value={stmtAccountId}
                      onChange={(e) => setStmtAccountId(e.target.value)}
                      className="h-9 w-full rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-xs"
                    >
                      <option value="all">All Visible Accounts</option>
                      {(accountsQuery.data || []).filter((a) => !a.isHiddenFromClient).map((a) => (
                        <option key={a.id} value={String(a.id)}>{a.displayName || a.accountType} ({a.accountNumber})</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={stmtBusy || !features.canExportStatements}
                    data-testid="button-download-monthly-pdf"
                    onClick={async () => {
                      setStmtBusy(true);
                      try {
                        const qs = new URLSearchParams({
                          year: String(stmtYear),
                          month: String(stmtMonth),
                          ...(stmtAccountId !== "all" ? { accountId: stmtAccountId } : {}),
                        });
                        const res = await apiRequest("GET", `/api/statements/monthly-data?${qs.toString()}`);
                        const data = await res.json();
                        downloadMonthlyStatementPdf({
                          statementPeriod: data.periodLabel,
                          generatedAt: new Date().toISOString(),
                          client: { name: data.clientName, email: data.clientEmail || user?.email || "" },
                          accounts: (data.accounts || []).map((a: any) => ({
                            id: a.id,
                            accountNumber: a.accountNumber,
                            accountType: a.label,
                            displayName: a.label,
                            currency: a.currency,
                            balance: a.balance,
                          })),
                          transactions: data.transactions || [],
                        });
                        toast({ title: "Statement PDF ready" });
                      } catch (err: any) {
                        toast({ title: "Statement failed", description: err?.message, variant: "destructive" });
                      } finally {
                        setStmtBusy(false);
                      }
                    }}
                    className="gap-1.5 text-xs bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
                  >
                    <Download className="h-3.5 w-3.5" /> Download Monthly Statement PDF
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={stmtBusy || !features.canExportStatements}
                    data-testid="button-download-tax-pdf"
                    onClick={async () => {
                      setStmtBusy(true);
                      try {
                        const [taxRes, lotsRes] = await Promise.all([
                          apiRequest("GET", `/api/statements/tax-summary?year=${stmtYear}`),
                          apiRequest("GET", "/api/investments/tax-lots"),
                        ]);
                        const summary = await taxRes.json();
                        const lots = (await lotsRes.json()) as TaxLotRecord[];
                        const realizedLots: Array<{ symbol: string; soldShares: number; realizedPnl: number; method: string; soldAt: string; currency: string }> = [];
                        for (const lot of lots) {
                          for (const ev of lot.realizedEvents || []) {
                            if (new Date(ev.soldAt).getUTCFullYear() === stmtYear) {
                              realizedLots.push({
                                symbol: lot.symbol,
                                soldShares: Number(ev.soldShares),
                                realizedPnl: Number(ev.realizedPnl),
                                method: ev.method,
                                soldAt: ev.soldAt,
                                currency: lot.currency,
                              });
                            }
                          }
                        }
                        downloadTaxSummaryPdf({
                          taxYear: stmtYear,
                          generatedAt: new Date().toISOString(),
                          client: { name: summary.clientName, email: summary.clientEmail || user?.email || "" },
                          totalInterestAndYield: Number(summary.fixedTermInterestIncome || 0),
                          totalDividends: Number(summary.dividendIncome || 0),
                          totalRealizedCapitalGain: Number(summary.realizedCapitalGains || 0),
                          totalFeesPaid: Number(summary.advisoryAndMaintenanceFeesPaid || 0),
                          currency: summary.displayCurrency || currency,
                          realizedLots,
                          dividends: [],
                        });
                        toast({ title: "Tax summary PDF ready" });
                      } catch (err: any) {
                        toast({ title: "Tax letter failed", description: err?.message, variant: "destructive" });
                      } finally {
                        setStmtBusy(false);
                      }
                    }}
                    className="gap-1.5 text-xs"
                  >
                    <Download className="h-3.5 w-3.5" /> Download Tax Summary PDF ({stmtYear})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={stmtBusy}
                    onClick={async () => {
                      setStmtBusy(true);
                      try {
                        await apiRequest("POST", "/api/statements/request-paper", {
                          accountId: stmtAccountId !== "all" ? Number(stmtAccountId) : null,
                          periodLabel: `${stmtYear}-${String(stmtMonth).padStart(2, "0")}`,
                        });
                        toast({ title: "Paper copy queued", description: "Added to Private Client postal fulfillment queue." });
                      } catch (err: any) {
                        toast({ title: "Request failed", description: err?.message, variant: "destructive" });
                      } finally {
                        setStmtBusy(false);
                      }
                    }}
                    className="gap-1.5 text-xs"
                  >
                    <Mail className="h-3.5 w-3.5" /> Request Paper Mail Copy
                  </Button>
                </div>
              </div>
            </section>

            {/* Beneficiaries (TOD / POD) */}
            <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
              <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                  <Users className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                    {t("settings.beneficiaries", "Transfer-on-Death Beneficiaries (TOD / POD)")}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                    Designate primary or contingent estate beneficiaries and percentage allocations.
                  </p>
                </div>
              </div>
              <div className="p-5 sm:px-6 space-y-4">
                <div className="grid gap-3 sm:grid-cols-4">
                  <Input placeholder="Full legal name" value={benName} onChange={(e) => setBenName(e.target.value)} className="h-9 text-xs" data-testid="input-ben-name" />
                  <Input placeholder="Relationship (e.g. Spouse)" value={benRel} onChange={(e) => setBenRel(e.target.value)} className="h-9 text-xs" data-testid="input-ben-rel" />
                  <select value={benDesig} onChange={(e) => setBenDesig(e.target.value as "primary" | "contingent")} className="h-9 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-xs">
                    <option value="primary">Primary</option>
                    <option value="contingent">Contingent</option>
                  </select>
                  <div className="flex gap-2">
                    <Input type="number" min={1} max={100} placeholder="%" value={benAlloc} onChange={(e) => setBenAlloc(e.target.value)} className="h-9 w-20 text-xs tabular-nums" />
                    <Button
                      type="button"
                      size="sm"
                      disabled={!benName.trim() || !benRel.trim() || createBeneficiaryMutation.isPending}
                      onClick={() => createBeneficiaryMutation.mutate({ fullName: benName.trim(), relationship: benRel.trim(), designation: benDesig, allocationPercent: Number(benAlloc) || 100 })}
                      data-testid="button-add-beneficiary"
                      className="h-9 gap-1 text-xs bg-[var(--site-brand)] text-white"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add
                    </Button>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-border/50">
                  {(beneficiariesQuery.data?.length ?? 0) === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No estate beneficiaries on file.</p>
                  ) : beneficiariesQuery.data!.map((b) => (
                    <div key={b.id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-foreground">{b.fullName}</span>
                        <span className="ml-2 text-slate-500">({b.relationship} · {b.designation} · {b.allocationPercent}%)</span>
                        <span className="ml-2 uppercase text-[10px] font-medium px-1.5 py-0.5 rounded border border-slate-200">{b.verificationStatus}</span>
                      </div>
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-slate-400 hover:text-destructive" onClick={() => deleteBeneficiaryMutation.mutate(b.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Authorized Read-Only Viewers */}
            <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
              <div className="border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                  {t("settings.authorizedViewers", "Authorized Viewers & Advisors")}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                  Grant read-only statement or tax reporting visibility to family members or CPAs.
                </p>
              </div>
              <div className="p-5 sm:px-6 space-y-4">
                <div className="grid gap-3 sm:grid-cols-4">
                  <Input placeholder="Full name" value={viewerName} onChange={(e) => setViewerName(e.target.value)} className="h-9 text-xs" />
                  <Input type="email" placeholder="Email address" value={viewerEmail} onChange={(e) => setViewerEmail(e.target.value)} className="h-9 text-xs" />
                  <Input placeholder="Relationship (e.g. CPA)" value={viewerRel} onChange={(e) => setViewerRel(e.target.value)} className="h-9 text-xs" />
                  <div className="flex gap-2">
                    <select value={viewerScope} onChange={(e) => setViewerScope(e.target.value as any)} className="h-9 flex-1 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-2 text-xs">
                      <option value="read_only_statements">Statements Only</option>
                      <option value="tax_advisor">Tax Advisor</option>
                      <option value="full_read_only">Full Read-Only</option>
                    </select>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!viewerName.trim() || !viewerEmail.includes("@") || !viewerRel.trim() || createViewerMutation.isPending}
                      onClick={() => createViewerMutation.mutate({ fullName: viewerName.trim(), email: viewerEmail.trim(), relationship: viewerRel.trim(), accessScope: viewerScope })}
                      className="h-9 text-xs bg-[var(--site-brand)] text-white"
                    >
                      Grant
                    </Button>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-border/50">
                  {(viewersQuery.data?.length ?? 0) === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No authorized viewers configured.</p>
                  ) : viewersQuery.data!.map((v) => (
                    <div key={v.id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-foreground">{v.fullName}</span>
                        <span className="ml-2 text-slate-500">{v.email} · {v.relationship} · {v.accessScope.replace(/_/g, " ")}</span>
                      </div>
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-slate-400 hover:text-destructive" onClick={() => deleteViewerMutation.mutate(v.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Encrypted Document Vault */}
            <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
              <div className="border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                  {t("settings.documentVault", "Encrypted Document Vault")}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                  Archive certified custody letters, tax records, and institutional advisory files.
                </p>
              </div>
              <div className="p-5 sm:px-6 space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <Input placeholder="Document title" value={docTitle} onChange={(e) => setDocTitle(e.target.value)} className="h-9 text-xs" />
                  <select value={docCat} onChange={(e) => setDocCat(e.target.value as any)} className="h-9 rounded-md border border-slate-200 dark:border-border bg-white dark:bg-background px-3 text-xs">
                    <option value="advisory">Advisory Note</option>
                    <option value="statement">Statement</option>
                    <option value="tax_letter">Tax Letter</option>
                    <option value="wire_receipt">Wire Receipt</option>
                    <option value="compliance">Compliance Filing</option>
                  </select>
                  <div className="flex gap-2">
                    <Input placeholder="Summary note (optional)" value={docSummary} onChange={(e) => setDocSummary(e.target.value)} className="h-9 text-xs" />
                    <Button
                      type="button"
                      size="sm"
                      disabled={docTitle.trim().length < 2 || createDocMutation.isPending}
                      onClick={() => createDocMutation.mutate({ title: docTitle.trim(), category: docCat, summary: docSummary.trim() || undefined })}
                      className="h-9 text-xs bg-[var(--site-brand)] text-white"
                    >
                      Save
                    </Button>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-border/50">
                  {(documentsQuery.data?.length ?? 0) === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No documents archived in your vault yet.</p>
                  ) : documentsQuery.data!.map((d) => (
                    <div key={d.id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-foreground">{d.title}</span>
                        <span className="ml-2 uppercase text-[10px] text-slate-500">{d.category.replace(/_/g, " ")}</span>
                        {d.summary && <p className="text-[11px] text-slate-500 mt-0.5">{d.summary}</p>}
                      </div>
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-slate-400 hover:text-destructive" onClick={() => deleteDocMutation.mutate(d.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </TabsContent>

          {/* ── 4. Dedicated Live Chat ─────────────────────────────────── */}
          {canViewChatTab && (
            <TabsContent value="chat" className="m-0 space-y-4" data-testid="settings-panel-chat">
              <ClientAdvisorChat />
            </TabsContent>
          )}

          {/* ── 5. Alerts, Inbox & Statements ───────────────────────────── */}
          {canViewNotificationsTab && (
          <TabsContent value="notifications" className="m-0 space-y-5" data-testid="settings-panel-notifications">
            {features.canViewInboxTab && <ClientNotificationsInbox />}
            {features.canEditPreferences && (
              <div className="grid gap-5 xl:grid-cols-[1.15fr_0.85fr] xl:items-start">
                <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
                  <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                      <Bell className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                        Alert Preferences
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                        Choose which security, transfer, and briefing notices you receive.
                      </p>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-border/60 px-5 sm:px-6">
                    <div className="flex items-start justify-between gap-4 py-4">
                      <div className="pr-2">
                        <Label htmlFor="security-alerts" className="text-sm font-medium text-slate-900 dark:text-foreground">
                          Security &amp; sign-in alerts
                        </Label>
                        <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">
                          Immediate notices for password updates, authenticator changes, and new sign-ins.
                        </p>
                      </div>
                      <Switch
                        id="security-alerts"
                        checked={userPrefs.securityAlerts}
                        onCheckedChange={(checked) => {
                          setUserPrefs((v) => ({ ...v, securityAlerts: checked }));
                          setBankingPrefs((v) => ({ ...v, loginAlerts: checked }));
                          setNotificationsSaved(false);
                          setNotificationsError("");
                        }}
                        aria-label="Security alerts preference"
                      />
                    </div>

                    <div className="flex items-start justify-between gap-4 py-4">
                      <div className="pr-2">
                        <Label htmlFor="transaction-alerts" className="text-sm font-medium text-slate-900 dark:text-foreground">
                          Transfer &amp; wire activity alerts
                        </Label>
                        <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">
                          Notifications when deposits clear, wire transfers execute, or fee notices are posted.
                        </p>
                      </div>
                      <Switch
                        id="transaction-alerts"
                        checked={bankingPrefs.transactionAlerts}
                        onCheckedChange={(checked) => {
                          setBankingPrefs((v) => ({ ...v, transactionAlerts: checked }));
                          setNotificationsSaved(false);
                          setNotificationsError("");
                        }}
                        aria-label="Transaction alerts preference"
                      />
                    </div>

                    <div className="flex items-start justify-between gap-4 py-4">
                      <div className="pr-2">
                        <Label htmlFor="marketing-emails" className="text-sm font-medium text-slate-900 dark:text-foreground">
                          Private wealth briefings &amp; research
                        </Label>
                        <p className="mt-1 text-xs text-slate-500 dark:text-muted-foreground">
                          Quarterly investment outlooks, estate notes, and institutional commentary.
                        </p>
                      </div>
                      <Switch
                        id="marketing-emails"
                        checked={userPrefs.marketingEmails}
                        onCheckedChange={(checked) => {
                          setUserPrefs((v) => ({ ...v, marketingEmails: checked }));
                          setNotificationsSaved(false);
                          setNotificationsError("");
                        }}
                        aria-label="Marketing emails preference"
                      />
                    </div>
                  </div>
                </section>

                <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
                  <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                      <FileText className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                        Statements &amp; Delivery
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                        How monthly statements and tax confirmations are delivered.
                      </p>
                    </div>
                  </div>

                  <div className="grid gap-3 p-5 sm:px-6">
                    {[
                      {
                        value: "electronic" as const,
                        title: "Paperless (Electronic only)",
                        desc: "Encrypted PDF statements and tax slips in your client portal.",
                      },
                      {
                        value: "electronic_and_mail" as const,
                        title: "Electronic & Mailed Paper",
                        desc: "Portal access plus physical copies sent to your mailing address.",
                      },
                    ].map((opt) => {
                      const selected = bankingPrefs.statementDelivery === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setBankingPrefs((v) => ({ ...v, statementDelivery: opt.value }));
                            setNotificationsSaved(false);
                            setNotificationsError("");
                          }}
                          aria-pressed={selected}
                          className={cn(
                            "flex flex-col items-start rounded-md border p-4 text-left transition-colors",
                            selected
                              ? "border-[var(--site-brand)] dark:border-primary bg-[var(--site-soft-tint)] dark:bg-primary/10"
                              : "border-slate-200 dark:border-border hover:border-slate-300 dark:hover:border-primary/40",
                          )}
                        >
                          <span className="flex w-full items-center justify-between gap-2 text-sm font-semibold text-slate-900 dark:text-foreground">
                            {opt.title}
                            {selected && <Check className="h-4 w-4 text-[var(--site-brand)] dark:text-primary shrink-0" />}
                          </span>
                          <span className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-muted-foreground">
                            {opt.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-col gap-3 border-t border-slate-100 dark:border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                    <div>
                      {notificationsError && (
                        <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          {notificationsError}
                        </p>
                      )}
                      {notificationsSaved && (
                        <p role="status" className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          <Check className="h-3.5 w-3.5 shrink-0" />
                          Preferences saved.
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      className="w-full rounded-md bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white sm:w-auto"
                      disabled={saveNotificationsMutation.isPending}
                      onClick={() => {
                        setNotificationsError("");
                        setNotificationsSaved(false);
                        saveNotificationsMutation.mutate({
                          marketingEmails: userPrefs.marketingEmails,
                          securityAlerts: userPrefs.securityAlerts,
                          banking: bankingPrefs,
                        });
                      }}
                    >
                      {saveNotificationsMutation.isPending ? "Saving…" : "Save preferences"}
                    </Button>
                  </div>
                </section>
              </div>
            )}
          </TabsContent>
          )}

          {/* ── 4. Portal & Display ─────────────────────────────────────── */}
          {features.canEditPreferences && (
            <TabsContent value="preferences" className="m-0 space-y-5">
              {features.lockClientThemeAndFont && (
                <div
                  role="status"
                  className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
                >
                  <p className="font-semibold">Display Theme &amp; Font Size Locked</p>
                  <p className="mt-0.5 opacity-90">
                    Portal appearance and display text size are currently standardized by Private Client Operations. Session inactivity lock remains adjustable below.
                  </p>
                </div>
              )}
              <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
                <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                    <Sun className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">Portal Appearance</h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                      Choose your display theme across your accounts and portfolio views.
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 p-5 sm:grid-cols-3 sm:px-6">
                  {THEME_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = userPrefs.theme === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={features.lockClientThemeAndFont}
                        data-testid={`theme-option-${opt.value}`}
                        aria-pressed={active}
                        onClick={() => {
                          if (features.lockClientThemeAndFont) return;
                          setUserPrefs((v) => ({ ...v, theme: opt.value }));
                          applyThemeMode(opt.value);
                          setPortalSaved(false);
                          setPortalError("");
                        }}
                        className={cn(
                          "flex flex-col items-start rounded-md border p-3.5 text-left transition-colors disabled:opacity-60 disabled:cursor-not-allowed",
                          active
                            ? "border-[var(--site-brand)] dark:border-primary bg-[var(--site-soft-tint)] dark:bg-primary/10"
                            : "border-slate-200 dark:border-border hover:border-slate-300 dark:hover:border-primary/40",
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <Icon className="h-4 w-4 text-[var(--site-brand)] dark:text-primary" aria-hidden="true" />
                          {active && <Check className="h-3.5 w-3.5 text-[var(--site-brand)] dark:text-primary" />}
                        </div>
                        <span className="mt-2.5 text-sm font-semibold text-slate-900 dark:text-foreground">
                          {opt.label}
                        </span>
                        <span className="mt-0.5 text-xs text-slate-600 dark:text-muted-foreground">{opt.description}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
                <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                    <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">Display Text Size</h2>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-muted-foreground">
                      Adjust text readability across balances, tables, and account forms.
                    </p>
                  </div>
                </div>

                <div className="grid gap-2.5 p-5 sm:grid-cols-4 sm:px-6">
                  {CLIENT_FONT_SIZES.map((sz) => {
                    const meta = CLIENT_FONT_SIZE_META[sz];
                    const active = clientFontSize === sz;
                    return (
                      <button
                        key={sz}
                        type="button"
                        disabled={features.lockClientThemeAndFont}
                        data-testid={`client-font-size-${sz}`}
                        aria-pressed={active}
                        onClick={() => {
                          if (features.lockClientThemeAndFont) return;
                          setClientFontSize(sz);
                          if (typeof window !== "undefined") {
                            window.localStorage.setItem("vw-client-font-size", sz);
                            window.dispatchEvent(new Event("vw-client-font-size-change"));
                          }
                        }}
                        className={cn(
                          "flex flex-col items-start rounded-md border p-3 text-left transition-colors disabled:opacity-60 disabled:cursor-not-allowed",
                          active
                            ? "border-[var(--site-brand)] dark:border-primary bg-[var(--site-soft-tint)] dark:bg-primary/10"
                            : "border-slate-200 dark:border-border hover:border-slate-300 dark:hover:border-primary/40",
                        )}
                      >
                        <span className="flex w-full items-center justify-between gap-1 text-sm font-semibold text-slate-900 dark:text-foreground">
                          {meta.label}
                          {active && <Check className="h-3.5 w-3.5 text-[var(--site-brand)] dark:text-primary shrink-0" />}
                        </span>
                        <span className="mt-0.5 text-xs text-slate-600 dark:text-muted-foreground">{meta.description}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
                <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                    <Clock className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                      Automatic Session Lock
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                      Automatically sign out after periods of inactivity (maximum 25 minutes per security policy).
                    </p>
                  </div>
                </div>

                <div className="grid gap-2.5 p-5 sm:grid-cols-2 sm:px-6">
                  {TIMEOUT_OPTIONS.map((opt) => {
                    const active = bankingPrefs.sessionTimeoutMinutes === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`session-timeout-${opt.value}`}
                        aria-pressed={active}
                        onClick={() => {
                          setBankingPrefs((v) => ({ ...v, sessionTimeoutMinutes: opt.value }));
                          setPortalSaved(false);
                          setPortalError("");
                        }}
                        className={cn(
                          "flex items-center justify-between gap-3 rounded-md border px-3.5 py-3 text-left transition-colors",
                          active
                            ? "border-[var(--site-brand)] dark:border-primary bg-[var(--site-soft-tint)] dark:bg-primary/10"
                            : "border-slate-200 dark:border-border hover:border-slate-300 dark:hover:border-primary/40",
                        )}
                      >
                        <div>
                          <p className="text-sm font-semibold text-slate-900 dark:text-foreground">{opt.label}</p>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">{opt.note}</p>
                        </div>
                        {active && <Check className="h-4 w-4 shrink-0 text-[var(--site-brand)] dark:text-primary" />}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-3 border-t border-slate-100 dark:border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                  <div>
                    {portalError && (
                      <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        {portalError}
                      </p>
                    )}
                    {portalSaved && (
                      <p role="status" className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        <Check className="h-3.5 w-3.5 shrink-0" />
                        Portal preferences saved.
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    data-testid="button-save-portal-preferences"
                    className="w-full rounded-md bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white sm:w-auto"
                    disabled={savePortalMutation.isPending}
                    onClick={() => {
                      setPortalError("");
                      setPortalSaved(false);
                      savePortalMutation.mutate({
                        theme: userPrefs.theme,
                        banking: bankingPrefs,
                      });
                    }}
                  >
                    {savePortalMutation.isPending ? "Saving…" : "Save display & session settings"}
                  </Button>
                </div>
              </section>

              <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
                <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                    <Languages className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                      {t("settings.language", "Portal Language")}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                      {t("settings.languageDesc", "Choose your preferred display language across your banking portal.")}
                    </p>
                  </div>
                </div>
                <div className="grid gap-2.5 p-5 sm:grid-cols-4 sm:px-6">
                  {SUPPORTED_LANGUAGES.map((lang: SupportedLanguage) => {
                    const active = (bankingPrefs.preferredLanguage || language) === lang;
                    return (
                      <button
                        key={lang}
                        type="button"
                        data-testid={`language-option-${lang}`}
                        aria-pressed={active}
                        onClick={() => {
                          setLanguage(lang);
                          setBankingPrefs((v) => ({ ...v, preferredLanguage: lang }));
                          setPortalSaved(false);
                          setPortalError("");
                        }}
                        className={cn(
                          "flex items-center justify-between rounded-md border px-3.5 py-2.5 text-xs font-semibold transition-colors",
                          active
                            ? "border-[var(--site-brand)] dark:border-primary bg-[var(--site-soft-tint)] dark:bg-primary/10 text-slate-900 dark:text-foreground"
                            : "border-slate-200 dark:border-border hover:border-slate-300",
                        )}
                      >
                        <span>{LANGUAGE_LABELS[lang]}</span>
                        {active && <Check className="h-3.5 w-3.5 text-[var(--site-brand)]" />}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
                <div className="flex items-start gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                    <Bell className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                      {t("settings.pushNotifications", "Browser Push Alerts & Installable App")}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                      Receive real-time wire approvals and security alerts on your device.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:px-6">
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-slate-800 dark:text-foreground">
                      {!webPush.supported
                        ? "Web Push notifications are unavailable in this browser."
                        : webPush.isSubscribed
                          ? "Browser Push notifications are enabled on this device."
                          : "Enable encrypted Web Push alerts for immediate security notices."}
                    </p>
                    {webPush.error && <p className="text-xs text-destructive">{webPush.error}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {webPush.supported && (
                      <Button
                        type="button"
                        size="sm"
                        variant={webPush.isSubscribed ? "outline" : "default"}
                        disabled={webPush.busy}
                        onClick={() => (webPush.isSubscribed ? webPush.unsubscribe() : webPush.subscribe())}
                        data-testid="button-toggle-web-push"
                        className="text-xs"
                      >
                        {webPush.busy ? "Updating..." : webPush.isSubscribed ? "Disable Push Alerts" : "Enable Push Alerts"}
                      </Button>
                    )}
                    <PWAInstallButton />
                  </div>
                </div>
              </section>

              <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card p-5 sm:px-6 shadow-xs">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 dark:bg-muted text-slate-700 dark:text-foreground">
                      <Globe className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                          Institutional Reporting Currency
                        </h2>
                        <span className="rounded-md border border-slate-200 dark:border-border bg-slate-50 dark:bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-slate-800 dark:text-foreground">
                          {currency}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-muted-foreground">
                        Your portfolio reporting currency is an institutional designation managed by Private Client Operations.
                      </p>
                    </div>
                  </div>
                  <a
                    href={`mailto:${advisorEmail}?subject=${encodeURIComponent(`Reporting currency inquiry (${name})`)}`}
                    className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-[var(--site-brand)] dark:text-primary hover:underline underline-offset-4"
                  >
                    Request review <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </div>
              </section>
            </TabsContent>
          )}

          {/* ── 6. Support ──────────────────────────────────────────────── */}
          {features.canViewSupportTab && (
          <TabsContent value="support" className="m-0 space-y-5" data-testid="settings-panel-support">
            <section className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--site-soft-tint)] dark:bg-primary/15 text-[var(--site-brand)] dark:text-primary">
                    <Building2 className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                      Veritas Support Desk
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                      Direct institutional support for record amendments, custody inquiries, and wire verification — or open Live Chat to speak with Veritas Bot.
                    </p>
                  </div>
                </div>
                {canViewChatTab && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => handleTabChange("chat")}
                    data-testid="button-open-live-chat-from-support"
                    className="h-8 gap-1.5 bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white text-xs whitespace-nowrap shrink-0"
                  >
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    Open Live Chat
                  </Button>
                )}
              </div>

              <div className="p-5 sm:px-6 space-y-4">
                <a
                  href={`mailto:${advisorEmail}`}
                  className="flex items-center justify-between rounded-md border border-slate-200 dark:border-border bg-slate-50/70 dark:bg-muted/20 px-4 py-3.5 text-sm font-semibold text-[var(--site-brand)] dark:text-primary hover:border-slate-300 dark:hover:border-primary/40 transition-colors"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <Mail className="h-4 w-4 shrink-0" />
                    <span className="break-all">{advisorEmail}</span>
                  </span>
                  <ArrowUpRight className="ml-3 h-4 w-4 shrink-0" aria-hidden="true" />
                </a>

                <div className="grid gap-3 sm:grid-cols-3">
                  {[
                    {
                      title: "Legal Name & KYC",
                      desc: "Submit supporting identity documents for name or residency amendments.",
                      subject: "Legal name / KYC update request",
                    },
                    {
                      title: "Statements & Tax",
                      desc: "Request certified institutional balance letters or historical tax slips.",
                      subject: "Certified statement & tax documentation request",
                    },
                    {
                      title: "Wire & Custody",
                      desc: "Coordinate large international wires or third-party custody transfers.",
                      subject: "Wire & custody instruction assistance",
                    },
                  ].map((item) => (
                    <a
                      key={item.title}
                      href={`mailto:${advisorEmail}?subject=${encodeURIComponent(`${item.subject} (${name})`)}`}
                      className="flex flex-col justify-between rounded-md border border-slate-200 dark:border-border p-4 hover:border-slate-300 dark:hover:border-primary/40 transition-colors group"
                    >
                      <div>
                        <p className="text-sm font-semibold text-slate-900 dark:text-foreground flex items-center justify-between gap-2">
                          {item.title}
                          <ArrowUpRight className="h-3.5 w-3.5 text-slate-400 group-hover:text-[var(--site-brand)] dark:group-hover:text-primary shrink-0" />
                        </p>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-muted-foreground">
                          {item.desc}
                        </p>
                      </div>
                    </a>
                  ))}
                </div>
              </div>
            </section>
          </TabsContent>
          )}
        </Tabs>
      </div>
    </LayoutShell>
  );
}

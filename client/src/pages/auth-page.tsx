import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useAuth } from "@/hooks/use-auth";
import { useLocation } from "wouter";
import { useEffect, useState } from "react";
import { Loader2, Eye, EyeOff, ArrowLeft, ArrowRight, CheckCircle2, ShieldCheck, Mail, Smartphone, KeyRound, ShieldAlert, Headphones } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useMutation } from "@tanstack/react-query";
import { BrandedLoader } from "@/components/branded-loader";
import { SessionLoadError } from "@/components/session-load-error";
import { VeritasLogo } from "@/components/veritas-logo";
import { InfoTip } from "@/components/ui/info-tip";
import { AddressLookupInput } from "@/components/address-lookup";
import { openGuestSupportChat } from "@/hooks/use-guest-chat";
import type { ExtraVerificationChallenge, ExtraVerificationMethod } from "@shared/security";

import {
  ANNUAL_INCOME_OPTIONS,
  EMPLOYMENT_STATUS_OPTIONS,
  INITIAL_DEPOSIT_OPTIONS,
  INVESTMENT_EXPERIENCE_OPTIONS,
  INVESTMENT_GOAL_OPTIONS,
  ONBOARDING_COUNTRIES,
  ONBOARDING_NATIONALITIES,
  RISK_TOLERANCE_OPTIONS,
  SOURCE_OF_FUNDS_OPTIONS,
} from "@shared/onboarding-options";
import { BALANCE_CURRENCIES, BALANCE_CURRENCY_INFO } from "@shared/balance-currency";
import {
  formatPhoneHint,
  getPhoneFormatRule,
  validateCityName,
  validateDateOfBirthAdult,
  validatePersonName,
  validatePhoneForCountry,
  validatePositiveAmount,
  validateStreetAddress,
  validateStrictEmail,
} from "@shared/banking-validation";

const loginSchema = z.object({
  userId: z.string().trim().min(1, "Client Reference is required"),
  password: z.string().min(1, "Password required"),
});

const appSchema = z.object({
  fullName: z.string().min(2, "Full name required"),
  email: z.string().min(3, "Valid email required"),
  phone: z.string().min(5, "Phone required"),
  dateOfBirth: z.string().min(1, "Date of birth required"),
  nationality: z.string().min(1, "Nationality required"),
  address: z.string().optional(),
  city: z.string().optional(),
  country: z.string().min(1, "Country required"),
  employmentStatus: z.string().min(1, "Required"),
  annualIncome: z.string().min(1, "Required"),
  investmentExperience: z.string().min(1, "Required"),
  riskTolerance: z.string().min(1, "Required"),
  investmentGoal: z.string().min(1, "Required"),
  initialDeposit: z.string().min(1, "Required"),
  customInitialDeposit: z.string().optional(),
  preferredCurrency: z.string().min(1, "Preferred currency required"),
  sourceOfFunds: z.string().min(1, "Required"),
}).superRefine((val, ctx) => {
  const nameCheck = validatePersonName(val.fullName, { requireFullName: true, label: "Full legal name" });
  if (!nameCheck.valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fullName"], message: nameCheck.message });
  }
  const emailCheck = validateStrictEmail(val.email);
  if (!emailCheck.valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["email"], message: emailCheck.message });
  }
  const dobCheck = validateDateOfBirthAdult(val.dateOfBirth);
  if (!dobCheck.valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["dateOfBirth"], message: dobCheck.message });
  }
  if (val.country && val.phone) {
    const phoneCheck = validatePhoneForCountry(val.phone, val.country);
    if (!phoneCheck.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phone"],
        message: phoneCheck.message || "Invalid phone number for the selected country.",
      });
    }
  }
  if (val.address && val.address.trim().length > 0) {
    const addrCheck = validateStreetAddress(val.address, { rejectPoBox: true, label: "Street address" });
    if (!addrCheck.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["address"], message: addrCheck.message });
    }
  }
  if (val.city && val.city.trim().length > 0) {
    const cityCheck = validateCityName(val.city, "City");
    if (!cityCheck.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["city"], message: cityCheck.message });
    }
  }
  if (val.initialDeposit === "custom") {
    const cleaned = String(val.customInitialDeposit || "").replace(/[$,\s]/g, "");
    const amtCheck = validatePositiveAmount(cleaned, { min: 1000, label: "Custom initial deposit" });
    if (!amtCheck.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customInitialDeposit"],
        message: amtCheck.message,
      });
    }
  }
});

type AppData = z.infer<typeof appSchema>;

function Field({ id, label, error, children }: { id?: string; label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="label-caps text-muted-foreground">{label}</label>
      {children}
      {error && <p className="auth-error-copy text-xs mt-1">{error}</p>}
    </div>
  );
}

function TextInput({ id, reg, type = "text", placeholder, autoComplete }: {
  id?: string; reg: any; type?: string; placeholder?: string; autoComplete?: string;
}) {
  return (
    <input
      id={id}
      {...reg}
      type={type}
      placeholder={placeholder}
      autoComplete={autoComplete}
      className="vw-input text-foreground"
    />
  );
}

function SelectInput({ id, reg, options }: { id?: string; reg: any; options: ReadonlyArray<{ v: string; l: string }> }) {
  return (
    <select
      id={id}
      {...reg}
      className="vw-input text-foreground appearance-none cursor-pointer"
    >
      <option value="">Select one</option>
      {options.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
    </select>
  );
}

const STEPS = ["About you", "Where you live", "How you invest"];

const CURRENCY_OPTIONS = BALANCE_CURRENCIES.map(code => ({
  v: code,
  l: `${code} — ${BALANCE_CURRENCY_INFO[code].name} (${BALANCE_CURRENCY_INFO[code].symbol})`,
}));

function ApplicationForm({ onBack }: { onBack: () => void }) {
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const { toast } = useToast();

  const form = useForm<AppData>({
    resolver: zodResolver(appSchema),
    defaultValues: {
      fullName: "", email: "", phone: "", dateOfBirth: "", nationality: "",
      address: "", city: "", country: "", employmentStatus: "", annualIncome: "",
      investmentExperience: "", riskTolerance: "", investmentGoal: "",
      initialDeposit: "", customInitialDeposit: "", preferredCurrency: "USD", sourceOfFunds: "",
    },
    mode: "onTouched",
  });
  const { register, handleSubmit, trigger, watch, setValue, formState: { errors } } = form;
  const selectedInitialDeposit = watch("initialDeposit");
  const selectedCountry = watch("country");
  const currentAddress = watch("address") || "";
  const phoneRule = selectedCountry ? getPhoneFormatRule(selectedCountry) : null;
  const phoneHintText = selectedCountry ? formatPhoneHint(selectedCountry) : "Select your country first to verify phone format.";

  const stepFields: (keyof AppData)[][] = [
    ["fullName", "email", "country", "phone", "dateOfBirth", "nationality"],
    ["address", "city", "employmentStatus", "annualIncome"],
    ["investmentExperience", "riskTolerance", "investmentGoal", "initialDeposit", "customInitialDeposit", "preferredCurrency", "sourceOfFunds"],
  ];

  const mutation = useMutation({
    mutationFn: async (data: AppData) => {
      const cleanedCustom = String(data.customInitialDeposit || "").replace(/[^0-9.]/g, "");
      const formattedDeposit = data.initialDeposit === "custom"
        ? `$${Number(cleanedCustom).toLocaleString("en-US", { maximumFractionDigits: 2 })} (Custom)`
        : data.initialDeposit;

      const { customInitialDeposit: _unused, ...rest } = data;
      const res = await fetch("/api/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...rest,
          initialDeposit: formattedDeposit,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).message || "Submission failed");
      return res.json();
    },
    onSuccess: () => setDone(true),
    onError: (e: Error) => toast({ title: "Something went wrong", description: e.message, variant: "destructive" }),
  });

  const next = async () => {
    const ok = await trigger(stepFields[step]);
    if (ok) setStep(s => s + 1);
  };

  if (done) {
    return (
      <div className="text-center space-y-6 py-16">
        <div className="inline-flex items-center justify-center w-14 h-14 border border-primary/30 bg-primary/5">
          <CheckCircle2 className="w-7 h-7 text-primary" />
        </div>
        <div className="space-y-2 max-w-sm mx-auto">
          <h3 className="font-sans font-semibold text-2xl">We have your application</h3>
          <p className="text-muted-foreground text-sm leading-relaxed">
            Someone from our team will review it and reach out within one to two business days. If approved, you will receive your Client ID and a one-time account setup link through a verified contact channel.
          </p>
        </div>
        <button onClick={onBack} className="label-caps text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1.5 mx-auto">
          <ArrowLeft className="w-3 h-3" /> Return to login
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Step indicator */}
      <div className="flex items-center gap-0">
        {STEPS.map((s, i) => (
          <div key={s} className="flex items-center flex-1 last:flex-none">
            <div className={`flex items-center gap-2 ${i <= step ? "text-foreground" : "text-muted-foreground/40"}`}>
              <span className={`font-sans tabular-nums text-xs font-semibold ${i < step ? "text-primary" : i === step ? "text-foreground" : "text-muted-foreground/30"}`}>
                {i < step ? "✓" : `0${i + 1}`}
              </span>
              <span className="label-caps hidden sm:inline">{s}</span>
            </div>
            {i < STEPS.length - 1 && (
              <div className={`flex-1 h-px mx-3 ${i < step ? "bg-primary" : "bg-border"}`} />
            )}
          </div>
        ))}
      </div>

      <form onSubmit={handleSubmit(data => mutation.mutate(data))} className="space-y-6">

        {/* Step 0 */}
        {step === 0 && (
          <div className="space-y-6">
            <p className="font-sans font-semibold text-lg">Tell us a bit about yourself</p>
            <Field id="app-fullName" label="Full legal name" error={errors.fullName?.message}>
              <TextInput id="app-fullName" reg={register("fullName")} placeholder="As it appears on your ID" autoComplete="name" />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6">
              <Field id="app-email" label="Email address" error={errors.email?.message}>
                <TextInput id="app-email" reg={register("email")} type="email" placeholder="you@example.com" autoComplete="email" />
              </Field>
              <Field id="app-country" label="Country of residence" error={errors.country?.message}>
                <SelectInput
                  id="app-country"
                  reg={register("country", {
                    onChange: () => {
                      if (form.getValues("phone")) void trigger("phone");
                    },
                  })}
                  options={ONBOARDING_COUNTRIES}
                />
              </Field>
              <Field id="app-phone" label="Phone number" error={errors.phone?.message}>
                <TextInput
                  id="app-phone"
                  reg={register("phone")}
                  placeholder={phoneRule ? phoneRule.example : "+1 416 555 0198"}
                />
                <p className="text-xs text-muted-foreground mt-1">{phoneHintText}</p>
              </Field>
              <Field id="app-dob" label="Date of birth" error={errors.dateOfBirth?.message}>
                <TextInput id="app-dob" reg={register("dateOfBirth")} type="date" />
              </Field>
              <Field id="app-nationality" label="Nationality" error={errors.nationality?.message}>
                <SelectInput
                  id="app-nationality"
                  reg={register("nationality")}
                  options={ONBOARDING_NATIONALITIES}
                />
              </Field>
            </div>
          </div>
        )}

        {/* Step 1 */}
        {step === 1 && (
          <div className="space-y-6">
            <p className="font-sans font-semibold text-lg">Where are you based?</p>
            <Field id="app-step1-country" label="Country of residence" error={errors.country?.message}>
              <SelectInput
                id="app-step1-country"
                reg={register("country", {
                  onChange: () => {
                    if (form.getValues("phone")) void trigger("phone");
                  },
                })}
                options={ONBOARDING_COUNTRIES}
              />
            </Field>
            <Field id="app-address" label="Street address" error={errors.address?.message}>
              <AddressLookupInput
                id="app-address"
                value={currentAddress}
                country={selectedCountry}
                onChange={(val) => setValue("address", val, { shouldValidate: true })}
                onSelectAddress={(parts) => {
                  const fullLine = [parts.line1, parts.line2].filter(Boolean).join(", ");
                  setValue("address", fullLine, { shouldValidate: true });
                  if (parts.city) setValue("city", parts.city, { shouldValidate: true });
                }}
                placeholder="Paste full address or type street & suite"
                autoComplete="street-address"
                className="h-11 rounded-md border-border bg-background"
              />
            </Field>
            <Field id="app-city" label="City" error={errors.city?.message}>
              <TextInput id="app-city" reg={register("city")} placeholder="e.g. Zurich, London, Singapore" />
            </Field>
            <Field id="app-employment" label="Employment status" error={errors.employmentStatus?.message}>
              <SelectInput id="app-employment" reg={register("employmentStatus")} options={EMPLOYMENT_STATUS_OPTIONS} />
            </Field>
            <Field id="app-annualIncome" label="Annual income" error={errors.annualIncome?.message}>
              <SelectInput id="app-annualIncome" reg={register("annualIncome")} options={ANNUAL_INCOME_OPTIONS} />
            </Field>
          </div>
        )}

        {/* Step 2 */}
        {step === 2 && (
          <div className="space-y-6">
            <p className="font-sans font-semibold text-lg">How do you like to invest?</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6">
              <Field id="app-experience" label="Investment experience" error={errors.investmentExperience?.message}>
                <SelectInput id="app-experience" reg={register("investmentExperience")} options={INVESTMENT_EXPERIENCE_OPTIONS} />
              </Field>
              <Field id="app-risk" label="Risk tolerance" error={errors.riskTolerance?.message}>
                <SelectInput id="app-risk" reg={register("riskTolerance")} options={RISK_TOLERANCE_OPTIONS} />
              </Field>
              <Field id="app-goal" label="Primary investment goal" error={errors.investmentGoal?.message}>
                <SelectInput id="app-goal" reg={register("investmentGoal")} options={INVESTMENT_GOAL_OPTIONS} />
              </Field>
              <Field id="app-deposit" label="Anticipated initial deposit" error={errors.initialDeposit?.message}>
                <SelectInput id="app-deposit" reg={register("initialDeposit")} options={INITIAL_DEPOSIT_OPTIONS} />
              </Field>
            </div>

            {selectedInitialDeposit === "custom" && (
              <Field id="app-customDeposit" label="Custom initial deposit amount" error={errors.customInitialDeposit?.message}>
                <TextInput
                  id="app-customDeposit"
                  reg={register("customInitialDeposit")}
                  placeholder="e.g. 250000"
                />
              </Field>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6">
              <Field id="app-currency" label="Preferred display currency" error={errors.preferredCurrency?.message}>
                <SelectInput id="app-currency" reg={register("preferredCurrency")} options={CURRENCY_OPTIONS} />
              </Field>
              <Field id="app-sourceOfFunds" label="Primary source of funds" error={errors.sourceOfFunds?.message}>
                <SelectInput id="app-sourceOfFunds" reg={register("sourceOfFunds")} options={SOURCE_OF_FUNDS_OPTIONS} />
              </Field>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="pt-2 flex items-center gap-2 text-xs text-muted-foreground border-t border-border">
            <span>Terms &amp; account activation</span>
            <InfoTip
              label="Application terms and activation"
              content="By submitting this form you confirm that everything provided is accurate, that you are the beneficial owner of the assets, and agree to our Terms of Service and Privacy Policy. Once approved, you will receive a one-time setup link to set your password."
            />
          </div>
        )}

        {/* Navigation */}
        <div className="flex items-center justify-between pt-2 border-t border-border">
          <button
            type="button"
            onClick={step === 0 ? onBack : () => setStep(s => s - 1)}
            className="label-caps text-muted-foreground hover:text-foreground flex items-center gap-1.5 transition-colors"
          >
            <ArrowLeft className="w-3 h-3" />
            {step === 0 ? "Back to login" : "Previous"}
          </button>

          {step < 2 ? (
            <button
              type="button"
              onClick={next}
              className="label-caps text-primary hover:text-primary/80 flex items-center gap-1.5 transition-colors"
            >
              Continue <ArrowRight className="w-3 h-3" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={mutation.isPending}
              className="flex items-center gap-2 bg-primary text-primary-foreground px-6 py-2.5 text-sm hover:bg-primary/90 transition-colors disabled:opacity-60"
            >
              {mutation.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Submit application
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

const EXTRA_METHOD_META: Record<
  ExtraVerificationMethod,
  { label: string; short: string; helper: string; placeholder: string }
> = {
  email_otp: {
    label: "Email OTP",
    short: "Email Code",
    helper: "Send a 6-digit security code to your verified email address.",
    placeholder: "6-digit email code",
  },
  sms_otp: {
    label: "SMS / WhatsApp OTP",
    short: "SMS / WhatsApp",
    helper: "Send a 6-digit security code to your registered mobile number.",
    placeholder: "6-digit SMS or WhatsApp code",
  },
  authenticator: {
    label: "Authenticator App",
    short: "Authenticator",
    helper: "Enter the 6-digit code from your enrolled TOTP authenticator app.",
    placeholder: "6-digit authenticator code",
  },
  clearance_code: {
    label: "Advisor Clearance Code",
    short: "Clearance Code",
    helper: "Enter the one-time security clearance code issued by your Private Advisor.",
    placeholder: "e.g. VW-XXXX-XXXX",
  },
};

export default function AuthPage() {
  const { login, sendExtraOtp, verifyExtraChallenge, verifyMfa, logout, user, isLoading, hasSessionError, retrySession } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [view, setView] = useState<"login" | "apply" | "forgot">("login");
  const [forgotStep, setForgotStep] = useState<1 | 2>(1);
  const [forgotClientRef, setForgotClientRef] = useState("");
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotResetCode, setForgotResetCode] = useState("");
  const [forgotTotpCode, setForgotTotpCode] = useState("");
  const [forgotNewPassword, setForgotNewPassword] = useState("");
  const [forgotRequiresTotp, setForgotRequiresTotp] = useState(false);
  const [forgotBusy, setForgotBusy] = useState(false);
  const [forgotMsg, setForgotMsg] = useState<string | null>(null);
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [showPw, setShowPw] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [extraChallenge, setExtraChallenge] = useState<ExtraVerificationChallenge | null>(null);
  const [selectedExtraMethod, setSelectedExtraMethod] = useState<ExtraVerificationMethod>("email_otp");
  const [smsChannel, setSmsChannel] = useState<"sms" | "whatsapp">("sms");
  const [extraCode, setExtraCode] = useState("");
  const [extraError, setExtraError] = useState<string | null>(null);
  const [extraOtpStatus, setExtraOtpStatus] = useState<string | null>(null);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [passwordChanged, setPasswordChanged] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<z.infer<typeof loginSchema>>({
    resolver: zodResolver(loginSchema),
    defaultValues: { userId: "", password: "" },
  });

  useEffect(() => {
    if (user) setLocation("/dashboard");
  }, [user, setLocation]);

  useEffect(() => {
    if (window.location.search.includes("passwordChanged=1")) {
      setPasswordChanged(true);
      window.history.replaceState({}, "", "/auth");
    }
  }, []);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpCooldown]);

  if (isLoading || user) {
    return <BrandedLoader />;
  }

  if (hasSessionError) return <SessionLoadError onRetry={retrySession} />;

  const onLogin = handleSubmit(async data => {
    if (login.isPending) return;
    setLoginError(null);
    try {
      const result = await login.mutateAsync({ userId: data.userId, password: data.password });
      login.reset();
      if ("extraVerificationRequired" in result) {
        setValue("password", "");
        setExtraChallenge(result);
        const firstMethod = result.availableMethods[0] ?? "clearance_code";
        setSelectedExtraMethod(firstMethod);
        setExtraCode("");
        setExtraError(null);
        setExtraOtpStatus(null);
        setOtpCooldown(0);
      } else if ("mfaRequired" in result) {
        setValue("password", "");
        setMfaCode("");
        setMfaError(null);
        setMfaRequired(true);
      }
    } catch (err: any) {
      const raw = err?.message || "";
      const msg = raw.replace(/^\d+:\s*/, "");
      if (msg === "ACCOUNT_FROZEN") {
        setLoginError("Your account is on hold. Please contact your advisor at veritaswealth@accountant.com for help.");
      } else {
        setLoginError(msg || "Please check your Client ID and password and try again.");
      }
    }
  });

  const handleDispatchExtraOtp = async (channelOverride?: "email" | "sms" | "whatsapp") => {
    if (sendExtraOtp.isPending || otpCooldown > 0) return;
    const channel: "email" | "sms" | "whatsapp" =
      channelOverride ?? (selectedExtraMethod === "email_otp" ? "email" : smsChannel);
    setExtraError(null);
    setExtraOtpStatus(null);
    try {
      const res = await sendExtraOtp.mutateAsync({ channel });
      const targetText = res.maskedTarget ? ` (${res.maskedTarget})` : "";
      const channelLabel = channel === "email" ? "email" : channel === "whatsapp" ? "WhatsApp" : "SMS";
      setExtraOtpStatus(`Verification code sent via ${channelLabel}${targetText}.`);
      setOtpCooldown(30);
    } catch (err: any) {
      setExtraError((err?.message || "").replace(/^\d+:\s*/, "") || "Unable to deliver verification code right now.");
    }
  };

  const normalizeChallengeCode = (raw: string) => {
    const trimmed = raw.trim();
    const compact = trimmed.replace(/[\s-]+/g, "");
    return /^\d{6}$/.test(compact) ? compact : trimmed;
  };

  const submitExtraVerification = async (event: React.FormEvent) => {
    event.preventDefault();
    const submittedCode = selectedExtraMethod === "clearance_code"
      ? extraCode.trim()
      : normalizeChallengeCode(extraCode);
    if (!submittedCode || verifyExtraChallenge.isPending) return;
    setExtraError(null);
    try {
      const result = await verifyExtraChallenge.mutateAsync({
        method: selectedExtraMethod,
        code: submittedCode,
      });
      setExtraCode("");
      if ("mfaRequired" in result) {
        setExtraChallenge(null);
        setMfaCode("");
        setMfaError(null);
        setMfaRequired(true);
        toast({
          title: "Security verification passed",
          description: "Complete authenticator verification to enter your portfolio.",
        });
      }
    } catch (err: any) {
      const raw = err?.message || "";
      const msg = raw.replace(/^\d+:\s*/, "") || "Verification code could not be confirmed.";
      setExtraCode("");
      if (/^401\b/.test(raw)) {
        setExtraChallenge(null);
        setExtraOtpStatus(null);
        setExtraError(null);
        setLoginError(msg);
      } else {
        setExtraError(msg);
      }
    }
  };

  const cancelChallenge = async () => {
    if (logout.isPending) return;
    setMfaError(null);
    setExtraError(null);
    try {
      await logout.mutateAsync();
      setExtraChallenge(null);
      setExtraCode("");
      setExtraOtpStatus(null);
      setMfaRequired(false);
      setMfaCode("");
      setLoginError(null);
      reset({ userId: "", password: "" });
    } catch (err: any) {
      const msg = (err?.message || "").replace(/^\d+:\s*/, "") || "We could not safely end this sign-in. Please try again.";
      setMfaError(msg);
      setExtraError(msg);
    }
  };

  const submitMfa = async (event: React.FormEvent) => {
    event.preventDefault();
    const submittedCode = normalizeChallengeCode(mfaCode);
    if (!submittedCode || verifyMfa.isPending) return;
    setMfaError(null);
    try {
      await verifyMfa.mutateAsync({ code: submittedCode });
      setMfaCode("");
    } catch (err: any) {
      const raw = err?.message || "";
      const msg = raw.replace(/^\d+:\s*/, "") || "That code could not be verified. Check it and try again.";
      setMfaCode("");
      if (/^401\b/.test(raw)) {
        setMfaRequired(false);
        setMfaError(null);
        setLoginError(msg);
      } else {
        setMfaError(msg);
      }
    }
  };

  const cancelMfa = cancelChallenge;

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-cream">

      {/* Left panel */}
      <div className="hidden lg:flex lg:w-[42%] xl:w-[38%] shrink-0 flex-col justify-between p-12 xl:p-16 bg-[var(--site-brand)] wealth-panel text-cream relative overflow-hidden border-r border-[var(--site-accent)]/20">
        <img
          src="/assets/vault_custody_1795696130118.jpg"
          alt="Veritas Wealth private banking custody vault architecture"
          referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover opacity-25 mix-blend-luminosity pointer-events-none"
        />
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              "linear-gradient(170deg, var(--site-hero-scrim) 0%, var(--site-brand) 55%, var(--site-brand-deep) 100%)",
          }}
        />

        <div className="relative z-10">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              setLocation("/");
            }}
            className="inline-flex items-center gap-3 mb-14 group"
          >
            <VeritasLogo tone="on-dark" label="Veritas Wealth crest" className="w-10 h-10" />
            <div>
              <span className="font-sans text-base font-semibold tracking-tight text-white block leading-none">
                Veritas Wealth
              </span>
              <span className="text-[10px] uppercase tracking-[0.22em] text-[var(--site-accent-on-dark)] mt-1 block">
                Global Private Banking
              </span>
            </div>
          </a>

          <div className="space-y-6 max-w-sm">
            <p className="text-[11px] uppercase tracking-[0.22em] text-[var(--site-accent-on-dark)] font-medium">
              Zurich · London · Singapore · New York
            </p>
            <h1 className="font-sans font-semibold tracking-tight leading-[1.08] text-white" style={{ fontSize: "clamp(2rem, 3.3vw, 2.75rem)" }}>
              Global wealth,<br />
              stewarded with<br />
              <span className="text-[var(--site-accent-on-dark)]">precision</span> and care.
            </h1>
            <p className="text-white/75 text-sm leading-relaxed">
              Cross-border private banking, segregated institutional custody, and multi-currency discretionary mandates built for international families and endowments.
            </p>
          </div>
        </div>

        <div className="relative z-10 pt-8 border-t border-[var(--site-accent)]/25 grid grid-cols-2 gap-6">
          {[
            { v: "$4.2B USD", l: "Assets under advisory" },
            { v: "38+ Countries", l: "Global custody network" },
            { v: "18 Currencies", l: "Multi-currency settlement" },
            { v: "Zero Lock-Up", l: "Liquid institutional access" },
          ].map(s => (
            <div key={s.l}>
              <p className="font-sans tabular-nums text-xl font-semibold text-[var(--site-accent-on-dark)]">{s.v}</p>
              <p className="label-caps text-white/65 mt-1">{s.l}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Right panel */}
      <div className="flex-1 flex flex-col justify-between px-6 sm:px-12 lg:px-16 xl:px-24 py-8 sm:py-12 overflow-y-auto bg-cream">
        <div className="w-full max-w-md mx-auto flex items-center justify-between pb-6 border-b border-ink/10">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              setLocation("/");
            }}
            className="inline-flex items-center gap-2 text-xs font-medium text-ink/75 hover:text-ink transition-colors"
          >
            <VeritasLogo tone="on-light" className="w-6 h-6 lg:hidden" />
            <ArrowLeft className="w-3.5 h-3.5 hidden lg:inline" />
            <span>Veritas Home</span>
          </a>
          <a
            href="/company"
            onClick={(e) => {
              e.preventDefault();
              setLocation("/company");
            }}
            className="text-[11px] uppercase tracking-[0.16em] font-semibold text-ink hover:text-[var(--site-accent-on-light)] transition-colors"
          >
            The Firm
          </a>
        </div>

        <div className="w-full max-w-md mx-auto my-auto py-10">

          {view === "login" ? (
            <div className="space-y-10">
              <div>
                <p className="label-caps text-[var(--site-accent-on-light)] mb-3">Private Client Wealth Portal</p>
                <h2 className="font-sans font-semibold tracking-tight text-2xl sm:text-3xl text-ink">
                  {extraChallenge ? "Additional verification required." : mfaRequired ? "One more step." : "Welcome back."}
                </h2>
              </div>

              {passwordChanged && !mfaRequired && !extraChallenge && (
                <div role="status" className="border border-primary/20 bg-primary/5 px-4 py-3 text-sm leading-relaxed text-ink">
                  Your password has changed. For your security, sign in again with your new password.
                </div>
              )}

              {extraChallenge ? (
                <div className="space-y-5" data-testid="extra-security-verification-panel">
                  <div className="border border-amber-500/35 bg-amber-500/10 p-4 rounded-md space-y-1.5">
                    <div className="flex items-start gap-2.5">
                      <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {extraChallenge.noticeTitle || "Additional Security Verification"}
                        </p>
                        <p className="text-xs leading-relaxed text-ink/80 mt-1">
                          {extraChallenge.noticeMessage}
                        </p>
                      </div>
                    </div>
                  </div>

                  {extraChallenge.availableMethods.length > 0 && (
                    <div className="space-y-2">
                      <p className="label-caps text-muted-foreground">Choose verification method</p>
                      <div className="grid grid-cols-2 gap-2">
                        {extraChallenge.availableMethods.map((method) => {
                          const meta = EXTRA_METHOD_META[method];
                          const active = selectedExtraMethod === method;
                          const Icon =
                            method === "email_otp"
                              ? Mail
                              : method === "sms_otp"
                                ? Smartphone
                                : method === "authenticator"
                                  ? ShieldCheck
                                  : KeyRound;
                          return (
                            <button
                              key={method}
                              type="button"
                              onClick={() => {
                                setSelectedExtraMethod(method);
                                setExtraCode("");
                                setExtraError(null);
                                setExtraOtpStatus(null);
                              }}
                              data-testid={`extra-method-${method}`}
                              className={`flex items-center gap-2 px-3 py-2.5 text-left text-xs font-medium border rounded-md transition-colors ${
                                active
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-background/70 text-ink hover:border-primary/50"
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">{meta.short}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="border border-border bg-background/60 p-3.5 rounded-md space-y-3">
                    <p className="text-xs text-ink/80 leading-relaxed">
                      {EXTRA_METHOD_META[selectedExtraMethod].helper}
                      {selectedExtraMethod === "email_otp" && extraChallenge.maskedEmail && (
                        <> Destination: <strong className="font-mono-nums">{extraChallenge.maskedEmail}</strong></>
                      )}
                      {selectedExtraMethod === "sms_otp" && extraChallenge.maskedPhone && (
                        <> Destination: <strong className="font-mono-nums">{extraChallenge.maskedPhone}</strong></>
                      )}
                    </p>

                    {(selectedExtraMethod === "email_otp" || selectedExtraMethod === "sms_otp") && (
                      <div className="flex flex-wrap items-center gap-2">
                        {selectedExtraMethod === "sms_otp" && (
                          <div className="inline-flex rounded border border-border overflow-hidden text-xs">
                            <button
                              type="button"
                              onClick={() => setSmsChannel("sms")}
                              className={`px-2.5 py-1.5 font-medium ${smsChannel === "sms" ? "bg-primary text-primary-foreground" : "bg-background text-ink"}`}
                            >
                              SMS
                            </button>
                            <button
                              type="button"
                              onClick={() => setSmsChannel("whatsapp")}
                              className={`px-2.5 py-1.5 font-medium ${smsChannel === "whatsapp" ? "bg-primary text-primary-foreground" : "bg-background text-ink"}`}
                            >
                              WhatsApp
                            </button>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDispatchExtraOtp()}
                          disabled={sendExtraOtp.isPending || otpCooldown > 0}
                          data-testid="button-send-extra-otp"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border border-primary/40 bg-primary/10 text-ink hover:bg-primary/20 transition-colors disabled:opacity-50"
                        >
                          {sendExtraOtp.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {otpCooldown > 0 ? `Resend available in ${otpCooldown}s` : "Send verification code"}
                        </button>
                      </div>
                    )}

                    {extraOtpStatus && (
                      <p role="status" className="text-xs font-medium text-emerald-700">
                        {extraOtpStatus}
                      </p>
                    )}
                  </div>

                  <form onSubmit={submitExtraVerification} className="space-y-5">
                    <div className="space-y-2">
                      <label htmlFor="extra-verify-code" className="label-caps text-muted-foreground">
                        {EXTRA_METHOD_META[selectedExtraMethod].label}
                      </label>
                      <input
                        id="extra-verify-code"
                        name="code"
                        type="text"
                        autoComplete="one-time-code"
                        autoFocus
                        value={extraCode}
                        onChange={(e) => setExtraCode(e.target.value)}
                        placeholder={EXTRA_METHOD_META[selectedExtraMethod].placeholder}
                        className="vw-input text-foreground min-h-11 font-mono-nums"
                        data-testid="input-extra-verify-code"
                        required
                      />
                    </div>
                    {extraError && (
                      <div role="alert" className="auth-error-copy border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm leading-relaxed">
                        {extraError}
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={verifyExtraChallenge.isPending || !extraCode.trim()}
                      data-testid="button-submit-extra-verify"
                      className="login-submit w-full flex items-center justify-center gap-2 py-3.5 text-sm disabled:opacity-60"
                    >
                      {verifyExtraChallenge.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                      Complete security check &amp; continue
                    </button>
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <button
                        type="button"
                        onClick={cancelChallenge}
                        disabled={logout.isPending}
                        className="label-caps text-muted-foreground hover:text-foreground flex items-center gap-2 transition-colors disabled:opacity-60"
                      >
                        {logout.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowLeft className="h-3.5 w-3.5" />}
                        Back to password
                      </button>
                      <button
                        type="button"
                        onClick={() => openGuestSupportChat("two_factor_help")}
                        data-testid="button-extra-verify-support"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                      >
                        <Headphones className="h-3.5 w-3.5" />
                        Chat with Live Support
                      </button>
                    </div>
                  </form>
                </div>
              ) : mfaRequired ? (
                <div className="space-y-6">
                  <div className="flex items-start gap-3 border border-border bg-background/60 p-4">
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      Enter the six-digit code from your authenticator app, or use one of your recovery codes.
                    </p>
                  </div>
                  <form onSubmit={submitMfa} className="space-y-6">
                    <div className="space-y-2">
                      <label htmlFor="mfa-login-code" className="label-caps text-muted-foreground">Authenticator or recovery code</label>
                      <input
                        id="mfa-login-code"
                        name="code"
                        type="text"
                        inputMode="text"
                        autoComplete="one-time-code"
                        autoFocus
                        value={mfaCode}
                        onChange={event => setMfaCode(event.target.value)}
                        className="vw-input text-foreground min-h-11"
                        aria-describedby={mfaError ? "mfa-login-error" : undefined}
                        data-testid="mfa-login-code"
                        required
                      />
                    </div>
                    {mfaError && <div id="mfa-login-error" role="alert" className="auth-error-copy border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm leading-relaxed">{mfaError}</div>}
                    <button
                      type="submit"
                      disabled={verifyMfa.isPending || !mfaCode.trim()}
                      data-testid="mfa-login-submit"
                      className="login-submit w-full flex items-center justify-center gap-2 py-3.5 text-sm disabled:opacity-60"
                    >
                      {verifyMfa.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                      Verify and sign in
                    </button>
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <button type="button" onClick={cancelMfa} disabled={logout.isPending}
                        className="label-caps text-muted-foreground hover:text-foreground flex items-center gap-2 transition-colors disabled:opacity-60">
                        {logout.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowLeft className="h-3.5 w-3.5" />}
                        Back to password
                      </button>
                      <button
                        type="button"
                        onClick={() => openGuestSupportChat("two_factor_help")}
                        data-testid="button-mfa-support"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                      >
                        <Headphones className="h-3.5 w-3.5" />
                        Locked out of 2FA? Chat with Support
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <>
                  <form onSubmit={onLogin} className="space-y-7">
                    <Field label="Client Reference" error={errors.userId?.message}>
                      <TextInput reg={register("userId")} placeholder="e.g. VW-440FR" autoComplete="username" />
                    </Field>
                    <Field label="Password" error={errors.password?.message}>
                      <div className="relative">
                        <TextInput
                          reg={register("password")}
                          type={showPw ? "text" : "password"}
                          autoComplete="current-password"
                        />
                        <button type="button" onClick={() => setShowPw(v => !v)}
                          aria-label={showPw ? "Hide password" : "Show password"}
                          className="absolute right-0 bottom-2.5 text-muted-foreground hover:text-foreground transition-colors">
                          {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </Field>

                    {loginError && (
                      <div role="alert" className="auth-error-copy border border-destructive/40 bg-destructive/5 rounded px-4 py-3 text-sm leading-relaxed space-y-2">
                        <p>{loginError}</p>
                        <button
                          type="button"
                          onClick={() => openGuestSupportChat("account_locked")}
                          data-testid="button-error-live-support"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                        >
                          <Headphones className="h-3.5 w-3.5" />
                          Chat with Live Support now
                        </button>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={login.isPending}
                      data-testid="button-sign-in"
                      className="login-submit w-full flex items-center justify-center gap-2 py-3.5 text-sm"
                    >
                      {login.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                      Sign in to Veritas Wealth
                    </button>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setForgotStep(1);
                          setForgotMsg(null);
                          setForgotError(null);
                          setView("forgot");
                        }}
                        data-testid="button-forgot-password"
                        className="font-semibold text-primary hover:underline whitespace-nowrap shrink-0"
                      >
                        Forgot password?
                      </button>
                      <button
                        type="button"
                        onClick={() => openGuestSupportChat("password_reset")}
                        data-testid="button-auth-live-support"
                        className="inline-flex items-center gap-1.5 font-semibold text-primary hover:underline whitespace-nowrap shrink-0"
                      >
                        <Headphones className="h-3.5 w-3.5" />
                        Live Support Chat
                      </button>
                    </div>
                  </form>

                  <div className="pt-2 border-t border-border space-y-4">
                    <p className="text-sm text-muted-foreground">Not yet a client?</p>
                    <button
                      onClick={() => setView("apply")}
                      data-testid="button-open-application"
                      className="w-full flex items-center justify-between border border-border px-5 py-3.5 text-sm hover:border-primary hover:text-primary transition-colors group"
                    >
                      <span>Open an investment account</span>
                      <ArrowRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : view === "forgot" ? (
            <div className="space-y-6" data-testid="forgot-password-panel">
              <div>
                <button
                  type="button"
                  onClick={() => setView("login")}
                  className="label-caps text-muted-foreground hover:text-foreground flex items-center gap-1.5 mb-6 transition-colors"
                >
                  <ArrowLeft className="w-3 h-3" /> Back to login
                </button>
                <p className="label-caps text-[var(--site-accent-on-light)] mb-2">Account Recovery</p>
                <h2 className="font-sans font-semibold tracking-tight text-2xl sm:text-3xl text-ink">
                  Reset your password
                </h2>
                <p className="text-muted-foreground text-sm mt-2 leading-relaxed">
                  Verify your Client Reference and registered email address to receive a one-time security code.
                </p>
              </div>

              {forgotStep === 1 ? (
                <form
                  className="space-y-5"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setForgotBusy(true);
                    setForgotError(null);
                    try {
                      const res = await fetch("/api/auth/forgot-password/request", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ clientRef: forgotClientRef, email: forgotEmail }),
                      });
                      const body = await res.json().catch(() => ({}));
                      if (!res.ok) throw new Error(body.message || "Unable to send reset code.");
                      setForgotRequiresTotp(Boolean(body.requiresTotp));
                      setForgotMsg(body.message || "Verification code sent to your registered email.");
                      setForgotStep(2);
                    } catch (err: any) {
                      setForgotError(err?.message || "Reset request failed.");
                    } finally {
                      setForgotBusy(false);
                    }
                  }}
                >
                  <div className="space-y-1.5">
                    <label className="label-caps text-muted-foreground" htmlFor="forgot-client-ref">Client Reference</label>
                    <input
                      id="forgot-client-ref"
                      value={forgotClientRef}
                      onChange={(e) => setForgotClientRef(e.target.value)}
                      placeholder="e.g. VW-440FR"
                      className="vw-input text-foreground"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="label-caps text-muted-foreground" htmlFor="forgot-email">Registered Email</label>
                    <input
                      id="forgot-email"
                      type="email"
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="vw-input text-foreground"
                      required
                    />
                  </div>
                  {forgotError && <div role="alert" className="auth-error-copy border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">{forgotError}</div>}
                  <button
                    type="submit"
                    disabled={forgotBusy}
                    data-testid="button-forgot-request"
                    className="login-submit w-full flex items-center justify-center gap-2 py-3.5 text-sm"
                  >
                    {forgotBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    Send verification code
                  </button>
                </form>
              ) : (
                <form
                  className="space-y-5"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setForgotBusy(true);
                    setForgotError(null);
                    try {
                      const res = await fetch("/api/auth/forgot-password/complete", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          clientRef: forgotClientRef,
                          email: forgotEmail,
                          resetCode: forgotResetCode,
                          totpCode: forgotRequiresTotp ? forgotTotpCode : undefined,
                          newPassword: forgotNewPassword,
                        }),
                      });
                      const body = await res.json().catch(() => ({}));
                      if (!res.ok) throw new Error(body.message || "Unable to reset password.");
                      setPasswordChanged(true);
                      setForgotStep(1);
                      setForgotResetCode("");
                      setForgotTotpCode("");
                      setForgotNewPassword("");
                      setView("login");
                      toast({ title: "Password updated", description: "Sign in with your new password." });
                    } catch (err: any) {
                      setForgotError(err?.message || "Password reset failed.");
                    } finally {
                      setForgotBusy(false);
                    }
                  }}
                >
                  {forgotMsg && (
                    <div role="status" className="border border-primary/20 bg-primary/5 px-4 py-3 text-xs leading-relaxed text-ink">
                      {forgotMsg}
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <label className="label-caps text-muted-foreground" htmlFor="forgot-reset-code">6-Digit Email Code</label>
                    <input
                      id="forgot-reset-code"
                      value={forgotResetCode}
                      onChange={(e) => setForgotResetCode(e.target.value)}
                      placeholder="6-digit code"
                      className="vw-input text-foreground font-mono-nums"
                      required
                    />
                  </div>
                  {forgotRequiresTotp && (
                    <div className="space-y-1.5">
                      <label className="label-caps text-muted-foreground" htmlFor="forgot-totp-code">Authenticator or Recovery Code</label>
                      <input
                        id="forgot-totp-code"
                        value={forgotTotpCode}
                        onChange={(e) => setForgotTotpCode(e.target.value)}
                        placeholder="6-digit authenticator code"
                        className="vw-input text-foreground font-mono-nums"
                        required
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <label className="label-caps text-muted-foreground" htmlFor="forgot-new-password">New Password (min. 8 characters)</label>
                    <input
                      id="forgot-new-password"
                      type="password"
                      minLength={8}
                      value={forgotNewPassword}
                      onChange={(e) => setForgotNewPassword(e.target.value)}
                      className="vw-input text-foreground"
                      required
                    />
                  </div>
                  {forgotError && <div role="alert" className="auth-error-copy border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">{forgotError}</div>}
                  <button
                    type="submit"
                    disabled={forgotBusy}
                    data-testid="button-forgot-complete"
                    className="login-submit w-full flex items-center justify-center gap-2 py-3.5 text-sm"
                  >
                    {forgotBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    Reset Password &amp; Return to Login
                  </button>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-8">
              <div>
                <button
                  onClick={() => setView("login")}
                  className="label-caps text-muted-foreground hover:text-foreground flex items-center gap-1.5 mb-6 transition-colors"
                >
                  <ArrowLeft className="w-3 h-3" /> Back to login
                </button>
                <p className="label-caps text-muted-foreground mb-3">Account application</p>
                <h2 className="font-sans font-semibold tracking-tight text-2xl sm:text-3xl">Apply for membership.</h2>
                <p className="text-muted-foreground text-sm mt-3 leading-relaxed">
                  Fill in all three sections and your dedicated advisor will be in touch within one business day.
                </p>
              </div>
              <ApplicationForm onBack={() => setView("login")} />
            </div>
          )}
        </div>

        <div className="w-full max-w-md mx-auto pt-6 border-t border-ink/10 text-[11px] text-ink/55 flex items-center justify-between">
          <span>Encrypted multi-jurisdictional custody</span>
          <span className="font-sans tabular-nums font-medium">256-bit TLS · FIDO/TOTP</span>
        </div>
      </div>
    </div>
  );
}

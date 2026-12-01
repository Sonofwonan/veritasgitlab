import { Clock, Landmark, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { formatOnboardingLabel } from "@shared/onboarding-options";

export interface InitialDepositBannerProps {
  status?: string | null;
  kycStatus?: string | null;
  selectedInitialDeposit?: string | null;
  onAction: () => void;
  onKycAction?: () => void;
}

export function InitialDepositBanner({
  status,
  kycStatus,
  selectedInitialDeposit,
  onAction,
  onKycAction,
}: InitialDepositBannerProps) {
  const isRequired = status === "required";
  const isPendingReview = status === "pending_review";

  if (!isRequired && !isPendingReview) {
    return null;
  }

  const kycPriority = Boolean(kycStatus && kycStatus !== "verified");

  if (kycPriority) {
    const kycPendingReview = kycStatus === "pending_review";
    const kycActionNeeded = kycStatus === "action_required";
    const heading = kycPendingReview
      ? "KYC Verification Pending Review — Step 1 of 2"
      : kycActionNeeded
        ? "KYC Update Required — Step 1 of 2"
        : "KYC Verification Required — Step 1 of 2";
    const subtitle = kycPendingReview
      ? "Identity documents under compliance review · Initial deposit unlocks after KYC approval"
      : "Complete KYC identity verification before making your initial deposit and unlocking full account access";

    return (
      <section
        role="region"
        aria-label="Account activation"
        data-testid="banner-initiate-initial-deposit"
        className="rounded-lg border border-[var(--site-accent)]/45 bg-[var(--site-brand)] text-white px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 shadow-xs"
      >
        <div className="flex items-start gap-3.5 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-md bg-[var(--site-accent)]/15 border border-[var(--site-accent)]/35 flex items-center justify-center shrink-0 mt-0.5">
            <ShieldCheck className="w-4 h-4 text-[var(--site-accent-on-dark)]" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2 className="font-sans text-sm font-semibold tracking-tight text-white [overflow-wrap:anywhere]">
                {heading}
              </h2>
              <InfoTip
                label="Onboarding priority information"
                className="border-white/20 bg-white/10 text-white/75 hover:border-white/40 hover:text-white"
                content="New enrollments must complete KYC identity verification (Step 1) before completing an initial deposit (Step 2) and unlocking full account features."
              />
            </div>
            <p className="text-xs text-white/75 [overflow-wrap:anywhere]">
              <span>{subtitle}</span>
              {selectedInitialDeposit && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>
                    Selected:{" "}
                    <span className="font-sans font-semibold tabular-nums text-white">
                      {formatOnboardingLabel(selectedInitialDeposit)}
                    </span>
                  </span>
                </>
              )}
            </p>
          </div>
        </div>

        <Button
          size="sm"
          onClick={onKycAction ?? onAction}
          className="w-full sm:w-auto bg-[var(--site-accent-on-dark)] hover:opacity-90 text-[var(--site-brand)] rounded-md text-xs font-semibold whitespace-nowrap shrink-0"
          data-testid="button-dashboard-initiate-kyc"
        >
          {kycPendingReview ? "View KYC Status" : "Complete KYC Verification"}
        </Button>
      </section>
    );
  }

  const StatusIcon = isPendingReview ? Clock : Landmark;

  return (
    <section
      role="region"
      aria-label="Account activation"
      data-testid="banner-initiate-initial-deposit"
      className="rounded-lg border border-[var(--site-accent)]/45 bg-[var(--site-brand)] text-white px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 shadow-xs"
    >
      <div className="flex items-start gap-3.5 min-w-0 flex-1">
        <div className="w-9 h-9 rounded-md bg-[var(--site-accent)]/15 border border-[var(--site-accent)]/35 flex items-center justify-center shrink-0 mt-0.5">
          <StatusIcon className="w-4 h-4 text-[var(--site-accent-on-dark)]" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="font-sans text-sm font-semibold tracking-tight text-white [overflow-wrap:anywhere]">
              {isPendingReview ? "Initial Deposit Pending Review" : "Initial Deposit Required"}
            </h2>
            <InfoTip
              label="Initial deposit information"
              className="border-white/20 bg-white/10 text-white/75 hover:border-white/40 hover:text-white"
              content="Transfer and investment features unlock once your initial deposit is submitted and verified by an administrator."
            />
          </div>
          <p className="text-xs text-white/70 [overflow-wrap:anywhere]">
            <span>{isPendingReview ? "Pending verification" : "Transfers & investing locked"}</span>
            {selectedInitialDeposit && (
              <>
                <span aria-hidden="true"> · </span>
                <span>
                  Selected:{" "}
                  <span className="font-sans font-semibold tabular-nums text-white">
                    {formatOnboardingLabel(selectedInitialDeposit)}
                  </span>
                </span>
              </>
            )}
          </p>
        </div>
      </div>

      <Button
        size="sm"
        onClick={onAction}
        className="w-full sm:w-auto bg-[var(--site-accent-on-dark)] hover:opacity-90 text-[var(--site-brand)] rounded-md text-xs font-semibold whitespace-nowrap shrink-0"
        data-testid="button-dashboard-initiate-deposit"
      >
        {isPendingReview ? "View Deposit" : "Make Initial Deposit"}
      </Button>
    </section>
  );
}

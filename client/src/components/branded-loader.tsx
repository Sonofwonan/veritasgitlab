import { VeritasLogo } from "@/components/veritas-logo";

export function BrandedLoader() {
  return (
    <main className="vw-loader" data-testid="branded-loader">
      <div className="vw-loader-content">
        <VeritasLogo
          tone="on-light"
          decorative
          className="vw-loader-logo"
        />
        <div className="vw-loader-line" aria-hidden="true" />
        <p className="vw-loader-status" role="status" aria-live="polite">
          Loading
        </p>
      </div>
    </main>
  );
}

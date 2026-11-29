import { VeritasLogo } from "@/components/veritas-logo";

export function SessionLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="vw-loader vw-loader-failed" data-testid="session-load-error">
      <div className="vw-loader-content">
        <VeritasLogo tone="on-light" decorative className="vw-loader-logo" />
        <p className="vw-loader-status" role="alert">We couldn't connect. Please try again.</p>
        <button type="button" className="vw-loader-retry" onClick={onRetry}>Try again</button>
      </div>
    </main>
  );
}

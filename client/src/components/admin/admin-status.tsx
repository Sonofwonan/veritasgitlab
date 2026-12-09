import type React from "react";

export function adminFetch(path: string, adminKey: string, options: RequestInit = {}) {
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminKey}`,
      "x-admin-key": adminKey,
      ...(options.headers || {}),
    },
  });
}

export type StatusTone = "emerald" | "amber" | "red" | "sky" | "neutral";

export function StatusLabel({
  tone,
  children,
}: {
  tone: StatusTone;
  children: React.ReactNode;
}) {
  const styles: Record<StatusTone, { dot: string; text: string }> = {
    emerald: { dot: "bg-emerald-500", text: "text-[var(--adm-status-emerald)]" },
    amber: { dot: "bg-amber-500", text: "text-[var(--adm-status-amber)]" },
    red: { dot: "bg-rose-500", text: "text-[var(--adm-status-red)]" },
    sky: { dot: "bg-sky-500", text: "text-[var(--adm-status-sky)]" },
    neutral: { dot: "bg-slate-400", text: "text-[var(--adm-status-neutral)]" },
  };
  const s = styles[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium leading-snug sm:whitespace-nowrap ${s.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${s.dot}`} aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}

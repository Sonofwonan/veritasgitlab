import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bell,
  CheckCheck,
  CheckCircle2,
  Eye,
  FileCheck2,
  Inbox,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wallet,
} from "lucide-react";
import type { ClientNotificationRecord, NotificationCategory } from "@shared/notifications";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type InboxResponse = {
  items: ClientNotificationRecord[];
  unreadCount: number;
};

type FilterKey = "all" | NotificationCategory;

const FILTER_TABS: Array<{ key: FilterKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "security", label: "Security" },
  { key: "kyc", label: "KYC" },
  { key: "transfer", label: "Transfers" },
  { key: "account", label: "Account" },
  { key: "advisory", label: "Advisory" },
];

const CATEGORY_META: Record<
  NotificationCategory,
  { label: string; icon: typeof Bell; badgeClass: string }
> = {
  security: {
    label: "Security",
    icon: ShieldAlert,
    badgeClass:
      "border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300",
  },
  kyc: {
    label: "KYC",
    icon: FileCheck2,
    badgeClass:
      "border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300",
  },
  transfer: {
    label: "Transfers",
    icon: ArrowLeftRight,
    badgeClass:
      "border-sky-200 dark:border-sky-800/70 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300",
  },
  account: {
    label: "Account",
    icon: Wallet,
    badgeClass:
      "border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300",
  },
  advisory: {
    label: "Advisory",
    icon: Sparkles,
    badgeClass:
      "border-slate-200 dark:border-border bg-slate-50 dark:bg-muted text-slate-700 dark:text-foreground",
  },
  general: {
    label: "General",
    icon: Bell,
    badgeClass:
      "border-slate-200 dark:border-border bg-slate-50 dark:bg-muted text-slate-600 dark:text-muted-foreground",
  },
};

function priorityAccentClass(priority: ClientNotificationRecord["priority"]): string {
  if (priority === "urgent") return "border-l-4 border-l-rose-500";
  if (priority === "high") return "border-l-4 border-l-amber-500";
  return "border-l-4 border-l-[var(--site-brand)]/70 dark:border-l-primary/70";
}

function sanitizeSender(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || /configured administrator|private client advisory desk|\badmin\b/i.test(trimmed)) {
    return "Veritas Support";
  }
  return trimmed;
}

export function ClientNotificationsInbox() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<FilterKey>("all");
  const [activeNotice, setActiveNotice] = useState<ClientNotificationRecord | null>(null);

  const inboxQuery = useQuery<InboxResponse>({
    queryKey: ["/api/notifications"],
    queryFn: async () => (await apiRequest("GET", "/api/notifications")).json(),
  });

  const removeFromCache = (id: number) => {
    queryClient.setQueryData<InboxResponse>(["/api/notifications"], (prev) => {
      if (!prev) return prev;
      const items = (prev.items ?? []).filter((item) => item.id !== id);
      return { items, unreadCount: items.length };
    });
  };

  const openAndDeleteMutation = useMutation({
    mutationFn: async (id: number) => (await apiRequest("POST", `/api/notifications/${id}/read`)).json(),
    onMutate: (id) => {
      removeFromCache(id);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
    },
  });

  const clearAllMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/notifications/read-all")).json(),
    onMutate: () => {
      queryClient.setQueryData<InboxResponse>(["/api/notifications"], { items: [], unreadCount: 0 });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
    },
  });

  const items = inboxQuery.data?.items ?? [];

  const countsByCategory = useMemo(() => {
    const map: Record<string, number> = { all: items.length };
    for (const item of items) {
      map[item.category] = (map[item.category] ?? 0) + 1;
    }
    return map;
  }, [items]);

  const filteredItems = useMemo(() => {
    if (filter === "all") return items;
    return items.filter((item) => item.category === filter);
  }, [items, filter]);

  const handleOpenNotice = (item: ClientNotificationRecord) => {
    setActiveNotice(item);
    openAndDeleteMutation.mutate(item.id);
  };

  return (
    <section
      data-testid="client-notifications-inbox"
      className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden"
    >
      {/* Header */}
      <div className="border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[var(--site-soft-tint)] dark:bg-primary/15 text-[var(--site-brand)] dark:text-primary">
              <Inbox className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-foreground">
                  Notification Center
                </h2>
                {items.length > 0 && (
                  <span
                    data-testid="notifications-inbox-count"
                    className="rounded-md bg-[var(--site-brand)] dark:bg-primary px-2 py-0.5 font-sans tabular-nums text-[11px] font-semibold text-white"
                  >
                    {items.length} unread
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
                Open any notice to view the full message. Notices automatically clear once read or when your session expires.
              </p>
            </div>
          </div>

          {items.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={clearAllMutation.isPending}
              onClick={() => clearAllMutation.mutate()}
              data-testid="button-clear-all-notifications"
              className="h-8 text-xs border-slate-200 dark:border-border gap-1.5 shrink-0"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Clear all
            </Button>
          )}
        </div>

        {/* Category Filter Strip */}
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter notifications by category">
          {FILTER_TABS.map((tab) => {
            const count = countsByCategory[tab.key] ?? 0;
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`notification-filter-${tab.key}`}
                onClick={() => setFilter(tab.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  active
                    ? "border-[var(--site-brand)] dark:border-primary bg-[var(--site-brand)] dark:bg-primary text-white dark:text-primary-foreground"
                    : "border-slate-200 dark:border-border bg-slate-50/70 dark:bg-muted/30 text-slate-600 dark:text-muted-foreground hover:text-slate-900 dark:hover:text-foreground",
                )}
              >
                <span>{tab.label}</span>
                {count > 0 && (
                  <span
                    className={cn(
                      "rounded px-1 text-[10px] font-semibold tabular-nums",
                      active ? "bg-white/20 text-white" : "bg-slate-200/80 dark:bg-muted text-slate-700 dark:text-foreground",
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Inbox List */}
      <div className="divide-y divide-slate-100 dark:divide-border">
        {inboxQuery.isLoading ? (
          <p className="px-6 py-10 text-center text-xs text-slate-500 dark:text-muted-foreground">
            Loading notifications…
          </p>
        ) : filteredItems.length === 0 ? (
          <div className="px-6 py-10 text-center space-y-2" data-testid="notifications-inbox-empty">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-semibold text-slate-800 dark:text-foreground">
              {items.length === 0 ? "All caught up" : `No ${filter} notifications`}
            </p>
            <p className="text-xs text-slate-500 dark:text-muted-foreground max-w-md mx-auto">
              {items.length === 0
                ? "Your notification inbox is empty. Notices clear automatically once read or when your session expires."
                : "No unread notices match the selected category filter."}
            </p>
          </div>
        ) : (
          filteredItems.map((item) => {
            const cat = CATEGORY_META[item.category] ?? CATEGORY_META.general;
            const CatIcon = cat.icon;
            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                data-testid={`notification-row-${item.id}`}
                onClick={() => handleOpenNotice(item)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleOpenNotice(item);
                  }
                }}
                className={cn(
                  "group w-full text-left px-5 py-4 sm:px-6 transition-colors hover:bg-slate-50/90 dark:hover:bg-muted/25 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--site-brand)]",
                  priorityAccentClass(item.priority),
                )}
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide", cat.badgeClass)}>
                        <CatIcon className="h-3 w-3" aria-hidden="true" />
                        {cat.label}
                      </span>
                      {item.priority !== "normal" && (
                        <span
                          className={cn(
                            "rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase",
                            item.priority === "urgent"
                              ? "border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300"
                              : "border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300",
                          )}
                        >
                          {item.priority}
                        </span>
                      )}
                      <span className="font-sans tabular-nums text-[11px] text-slate-400 dark:text-muted-foreground">
                        {new Date(item.createdAt).toLocaleString()}
                      </span>
                    </div>

                    <p className="text-sm font-semibold text-slate-900 dark:text-foreground group-hover:text-[var(--site-brand)] dark:group-hover:text-primary transition-colors">
                      {item.subject}
                    </p>

                    <p className="text-xs leading-relaxed text-slate-600 dark:text-muted-foreground line-clamp-2">
                      {item.body}
                    </p>

                    <p className="text-[11px] text-slate-400 dark:text-muted-foreground">
                      From {sanitizeSender(item.sentByStaffName)}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenNotice(item);
                      }}
                      data-testid={`notification-open-${item.id}`}
                      className="h-7 px-2.5 text-xs border-slate-200 dark:border-border gap-1"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      Open
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={openAndDeleteMutation.isPending}
                      onClick={(e) => {
                        e.stopPropagation();
                        openAndDeleteMutation.mutate(item.id);
                      }}
                      aria-label={`Dismiss ${item.subject}`}
                      title="Dismiss notification"
                      data-testid={`notification-dismiss-${item.id}`}
                      className="h-7 w-7 p-0 text-slate-400 hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Full Message Reader Modal (Auto-deletes from inbox on open) */}
      <Dialog open={Boolean(activeNotice)} onOpenChange={(open) => { if (!open) setActiveNotice(null); }}>
        <DialogContent
          data-testid="notification-reader-dialog"
          className="max-w-lg max-h-[88dvh] overflow-y-auto border-slate-200 dark:border-border bg-white dark:bg-card text-slate-900 dark:text-foreground"
        >
          {activeNotice && (() => {
            const cat = CATEGORY_META[activeNotice.category] ?? CATEGORY_META.general;
            const CatIcon = cat.icon;
            return (
              <>
                <DialogHeader className="space-y-2 text-left">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide", cat.badgeClass)}>
                      <CatIcon className="h-3 w-3" aria-hidden="true" />
                      {cat.label}
                    </span>
                    {activeNotice.priority !== "normal" && (
                      <span className="rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-300">
                        {activeNotice.priority}
                      </span>
                    )}
                    <span className="rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                      Auto-cleared from inbox once read
                    </span>
                  </div>
                  <DialogTitle className="text-lg font-semibold text-slate-900 dark:text-foreground leading-snug">
                    {activeNotice.subject}
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-500 dark:text-muted-foreground flex flex-wrap items-center gap-2">
                    <span>From: {sanitizeSender(activeNotice.sentByStaffName)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{new Date(activeNotice.createdAt).toLocaleString()}</span>
                  </DialogDescription>
                </DialogHeader>

                <div className="rounded-md border border-slate-100 dark:border-border bg-slate-50/60 dark:bg-muted/20 p-4 text-sm leading-relaxed text-slate-700 dark:text-foreground whitespace-pre-line">
                  {activeNotice.body}
                </div>

                <DialogFooter>
                  <Button
                    type="button"
                    onClick={() => setActiveNotice(null)}
                    className="bg-[var(--site-brand)] hover:bg-[var(--site-brand-hover)] text-white"
                  >
                    Done
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </section>
  );
}

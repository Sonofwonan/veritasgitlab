import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, CheckCheck, MailOpen } from "lucide-react";
import type { ClientNotificationRecord } from "@shared/notifications";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

type InboxResponse = {
  items: ClientNotificationRecord[];
  unreadCount: number;
};

export function ClientNotificationsInbox() {
  const queryClient = useQueryClient();

  const inboxQuery = useQuery<InboxResponse>({
    queryKey: ["/api/notifications"],
    queryFn: async () => (await apiRequest("GET", "/api/notifications")).json(),
  });

  const markOneMutation = useMutation({
    mutationFn: async (id: number) => (await apiRequest("POST", `/api/notifications/${id}/read`)).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/notifications"] }),
  });

  const markAllMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/notifications/read-all")).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/notifications"] }),
  });

  const items = inboxQuery.data?.items ?? [];
  const unreadCount = inboxQuery.data?.unreadCount ?? 0;

  return (
    <section
      data-testid="client-notifications-inbox"
      className="rounded-lg border border-slate-200/90 dark:border-border bg-white dark:bg-card shadow-xs overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-border px-5 py-4 sm:px-6">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--site-soft-tint)] dark:bg-primary/15 text-[var(--site-brand)] dark:text-primary">
            <MailOpen className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-foreground">
                Private Client Message Center
              </h2>
              {unreadCount > 0 && (
                <span className="rounded-full bg-[var(--site-brand)] dark:bg-primary px-2 py-0.5 font-sans tabular-nums text-[11px] font-semibold text-white">
                  {unreadCount} new
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-muted-foreground">
              Security, KYC compliance, and advisory notices delivered directly to your portal inbox.
            </p>
          </div>
        </div>
        {unreadCount > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={markAllMutation.isPending}
            onClick={() => markAllMutation.mutate()}
            className="h-8 text-xs border-slate-200 dark:border-border gap-1.5"
          >
            <CheckCheck className="h-3.5 w-3.5" />
            Mark all read
          </Button>
        )}
      </div>

      <div className="divide-y divide-slate-100 dark:divide-border">
        {inboxQuery.isLoading ? (
          <p className="px-6 py-8 text-center text-xs text-slate-500 dark:text-muted-foreground">
            Loading client messages…
          </p>
        ) : items.length === 0 ? (
          <div className="px-6 py-8 text-center space-y-1.5">
            <Bell className="h-5 w-5 mx-auto text-slate-300 dark:text-muted-foreground" />
            <p className="text-xs font-medium text-slate-700 dark:text-foreground">No notices in your inbox</p>
            <p className="text-xs text-slate-500 dark:text-muted-foreground">
              Security alerts, KYC updates, and advisory dispatches will appear here.
            </p>
          </div>
        ) : (
          items.map((item) => {
            const unread = !item.readAt;
            return (
              <div
                key={item.id}
                className={cn(
                  "px-5 py-4 sm:px-6 space-y-2 transition-colors",
                  unread ? "bg-[var(--site-soft-tint)] dark:bg-primary/5" : "",
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {unread && <span className="h-2 w-2 rounded-full bg-[var(--site-brand)] dark:bg-primary shrink-0" />}
                    <span className="text-sm font-semibold text-slate-900 dark:text-foreground">
                      {item.subject}
                    </span>
                    <span className="rounded border border-slate-200 dark:border-border px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-500 dark:text-muted-foreground">
                      {item.category}
                    </span>
                    {item.priority !== "normal" && (
                      <span className="rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-300">
                        {item.priority}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-sans tabular-nums text-[11px] text-slate-400">
                      {new Date(item.createdAt).toLocaleString()}
                    </span>
                    {unread && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={markOneMutation.isPending}
                        onClick={() => markOneMutation.mutate(item.id)}
                        className="h-7 px-2 text-xs text-[var(--site-brand)] dark:text-primary"
                      >
                        <Check className="h-3.5 w-3.5 mr-1" /> Mark read
                      </Button>
                    )}
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-muted-foreground whitespace-pre-line">
                  {item.body}
                </p>
                {item.sentByStaffName && (
                  <p className="text-[11px] text-slate-400">
                    From: {item.sentByStaffName}
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

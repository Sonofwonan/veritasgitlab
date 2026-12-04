import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  CheckCircle2,
  FileText,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  Send,
  Settings2,
  Users,
  Wrench,
} from "lucide-react";
import {
  DEFAULT_NOTIFICATION_CHANNEL_CONFIG,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_PRIORITIES,
  type ClientNotificationRecord,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationChannelConfig,
  type NotificationPriority,
  type NotificationTemplateRecord,
  type NotificationTransportStatus,
} from "@shared/notifications";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { adminFetch, StatusLabel } from "./admin-status";
import { validatePhoneForCountry, validateStrictEmail } from "@shared/banking-validation";

type NotificationSubTab = "compose" | "logs" | "templates" | "transport";

export function NotificationCenterPanel({
  adminKey,
  users,
  defaultUserId,
}: {
  adminKey: string;
  users: Array<{ id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null }>;
  defaultUserId?: number | null;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<NotificationSubTab>("compose");

  // Queries
  const statusQuery = useQuery<NotificationTransportStatus>({
    queryKey: ["/api/admin/notifications/status"],
    queryFn: async () => (await adminFetch("/api/admin/notifications/status", adminKey)).json(),
  });

  const templatesQuery = useQuery<NotificationTemplateRecord[]>({
    queryKey: ["/api/admin/notifications/templates"],
    queryFn: async () => (await adminFetch("/api/admin/notifications/templates", adminKey)).json(),
  });

  const logsQuery = useQuery<ClientNotificationRecord[]>({
    queryKey: ["/api/admin/notifications/logs"],
    queryFn: async () => (await adminFetch("/api/admin/notifications/logs", adminKey)).json(),
  });

  // Compose State
  const [targetMode, setTargetMode] = useState<"single" | "all">(defaultUserId ? "single" : "single");
  const [selectedUserId, setSelectedUserId] = useState<string>(defaultUserId ? String(defaultUserId) : "");
  const [channels, setChannels] = useState<NotificationChannel[]>(["in_app", "email"]);
  const [category, setCategory] = useState<NotificationCategory>("advisory");
  const [priority, setPriority] = useState<NotificationPriority>("normal");
  const [templateKey, setTemplateKey] = useState<string>("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [lastDispatchReport, setLastDispatchReport] = useState<ClientNotificationRecord[] | null>(null);

  useEffect(() => {
    if (defaultUserId) {
      setTargetMode("single");
      setSelectedUserId(String(defaultUserId));
    }
  }, [defaultUserId]);

  useEffect(() => {
    if (!selectedUserId && users.length > 0 && !defaultUserId) {
      setSelectedUserId(String(users[0].id));
    }
  }, [users, selectedUserId, defaultUserId]);

  // Config State
  const [configDraft, setConfigDraft] = useState<NotificationChannelConfig>(DEFAULT_NOTIFICATION_CHANNEL_CONFIG);
  useEffect(() => {
    if (statusQuery.data?.config) {
      setConfigDraft(statusQuery.data.config);
    }
  }, [statusQuery.data]);

  // Test State
  const [testChannel, setTestChannel] = useState<"email" | "sms" | "whatsapp">("email");
  const [testRecipient, setTestRecipient] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

  // Template Editing State
  const [editingTpl, setEditingTpl] = useState<NotificationTemplateRecord | null>(null);

  const toggleChannel = (ch: NotificationChannel) => {
    setChannels((prev) => (prev.includes(ch) ? prev.filter((x) => x !== ch) : [...prev, ch]));
  };

  const applyTemplate = (key: string) => {
    setTemplateKey(key);
    const tpl = (templatesQuery.data ?? []).find((t) => t.key === key);
    if (!tpl) return;
    setCategory(tpl.category);
    setChannels(tpl.defaultChannels);
    setSubject(tpl.subject);
    setBody(tpl.body);
  };

  const sendMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        userIds: targetMode === "single" && selectedUserId ? [Number(selectedUserId)] : undefined,
        targetAllActive: targetMode === "all",
        channels,
        category,
        priority,
        templateKey: templateKey || null,
        subject: subject.trim(),
        body: body.trim(),
      };
      const res = await adminFetch("/api/admin/notifications/send", adminKey, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Dispatch failed");
      return data;
    },
    onSuccess: (data) => {
      setLastDispatchReport(Array.isArray(data.records) ? data.records : null);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/logs"] });
      toast({
        title: "Notification Dispatched",
        description: `Processed for ${data.recipientCount || 1} client(s). Check channel delivery summary below.`,
      });
    },
    onError: (err: any) => toast({ title: "Dispatch failed", description: err.message, variant: "destructive" }),
  });

  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/notifications/config", adminKey, {
        method: "PATCH",
        body: JSON.stringify(configDraft),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to save channel settings");
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/status"] });
      toast({ title: "Channel transport configuration saved" });
    },
    onError: (err: any) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const testTransportMutation = useMutation({
    mutationFn: async () => {
      const res = await adminFetch("/api/admin/notifications/test", adminKey, {
        method: "POST",
        body: JSON.stringify({
          channel: testChannel,
          recipient: testRecipient.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && !data?.result) throw new Error(data?.message || "Test failed");
      return data;
    },
    onSuccess: (data) => {
      const r = data?.result;
      setTestResult(`${r?.status?.toUpperCase() || "UNKNOWN"}: ${r?.detail || ""}`);
    },
    onError: (err: any) => setTestResult(`ERROR: ${err.message}`),
  });

  const saveTemplateMutation = useMutation({
    mutationFn: async (tpl: NotificationTemplateRecord) => {
      const res = await adminFetch(`/api/admin/notifications/templates/${encodeURIComponent(tpl.key)}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          subject: tpl.subject,
          body: tpl.body,
          enabled: tpl.enabled,
          defaultChannels: tpl.defaultChannels,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to save template");
      return data;
    },
    onSuccess: () => {
      setEditingTpl(null);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/templates"] });
      toast({ title: "Notification template updated" });
    },
    onError: (err: any) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const env = statusQuery.data?.envStatus;

  return (
    <div className="space-y-5" data-testid="admin-notification-center">
      {/* Transport Readiness Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span>Portal In-App Inbox</span>
            <Bell className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={configDraft.inAppEnabled ? "emerald" : "neutral"}>
              {configDraft.inAppEnabled ? "Self-Hosted Ready" : "Disabled"}
            </StatusLabel>
          </div>
        </div>
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span>Email (SMTP Relay)</span>
            <Mail className="w-4 h-4 text-sky-400" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={env?.smtpReady ? "emerald" : "amber"}>
              {env?.smtpReady ? "SMTP Connected" : "Needs SMTP_PASS / Host"}
            </StatusLabel>
          </div>
        </div>
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span>Phone SMS (Twilio)</span>
            <Phone className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={env?.twilioSmsReady ? "emerald" : "amber"}>
              {env?.twilioSmsReady ? "SMS Ready" : "Needs Twilio SMS Env"}
            </StatusLabel>
          </div>
        </div>
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs">
            <span>WhatsApp (Twilio)</span>
            <MessageSquare className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={env?.twilioWhatsappReady ? "emerald" : "amber"}>
              {env?.twilioWhatsappReady ? "WhatsApp Ready" : "Needs WhatsApp Env"}
            </StatusLabel>
          </div>
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#1E293B] pb-2">
        {[
          { id: "compose" as const, label: "Compose & Send", icon: Send },
          { id: "logs" as const, label: `Delivery Logs (${logsQuery.data?.length ?? 0})`, icon: FileText },
          { id: "templates" as const, label: "Templates", icon: Settings2 },
          { id: "transport" as const, label: "SMTP & Phone Channels", icon: Wrench },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              data-testid={`notification-tab-${tab.id}`}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                active ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white hover:bg-[#0E1623]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* SUBTAB 1: COMPOSE & SEND */}
      {subTab === "compose" && (
        <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-5 space-y-4 text-xs">
            <h3 className="text-sm font-semibold text-white">Send Client Phone / Email / Portal Notification</h3>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-slate-300 block">Audience</label>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTargetMode("single")}
                    className={`flex-1 h-9 rounded border text-xs font-medium ${
                      targetMode === "single"
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-[#1E293B] bg-[#080D15] text-slate-400"
                    }`}
                  >
                    Single Client
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetMode("all")}
                    className={`flex-1 h-9 rounded border text-xs font-medium inline-flex items-center justify-center gap-1 ${
                      targetMode === "all"
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-[#1E293B] bg-[#080D15] text-slate-400"
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" /> All Active ({users.length})
                  </button>
                </div>
              </div>

              {targetMode === "single" && (
                <div className="space-y-1">
                  <label className="text-slate-300 block">Select Recipient</label>
                  <select
                    value={selectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                    data-testid="select-notification-recipient"
                    className="w-full h-9 rounded border border-[#1E293B] bg-[#080D15] px-2.5 text-white"
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.clientRef || `#${u.id}`}) — {u.email}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-slate-300 block">Load Template (optional)</label>
                <select
                  value={templateKey}
                  onChange={(e) => applyTemplate(e.target.value)}
                  className="w-full h-9 rounded border border-[#1E293B] bg-[#080D15] px-2.5 text-white"
                >
                  <option value="">Custom message…</option>
                  {(templatesQuery.data ?? []).map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-slate-300 block">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as NotificationCategory)}
                    className="w-full h-9 rounded border border-[#1E293B] bg-[#080D15] px-2 text-white capitalize"
                  >
                    {NOTIFICATION_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 block">Priority</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as NotificationPriority)}
                    className="w-full h-9 rounded border border-[#1E293B] bg-[#080D15] px-2 text-white capitalize"
                  >
                    {NOTIFICATION_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-slate-300 block">Delivery Channels</label>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: "in_app", label: "In-App Inbox", icon: Bell },
                    { id: "email", label: "Email (SMTP)", icon: Mail },
                    { id: "sms", label: "Phone SMS", icon: Phone },
                    { id: "whatsapp", label: "WhatsApp", icon: MessageSquare },
                  ] as const
                ).map((ch) => {
                  const Icon = ch.icon;
                  const active = channels.includes(ch.id);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => toggleChannel(ch.id)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                          : "border-[#1E293B] bg-[#080D15] text-slate-400 hover:text-white"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {ch.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-slate-300 block">Subject</label>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                data-testid="input-notification-subject"
                placeholder="Supports {{clientName}} and {{clientRef}} placeholders"
                className="h-9 bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="space-y-1">
              <label className="text-slate-300 block">Message Body</label>
              <Textarea
                rows={6}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                data-testid="input-notification-body"
                placeholder="Write your advisory, security, or KYC notification message… Supports {{clientName}} and {{clientRef}}."
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <Button
              size="sm"
              disabled={sendMutation.isPending || channels.length === 0 || !subject.trim() || !body.trim()}
              onClick={() => sendMutation.mutate()}
              data-testid="button-dispatch-notification"
              className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
            >
              <Send className="w-3.5 h-3.5 mr-1.5" />
              {sendMutation.isPending ? "Dispatching…" : "Dispatch Notification"}
            </Button>
          </section>

          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-5 space-y-3 text-xs h-fit">
            <h4 className="text-sm font-semibold text-white">Channel Delivery Report</h4>
            {!lastDispatchReport ? (
              <p className="text-slate-400 leading-relaxed">
                Every dispatch delivers to the client&apos;s self-hosted <strong>Portal Inbox</strong> immediately when selected, and sends live via <strong>Nodemailer SMTP</strong> or <strong>Twilio SMS/WhatsApp</strong> with per-channel delivery results recorded here.
              </p>
            ) : (
              <div className="space-y-3 max-h-[28rem] overflow-y-auto">
                {lastDispatchReport.map((rec) => (
                  <div key={rec.id} className="rounded border border-[#1E293B] bg-[#080D15] p-3 space-y-1.5">
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold text-white">{rec.userName || `Client #${rec.userId}`}</span>
                      <span className="font-mono text-[10px] text-slate-400">{rec.userClientRef || ""}</span>
                    </div>
                    <div className="space-y-1">
                      {Object.entries(rec.deliveryResults || {}).map(([ch, res]) => (
                        <div key={ch} className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="uppercase font-mono text-slate-300">{ch}</span>
                          <div className="flex items-center gap-2 text-right">
                            <span className="text-slate-400 truncate max-w-[180px]">{res?.detail || res?.target}</span>
                            <StatusLabel
                              tone={
                                res?.status === "delivered" || res?.status === "sent"
                                  ? "emerald"
                                  : res?.status === "not_configured"
                                    ? "amber"
                                    : res?.status === "failed"
                                      ? "red"
                                      : "neutral"
                              }
                            >
                              {res?.status || "unknown"}
                            </StatusLabel>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUBTAB 2: LOGS */}
      {subTab === "logs" && (
        <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#1E293B] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Notification Delivery Audit Trail</h3>
            <Button size="sm" variant="outline" onClick={() => void logsQuery.refetch()} className="h-7 text-xs border-[#1E293B] text-slate-300">
              <RefreshCw className="w-3 h-3 mr-1" /> Refresh
            </Button>
          </div>
          <div className="divide-y divide-[#1E293B] text-xs">
            {(logsQuery.data ?? []).length === 0 ? (
              <p className="p-8 text-center text-slate-500">No notifications dispatched yet.</p>
            ) : (
              (logsQuery.data ?? []).map((log) => (
                <div key={log.id} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{log.subject}</span>
                      <StatusLabel tone="neutral">{log.category}</StatusLabel>
                      {log.readAt && <StatusLabel tone="emerald">Read in Portal</StatusLabel>}
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-slate-300">
                    To: <span className="font-medium text-white">{log.userName || `User #${log.userId}`}</span>{" "}
                    <span className="font-mono text-slate-400">({log.userEmail})</span> · Sent by{" "}
                    <span className="text-slate-200">{log.sentByStaffName || "System"}</span>
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(log.deliveryResults || {}).map(([ch, res]) => (
                      <span
                        key={ch}
                        className="rounded border border-[#1E293B] bg-[#080D15] px-2 py-0.5 text-[11px] font-mono text-slate-300"
                        title={res?.detail || undefined}
                      >
                        {ch}: <strong className="text-white">{res?.status}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* SUBTAB 3: TEMPLATES */}
      {subTab === "templates" && (
        <div className="grid gap-4 lg:grid-cols-2">
          {(templatesQuery.data ?? []).map((tpl) => {
            const isEditing = editingTpl?.key === tpl.key;
            const current = isEditing ? editingTpl : tpl;
            return (
              <section key={tpl.key} className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-white">{tpl.name}</h4>
                    <p className="font-mono text-[11px] text-slate-400">
                      key: {tpl.key} · {tpl.category}
                    </p>
                  </div>
                  {!isEditing ? (
                    <Button size="sm" variant="outline" onClick={() => setEditingTpl(tpl)} className="h-7 text-xs border-[#1E293B] text-slate-200">
                      Edit Template
                    </Button>
                  ) : (
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => setEditingTpl(null)} className="h-7 text-xs text-slate-400">
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        disabled={saveTemplateMutation.isPending}
                        onClick={() => saveTemplateMutation.mutate(current)}
                        className="h-7 text-xs bg-emerald-600 text-white"
                      >
                        Save
                      </Button>
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-300">Auto-trigger enabled</span>
                      <Switch
                        checked={current.enabled}
                        onCheckedChange={(v) => setEditingTpl({ ...current, enabled: v })}
                      />
                    </div>
                    <Input
                      value={current.subject}
                      onChange={(e) => setEditingTpl({ ...current, subject: e.target.value })}
                      className="h-8 bg-[#080D15] border-[#1E293B] text-white"
                    />
                    <Textarea
                      rows={4}
                      value={current.body}
                      onChange={(e) => setEditingTpl({ ...current, body: e.target.value })}
                      className="bg-[#080D15] border-[#1E293B] text-white"
                    />
                  </div>
                ) : (
                  <div className="space-y-1.5 text-slate-300">
                    <p className="font-medium text-white">{tpl.subject}</p>
                    <p className="text-slate-400 whitespace-pre-line line-clamp-3">{tpl.body}</p>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {tpl.defaultChannels.map((c) => (
                        <span key={c} className="rounded bg-[#080D15] border border-[#1E293B] px-1.5 py-0.5 font-mono text-[10px]">
                          {c}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* SUBTAB 4: TRANSPORT CONFIG & TESTER */}
      {subTab === "transport" && (
        <div className="grid gap-5 lg:grid-cols-2 text-xs">
          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-5 space-y-4">
            <h3 className="text-sm font-semibold text-white">Self-Hosted SMTP &amp; Twilio Channel Settings</h3>
            <p className="text-slate-400">
              Non-secret routing and relay settings are saved in the database. Private secrets (<code>SMTP_PASS</code>, <code>TWILIO_ACCOUNT_SID</code>, <code>TWILIO_AUTH_TOKEN</code>) are read safely from server environment variables.
            </p>

            <div className="space-y-2.5 rounded-md border border-[#1E293B] bg-[#080D15] p-3">
              {[
                { label: "In-App Client Inbox", key: "inAppEnabled" as const },
                { label: "SMTP Email Delivery", key: "emailEnabled" as const },
                { label: "Twilio SMS Delivery", key: "smsEnabled" as const },
                { label: "Twilio WhatsApp Delivery", key: "whatsappEnabled" as const },
              ].map((sw) => (
                <div key={sw.key} className="flex items-center justify-between">
                  <span className="text-slate-200">{sw.label}</span>
                  <Switch
                    checked={configDraft[sw.key]}
                    onCheckedChange={(v) => setConfigDraft((c) => ({ ...c, [sw.key]: v }))}
                  />
                </div>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-slate-300 block">SMTP Host (fallback: SMTP_HOST env)</label>
                <Input
                  value={configDraft.smtpHost}
                  onChange={(e) => setConfigDraft((c) => ({ ...c, smtpHost: e.target.value }))}
                  placeholder="smtp.yourcompany.com"
                  className="h-8 bg-[#080D15] border-[#1E293B] text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300 block">SMTP Port</label>
                <Input
                  type="number"
                  value={configDraft.smtpPort}
                  onChange={(e) => setConfigDraft((c) => ({ ...c, smtpPort: Number(e.target.value || 587) }))}
                  className="h-8 bg-[#080D15] border-[#1E293B] text-white font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300 block">SMTP Username (fallback: SMTP_USER)</label>
                <Input
                  value={configDraft.smtpUser}
                  onChange={(e) => setConfigDraft((c) => ({ ...c, smtpUser: e.target.value }))}
                  placeholder="apikey or notifications@domain.com"
                  className="h-8 bg-[#080D15] border-[#1E293B] text-white"
                />
              </div>
              <div className="flex items-center justify-between pt-5">
                <span className="text-slate-300">Use Direct TLS (Port 465)</span>
                <Switch
                  checked={configDraft.smtpSecure}
                  onCheckedChange={(v) => setConfigDraft((c) => ({ ...c, smtpSecure: v }))}
                />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300 block">Sender Display Name</label>
                <Input
                  value={configDraft.fromName}
                  onChange={(e) => setConfigDraft((c) => ({ ...c, fromName: e.target.value }))}
                  className="h-8 bg-[#080D15] border-[#1E293B] text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-slate-300 block">Sender From Email</label>
                <Input
                  value={configDraft.fromEmail}
                  onChange={(e) => setConfigDraft((c) => ({ ...c, fromEmail: e.target.value }))}
                  className="h-8 bg-[#080D15] border-[#1E293B] text-white"
                />
                {(() => {
                  const res = validateStrictEmail(configDraft.fromEmail);
                  return configDraft.fromEmail.trim() && !res.valid ? (
                    <p className="text-[11px] text-rose-400">{res.message}</p>
                  ) : null;
                })()}
              </div>
              <div className="space-y-1">
                <label className="text-slate-300 block">Reply-To Email</label>
                <Input
                  value={configDraft.replyToEmail}
                  onChange={(e) => setConfigDraft((c) => ({ ...c, replyToEmail: e.target.value }))}
                  className="h-8 bg-[#080D15] border-[#1E293B] text-white"
                />
                {(() => {
                  const res = validateStrictEmail(configDraft.replyToEmail);
                  return configDraft.replyToEmail.trim() && !res.valid ? (
                    <p className="text-[11px] text-rose-400">{res.message}</p>
                  ) : null;
                })()}
              </div>
              <div className="space-y-1">
                <label className="text-slate-300 block">Twilio SMS From Number</label>
                <Input
                  value={configDraft.twilioFromNumber}
                  onChange={(e) => setConfigDraft((c) => ({ ...c, twilioFromNumber: e.target.value }))}
                  placeholder="+14165550100"
                  className="h-8 bg-[#080D15] border-[#1E293B] text-white font-mono"
                />
                {configDraft.twilioFromNumber.trim() && !validatePhoneForCountry(configDraft.twilioFromNumber).valid && (
                  <p className="text-[11px] text-rose-400">
                    Enter an E.164 international phone number (e.g. +14165550100).
                  </p>
                )}
              </div>
            </div>

            {(() => {
              const fromEmailInvalid =
                Boolean(configDraft.fromEmail.trim()) && !validateStrictEmail(configDraft.fromEmail).valid;
              const replyEmailInvalid =
                Boolean(configDraft.replyToEmail.trim()) && !validateStrictEmail(configDraft.replyToEmail).valid;
              const twilioPhoneInvalid =
                Boolean(configDraft.twilioFromNumber.trim()) &&
                !validatePhoneForCountry(configDraft.twilioFromNumber).valid;
              return (
                <Button
                  size="sm"
                  disabled={saveConfigMutation.isPending || fromEmailInvalid || replyEmailInvalid || twilioPhoneInvalid}
                  onClick={() => saveConfigMutation.mutate()}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                >
                  {saveConfigMutation.isPending ? "Saving…" : "Save Channel Settings"}
                </Button>
              );
            })()}
          </section>

          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-5 space-y-4 h-fit">
            <h3 className="text-sm font-semibold text-white">Environment Secrets &amp; Live Diagnostics</h3>
            <div className="divide-y divide-[#1E293B] rounded-md border border-[#1E293B] bg-[#080D15] px-3">
              {[
                { label: "SMTP Host", ok: env?.smtpHostConfigured },
                { label: "SMTP User", ok: env?.smtpUserConfigured },
                { label: "SMTP_PASS (Secret)", ok: env?.smtpPassConfigured },
                { label: "TWILIO_ACCOUNT_SID", ok: env?.twilioSidConfigured },
                { label: "TWILIO_AUTH_TOKEN", ok: env?.twilioTokenConfigured },
                { label: "TWILIO_PHONE_NUMBER (SMS)", ok: env?.twilioSmsFromConfigured },
                { label: "TWILIO_WHATSAPP_NUMBER", ok: env?.twilioWhatsappConfigured },
              ].map((item) => (
                <div key={item.label} className="py-2 flex items-center justify-between">
                  <span className="font-mono text-slate-300">{item.label}</span>
                  <StatusLabel tone={item.ok ? "emerald" : "amber"}>
                    {item.ok ? "Configured" : "Not Set"}
                  </StatusLabel>
                </div>
              ))}
            </div>

            {(() => {
              const trimmedRecipient = testRecipient.trim();
              const recipientCheck = !trimmedRecipient
                ? { valid: false, message: "" }
                : testChannel === "email"
                  ? validateStrictEmail(trimmedRecipient)
                  : validatePhoneForCountry(trimmedRecipient);
              return (
                <div className="pt-2 border-t border-[#1E293B] space-y-3">
                  <p className="font-semibold text-white">Test Live Delivery</p>
                  <div className="grid grid-cols-3 gap-2">
                    {(["email", "sms", "whatsapp"] as const).map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setTestChannel(ch)}
                        className={`h-8 rounded border uppercase font-mono text-[11px] ${
                          testChannel === ch
                            ? "border-emerald-500 bg-emerald-500/15 text-white"
                            : "border-[#1E293B] bg-[#080D15] text-slate-400"
                        }`}
                      >
                        {ch}
                      </button>
                    ))}
                  </div>
                  <div className="space-y-1">
                    <Input
                      value={testRecipient}
                      onChange={(e) => setTestRecipient(e.target.value)}
                      placeholder={testChannel === "email" ? "test@yourdomain.com" : "+14165550199"}
                      className="h-8 bg-[#080D15] border-[#1E293B] text-white"
                    />
                    {trimmedRecipient.length > 0 && !recipientCheck.valid && (
                      <p className="text-[11px] text-rose-400">{recipientCheck.message}</p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!trimmedRecipient || !recipientCheck.valid || testTransportMutation.isPending}
                    onClick={() => testTransportMutation.mutate()}
                    className="border-[#1E293B] text-slate-200 text-xs"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 mr-1.5 text-emerald-400" />
                    {testTransportMutation.isPending ? "Sending Test…" : "Send Live Test"}
                  </Button>
                  {testResult && (
                    <p className="rounded border border-[#1E293B] bg-[#080D15] p-2.5 font-mono text-[11px] text-slate-200">
                      {testResult}
                    </p>
                  )}
                </div>
              );
            })()}
          </section>
        </div>
      )}
    </div>
  );
}

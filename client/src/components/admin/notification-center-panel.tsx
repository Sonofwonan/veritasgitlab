import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  FileText,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Sparkles,
  Trash2,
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
import { useAdminChatSocket, useAdminChatThreadDetail, useAdminChatThreads, useAdminGuestChatThreadDetail } from "@/hooks/use-chat";
import { GUEST_SUPPORT_TOPIC_LABELS } from "@shared/chat";
import { adminFetch, StatusLabel } from "./admin-status";
import { validatePhoneForCountry, validateStrictEmail } from "@shared/banking-validation";

export type NotificationSubTab = "compose" | "chat" | "logs" | "templates" | "transport";

const TRANSFER_ALERT_PRESETS = [
  {
    key: "transfer_incoming_pending",
    label: "Incoming Transfer",
    priority: "high" as NotificationPriority,
    subject: "Incoming Transfer — {{amount}}",
    body: "An incoming transfer of {{amount}} to your {{accountName}} has been initiated (Ref: {{reference}}).",
  },
  {
    key: "transfer_pending_review",
    label: "Transfer Pending Review",
    priority: "normal" as NotificationPriority,
    subject: "Transfer Pending Review — {{amount}}",
    body: "Your incoming transfer of {{amount}} for {{accountName}} ({{reference}}) is currently pending review. You will be notified once it is posted and available in your account.",
  },
  {
    key: "transfer_posted_available",
    label: "Transfer Posted & Available",
    priority: "high" as NotificationPriority,
    subject: "Transfer Posted & Available — {{amount}}",
    body: "Your transfer of {{amount}} ({{reference}}) has been reviewed and posted. The funds are now available in your {{accountName}}.",
  },
  {
    key: "transfer_declined_insufficient_balance",
    label: "Transfer Declined — Insufficient Balance",
    priority: "high" as NotificationPriority,
    subject: "Transfer Declined — Insufficient Balance ({{amount}})",
    body: "Your transfer request of {{amount}} from {{accountName}} ({{reference}}) could not be completed due to insufficient available balance in the source account. Please fund the account or allow pending deposits to settle before retrying.",
  },
] as const;

const TRANSFER_ALERT_PRESET_KEYS = new Set<string>(TRANSFER_ALERT_PRESETS.map((p) => p.key));

function fillTransferPlaceholders(
  text: string,
  details: { amount: string; accountName: string; reference: string },
): string {
  const amt = details.amount.trim() || "CAD $5,000.00";
  const acct = details.accountName.trim() || "Brokerage Account";
  const ref = details.reference.trim() || "TXN-1001";
  return text
    .replace(/\{\{\s*amount\s*\}\}/g, amt)
    .replace(/\{\{\s*accountName\s*\}\}/g, acct)
    .replace(/\{\{\s*reference\s*\}\}/g, ref);
}

export function NotificationCenterPanel({
  adminKey,
  users,
  defaultUserId,
  defaultSubTab,
}: {
  adminKey: string;
  users: Array<{ id: number; name: string; email: string; phoneNumber?: string | null; clientRef?: string | null }>;
  defaultUserId?: number | null;
  defaultSubTab?: NotificationSubTab;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<NotificationSubTab>(defaultSubTab || "compose");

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
  const [transferAmount, setTransferAmount] = useState<string>("CAD $5,000.00");
  const [transferAccountName, setTransferAccountName] = useState<string>("Brokerage Account");
  const [transferReference, setTransferReference] = useState<string>("TXN-1001");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [lastDispatchReport, setLastDispatchReport] = useState<ClientNotificationRecord[] | null>(null);

  const [chatSearch, setChatSearch] = useState("");
  const [chatAudienceFilter, setChatAudienceFilter] = useState<"all" | "guests" | "clients">("all");
  const [chatTarget, setChatTarget] = useState<{ kind: "client" | "guest"; id: number } | null>(
    defaultUserId ? { kind: "client", id: defaultUserId } : null,
  );
  const [chatDraft, setChatDraft] = useState("");
  const [confirmDeleteChat, setConfirmDeleteChat] = useState(false);
  const [mobileShowChat, setMobileShowChat] = useState(Boolean(defaultUserId));
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const adminTypingTimerRef = useRef<number | null>(null);
  const adminTypingSentRef = useRef<{ kind: "client" | "guest"; id: number; active: boolean }>({
    kind: "client",
    id: 0,
    active: false,
  });

  const activeClientId = chatTarget?.kind === "client" ? chatTarget.id : null;
  const activeGuestSessionId = chatTarget?.kind === "guest" ? chatTarget.id : null;

  const threadsQuery = useAdminChatThreads(adminKey, true);
  const chatDetailQuery = useAdminChatThreadDetail(adminKey, activeClientId, subTab === "chat" && chatTarget?.kind === "client");
  const guestDetailQuery = useAdminGuestChatThreadDetail(adminKey, activeGuestSessionId, subTab === "chat" && chatTarget?.kind === "guest");
  const { wsConnected, typingByUser, typingByGuest, sendAdminTyping, sendAdminGuestTyping } = useAdminChatSocket(
    adminKey,
    true,
    subTab === "chat" ? activeClientId : null,
    subTab === "chat" ? activeGuestSessionId : null,
  );

  useEffect(() => {
    if (defaultSubTab) {
      setSubTab(defaultSubTab);
    }
  }, [defaultSubTab]);

  useEffect(() => {
    if (defaultUserId) {
      setTargetMode("single");
      setSelectedUserId(String(defaultUserId));
      setChatTarget({ kind: "client", id: defaultUserId });
      setMobileShowChat(true);
    }
  }, [defaultUserId]);

  useEffect(() => {
    if (!selectedUserId && users.length > 0 && !defaultUserId) {
      setSelectedUserId(String(users[0].id));
    }
    if (!chatTarget && !defaultUserId) {
      const firstGuest = threadsQuery.data?.guestThreads?.[0];
      if (firstGuest && firstGuest.unreadCount > 0) {
        setChatTarget({ kind: "guest", id: firstGuest.sessionId });
        return;
      }
      const firstClientId = threadsQuery.data?.threads?.[0]?.userId ?? users[0]?.id;
      if (firstClientId) {
        setChatTarget({ kind: "client", id: firstClientId });
      } else if (firstGuest) {
        setChatTarget({ kind: "guest", id: firstGuest.sessionId });
      }
    }
  }, [users, selectedUserId, defaultUserId, chatTarget, threadsQuery.data?.threads, threadsQuery.data?.guestThreads]);

  const sendChatReplyMutation = useMutation({
    mutationFn: async ({ userId, message }: { userId: number; message: string }) => {
      const res = await adminFetch(`/api/admin/chat/${userId}/messages`, adminKey, {
        method: "POST",
        body: JSON.stringify({ message }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to send chat reply");
      return data;
    },
    onSuccess: (_data, vars) => {
      setChatDraft("");
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat", vars.userId, "messages"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
    },
    onError: (err: any) => toast({ title: "Reply failed", description: err.message, variant: "destructive" }),
  });

  const sendGuestReplyMutation = useMutation({
    mutationFn: async ({ sessionId, message }: { sessionId: number; message: string }) => {
      const res = await adminFetch(`/api/admin/guest-chat/${sessionId}/messages`, adminKey, {
        method: "POST",
        body: JSON.stringify({ message }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to send support reply");
      return data;
    },
    onSuccess: (_data, vars) => {
      setChatDraft("");
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/guest-chat", vars.sessionId, "messages"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
    },
    onError: (err: any) => toast({ title: "Reply failed", description: err.message, variant: "destructive" }),
  });

  const markChatReadMutation = useMutation({
    mutationFn: async (userId: number) => {
      await adminFetch(`/api/admin/chat/${userId}/read`, adminKey, { method: "POST" });
    },
    onSuccess: (_d, userId) => {
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat", userId, "messages"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
    },
  });

  const markGuestReadMutation = useMutation({
    mutationFn: async (sessionId: number) => {
      await adminFetch(`/api/admin/guest-chat/${sessionId}/read`, adminKey, { method: "POST" });
    },
    onSuccess: (_d, sessionId) => {
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/guest-chat", sessionId, "messages"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
    },
  });

  const deleteConversationMutation = useMutation({
    mutationFn: async (userId: number) => {
      const res = await adminFetch(`/api/admin/chat/${userId}`, adminKey, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to delete conversation");
      return data as { ok: boolean; deletedCount: number };
    },
    onSuccess: (data, userId) => {
      setConfirmDeleteChat(false);
      queryClient.setQueryData(["/api/admin/chat", userId, "messages"], (prev: any) =>
        prev ? { ...prev, messages: [], unreadCount: 0 } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
      toast({
        title: "Conversation Deleted",
        description: `Removed ${data.deletedCount} message${data.deletedCount === 1 ? "" : "s"} from this thread.`,
      });
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const deleteGuestConversationMutation = useMutation({
    mutationFn: async (sessionId: number) => {
      const res = await adminFetch(`/api/admin/guest-chat/${sessionId}`, adminKey, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to delete guest conversation");
      return data as { ok: boolean; deletedCount: number };
    },
    onSuccess: (data, sessionId) => {
      setConfirmDeleteChat(false);
      queryClient.removeQueries({ queryKey: ["/api/admin/guest-chat", sessionId, "messages"] });
      setChatTarget(null);
      setMobileShowChat(false);
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/chat/threads"] });
      toast({
        title: "Guest Support Thread Deleted",
        description: `Removed ${data.deletedCount} message${data.deletedCount === 1 ? "" : "s"} from this pre-login inquiry.`,
      });
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const stopAdminTyping = (target?: { kind: "client" | "guest"; id: number } | null) => {
    if (typeof window !== "undefined" && adminTypingTimerRef.current !== null) {
      window.clearTimeout(adminTypingTimerRef.current);
      adminTypingTimerRef.current = null;
    }
    const prev = adminTypingSentRef.current;
    if (prev.active && prev.id > 0 && (!target || (target.kind === prev.kind && target.id === prev.id))) {
      adminTypingSentRef.current = { kind: "client", id: 0, active: false };
      if (prev.kind === "guest") {
        sendAdminGuestTyping(prev.id, false);
      } else {
        sendAdminTyping(prev.id, false);
      }
    }
  };

  useEffect(() => {
    setConfirmDeleteChat(false);
    stopAdminTyping();
  }, [chatTarget?.kind, chatTarget?.id]);

  useEffect(() => {
    return () => {
      stopAdminTyping();
    };
  }, []);

  useEffect(() => {
    if (subTab === "chat" && chatTarget?.kind === "client" && (chatDetailQuery.data?.unreadCount ?? 0) > 0) {
      markChatReadMutation.mutate(chatTarget.id);
    } else if (subTab === "chat" && chatTarget?.kind === "guest" && (guestDetailQuery.data?.unreadCount ?? 0) > 0) {
      markGuestReadMutation.mutate(chatTarget.id);
    }
  }, [
    subTab,
    chatTarget?.kind,
    chatTarget?.id,
    chatDetailQuery.data?.unreadCount,
    guestDetailQuery.data?.unreadCount,
  ]);

  const activeRemoteTyping =
    chatTarget?.kind === "client"
      ? typingByUser[chatTarget.id]
      : chatTarget?.kind === "guest"
        ? typingByGuest[chatTarget.id]
        : undefined;

  useEffect(() => {
    if (subTab === "chat" && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [
    subTab,
    chatDetailQuery.data?.messages?.length,
    guestDetailQuery.data?.messages?.length,
    chatTarget?.kind,
    chatTarget?.id,
    Boolean(activeRemoteTyping),
    sendChatReplyMutation.isPending,
    sendGuestReplyMutation.isPending,
  ]);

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

  const buildTransferAlertDraft = (
    key: string,
    details: { amount: string; accountName: string; reference: string },
  ) => {
    const preset = TRANSFER_ALERT_PRESETS.find((p) => p.key === key);
    const tpl = (templatesQuery.data ?? []).find((t) => t.key === key);
    if (!preset && !tpl) return null;
    return {
      category: (tpl?.category ?? "transfer") as NotificationCategory,
      priority: preset?.priority ?? ("normal" as NotificationPriority),
      channels: tpl?.defaultChannels?.length ? tpl.defaultChannels : (["in_app"] as NotificationChannel[]),
      subject: fillTransferPlaceholders(tpl?.subject ?? preset?.subject ?? "", details),
      body: fillTransferPlaceholders(tpl?.body ?? preset?.body ?? "", details),
    };
  };

  const applyTransferPreset = (
    key: string,
    overrideDetails?: { amount: string; accountName: string; reference: string },
  ) => {
    const details = overrideDetails ?? {
      amount: transferAmount,
      accountName: transferAccountName,
      reference: transferReference,
    };
    const draft = buildTransferAlertDraft(key, details);
    if (!draft) return;
    setTemplateKey(key);
    setCategory(draft.category);
    setPriority(draft.priority);
    setChannels(draft.channels);
    setSubject(draft.subject);
    setBody(draft.body);
  };

  const updateTransferDetail = (field: "amount" | "accountName" | "reference", value: string) => {
    const nextDetails = {
      amount: field === "amount" ? value : transferAmount,
      accountName: field === "accountName" ? value : transferAccountName,
      reference: field === "reference" ? value : transferReference,
    };
    if (field === "amount") setTransferAmount(value);
    if (field === "accountName") setTransferAccountName(value);
    if (field === "reference") setTransferReference(value);
    if (TRANSFER_ALERT_PRESET_KEYS.has(templateKey)) {
      const draft = buildTransferAlertDraft(templateKey, nextDetails);
      if (draft) {
        setSubject(draft.subject);
        setBody(draft.body);
      }
    }
  };

  const applyTemplate = (key: string) => {
    if (TRANSFER_ALERT_PRESET_KEYS.has(key)) {
      applyTransferPreset(key);
      return;
    }
    setTemplateKey(key);
    const tpl = (templatesQuery.data ?? []).find((t) => t.key === key);
    if (!tpl) return;
    setCategory(tpl.category);
    setPriority(tpl.category === "security" ? "high" : "normal");
    setChannels(tpl.defaultChannels);
    setSubject(tpl.subject);
    setBody(tpl.body);
  };

  const isTransferPresetSelected = TRANSFER_ALERT_PRESET_KEYS.has(templateKey);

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
        ...(isTransferPresetSelected
          ? {
              amount: transferAmount.trim() || undefined,
              accountName: transferAccountName.trim() || undefined,
              reference: transferReference.trim() || undefined,
            }
          : {}),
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

  const sendTransferPairMutation = useMutation({
    mutationFn: async () => {
      const details = {
        amount: transferAmount,
        accountName: transferAccountName,
        reference: transferReference,
      };
      const incomingDraft = buildTransferAlertDraft("transfer_incoming_pending", details)!;
      const pendingDraft = buildTransferAlertDraft("transfer_pending_review", details)!;
      const selectedChannels = channels.length > 0 ? channels : (["in_app"] as NotificationChannel[]);
      const baseTarget = {
        userIds: targetMode === "single" && selectedUserId ? [Number(selectedUserId)] : undefined,
        targetAllActive: targetMode === "all",
        channels: selectedChannels,
        category: "transfer" as NotificationCategory,
        amount: transferAmount.trim() || undefined,
        accountName: transferAccountName.trim() || undefined,
        reference: transferReference.trim() || undefined,
      };

      const res1 = await adminFetch("/api/admin/notifications/send", adminKey, {
        method: "POST",
        body: JSON.stringify({
          ...baseTarget,
          priority: incomingDraft.priority,
          templateKey: "transfer_incoming_pending",
          subject: incomingDraft.subject,
          body: incomingDraft.body,
        }),
      });
      const data1 = await res1.json().catch(() => ({}));
      if (!res1.ok) throw new Error(data1?.message || "Failed to send Incoming Transfer alert");

      const res2 = await adminFetch("/api/admin/notifications/send", adminKey, {
        method: "POST",
        body: JSON.stringify({
          ...baseTarget,
          priority: pendingDraft.priority,
          templateKey: "transfer_pending_review",
          subject: pendingDraft.subject,
          body: pendingDraft.body,
        }),
      });
      const data2 = await res2.json().catch(() => ({}));
      if (!res2.ok) throw new Error(data2?.message || "Failed to send Pending Review alert");

      return {
        recipientCount: data2.recipientCount || data1.recipientCount || 1,
        records: [
          ...(Array.isArray(data1.records) ? data1.records : []),
          ...(Array.isArray(data2.records) ? data2.records : []),
        ],
      };
    },
    onSuccess: (data) => {
      setLastDispatchReport(data.records);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/notifications/logs"] });
      toast({
        title: "Transfer Alerts Dispatched",
        description: `Sent both Incoming Transfer & Pending Review alerts to ${data.recipientCount} client(s).`,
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
  const totalChatUnread = threadsQuery.data?.totalUnread ?? 0;

  return (
    <div className="space-y-5" data-testid="admin-notification-center">
      {/* Transport Readiness Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 sm:gap-3">
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3 sm:p-4">
          <div className="flex items-center justify-between gap-1.5 text-slate-400 text-xs">
            <span>Direct Portal Chat</span>
            <MessageSquare className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <div className="mt-2">
            <StatusLabel tone="emerald">
              Self-Hosted Ready (No Twilio)
            </StatusLabel>
          </div>
        </div>
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3 sm:p-4">
          <div className="flex items-center justify-between gap-1.5 text-slate-400 text-xs">
            <span>Portal In-App Inbox</span>
            <Bell className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={configDraft.inAppEnabled ? "emerald" : "neutral"}>
              {configDraft.inAppEnabled ? "Self-Hosted Ready" : "Disabled"}
            </StatusLabel>
          </div>
        </div>
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3 sm:p-4">
          <div className="flex items-center justify-between gap-1.5 text-slate-400 text-xs">
            <span>Email (SMTP Relay)</span>
            <Mail className="w-4 h-4 text-sky-400 shrink-0" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={env?.smtpReady ? "emerald" : "amber"}>
              {env?.smtpReady ? "SMTP Connected" : "Needs SMTP_PASS / Host"}
            </StatusLabel>
          </div>
        </div>
        <div className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3 sm:p-4">
          <div className="flex items-center justify-between gap-1.5 text-slate-400 text-xs">
            <span>Phone SMS (Twilio)</span>
            <Phone className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={env?.twilioSmsReady ? "emerald" : "amber"}>
              {env?.twilioSmsReady ? "SMS Ready" : "Optional · Env Needed"}
            </StatusLabel>
          </div>
        </div>
        <div className="col-span-2 sm:col-span-1 rounded-lg border border-[#1E293B] bg-[#0E1623] p-3 sm:p-4">
          <div className="flex items-center justify-between gap-1.5 text-slate-400 text-xs">
            <span>WhatsApp (Twilio)</span>
            <MessageSquare className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <div className="mt-2">
            <StatusLabel tone={env?.twilioWhatsappReady ? "emerald" : "amber"}>
              {env?.twilioWhatsappReady ? "WhatsApp Ready" : "Optional · Env Needed"}
            </StatusLabel>
          </div>
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[#1E293B] pb-2">
        {[
          { id: "compose" as const, label: "Compose & Send", icon: Send },
          {
            id: "chat" as const,
            label: totalChatUnread > 0 ? `Live Client Chat (${totalChatUnread})` : "Live Client Chat",
            icon: MessageSquare,
          },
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
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white hover:bg-[#0E1623]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* SUBTAB 0: LIVE CLIENT & PRE-LOGIN SUPPORT CHAT */}
      {subTab === "chat" && (() => {
        const allClientThreads = threadsQuery.data?.threads ?? [];
        const allGuestThreads = threadsQuery.data?.guestThreads ?? [];
        const needle = chatSearch.trim().toLowerCase();

        const filteredGuestThreads = allGuestThreads.filter((t) => {
          if (!needle) return true;
          return (
            t.guestName.toLowerCase().includes(needle) ||
            t.guestEmail.toLowerCase().includes(needle) ||
            (t.clientRef || "").toLowerCase().includes(needle) ||
            GUEST_SUPPORT_TOPIC_LABELS[t.topic].toLowerCase().includes(needle)
          );
        });

        const filteredClientThreads = allClientThreads.filter((t) => {
          if (!needle) return true;
          return (
            t.userName.toLowerCase().includes(needle) ||
            t.userEmail.toLowerCase().includes(needle) ||
            (t.clientRef || "").toLowerCase().includes(needle)
          );
        });

        const visibleGuests = chatAudienceFilter === "clients" ? [] : filteredGuestThreads;
        const visibleClients = chatAudienceFilter === "guests" ? [] : filteredClientThreads;

        const isGuestSelected = chatTarget?.kind === "guest";
        const activeClientThread =
          !isGuestSelected && chatTarget ? allClientThreads.find((t) => t.userId === chatTarget.id) ?? null : null;
        const activeGuestThread =
          isGuestSelected && chatTarget ? allGuestThreads.find((t) => t.sessionId === chatTarget.id) ?? null : null;

        const activeClient = chatDetailQuery.data?.client;
        const activeGuest = guestDetailQuery.data?.session;
        const activeMessages = isGuestSelected
          ? (guestDetailQuery.data?.messages ?? [])
          : (chatDetailQuery.data?.messages ?? []);
        const detailLoading = isGuestSelected ? guestDetailQuery.isLoading : chatDetailQuery.isLoading;
        const isSendingReply = isGuestSelected ? sendGuestReplyMutation.isPending : sendChatReplyMutation.isPending;
        const isDeletingChat = isGuestSelected
          ? deleteGuestConversationMutation.isPending
          : deleteConversationMutation.isPending;

        const guestUnreadTotal = allGuestThreads.reduce((s, g) => s + g.unreadCount, 0);

        return (
          <div
            data-testid="admin-live-chat-panel"
            className="grid gap-4 lg:grid-cols-[310px_minmax(0,1fr)] text-xs"
          >
            {/* Left Thread Selector */}
            <section
              className={`${mobileShowChat ? "hidden lg:flex" : "flex"} rounded-lg border border-[#1E293B] bg-[#0E1623] flex-col overflow-hidden max-h-[70dvh] lg:max-h-[560px]`}
            >
              <div className="p-3 border-b border-[#1E293B] space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white">Support Conversations</h3>
                  <span className="text-[11px] text-slate-400">
                    {wsConnected ? "Live WebSocket" : "Syncing"}
                  </span>
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                  <Input
                    value={chatSearch}
                    onChange={(e) => setChatSearch(e.target.value)}
                    placeholder="Filter name, email, ref, or topic…"
                    className="h-8 pl-8 bg-[#080D15] border-[#1E293B] text-white text-xs"
                  />
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {[
                    { id: "all" as const, label: `All (${allGuestThreads.length + allClientThreads.length})` },
                    {
                      id: "guests" as const,
                      label:
                        guestUnreadTotal > 0
                          ? `Pre-Login (${guestUnreadTotal})`
                          : `Pre-Login (${allGuestThreads.length})`,
                    },
                    { id: "clients" as const, label: `Clients (${allClientThreads.length})` },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setChatAudienceFilter(f.id)}
                      data-testid={`admin-chat-filter-${f.id}`}
                      className={`rounded px-2 py-1 text-[10px] font-semibold transition-colors whitespace-nowrap truncate ${
                        chatAudienceFilter === f.id
                          ? "bg-emerald-600 text-white"
                          : "bg-[#080D15] text-slate-400 hover:text-white border border-[#1E293B]"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-[#1E293B]">
                {threadsQuery.isLoading ? (
                  <p className="p-4 text-center text-slate-400">Loading support threads…</p>
                ) : visibleGuests.length === 0 && visibleClients.length === 0 ? (
                  <p className="p-4 text-center text-slate-400">No matching conversations found.</p>
                ) : (
                  <>
                    {visibleGuests.length > 0 && (
                      <div className="bg-[#080D15]/90 px-3.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300 border-b border-[#1E293B]">
                        Pre-Login Support ({visibleGuests.length})
                      </div>
                    )}
                    {visibleGuests.map((thread) => {
                      const selected = chatTarget?.kind === "guest" && chatTarget.id === thread.sessionId;
                      return (
                        <button
                          key={`guest-${thread.sessionId}`}
                          type="button"
                          data-testid={`admin-guest-chat-thread-${thread.sessionId}`}
                          onClick={() => {
                            setChatTarget({ kind: "guest", id: thread.sessionId });
                            setMobileShowChat(true);
                          }}
                          className={`w-full text-left px-3.5 py-3 transition-colors space-y-1 ${
                            selected ? "bg-amber-500/10 border-l-2 border-l-amber-400" : "hover:bg-[#080D15]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-white truncate">{thread.guestName}</span>
                            <div className="flex items-center gap-1 shrink-0">
                              <span className="rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                                {GUEST_SUPPORT_TOPIC_LABELS[thread.topic]}
                              </span>
                              {thread.unreadCount > 0 && (
                                <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                                  {thread.unreadCount}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span className="truncate">
                              {thread.clientRef ? `${thread.clientRef} · ` : ""}
                              {thread.guestEmail}
                            </span>
                            {thread.lastMessageAt && (
                              <span className="tabular-nums shrink-0">
                                {new Date(thread.lastMessageAt).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                          {typingByGuest[thread.sessionId] ? (
                            <p className="text-[11px] font-medium text-emerald-400 truncate animate-pulse">
                              {`${typingByGuest[thread.sessionId].senderName} is typing…`}
                            </p>
                          ) : (
                            thread.lastMessage && (
                              <p className="text-[11px] text-slate-400 truncate">
                                {thread.lastSenderRole === "admin"
                                  ? "You: "
                                  : thread.lastSenderRole === "assistant"
                                    ? "AI: "
                                    : ""}
                                {thread.lastMessage}
                              </p>
                            )
                          )}
                        </button>
                      );
                    })}

                    {visibleClients.length > 0 && visibleGuests.length > 0 && (
                      <div className="bg-[#080D15]/90 px-3.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 border-b border-[#1E293B]">
                        Signed-In Clients ({visibleClients.length})
                      </div>
                    )}
                    {visibleClients.map((thread) => {
                      const selected = chatTarget?.kind === "client" && chatTarget.id === thread.userId;
                      return (
                        <button
                          key={`client-${thread.userId}`}
                          type="button"
                          data-testid={`admin-chat-thread-${thread.userId}`}
                          onClick={() => {
                            setChatTarget({ kind: "client", id: thread.userId });
                            setMobileShowChat(true);
                          }}
                          className={`w-full text-left px-3.5 py-3 transition-colors space-y-1 ${
                            selected ? "bg-emerald-500/10 border-l-2 border-l-emerald-500" : "hover:bg-[#080D15]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-white truncate">{thread.userName}</span>
                            <div className="flex items-center gap-1 shrink-0">
                              {thread.chatMode === "support" && (
                                <span className="rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                  Support
                                </span>
                              )}
                              {thread.unreadCount > 0 && (
                                <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                                  {thread.unreadCount}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span className="font-mono truncate">{thread.clientRef || `#${thread.userId}`}</span>
                            {thread.lastMessageAt && (
                              <span className="tabular-nums shrink-0">
                                {new Date(thread.lastMessageAt).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                          {typingByUser[thread.userId] ? (
                            <p className="text-[11px] font-medium text-emerald-400 truncate animate-pulse">
                              {typingByUser[thread.userId].senderRole === "assistant"
                                ? "Veritas Bot is typing…"
                                : `${typingByUser[thread.userId].senderName} is typing…`}
                            </p>
                          ) : (
                            thread.lastMessage && (
                              <p className="text-[11px] text-slate-400 truncate">
                                {thread.lastSenderRole === "admin"
                                  ? "You: "
                                  : thread.lastSenderRole === "assistant"
                                    ? "AI: "
                                    : ""}
                                {thread.lastMessage}
                              </p>
                            )
                          )}
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            </section>

            {/* Right Active Conversation */}
            <section
              className={`${mobileShowChat ? "flex" : "hidden lg:flex"} rounded-lg border border-[#1E293B] bg-[#0E1623] flex-col overflow-hidden h-[calc(100dvh-13rem)] min-h-[420px] max-h-[560px]`}
            >
              {!chatTarget ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-400">
                  <MessageSquare className="w-7 h-7 mb-2 text-slate-600" />
                  <p className="text-sm font-medium text-white">Select a conversation to reply</p>
                  <p className="text-xs mt-1">
                    Handle both signed-in client chats and pre-login visitors needing password reset, lockout, or KYC assistance.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 sm:px-4 py-3 border-b border-[#1E293B] bg-[#0B121D]">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setMobileShowChat(false)}
                          className="lg:hidden inline-flex items-center gap-1 rounded border border-[#1E293B] bg-[#080D15] px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 shrink-0"
                        >
                          ← Threads
                        </button>
                        <p className="text-sm font-semibold text-white truncate">
                          {isGuestSelected
                            ? activeGuest?.guestName || activeGuestThread?.guestName || `Guest #${chatTarget.id}`
                            : activeClient?.name || activeClientThread?.userName || `Client #${chatTarget.id}`}
                        </p>
                        {isGuestSelected ? (
                          <StatusLabel tone="amber">
                            Pre-Login · {GUEST_SUPPORT_TOPIC_LABELS[(activeGuest?.topic ?? activeGuestThread?.topic ?? "general")]}
                          </StatusLabel>
                        ) : (
                          <StatusLabel
                            tone={(chatDetailQuery.data?.chatMode ?? activeClientThread?.chatMode) === "support" ? "amber" : "neutral"}
                          >
                            {(chatDetailQuery.data?.chatMode ?? activeClientThread?.chatMode) === "support"
                              ? "Connected to Support"
                              : "Veritas Bot Active"}
                          </StatusLabel>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 font-mono break-all sm:break-normal">
                        {isGuestSelected
                          ? `${activeGuest?.clientRef || activeGuestThread?.clientRef || "No Client Ref"} · ${activeGuest?.guestEmail || activeGuestThread?.guestEmail || ""}`
                          : `${activeClient?.clientRef || activeClientThread?.clientRef || `#${chatTarget.id}`} · ${activeClient?.email || activeClientThread?.userEmail || ""}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <span className="text-[11px] text-slate-400">
                        {isGuestSelected ? "Auto-deletes after 3 days" : "Auto-deletes on session expiry"}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (isGuestSelected) {
                            void queryClient.refetchQueries({ queryKey: ["/api/admin/guest-chat", chatTarget.id, "messages"] });
                          } else {
                            void queryClient.refetchQueries({ queryKey: ["/api/admin/chat", chatTarget.id, "messages"] });
                          }
                          void queryClient.refetchQueries({ queryKey: ["/api/admin/chat/threads"] });
                        }}
                        className="h-7 px-2.5 border-[#1E293B] text-slate-300 text-[11px]"
                      >
                        <RefreshCw className={`w-3 h-3 mr-1 ${threadsQuery.isFetching ? "animate-spin" : ""}`} /> Refresh
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={(!isGuestSelected && activeMessages.length === 0) || isDeletingChat}
                        onClick={() => setConfirmDeleteChat((v) => !v)}
                        data-testid="button-delete-chat-conversation"
                        className="h-7 px-2.5 border-rose-500/40 bg-rose-950/20 text-rose-300 hover:bg-rose-900/30 hover:text-rose-200 text-[11px]"
                      >
                        <Trash2 className="w-3 h-3 mr-1" /> Delete Conversation
                      </Button>
                    </div>
                  </div>
                  {confirmDeleteChat && (
                    <div
                      data-testid="confirm-delete-chat-banner"
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-rose-900/50 bg-rose-950/35 text-xs"
                    >
                      <span className="text-rose-200">
                        {isGuestSelected
                          ? "Permanently close and delete this pre-login guest support conversation?"
                          : "Permanently delete all messages in this conversation for both support and client?"}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isDeletingChat}
                          onClick={() => setConfirmDeleteChat(false)}
                          className="h-7 px-2.5 border-[#1E293B] text-slate-200 text-[11px]"
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isDeletingChat}
                          onClick={() => {
                            if (isGuestSelected) {
                              deleteGuestConversationMutation.mutate(chatTarget.id);
                            } else {
                              deleteConversationMutation.mutate(chatTarget.id);
                            }
                          }}
                          data-testid="confirm-delete-chat-conversation"
                          className="h-7 px-2.5 bg-rose-600 hover:bg-rose-500 text-white text-[11px]"
                        >
                          {isDeletingChat ? "Deleting…" : "Confirm Delete"}
                        </Button>
                      </div>
                    </div>
                  )}

                  <div
                    ref={chatScrollRef}
                    className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#080D15]"
                  >
                    {detailLoading ? (
                      <p className="py-10 text-center text-slate-400">Loading conversation…</p>
                    ) : activeMessages.length === 0 && !activeRemoteTyping && !isSendingReply ? (
                      <div className="py-12 text-center text-slate-400 space-y-1">
                        <p className="text-slate-200 font-medium">No messages in this thread yet</p>
                        <p>Send a message below to initiate a live support conversation.</p>
                      </div>
                    ) : (
                      <>
                        {activeMessages.map((msg) => {
                          const isAdmin = msg.senderRole === "admin";
                          const isAssistant = msg.senderRole === "assistant";
                          const readByRecipient =
                            "readByClientAt" in msg ? msg.readByClientAt : msg.readByGuestAt;
                          return (
                            <div
                              key={msg.id}
                              data-testid={isGuestSelected ? `admin-guest-chat-msg-${msg.id}` : `admin-chat-msg-${msg.id}`}
                              className={`flex flex-col ${isAdmin ? "items-end" : "items-start"}`}
                            >
                              <div
                                className={`max-w-[82%] rounded-lg px-3.5 py-2.5 border ${
                                  isAdmin
                                    ? "bg-emerald-700/90 border-emerald-600 text-white"
                                    : isAssistant
                                      ? "bg-sky-950/30 border-sky-800/50 text-slate-100"
                                      : "bg-[#0E1623] border-[#1E293B] text-slate-100"
                                }`}
                              >
                                <div
                                  className={`flex items-center justify-between gap-3 text-[10px] mb-1 ${
                                    isAdmin ? "text-emerald-100/80" : isAssistant ? "text-sky-300" : "text-slate-400"
                                  }`}
                                >
                                  <span className="font-semibold flex items-center gap-1.5">
                                    <span>{msg.senderName}</span>
                                    {isAssistant && (
                                      <span className="rounded bg-sky-500/20 px-1 py-0.5 text-[9px] uppercase tracking-wider text-sky-200">
                                        AI Context
                                      </span>
                                    )}
                                  </span>
                                  <span className="tabular-nums">
                                    {new Date(msg.createdAt).toLocaleString([], {
                                      month: "short",
                                      day: "numeric",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })}
                                  </span>
                                </div>
                                <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.body}</p>
                                {isAdmin && (
                                  <div className="mt-1 flex justify-end text-[10px] text-emerald-100/75">
                                    {readByRecipient ? (
                                      <span className="inline-flex items-center gap-0.5">
                                        <CheckCheck className="h-3 w-3" /> {isGuestSelected ? "Read by visitor" : "Read by client"}
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-0.5">
                                        <Check className="h-3 w-3" /> Delivered
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {activeRemoteTyping && (
                          <div
                            data-testid="admin-chat-typing-indicator"
                            role="status"
                            aria-live="polite"
                            className="flex flex-col items-start"
                          >
                            <div
                              className={`inline-flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                                activeRemoteTyping.senderRole === "assistant"
                                  ? "bg-sky-950/35 border-sky-800/60 text-sky-200"
                                  : "bg-[#0E1623] border-[#1E293B] text-slate-200"
                              }`}
                            >
                              {activeRemoteTyping.senderRole === "assistant" && (
                                <Sparkles className="w-3.5 h-3.5 text-sky-300 shrink-0 animate-pulse" aria-hidden="true" />
                              )}
                              <span className="font-medium">
                                {activeRemoteTyping.senderRole === "assistant"
                                  ? "Veritas Bot is typing…"
                                  : `${activeRemoteTyping.senderName} is typing…`}
                              </span>
                              <span className="inline-flex items-center gap-1" aria-hidden="true">
                                <span className="h-1.5 w-1.5 rounded-full bg-current opacity-75 animate-bounce [animation-delay:-0.3s]" />
                                <span className="h-1.5 w-1.5 rounded-full bg-current opacity-75 animate-bounce [animation-delay:-0.15s]" />
                                <span className="h-1.5 w-1.5 rounded-full bg-current opacity-75 animate-bounce" />
                              </span>
                            </div>
                          </div>
                        )}

                        {isSendingReply && (
                          <div
                            data-testid="admin-chat-sending-indicator"
                            role="status"
                            aria-live="polite"
                            className="flex flex-col items-end"
                          >
                            <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-600/60 bg-emerald-950/40 px-3 py-2 text-[11px] text-emerald-200">
                              <span>Sending reply…</span>
                              <span className="inline-flex items-center gap-1" aria-hidden="true">
                                <span className="h-1 w-1 rounded-full bg-current animate-bounce [animation-delay:-0.3s]" />
                                <span className="h-1 w-1 rounded-full bg-current animate-bounce [animation-delay:-0.15s]" />
                                <span className="h-1 w-1 rounded-full bg-current animate-bounce" />
                              </span>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const text = chatDraft.trim();
                      if (!text || isSendingReply || !chatTarget) return;
                      stopAdminTyping(chatTarget);
                      if (isGuestSelected) {
                        sendGuestReplyMutation.mutate({ sessionId: chatTarget.id, message: text });
                      } else {
                        sendChatReplyMutation.mutate({ userId: chatTarget.id, message: text });
                      }
                    }}
                    className="p-3 border-t border-[#1E293B] bg-[#0B121D] flex items-end gap-2"
                  >
                    <Textarea
                      value={chatDraft}
                      onChange={(e) => {
                        const val = e.target.value;
                        setChatDraft(val);
                        if (typeof window === "undefined" || !chatTarget) return;
                        if (val.trim().length > 0) {
                          if (
                            !adminTypingSentRef.current.active ||
                            adminTypingSentRef.current.id !== chatTarget.id ||
                            adminTypingSentRef.current.kind !== chatTarget.kind
                          ) {
                            adminTypingSentRef.current = { kind: chatTarget.kind, id: chatTarget.id, active: true };
                            if (chatTarget.kind === "guest") {
                              sendAdminGuestTyping(chatTarget.id, true);
                            } else {
                              sendAdminTyping(chatTarget.id, true);
                            }
                          }
                          if (adminTypingTimerRef.current !== null) {
                            window.clearTimeout(adminTypingTimerRef.current);
                          }
                          adminTypingTimerRef.current = window.setTimeout(() => {
                            adminTypingTimerRef.current = null;
                            if (adminTypingSentRef.current.active) {
                              const prev = adminTypingSentRef.current;
                              adminTypingSentRef.current = { kind: "client", id: 0, active: false };
                              if (prev.id > 0) {
                                if (prev.kind === "guest") sendAdminGuestTyping(prev.id, false);
                                else sendAdminTyping(prev.id, false);
                              }
                            }
                          }, 2_500);
                        } else {
                          stopAdminTyping(chatTarget);
                        }
                      }}
                      onBlur={() => stopAdminTyping(chatTarget)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          const text = chatDraft.trim();
                          if (text && !isSendingReply && chatTarget) {
                            stopAdminTyping(chatTarget);
                            if (isGuestSelected) {
                              sendGuestReplyMutation.mutate({ sessionId: chatTarget.id, message: text });
                            } else {
                              sendChatReplyMutation.mutate({ userId: chatTarget.id, message: text });
                            }
                          }
                        }
                      }}
                      rows={2}
                      maxLength={4000}
                      placeholder={
                        isGuestSelected
                          ? "Reply to pre-login support visitor…"
                          : "Write a direct reply to this client…"
                      }
                      data-testid="admin-chat-input"
                      className="min-h-[54px] flex-1 resize-none bg-[#080D15] border-[#1E293B] text-white text-xs"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={!chatDraft.trim() || isSendingReply}
                      data-testid="admin-chat-send"
                      className="h-10 px-4 bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0 gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {isSendingReply ? "Sending…" : "Send"}
                    </Button>
                  </form>
                </>
              )}
            </section>
          </div>
        );
      })()}

      {/* SUBTAB 1: COMPOSE & SEND */}
      {subTab === "compose" && (
        <div className="grid gap-4 sm:gap-5 lg:grid-cols-[1.2fr_0.8fr]">
          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-5 space-y-4 text-xs">
            <h3 className="text-sm font-semibold text-white">Send Client Phone / Email / Portal Notification</h3>

            {/* Quick Transfer Alert Presets */}
            <div className="rounded-md border border-[#1E293B] bg-[#080D15] p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-sky-300">
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  Quick Transfer Alerts
                </span>
                <span className="text-[11px] text-slate-400">
                  One-click client alerts matching automatic transfer notices
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TRANSFER_ALERT_PRESETS.map((preset) => {
                  const active = templateKey === preset.key;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      data-testid={`button-preset-${preset.key}`}
                      onClick={() => applyTransferPreset(preset.key)}
                      className={`rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                        active
                          ? "border-sky-500 bg-sky-500/15 text-sky-200"
                          : "border-[#1E293B] bg-[#0E1623] text-slate-300 hover:text-white hover:border-slate-600"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {isTransferPresetSelected && (
                <div className="grid gap-2 pt-1 sm:grid-cols-3" data-testid="transfer-alert-quick-fields">
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400 block">Amount</label>
                    <Input
                      value={transferAmount}
                      onChange={(e) => updateTransferDetail("amount", e.target.value)}
                      data-testid="input-transfer-alert-amount"
                      placeholder="CAD $5,000.00"
                      className="h-8 bg-[#0E1623] border-[#1E293B] text-white text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400 block">Destination Account</label>
                    <Input
                      value={transferAccountName}
                      onChange={(e) => updateTransferDetail("accountName", e.target.value)}
                      data-testid="input-transfer-alert-account"
                      placeholder="Brokerage Account"
                      className="h-8 bg-[#0E1623] border-[#1E293B] text-white text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400 block">Reference</label>
                    <Input
                      value={transferReference}
                      onChange={(e) => updateTransferDetail("reference", e.target.value)}
                      data-testid="input-transfer-alert-reference"
                      placeholder="TXN-1001"
                      className="h-8 bg-[#0E1623] border-[#1E293B] text-white text-xs font-mono"
                    />
                  </div>
                </div>
              )}
            </div>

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
                placeholder="Supports {{clientName}} placeholder"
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
                placeholder="Write your advisory, security, or transfer notification message… Supports {{clientName}}."
                className="bg-[#080D15] border-[#1E293B] text-white"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
              <Button
                size="sm"
                disabled={
                  sendMutation.isPending ||
                  sendTransferPairMutation.isPending ||
                  channels.length === 0 ||
                  !subject.trim() ||
                  !body.trim()
                }
                onClick={() => sendMutation.mutate()}
                data-testid="button-dispatch-notification"
                className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
              >
                <Send className="w-3.5 h-3.5 mr-1.5" />
                {sendMutation.isPending ? "Dispatching…" : "Dispatch Notification"}
              </Button>

              {(templateKey === "transfer_incoming_pending" || templateKey === "transfer_pending_review") && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={sendMutation.isPending || sendTransferPairMutation.isPending || channels.length === 0}
                  onClick={() => sendTransferPairMutation.mutate()}
                  data-testid="button-dispatch-transfer-pair"
                  className="w-full sm:w-auto border-sky-600/60 bg-sky-950/30 hover:bg-sky-900/40 text-sky-200 text-xs"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 mr-1.5" />
                  {sendTransferPairMutation.isPending ? "Sending Both…" : "Send Incoming + Pending Pair"}
                </Button>
              )}
            </div>
          </section>

          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-5 space-y-3 text-xs h-fit">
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
                        <div key={ch} className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="uppercase font-mono text-slate-300">{ch}</span>
                          <div className="flex items-center gap-2 text-right min-w-0">
                            <span className="text-slate-400 truncate max-w-[140px] sm:max-w-[180px]">{res?.detail || res?.target}</span>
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
          <div className="px-3.5 sm:px-5 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">Notification Delivery Audit Trail</h3>
            <Button size="sm" variant="outline" onClick={() => void logsQuery.refetch()} className="h-7 text-xs border-[#1E293B] text-slate-300">
              <RefreshCw className={`w-3 h-3 mr-1 ${logsQuery.isFetching ? "animate-spin" : ""}`} /> Refresh
            </Button>
          </div>
          <div className="divide-y divide-[#1E293B] text-xs">
            {(logsQuery.data ?? []).length === 0 ? (
              <p className="p-8 text-center text-slate-500">No notifications dispatched yet.</p>
            ) : (
              (logsQuery.data ?? []).map((log) => (
                <div key={log.id} className="p-3.5 sm:p-4 space-y-2">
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
                  <p className="text-slate-300 break-words">
                    To: <span className="font-medium text-white">{log.userName || `User #${log.userId}`}</span>{" "}
                    <span className="font-mono text-slate-400 break-all sm:break-normal">({log.userEmail})</span> · Sent by{" "}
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
        <div className="grid gap-3.5 sm:gap-4 lg:grid-cols-2">
          {(templatesQuery.data ?? []).map((tpl) => {
            const isEditing = editingTpl?.key === tpl.key;
            const current = isEditing ? editingTpl : tpl;
            return (
              <section key={tpl.key} className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-4 space-y-3 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-sm font-semibold text-white">{tpl.name}</h4>
                    <p className="font-mono text-[11px] text-slate-400 break-all sm:break-normal">
                      key: {tpl.key} · {tpl.category}
                    </p>
                  </div>
                  {!isEditing ? (
                    <Button size="sm" variant="outline" onClick={() => setEditingTpl(tpl)} className="h-7 text-xs border-[#1E293B] text-slate-200 self-start sm:self-auto shrink-0">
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
        <div className="grid gap-4 sm:gap-5 lg:grid-cols-2 text-xs">
          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-5 space-y-4">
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

          <section className="rounded-lg border border-[#1E293B] bg-[#0E1623] p-3.5 sm:p-5 space-y-4 h-fit">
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
                <div key={item.label} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-slate-300 break-all sm:break-normal">{item.label}</span>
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

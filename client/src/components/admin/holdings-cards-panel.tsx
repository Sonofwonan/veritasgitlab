import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CardKind, CardNetwork, CardStatus, ClientCardRecord } from "@shared/client-controls";
import { formatBalance } from "@shared/balance-currency";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { adminFetch } from "./admin-status";
import {
  AdminBulkBar,
  AdminBulkConfirmDialog,
  invalidateAllAdminQueries,
  notifyAdminDeleteSuccess,
} from "./admin-bulk-undo";
import { CreditCard, Lock, PencilLine, Plus, Trash2, TrendingUp } from "lucide-react";
import { validateCardExpiry, validateLast4Digits, validatePositiveAmount } from "@shared/banking-validation";
import {
  AdminHoldingFixedTermDialog,
  HoldingFixedTermBadge,
  type HoldingFixedTermTarget,
} from "./holding-fixed-term-dialog";

type AdminHolding = {
  id: number;
  accountId: number;
  symbol: string;
  shares: string;
  purchasePrice: string;
  currentPrice: string;
  accountLabel: string;
  userId: number;
  userName: string;
  userEmail: string;
  userClientRef: string | null;
  fixedTermProductId?: number | null;
  fixedTermLabel?: string | null;
  fixedTermMonths?: number | null;
  fixedTermApy?: string | null;
  fixedTermStartDate?: string | null;
  fixedTermMaturityDate?: string | null;
  fixedTermLocked?: boolean;
  fixedTermAdminNotes?: string | null;
};

export function HoldingsAndCardsPanel({
  adminKey,
  allUsers,
  onOpenClient,
}: {
  adminKey: string;
  allUsers: any[];
  onOpenClient: (userId: number) => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<"cards" | "holdings">("cards");
  const [issueDialogOpen, setIssueDialogOpen] = useState(false);

  const [cardUserId, setCardUserId] = useState<string>("");
  const [cardKind, setCardKind] = useState<CardKind>("virtual");
  const [cardLabel, setCardLabel] = useState("");
  const [cardNetwork, setCardNetwork] = useState<CardNetwork>("Visa");
  const [cardDailyLimit, setCardDailyLimit] = useState("15000");

  const [editingCard, setEditingCard] = useState<ClientCardRecord | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editKind, setEditKind] = useState<CardKind>("virtual");
  const [editNetwork, setEditNetwork] = useState<CardNetwork>("Visa");
  const [editStatus, setEditStatus] = useState<CardStatus>("active");
  const [editLast4, setEditLast4] = useState("");
  const [editExpiry, setEditExpiry] = useState("");
  const [editLimit, setEditLimit] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editShippingStatus, setEditShippingStatus] = useState<"ordered" | "manufacturing" | "shipped" | "delivered">("ordered");
  const [editShippingCarrier, setEditShippingCarrier] = useState("");
  const [editTrackingNumber, setEditTrackingNumber] = useState("");
  const [editEstimatedDelivery, setEditEstimatedDelivery] = useState("");
  const [chargeMerchant, setChargeMerchant] = useState("");
  const [chargeCategory, setChargeCategory] = useState("Retail & Dining");
  const [chargeAmount, setChargeAmount] = useState("125.00");
  const [editingHoldingTerm, setEditingHoldingTerm] = useState<HoldingFixedTermTarget | null>(null);

  const openEditCard = (card: ClientCardRecord) => {
    setEditingCard(card);
    setEditLabel(card.label || "");
    setEditKind(card.cardKind);
    setEditNetwork(card.network);
    setEditStatus(card.status);
    setEditLast4(card.last4 || "");
    setEditExpiry(card.expiry || "");
    setEditLimit(String(Number(card.dailyLimit || 10000)));
    setEditNotes(card.adminNotes || "");
    setEditShippingStatus((card.shippingStatus as any) || "ordered");
    setEditShippingCarrier(card.shippingCarrier || "");
    setEditTrackingNumber(card.shippingTrackingNumber || "");
    setEditEstimatedDelivery(card.estimatedDelivery || "");
    setChargeMerchant("");
    setChargeCategory("Retail & Dining");
    setChargeAmount("125.00");
  };

  const cardsQuery = useQuery<ClientCardRecord[]>({
    queryKey: ["/api/admin/cards"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/cards", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const holdingsQuery = useQuery<AdminHolding[]>({
    queryKey: ["/api/admin/investments"],
    queryFn: async () => {
      const res = await adminFetch("/api/admin/investments", adminKey);
      if (!res.ok) return [];
      return res.json();
    },
  });

  const issueCardMutation = useMutation({
    mutationFn: async () => {
      const uid = Number(cardUserId);
      const res = await adminFetch(`/api/admin/users/${uid}/cards`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          cardKind,
          label: cardLabel.trim(),
          network: cardNetwork,
          dailyLimit: Number(cardDailyLimit || 10000),
          status: "active",
          fraudProtection: true,
          onlinePayments: true,
          internationalSpend: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to issue card");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/cards"] });
      setIssueDialogOpen(false);
      setCardLabel("");
      toast({ title: "Card issued", description: "Card is now visible in the client portal." });
    },
    onError: (err: any) => {
      toast({ title: "Issuance failed", description: err.message, variant: "destructive" });
    },
  });

  const updateCardMutation = useMutation({
    mutationFn: async ({ id, patch }: { id: number; patch: Record<string, any> }) => {
      const res = await adminFetch(`/api/admin/cards/${id}`, adminKey, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update card");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/cards"] });
    },
    onError: (err: any) => {
      toast({ title: "Update failed", description: err.message, variant: "destructive" });
    },
  });

  const updateShippingMutation = useMutation({
    mutationFn: async (cardId: number) => {
      const res = await adminFetch(`/api/admin/cards/${cardId}/shipping`, adminKey, {
        method: "PATCH",
        body: JSON.stringify({
          shippingStatus: editShippingStatus,
          shippingCarrier: editShippingCarrier.trim() || null,
          shippingTrackingNumber: editTrackingNumber.trim() || null,
          estimatedDelivery: editEstimatedDelivery.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to update card shipping");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/cards"] });
      toast({ title: "Card shipping tracker updated" });
    },
    onError: (err: any) => toast({ title: "Shipping update failed", description: err.message, variant: "destructive" }),
  });

  const simulateChargeMutation = useMutation({
    mutationFn: async (cardId: number) => {
      const res = await adminFetch(`/api/admin/cards/${cardId}/charge`, adminKey, {
        method: "POST",
        body: JSON.stringify({
          merchant: chargeMerchant.trim(),
          category: chargeCategory.trim() || "Retail & Dining",
          amount: Number(chargeAmount),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Card charge failed");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/cards"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/users"] });
      setChargeMerchant("");
      toast({ title: "Card charge posted", description: "Linked account debited and card activity recorded." });
    },
    onError: (err: any) => toast({ title: "Card charge failed", description: err.message, variant: "destructive" }),
  });

  const deleteCardMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/cards/${id}`, adminKey, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to revoke card");
      return data;
    },
    onSuccess: (data, id) => {
      setSelectedCardIds((prev) => prev.filter((x) => x !== id));
      invalidateAllAdminQueries(qc);
      notifyAdminDeleteSuccess({
        toast,
        title: "Card revoked",
        description: "Wealth card removed and saved to Restore Archive.",
        adminKey,
        undoId: data?.undoId,
        qc,
      });
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const deleteHoldingMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await adminFetch(`/api/admin/investments/${id}`, adminKey, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to remove holding");
      return data;
    },
    onSuccess: (data, id) => {
      setSelectedHoldingIds((prev) => prev.filter((x) => x !== id));
      invalidateAllAdminQueries(qc);
      notifyAdminDeleteSuccess({
        toast,
        title: "Holding removed",
        description: "Investment position removed and saved to Restore Archive.",
        adminKey,
        undoId: data?.undoId,
        qc,
      });
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const [selectedCardIds, setSelectedCardIds] = useState<number[]>([]);
  const [selectedHoldingIds, setSelectedHoldingIds] = useState<number[]>([]);
  const [bulkKind, setBulkKind] = useState<"card" | "investment" | null>(null);

  const cards = cardsQuery.data ?? [];
  const holdings = holdingsQuery.data ?? [];

  useEffect(() => {
    const validCardIds = new Set(cards.map((c) => c.id));
    setSelectedCardIds((prev) => prev.filter((id) => validCardIds.has(id)));
  }, [cards]);

  useEffect(() => {
    const validHoldingIds = new Set(holdings.map((h) => h.id));
    setSelectedHoldingIds((prev) => prev.filter((id) => validHoldingIds.has(id)));
  }, [holdings]);

  const bulkDeleteMutation = useMutation({
    mutationFn: async ({ kind, ids }: { kind: "card" | "investment"; ids: number[] }) => {
      const res = await adminFetch("/api/admin/bulk-delete", adminKey, {
        method: "POST",
        body: JSON.stringify({ kind, ids }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Bulk delete failed");
      return data;
    },
    onSuccess: (data, vars) => {
      setBulkKind(null);
      if (vars.kind === "card") setSelectedCardIds([]);
      else setSelectedHoldingIds([]);
      invalidateAllAdminQueries(qc);
      notifyAdminDeleteSuccess({
        toast,
        title: vars.kind === "card" ? "Wealth cards revoked" : "Holdings removed",
        description: `Removed ${data?.deletedCount ?? vars.ids.length} record(s).`,
        adminKey,
        batchId: data?.batchId,
        qc,
      });
    },
    onError: (err: any) => toast({ title: "Bulk delete failed", description: err.message, variant: "destructive" }),
  });

  const allCardsSelected = cards.length > 0 && cards.every((c) => selectedCardIds.includes(c.id));
  const allHoldingsSelected = holdings.length > 0 && holdings.every((h) => selectedHoldingIds.includes(h.id));

  return (
    <div className="space-y-5" data-testid="admin-holdings-cards-panel">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0E1623] px-3.5 sm:px-5 py-3.5 sm:py-4">
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5 sm:pb-0 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setSubTab("cards")}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              subTab === "cards"
                ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                : "text-slate-400 hover:text-white border border-transparent"
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            Wealth Cards ({cards.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("holdings")}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              subTab === "holdings"
                ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                : "text-slate-400 hover:text-white border border-transparent"
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            Investment Holdings ({holdings.length})
          </button>
        </div>

        {subTab === "cards" && (
          <Button
            size="sm"
            onClick={() => {
              if (!cardUserId && allUsers.length > 0) setCardUserId(String(allUsers[0].id));
              setIssueDialogOpen(true);
            }}
            className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Issue Card to Client
          </Button>
        )}
      </div>

      {subTab === "cards" ? (
        <div className="space-y-3">
          <AdminBulkBar
            totalCount={cards.length}
            selectedCount={selectedCardIds.length}
            allSelected={allCardsSelected}
            onToggleAll={() => setSelectedCardIds(allCardsSelected ? [] : cards.map((c) => c.id))}
            onClear={() => setSelectedCardIds([])}
            onDeleteSelected={() => setBulkKind("card")}
            isDeleting={bulkDeleteMutation.isPending}
            label="wealth card(s)"
            testIdPrefix="cards"
          />
          <div className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            {/* Mobile Wealth Cards Stack */}
            <div className="md:hidden divide-y divide-slate-800/70 text-xs">
              {cards.length === 0 ? (
                <p className="py-10 px-4 text-center text-slate-500">
                  No wealth cards issued yet. Use "Issue Card to Client" or open a client profile.
                </p>
              ) : (
                cards.map((c) => (
                  <div key={`m-card-${c.id}`} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Checkbox
                          checked={selectedCardIds.includes(c.id)}
                          onCheckedChange={(checked) =>
                            setSelectedCardIds((prev) =>
                              checked === true ? Array.from(new Set([...prev, c.id])) : prev.filter((x) => x !== c.id),
                            )
                          }
                          aria-label={`Select card ${c.label} mobile`}
                          className="mt-0.5"
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-white">
                            {c.label} <span className="font-mono text-slate-400">••{c.last4}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenClient(c.userId)}
                            className="text-[11px] text-emerald-400 hover:underline mt-0.5 text-left"
                          >
                            {c.userName || `Client #${c.userId}`}
                          </button>
                          <div className="text-[11px] text-slate-400 capitalize mt-0.5">
                            {c.cardKind.replace("_", " ")} · {c.network} · Exp {c.expiry}
                          </div>
                        </div>
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-white shrink-0">
                        ${Number(c.dailyLimit || 0).toLocaleString()}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <select
                        value={c.status}
                        onChange={(e) =>
                          updateCardMutation.mutate({ id: c.id, patch: { status: e.target.value as CardStatus } })
                        }
                        className="h-8 rounded border border-slate-700 bg-slate-900 px-2.5 text-xs text-white"
                      >
                        <option value="active">Active</option>
                        <option value="locked">Locked</option>
                        <option value="frozen">Frozen</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 px-2.5 text-xs border-slate-700 text-emerald-400"
                          onClick={() => openEditCard(c)}
                        >
                          <PencilLine className="w-3.5 h-3.5 mr-1" /> Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 px-2.5 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-950/30"
                          onClick={() => deleteCardMutation.mutate(c.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 pt-1 border-t border-slate-800/60">
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                        <Switch
                          checked={c.fraudProtection}
                          onCheckedChange={(v) =>
                            updateCardMutation.mutate({ id: c.id, patch: { fraudProtection: v } })
                          }
                        />
                        Fraud
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                        <Switch
                          checked={c.onlinePayments}
                          onCheckedChange={(v) =>
                            updateCardMutation.mutate({ id: c.id, patch: { onlinePayments: v } })
                          }
                        />
                        Web
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                        <Switch
                          checked={c.internationalSpend}
                          onCheckedChange={(v) =>
                            updateCardMutation.mutate({ id: c.id, patch: { internationalSpend: v } })
                          }
                        />
                        Intl
                      </label>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900/70 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3 pl-4 pr-2 w-9">
                      <Checkbox
                        checked={allCardsSelected}
                        onCheckedChange={() => setSelectedCardIds(allCardsSelected ? [] : cards.map((c) => c.id))}
                        aria-label="Select all wealth cards"
                      />
                    </th>
                    <th className="py-3 px-4 font-medium">Card &amp; Client</th>
                    <th className="py-3 px-4 font-medium">Type / Network</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium">Daily Limit</th>
                    <th className="py-3 px-4 font-medium">Controls (Fraud / Online / Intl)</th>
                    <th className="py-3 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {cards.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-500">
                        No wealth cards issued yet. Use "Issue Card to Client" or open a client profile.
                      </td>
                    </tr>
                  ) : (
                    cards.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-900/30">
                        <td className="py-3 pl-4 pr-2">
                          <Checkbox
                            checked={selectedCardIds.includes(c.id)}
                            onCheckedChange={(checked) =>
                              setSelectedCardIds((prev) =>
                                checked === true ? Array.from(new Set([...prev, c.id])) : prev.filter((x) => x !== c.id),
                              )
                            }
                            aria-label={`Select card ${c.label}`}
                            data-testid={`checkbox-card-${c.id}`}
                          />
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-white">
                            {c.label} <span className="font-mono text-slate-400">••{c.last4}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenClient(c.userId)}
                            className="text-[11px] text-emerald-400 hover:underline mt-0.5"
                          >
                            {c.userName || `Client #${c.userId}`}
                          </button>
                        </td>
                      <td className="py-3 px-4 text-slate-300 capitalize">
                        {c.cardKind.replace("_", " ")} · {c.network}
                        <div className="font-mono text-[11px] text-slate-500">Exp {c.expiry}</div>
                      </td>
                      <td className="py-3 px-4">
                        <select
                          value={c.status}
                          onChange={(e) =>
                            updateCardMutation.mutate({ id: c.id, patch: { status: e.target.value as CardStatus } })
                          }
                          className="h-7 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-white"
                        >
                          <option value="active">Active</option>
                          <option value="locked">Locked</option>
                          <option value="frozen">Frozen</option>
                          <option value="cancelled">Cancelled</option>
                        </select>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-white">
                        ${Number(c.dailyLimit || 0).toLocaleString()}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <label className="flex items-center gap-1 text-[11px] text-slate-400">
                            <Switch
                              checked={c.fraudProtection}
                              onCheckedChange={(v) =>
                                updateCardMutation.mutate({ id: c.id, patch: { fraudProtection: v } })
                              }
                            />
                            Fraud
                          </label>
                          <label className="flex items-center gap-1 text-[11px] text-slate-400">
                            <Switch
                              checked={c.onlinePayments}
                              onCheckedChange={(v) =>
                                updateCardMutation.mutate({ id: c.id, patch: { onlinePayments: v } })
                              }
                            />
                            Web
                          </label>
                          <label className="flex items-center gap-1 text-[11px] text-slate-400">
                            <Switch
                              checked={c.internationalSpend}
                              onCheckedChange={(v) =>
                                updateCardMutation.mutate({ id: c.id, patch: { internationalSpend: v } })
                              }
                            />
                            Intl
                          </label>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-emerald-400 hover:text-emerald-300"
                            onClick={() => openEditCard(c)}
                            aria-label={`Edit card ${c.label}`}
                            data-testid={`button-edit-card-${c.id}`}
                          >
                            <PencilLine className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-950/30"
                            onClick={() => deleteCardMutation.mutate(c.id)}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      ) : (
        <div className="space-y-3">
          <AdminBulkBar
            totalCount={holdings.length}
            selectedCount={selectedHoldingIds.length}
            allSelected={allHoldingsSelected}
            onToggleAll={() => setSelectedHoldingIds(allHoldingsSelected ? [] : holdings.map((h) => h.id))}
            onClear={() => setSelectedHoldingIds([])}
            onDeleteSelected={() => setBulkKind("investment")}
            isDeleting={bulkDeleteMutation.isPending}
            label="holding(s)"
            testIdPrefix="holdings"
          />
          <div className="rounded-lg border border-slate-800 bg-[#0E1623] overflow-hidden">
            {/* Mobile Holdings Stack */}
            <div className="md:hidden divide-y divide-slate-800/70 text-xs">
              {holdings.length === 0 ? (
                <p className="py-10 px-4 text-center text-slate-500">
                  No investment holdings recorded across client accounts. Open any client profile to add positions.
                </p>
              ) : (
                holdings.map((h) => {
                  const value = Number(h.shares) * Number(h.currentPrice || h.purchasePrice);
                  return (
                    <div key={`m-holding-${h.id}`} className="p-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <Checkbox
                            checked={selectedHoldingIds.includes(h.id)}
                            onCheckedChange={(checked) =>
                              setSelectedHoldingIds((prev) =>
                                checked === true ? Array.from(new Set([...prev, h.id])) : prev.filter((x) => x !== h.id),
                              )
                            }
                            aria-label={`Select holding ${h.symbol} mobile`}
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <div className="font-mono font-semibold text-white">{h.symbol}</div>
                            <button
                              type="button"
                              onClick={() => onOpenClient(h.userId)}
                              className="font-medium text-emerald-400 hover:underline text-left"
                            >
                              {h.userName}
                            </button>
                            <div className="text-[11px] text-slate-400">{h.accountLabel}</div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-mono tabular-nums font-semibold text-emerald-300">
                            {formatBalance(value, "CAD")}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400">
                            {Number(h.shares).toFixed(4)} sh
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/60 text-[11px] text-slate-400">
                        <div className="space-y-1">
                          <div className="font-mono tabular-nums">
                            Cost {formatBalance(h.purchasePrice, "CAD")} · Mkt {formatBalance(h.currentPrice, "CAD")}
                          </div>
                          <div>
                            <HoldingFixedTermBadge holding={h} />
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 border-slate-700 text-slate-200 hover:bg-slate-800 text-[11px]"
                            onClick={() => setEditingHoldingTerm(h)}
                          >
                            <Lock className="w-3 h-3 mr-1" /> Term
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-950/30"
                            onClick={() => deleteHoldingMutation.mutate(h.id)}
                          >
                            <Trash2 className="w-3.5 h-3.5 mr-1" /> Remove
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900/70 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3 pl-4 pr-2 w-9">
                      <Checkbox
                        checked={allHoldingsSelected}
                        onCheckedChange={() => setSelectedHoldingIds(allHoldingsSelected ? [] : holdings.map((h) => h.id))}
                        aria-label="Select all investment holdings"
                      />
                    </th>
                    <th className="py-3 px-4 font-medium">Symbol</th>
                    <th className="py-3 px-4 font-medium">Client &amp; Account</th>
                    <th className="py-3 px-4 font-medium text-right">Shares</th>
                    <th className="py-3 px-4 font-medium text-right">Cost Basis</th>
                    <th className="py-3 px-4 font-medium text-right">Stored Price</th>
                    <th className="py-3 px-4 font-medium text-right">Position Value</th>
                    <th className="py-3 px-4 font-medium">Fixed Term</th>
                    <th className="py-3 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {holdings.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-500">
                        No investment holdings recorded across client accounts. Open any client profile to add positions.
                      </td>
                    </tr>
                  ) : (
                    holdings.map((h) => {
                      const value = Number(h.shares) * Number(h.currentPrice || h.purchasePrice);
                      return (
                        <tr key={h.id} className="hover:bg-slate-900/30">
                          <td className="py-3 pl-4 pr-2">
                            <Checkbox
                              checked={selectedHoldingIds.includes(h.id)}
                              onCheckedChange={(checked) =>
                                setSelectedHoldingIds((prev) =>
                                  checked === true ? Array.from(new Set([...prev, h.id])) : prev.filter((x) => x !== h.id),
                                )
                              }
                              aria-label={`Select holding ${h.symbol}`}
                              data-testid={`checkbox-holding-${h.id}`}
                            />
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-white">{h.symbol}</td>
                          <td className="py-3 px-4">
                            <button
                              type="button"
                              onClick={() => onOpenClient(h.userId)}
                              className="font-medium text-emerald-400 hover:underline"
                            >
                              {h.userName}
                            </button>
                            <div className="text-[11px] text-slate-400">{h.accountLabel}</div>
                          </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                          {Number(h.shares).toFixed(4)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                          {formatBalance(h.purchasePrice, "CAD")}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                          {formatBalance(h.currentPrice, "CAD")}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-300">
                          {formatBalance(value, "CAD")}
                        </td>
                        <td className="py-3 px-4">
                          <HoldingFixedTermBadge holding={h} />
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 border-slate-700 text-slate-200 hover:bg-slate-800 text-[11px]"
                              onClick={() => setEditingHoldingTerm(h)}
                              data-testid={`button-admin-holding-term-${h.id}`}
                            >
                              <Lock className="w-3 h-3 mr-1" /> Fixed Term
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-950/30"
                              onClick={() => deleteHoldingMutation.mutate(h.id)}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}

      <AdminBulkConfirmDialog
        open={bulkKind !== null}
        onOpenChange={(open) => { if (!open) setBulkKind(null); }}
        count={bulkKind === "card" ? selectedCardIds.length : selectedHoldingIds.length}
        entityLabel={bulkKind === "card" ? "wealth card(s)" : "investment holding(s)"}
        onConfirm={() => {
          if (!bulkKind) return;
          const ids = bulkKind === "card" ? selectedCardIds : selectedHoldingIds;
          bulkDeleteMutation.mutate({ kind: bulkKind, ids });
        }}
        isPending={bulkDeleteMutation.isPending}
      />

      <Dialog open={issueDialogOpen} onOpenChange={setIssueDialogOpen}>
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Issue Wealth Card</DialogTitle>
          </DialogHeader>
          {(() => {
            const limitCheck = validatePositiveAmount(cardDailyLimit, { min: 100, max: 10_000_000, label: "Daily limit" });
            const labelValid = cardLabel.trim().length >= 2;
            return (
              <>
                <div className="space-y-3 py-2 text-xs">
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Client</label>
                    <select
                      value={cardUserId}
                      onChange={(e) => setCardUserId(e.target.value)}
                      className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-white"
                    >
                      {allUsers.map((u: any) => (
                        <option key={u.id} value={String(u.id)}>
                          {u.name} ({u.clientRef || `#${u.id}`})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Card Label</label>
                    <Input
                      value={cardLabel}
                      onChange={(e) => setCardLabel(e.target.value)}
                      placeholder="e.g. Private Metal Black"
                      className="bg-slate-900 border-slate-700 text-white h-9"
                    />
                    {cardLabel.length > 0 && !labelValid && (
                      <p className="text-[11px] text-rose-400">Card label must be at least 2 characters.</p>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-2">
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Type</label>
                      <select
                        value={cardKind}
                        onChange={(e) => setCardKind(e.target.value as CardKind)}
                        className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2 text-white"
                      >
                        <option value="physical">Physical</option>
                        <option value="virtual">Virtual</option>
                        <option value="one_time">One-Time</option>
                        <option value="business_platinum">Platinum</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Network</label>
                      <select
                        value={cardNetwork}
                        onChange={(e) => setCardNetwork(e.target.value as CardNetwork)}
                        className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2 text-white"
                      >
                        <option value="Visa">Visa</option>
                        <option value="Mastercard">Mastercard</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Daily Limit</label>
                      <Input
                        type="text"
                        inputMode="decimal"
                        value={cardDailyLimit}
                        onChange={(e) => setCardDailyLimit(e.target.value)}
                        className="bg-slate-900 border-slate-700 text-white h-9 font-mono"
                      />
                    </div>
                  </div>
                  {!limitCheck.valid && (
                    <p className="text-[11px] text-rose-400">{limitCheck.message}</p>
                  )}
                </div>
                <DialogFooter>
                  <Button variant="outline" size="sm" onClick={() => setIssueDialogOpen(false)} className="border-slate-700 text-slate-300">
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={!cardUserId || !labelValid || !limitCheck.valid || issueCardMutation.isPending}
                    onClick={() => issueCardMutation.mutate()}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white"
                  >
                    {issueCardMutation.isPending ? "Issuing…" : "Issue Card"}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editingCard)} onOpenChange={(open) => !open && setEditingCard(null)}>
        <DialogContent className="bg-[#0E1623] border-slate-800 text-white sm:max-w-lg max-h-[90dvh] overflow-y-auto" data-testid="dialog-edit-card">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Edit Wealth Card</DialogTitle>
          </DialogHeader>
          {editingCard && (() => {
            const l4Check = validateLast4Digits(editLast4);
            const expCheck = validateCardExpiry(editExpiry);
            const limitCheck = validatePositiveAmount(editLimit, { min: 100, max: 10_000_000, label: "Daily limit" });
            const labelOk = editLabel.trim().length >= 2;
            const canSave = labelOk && l4Check.valid && expCheck.valid && limitCheck.valid && !updateCardMutation.isPending;
            return (
              <>
                <div className="space-y-3 py-2 text-xs">
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Card Label</label>
                    <Input
                      value={editLabel}
                      onChange={(e) => setEditLabel(e.target.value)}
                      className="bg-slate-900 border-slate-700 text-white h-9"
                    />
                    {!labelOk && <p className="text-[11px] text-rose-400">Card label must be at least 2 characters.</p>}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Last 4 Digits</label>
                      <Input
                        value={editLast4}
                        maxLength={4}
                        inputMode="numeric"
                        onChange={(e) => setEditLast4(e.target.value)}
                        placeholder="e.g. 4821"
                        className="bg-slate-900 border-slate-700 text-white h-9 font-mono"
                      />
                      {!l4Check.valid && <p className="text-[11px] text-rose-400">{l4Check.message}</p>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Expiry (MM/YY)</label>
                      <Input
                        value={editExpiry}
                        maxLength={5}
                        onChange={(e) => setEditExpiry(e.target.value)}
                        placeholder="08/29"
                        className="bg-slate-900 border-slate-700 text-white h-9 font-mono"
                      />
                      {!expCheck.valid && <p className="text-[11px] text-rose-400">{expCheck.message}</p>}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-2">
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Type</label>
                      <select
                        value={editKind}
                        onChange={(e) => setEditKind(e.target.value as CardKind)}
                        className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2 text-white"
                      >
                        <option value="physical">Physical</option>
                        <option value="virtual">Virtual</option>
                        <option value="one_time">One-Time</option>
                        <option value="business_platinum">Platinum</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Network</label>
                      <select
                        value={editNetwork}
                        onChange={(e) => setEditNetwork(e.target.value as CardNetwork)}
                        className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2 text-white"
                      >
                        <option value="Visa">Visa</option>
                        <option value="Mastercard">Mastercard</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-slate-300 font-medium">Status</label>
                      <select
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as CardStatus)}
                        className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-2 text-white"
                      >
                        <option value="active">Active</option>
                        <option value="locked">Locked</option>
                        <option value="frozen">Frozen</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Daily Limit</label>
                    <Input
                      type="text"
                      inputMode="decimal"
                      value={editLimit}
                      onChange={(e) => setEditLimit(e.target.value)}
                      className="bg-slate-900 border-slate-700 text-white h-9 font-mono"
                    />
                    {!limitCheck.valid && <p className="text-[11px] text-rose-400">{limitCheck.message}</p>}
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Internal Admin Notes (optional)</label>
                    <Input
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      placeholder="Compliance or custody note…"
                      className="bg-slate-900 border-slate-700 text-white h-9"
                    />
                  </div>

                  {/* Physical Card Shipping Tracker */}
                  <div className="pt-3 border-t border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-200">Physical Card Shipping Tracker</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={updateShippingMutation.isPending}
                        onClick={() => updateShippingMutation.mutate(editingCard.id)}
                        className="h-7 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                      >
                        {updateShippingMutation.isPending ? "Saving…" : "Update Shipping"}
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={editShippingStatus}
                        onChange={(e) => setEditShippingStatus(e.target.value as any)}
                        className="h-8 rounded border border-slate-700 bg-slate-900 px-2 text-white"
                      >
                        <option value="ordered">Ordered</option>
                        <option value="manufacturing">Manufacturing</option>
                        <option value="shipped">Shipped</option>
                        <option value="delivered">Delivered</option>
                      </select>
                      <Input
                        value={editShippingCarrier}
                        onChange={(e) => setEditShippingCarrier(e.target.value)}
                        placeholder="Carrier (e.g. FedEx Priority)"
                        className="h-8 bg-slate-900 border-slate-700 text-white"
                      />
                      <Input
                        value={editTrackingNumber}
                        onChange={(e) => setEditTrackingNumber(e.target.value)}
                        placeholder="Tracking Number"
                        className="h-8 bg-slate-900 border-slate-700 text-white font-mono"
                      />
                      <Input
                        value={editEstimatedDelivery}
                        onChange={(e) => setEditEstimatedDelivery(e.target.value)}
                        placeholder="Est. Delivery (e.g. Dec 22)"
                        className="h-8 bg-slate-900 border-slate-700 text-white"
                      />
                    </div>
                  </div>

                  {/* Simulate Card Authorization / Spend */}
                  <div className="pt-3 border-t border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-200">Post / Simulate Card Charge</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={
                          chargeMerchant.trim().length < 2 ||
                          !(Number(chargeAmount) > 0) ||
                          simulateChargeMutation.isPending
                        }
                        onClick={() => simulateChargeMutation.mutate(editingCard.id)}
                        className="h-7 text-[11px] border-sky-500/40 text-sky-300 hover:bg-sky-500/10"
                      >
                        {simulateChargeMutation.isPending ? "Posting…" : "Post Card Charge"}
                      </Button>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <Input
                        value={chargeMerchant}
                        onChange={(e) => setChargeMerchant(e.target.value)}
                        placeholder="Merchant (e.g. Zurich Hotel)"
                        className="h-8 bg-slate-900 border-slate-700 text-white"
                      />
                      <Input
                        value={chargeCategory}
                        onChange={(e) => setChargeCategory(e.target.value)}
                        placeholder="Category"
                        className="h-8 bg-slate-900 border-slate-700 text-white"
                      />
                      <Input
                        value={chargeAmount}
                        onChange={(e) => setChargeAmount(e.target.value)}
                        inputMode="decimal"
                        placeholder="Amount"
                        className="h-8 bg-slate-900 border-slate-700 text-white font-mono"
                      />
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" size="sm" onClick={() => setEditingCard(null)} className="border-slate-700 text-slate-300">
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={!canSave}
                    onClick={() => {
                      if (!l4Check.valid || !expCheck.valid || !limitCheck.valid) return;
                      updateCardMutation.mutate(
                        {
                          id: editingCard.id,
                          patch: {
                            label: editLabel.trim(),
                            last4: l4Check.normalized,
                            expiry: expCheck.normalized,
                            cardKind: editKind,
                            network: editNetwork,
                            status: editStatus,
                            dailyLimit: limitCheck.value,
                            adminNotes: editNotes.trim() || null,
                          },
                        },
                        {
                          onSuccess: () => {
                            setEditingCard(null);
                            toast({ title: "Card updated" });
                          },
                        },
                      );
                    }}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white"
                  >
                    {updateCardMutation.isPending ? "Saving…" : "Save Card"}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      <AdminHoldingFixedTermDialog
        holding={editingHoldingTerm}
        open={Boolean(editingHoldingTerm)}
        onOpenChange={(open) => {
          if (!open) setEditingHoldingTerm(null);
        }}
        adminKey={adminKey}
      />
    </div>
  );
}

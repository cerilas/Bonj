"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AdminCafeTable,
  AdminClosedTableSession,
  AdminTableKitchenTicket,
  AdminTableSessionItem,
  AdminTableSessionPayment,
  AdminTablesSnapshot,
} from "@/lib/admin-tables";
import type { MenuPrepStation } from "@/lib/menu";
import { publishCustomerDisplayState } from "@/lib/customer-display";
import type { PosHardwareSettingsDTO } from "@/lib/pos-hardware";
import {
  fetchLocalBridgeHardware,
  sendLocalBridgeReceiptPrint,
} from "@/lib/pos-hardware-client";
import { BrandLogo } from "../components/BrandLogo";
import { UiIcon } from "../components/UiIcon";

const QUICK_KITCHEN_NOTES = [
  "Az tuzlu",
  "Tuzsuz",
  "Bol yağlı",
  "Az yağlı",
  "Az pişmiş",
  "İyi pişmiş",
  "Soğansız",
  "Sütsüz",
  "Sıcak",
] as const;

type CatalogItem = {
  id?: number;
  slug: string;
  name: string;
  priceInKurus?: number | null;
  category: string;
  categoryName: string;
  prepStation?: MenuPrepStation;
};

export type PosPrintReceiptData = {
  tableName: string;
  tableZone: string;
  openedAt: string;
  closedAt: string | null;
  guestCount: number;
  customerName: string | null;
  note: string | null;
  items: Array<{
    productName: string;
    quantity: number;
    unitPriceInKurus: number;
    lineTotalInKurus: number;
    note?: string | null;
  }>;
  subtotalInKurus: number;
  discountInKurus: number;
  totalInKurus: number;
  paymentMethod: string | null;
};

function money(kurus: number) {
  return `${(kurus / 100).toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₺`;
}

function formatDuration(openedAtIso: string, nowMs: number) {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(openedAtIso).getTime()) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hours > 0) return `${hours} sa ${String(mins).padStart(2, "0")} dk`;
  if (mins > 0) return `${mins} dk ${String(secs).padStart(2, "0")} sn`;
  return `${secs} sn`;
}

function formatCompactDuration(openedAtIso: string, nowMs: number) {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(openedAtIso).getTime()) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hours > 0) return `${hours}s ${String(mins).padStart(2, "0")}d`;
  if (mins > 0) return `${mins} dk`;
  return `${secs} sn`;
}

function formatTime(iso: string) {
  return new Intl.DateTimeFormat("tr-TR", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function formatDateTime(iso: string) {
  return new Intl.DateTimeFormat("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function posPaymentLabel(method: string | null) {
  if (method === "cash") return "Nakit";
  if (method === "card") return "Kredi Kartı";
  if (method === "split") return "Parçalı (Nakit + Kart)";
  if (method === "free") return "İkram";
  return "Açık Hesap";
}

export function AdminTablesPanel({
  onNavigateToOrders,
  onOpenHardware,
  onPrintReceiptChange,
  staffMode = false,
  focusTableId,
  onFocusTableHandled,
}: {
  onNavigateToOrders?: () => void;
  onOpenHardware?: () => void;
  onPrintReceiptChange?: (receipt: PosPrintReceiptData | null) => void;
  staffMode?: boolean;
  focusTableId?: number | null;
  onFocusTableHandled?: () => void;
}) {
  const [snapshot, setSnapshot] = useState<AdminTablesSnapshot | null>(null);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [zoneFilter, setZoneFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "free" | "qr">("all");
  const [selectedTableId, setSelectedTableId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Open table form
  const [guestCount, setGuestCount] = useState("2");
  const [customerName, setCustomerName] = useState("");

  // Session note edit
  const [sessionNoteDraft, setSessionNoteDraft] = useState("");

  // Add table inline form
  const [showAddTable, setShowAddTable] = useState(false);
  const [newTableName, setNewTableName] = useState("");
  const [newTableCode, setNewTableCode] = useState("");
  const [newTableZone, setNewTableZone] = useState("Salon");
  const [newTableCap, setNewTableCap] = useState("4");

  // Catalog search & category
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogCat, setCatalogCat] = useState("all");
  const [addQty, setAddQty] = useState("1");
  const [addingLabel, setAddingLabel] = useState("");
  const [customItemName, setCustomItemName] = useState("");
  const [customItemPrice, setCustomItemPrice] = useState("");
  const [showCustomItemForm, setShowCustomItemForm] = useState(false);
  const [showTableTools, setShowTableTools] = useState(false);
  const [mobilePosTab, setMobilePosTab] = useState<"menu" | "ticket">("menu");
  const [itemNoteDraft, setItemNoteDraft] = useState("");
  const [editingNoteItemId, setEditingNoteItemId] = useState<number | null>(null);
  const [editingNoteValue, setEditingNoteValue] = useState("");
  const [showSpecialKitchenBox, setShowSpecialKitchenBox] = useState(false);
  const [specialKitchenText, setSpecialKitchenText] = useState("");
  const [specialKitchenNote, setSpecialKitchenNote] = useState("");
  const [specialKitchenPrice, setSpecialKitchenPrice] = useState("");
  const [kitchenModalTableId, setKitchenModalTableId] = useState<number | null>(null);

  // Move table
  const [moveTargetId, setMoveTargetId] = useState("");

  // Close & payment
  const [settlementMode, setSettlementMode] = useState<"full" | "items" | "amount">("full");
  const [selectedPayQuantities, setSelectedPayQuantities] = useState<Record<number, number>>({});
  const [partialAmountTl, setPartialAmountTl] = useState("");
  const [partialSplitLabel, setPartialSplitLabel] = useState("");
  const [showPaymentsList, setShowPaymentsList] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "card" | "split" | "free">("cash");
  const [discountTl, setDiscountTl] = useState("");
  const [cashTenderedTl, setCashTenderedTl] = useState("");
  const [splitCashTl, setSplitCashTl] = useState("");
  const [splitCardTl, setSplitCardTl] = useState("");
  const [closeOnlineOrders, setCloseOnlineOrders] = useState(true);
  const [busy, setBusy] = useState(false);

  // Receipt preview & recent closed history modal
  const [previewReceipt, setPreviewReceipt] = useState<PosPrintReceiptData | null>(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [hwSettings, setHwSettings] = useState<PosHardwareSettingsDTO | null>(null);
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const paidHoldUntilRef = useRef<number>(0);

  const loadSnapshot = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/tables", { cache: "no-store" });
      if (!res.ok) throw new Error("Masalar yüklenemedi.");
      const data = (await res.json()) as AdminTablesSnapshot;
      setSnapshot(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Masalar yüklenemedi.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
    fetch("/api/menu", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { items?: CatalogItem[] }) => {
        if (Array.isArray(d.items)) setCatalog(d.items);
      })
      .catch(() => {});
    fetch("/api/admin/hardware", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ settings?: PosHardwareSettingsDTO }>) : null))
      .then((d) => {
        if (d?.settings) setHwSettings(d.settings);
      })
      .catch(() => {});
    fetchLocalBridgeHardware()
      .then((local) => {
        setBridgeConnected(Boolean(local));
      })
      .catch(() => {});
    const onHwUpdated = (event: Event) => {
      const detail = (event as CustomEvent<PosHardwareSettingsDTO | undefined>).detail;
      if (detail) setHwSettings(detail);
      void fetchLocalBridgeHardware().then((local) => setBridgeConnected(Boolean(local))).catch(() => {});
    };
    window.addEventListener("bonj-hardware-updated", onHwUpdated);
    return () => {
      window.removeEventListener("bonj-hardware-updated", onHwUpdated);
    };
  }, [loadSnapshot]);

  // Live 1-second timer for open table durations
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Poll tables every 15s to catch incoming QR orders
  useEffect(() => {
    const id = setInterval(() => void loadSnapshot(), 15000);
    return () => clearInterval(id);
  }, [loadSnapshot]);

  useEffect(() => {
    if (focusTableId) {
      setSelectedTableId(focusTableId);
      void loadSnapshot();
      onFocusTableHandled?.();
    }
  }, [focusTableId, loadSnapshot, onFocusTableHandled]);

  const { zones, zoneCounts } = useMemo(() => {
    if (!snapshot) return { zones: ["all"], zoneCounts: new Map<string, number>() };
    const counts = new Map<string, number>();
    for (const t of snapshot.tables) {
      counts.set(t.zone, (counts.get(t.zone) ?? 0) + 1);
    }
    return { zones: ["all", ...Array.from(counts.keys())], zoneCounts: counts };
  }, [snapshot]);

  const visibleTables = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.tables.filter((t) => {
      if (zoneFilter !== "all" && t.zone !== zoneFilter) return false;
      if (statusFilter === "open" && !t.activeSession) return false;
      if (statusFilter === "free" && (t.activeSession !== null || t.onlineOrders.length > 0)) return false;
      if (statusFilter === "qr" && t.onlineOrders.length === 0) return false;
      return true;
    });
  }, [snapshot, zoneFilter, statusFilter]);

  const selectedTable: AdminCafeTable | null = useMemo(() => {
    if (!snapshot || selectedTableId === null) return null;
    return snapshot.tables.find((t) => t.id === selectedTableId) ?? null;
  }, [snapshot, selectedTableId]);

  useEffect(() => {
    setSessionNoteDraft(selectedTable?.activeSession?.note ?? "");
    setCashTenderedTl("");
    setDiscountTl("");
    setSplitCashTl("");
    setSplitCardTl("");
    setSettlementMode("full");
    setSelectedPayQuantities({});
    setPartialAmountTl("");
    setPartialSplitLabel("");
    setShowPaymentsList(false);
  }, [selectedTable?.id, selectedTable?.activeSession?.id]);

  function handleSelectTable(table: AdminCafeTable) {
    setShowTableTools(false);
    setShowCustomItemForm(false);
    setShowSpecialKitchenBox(false);
    setEditingNoteItemId(null);
    setEditingNoteValue("");
    setItemNoteDraft("");
    setSpecialKitchenText("");
    setSpecialKitchenNote("");
    setSpecialKitchenPrice("");
    setMobilePosTab(table.activeSession ? "ticket" : "menu");
    setSelectedTableId(table.id);
  }

  const freeTablesForMove = useMemo(() => {
    if (!snapshot || !selectedTable) return [];
    return snapshot.tables.filter(
      (t) => t.id !== selectedTable.id && t.activeSession === null,
    );
  }, [snapshot, selectedTable]);

  const catalogCategories = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of catalog) {
      if (!map.has(item.category)) map.set(item.category, item.categoryName);
    }
    return Array.from(map.entries());
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return catalog.filter((item) => {
      if (catalogCat !== "all" && item.category !== catalogCat) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [catalog, catalogCat, catalogSearch]);

  function flashNotice(msg: string) {
    setNotice(msg);
    setTimeout(() => setNotice((curr) => (curr === msg ? "" : curr)), 3500);
  }

  async function printReceiptSmart(receipt: PosPrintReceiptData, target: "cashier" | "kitchen") {
    const printerName =
      target === "kitchen"
        ? hwSettings?.kitchenPrinterName
        : hwSettings?.cashierPrinterName;
    if (bridgeConnected && printerName) {
      const res = await sendLocalBridgeReceiptPrint({
        target,
        printerName,
        paperWidthMm: hwSettings?.paperWidthMm ?? 80,
        tableZone: receipt.tableZone,
        tableName: receipt.tableName,
        openedAt: receipt.openedAt,
        closedAt: receipt.closedAt,
        guestCount: receipt.guestCount,
        customerName: receipt.customerName,
        note: receipt.note,
        paymentMethod: receipt.paymentMethod,
        subtotalInKurus: receipt.subtotalInKurus,
        discountInKurus: receipt.discountInKurus,
        totalInKurus: receipt.totalInKurus,
        items: receipt.items,
      });
      if (res.ok) {
        flashNotice(
          `${target === "kitchen" ? "Mutfak fişi" : "Adisyon fişi"} (${printerName}) yazdırıldı.`,
        );
        return true;
      }
      if (target === "kitchen") {
        setError(res.error || "Mutfak yazıcısına gönderilemedi.");
        return false;
      }
    } else if (target === "kitchen") {
      setError(
        !bridgeConnected
          ? "Mutfak fişi için kasa bilgisayarında Windows POS ajanı çalışıyor olmalıdır."
          : "Mutfak yazıcısı seçilmedi (Donanım & Yazıcılar'dan seçin).",
      );
      return false;
    }
    setTimeout(() => window.print(), 120);
    return false;
  }

  function openReceiptPreview(receipt: PosPrintReceiptData, autoPrint = false) {
    setPreviewReceipt(receipt);
    onPrintReceiptChange?.(receipt);
    if (autoPrint) {
      const shouldUseBridge =
        bridgeConnected &&
        Boolean(hwSettings?.cashierPrinterName) &&
        hwSettings?.autoPrintCashierOnClose !== false;
      if (shouldUseBridge) {
        void printReceiptSmart(receipt, "cashier");
      } else {
        setTimeout(() => window.print(), 120);
      }
    }
  }

  function closeReceiptPreview() {
    setPreviewReceipt(null);
    onPrintReceiptChange?.(null);
  }

  async function handleOpenTable() {
    if (!selectedTable || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/tables/${selectedTable.id}/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          guestCount: Number(guestCount) || 2,
          customerName: customerName.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Masa açılamadı.");
      setCustomerName("");
      flashNotice(`${selectedTable.name} açıldı.`);
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Masa açılamadı.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateSessionMeta(payload: { guestCount?: number; note?: string }) {
    if (!selectedTable?.activeSession || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/tables/${selectedTable.id}/session`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        await loadSnapshot();
        if (payload.note !== undefined) flashNotice("Masa notu kaydedildi.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function ackKitchenTicketPrint(ticketId: number, ok: boolean) {
    try {
      await fetch("/api/pos/print-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          ok
            ? { action: "ack", printedTicketIds: [ticketId] }
            : { action: "ack", releaseTicketIds: [ticketId] },
        ),
      });
    } catch {
      // Claim expires automatically on server if ack fails
    }
  }

  async function printKitchenTicketDirect(
    table: { name: string; zone: string },
    ticket: AdminTableKitchenTicket,
    sessionMeta?: { openedAt: string; guestCount: number; customerName: string | null; note: string | null } | null,
    options?: { ackQueue?: boolean },
  ) {
    const station: "kitchen" | "counter" =
      ticket.prepStation === "counter" ? "counter" : "kitchen";
    const targetPrinterName =
      station === "counter" ? hwSettings?.cashierPrinterName : hwSettings?.kitchenPrinterName;
    const stationTitle = station === "counter" ? "Tezgah Fişi" : "Mutfak Fişi";

    if (staffMode || !bridgeConnected || !targetPrinterName) {
      if (options?.ackQueue && ticket.id) {
        void ackKitchenTicketPrint(ticket.id, false);
      }
      return false;
    }
    const res = await sendLocalBridgeReceiptPrint({
      target: "kitchen",
      prepStation: station,
      printerName: targetPrinterName,
      paperWidthMm: hwSettings?.paperWidthMm ?? 80,
      tableZone: table.zone,
      tableName: table.name,
      openedAt: ticket.createdAt || sessionMeta?.openedAt || new Date().toISOString(),
      closedAt: null,
      guestCount: sessionMeta?.guestCount ?? 1,
      customerName: sessionMeta?.customerName ?? null,
      actorName: ticket.actorName || "Kasa",
      ticketNumber: ticket.ticketNumber,
      note: ticket.note ?? sessionMeta?.note ?? null,
      paymentMethod: null,
      subtotalInKurus: 0,
      discountInKurus: 0,
      totalInKurus: 0,
      items: ticket.items.map((it) => ({
        productName: it.productName,
        quantity: it.quantity,
        unitPriceInKurus: 0,
        lineTotalInKurus: 0,
        note: it.note ?? null,
      })),
    });
    if (options?.ackQueue && ticket.id) {
      void ackKitchenTicketPrint(ticket.id, res.ok);
    }
    if (res.ok) {
      flashNotice(`${stationTitle} #${ticket.ticketNumber} (${targetPrinterName}) yazdırıldı.`);
      return true;
    }
    setError(res.error || `${stationTitle} yazıcısına gönderilemedi.`);
    return false;
  }

  async function sendDeltaToKitchen(
    tableId: number,
    options?: {
      itemIds?: number[];
      customOrderText?: string;
      note?: string;
      prepStation?: "kitchen" | "counter";
      flushPendingOnly?: boolean;
      forcePrintNotice?: boolean;
    },
  ) {
    const canClaimLocal =
      !staffMode &&
      bridgeConnected &&
      Boolean(hwSettings?.kitchenPrinterName || hwSettings?.cashierPrinterName);
    const res = await fetch(`/api/admin/tables/${tableId}/kitchen-send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemIds: options?.itemIds,
        customOrderText: options?.customOrderText,
        note: options?.note,
        prepStation: options?.prepStation,
        flushPendingOnly: options?.flushPendingOnly,
        claimForImmediatePrint: canClaimLocal,
      }),
    });
    const data = (await res.json()) as {
      error?: string;
      nothingPending?: boolean;
      ticket?: AdminTableKitchenTicket | null;
      tickets?: AdminTableKitchenTicket[];
      table?: { id: number; name: string; zone: string };
      session?: { openedAt: string; guestCount: number; customerName: string | null; note: string | null } | null;
    };
    if (!res.ok) {
      throw new Error(data.error || "Hazırlık fişi gönderilemedi.");
    }
    const ticketsList =
      data.tickets && data.tickets.length > 0
        ? data.tickets
        : data.ticket
          ? [data.ticket]
          : [];
    if (data.nothingPending || ticketsList.length === 0) {
      if (options?.forcePrintNotice) {
        flashNotice("Bu masada yazdırılacak yeni ürün bulunmuyor.");
      }
      return null;
    }
    for (const tk of ticketsList) {
      const tkStation = tk.prepStation === "counter" ? "counter" : "kitchen";
      const tkPrinter =
        tkStation === "counter"
          ? hwSettings?.cashierPrinterName
          : hwSettings?.kitchenPrinterName;
      if (!staffMode && bridgeConnected && tkPrinter && data.table) {
        await printKitchenTicketDirect(data.table, tk, data.session, { ackQueue: true });
      } else {
        const label = tkStation === "counter" ? "Tezgah Fişi" : "Mutfak Fişi";
        flashNotice(`${label} #${tk.ticketNumber} yazıcı kuyruğuna iletildi.`);
      }
    }
    return ticketsList[0] ?? null;
  }

  async function handleSendPendingToKitchen() {
    if (!selectedTable || busy) return;
    setBusy(true);
    setError("");
    try {
      await sendDeltaToKitchen(selectedTable.id, { forcePrintNotice: true });
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mutfağa gönderilemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveItemNote(itemId: number, alsoSendToKitchen = false) {
    if (busy) return;
    const noteTrimmed = editingNoteValue.trim();
    const targetItem = selectedTable?.activeSession?.items.find((it) => it.id === itemId);
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/tables/session-items/${itemId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: noteTrimmed }),
      });
      if (!res.ok) throw new Error("Ürün notu kaydedilemedi.");
      setEditingNoteItemId(null);
      setEditingNoteValue("");
      if (alsoSendToKitchen && selectedTable && noteTrimmed && targetItem) {
        await sendDeltaToKitchen(selectedTable.id, {
          customOrderText: `NOT GÜNCELLEME: ${targetItem.productName}`,
          note: noteTrimmed,
          prepStation: targetItem.prepStation === "counter" ? "counter" : "kitchen",
          forcePrintNotice: true,
        });
      }
      await loadSnapshot();
      flashNotice(
        alsoSendToKitchen && noteTrimmed
          ? `Ürün notu kaydedildi ve ${targetItem?.prepStation === "counter" ? "tezgaha" : "mutfağa"} iletildi.`
          : "Ürün notu kaydedildi.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ürün notu kaydedilemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSpecialKitchenSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTable || busy) return;
    const orderText = specialKitchenText.trim();
    const noteText = specialKitchenNote.trim();
    if (!orderText && !noteText) return;
    const priceKurus = Math.max(0, Math.round((Number(specialKitchenPrice.replace(",", ".")) || 0) * 100));

    setBusy(true);
    setError("");
    try {
      if (orderText && priceKurus > 0) {
        const res = await fetch(`/api/admin/tables/${selectedTable.id}/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productName: orderText,
            unitPriceInKurus: priceKurus,
            quantity: 1,
            note: noteText || undefined,
          }),
        });
        const data = (await res.json()) as { error?: string; item?: { id: number } };
        if (!res.ok) throw new Error(data.error || "Özel sipariş eklenemedi.");
        if (!staffMode) {
          await sendDeltaToKitchen(selectedTable.id, {
            itemIds: data.item?.id ? [data.item.id] : undefined,
            forcePrintNotice: true,
          });
        } else {
          flashNotice("Özel sipariş adisyona eklendi.");
        }
      } else {
        await sendDeltaToKitchen(selectedTable.id, {
          customOrderText: orderText || undefined,
          note: noteText || undefined,
          forcePrintNotice: true,
        });
      }
      setSpecialKitchenText("");
      setSpecialKitchenNote("");
      setSpecialKitchenPrice("");
      setShowSpecialKitchenBox(false);
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Özel sipariş mutfağa gönderilemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMenuItem(item: CatalogItem) {
    if (!selectedTable || !item.id || busy) return;
    const qty = Math.max(1, Math.min(99, Math.round(Number(addQty) || 1)));
    const noteToAttach = itemNoteDraft.trim();
    const itemStation = item.prepStation === "counter" ? "counter" : "kitchen";
    const stationPrinter =
      itemStation === "counter"
        ? hwSettings?.cashierPrinterName
        : hwSettings?.kitchenPrinterName;
    const canDirectPrintStation = !staffMode && bridgeConnected && Boolean(stationPrinter);
    setBusy(true);
    setAddingLabel(`${item.name} (${qty}×) masaya ekleniyor…`);
    setError("");
    try {
      const res = await fetch(`/api/admin/tables/${selectedTable.id}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          menuItemId: item.id,
          quantity: qty,
          note: noteToAttach || undefined,
          claimForImmediatePrint: canDirectPrintStation,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        item?: { id: number };
        prepStation?: MenuPrepStation;
        ticket?: AdminTableKitchenTicket | null;
        queuedCounterTicket?: AdminTableKitchenTicket | null;
        counterBatchWaitSeconds?: number | null;
        counterBatchMerged?: boolean;
        table?: { id: number; name: string; zone: string };
        session?: {
          openedAt: string;
          guestCount: number;
          customerName: string | null;
          note: string | null;
        } | null;
      };
      if (!res.ok) throw new Error(data.error || "Ürün eklenemedi.");
      setAddQty("1");
      setItemNoteDraft("");
      if (data.ticket) {
        if (canDirectPrintStation && data.table) {
          await printKitchenTicketDirect(data.table, data.ticket, data.session, { ackQueue: true });
        } else {
          const stLabel = data.ticket.prepStation === "counter" ? "Tezgah Fişi" : "Mutfak Fişi";
          flashNotice(`${stLabel} #${data.ticket.ticketNumber} yazıcıya iletildi.`);
        }
      } else if (data.queuedCounterTicket) {
        const waitSec = data.counterBatchWaitSeconds ?? 90;
        flashNotice(
          `Tezgah Fişi #${data.queuedCounterTicket.ticketNumber} masaya eklendi (${waitSec} sn içinde tüm masa tek fiş çıkacak).`,
        );
      }
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ürün eklenemedi.");
    } finally {
      setAddingLabel("");
      setBusy(false);
    }
  }

  async function handleAddCustomItem(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTable || busy) return;
    const priceKurus = Math.round((Number(customItemPrice.replace(",", ".")) || 0) * 100);
    if (!customItemName.trim()) return;
    const qty = Math.max(1, Math.min(99, Math.round(Number(addQty) || 1)));
    const noteToAttach = itemNoteDraft.trim();
    const canDirectPrintKitchen =
      !staffMode && bridgeConnected && Boolean(hwSettings?.kitchenPrinterName);
    setBusy(true);
    setAddingLabel(`${customItemName.trim()} (${qty}×) ekleniyor…`);
    setError("");
    try {
      const res = await fetch(`/api/admin/tables/${selectedTable.id}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productName: customItemName.trim(),
          unitPriceInKurus: priceKurus,
          quantity: qty,
          note: noteToAttach || undefined,
          claimForImmediatePrint: canDirectPrintKitchen,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        item?: { id: number };
        ticket?: AdminTableKitchenTicket | null;
        table?: { id: number; name: string; zone: string };
        session?: {
          openedAt: string;
          guestCount: number;
          customerName: string | null;
          note: string | null;
        } | null;
      };
      if (!res.ok) throw new Error(data.error || "Kalem eklenemedi.");
      setCustomItemName("");
      setCustomItemPrice("");
      setAddQty("1");
      setItemNoteDraft("");
      if (data.ticket) {
        if (canDirectPrintKitchen && data.table) {
          await printKitchenTicketDirect(data.table, data.ticket, data.session, { ackQueue: true });
        } else {
          flashNotice(`Mutfak Fişi #${data.ticket.ticketNumber} mutfak yazıcısına iletildi.`);
        }
      }
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kalem eklenemedi.");
    } finally {
      setAddingLabel("");
      setBusy(false);
    }
  }

  async function handleUpdateItemQty(itemId: number, nextQty: number) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/tables/session-items/${itemId}`, {
        method: nextQty <= 0 ? "DELETE" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: nextQty <= 0 ? undefined : JSON.stringify({ quantity: nextQty }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (data.error) setError(data.error);
      }
      await loadSnapshot();
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveTable() {
    if (!selectedTable || !moveTargetId || busy) return;
    setBusy(true);
    setError("");
    try {
      const targetId = Number(moveTargetId);
      const res = await fetch(`/api/admin/tables/${selectedTable.id}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetTableId: targetId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Masa taşınamadı.");
      setMoveTargetId("");
      setSelectedTableId(targetId);
      flashNotice("Masa taşındı.");
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Masa taşınamadı.");
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkQrOrderCompleted(orderId: number) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "completed" }),
      });
      if (res.ok) {
        flashNotice("QR siparişi teslim edildi olarak işaretlendi.");
        await loadSnapshot();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseTable(andPrint = false) {
    if (!selectedTable?.activeSession || busy) return;
    setBusy(true);
    setError("");
    const sessionSnapshot = selectedTable.activeSession;
    const remainingBefore = sessionSnapshot.remainingInKurus;
    const discountInKurus = Math.max(
      0,
      Math.min(remainingBefore, Math.round((Number(discountTl.replace(",", ".")) || 0) * 100)),
    );
    const paidCashInKurus = Math.max(0, Math.round((Number(splitCashTl.replace(",", ".")) || 0) * 100));
    const paidCardInKurus = Math.max(0, Math.round((Number(splitCardTl.replace(",", ".")) || 0) * 100));
    const finalTotal = Math.max(0, remainingBefore - discountInKurus);
    const hadPreviousPartial = sessionSnapshot.settledInKurus > 0;

    try {
      const res = await fetch(`/api/admin/tables/${selectedTable.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentMethod,
          discountInKurus,
          paidCashInKurus,
          paidCardInKurus,
          note: sessionNoteDraft.trim() || undefined,
          onlineOrderIds: closeOnlineOrders ? selectedTable.onlineOrders.map((o) => o.id) : [],
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Hesap kapatılamadı.");

      const remainingReceiptItems = sessionSnapshot.items
        .filter((i) => i.unpaidQuantity > 0)
        .map((i) => ({
          productName: i.productName,
          quantity: i.unpaidQuantity,
          unitPriceInKurus: i.unitPriceInKurus,
          lineTotalInKurus: i.unpaidLineTotalInKurus,
          note: i.note,
        }));

      const receiptItems =
        hadPreviousPartial && remainingReceiptItems.length > 0
          ? remainingReceiptItems
          : hadPreviousPartial
            ? [
                {
                  productName: "Kalan Bakiye Kapama",
                  quantity: 1,
                  unitPriceInKurus: remainingBefore,
                  lineTotalInKurus: remainingBefore,
                },
              ]
            : sessionSnapshot.items;

      const receipt: PosPrintReceiptData = {
        tableName: hadPreviousPartial
          ? `${selectedTable.name} · Kalan Hesap`
          : selectedTable.name,
        tableZone: selectedTable.zone,
        openedAt: sessionSnapshot.openedAt,
        closedAt: new Date().toISOString(),
        guestCount: sessionSnapshot.guestCount,
        customerName: sessionSnapshot.customerName,
        note:
          hadPreviousPartial
            ? `Önceki ödemeler: ${money(sessionSnapshot.settledInKurus)}${
                sessionNoteDraft.trim() ? ` · ${sessionNoteDraft.trim()}` : ""
              }`
            : sessionNoteDraft.trim() || null,
        items: receiptItems,
        subtotalInKurus: hadPreviousPartial ? remainingBefore : sessionSnapshot.subtotalInKurus,
        discountInKurus,
        totalInKurus: finalTotal,
        paymentMethod,
      };

      setDiscountTl("");
      setCashTenderedTl("");
      setSplitCashTl("");
      setSplitCardTl("");
      setSelectedPayQuantities({});
      setPartialAmountTl("");
      setPartialSplitLabel("");
      if (!staffMode) {
        const cashInKurus = Math.max(0, Math.round((Number(cashTenderedTl.replace(",", ".")) || 0) * 100));
        const changeAmt =
          paymentMethod === "cash" && cashInKurus > finalTotal ? cashInKurus - finalTotal : 0;
        paidHoldUntilRef.current = Date.now() + 6000;
        publishCustomerDisplayState({
          mode: "paid",
          sourceLabel:
            selectedTable.code === "KASA"
              ? "Ayakta / Hızlı Satış"
              : `${selectedTable.name} · ${selectedTable.zone}`,
          totalInKurus: finalTotal,
          paymentMethod,
          changeInKurus: changeAmt,
          itemCount: receiptItems.reduce((s, i) => s + i.quantity, 0),
          updatedAt: Date.now(),
        });
      }
      flashNotice(`${selectedTable.name} hesabı kapatıldı (${money(finalTotal)}).`);
      await loadSnapshot();

      if (andPrint) {
        openReceiptPreview(receipt, true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Hesap kapatılamadı.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePartialPayment(andPrint = false) {
    if (!selectedTable?.activeSession || busy) return;
    const sessionSnapshot = selectedTable.activeSession;
    const mode = settlementMode === "amount" ? "amount" : "items";

    const selections =
      mode === "items"
        ? sessionSnapshot.items
            .map((item) => ({
              itemId: item.id,
              quantity: Math.min(
                item.unpaidQuantity,
                Math.max(0, selectedPayQuantities[item.id] ?? 0),
              ),
            }))
            .filter((entry) => entry.quantity > 0)
        : [];

    if (mode === "items" && selections.length === 0) {
      setError("Lütfen yukarıdaki adisyon listesinden ödenecek ürünleri seçin.");
      return;
    }

    const enteredAmountKurus = Math.max(
      0,
      Math.round((Number(partialAmountTl.replace(",", ".")) || 0) * 100),
    );
    if (mode === "amount" && enteredAmountKurus <= 0) {
      setError("Lütfen ödenecek tutarı girin veya eşit bölme (÷2, ÷3, ÷4) seçin.");
      return;
    }

    const grossAmount =
      mode === "items"
        ? selections.reduce((sum, sel) => {
            const found = sessionSnapshot.items.find((i) => i.id === sel.itemId);
            return sum + (found ? found.unitPriceInKurus * sel.quantity : 0);
          }, 0)
        : enteredAmountKurus;

    const discountInKurus = Math.max(
      0,
      Math.min(grossAmount, Math.round((Number(discountTl.replace(",", ".")) || 0) * 100)),
    );
    const paidCashInKurus = Math.max(
      0,
      Math.round((Number(splitCashTl.replace(",", ".")) || 0) * 100),
    );
    const paidCardInKurus = Math.max(
      0,
      Math.round((Number(splitCardTl.replace(",", ".")) || 0) * 100),
    );
    const netPayable = Math.max(0, grossAmount - discountInKurus);

    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/tables/${selectedTable.id}/partial-pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          selections: mode === "items" ? selections : undefined,
          amountInKurus: mode === "amount" ? enteredAmountKurus : undefined,
          splitLabel:
            mode === "amount" ? partialSplitLabel || "Kısmi Hesap Ödemesi" : undefined,
          paymentMethod,
          discountInKurus,
          paidCashInKurus,
          paidCardInKurus,
          onlineOrderIds: closeOnlineOrders ? selectedTable.onlineOrders.map((o) => o.id) : [],
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        autoClosed?: boolean;
        remainingInKurus?: number;
        payment?: AdminTableSessionPayment;
      };
      if (!res.ok || !data.payment) {
        throw new Error(data.error || "Kısmi tahsilat alınamadı.");
      }

      const cashInKurus = Math.max(
        0,
        Math.round((Number(cashTenderedTl.replace(",", ".")) || 0) * 100),
      );
      const changeAmt =
        paymentMethod === "cash" && cashInKurus > netPayable ? cashInKurus - netPayable : 0;

      const receipt: PosPrintReceiptData = {
        tableName: `${selectedTable.name} · Ayrı Ödeme #${data.payment.paymentNumber}`,
        tableZone: selectedTable.zone,
        openedAt: sessionSnapshot.openedAt,
        closedAt: data.payment.createdAt,
        guestCount: 1,
        customerName: sessionSnapshot.customerName,
        note: data.autoClosed
          ? "Son kısmi ödeme — Masa hesabı kapandı"
          : `Masada kalan bakiye: ${money(data.remainingInKurus ?? 0)}`,
        items: data.payment.items.map((it) => ({
          productName: it.productName,
          quantity: it.quantity,
          unitPriceInKurus: it.unitPriceInKurus,
          lineTotalInKurus: it.lineTotalInKurus,
        })),
        subtotalInKurus: data.payment.grossAmountInKurus,
        discountInKurus: data.payment.discountInKurus,
        totalInKurus: data.payment.netAmountInKurus,
        paymentMethod,
      };

      setSelectedPayQuantities({});
      setPartialAmountTl("");
      setPartialSplitLabel("");
      setDiscountTl("");
      setCashTenderedTl("");
      setSplitCashTl("");
      setSplitCardTl("");
      if (data.autoClosed) {
        setSettlementMode("full");
      }

      if (!staffMode) {
        paidHoldUntilRef.current = Date.now() + 5000;
        publishCustomerDisplayState({
          mode: "paid",
          sourceLabel: `${selectedTable.name} · Ayrı Ödeme #${data.payment.paymentNumber}`,
          totalInKurus: data.payment.netAmountInKurus,
          paymentMethod,
          changeInKurus: changeAmt,
          itemCount: data.payment.items.reduce((s, i) => s + i.quantity, 0),
          updatedAt: Date.now(),
        });
      }

      flashNotice(
        data.autoClosed
          ? `Son ödeme (${money(data.payment.netAmountInKurus)}) alındı, ${selectedTable.name} kapatıldı!`
          : `Tahsilat #${data.payment.paymentNumber} (${money(data.payment.netAmountInKurus)}) alındı · Kalan: ${money(data.remainingInKurus ?? 0)}`,
      );
      await loadSnapshot();

      if (andPrint) {
        openReceiptPreview(receipt, true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kısmi tahsilat alınamadı.");
    } finally {
      setBusy(false);
    }
  }

  function toggleOrIncrementItemSelection(item: AdminTableSessionItem) {
    if (item.unpaidQuantity <= 0) return;
    setSelectedPayQuantities((prev) => {
      const current = Math.min(item.unpaidQuantity, Math.max(0, prev[item.id] ?? 0));
      const next = current >= item.unpaidQuantity ? 0 : current + 1;
      const copy = { ...prev };
      if (next <= 0) delete copy[item.id];
      else copy[item.id] = next;
      return copy;
    });
  }

  function setItemSelectionQty(item: AdminTableSessionItem, qty: number) {
    const clamped = Math.min(item.unpaidQuantity, Math.max(0, qty));
    setSelectedPayQuantities((prev) => {
      const copy = { ...prev };
      if (clamped <= 0) delete copy[item.id];
      else copy[item.id] = clamped;
      return copy;
    });
  }

  function applyEqualSplit(ways: number) {
    if (!activeSession || ways < 2) return;
    const baseShare = Math.round(activeSession.subtotalInKurus / ways);
    const remaining = activeSession.remainingInKurus;
    // If remaining is already around one final share (within rounding tolerance), snap to exact remaining!
    const shareKurus =
      remaining <= baseShare + ways * 2 ? remaining : Math.min(remaining, baseShare);
    setPartialAmountTl((shareKurus / 100).toFixed(2));
    setPartialSplitLabel(`1/${ways} Eşit Pay`);
  }

  function openPartialPaymentReceipt(
    table: { name: string; zone: string },
    sessionOpenedAt: string,
    customerName: string | null,
    payment: AdminTableSessionPayment,
  ) {
    openReceiptPreview({
      tableName: `${table.name} · Ödeme #${payment.paymentNumber}`,
      tableZone: table.zone,
      openedAt: sessionOpenedAt,
      closedAt: payment.createdAt,
      guestCount: 1,
      customerName,
      note: null,
      items: payment.items.map((it) => ({
        productName: it.productName,
        quantity: it.quantity,
        unitPriceInKurus: it.unitPriceInKurus,
        lineTotalInKurus: it.lineTotalInKurus,
      })),
      subtotalInKurus: payment.grossAmountInKurus,
      discountInKurus: payment.discountInKurus,
      totalInKurus: payment.netAmountInKurus,
      paymentMethod: payment.paymentMethod,
    });
  }

  async function handleCreateTable(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !newTableName.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/tables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newTableName.trim(),
          code: newTableCode.trim() || undefined,
          zone: newTableZone.trim() || "Salon",
          capacity: Number(newTableCap) || 4,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Masa eklenemedi.");
      setNewTableName("");
      setNewTableCode("");
      setShowAddTable(false);
      flashNotice("Yeni masa eklendi.");
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Masa eklenemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTable(table: AdminCafeTable) {
    if (busy || table.activeSession) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/tables/${table.id}`, { method: "DELETE" });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Masa silinemedi.");
      setSelectedTableId(null);
      flashNotice(`${table.name} kaldırıldı.`);
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Masa silinemedi.");
    } finally {
      setBusy(false);
    }
  }

  const kitchenOrderSlipsEnabled = Boolean(hwSettings?.autoPrintKitchenOnOrder);
  const counterOrderSlipsEnabled = Boolean(hwSettings?.autoPrintCounterOnOrder);
  const anyOrderSlipsEnabled = kitchenOrderSlipsEnabled || counterOrderSlipsEnabled;

  const activeSession = selectedTable?.activeSession ?? null;
  const kitchenTickets = activeSession?.kitchenTickets ?? [];
  const waitingCounterTicket = useMemo(() => {
    if (!activeSession || !counterOrderSlipsEnabled) return null;
    return (
      activeSession.kitchenTickets.find(
        (t) =>
          t.prepStation === "counter" &&
          !t.printedAt &&
          Boolean(t.readyAt) &&
          new Date(t.readyAt as string).getTime() > nowMs,
      ) ?? null
    );
  }, [activeSession, counterOrderSlipsEnabled, nowMs]);
  const waitingCounterSeconds = waitingCounterTicket?.readyAt
    ? Math.max(0, Math.ceil((new Date(waitingCounterTicket.readyAt).getTime() - nowMs) / 1000))
    : 0;
  const pendingKitchenCount = activeSession
    ? activeSession.items.reduce((sum, item) => {
        const stationOn =
          item.prepStation === "counter" ? counterOrderSlipsEnabled : kitchenOrderSlipsEnabled;
        if (!stationOn) return sum;
        return sum + Math.max(0, item.quantity - (item.kitchenSentQuantity ?? 0));
      }, 0)
    : 0;
  const kitchenModalTable: AdminCafeTable | null = useMemo(() => {
    if (!snapshot || kitchenModalTableId === null) return null;
    return snapshot.tables.find((t) => t.id === kitchenModalTableId) ?? null;
  }, [snapshot, kitchenModalTableId]);
  const discountKurus = Math.max(0, Math.round((Number(discountTl.replace(",", ".")) || 0) * 100));
  const posSubtotal = activeSession?.subtotalInKurus ?? 0;
  const posSettled = activeSession?.settledInKurus ?? 0;
  const posRemaining = activeSession?.remainingInKurus ?? posSubtotal;

  const selectedPartialItems = useMemo(() => {
    if (!activeSession) return [];
    return activeSession.items
      .map((item) => {
        const qty = Math.min(
          item.unpaidQuantity,
          Math.max(0, selectedPayQuantities[item.id] ?? 0),
        );
        return { item, qty, lineTotal: qty * item.unitPriceInKurus };
      })
      .filter((entry) => entry.qty > 0);
  }, [activeSession, selectedPayQuantities]);

  const selectedItemsGrossKurus = useMemo(
    () => selectedPartialItems.reduce((sum, entry) => sum + entry.lineTotal, 0),
    [selectedPartialItems],
  );
  const selectedItemsTotalCount = useMemo(
    () => selectedPartialItems.reduce((sum, entry) => sum + entry.qty, 0),
    [selectedPartialItems],
  );
  const partialAmountGrossKurus = Math.min(
    posRemaining,
    Math.max(0, Math.round((Number(partialAmountTl.replace(",", ".")) || 0) * 100)),
  );

  const activeGrossTargetKurus =
    settlementMode === "items"
      ? selectedItemsGrossKurus
      : settlementMode === "amount"
        ? partialAmountGrossKurus
        : posRemaining;

  const effectiveDiscountKurus = Math.min(activeGrossTargetKurus, discountKurus);
  const payableKurus = Math.max(0, activeGrossTargetKurus - effectiveDiscountKurus);
  const fullRemainingPayableKurus = Math.max(0, posRemaining - Math.min(posRemaining, discountKurus));
  const cashTenderedKurus = Math.max(0, Math.round((Number(cashTenderedTl.replace(",", ".")) || 0) * 100));
  const changeKurus = cashTenderedKurus > payableKurus ? cashTenderedKurus - payableKurus : 0;
  const splitCashKurus = Math.max(0, Math.round((Number(splitCashTl.replace(",", ".")) || 0) * 100));
  const splitCardKurus = Math.max(0, Math.round((Number(splitCardTl.replace(",", ".")) || 0) * 100));

  const sortedSessionItems = useMemo(() => {
    if (!activeSession) return [];
    // Keep unpaid / partially paid items at top, fully paid items neatly at bottom
    return [...activeSession.items].sort((a, b) => {
      const aDone = a.unpaidQuantity === 0 ? 1 : 0;
      const bDone = b.unpaidQuantity === 0 ? 1 : 0;
      return aDone - bDone;
    });
  }, [activeSession]);

  // Real-time Customer Display sync (2nd monitor on POS PC)
  useEffect(() => {
    if (staffMode) return;
    if (!selectedTable) {
      if (Date.now() >= paidHoldUntilRef.current) {
        publishCustomerDisplayState({ mode: "idle", updatedAt: Date.now() });
      }
      return;
    }

    // If cashier is actively selecting items or entering split share for one guest, show THAT guest's sub-bill on Screen 2!
    if (activeSession && settlementMode === "items" && selectedPartialItems.length > 0) {
      paidHoldUntilRef.current = 0;
      const total = Math.max(0, selectedItemsGrossKurus - effectiveDiscountKurus);
      const cashChange = cashTenderedKurus > total ? cashTenderedKurus - total : 0;
      publishCustomerDisplayState({
        mode: "checkout",
        sourceLabel: `${selectedTable.name} · Ayrı Ödeme`,
        customerName: activeSession.customerName ?? null,
        items: selectedPartialItems.map(({ item, qty, lineTotal }) => ({
          productName: item.productName,
          quantity: qty,
          unitPriceInKurus: item.unitPriceInKurus,
          lineTotalInKurus: lineTotal,
        })),
        subtotalInKurus: selectedItemsGrossKurus,
        discountInKurus: effectiveDiscountKurus,
        totalInKurus: total,
        paymentMethod,
        cashTenderedInKurus: cashTenderedKurus,
        changeInKurus: cashChange,
        splitCashInKurus: splitCashKurus,
        splitCardInKurus: splitCardKurus,
        updatedAt: Date.now(),
      });
      return;
    }

    if (activeSession && settlementMode === "amount" && partialAmountGrossKurus > 0) {
      paidHoldUntilRef.current = 0;
      const total = Math.max(0, partialAmountGrossKurus - effectiveDiscountKurus);
      const cashChange = cashTenderedKurus > total ? cashTenderedKurus - total : 0;
      publishCustomerDisplayState({
        mode: "checkout",
        sourceLabel: `${selectedTable.name} · ${partialSplitLabel || "Kısmi Ödeme"}`,
        customerName: activeSession.customerName ?? null,
        items: [
          {
            productName: partialSplitLabel || "Kısmi Hesap Payı",
            quantity: 1,
            unitPriceInKurus: partialAmountGrossKurus,
            lineTotalInKurus: partialAmountGrossKurus,
          },
        ],
        subtotalInKurus: partialAmountGrossKurus,
        discountInKurus: effectiveDiscountKurus,
        totalInKurus: total,
        paymentMethod,
        cashTenderedInKurus: cashTenderedKurus,
        changeInKurus: cashChange,
        splitCashInKurus: splitCashKurus,
        splitCardInKurus: splitCardKurus,
        updatedAt: Date.now(),
      });
      return;
    }

    const posItems = (activeSession?.items ?? []).filter((i) => i.unpaidQuantity > 0);
    const qrItems = selectedTable.onlineOrders.flatMap((o) => o.items);
    const combinedItems = [
      ...posItems.map((i) => ({
        productName: i.productName,
        quantity: i.unpaidQuantity,
        unitPriceInKurus: i.unitPriceInKurus,
        lineTotalInKurus: i.unpaidLineTotalInKurus,
      })),
      ...qrItems.map((i) => ({
        productName: `${i.productName} (QR)`,
        quantity: i.quantity,
        unitPriceInKurus: i.unitPriceInKurus,
        lineTotalInKurus: i.lineTotalInKurus,
      })),
    ];

    if (combinedItems.length === 0 && posRemaining <= 0) {
      if (Date.now() >= paidHoldUntilRef.current) {
        publishCustomerDisplayState({ mode: "idle", updatedAt: Date.now() });
      }
      return;
    }

    paidHoldUntilRef.current = 0;
    const qrSubtotal = selectedTable.onlineOrders.reduce((s, o) => s + o.totalInKurus, 0);
    const subtotal = posRemaining + qrSubtotal;
    const clampedDisc = Math.min(subtotal, discountKurus);
    const total = Math.max(0, subtotal - clampedDisc);
    const cashChange = cashTenderedKurus > total ? cashTenderedKurus - total : 0;

    publishCustomerDisplayState({
      mode: "checkout",
      sourceLabel:
        selectedTable.code === "KASA"
          ? "Ayakta / Hızlı Satış"
          : posSettled > 0
            ? `${selectedTable.name} · Kalan Hesap`
            : `${selectedTable.name} · ${selectedTable.zone}`,
      customerName: activeSession?.customerName ?? null,
      items:
        combinedItems.length > 0
          ? combinedItems
          : [
              {
                productName: "Kalan Masa Bakiyesi",
                quantity: 1,
                unitPriceInKurus: posRemaining,
                lineTotalInKurus: posRemaining,
              },
            ],
      subtotalInKurus: subtotal,
      discountInKurus: clampedDisc,
      totalInKurus: total,
      paymentMethod: activeSession ? paymentMethod : null,
      cashTenderedInKurus: cashTenderedKurus,
      changeInKurus: cashChange,
      splitCashInKurus: splitCashKurus,
      splitCardInKurus: splitCardKurus,
      updatedAt: Date.now(),
    });
  }, [
    staffMode,
    selectedTable,
    activeSession,
    posRemaining,
    posSettled,
    settlementMode,
    selectedPartialItems,
    selectedItemsGrossKurus,
    partialAmountGrossKurus,
    partialSplitLabel,
    discountKurus,
    effectiveDiscountKurus,
    paymentMethod,
    cashTenderedKurus,
    splitCashKurus,
    splitCardKurus,
  ]);

  const kasaTable = useMemo(
    () => snapshot?.tables.find((t) => t.code === "KASA") ?? null,
    [snapshot],
  );

  function openCustomerDisplayWindow() {
    window.open(
      "/musteri-ekrani",
      "bonjCustomerDisplay",
      "width=1180,height=760,menubar=no,toolbar=no,location=no,status=no",
    );
  }

  function addQuickCashAmount(tlToAdd: number) {
    const current = Math.max(0, Number(cashTenderedTl.replace(",", ".")) || 0);
    const next = current + tlToAdd;
    setCashTenderedTl(Number.isInteger(next) ? String(next) : next.toFixed(2));
  }

  const qrTotalKurus = selectedTable
    ? selectedTable.onlineOrders.reduce((s, o) => s + o.totalInKurus, 0)
    : 0;

  return (
    <section className={`admin-pos-wrap ${selectedTable ? "is-terminal-open" : ""}`}>
      {!selectedTable ? (
        <>
          {!staffMode ? (
            <div className="admin-pos-summary">
              <div className="admin-pos-kpi">
                <span>Açık Masalar</span>
                <strong>
                  {snapshot ? `${snapshot.summary.openTables} / ${snapshot.summary.totalTables}` : "—"}
                </strong>
              </div>
              <div className="admin-pos-kpi">
                <span>Açık Adisyon Toplamı</span>
                <strong>{snapshot ? money(snapshot.summary.openTotalInKurus) : "—"}</strong>
              </div>
              <div className="admin-pos-kpi">
                <span>Bugün Nakit</span>
                <strong>{snapshot ? money(snapshot.summary.todayCashInKurus) : "—"}</strong>
              </div>
              <div className="admin-pos-kpi">
                <span>Bugün Kart</span>
                <strong>{snapshot ? money(snapshot.summary.todayCardInKurus) : "—"}</strong>
              </div>
              <div className="admin-pos-kpi">
                <span>Kapanan Masa (Bugün)</span>
                <strong>{snapshot ? snapshot.summary.todayClosedCount : "—"}</strong>
              </div>
            </div>
          ) : (
            <div className="admin-pos-staff-summary">
              <div>
                <span>Açık Masa</span>
                <strong>{snapshot ? `${snapshot.summary.openTables} / ${snapshot.summary.totalTables}` : "—"}</strong>
              </div>
              <div>
                <span>QR Siparişli</span>
                <strong>{snapshot ? snapshot.tables.filter((t) => t.onlineOrders.length > 0).length : "—"}</strong>
              </div>
            </div>
          )}

          <div className="admin-pos-toolbar">
            <div className="admin-pos-filters-group">
              <div className="admin-pos-zones">
                {zones.map((z) => (
                  <button
                    key={z}
                    type="button"
                    className={zoneFilter === z ? "is-current" : ""}
                    onClick={() => setZoneFilter(z)}
                  >
                    {z === "all"
                      ? `Tüm Bölgeler (${snapshot?.summary.totalTables ?? 0})`
                      : `${z} (${zoneCounts.get(z) ?? 0})`}
                  </button>
                ))}
              </div>
              <div className="admin-pos-zones">
                {(
                  [
                    ["all", "Hepsi"],
                    ["open", "Açık"],
                    ["free", "Boş"],
                    ["qr", "QR Sipariş"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={statusFilter === key ? "is-current" : ""}
                    onClick={() => setStatusFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="admin-pos-toolbar-actions">
              {kasaTable && (
                <button
                  type="button"
                  className="admin-pos-quick-sale-btn"
                  onClick={() => {
                    setZoneFilter("all");
                    setStatusFilter("all");
                    handleSelectTable(kasaTable);
                  }}
                >
                  Ayakta / Hızlı Satış
                </button>
              )}
              {!staffMode && (
                <button type="button" onClick={openCustomerDisplayWindow}>
                  Müşteri Ekranı
                </button>
              )}
              {!staffMode && onOpenHardware && (
                <button
                  type="button"
                  className={`admin-pos-hw-btn ${bridgeConnected ? "is-connected" : ""}`}
                  onClick={onOpenHardware}
                  title="Ekran ve yazıcı ayarları"
                >
                  <i aria-hidden="true" /> Donanım / Yazıcılar
                </button>
              )}
              {!staffMode && (
                <button type="button" onClick={() => setShowAddTable((v) => !v)}>
                  {showAddTable ? "Vazgeç" : "+ Masa Ekle"}
                </button>
              )}
              {snapshot && snapshot.recentClosed.length > 0 && (
                <button type="button" onClick={() => setShowHistoryModal(true)}>
                  Son Kapananlar ({snapshot.recentClosed.length})
                </button>
              )}
              <button type="button" onClick={() => void loadSnapshot()}>
                Yenile
              </button>
            </div>
          </div>

          {error && <p className="admin-pos-error" role="alert">{error}</p>}
          {notice && <p className="admin-pos-notice" role="status">{notice}</p>}

          {showAddTable && (
            <form className="admin-pos-add-table-form" onSubmit={handleCreateTable}>
              <input
                type="text"
                placeholder="Masa Adı (Örn: Teras 1)"
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
                required
              />
              <input
                type="text"
                placeholder="Kodu (Örn: T1)"
                value={newTableCode}
                onChange={(e) => setNewTableCode(e.target.value)}
              />
              <input
                type="text"
                placeholder="Bölge (Salon / Bahçe / Teras)"
                value={newTableZone}
                onChange={(e) => setNewTableZone(e.target.value)}
              />
              <input
                type="number"
                min={1}
                max={30}
                placeholder="Kapasite"
                value={newTableCap}
                onChange={(e) => setNewTableCap(e.target.value)}
              />
              <button type="submit" disabled={busy}>Kaydet</button>
            </form>
          )}

          <div className="admin-pos-grid">
            {loading ? (
              <p className="admin-pos-empty">Masalar yükleniyor…</p>
            ) : visibleTables.length === 0 ? (
              <p className="admin-pos-empty">Bu filtreye uyan masa bulunamadı.</p>
            ) : (
              visibleTables.map((table) => {
                const isOpen = table.activeSession !== null;
                const hasQr = table.onlineOrders.length > 0;
                const settledKurus = table.activeSession?.settledInKurus ?? 0;
                const remainingKurus =
                  (table.activeSession?.remainingInKurus ?? 0) +
                  table.onlineOrders.reduce((s, o) => s + o.totalInKurus, 0);
                const cardKitchenTickets = table.activeSession?.kitchenTickets ?? [];
                const cardPendingKitchen = table.activeSession
                  ? table.activeSession.items.reduce((sum, item) => {
                      const stationOn =
                        item.prepStation === "counter"
                          ? counterOrderSlipsEnabled
                          : kitchenOrderSlipsEnabled;
                      if (!stationOn) return sum;
                      return sum + Math.max(0, item.quantity - (item.kitchenSentQuantity ?? 0));
                    }, 0)
                  : 0;

                return (
                  <div
                    key={table.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectTable(table)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleSelectTable(table);
                      }
                    }}
                    className={`admin-pos-table-card ${isOpen ? "is-open" : "is-free"} ${hasQr ? "has-qr" : ""}`}
                  >
                    <div className="admin-pos-table-card-inner">
                      <div className="admin-pos-table-head">
                        <span className="admin-pos-table-zone">{table.zone}</span>
                        <span className="admin-pos-table-badge">
                          {isOpen ? "Açık" : hasQr ? "QR" : "Boş"}
                        </span>
                      </div>
                      <strong className="admin-pos-table-name" title={table.name}>{table.name}</strong>
                      <div className="admin-pos-table-meta">
                        {table.activeSession ? (
                          <>
                            <span className="admin-pos-timer">
                              ⏱ {formatCompactDuration(table.activeSession.openedAt, nowMs)}
                            </span>
                            <span className="admin-pos-guests">
                              {table.activeSession.guestCount} kişi
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="admin-pos-guests">{table.capacity} kişilik</span>
                            <span className="admin-pos-status-hint">
                              {hasQr ? `${table.onlineOrders.length} QR` : "Hazır"}
                            </span>
                          </>
                        )}
                      </div>
                      {(cardKitchenTickets.length > 0 || cardPendingKitchen > 0) && (
                        <div className="admin-pos-table-kitchen-row">
                          {cardKitchenTickets.length > 0 && (
                            <button
                              type="button"
                              className="admin-pos-table-kitchen-pill"
                              onClick={(e) => {
                                e.stopPropagation();
                                setKitchenModalTableId(table.id);
                              }}
                              title="Mutfağa gönderilen fişleri ve ürünleri gör"
                            >
                              Mutfak: {cardKitchenTickets.length} fiş
                            </button>
                          )}
                          {cardPendingKitchen > 0 && (
                            <span className="admin-pos-table-kitchen-pending">
                              +{cardPendingKitchen} yeni
                            </span>
                          )}
                        </div>
                      )}
                      <div className="admin-pos-table-total">
                        {isOpen || hasQr ? (
                          <>
                            <strong>{money(remainingKurus)}</strong>
                            {settledKurus > 0 ? (
                              <small className="admin-pos-card-paid-pill">
                                Ödenen: {money(settledKurus)}
                              </small>
                            ) : hasQr ? (
                              <small>QR ({table.onlineOrders.length})</small>
                            ) : null}
                          </>
                        ) : (
                          <span className="admin-pos-table-idle">Sipariş yok</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <div className="admin-pos-terminal">
          <header className="admin-pos-terminal-bar">
            <div className="admin-pos-terminal-left">
              <button
                type="button"
                className="admin-pos-back-btn"
                onClick={() => setSelectedTableId(null)}
              >
                ← Masalar
              </button>
              <div className="admin-pos-terminal-title">
                <div className="admin-pos-terminal-badges">
                  <span className="admin-pos-drawer-zone">{selectedTable.zone} · {selectedTable.code}</span>
                  <span className={`admin-pos-state-pill ${activeSession ? "is-open" : "is-free"}`}>
                    {activeSession ? "Açık Adisyon" : "Boş Masa"}
                  </span>
                  {activeSession && (
                    <span className="admin-pos-time-pill">
                      ⏱ {formatDuration(activeSession.openedAt, nowMs)}
                    </span>
                  )}
                </div>
                <h3>{selectedTable.name}</h3>
              </div>
            </div>

            <div className="admin-pos-terminal-actions">
              {anyOrderSlipsEnabled && (
                <button
                  type="button"
                  className={`admin-pos-tool-btn ${showSpecialKitchenBox ? "is-active" : ""}`}
                  onClick={() => setShowSpecialKitchenBox((v) => !v)}
                >
                  Özel Sipariş / Not
                </button>
              )}
              {activeSession ? (
                <>
                  <div className="admin-pos-guest-stepper">
                    <span>Kişi:</span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleUpdateSessionMeta({
                          guestCount: Math.max(1, activeSession.guestCount - 1),
                        })
                      }
                      disabled={busy || activeSession.guestCount <= 1}
                    >
                      −
                    </button>
                    <strong>{activeSession.guestCount}</strong>
                    <button
                      type="button"
                      onClick={() =>
                        void handleUpdateSessionMeta({
                          guestCount: activeSession.guestCount + 1,
                        })
                      }
                      disabled={busy}
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className={`admin-pos-tool-btn ${showTableTools ? "is-active" : ""}`}
                    onClick={() => setShowTableTools((v) => !v)}
                  >
                    Not / Taşı
                  </button>
                  {waitingCounterTicket && waitingCounterSeconds > 0 && (
                    <button
                      type="button"
                      className="admin-pos-tool-btn is-kitchen-pending"
                      disabled={busy}
                      onClick={async () => {
                        if (!selectedTable || busy) return;
                        setBusy(true);
                        setError("");
                        try {
                          await sendDeltaToKitchen(selectedTable.id, {
                            flushPendingOnly: true,
                            prepStation: "counter",
                            forcePrintNotice: true,
                          });
                          await loadSnapshot();
                        } catch (err) {
                          setError(
                            err instanceof Error ? err.message : "Tezgah fişi gönderilemedi.",
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Tezgah Birleşiyor ({waitingCounterSeconds} sn) · Şimdi Yazdır
                    </button>
                  )}
                  {anyOrderSlipsEnabled && activeSession.items.length > 0 && (
                    <button
                      type="button"
                      className={`admin-pos-tool-btn ${
                        pendingKitchenCount > 0 ? "is-kitchen-pending" : "is-kitchen-sent"
                      }`}
                      disabled={busy}
                      onClick={() => void handleSendPendingToKitchen()}
                    >
                      {pendingKitchenCount > 0
                        ? `Mutfağa Gönder (${pendingKitchenCount} yeni)`
                        : "Tümü Gönderildi ✓"}
                    </button>
                  )}
                  {kitchenTickets.length > 0 && (
                    <button
                      type="button"
                      className="admin-pos-tool-btn is-kitchen-sent"
                      onClick={() => setKitchenModalTableId(selectedTable.id)}
                    >
                      Mutfak Fişleri ({kitchenTickets.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="admin-pos-tool-btn"
                    onClick={() =>
                      openReceiptPreview({
                        tableName: selectedTable.name,
                        tableZone: selectedTable.zone,
                        openedAt: activeSession.openedAt,
                        closedAt: null,
                        guestCount: activeSession.guestCount,
                        customerName: activeSession.customerName,
                        note: sessionNoteDraft.trim() || null,
                        items: activeSession.items,
                        subtotalInKurus: posSubtotal,
                        discountInKurus: discountKurus,
                        totalInKurus: payableKurus,
                        paymentMethod: null,
                      })
                    }
                  >
                    Fiş Önizle <UiIcon name="arrow-up-right" />
                  </button>
                </>
              ) : !staffMode ? (
                <>
                  <button
                    type="button"
                    className="admin-pos-tool-btn"
                    onClick={() => void handleOpenTable()}
                    disabled={busy}
                  >
                    Boş Masa Aç
                  </button>
                  <button
                    type="button"
                    className="admin-pos-delete-table-btn"
                    onClick={() => void handleDeleteTable(selectedTable)}
                    disabled={busy}
                  >
                    Masayı Kaldır
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="admin-pos-tool-btn"
                  onClick={() => void handleOpenTable()}
                  disabled={busy}
                >
                  Boş Masa Aç
                </button>
              )}
            </div>
          </header>

          {error && <p className="admin-pos-error" role="alert">{error}</p>}
          {notice && <p className="admin-pos-notice" role="status">{notice}</p>}

          {showSpecialKitchenBox && (
            <form className="admin-pos-special-kitchen-box" onSubmit={handleSpecialKitchenSubmit}>
              <div className="admin-pos-special-kitchen-head">
                <strong>Mutfağa Özel Sipariş / Müşteri Tercihi Gönder</strong>
                <small>
                  Tutar girerseniz adisyona da eklenir; sadece mutfak talimatı / not için tutarı boş bırakın.
                </small>
              </div>
              <div className="admin-pos-special-kitchen-fields">
                <input
                  type="text"
                  placeholder="Özel sipariş adı (Örn: Glutensiz brownie / Yarım porsiyon pizza)"
                  value={specialKitchenText}
                  onChange={(e) => setSpecialKitchenText(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="Müşteri tercihi / not (Örn: az tuzlu, bol yağlı, az pişmiş)"
                  value={specialKitchenNote}
                  onChange={(e) => setSpecialKitchenNote(e.target.value)}
                />
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Tutar ₺ (opsiyonel)"
                  value={specialKitchenPrice}
                  onChange={(e) => setSpecialKitchenPrice(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={busy || (!specialKitchenText.trim() && !specialKitchenNote.trim())}
                >
                  Mutfağa Gönder
                </button>
              </div>
              <div className="admin-pos-quick-note-chips" role="group" aria-label="Hızlı mutfak tercihleri">
                {QUICK_KITCHEN_NOTES.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() =>
                      setSpecialKitchenNote((prev) =>
                        prev.trim() ? `${prev.trim()}, ${chip.toLowerCase()}` : chip.toLowerCase(),
                      )
                    }
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            </form>
          )}

          {showTableTools && activeSession && (
            <div className="admin-pos-tools-bar">
              <div className="admin-pos-note-row">
                <input
                  type="text"
                  placeholder="Masa notu (Örn: Doğum günü, pencere kenarı)"
                  value={sessionNoteDraft}
                  onChange={(e) => setSessionNoteDraft(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => void handleUpdateSessionMeta({ note: sessionNoteDraft })}
                  disabled={busy}
                >
                  Not Kaydet
                </button>
              </div>
              <div className="admin-pos-move-row">
                <select
                  value={moveTargetId}
                  onChange={(e) => setMoveTargetId(e.target.value)}
                >
                  <option value="">Masa Taşı: Boş masa seç…</option>
                  {freeTablesForMove.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.zone})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!moveTargetId || busy}
                  onClick={() => void handleMoveTable()}
                >
                  Taşı
                </button>
              </div>
            </div>
          )}

          <div className="admin-pos-mobile-tabs" role="tablist" aria-label="Adisyon görünümü">
            <button
              type="button"
              role="tab"
              aria-selected={mobilePosTab === "menu"}
              className={mobilePosTab === "menu" ? "is-current" : ""}
              onClick={() => setMobilePosTab("menu")}
            >
              Menü ({filteredCatalog.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobilePosTab === "ticket"}
              className={mobilePosTab === "ticket" ? "is-current" : ""}
              onClick={() => setMobilePosTab("ticket")}
            >
              Adisyon ({activeSession?.items.reduce((s, i) => s + i.unpaidQuantity, 0) ?? 0})
              {activeSession ? ` · ${money(fullRemainingPayableKurus)}` : ""}
            </button>
          </div>

          <div className={`admin-pos-terminal-body tab-${mobilePosTab}`}>
            <section className="admin-pos-menu-pane" aria-label="Ürün Menüsü">
              <div className="admin-pos-cat-tabs" role="tablist" aria-label="Kategoriler">
                <button
                  type="button"
                  className={catalogCat === "all" ? "is-current" : ""}
                  onClick={() => setCatalogCat("all")}
                >
                  Tüm Ürünler
                </button>
                {catalogCategories.map(([slug, label]) => (
                  <button
                    key={slug}
                    type="button"
                    className={catalogCat === slug ? "is-current" : ""}
                    onClick={() => setCatalogCat(slug)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="admin-pos-menu-controls">
                <div className="admin-pos-quick-qty" role="group" aria-label="Hızlı adet seçimi">
                  <span>Adet:</span>
                  {([1, 2, 3, 5] as const).map((q) => (
                    <button
                      key={q}
                      type="button"
                      className={Number(addQty) === q ? "is-current" : ""}
                      onClick={() => setAddQty(String(q))}
                    >
                      {q}×
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={addQty}
                    onChange={(e) => setAddQty(e.target.value)}
                    aria-label="Özel adet"
                  />
                </div>
                <div className="admin-pos-menu-search-group">
                  <input
                    type="search"
                    placeholder="Ürün ara…"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                  />
                  <button
                    type="button"
                    className={showCustomItemForm ? "is-active" : ""}
                    onClick={() => setShowCustomItemForm((v) => !v)}
                  >
                    + Özel Kalem
                  </button>
                </div>
                <div className={`admin-pos-pre-note-row ${itemNoteDraft.trim() ? "has-note" : ""}`}>
                  <div className="admin-pos-pre-note-head">
                    <span>Mutfak Notu (Ürüne dokunmadan önce yazın veya seçin)</span>
                    {itemNoteDraft.trim() ? (
                      <button
                        type="button"
                        className="admin-pos-pre-note-clear"
                        onClick={() => setItemNoteDraft("")}
                      >
                        Temizle
                      </button>
                    ) : null}
                  </div>
                  <input
                    type="text"
                    placeholder="Örn: tuzsuz olmalı, az şekerli, sıcak servis…"
                    value={itemNoteDraft}
                    onChange={(e) => setItemNoteDraft(e.target.value)}
                  />
                  <div className="admin-pos-quick-note-chips" role="group" aria-label="Hızlı ürün notları">
                    {QUICK_KITCHEN_NOTES.slice(0, 6).map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() =>
                          setItemNoteDraft((prev) =>
                            prev.trim() ? `${prev.trim()}, ${chip.toLowerCase()}` : chip.toLowerCase(),
                          )
                        }
                      >
                        + {chip}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {showCustomItemForm && (
                <form className="admin-pos-custom-item" onSubmit={handleAddCustomItem}>
                  <input
                    type="text"
                    placeholder="Özel ürün / ikram / açık tutar adı"
                    value={customItemName}
                    onChange={(e) => setCustomItemName(e.target.value)}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Tutar (₺)"
                    value={customItemPrice}
                    onChange={(e) => setCustomItemPrice(e.target.value)}
                  />
                  <button type="submit" disabled={busy}>+ Masaya Ekle</button>
                </form>
              )}

              {addingLabel && (
                <div className="admin-pos-loading-wrap" role="status" aria-live="polite">
                  <div className="admin-pos-loading-bar">
                    <span />
                  </div>
                  <small>{addingLabel}</small>
                </div>
              )}

              <div className="admin-pos-product-grid">
                {filteredCatalog.map((item) => (
                  <button
                    key={item.slug}
                    type="button"
                    className="admin-pos-product-tile"
                    disabled={busy || !item.id}
                    onClick={() => void handleAddMenuItem(item)}
                  >
                    <small>
                      {item.categoryName}
                      {item.prepStation === "counter" ? " · Tezgah" : ""}
                    </small>
                    <span>{item.name}</span>
                    <strong>{item.priceInKurus ? money(item.priceInKurus) : "—"}</strong>
                  </button>
                ))}
              </div>
            </section>

            <aside className="admin-pos-ticket-pane" aria-label="Canlı Adisyon ve Tahsilat">
              {selectedTable.onlineOrders.length > 0 && (
                <div className="admin-pos-qr-box">
                  <div className="admin-pos-qr-head">
                    <strong>QR Masaya Siparişler ({selectedTable.onlineOrders.length})</strong>
                    {onNavigateToOrders && (
                      <button type="button" onClick={onNavigateToOrders}>
                        Siparişlerde Gör
                      </button>
                    )}
                  </div>
                  {selectedTable.onlineOrders.map((ord) => (
                    <div key={ord.id} className="admin-pos-qr-order">
                      <div className="admin-pos-qr-order-top">
                        <div>
                          <b>{ord.orderNumber}</b> · {ord.customerName}
                          <small>
                            {ord.paymentStatus === "paid" ? "Online Ödendi" : "Ödeme Bekliyor"} · {money(ord.totalInKurus)}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="admin-pos-qr-done-btn"
                          onClick={() => void handleMarkQrOrderCompleted(ord.id)}
                          disabled={busy}
                        >
                          Teslim Et
                        </button>
                      </div>
                      <ul>
                        {ord.items.map((it) => (
                          <li key={it.id}>
                            {it.quantity}× {it.productName} — {money(it.lineTotalInKurus)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}

              {!activeSession ? (
                <div className="admin-pos-ticket-empty-state">
                  <div className="admin-pos-open-box">
                    <h4>Yeni Adisyon Başlat</h4>
                    <p className="admin-pos-hint">
                      Soldan herhangi bir ürüne dokunduğunuzda masa otomatik açılır ve ürün eklenir. İsterseniz müşteri bilgisiyle boş masa da açabilirsiniz.
                    </p>
                    <div className="admin-pos-open-fields">
                      <label>
                        <span>Kişi Sayısı</span>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={guestCount}
                          onChange={(e) => setGuestCount(e.target.value)}
                        />
                      </label>
                      <label>
                        <span>Müşteri / Not</span>
                        <input
                          type="text"
                          placeholder="Örn: Deniz Bey"
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      className="admin-pos-primary-btn"
                      onClick={() => void handleOpenTable()}
                      disabled={busy}
                    >
                      Sadece Masa Aç
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="admin-pos-ticket-head">
                    <h4>
                      Adisyon Kalemleri ({activeSession.items.length})
                      {settlementMode === "items" && (
                        <small className="admin-pos-split-hint-badge">Ödenecek ürüne dokunun</small>
                      )}
                    </h4>
                    <div className="admin-pos-ticket-head-right">
                      <span>
                        {activeSession.customerName ? activeSession.customerName : `${activeSession.guestCount} kişi`}
                      </span>
                      {!staffMode && activeSession.items.length > 0 && (
                        <button
                          type="button"
                          className="admin-pos-jump-pay-btn"
                          onClick={() => {
                            const pane = document.querySelector(".admin-pos-settlement");
                            pane?.scrollIntoView({ behavior: "smooth", block: "start" });
                          }}
                        >
                          {money(payableKurus)} · Tahsilat ↓
                        </button>
                      )}
                    </div>
                  </div>

                  {activeSession.payments.length > 0 && (
                    <div className="admin-pos-payments-strip">
                      <button
                        type="button"
                        className="admin-pos-payments-toggle"
                        onClick={() => setShowPaymentsList((v) => !v)}
                      >
                        <span>
                          ✓ {activeSession.payments.length} Kısmi Ödeme Alındı:{" "}
                          <strong>{money(posSettled)}</strong>
                        </span>
                        <small>{showPaymentsList ? "Gizle ▲" : "Detay / Fiş ▼"}</small>
                      </button>
                      {showPaymentsList && (
                        <ul className="admin-pos-payments-list">
                          {activeSession.payments.map((pmt) => (
                            <li key={pmt.id}>
                              <div>
                                <b>#{pmt.paymentNumber} · {posPaymentLabel(pmt.paymentMethod)}</b>
                                <small>
                                  {formatTime(pmt.createdAt)} ·{" "}
                                  {pmt.items.map((it) => `${it.quantity}× ${it.productName}`).join(", ")}
                                </small>
                              </div>
                              <div className="admin-pos-payments-list-right">
                                <strong>{money(pmt.netAmountInKurus)}</strong>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openPartialPaymentReceipt(
                                      selectedTable,
                                      activeSession.openedAt,
                                      activeSession.customerName,
                                      pmt,
                                    )
                                  }
                                >
                                  Fiş
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  <div className="admin-pos-ticket-items">
                    {activeSession.items.length === 0 ? (
                      <p className="admin-pos-empty">
                        Adisyon açık. Soldaki menüden ürün dokunarak ekleyin.
                      </p>
                    ) : (
                      sortedSessionItems.map((item) => {
                        const isCounter = item.prepStation === "counter";
                        const sentQty = Math.min(
                          item.quantity,
                          Math.max(0, item.kitchenSentQuantity ?? 0),
                        );
                        const waitingQty = Math.max(0, item.quantity - sentQty);
                        const allSent = waitingQty === 0 && sentQty > 0;
                        const stationSlipsEnabled = isCounter
                          ? counterOrderSlipsEnabled
                          : kitchenOrderSlipsEnabled;
                        const statusLabel = !stationSlipsEnabled
                          ? null
                          : isCounter
                            ? allSent
                              ? waitingCounterSeconds > 0
                                ? "⏳ Tezgah Birleşiyor"
                                : "✓ Tezgahta"
                              : sentQty > 0
                                ? `${sentQty} tezgahta · ${waitingQty} yeni`
                                : "Tezgah · Bekliyor"
                            : allSent
                              ? "✓ Mutfakta"
                              : sentQty > 0
                                ? `${sentQty} mutfakta · ${waitingQty} yeni`
                                : "Bekliyor";

                        const isFullyPaid = item.unpaidQuantity === 0;
                        const isPartiallyPaid = item.paidQuantity > 0 && item.unpaidQuantity > 0;
                        const isItemSplitMode = !staffMode && settlementMode === "items";
                        const selectedQty = isItemSplitMode
                          ? Math.min(item.unpaidQuantity, Math.max(0, selectedPayQuantities[item.id] ?? 0))
                          : 0;

                        return (
                          <div
                            key={item.id}
                            className={`admin-pos-bill-item ${isFullyPaid ? "is-paid-done" : ""} ${
                              isItemSplitMode && !isFullyPaid ? "is-split-selectable" : ""
                            } ${selectedQty > 0 ? "is-split-selected" : ""}`}
                            onClick={
                              isItemSplitMode && !isFullyPaid
                                ? () => toggleOrIncrementItemSelection(item)
                                : undefined
                            }
                          >
                            <div className="admin-pos-bill-item-info">
                              <strong>
                                {item.productName}
                                {selectedQty > 0 && (
                                  <span className="admin-pos-split-picked-pill">
                                    {selectedQty}× seçildi
                                  </span>
                                )}
                              </strong>
                              <small>
                                {money(item.unitPriceInKurus)} / adet
                                {isPartiallyPaid
                                  ? ` · ${item.paidQuantity}× ödendi, ${item.unpaidQuantity}× kaldı`
                                  : ""}
                              </small>
                              <div className="admin-pos-bill-item-meta">
                                {isFullyPaid ? (
                                  <span className="admin-pos-item-paid-badge is-full">
                                    ✓ Tamamı Ödendi ({item.quantity}×)
                                  </span>
                                ) : isPartiallyPaid ? (
                                  <span className="admin-pos-item-paid-badge is-partial">
                                    {item.paidQuantity}× Ödendi · {item.unpaidQuantity}× Kalan
                                  </span>
                                ) : null}
                                {statusLabel && (
                                  <span
                                    className={`admin-pos-item-kitchen-badge ${
                                      isCounter
                                        ? "is-counter"
                                        : allSent
                                          ? "is-sent"
                                          : "is-pending"
                                    }`}
                                  >
                                    {statusLabel}
                                  </span>
                                )}
                                {item.note && (
                                  <span className="admin-pos-item-note-pill">
                                    Not: {item.note}
                                  </span>
                                )}
                                {!isItemSplitMode && !isFullyPaid && (
                                  <button
                                    type="button"
                                    className="admin-pos-item-note-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (editingNoteItemId === item.id) {
                                        setEditingNoteItemId(null);
                                        setEditingNoteValue("");
                                      } else {
                                        setEditingNoteItemId(item.id);
                                        setEditingNoteValue(item.note ?? "");
                                      }
                                    }}
                                  >
                                    {item.note ? "Not Düzenle" : "+ Mutfak Notu"}
                                  </button>
                                )}
                              </div>
                              {!isItemSplitMode && editingNoteItemId === item.id && (
                                <div
                                  className="admin-pos-item-note-edit"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <input
                                    type="text"
                                    placeholder="Örn: az tuzlu, bol yağlı…"
                                    value={editingNoteValue}
                                    onChange={(e) => setEditingNoteValue(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        void handleSaveItemNote(item.id);
                                      }
                                    }}
                                  />
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleSaveItemNote(item.id, false)}
                                  >
                                    Kaydet
                                  </button>
                                  {sentQty > 0 && editingNoteValue.trim() ? (
                                    <button
                                      type="button"
                                      className="is-send-note"
                                      disabled={busy}
                                      onClick={() => void handleSaveItemNote(item.id, true)}
                                    >
                                      {isCounter
                                        ? "Kaydet & Tezgaha İlet"
                                        : "Kaydet & Mutfağa İlet"}
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingNoteItemId(null);
                                      setEditingNoteValue("");
                                    }}
                                  >
                                    İptal
                                  </button>
                                </div>
                              )}
                            </div>

                            {isItemSplitMode ? (
                              isFullyPaid ? (
                                <span className="admin-pos-split-done-label">Ödendi</span>
                              ) : (
                                <div
                                  className="admin-pos-split-stepper"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={() => setItemSelectionQty(item, selectedQty - 1)}
                                    disabled={busy || selectedQty <= 0}
                                    aria-label={`${item.productName} seçimi azalt`}
                                  >
                                    −
                                  </button>
                                  <span>
                                    {selectedQty}/{item.unpaidQuantity}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setItemSelectionQty(item, selectedQty + 1)}
                                    disabled={busy || selectedQty >= item.unpaidQuantity}
                                    aria-label={`${item.productName} seçimi artır`}
                                  >
                                    +
                                  </button>
                                </div>
                              )
                            ) : (
                              <div className="admin-pos-qty">
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateItemQty(item.id, item.quantity - 1)}
                                  disabled={busy || item.quantity <= item.paidQuantity}
                                  title={
                                    item.paidQuantity > 0 && item.quantity <= item.paidQuantity
                                      ? "Tahsil edilmiş adet silinemez"
                                      : undefined
                                  }
                                  aria-label={`${item.productName} azalt`}
                                >
                                  −
                                </button>
                                <span>{item.quantity}</span>
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateItemQty(item.id, item.quantity + 1)}
                                  disabled={busy}
                                  aria-label={`${item.productName} artır`}
                                >
                                  +
                                </button>
                              </div>
                            )}

                            <b className="admin-pos-bill-line-total">
                              {isItemSplitMode && selectedQty > 0
                                ? money(selectedQty * item.unitPriceInKurus)
                                : isPartiallyPaid
                                  ? money(item.unpaidLineTotalInKurus)
                                  : money(item.lineTotalInKurus)}
                            </b>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {!staffMode && (
                    <div className="admin-pos-settlement">
                      <div className="admin-pos-split-modes" role="tablist" aria-label="Ödeme tipi">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={settlementMode === "full"}
                          className={settlementMode === "full" ? "is-current" : ""}
                          onClick={() => setSettlementMode("full")}
                        >
                          {posSettled > 0 ? "Kalanı Kapat" : "Tek Hesap"}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={settlementMode === "items"}
                          className={settlementMode === "items" ? "is-current" : ""}
                          onClick={() => setSettlementMode("items")}
                        >
                          Ürün Seç (Ayrı Öde)
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={settlementMode === "amount"}
                          className={settlementMode === "amount" ? "is-current" : ""}
                          onClick={() => setSettlementMode("amount")}
                        >
                          Eşit Böl / Tutar
                        </button>
                      </div>

                      {settlementMode === "items" && (
                        <div className="admin-pos-split-bar">
                          <span>
                            {selectedItemsTotalCount > 0
                              ? `${selectedItemsTotalCount} adet seçildi (${money(selectedItemsGrossKurus)})`
                              : "Yukarıdan müşterinin yediği ürünlere dokunun"}
                          </span>
                          {selectedItemsTotalCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setSelectedPayQuantities({})}
                            >
                              Sıfırla
                            </button>
                          )}
                        </div>
                      )}

                      {settlementMode === "amount" && (
                        <div className="admin-pos-equal-split-box">
                          <div className="admin-pos-equal-chips">
                            {(
                              activeSession.guestCount > 4
                                ? [2, 3, 4, activeSession.guestCount]
                                : [2, 3, 4]
                            ).map((ways) => (
                              <button
                                key={ways}
                                type="button"
                                className={
                                  partialSplitLabel === `1/${ways} Eşit Pay` ? "is-current" : ""
                                }
                                onClick={() => applyEqualSplit(ways)}
                              >
                                ÷{ways} Kişi
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => {
                                setPartialAmountTl((posRemaining / 100).toFixed(2));
                                setPartialSplitLabel("Kalan Bakiye");
                              }}
                            >
                              Kalan ({money(posRemaining)})
                            </button>
                          </div>
                          <div className="admin-pos-equal-input-row">
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder="Ödenecek tutar (₺) — Örn: 350"
                              value={partialAmountTl}
                              onChange={(e) => {
                                setPartialAmountTl(e.target.value);
                                setPartialSplitLabel("Kısmi Tutar Ödemesi");
                              }}
                            />
                          </div>
                        </div>
                      )}

                      <div className="admin-pos-payable">
                        <div>
                          <span>
                            {settlementMode === "items"
                              ? "Seçilen Ürünler Tutarı"
                              : settlementMode === "amount"
                                ? "Bu Kişinin Ödeyeceği"
                                : posSettled > 0
                                  ? "Masada Kalan Tutar"
                                  : "Ödenecek Tutar"}
                          </span>
                          <small>
                            Toplam: {money(posSubtotal)}
                            {posSettled > 0 ? ` · Ödenen: ${money(posSettled)} · Kalan: ${money(posRemaining)}` : ""}
                            {effectiveDiscountKurus > 0 ? ` · İndirim −${money(effectiveDiscountKurus)}` : ""}
                          </small>
                        </div>
                        <strong>{money(payableKurus)}</strong>
                      </div>

                      <div className="admin-pos-pay-methods">
                        {(
                          [
                            ["cash", "Nakit"],
                            ["card", "Kredi Kartı"],
                            ["split", "Parçalı"],
                            ["free", "İkram"],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            className={paymentMethod === key ? "is-current" : ""}
                            onClick={() => setPaymentMethod(key)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {paymentMethod === "cash" && (
                        <div className="admin-pos-quick-cash">
                          <button
                            type="button"
                            onClick={() =>
                              setCashTenderedTl((payableKurus / 100).toFixed(2))
                            }
                          >
                            Tam
                          </button>
                          {([50, 100, 200, 500] as const).map((amt) => (
                            <button
                              key={amt}
                              type="button"
                              onClick={() => addQuickCashAmount(amt)}
                            >
                              +{amt}₺
                            </button>
                          ))}
                          {cashTenderedTl && (
                            <button
                              type="button"
                              className="is-clear"
                              onClick={() => setCashTenderedTl("")}
                            >
                              Sil
                            </button>
                          )}
                        </div>
                      )}

                      <div className="admin-pos-pay-inputs">
                        <label>
                          <span>İndirim (₺)</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0.00"
                            value={discountTl}
                            onChange={(e) => setDiscountTl(e.target.value)}
                          />
                        </label>
                        {paymentMethod === "cash" && (
                          <label>
                            <span>Alınan Nakit (₺)</span>
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder="Para üstü…"
                              value={cashTenderedTl}
                              onChange={(e) => setCashTenderedTl(e.target.value)}
                            />
                          </label>
                        )}
                        {paymentMethod === "split" && (
                          <>
                            <label>
                              <span>Nakit (₺)</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="0.00"
                                value={splitCashTl}
                                onChange={(e) => setSplitCashTl(e.target.value)}
                              />
                            </label>
                            <label>
                              <span>Kart (₺)</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="0.00"
                                value={splitCardTl}
                                onChange={(e) => setSplitCardTl(e.target.value)}
                              />
                            </label>
                          </>
                        )}
                      </div>

                      {paymentMethod === "cash" && cashTenderedKurus > 0 && (
                        <div className="admin-pos-change-box">
                          <span>Para Üstü</span>
                          <strong>{money(changeKurus)}</strong>
                        </div>
                      )}

                      {selectedTable.onlineOrders.length > 0 && (
                        <label className="admin-pos-checkbox">
                          <input
                            type="checkbox"
                            checked={closeOnlineOrders}
                            onChange={(e) => setCloseOnlineOrders(e.target.checked)}
                          />
                          <span>QR siparişleri de teslim edildi say</span>
                        </label>
                      )}

                      {settlementMode === "full" ? (
                        <div className="admin-pos-close-actions">
                          <button
                            type="button"
                            className="admin-pos-primary-btn"
                            onClick={() => void handleCloseTable(false)}
                            disabled={busy}
                          >
                            {posSettled > 0 ? "Kalanı Tahsil Et & Kapat" : "Tahsil Et & Kapat"}
                          </button>
                          <button
                            type="button"
                            className="admin-pos-secondary-btn"
                            onClick={() => void handleCloseTable(true)}
                            disabled={busy}
                          >
                            Kapat &amp; Fiş Yazdır
                          </button>
                        </div>
                      ) : (
                        <div className="admin-pos-close-actions">
                          <button
                            type="button"
                            className="admin-pos-primary-btn"
                            onClick={() => void handlePartialPayment(false)}
                            disabled={busy || activeGrossTargetKurus <= 0}
                          >
                            {activeGrossTargetKurus > 0
                              ? `Ayrı Tahsil Et (${money(payableKurus)})`
                              : "Ödenecek Seçin"}
                          </button>
                          <button
                            type="button"
                            className="admin-pos-secondary-btn"
                            onClick={() => void handlePartialPayment(true)}
                            disabled={busy || activeGrossTargetKurus <= 0}
                          >
                            Tahsil Et &amp; Fiş
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </aside>
          </div>
        </div>
      )}

      {showHistoryModal && snapshot && snapshot.recentClosed.length > 0 && (
        <div
          className="admin-pos-receipt-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Son Kapanan Masalar"
          onClick={() => setShowHistoryModal(false)}
        >
          <div className="admin-pos-history-modal" onClick={(e) => e.stopPropagation()}>
            <div className="admin-pos-history-modal-head">
              <h4>Son Kapanan Masalar</h4>
              <button
                type="button"
                className="admin-pos-secondary-btn"
                onClick={() => setShowHistoryModal(false)}
              >
                Kapat
              </button>
            </div>
            <div className="admin-pos-history-list">
              {snapshot.recentClosed.map((s: AdminClosedTableSession) => (
                <div key={s.id} className="admin-pos-history-row">
                  <div>
                    <strong>{s.tableName}</strong>
                    <small>
                      {formatTime(s.openedAt)} → {s.closedAt ? formatTime(s.closedAt) : "—"} · {posPaymentLabel(s.paymentMethod)}
                    </small>
                  </div>
                  <div className="admin-pos-history-right">
                    <b>{money(Math.max(0, s.subtotalInKurus - s.discountInKurus))}</b>
                    <button
                      type="button"
                      onClick={() => {
                        setShowHistoryModal(false);
                        openReceiptPreview({
                          tableName: s.tableName,
                          tableZone: s.tableZone,
                          openedAt: s.openedAt,
                          closedAt: s.closedAt,
                          guestCount: s.guestCount,
                          customerName: s.customerName,
                          note: s.note,
                          items: s.items,
                          subtotalInKurus: s.subtotalInKurus,
                          discountInKurus: s.discountInKurus,
                          totalInKurus: Math.max(0, s.subtotalInKurus - s.discountInKurus),
                          paymentMethod: s.paymentMethod,
                        });
                      }}
                    >
                      Fiş
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {kitchenModalTable && kitchenModalTable.activeSession && (
        <div
          className="admin-pos-receipt-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Mutfağa Gönderilen Fişler"
          onClick={() => setKitchenModalTableId(null)}
        >
          <div className="admin-pos-history-modal" onClick={(e) => e.stopPropagation()}>
            <div className="admin-pos-history-head">
              <div>
                <strong>{kitchenModalTable.name} · Mutfak Fişleri</strong>
                <small>
                  {kitchenModalTable.zone} · Toplam{" "}
                  {kitchenModalTable.activeSession.kitchenTickets.length} mutfak fişi gönderildi
                </small>
              </div>
              <button type="button" onClick={() => setKitchenModalTableId(null)}>
                Kapat
              </button>
            </div>
            <div className="admin-pos-history-list">
              {kitchenModalTable.activeSession.kitchenTickets.length === 0 ? (
                <p className="admin-pos-empty">Henüz mutfağa fiş gönderilmemiş.</p>
              ) : (
                kitchenModalTable.activeSession.kitchenTickets.map((ticket) => (
                  <div key={ticket.id} className="admin-pos-kitchen-ticket-card">
                    <div className="admin-pos-kitchen-ticket-head">
                      <div>
                        <strong>
                          {ticket.prepStation === "counter" ? "Tezgah Fişi" : "Mutfak Fişi"} #
                          {ticket.ticketNumber}
                        </strong>
                        <small>
                          {" · "}
                          {formatTime(ticket.createdAt)} · {ticket.actorName}
                        </small>
                      </div>
                      {!staffMode &&
                        bridgeConnected &&
                        Boolean(
                          ticket.prepStation === "counter"
                            ? hwSettings?.cashierPrinterName
                            : hwSettings?.kitchenPrinterName,
                        ) && (
                        <button
                          type="button"
                          className="admin-pos-tool-btn"
                          onClick={() =>
                            void printKitchenTicketDirect(
                              kitchenModalTable,
                              ticket,
                              kitchenModalTable.activeSession,
                            )
                          }
                        >
                          Tekrar Yazdır
                        </button>
                      )}
                    </div>
                    <ul className="admin-pos-kitchen-ticket-items">
                      {ticket.items.map((it, idx) => (
                        <li key={idx}>
                          <b>{it.quantity}×</b> {it.productName}
                          {it.note && <span>[Not: {it.note}]</span>}
                        </li>
                      ))}
                    </ul>
                    {ticket.note && (
                      <div className="admin-pos-kitchen-ticket-note">
                        <strong>Genel Not:</strong> {ticket.note}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {previewReceipt && (
        <div
          className="admin-pos-receipt-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Masa Adisyon Fişi"
          onClick={closeReceiptPreview}
        >
          <div className="admin-pos-receipt-modal" onClick={(e) => e.stopPropagation()}>
            <div className="admin-pos-receipt-paper">
              <div className="admin-pos-receipt-head">
                <BrandLogo className="admin-pos-receipt-logo" alt="Bonj Cake Story" />
                <span>MASA ADİSYON FİŞİ</span>
              </div>
              <div className="admin-pos-receipt-title">
                <small>{previewReceipt.tableZone}</small>
                <strong>{previewReceipt.tableName}</strong>
                <time>{formatDateTime(previewReceipt.closedAt ?? previewReceipt.openedAt)}</time>
              </div>
              <dl className="admin-pos-receipt-meta">
                <div><dt>Açılış</dt><dd>{formatTime(previewReceipt.openedAt)}</dd></div>
                {previewReceipt.closedAt && (
                  <div><dt>Kapanış</dt><dd>{formatTime(previewReceipt.closedAt)}</dd></div>
                )}
                <div><dt>Kişi</dt><dd>{previewReceipt.guestCount}</dd></div>
                {previewReceipt.customerName && (
                  <div><dt>Müşteri</dt><dd>{previewReceipt.customerName}</dd></div>
                )}
                <div><dt>Ödeme</dt><dd>{posPaymentLabel(previewReceipt.paymentMethod)}</dd></div>
              </dl>
              <table className="admin-pos-receipt-table">
                <thead>
                  <tr>
                    <th>Adet</th>
                    <th>Ürün</th>
                    <th>Tutar</th>
                  </tr>
                </thead>
                <tbody>
                  {previewReceipt.items.map((item, idx) => (
                    <tr key={idx}>
                      <td>{item.quantity}×</td>
                      <td>
                        {item.productName}
                        <small>{money(item.unitPriceInKurus)}</small>
                      </td>
                      <td>{money(item.lineTotalInKurus)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  {previewReceipt.discountInKurus > 0 && (
                    <tr>
                      <th colSpan={2}>İndirim</th>
                      <td>−{money(previewReceipt.discountInKurus)}</td>
                    </tr>
                  )}
                  <tr>
                    <th colSpan={2}>TOPLAM</th>
                    <td><strong>{money(previewReceipt.totalInKurus)}</strong></td>
                  </tr>
                </tfoot>
              </table>
              {previewReceipt.note && (
                <div className="admin-pos-receipt-note">
                  <span>Not:</span> {previewReceipt.note}
                </div>
              )}
              <div className="admin-pos-receipt-foot">
                <small>Bonj Cake Story · Afiyet olsun</small>
              </div>
            </div>
            <div className="admin-pos-receipt-actions">
              <button
                type="button"
                className="admin-pos-primary-btn"
                onClick={() => {
                  if (previewReceipt) {
                    void printReceiptSmart(previewReceipt, "cashier");
                  } else {
                    window.print();
                  }
                }}
              >
                Yazdır (Kasa / 80mm)
              </button>
              <button type="button" className="admin-pos-secondary-btn" onClick={closeReceiptPreview}>
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

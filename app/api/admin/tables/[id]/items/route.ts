import { and, eq, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  cafeTables,
  menuItems,
  tableKitchenTickets,
  tableSessionItems,
  tableSessions,
} from "@/db/schema";
import {
  ensureKitchenSchemaReady,
  upsertCounterBatchTicket,
  type AdminKitchenTicketItem,
  type AdminTableKitchenTicket,
} from "@/lib/admin-tables";
import { getPosHardwareSettings } from "@/lib/pos-hardware";
import { getTableOperator, logTableActivity, staffRoleLabel } from "@/lib/staff-auth";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const operator = await getTableOperator();
  if (!operator) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  const { id } = await context.params;
  const tableId = Number(id);
  if (!Number.isInteger(tableId) || tableId < 1) {
    return NextResponse.json({ error: "Masa bulunamadı." }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    menuItemId?: number;
    productName?: string;
    unitPriceInKurus?: number;
    quantity?: number;
    note?: string;
    claimForImmediatePrint?: boolean;
  };

  const quantity = Math.max(1, Math.min(99, Number(body.quantity ?? 1) || 1));
  const note = String(body.note ?? "").trim().slice(0, 180) || null;
  const claimForImmediatePrint = Boolean(body.claimForImmediatePrint);

  await ensureKitchenSchemaReady();
  const hwSettings = await getPosHardwareSettings();
  const db = getDb();

  const [table] = await db
    .select({ id: cafeTables.id, name: cafeTables.name, zone: cafeTables.zone })
    .from(cafeTables)
    .where(and(eq(cafeTables.id, tableId), eq(cafeTables.isActive, true)))
    .limit(1);

  if (!table) {
    return NextResponse.json({ error: "Masa bulunamadı." }, { status: 404 });
  }

  let resolvedName = String(body.productName ?? "").trim().slice(0, 120);
  let resolvedPrice = Math.max(0, Math.round(Number(body.unitPriceInKurus ?? 0) || 0));
  let resolvedMenuItemId: number | null = null;
  let resolvedPrepStation: "kitchen" | "counter" = "kitchen";

  if (body.menuItemId) {
    const [menuItem] = await db
      .select({
        id: menuItems.id,
        name: menuItems.name,
        priceInKurus: menuItems.priceInKurus,
        prepStation: menuItems.prepStation,
      })
      .from(menuItems)
      .where(eq(menuItems.id, Number(body.menuItemId)))
      .limit(1);

    if (!menuItem) {
      return NextResponse.json({ error: "Menü ürünü bulunamadı." }, { status: 404 });
    }
    resolvedMenuItemId = menuItem.id;
    resolvedName = menuItem.name;
    resolvedPrice = menuItem.priceInKurus ?? 0;
    resolvedPrepStation = menuItem.prepStation === "counter" ? "counter" : "kitchen";
  } else if (!resolvedName) {
    return NextResponse.json({ error: "Ürün adı veya menü ürünü zorunludur." }, { status: 400 });
  }

  // Ensure open session exists (auto-open on first item add)
  let [session] = await db
    .select()
    .from(tableSessions)
    .where(and(eq(tableSessions.tableId, tableId), eq(tableSessions.status, "open")))
    .limit(1);

  if (!session) {
    const [createdSession] = await db
      .insert(tableSessions)
      .values({
        tableId,
        status: "open",
        guestCount: 2,
        openedAt: new Date(),
      })
      .returning();
    session = createdSession;
  }

  const shouldAutoCreatePrepTicket =
    resolvedPrepStation === "counter"
      ? Boolean(hwSettings.autoPrintCounterOnOrder)
      : Boolean(hwSettings.autoPrintKitchenOnOrder);
  const targetPrinterConfigured =
    resolvedPrepStation === "counter"
      ? Boolean(hwSettings.cashierPrinterName)
      : Boolean(hwSettings.kitchenPrinterName);
  const shouldClaimNow = claimForImmediatePrint && targetPrinterConfigured;

  async function createImmediateKitchenTicket(
    itemId: number,
    deltaQty: number,
    itemNote: string | null,
  ): Promise<AdminTableKitchenTicket> {
    const existingTickets = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(tableKitchenTickets)
      .where(eq(tableKitchenTickets.sessionId, session.id));
    const nextTicketNumber = (existingTickets[0]?.count ?? 0) + 1;
    const ticketItems: AdminKitchenTicketItem[] = [
      {
        itemId,
        productName: resolvedName,
        quantity: deltaQty,
        note: itemNote,
      },
    ];
    const now = new Date();
    const [createdTicket] = await db
      .insert(tableKitchenTickets)
      .values({
        tableId,
        sessionId: session.id,
        ticketNumber: nextTicketNumber,
        prepStation: "kitchen",
        actorName: operator!.actorName,
        note: null,
        itemsJson: JSON.stringify(ticketItems),
        readyAt: now,
        printClaimedAt: shouldClaimNow ? now : null,
        printedAt: null,
      })
      .returning();

    return {
      id: createdTicket.id,
      tableId: createdTicket.tableId,
      sessionId: createdTicket.sessionId,
      ticketNumber: createdTicket.ticketNumber,
      prepStation: "kitchen",
      actorName: createdTicket.actorName,
      note: createdTicket.note ?? null,
      items: ticketItems,
      readyAt: now.toISOString(),
      printedAt: null,
      createdAt: createdTicket.createdAt.toISOString(),
    };
  }

  const sessionMeta = {
    openedAt: session.openedAt.toISOString(),
    guestCount: session.guestCount,
    customerName: session.customerName ?? null,
    note: session.note ?? null,
  };

  // Merge quantity if identical menuItemId & no note & pos source & not already fully paid
  if (resolvedMenuItemId && !note) {
    const [existingItem] = await db
      .select()
      .from(tableSessionItems)
      .where(
        and(
          eq(tableSessionItems.sessionId, session.id),
          eq(tableSessionItems.menuItemId, resolvedMenuItemId),
          eq(tableSessionItems.source, "pos"),
          isNull(tableSessionItems.note),
          sql`${tableSessionItems.paidQuantity} < ${tableSessionItems.quantity}`,
        ),
      )
      .limit(1);

    if (existingItem) {
      const nextQty = existingItem.quantity + quantity;
      const prevSent = Math.max(0, existingItem.kitchenSentQuantity ?? 0);
      const deltaToPrep = Math.max(1, nextQty - prevSent);
      const [updated] = await db
        .update(tableSessionItems)
        .set({
          quantity: nextQty,
          ...(shouldAutoCreatePrepTicket ? { kitchenSentQuantity: nextQty } : {}),
          updatedAt: new Date(),
        })
        .where(eq(tableSessionItems.id, existingItem.id))
        .returning();

      let ticket: AdminTableKitchenTicket | null = null;
      let queuedCounterTicket: AdminTableKitchenTicket | null = null;
      let counterBatchWaitSeconds: number | null = null;
      let counterBatchMerged = false;

      if (shouldAutoCreatePrepTicket) {
        if (resolvedPrepStation === "counter") {
          const batched = await upsertCounterBatchTicket({
            tableId,
            sessionId: session.id,
            sessionOpenedAt: session.openedAt,
            actorName: operator.actorName,
            itemId: updated.id,
            productName: resolvedName,
            deltaQty: deltaToPrep,
            note: null,
          });
          queuedCounterTicket = batched.ticket;
          counterBatchWaitSeconds = batched.waitSeconds;
          counterBatchMerged = batched.merged;
        } else {
          ticket = await createImmediateKitchenTicket(updated.id, deltaToPrep, null);
        }
      }

      await logTableActivity({
        tableId,
        sessionId: session.id,
        operator,
        action: "add_item",
        summary: `${staffRoleLabel(operator.actorRole)} ${operator.actorName} ${quantity}× ${resolvedName} ekledi.`,
      });

      return NextResponse.json({
        ok: true,
        item: updated,
        prepStation: resolvedPrepStation,
        sessionId: session.id,
        ticket,
        queuedCounterTicket,
        counterBatchWaitSeconds,
        counterBatchMerged,
        table,
        session: sessionMeta,
      });
    }
  }

  const [inserted] = await db
    .insert(tableSessionItems)
    .values({
      sessionId: session.id,
      menuItemId: resolvedMenuItemId,
      productName: resolvedName,
      unitPriceInKurus: resolvedPrice,
      quantity,
      kitchenSentQuantity: shouldAutoCreatePrepTicket ? quantity : 0,
      note,
      source: "pos",
    })
    .returning();

  let ticket: AdminTableKitchenTicket | null = null;
  let queuedCounterTicket: AdminTableKitchenTicket | null = null;
  let counterBatchWaitSeconds: number | null = null;
  let counterBatchMerged = false;

  if (shouldAutoCreatePrepTicket) {
    if (resolvedPrepStation === "counter") {
      const batched = await upsertCounterBatchTicket({
        tableId,
        sessionId: session.id,
        sessionOpenedAt: session.openedAt,
        actorName: operator.actorName,
        itemId: inserted.id,
        productName: resolvedName,
        deltaQty: quantity,
        note,
      });
      queuedCounterTicket = batched.ticket;
      counterBatchWaitSeconds = batched.waitSeconds;
      counterBatchMerged = batched.merged;
    } else {
      ticket = await createImmediateKitchenTicket(inserted.id, quantity, note);
    }
  }

  const noteTag = note ? ` [Not: ${note}]` : "";
  await logTableActivity({
    tableId,
    sessionId: session.id,
    operator,
    action: "add_item",
    summary: `${staffRoleLabel(operator.actorRole)} ${operator.actorName} ${quantity}× ${resolvedName} ekledi.${noteTag}`,
  });

  return NextResponse.json(
    {
      ok: true,
      item: inserted,
      prepStation: resolvedPrepStation,
      sessionId: session.id,
      ticket,
      queuedCounterTicket,
      counterBatchWaitSeconds,
      counterBatchMerged,
      table,
      session: sessionMeta,
    },
    { status: 201 },
  );
}

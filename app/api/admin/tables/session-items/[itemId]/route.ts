import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  menuItems,
  tableKitchenTickets,
  tableSessionItems,
  tableSessions,
} from "@/db/schema";
import {
  ensureKitchenSchemaReady,
  syncPendingUnprintedTicketItem,
  upsertCounterBatchTicket,
} from "@/lib/admin-tables";
import { getPosHardwareSettings } from "@/lib/pos-hardware";
import { getTableOperator, logTableActivity, staffRoleLabel } from "@/lib/staff-auth";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ itemId: string }> },
) {
  const operator = await getTableOperator();
  if (!operator) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  const { itemId } = await context.params;
  const id = Number(itemId);
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Ürün bulunamadı." }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    quantity?: number;
    note?: string;
  };

  await ensureKitchenSchemaReady();
  const db = getDb();
  const [existing] = await db
    .select({
      id: tableSessionItems.id,
      sessionId: tableSessionItems.sessionId,
      productName: tableSessionItems.productName,
      quantity: tableSessionItems.quantity,
      note: tableSessionItems.note,
      paidQuantity: tableSessionItems.paidQuantity,
      kitchenSentQuantity: tableSessionItems.kitchenSentQuantity,
      prepStation: menuItems.prepStation,
      tableId: tableSessions.tableId,
      sessionOpenedAt: tableSessions.openedAt,
    })
    .from(tableSessionItems)
    .innerJoin(tableSessions, eq(tableSessionItems.sessionId, tableSessions.id))
    .leftJoin(menuItems, eq(tableSessionItems.menuItemId, menuItems.id))
    .where(eq(tableSessionItems.id, id))
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Ürün bulunamadı." }, { status: 404 });
  }

  if (body.quantity !== undefined) {
    const qty = Math.round(Number(body.quantity));
    const paidQty = Math.max(0, existing.paidQuantity ?? 0);

    if (paidQty > 0 && qty < paidQty) {
      return NextResponse.json(
        {
          error: `Bu ürünün ${paidQty} adedi tahsil edildiği için adet ${paidQty} altına düşürülemez.`,
        },
        { status: 400 },
      );
    }

    if (qty <= 0) {
      await db.delete(tableSessionItems).where(eq(tableSessionItems.id, id));
      await syncPendingUnprintedTicketItem({
        sessionId: existing.sessionId,
        itemId: id,
        productName: existing.productName,
        removeAll: true,
      });
      await logTableActivity({
        tableId: existing.tableId,
        sessionId: existing.sessionId,
        operator,
        action: "remove_item",
        summary: `${staffRoleLabel(operator.actorRole)} ${operator.actorName} ${existing.productName} ürününü sildi.`,
      });
      return NextResponse.json({ ok: true, deleted: true });
    }

    const clampedQty = Math.min(99, qty);
    const prevSent = Math.max(0, existing.kitchenSentQuantity ?? 0);
    const hwSettings = await getPosHardwareSettings();
    const station = existing.prepStation === "counter" ? "counter" : "kitchen";
    const stationAutoEnabled =
      station === "counter"
        ? Boolean(hwSettings.autoPrintCounterOnOrder)
        : Boolean(hwSettings.autoPrintKitchenOnOrder);
    const isIncreasing = clampedQty > existing.quantity;
    const autoSendDelta = isIncreasing && stationAutoEnabled;
    const nextSentQty = autoSendDelta
      ? clampedQty
      : Math.min(clampedQty, prevSent);

    await db
      .update(tableSessionItems)
      .set({
        quantity: clampedQty,
        kitchenSentQuantity: nextSentQty,
        updatedAt: new Date(),
      })
      .where(eq(tableSessionItems.id, id));

    if (clampedQty < existing.quantity) {
      await syncPendingUnprintedTicketItem({
        sessionId: existing.sessionId,
        itemId: id,
        productName: existing.productName,
        deltaQty: clampedQty - existing.quantity,
      });
    } else if (autoSendDelta) {
      const deltaQty = Math.max(1, clampedQty - prevSent);
      if (station === "counter") {
        await upsertCounterBatchTicket({
          tableId: existing.tableId,
          sessionId: existing.sessionId,
          sessionOpenedAt: existing.sessionOpenedAt,
          actorName: operator.actorName,
          itemId: id,
          productName: existing.productName,
          deltaQty,
          note: existing.note ?? null,
        });
      } else {
        const existingTickets = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(tableKitchenTickets)
          .where(eq(tableKitchenTickets.sessionId, existing.sessionId));
        const nextTicketNumber = (existingTickets[0]?.count ?? 0) + 1;
        const now = new Date();
        await db.insert(tableKitchenTickets).values({
          tableId: existing.tableId,
          sessionId: existing.sessionId,
          ticketNumber: nextTicketNumber,
          prepStation: "kitchen",
          actorName: operator.actorName,
          note: null,
          itemsJson: JSON.stringify([
            {
              itemId: id,
              productName: existing.productName,
              quantity: deltaQty,
              note: existing.note ?? null,
            },
          ]),
          readyAt: now,
          printClaimedAt: null,
          printedAt: null,
        });
      }
    }

    await logTableActivity({
      tableId: existing.tableId,
      sessionId: existing.sessionId,
      operator,
      action: "update_item",
      summary: `${staffRoleLabel(operator.actorRole)} ${operator.actorName} ${existing.productName} adedini ${clampedQty} yaptı.`,
    });
  }

  if (body.note !== undefined) {
    const cleanNote = String(body.note).trim().slice(0, 180) || null;
    await db
      .update(tableSessionItems)
      .set({ note: cleanNote, updatedAt: new Date() })
      .where(eq(tableSessionItems.id, id));
    await syncPendingUnprintedTicketItem({
      sessionId: existing.sessionId,
      itemId: id,
      productName: existing.productName,
      newNote: cleanNote,
    });
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ itemId: string }> },
) {
  const operator = await getTableOperator();
  if (!operator) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  const { itemId } = await context.params;
  const id = Number(itemId);
  if (!Number.isInteger(id) || id < 1) {
    return NextResponse.json({ error: "Ürün bulunamadı." }, { status: 404 });
  }

  await ensureKitchenSchemaReady();
  const db = getDb();
  const [existing] = await db
    .select({
      id: tableSessionItems.id,
      sessionId: tableSessionItems.sessionId,
      productName: tableSessionItems.productName,
      paidQuantity: tableSessionItems.paidQuantity,
      kitchenSentQuantity: tableSessionItems.kitchenSentQuantity,
      tableId: tableSessions.tableId,
    })
    .from(tableSessionItems)
    .innerJoin(tableSessions, eq(tableSessionItems.sessionId, tableSessions.id))
    .where(eq(tableSessionItems.id, id))
    .limit(1);

  if (existing) {
    const paidQty = Math.max(0, existing.paidQuantity ?? 0);
    if (paidQty > 0) {
      return NextResponse.json(
        {
          error: `Bu ürünün ${paidQty} adedi tahsil edildiği için kalem silinemez.`,
        },
        { status: 400 },
      );
    }

    await db.delete(tableSessionItems).where(eq(tableSessionItems.id, id));
    await syncPendingUnprintedTicketItem({
      sessionId: existing.sessionId,
      itemId: id,
      productName: existing.productName,
      removeAll: true,
    });
    await logTableActivity({
      tableId: existing.tableId,
      sessionId: existing.sessionId,
      operator,
      action: "remove_item",
      summary: `${staffRoleLabel(operator.actorRole)} ${operator.actorName} ${existing.productName} ürününü sildi.`,
    });
  }

  return NextResponse.json({ ok: true });
}

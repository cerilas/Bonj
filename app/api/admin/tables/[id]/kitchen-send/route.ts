import { and, asc, eq, inArray, sql } from "drizzle-orm";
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
    itemIds?: number[];
    note?: string;
    customOrderText?: string;
    actorName?: string;
    prepStation?: "kitchen" | "counter";
    flushPendingOnly?: boolean;
    claimForImmediatePrint?: boolean;
  };

  const ticketNote = String(body.note ?? "").trim().slice(0, 300) || null;
  const customOrderText = String(body.customOrderText ?? "").trim().slice(0, 200) || null;
  const explicitStation: "kitchen" | "counter" =
    body.prepStation === "counter" ? "counter" : "kitchen";
  const flushPendingOnly = Boolean(body.flushPendingOnly);
  const claimForImmediatePrint = Boolean(body.claimForImmediatePrint);
  const effectiveActorName =
    operator.actorType === "admin" && typeof body.actorName === "string" && body.actorName.trim()
      ? body.actorName.trim().slice(0, 80)
      : operator.actorName;

  await ensureKitchenSchemaReady();
  const hwSettings = await getPosHardwareSettings();
  const kitchenEnabled = Boolean(hwSettings.autoPrintKitchenOnOrder);
  const counterEnabled = Boolean(hwSettings.autoPrintCounterOnOrder);
  if (!kitchenEnabled && !counterEnabled) {
    return NextResponse.json({
      ok: true,
      nothingPending: true,
      ticket: null,
      tickets: [],
    });
  }
  const db = getDb();

  const [table] = await db
    .select()
    .from(cafeTables)
    .where(and(eq(cafeTables.id, tableId), eq(cafeTables.isActive, true)))
    .limit(1);

  if (!table) {
    return NextResponse.json({ error: "Masa bulunamadı." }, { status: 404 });
  }

  const result = await db.transaction(async (tx) => {
    let [session] = await tx
      .select()
      .from(tableSessions)
      .where(and(eq(tableSessions.tableId, tableId), eq(tableSessions.status, "open")))
      .limit(1);

    if (!session) {
      if (!customOrderText && !ticketNote && !flushPendingOnly) {
        return { error: "Bu masada açık oturum bulunmuyor." as const, status: 400 as const };
      }
      if (flushPendingOnly) {
        return { nothingPending: true as const, session: null };
      }
      const [createdSession] = await tx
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

    // Flush any waiting delayed counter/kitchen tickets on this session immediately
    type FlushedRow = {
      id: number;
      table_id: number;
      session_id: number;
      ticket_number: number;
      prep_station: string | null;
      actor_name: string;
      note: string | null;
      items_json: string;
      created_at: Date | string;
    };
    const now = new Date();
    const pendingRes = await tx.execute(sql`
      select id, table_id, session_id, ticket_number, prep_station, actor_name, note, items_json, created_at
      from table_kitchen_tickets
      where session_id = ${session.id}
        and printed_at is null
        and print_claimed_at is null
        and ready_at is not null
        and ready_at > now()
      order by id asc
      for update skip locked
    `);
    const pendingRows = (
      Array.isArray(pendingRes)
        ? pendingRes
        : Array.isArray((pendingRes as { rows?: unknown[] }).rows)
          ? (pendingRes as { rows: FlushedRow[] }).rows
          : []
    ) as FlushedRow[];

    const flushedTickets: AdminTableKitchenTicket[] = [];
    for (const pr of pendingRows) {
      const st: "kitchen" | "counter" =
        pr.prep_station === "counter" ? "counter" : "kitchen";
      if ((st === "kitchen" && !kitchenEnabled) || (st === "counter" && !counterEnabled)) {
        continue;
      }
      if (flushPendingOnly && body.prepStation && st !== explicitStation) {
        continue;
      }
      const printerConfigured =
        st === "counter"
          ? Boolean(hwSettings.cashierPrinterName)
          : Boolean(hwSettings.kitchenPrinterName);
      const shouldClaim = claimForImmediatePrint && printerConfigured;

      await tx
        .update(tableKitchenTickets)
        .set({
          readyAt: now,
          ...(shouldClaim ? { printClaimedAt: now } : {}),
        })
        .where(eq(tableKitchenTickets.id, Number(pr.id)));

      let parsedItems: AdminKitchenTicketItem[] = [];
      try {
        const raw = JSON.parse(pr.items_json) as unknown;
        if (Array.isArray(raw)) {
          parsedItems = raw as AdminKitchenTicketItem[];
        }
      } catch {
        parsedItems = [];
      }

      flushedTickets.push({
        id: Number(pr.id),
        tableId: Number(pr.table_id),
        sessionId: Number(pr.session_id),
        ticketNumber: Number(pr.ticket_number),
        prepStation: st,
        actorName: pr.actor_name,
        note: pr.note ?? null,
        items: parsedItems,
        readyAt: now.toISOString(),
        printedAt: null,
        createdAt:
          pr.created_at instanceof Date ? pr.created_at.toISOString() : String(pr.created_at),
      });
    }

    if (flushPendingOnly) {
      if (flushedTickets.length === 0) {
        return { nothingPending: true as const, session };
      }
      return {
        nothingPending: false as const,
        session,
        tickets: flushedTickets,
      };
    }

    const sessionItems = await tx
      .select({
        id: tableSessionItems.id,
        productName: tableSessionItems.productName,
        quantity: tableSessionItems.quantity,
        kitchenSentQuantity: tableSessionItems.kitchenSentQuantity,
        note: tableSessionItems.note,
        prepStation: menuItems.prepStation,
      })
      .from(tableSessionItems)
      .leftJoin(menuItems, eq(tableSessionItems.menuItemId, menuItems.id))
      .where(
        filterIdsPredicate(session.id, body.itemIds),
      )
      .orderBy(asc(tableSessionItems.createdAt), asc(tableSessionItems.id));

    const unsentRows = sessionItems.filter((row) => {
      const rowStation = row.prepStation === "counter" ? "counter" : "kitchen";
      const stationAllowed = rowStation === "counter" ? counterEnabled : kitchenEnabled;
      return stationAllowed && row.quantity > Math.max(0, row.kitchenSentQuantity ?? 0);
    });

    const kitchenItems: AdminKitchenTicketItem[] = [];
    const counterItems: AdminKitchenTicketItem[] = [];

    for (const row of unsentRows) {
      const delta = row.quantity - Math.max(0, row.kitchenSentQuantity ?? 0);
      const targetList = row.prepStation === "counter" ? counterItems : kitchenItems;
      targetList.push({
        productName: row.productName,
        quantity: delta,
        note: row.note ?? null,
      });
    }

    if (customOrderText) {
      const stationAllowed = explicitStation === "counter" ? counterEnabled : kitchenEnabled;
      if (stationAllowed) {
        const targetList = explicitStation === "counter" ? counterItems : kitchenItems;
        targetList.push({
          productName: `ÖZEL: ${customOrderText}`,
          quantity: 1,
          note: ticketNote,
        });
      }
    } else if (kitchenItems.length === 0 && counterItems.length === 0 && ticketNote) {
      const stationAllowed = explicitStation === "counter" ? counterEnabled : kitchenEnabled;
      if (stationAllowed) {
        const targetList = explicitStation === "counter" ? counterItems : kitchenItems;
        targetList.push({
          productName: explicitStation === "counter" ? "Tezgah Özel Notu" : "Mutfak Özel Notu",
          quantity: 1,
          note: ticketNote,
        });
      }
    }

    if (kitchenItems.length === 0 && counterItems.length === 0) {
      if (flushedTickets.length > 0) {
        return {
          nothingPending: false as const,
          session,
          tickets: flushedTickets,
        };
      }
      return { nothingPending: true as const, session };
    }

    for (const row of unsentRows) {
      await tx
        .update(tableSessionItems)
        .set({
          kitchenSentQuantity: row.quantity,
          updatedAt: new Date(),
        })
        .where(eq(tableSessionItems.id, row.id));
    }

    const existingTickets = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(tableKitchenTickets)
      .where(eq(tableKitchenTickets.sessionId, session.id));

    let nextTicketNumber = (existingTickets[0]?.count ?? 0) + 1;
    const createdTickets: AdminTableKitchenTicket[] = [];

    const batches: Array<{
      station: "kitchen" | "counter";
      items: AdminKitchenTicketItem[];
    }> = [];
    if (kitchenItems.length > 0) batches.push({ station: "kitchen", items: kitchenItems });
    if (counterItems.length > 0) batches.push({ station: "counter", items: counterItems });

    for (const batch of batches) {
      const printerConfigured =
        batch.station === "counter"
          ? Boolean(hwSettings.cashierPrinterName)
          : Boolean(hwSettings.kitchenPrinterName);
      const shouldClaim = claimForImmediatePrint && printerConfigured;
      const ticketNum = nextTicketNumber++;

      const [ticket] = await tx
        .insert(tableKitchenTickets)
        .values({
          tableId,
          sessionId: session.id,
          ticketNumber: ticketNum,
          prepStation: batch.station,
          actorName: effectiveActorName,
          note: ticketNote,
          itemsJson: JSON.stringify(batch.items),
          readyAt: now,
          printClaimedAt: shouldClaim ? now : null,
          printedAt: null,
        })
        .returning();

      const stationTitle = batch.station === "counter" ? "Tezgah Fişi" : "Mutfak Fişi";
      const itemsPreview = batch.items
        .map((i) => `${i.quantity}× ${i.productName}${i.note ? ` (${i.note})` : ""}`)
        .join(", ");

      await logTableActivity({
        tableId,
        sessionId: session.id,
        operator,
        action: "kitchen_send",
        summary: `${staffRoleLabel(operator.actorRole)} ${operator.actorName} ${stationTitle} #${ticketNum} gönderdi: ${itemsPreview}`,
      });

      createdTickets.push({
        id: ticket.id,
        tableId: ticket.tableId,
        sessionId: ticket.sessionId,
        ticketNumber: ticket.ticketNumber,
        prepStation: batch.station,
        actorName: ticket.actorName,
        note: ticket.note ?? null,
        items: batch.items,
        createdAt: ticket.createdAt.toISOString(),
      });
    }

    return {
      nothingPending: false as const,
      session,
      tickets: [...flushedTickets, ...createdTickets],
    };
  });

  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  if (result.nothingPending) {
    return NextResponse.json({
      ok: true,
      nothingPending: true,
      ticket: null,
      tickets: [],
    });
  }

  return NextResponse.json({
    ok: true,
    nothingPending: false,
    ticket: result.tickets[0] ?? null,
    tickets: result.tickets,
    table: {
      id: table.id,
      name: table.name,
      zone: table.zone,
    },
    session: {
      openedAt: result.session.openedAt.toISOString(),
      guestCount: result.session.guestCount,
      customerName: result.session.customerName ?? null,
      note: result.session.note ?? null,
    },
  });
}

function filterIdsPredicate(sessionId: number, rawIds?: number[]) {
  const valid = Array.isArray(rawIds)
    ? rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (valid.length > 0) {
    return and(eq(tableSessionItems.sessionId, sessionId), inArray(tableSessionItems.id, valid));
  }
  return eq(tableSessionItems.sessionId, sessionId);
}

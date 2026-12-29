import { timingSafeEqual } from "node:crypto";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { menuItems, orderItems, tableKitchenTickets } from "@/db/schema";
import { getCurrentAdmin } from "@/lib/admin-auth";
import { ensureKitchenSchemaReady } from "@/lib/admin-tables";
import { getPosHardwareSettings } from "@/lib/pos-hardware";
import type { LocalReceiptPrintPayload } from "@/lib/pos-hardware-client";

export const dynamic = "force-dynamic";

export type KitchenPrintQueueJob = {
  kind: "ticket" | "order";
  id: number;
  station: "kitchen" | "counter";
  ackKey?: string;
  label: string;
  payload: LocalReceiptPrintPayload;
};

function utf8Json(data: unknown, status = 200) {
  return new NextResponse(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function extractRows<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === "object" && Array.isArray((res as { rows?: unknown[] }).rows)) {
    return (res as { rows: T[] }).rows;
  }
  return [];
}

function safeTokenMatch(expected: string | undefined, provided: string | null): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided.trim(), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function toSafeIds(arr: unknown): number[] {
  if (typeof arr === "number") {
    return Number.isInteger(arr) && arr > 0 ? [arr] : [];
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 50);
}

function parseStationKeys(arr: unknown): Array<{ orderId: number; station: "kitchen" | "counter" }> {
  const list = typeof arr === "string" ? [arr] : Array.isArray(arr) ? arr : [];
  const out: Array<{ orderId: number; station: "kitchen" | "counter" }> = [];
  for (const raw of list.slice(0, 60)) {
    const str = String(raw ?? "");
    const [idPart, stPart] = str.split(":");
    const oid = Number(idPart);
    if (!Number.isInteger(oid) || oid <= 0) continue;
    const station: "kitchen" | "counter" = stPart === "counter" ? "counter" : "kitchen";
    out.push({ orderId: oid, station });
  }
  return out;
}

export async function POST(request: Request) {
  const hwSettings = await getPosHardwareSettings();
  const headerToken = request.headers.get("x-bonj-bridge-token");
  const tokenOk = safeTokenMatch(hwSettings.bridgeToken, headerToken);
  const adminOk = tokenOk ? true : Boolean(await getCurrentAdmin());

  if (!tokenOk && !adminOk) {
    return utf8Json({ error: "Yetkisiz." }, 401);
  }

  await ensureKitchenSchemaReady();
  const db = getDb();

  const body = (await request.json().catch(() => ({}))) as {
    action?: "claim" | "ack";
    printedTicketIds?: unknown;
    printedOrderIds?: unknown;
    printedOrderKeys?: unknown;
    releaseTicketIds?: unknown;
    releaseOrderIds?: unknown;
    releaseOrderKeys?: unknown;
  };

  if (body.action === "ack") {
    const printedTicketIds = toSafeIds(body.printedTicketIds);
    const releaseTicketIds = toSafeIds(body.releaseTicketIds);
    const printedOrderKeys = parseStationKeys(body.printedOrderKeys);
    const releaseOrderKeys = parseStationKeys(body.releaseOrderKeys);
    const legacyPrintedOrderIds = toSafeIds(body.printedOrderIds);
    const legacyReleaseOrderIds = toSafeIds(body.releaseOrderIds);
    const now = new Date();

    if (printedTicketIds.length > 0) {
      await db
        .update(tableKitchenTickets)
        .set({ printedAt: now })
        .where(inArray(tableKitchenTickets.id, printedTicketIds));
    }

    if (releaseTicketIds.length > 0) {
      await db
        .update(tableKitchenTickets)
        .set({ printClaimedAt: null })
        .where(inArray(tableKitchenTickets.id, releaseTicketIds));
    }

    for (const item of printedOrderKeys) {
      await db.execute(sql`
        insert into pos_printed_order_stations (order_id, prep_station, claimed_at, printed_at)
        values (${item.orderId}, ${item.station}, now(), now())
        on conflict (order_id, prep_station) do update
        set printed_at = now()
      `);
    }

    for (const orderId of legacyPrintedOrderIds) {
      await db.execute(sql`
        update pos_printed_order_stations
        set printed_at = now()
        where order_id = ${orderId}
          and claimed_at is not null
          and printed_at is null
      `);
    }

    for (const item of releaseOrderKeys) {
      await db.execute(sql`
        update pos_printed_order_stations
        set claimed_at = null
        where order_id = ${item.orderId}
          and prep_station = ${item.station}
          and printed_at is null
      `);
    }

    for (const orderId of legacyReleaseOrderIds) {
      await db.execute(sql`
        update pos_printed_order_stations
        set claimed_at = null
        where order_id = ${orderId}
          and printed_at is null
      `);
    }

    return utf8Json({ ok: true });
  }

  // Default action: "claim"
  const kitchenOrderPrintEnabled = Boolean(
    hwSettings.autoPrintKitchenOnOrder && hwSettings.kitchenPrinterName,
  );
  const counterOrderPrintEnabled = Boolean(
    hwSettings.autoPrintCounterOnOrder && hwSettings.cashierPrinterName,
  );
  if (!kitchenOrderPrintEnabled && !counterOrderPrintEnabled) {
    return utf8Json({ ok: true, jobs: [] });
  }

  const activeStations: Array<"kitchen" | "counter"> = [];
  if (kitchenOrderPrintEnabled) activeStations.push("kitchen");
  if (counterOrderPrintEnabled) activeStations.push("counter");

  const stationSqlList =
    activeStations.length === 2
      ? sql`('kitchen', 'counter')`
      : activeStations[0] === "counter"
        ? sql`('counter')`
        : sql`('kitchen')`;

  const jobs: KitchenPrintQueueJob[] = [];

  // 1) Atomically claim unprinted table preparation tickets (both Mutfak & Tezgah)
  type ClaimedTicketRow = {
    id: number;
    ticket_number: number;
    prep_station: string | null;
    actor_name: string;
    ticket_note: string | null;
    items_json: string;
    created_at: Date | string;
    table_name: string;
    table_zone: string;
    guest_count: number | null;
    customer_name: string | null;
    session_note: string | null;
  };

  const claimedTicketRes = await db.execute(sql`
    with claimed as (
      select t.id
      from table_kitchen_tickets t
      where t.printed_at is null
        and coalesce(t.prep_station, 'kitchen') in ${stationSqlList}
        and t.created_at > now() - interval '2 hours'
        and (t.ready_at is null or t.ready_at <= now())
        and (t.print_claimed_at is null or t.print_claimed_at < now() - interval '25 seconds')
      order by t.id asc
      limit 8
      for update skip locked
    )
    update table_kitchen_tickets kt
    set print_claimed_at = now()
    from claimed, cafe_tables ct, table_sessions ts
    where kt.id = claimed.id
      and ct.id = kt.table_id
      and ts.id = kt.session_id
    returning
      kt.id,
      kt.ticket_number,
      kt.prep_station,
      kt.actor_name,
      kt.note as ticket_note,
      kt.items_json,
      kt.created_at,
      ct.name as table_name,
      ct.zone as table_zone,
      ts.guest_count,
      ts.customer_name,
      ts.note as session_note
  `);

  const claimedTickets = extractRows<ClaimedTicketRow>(claimedTicketRes).sort(
    (a, b) => Number(a.id) - Number(b.id),
  );

  for (const t of claimedTickets) {
    let parsedItems: Array<{ productName: string; quantity: number; note?: string | null }> = [];
    try {
      const raw = JSON.parse(t.items_json) as unknown;
      if (Array.isArray(raw)) {
        parsedItems = raw as Array<{ productName: string; quantity: number; note?: string | null }>;
      }
    } catch {
      parsedItems = [];
    }

    if (parsedItems.length === 0) {
      await db
        .update(tableKitchenTickets)
        .set({ printedAt: new Date() })
        .where(eq(tableKitchenTickets.id, Number(t.id)));
      continue;
    }

    const station: "kitchen" | "counter" =
      t.prep_station === "counter" ? "counter" : "kitchen";
    const printerName =
      station === "counter" ? hwSettings.cashierPrinterName : hwSettings.kitchenPrinterName;
    const createdAtIso =
      t.created_at instanceof Date ? t.created_at.toISOString() : String(t.created_at);
    const stationLabel = station === "counter" ? "Tezgah Fişi" : "Mutfak Fişi";

    jobs.push({
      kind: "ticket",
      id: Number(t.id),
      station,
      label: `${t.table_name} · ${stationLabel} #${t.ticket_number}`,
      payload: {
        target: "kitchen",
        prepStation: station,
        printerName,
        paperWidthMm: hwSettings.paperWidthMm,
        tableZone: t.table_zone,
        tableName: t.table_name,
        openedAt: createdAtIso,
        closedAt: null,
        guestCount: Number(t.guest_count) > 0 ? Number(t.guest_count) : 1,
        customerName:
          t.customer_name ?? (t.actor_name ? `Garson: ${t.actor_name}` : null),
        actorName: t.actor_name || "Garson",
        ticketNumber: Number(t.ticket_number),
        note: t.ticket_note ?? t.session_note ?? null,
        paymentMethod: null,
        subtotalInKurus: 0,
        discountInKurus: 0,
        totalInKurus: 0,
        items: parsedItems.map((it) => ({
          productName: String(it.productName ?? ""),
          quantity: Math.max(1, Number(it.quantity) || 1),
          unitPriceInKurus: 0,
          lineTotalInKurus: 0,
          note: it.note ? String(it.note) : null,
        })),
      },
    });
  }

  // 2) Atomically claim unprinted customer smartphone orders (Online / Gel-Al / Masaya QR) for enabled stations
  if (kitchenOrderPrintEnabled || counterOrderPrintEnabled) {
    await db.execute(sql`
      insert into pos_printed_order_stations (order_id, prep_station, claimed_at, printed_at)
      select o.id, s.station, null, null
      from orders o
      cross join (values ('kitchen'), ('counter')) as s(station)
      left join pos_printed_order_stations p
        on p.order_id = o.id and p.prep_station = s.station
      where o.status = 'new'
        and o.created_at > now() - interval '2 hours'
        and p.order_id is null
      on conflict (order_id, prep_station) do nothing
    `);

    type ClaimedOrderStationRow = {
      id: number;
      prep_station: string;
      order_number: string;
      customer_name: string;
      fulfillment_type: string;
      table_number: string | null;
      note: string | null;
      total_in_kurus: number;
      created_at: Date | string;
    };

    const claimedOrderRes = await db.execute(sql`
      with claimed as (
        select p.order_id, p.prep_station
        from pos_printed_order_stations p
        inner join orders o on o.id = p.order_id
        where p.printed_at is null
          and p.prep_station in ${stationSqlList}
          and o.status in ('new', 'accepted', 'preparing')
          and o.created_at > now() - interval '2 hours'
          and (p.claimed_at is null or p.claimed_at < now() - interval '25 seconds')
        order by p.order_id asc, p.prep_station asc
        limit 8
        for update skip locked
      )
      update pos_printed_order_stations po
      set claimed_at = now()
      from claimed, orders o
      where po.order_id = claimed.order_id
        and po.prep_station = claimed.prep_station
        and o.id = po.order_id
      returning
        o.id,
        po.prep_station,
        o.order_number,
        o.customer_name,
        o.fulfillment_type,
        o.table_number,
        o.note,
        o.total_in_kurus,
        o.created_at
    `);

    const claimedOrderStations = extractRows<ClaimedOrderStationRow>(claimedOrderRes).sort(
      (a, b) => Number(a.id) - Number(b.id),
    );

    if (claimedOrderStations.length > 0) {
      const orderIds = Array.from(new Set(claimedOrderStations.map((o) => Number(o.id))));
      const itemRows = await db
        .select({
          orderId: orderItems.orderId,
          productName: orderItems.productName,
          quantity: orderItems.quantity,
          unitPriceInKurus: orderItems.unitPriceInKurus,
          lineTotalInKurus: orderItems.lineTotalInKurus,
          prepStation: menuItems.prepStation,
        })
        .from(orderItems)
        .leftJoin(menuItems, eq(orderItems.menuItemId, menuItems.id))
        .where(inArray(orderItems.orderId, orderIds))
        .orderBy(asc(orderItems.id));

      for (const ord of claimedOrderStations) {
        const oid = Number(ord.id);
        const station: "kitchen" | "counter" =
          ord.prep_station === "counter" ? "counter" : "kitchen";
        const stationItems = itemRows
          .filter((row) =>
            row.orderId === oid &&
            (station === "counter" ? row.prepStation === "counter" : row.prepStation !== "counter"),
          )
          .map((row) => ({
            productName: row.productName,
            quantity: row.quantity,
            unitPriceInKurus: row.unitPriceInKurus,
            lineTotalInKurus: row.lineTotalInKurus,
            note: null,
          }));

        if (stationItems.length === 0) {
          await db.execute(sql`
            update pos_printed_order_stations
            set printed_at = now()
            where order_id = ${oid}
              and prep_station = ${station}
          `);
          continue;
        }

        const printerName =
          station === "counter" ? hwSettings.cashierPrinterName : hwSettings.kitchenPrinterName;
        const createdAtIso =
          ord.created_at instanceof Date ? ord.created_at.toISOString() : String(ord.created_at);
        const tableZone =
          ord.fulfillment_type === "delivery"
            ? "EVE PAKET"
            : ord.fulfillment_type === "table"
              ? "MASAYA QR"
              : "GEL AL";
        const tableName = ord.table_number
          ? `Masa ${ord.table_number} (#${ord.order_number})`
          : `#${ord.order_number}`;
        const actorName = ord.fulfillment_type === "table" ? "QR Masa" : "Online Sipariş";

        jobs.push({
          kind: "order",
          id: oid,
          station,
          ackKey: `${oid}:${station}`,
          label: `${tableName} (${station === "counter" ? "Tezgah" : "Mutfak"})`,
          payload: {
            target: "kitchen",
            prepStation: station,
            printerName,
            paperWidthMm: hwSettings.paperWidthMm,
            tableZone,
            tableName,
            openedAt: createdAtIso,
            closedAt: null,
            guestCount: 1,
            customerName: ord.customer_name,
            actorName,
            ticketNumber: null,
            note: ord.note ?? null,
            paymentMethod: null,
            subtotalInKurus: Number(ord.total_in_kurus) || 0,
            discountInKurus: 0,
            totalInKurus: Number(ord.total_in_kurus) || 0,
            items: stationItems,
          },
        });
      }
    }
  }

  return utf8Json({ ok: true, jobs });
}

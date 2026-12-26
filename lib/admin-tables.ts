import { and, asc, desc, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  cafeTables,
  menuItems,
  orderItems,
  orders,
  tableActivityLogs,
  tableKitchenTickets,
  tableSessionItems,
  tableSessionPayments,
  tableSessions,
} from "@/db/schema";
import type { MenuPrepStation } from "@/lib/menu";

export type AdminTableSessionItem = {
  id: number;
  sessionId: number;
  menuItemId: number | null;
  productName: string;
  prepStation: MenuPrepStation;
  unitPriceInKurus: number;
  quantity: number;
  paidQuantity: number;
  unpaidQuantity: number;
  kitchenSentQuantity: number;
  lineTotalInKurus: number;
  unpaidLineTotalInKurus: number;
  note: string | null;
  source: string;
  orderId: number | null;
  createdAt: string;
};

export type AdminKitchenTicketItem = {
  itemId?: number | null;
  productName: string;
  quantity: number;
  note: string | null;
};

export type AdminTableKitchenTicket = {
  id: number;
  tableId: number;
  sessionId: number;
  ticketNumber: number;
  prepStation?: MenuPrepStation;
  actorName: string;
  note: string | null;
  items: AdminKitchenTicketItem[];
  readyAt?: string | null;
  printedAt?: string | null;
  createdAt: string;
};

export type AdminPartialPaymentItem = {
  itemId?: number | null;
  productName: string;
  quantity: number;
  unitPriceInKurus: number;
  lineTotalInKurus: number;
};

export type AdminTableSessionPayment = {
  id: number;
  tableId: number;
  sessionId: number;
  paymentNumber: number;
  paymentMode: "items" | "amount" | "close";
  paymentMethod: string;
  grossAmountInKurus: number;
  discountInKurus: number;
  netAmountInKurus: number;
  paidCashInKurus: number;
  paidCardInKurus: number;
  actorName: string;
  items: AdminPartialPaymentItem[];
  createdAt: string;
};

export type AdminTableSession = {
  id: number;
  tableId: number;
  status: string;
  guestCount: number;
  customerName: string | null;
  note: string | null;
  paymentMethod: string | null;
  paidCashInKurus: number;
  paidCardInKurus: number;
  discountInKurus: number;
  settledInKurus: number;
  remainingInKurus: number;
  openedAt: string;
  closedAt: string | null;
  items: AdminTableSessionItem[];
  kitchenTickets: AdminTableKitchenTicket[];
  payments: AdminTableSessionPayment[];
  subtotalInKurus: number;
};

export type AdminTableOnlineOrder = {
  id: number;
  orderNumber: string;
  customerName: string;
  phone: string;
  status: string;
  paymentStatus: string;
  totalInKurus: number;
  createdAt: string;
  items: Array<{
    id: number;
    productName: string;
    quantity: number;
    unitPriceInKurus: number;
    lineTotalInKurus: number;
  }>;
};

export type AdminTableActivityLog = {
  id: number;
  actorName: string;
  actorRole: string;
  action: string;
  summary: string;
  createdAt: string;
};

export type AdminCafeTable = {
  id: number;
  code: string;
  name: string;
  zone: string;
  capacity: number;
  sortOrder: number;
  activeSession: AdminTableSession | null;
  onlineOrders: AdminTableOnlineOrder[];
  recentLogs: AdminTableActivityLog[];
};

export type AdminClosedTableSession = AdminTableSession & {
  tableCode: string;
  tableName: string;
  tableZone: string;
};

export type AdminTablesSnapshot = {
  tables: AdminCafeTable[];
  recentClosed: AdminClosedTableSession[];
  summary: {
    totalTables: number;
    openTables: number;
    openTotalInKurus: number;
    todayCashInKurus: number;
    todayCardInKurus: number;
    todayClosedCount: number;
  };
};

const INDOOR_LEGACY_CAPACITIES: Record<number, number> = {
  1: 2,
  2: 2,
  3: 4,
  4: 4,
  5: 4,
  6: 6,
  7: 4,
  8: 4,
};

const BAHCE_LEGACY_CAPACITIES: Record<number, number> = {
  1: 4,
  2: 4,
  3: 6,
  4: 2,
};

const defaultTablesSeed = [
  { code: "KASA", name: "Ayakta / Kasa", zone: "Kasa", capacity: 1, sortOrder: 0 },
  ...Array.from({ length: 20 }, (_, idx) => {
    const n = idx + 1;
    return {
      code: String(n),
      name: `Masa ${n}`,
      zone: "Salon",
      capacity: INDOOR_LEGACY_CAPACITIES[n] ?? 4,
      sortOrder: n,
    };
  }),
  ...Array.from({ length: 40 }, (_, idx) => {
    const n = idx + 1;
    return {
      code: `B${n}`,
      name: `Bahçe ${n}`,
      zone: "Bahçe",
      capacity: BAHCE_LEGACY_CAPACITIES[n] ?? 4,
      sortOrder: 20 + n,
    };
  }),
];

let defaultTablesEnsured = false;
let ensureTablesInFlight: Promise<void> | null = null;
let kitchenSchemaEnsured = false;
let kitchenSchemaInFlight: Promise<void> | null = null;

export async function ensureKitchenSchemaReady() {
  if (kitchenSchemaEnsured) return;
  if (kitchenSchemaInFlight) return kitchenSchemaInFlight;

  kitchenSchemaInFlight = (async () => {
    const db = getDb();
    await db.execute(sql`
      alter table menu_items
      add column if not exists prep_station varchar(24) not null default 'kitchen'
    `);
    await db.execute(sql`
      alter table table_session_items
      add column if not exists kitchen_sent_quantity integer not null default 0
    `);
    await db.execute(sql`
      alter table table_session_items
      add column if not exists paid_quantity integer not null default 0
    `);
    await db.execute(sql`
      alter table table_sessions
      add column if not exists settled_kurus integer not null default 0
    `);
    await db.execute(sql`
      create table if not exists table_kitchen_tickets (
        id serial primary key,
        table_id integer not null references cafe_tables(id) on delete cascade,
        session_id integer not null references table_sessions(id) on delete cascade,
        ticket_number integer not null default 1,
        actor_name varchar(120) not null default 'Kasa',
        note text,
        items_json text not null,
        created_at timestamptz not null default now()
      )
    `);
    await db.execute(sql`
      create index if not exists table_kitchen_tickets_session_idx
      on table_kitchen_tickets (session_id, id)
    `);
    await db.execute(sql`
      create index if not exists table_kitchen_tickets_table_idx
      on table_kitchen_tickets (table_id, created_at)
    `);
    const printedColCheck = await db.execute(sql`
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'table_kitchen_tickets'
        and column_name = 'printed_at'
      limit 1
    `);
    const hadPrintedCol = Array.isArray(printedColCheck)
      ? printedColCheck.length > 0
      : Array.isArray((printedColCheck as { rows?: unknown[] }).rows) &&
        ((printedColCheck as { rows: unknown[] }).rows.length > 0);
    await db.execute(sql`
      alter table table_kitchen_tickets
      add column if not exists ready_at timestamptz
    `);
    await db.execute(sql`
      alter table table_kitchen_tickets
      add column if not exists print_claimed_at timestamptz
    `);
    await db.execute(sql`
      alter table table_kitchen_tickets
      add column if not exists printed_at timestamptz
    `);
    if (!hadPrintedCol) {
      await db.execute(sql`
        update table_kitchen_tickets
        set printed_at = created_at
        where printed_at is null
      `);
    }
    await db.execute(sql`
      create index if not exists table_kitchen_tickets_unprinted_idx
      on table_kitchen_tickets (id)
      where printed_at is null
    `);

    const prepStationColCheck = await db.execute(sql`
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'table_kitchen_tickets'
        and column_name = 'prep_station'
      limit 1
    `);
    const hadPrepStationCol = Array.isArray(prepStationColCheck)
      ? prepStationColCheck.length > 0
      : Array.isArray((prepStationColCheck as { rows?: unknown[] }).rows) &&
        ((prepStationColCheck as { rows: unknown[] }).rows.length > 0);
    await db.execute(sql`
      alter table table_kitchen_tickets
      add column if not exists prep_station varchar(24) not null default 'kitchen'
    `);
    if (!hadPrepStationCol) {
      await db.execute(sql`
        update table_session_items tsi
        set kitchen_sent_quantity = tsi.quantity
        from menu_items mi
        where tsi.menu_item_id = mi.id
          and mi.prep_station = 'counter'
          and tsi.kitchen_sent_quantity = 0
      `);
    }

    const printedStationOrdersCheck = await db.execute(sql`
      select 1
      from information_schema.tables
      where table_schema = 'public'
        and table_name = 'pos_printed_order_stations'
      limit 1
    `);
    const hadPrintedStationOrdersTable = Array.isArray(printedStationOrdersCheck)
      ? printedStationOrdersCheck.length > 0
      : Array.isArray((printedStationOrdersCheck as { rows?: unknown[] }).rows) &&
        ((printedStationOrdersCheck as { rows: unknown[] }).rows.length > 0);
    await db.execute(sql`
      create table if not exists pos_printed_order_stations (
        order_id integer not null references orders(id) on delete cascade,
        prep_station varchar(24) not null,
        claimed_at timestamptz,
        printed_at timestamptz,
        primary key (order_id, prep_station)
      )
    `);
    if (!hadPrintedStationOrdersTable) {
      await db.execute(sql`
        insert into pos_printed_order_stations (order_id, prep_station, claimed_at, printed_at)
        select o.id, s.station, o.created_at, o.created_at
        from orders o
        cross join (values ('kitchen'), ('counter')) as s(station)
        where o.created_at < now() - interval '60 seconds'
        on conflict (order_id, prep_station) do nothing
      `);
    }
    await db.execute(sql`
      create table if not exists table_session_payments (
        id serial primary key,
        table_id integer not null references cafe_tables(id) on delete cascade,
        session_id integer not null references table_sessions(id) on delete cascade,
        payment_number integer not null default 1,
        payment_mode varchar(20) not null default 'items',
        payment_method varchar(24) not null,
        gross_amount_in_kurus integer not null default 0,
        discount_in_kurus integer not null default 0,
        net_amount_in_kurus integer not null default 0,
        paid_cash_in_kurus integer not null default 0,
        paid_card_in_kurus integer not null default 0,
        actor_name varchar(120) not null default 'Kasa',
        items_json text,
        created_at timestamptz not null default now()
      )
    `);
    await db.execute(sql`
      create index if not exists table_session_payments_session_idx
      on table_session_payments (session_id, id)
    `);
    await db.execute(sql`
      create index if not exists table_session_payments_created_idx
      on table_session_payments (created_at)
    `);
    kitchenSchemaEnsured = true;
  })();

  try {
    await kitchenSchemaInFlight;
  } finally {
    kitchenSchemaInFlight = null;
  }
}

export async function ensureDefaultCafeTables() {
  if (defaultTablesEnsured) return;
  if (ensureTablesInFlight) return ensureTablesInFlight;

  ensureTablesInFlight = (async () => {
    const db = getDb();
    const existingRows = await db
      .select({
        id: cafeTables.id,
        code: cafeTables.code,
        zone: cafeTables.zone,
        sortOrder: cafeTables.sortOrder,
      })
      .from(cafeTables);

    const byCode = new Map(existingRows.map((row) => [row.code, row]));
    const missing = defaultTablesSeed.filter((seed) => !byCode.has(seed.code));

    if (missing.length > 0) {
      await db
        .insert(cafeTables)
        .values(missing)
        .onConflictDoNothing({ target: cafeTables.code });
    }

    // Realign seeded Salon zone (e.g. migrate any "Indoor" rows to "Salon") and Bahçe sort order
    const toSalonCodes: string[] = [];
    const misalignedRows: Array<{ id: number; sortOrder: number }> = [];

    for (const seed of defaultTablesSeed) {
      const current = byCode.get(seed.code);
      if (!current) continue;
      if (seed.zone === "Salon" && current.zone !== "Salon") {
        toSalonCodes.push(seed.code);
      }
      if (current.sortOrder !== seed.sortOrder && current.sortOrder <= 12) {
        misalignedRows.push({ id: current.id, sortOrder: seed.sortOrder });
      }
    }

    if (toSalonCodes.length > 0) {
      await db
        .update(cafeTables)
        .set({ zone: "Salon", updatedAt: new Date() })
        .where(inArray(cafeTables.code, toSalonCodes));
    }

    for (const row of misalignedRows) {
      await db
        .update(cafeTables)
        .set({ sortOrder: row.sortOrder, updatedAt: new Date() })
        .where(eq(cafeTables.id, row.id));
    }

    defaultTablesEnsured = true;
  })();

  try {
    await ensureTablesInFlight;
  } finally {
    ensureTablesInFlight = null;
  }
}

function normalizeTableMatch(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/^masa\s*/i, "")
    .replace(/\s+/g, "");
}

export async function getAdminTablesSnapshot(): Promise<AdminTablesSnapshot> {
  const db = getDb();
  await Promise.all([ensureDefaultCafeTables(), ensureKitchenSchemaReady()]);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [tableRows, openSessionRows, closedSessionRows, todayClosedAggregateRows] =
    await Promise.all([
      db
        .select()
        .from(cafeTables)
        .where(eq(cafeTables.isActive, true))
        .orderBy(asc(cafeTables.sortOrder), asc(cafeTables.id)),
      db
        .select()
        .from(tableSessions)
        .where(eq(tableSessions.status, "open"))
        .orderBy(desc(tableSessions.openedAt)),
      db
        .select()
        .from(tableSessions)
        .where(eq(tableSessions.status, "closed"))
        .orderBy(desc(tableSessions.closedAt))
        .limit(20),
      db
        .select({
          cash: sql<number>`coalesce(sum(${tableSessions.paidCashInKurus}), 0)::int`,
          card: sql<number>`coalesce(sum(${tableSessions.paidCardInKurus}), 0)::int`,
          closedCount: sql<number>`count(*)::int`,
        })
        .from(tableSessions)
        .where(
          and(
            eq(tableSessions.status, "closed"),
            gte(tableSessions.closedAt, todayStart),
          ),
        ),
    ]);

  const allSessionIds = [
    ...openSessionRows.map((s) => s.id),
    ...closedSessionRows.map((s) => s.id),
  ];

  const [sessionItemRows, kitchenTicketRows, sessionPaymentRows] = allSessionIds.length
    ? await Promise.all([
        db
          .select({
            id: tableSessionItems.id,
            sessionId: tableSessionItems.sessionId,
            menuItemId: tableSessionItems.menuItemId,
            productName: tableSessionItems.productName,
            prepStation: menuItems.prepStation,
            unitPriceInKurus: tableSessionItems.unitPriceInKurus,
            quantity: tableSessionItems.quantity,
            paidQuantity: tableSessionItems.paidQuantity,
            kitchenSentQuantity: tableSessionItems.kitchenSentQuantity,
            note: tableSessionItems.note,
            source: tableSessionItems.source,
            orderId: tableSessionItems.orderId,
            createdAt: tableSessionItems.createdAt,
          })
          .from(tableSessionItems)
          .leftJoin(menuItems, eq(tableSessionItems.menuItemId, menuItems.id))
          .where(inArray(tableSessionItems.sessionId, allSessionIds))
          .orderBy(asc(tableSessionItems.createdAt), asc(tableSessionItems.id)),
        db
          .select()
          .from(tableKitchenTickets)
          .where(inArray(tableKitchenTickets.sessionId, allSessionIds))
          .orderBy(desc(tableKitchenTickets.id)),
        db
          .select()
          .from(tableSessionPayments)
          .where(inArray(tableSessionPayments.sessionId, allSessionIds))
          .orderBy(asc(tableSessionPayments.id)),
      ])
    : [[], [], []];

  const ticketsBySession = new Map<number, AdminTableKitchenTicket[]>();
  for (const row of kitchenTicketRows) {
    let parsedItems: AdminKitchenTicketItem[] = [];
    try {
      const raw = JSON.parse(row.itemsJson) as unknown;
      if (Array.isArray(raw)) {
        parsedItems = raw.map((it) => {
          const item = (it ?? {}) as Record<string, unknown>;
          return {
            productName: String(item.productName ?? ""),
            quantity: Math.max(1, Number(item.quantity ?? 1) || 1),
            note: item.note ? String(item.note) : null,
          };
        });
      }
    } catch {
      parsedItems = [];
    }
    const list = ticketsBySession.get(row.sessionId) ?? [];
    list.push({
      id: row.id,
      tableId: row.tableId,
      sessionId: row.sessionId,
      ticketNumber: row.ticketNumber,
      prepStation: row.prepStation === "counter" ? "counter" : "kitchen",
      actorName: row.actorName,
      note: row.note ?? null,
      items: parsedItems,
      readyAt: row.readyAt ? row.readyAt.toISOString() : null,
      printedAt: row.printedAt ? row.printedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    });
    ticketsBySession.set(row.sessionId, list);
  }

  const paymentsBySession = new Map<number, AdminTableSessionPayment[]>();
  for (const row of sessionPaymentRows) {
    let parsedItems: AdminPartialPaymentItem[] = [];
    if (row.itemsJson) {
      try {
        const raw = JSON.parse(row.itemsJson) as unknown;
        if (Array.isArray(raw)) {
          parsedItems = raw.map((it) => {
            const item = (it ?? {}) as Record<string, unknown>;
            const qty = Math.max(1, Number(item.quantity ?? 1) || 1);
            const unit = Math.max(0, Number(item.unitPriceInKurus ?? 0) || 0);
            return {
              itemId: typeof item.itemId === "number" ? item.itemId : null,
              productName: String(item.productName ?? ""),
              quantity: qty,
              unitPriceInKurus: unit,
              lineTotalInKurus:
                typeof item.lineTotalInKurus === "number"
                  ? item.lineTotalInKurus
                  : unit * qty,
            };
          });
        }
      } catch {
        parsedItems = [];
      }
    }
    const list = paymentsBySession.get(row.sessionId) ?? [];
    list.push({
      id: row.id,
      tableId: row.tableId,
      sessionId: row.sessionId,
      paymentNumber: row.paymentNumber,
      paymentMode:
        row.paymentMode === "amount"
          ? "amount"
          : row.paymentMode === "close"
            ? "close"
            : "items",
      paymentMethod: row.paymentMethod,
      grossAmountInKurus: row.grossAmountInKurus,
      discountInKurus: row.discountInKurus,
      netAmountInKurus: row.netAmountInKurus,
      paidCashInKurus: row.paidCashInKurus,
      paidCardInKurus: row.paidCardInKurus,
      actorName: row.actorName,
      items: parsedItems,
      createdAt: row.createdAt.toISOString(),
    });
    paymentsBySession.set(row.sessionId, list);
  }

  const itemsBySession = new Map<number, AdminTableSessionItem[]>();
  for (const row of sessionItemRows) {
    const list = itemsBySession.get(row.sessionId) ?? [];
    const paidQty = Math.min(row.quantity, Math.max(0, row.paidQuantity ?? 0));
    const unpaidQty = Math.max(0, row.quantity - paidQty);
    list.push({
      id: row.id,
      sessionId: row.sessionId,
      menuItemId: row.menuItemId,
      productName: row.productName,
      prepStation: row.prepStation === "counter" ? "counter" : "kitchen",
      unitPriceInKurus: row.unitPriceInKurus,
      quantity: row.quantity,
      paidQuantity: paidQty,
      unpaidQuantity: unpaidQty,
      kitchenSentQuantity: Math.min(row.quantity, Math.max(0, row.kitchenSentQuantity ?? 0)),
      lineTotalInKurus: row.unitPriceInKurus * row.quantity,
      unpaidLineTotalInKurus: row.unitPriceInKurus * unpaidQty,
      note: row.note,
      source: row.source,
      orderId: row.orderId,
      createdAt: row.createdAt.toISOString(),
    });
    itemsBySession.set(row.sessionId, list);
  }

  function mapSession(row: typeof tableSessions.$inferSelect): AdminTableSession {
    const items = itemsBySession.get(row.id) ?? [];
    const kitchenTickets = ticketsBySession.get(row.id) ?? [];
    const payments = paymentsBySession.get(row.id) ?? [];
    const subtotalInKurus = items.reduce((sum, item) => sum + item.lineTotalInKurus, 0);
    const paidItemsGross = items.reduce(
      (sum, item) => sum + item.paidQuantity * item.unitPriceInKurus,
      0,
    );
    const rawSettled = Math.max(row.settledKurus ?? 0, paidItemsGross);
    const settledInKurus =
      row.status === "closed"
        ? subtotalInKurus
        : Math.min(subtotalInKurus, Math.max(0, rawSettled));
    const remainingInKurus =
      row.status === "closed" ? 0 : Math.max(0, subtotalInKurus - settledInKurus);

    return {
      id: row.id,
      tableId: row.tableId,
      status: row.status,
      guestCount: row.guestCount,
      customerName: row.customerName,
      note: row.note,
      paymentMethod: row.paymentMethod,
      paidCashInKurus: row.paidCashInKurus,
      paidCardInKurus: row.paidCardInKurus,
      discountInKurus: row.discountInKurus,
      settledInKurus,
      remainingInKurus,
      openedAt: row.openedAt.toISOString(),
      closedAt: row.closedAt ? row.closedAt.toISOString() : null,
      items,
      kitchenTickets,
      payments,
      subtotalInKurus,
    };
  }

  const openSessionByTableId = new Map<number, AdminTableSession>();
  for (const row of openSessionRows) {
    if (!openSessionByTableId.has(row.tableId)) {
      openSessionByTableId.set(row.tableId, mapSession(row));
    }
  }

  // Active QR / online orders with fulfillmentType = 'table'
  const activeTableOrders = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.fulfillmentType, "table"),
        notInArray(orders.status, ["completed", "cancelled", "refunded", "awaiting_payment"]),
      ),
    )
    .orderBy(asc(orders.createdAt));

  const activeOrderIds = activeTableOrders.map((o) => o.id);
  const activeOrderItemRows = activeOrderIds.length
    ? await db
        .select()
        .from(orderItems)
        .where(inArray(orderItems.orderId, activeOrderIds))
        .orderBy(asc(orderItems.id))
    : [];

  const orderItemsByOrderId = new Map<number, AdminTableOnlineOrder["items"]>();
  for (const row of activeOrderItemRows) {
    const list = orderItemsByOrderId.get(row.orderId) ?? [];
    list.push({
      id: row.id,
      productName: row.productName,
      quantity: row.quantity,
      unitPriceInKurus: row.unitPriceInKurus,
      lineTotalInKurus: row.lineTotalInKurus,
    });
    orderItemsByOrderId.set(row.orderId, list);
  }

  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recentLogRows = await db
    .select()
    .from(tableActivityLogs)
    .where(gte(tableActivityLogs.createdAt, oneDayAgo))
    .orderBy(desc(tableActivityLogs.createdAt))
    .limit(200);

  const logsByTableId = new Map<number, AdminTableActivityLog[]>();
  for (const row of recentLogRows) {
    const list = logsByTableId.get(row.tableId) ?? [];
    if (list.length < 6) {
      list.push({
        id: row.id,
        actorName: row.actorName,
        actorRole: row.actorRole,
        action: row.action,
        summary: row.summary,
        createdAt: row.createdAt.toISOString(),
      });
      logsByTableId.set(row.tableId, list);
    }
  }

  const tables: AdminCafeTable[] = tableRows.map((table) => {
    const codeNorm = normalizeTableMatch(table.code);
    const nameNorm = normalizeTableMatch(table.name);
    const matchingOrders: AdminTableOnlineOrder[] = activeTableOrders
      .filter((order) => {
        const orderNorm = normalizeTableMatch(order.tableNumber);
        return orderNorm !== "" && (orderNorm === codeNorm || orderNorm === nameNorm);
      })
      .map((order) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        customerName: order.customerName,
        phone: order.phone,
        status: order.status,
        paymentStatus: order.paymentStatus,
        totalInKurus: order.totalInKurus,
        createdAt: order.createdAt.toISOString(),
        items: orderItemsByOrderId.get(order.id) ?? [],
      }));

    return {
      id: table.id,
      code: table.code,
      name: table.name,
      zone: table.zone,
      capacity: table.capacity,
      sortOrder: table.sortOrder,
      activeSession: openSessionByTableId.get(table.id) ?? null,
      onlineOrders: matchingOrders,
      recentLogs: logsByTableId.get(table.id) ?? [],
    };
  });

  const tableById = new Map(tableRows.map((t) => [t.id, t]));
  const recentClosed: AdminClosedTableSession[] = closedSessionRows.map((row) => {
    const t = tableById.get(row.tableId);
    return {
      ...mapSession(row),
      tableCode: t?.code ?? String(row.tableId),
      tableName: t?.name ?? `Masa #${row.tableId}`,
      tableZone: t?.zone ?? "Salon",
    };
  });

  const closedAgg = todayClosedAggregateRows[0];
  let todayCashInKurus = Number(closedAgg?.cash ?? 0);
  let todayCardInKurus = Number(closedAgg?.card ?? 0);
  const todayClosedCount = Number(closedAgg?.closedCount ?? 0);

  // Also include partial payments already collected today on still-open tables
  for (const s of openSessionRows) {
    if (s.updatedAt >= todayStart) {
      todayCashInKurus += s.paidCashInKurus;
      todayCardInKurus += s.paidCardInKurus;
    }
  }

  const diningTables = tables.filter((t) => t.code !== "KASA");
  const openTables = diningTables.filter((t) => t.activeSession !== null || t.onlineOrders.length > 0).length;
  const openTotalInKurus = tables.reduce((sum, t) => {
    const posRemaining = t.activeSession?.remainingInKurus ?? 0;
    const qrTotal = t.onlineOrders.reduce((s, o) => s + o.totalInKurus, 0);
    return sum + posRemaining + qrTotal;
  }, 0);

  return {
    tables,
    recentClosed: recentClosed.slice(0, 10),
    summary: {
      totalTables: diningTables.length,
      openTables,
      openTotalInKurus,
      todayCashInKurus,
      todayCardInKurus,
      todayClosedCount,
    },
  };
}

function extractSqlRows<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === "object" && Array.isArray((res as { rows?: unknown[] }).rows)) {
    return (res as { rows: T[] }).rows;
  }
  return [];
}

function parseTicketItemsJson(rawJson: string | null | undefined): AdminKitchenTicketItem[] {
  if (!rawJson) return [];
  try {
    const raw = JSON.parse(rawJson) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.map((it) => {
      const obj = (it ?? {}) as Record<string, unknown>;
      return {
        itemId: typeof obj.itemId === "number" ? obj.itemId : null,
        productName: String(obj.productName ?? ""),
        quantity: Math.max(1, Number(obj.quantity ?? 1) || 1),
        note: obj.note ? String(obj.note) : null,
      };
    });
  } catch {
    return [];
  }
}

/**
 * Computes when a table-batched COUNTER ("Tezgah") ticket becomes eligible to print:
 * - Newly opened table (opened <= 3 min ago): waits 90s (1.5 min) after the latest item, capped at 150s from first item.
 * - Already open table (opened > 3 min ago): waits 45s after the latest item, capped at 105s from first item.
 */
export function computeCounterBatchReadyAt(
  sessionOpenedAt: Date,
  firstQueuedAt: Date,
  now = new Date(),
): Date {
  const sessionAgeMs = Math.max(0, now.getTime() - sessionOpenedAt.getTime());
  const isNewlyOpenedTable = sessionAgeMs <= 3 * 60 * 1000;
  const idleWaitMs = isNewlyOpenedTable ? 90_000 : 45_000;
  const maxCapMs = isNewlyOpenedTable ? 150_000 : 105_000;
  const targetMs = Math.min(firstQueuedAt.getTime() + maxCapMs, now.getTime() + idleWaitMs);
  return new Date(Math.max(now.getTime() + 5_000, targetMs));
}

export async function upsertCounterBatchTicket(input: {
  tableId: number;
  sessionId: number;
  sessionOpenedAt: Date;
  actorName: string;
  itemId: number;
  productName: string;
  deltaQty: number;
  note: string | null;
}): Promise<{
  ticket: AdminTableKitchenTicket;
  merged: boolean;
  waitSeconds: number;
}> {
  await ensureKitchenSchemaReady();
  const db = getDb();
  const now = new Date();
  const cleanNote = input.note ? input.note.trim() || null : null;

  return db.transaction(async (tx) => {
    type PendingRow = {
      id: number;
      ticket_number: number;
      actor_name: string;
      note: string | null;
      items_json: string;
      created_at: Date | string;
    };

    const lockedRes = await tx.execute(sql`
      select id, ticket_number, actor_name, note, items_json, created_at
      from table_kitchen_tickets
      where session_id = ${input.sessionId}
        and coalesce(prep_station, 'kitchen') = 'counter'
        and printed_at is null
        and print_claimed_at is null
      order by id desc
      limit 1
      for update
    `);
    const existing = extractSqlRows<PendingRow>(lockedRes)[0];

    if (existing) {
      const firstCreatedAt =
        existing.created_at instanceof Date
          ? existing.created_at
          : new Date(String(existing.created_at));
      const items = parseTicketItemsJson(existing.items_json);
      const matchIdx = items.findIndex(
        (entry) =>
          (entry.itemId && entry.itemId === input.itemId && (entry.note ?? null) === cleanNote) ||
          (entry.productName === input.productName && (entry.note ?? null) === cleanNote),
      );
      if (matchIdx >= 0) {
        items[matchIdx] = {
          ...items[matchIdx],
          itemId: items[matchIdx].itemId ?? input.itemId,
          quantity: items[matchIdx].quantity + input.deltaQty,
        };
      } else {
        items.push({
          itemId: input.itemId,
          productName: input.productName,
          quantity: input.deltaQty,
          note: cleanNote,
        });
      }

      const nextReadyAt = computeCounterBatchReadyAt(input.sessionOpenedAt, firstCreatedAt, now);
      await tx
        .update(tableKitchenTickets)
        .set({
          actorName: input.actorName || existing.actor_name,
          itemsJson: JSON.stringify(items),
          readyAt: nextReadyAt,
        })
        .where(eq(tableKitchenTickets.id, Number(existing.id)));

      const waitSeconds = Math.max(
        5,
        Math.round((nextReadyAt.getTime() - now.getTime()) / 1000),
      );
      return {
        merged: true,
        waitSeconds,
        ticket: {
          id: Number(existing.id),
          tableId: input.tableId,
          sessionId: input.sessionId,
          ticketNumber: Number(existing.ticket_number),
          prepStation: "counter",
          actorName: input.actorName || existing.actor_name,
          note: existing.note ?? null,
          items,
          readyAt: nextReadyAt.toISOString(),
          printedAt: null,
          createdAt: firstCreatedAt.toISOString(),
        },
      };
    }

    const existingTickets = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(tableKitchenTickets)
      .where(eq(tableKitchenTickets.sessionId, input.sessionId));
    const nextTicketNumber = (existingTickets[0]?.count ?? 0) + 1;
    const readyAt = computeCounterBatchReadyAt(input.sessionOpenedAt, now, now);
    const items: AdminKitchenTicketItem[] = [
      {
        itemId: input.itemId,
        productName: input.productName,
        quantity: input.deltaQty,
        note: cleanNote,
      },
    ];

    const [created] = await tx
      .insert(tableKitchenTickets)
      .values({
        tableId: input.tableId,
        sessionId: input.sessionId,
        ticketNumber: nextTicketNumber,
        prepStation: "counter",
        actorName: input.actorName,
        note: null,
        itemsJson: JSON.stringify(items),
        readyAt,
        printClaimedAt: null,
        printedAt: null,
      })
      .returning();

    const waitSeconds = Math.max(5, Math.round((readyAt.getTime() - now.getTime()) / 1000));
    return {
      merged: false,
      waitSeconds,
      ticket: {
        id: created.id,
        tableId: created.tableId,
        sessionId: created.sessionId,
        ticketNumber: created.ticketNumber,
        prepStation: "counter",
        actorName: created.actorName,
        note: created.note ?? null,
        items,
        readyAt: readyAt.toISOString(),
        printedAt: null,
        createdAt: created.createdAt.toISOString(),
      },
    };
  });
}

export async function syncPendingUnprintedTicketItem(input: {
  sessionId: number;
  itemId: number;
  productName?: string;
  deltaQty?: number;
  newNote?: string | null;
  removeAll?: boolean;
}): Promise<void> {
  await ensureKitchenSchemaReady();
  const db = getDb();

  await db.transaction(async (tx) => {
    type PendingTicketRow = {
      id: number;
      items_json: string;
    };
    const res = await tx.execute(sql`
      select id, items_json
      from table_kitchen_tickets
      where session_id = ${input.sessionId}
        and printed_at is null
        and print_claimed_at is null
      order by id desc
      for update
    `);
    const rows = extractSqlRows<PendingTicketRow>(res);
    if (rows.length === 0) return;

    for (const row of rows) {
      const items = parseTicketItemsJson(row.items_json);
      let idx = items.findIndex((it) => it.itemId === input.itemId);
      if (idx < 0 && input.productName) {
        idx = items.findIndex((it) => !it.itemId && it.productName === input.productName);
      }
      if (idx < 0) continue;

      if (input.removeAll) {
        items.splice(idx, 1);
      } else {
        if (typeof input.deltaQty === "number" && input.deltaQty !== 0) {
          const nextQ = items[idx].quantity + input.deltaQty;
          if (nextQ <= 0) {
            items.splice(idx, 1);
          } else {
            items[idx] = { ...items[idx], quantity: nextQ };
          }
        }
        if (input.newNote !== undefined && items[idx]) {
          items[idx] = { ...items[idx], note: input.newNote };
        }
      }

      if (items.length === 0) {
        await tx
          .delete(tableKitchenTickets)
          .where(eq(tableKitchenTickets.id, Number(row.id)));
      } else {
        await tx
          .update(tableKitchenTickets)
          .set({ itemsJson: JSON.stringify(items) })
          .where(eq(tableKitchenTickets.id, Number(row.id)));
      }
      break;
    }
  });
}

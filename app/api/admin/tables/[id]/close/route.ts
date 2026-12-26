import { and, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  orders,
  tableSessionItems,
  tableSessionPayments,
  tableSessions,
} from "@/db/schema";
import {
  ensureKitchenSchemaReady,
  type AdminPartialPaymentItem,
} from "@/lib/admin-tables";
import { getTableOperator, logTableActivity, staffRoleLabel } from "@/lib/staff-auth";

type PaymentMethod = "cash" | "card" | "split" | "free";

function resolveOverallMethod(
  totalCash: number,
  totalCard: number,
  fallback: PaymentMethod,
): PaymentMethod {
  if (totalCash > 0 && totalCard > 0) return "split";
  if (totalCash > 0) return "cash";
  if (totalCard > 0) return "card";
  if (fallback === "free") return "free";
  return fallback;
}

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
    paymentMethod?: PaymentMethod;
    paidCashInKurus?: number;
    paidCardInKurus?: number;
    discountInKurus?: number;
    note?: string;
    onlineOrderIds?: number[];
  };

  const paymentMethod: PaymentMethod = body.paymentMethod ?? "cash";
  if (!["cash", "card", "split", "free"].includes(paymentMethod)) {
    return NextResponse.json({ error: "Geçersiz tahsilat yöntemi." }, { status: 400 });
  }

  await ensureKitchenSchemaReady();
  const db = getDb();

  const result = await db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(tableSessions)
      .where(and(eq(tableSessions.tableId, tableId), eq(tableSessions.status, "open")))
      .limit(1);

    if (!session) {
      return { error: "Bu masada açık oturum yok.", status: 404 as const };
    }

    const items = await tx
      .select()
      .from(tableSessionItems)
      .where(eq(tableSessionItems.sessionId, session.id));

    const subtotalInKurus = items.reduce((sum, i) => sum + i.unitPriceInKurus * i.quantity, 0);
    const paidItemsGross = items.reduce(
      (sum, i) =>
        sum +
        Math.min(i.quantity, Math.max(0, i.paidQuantity ?? 0)) * i.unitPriceInKurus,
      0,
    );
    const alreadySettled = Math.min(
      subtotalInKurus,
      Math.max(0, session.settledKurus ?? 0, paidItemsGross),
    );
    const remainingGross = Math.max(0, subtotalInKurus - alreadySettled);

    const discountInKurus = Math.max(
      0,
      Math.min(remainingGross, Math.round(Number(body.discountInKurus ?? 0) || 0)),
    );
    const payableInKurus = Math.max(0, remainingGross - discountInKurus);

    let paidCashInKurus = 0;
    let paidCardInKurus = 0;

    if (paymentMethod === "cash") {
      paidCashInKurus = payableInKurus;
    } else if (paymentMethod === "card") {
      paidCardInKurus = payableInKurus;
    } else if (paymentMethod === "split") {
      const rawCash = Math.max(0, Math.round(Number(body.paidCashInKurus ?? 0) || 0));
      const rawCard = Math.max(0, Math.round(Number(body.paidCardInKurus ?? 0) || 0));
      if (rawCash + rawCard < payableInKurus) {
        return {
          error: "Nakit + Kart toplamı ödenecek tutardan az olamaz.",
          status: 400 as const,
        };
      }
      paidCardInKurus = Math.min(payableInKurus, rawCard);
      paidCashInKurus = Math.max(0, payableInKurus - paidCardInKurus);
    }

    const note =
      body.note !== undefined
        ? String(body.note).trim().slice(0, 500) || null
        : session.note;

    const now = new Date();

    for (const item of items) {
      if ((item.paidQuantity ?? 0) < item.quantity) {
        await tx
          .update(tableSessionItems)
          .set({ paidQuantity: item.quantity, updatedAt: now })
          .where(eq(tableSessionItems.id, item.id));
      }
    }

    const totalCash = session.paidCashInKurus + paidCashInKurus;
    const totalCard = session.paidCardInKurus + paidCardInKurus;
    const totalDiscount = session.discountInKurus + discountInKurus;
    const finalOverallMethod =
      alreadySettled > 0
        ? resolveOverallMethod(totalCash, totalCard, paymentMethod)
        : paymentMethod;

    await tx
      .update(tableSessions)
      .set({
        status: "closed",
        paymentMethod: finalOverallMethod,
        paidCashInKurus: totalCash,
        paidCardInKurus: totalCard,
        discountInKurus: totalDiscount,
        settledKurus: subtotalInKurus,
        note,
        closedAt: now,
        updatedAt: now,
      })
      .where(eq(tableSessions.id, session.id));

    if (alreadySettled > 0 && remainingGross > 0) {
      const existingPayments = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tableSessionPayments)
        .where(eq(tableSessionPayments.sessionId, session.id));
      const paymentNumber = (existingPayments[0]?.count ?? 0) + 1;

      const remainingItems: AdminPartialPaymentItem[] = items
        .map((i) => {
          const unpaid = Math.max(
            0,
            i.quantity - Math.min(i.quantity, Math.max(0, i.paidQuantity ?? 0)),
          );
          return {
            itemId: i.id,
            productName: i.productName,
            quantity: unpaid,
            unitPriceInKurus: i.unitPriceInKurus,
            lineTotalInKurus: i.unitPriceInKurus * unpaid,
          };
        })
        .filter((i) => i.quantity > 0);

      await tx.insert(tableSessionPayments).values({
        tableId,
        sessionId: session.id,
        paymentNumber,
        paymentMode: "close",
        paymentMethod,
        grossAmountInKurus: remainingGross,
        discountInKurus,
        netAmountInKurus: payableInKurus,
        paidCashInKurus,
        paidCardInKurus,
        actorName: operator.actorName,
        itemsJson: JSON.stringify(
          remainingItems.length > 0
            ? remainingItems
            : [
                {
                  itemId: null,
                  productName: "Kalan Hesap Kapama",
                  quantity: 1,
                  unitPriceInKurus: remainingGross,
                  lineTotalInKurus: remainingGross,
                },
              ],
        ),
      });
    }

    if (Array.isArray(body.onlineOrderIds) && body.onlineOrderIds.length > 0) {
      const cleanIds = body.onlineOrderIds
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      if (cleanIds.length > 0) {
        await tx
          .update(orders)
          .set({ status: "completed", updatedAt: now })
          .where(inArray(orders.id, cleanIds));
      }
    }

    // Immediately release any table-batched counter slips waiting on countdown when the table closes
    await tx.execute(sql`
      update table_kitchen_tickets
      set ready_at = now()
      where session_id = ${session.id}
        and printed_at is null
        and (ready_at is null or ready_at > now())
    `);

    const methodLabel =
      paymentMethod === "cash"
        ? "Nakit"
        : paymentMethod === "card"
          ? "Kredi Kartı"
          : paymentMethod === "split"
            ? "Parçalı"
            : "İkram";
    const amountText = `${(payableInKurus / 100).toLocaleString("tr-TR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} ₺`;

    await logTableActivity({
      tableId,
      sessionId: session.id,
      operator,
      action: "close",
      summary: `${staffRoleLabel(operator.actorRole)} ${operator.actorName} masayı kapattı (${methodLabel} · ${amountText}).`,
    });

    return { ok: true as const, payableInKurus };
  });

  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({ ok: true, payableInKurus: result.payableInKurus });
}

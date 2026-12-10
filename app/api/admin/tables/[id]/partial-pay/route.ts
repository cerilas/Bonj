import { and, asc, eq, sql } from "drizzle-orm";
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

function methodText(method: PaymentMethod) {
  if (method === "cash") return "Nakit";
  if (method === "card") return "Kredi Kartı";
  if (method === "split") return "Parçalı";
  return "İkram";
}

function formatTl(kurus: number) {
  return `${(kurus / 100).toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₺`;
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
    mode?: "items" | "amount";
    selections?: Array<{ itemId?: number; quantity?: number }>;
    amountInKurus?: number;
    splitLabel?: string;
    paymentMethod?: PaymentMethod;
    discountInKurus?: number;
    paidCashInKurus?: number;
    paidCardInKurus?: number;
    onlineOrderIds?: number[];
  };

  const mode = body.mode === "amount" ? "amount" : "items";
  const paymentMethod: PaymentMethod =
    body.paymentMethod === "card" ||
    body.paymentMethod === "split" ||
    body.paymentMethod === "free"
      ? body.paymentMethod
      : "cash";

  await ensureKitchenSchemaReady();
  const db = getDb();

  const txResult = await db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(tableSessions)
      .where(and(eq(tableSessions.tableId, tableId), eq(tableSessions.status, "open")))
      .limit(1);

    if (!session) {
      return { error: "Bu masada açık oturum bulunmuyor.", status: 404 as const };
    }

    const items = await tx
      .select()
      .from(tableSessionItems)
      .where(eq(tableSessionItems.sessionId, session.id))
      .orderBy(asc(tableSessionItems.createdAt), asc(tableSessionItems.id));

    if (items.length === 0) {
      return { error: "Bu masada tahsil edilecek ürün bulunmuyor.", status: 400 as const };
    }

    const subtotalInKurus = items.reduce(
      (sum, item) => sum + item.unitPriceInKurus * item.quantity,
      0,
    );
    const paidItemsGross = items.reduce(
      (sum, item) =>
        sum +
        Math.min(item.quantity, Math.max(0, item.paidQuantity ?? 0)) *
          item.unitPriceInKurus,
      0,
    );
    const alreadySettled = Math.min(
      subtotalInKurus,
      Math.max(0, session.settledKurus ?? 0, paidItemsGross),
    );
    const remainingBefore = Math.max(0, subtotalInKurus - alreadySettled);

    if (remainingBefore <= 0) {
      return { error: "Bu masanın kalan borcu bulunmuyor.", status: 400 as const };
    }

    let grossToSettle = 0;
    const receiptItems: AdminPartialPaymentItem[] = [];
    const itemIncrements: Array<{ id: number; nextPaidQuantity: number }> = [];

    if (mode === "items") {
      const rawSelections = Array.isArray(body.selections) ? body.selections : [];
      const mergedSelections = new Map<number, number>();
      for (const entry of rawSelections) {
        const itemId = Number(entry?.itemId);
        const qty = Math.round(Number(entry?.quantity ?? 0));
        if (Number.isInteger(itemId) && itemId > 0 && qty > 0) {
          mergedSelections.set(itemId, (mergedSelections.get(itemId) ?? 0) + qty);
        }
      }

      if (mergedSelections.size === 0) {
        return {
          error: "Lütfen ödenecek en az bir ürün seçin.",
          status: 400 as const,
        };
      }

      const itemById = new Map(items.map((item) => [item.id, item]));
      let selectedGross = 0;

      for (const [itemId, selectedQty] of mergedSelections.entries()) {
        const row = itemById.get(itemId);
        if (!row) {
          return {
            error: "Seçilen ürünlerden biri adisyonda bulunamadı.",
            status: 400 as const,
          };
        }
        const currentPaid = Math.min(row.quantity, Math.max(0, row.paidQuantity ?? 0));
        const availableUnpaid = Math.max(0, row.quantity - currentPaid);
        if (selectedQty > availableUnpaid) {
          return {
            error: `${row.productName} için kalan ödenmemiş adet: ${availableUnpaid}.`,
            status: 400 as const,
          };
        }

        const lineGross = row.unitPriceInKurus * selectedQty;
        selectedGross += lineGross;
        itemIncrements.push({
          id: row.id,
          nextPaidQuantity: currentPaid + selectedQty,
        });
        receiptItems.push({
          itemId: row.id,
          productName: row.productName,
          quantity: selectedQty,
          unitPriceInKurus: row.unitPriceInKurus,
          lineTotalInKurus: lineGross,
        });
      }

      if (selectedGross > remainingBefore) {
        return {
          error: `Seçilen ürünlerin toplamı (${formatTl(selectedGross)}), masada kalan tutardan (${formatTl(remainingBefore)}) fazla. Kalan tutarı "Eşit Böl / Tutar" veya "Kalanı Kapat" ile tahsil edebilirsiniz.`,
          status: 400 as const,
        };
      }
      grossToSettle = selectedGross;
    } else {
      const requestedAmount = Math.round(Number(body.amountInKurus ?? 0) || 0);
      if (requestedAmount <= 0) {
        return {
          error: "Lütfen geçerli bir tahsilat tutarı girin.",
          status: 400 as const,
        };
      }
      if (requestedAmount > remainingBefore) {
        return {
          error: `Girilen tutar (${formatTl(requestedAmount)}) masada kalan tutardan (${formatTl(remainingBefore)}) fazla olamaz.`,
          status: 400 as const,
        };
      }
      grossToSettle = requestedAmount;
      const label =
        String(body.splitLabel ?? "").trim().slice(0, 80) || "Kısmi Hesap Ödemesi";
      receiptItems.push({
        itemId: null,
        productName: label,
        quantity: 1,
        unitPriceInKurus: grossToSettle,
        lineTotalInKurus: grossToSettle,
      });
    }

    const discountInKurus = Math.max(
      0,
      Math.min(grossToSettle, Math.round(Number(body.discountInKurus ?? 0) || 0)),
    );
    const payableInKurus = Math.max(0, grossToSettle - discountInKurus);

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

    const now = new Date();
    for (const inc of itemIncrements) {
      await tx
        .update(tableSessionItems)
        .set({
          paidQuantity: inc.nextPaidQuantity,
          updatedAt: now,
        })
        .where(eq(tableSessionItems.id, inc.id));
    }

    const nextSettled = Math.min(subtotalInKurus, alreadySettled + grossToSettle);
    const remainingAfter = Math.max(0, subtotalInKurus - nextSettled);
    const autoClosed = remainingAfter === 0;

    if (autoClosed) {
      for (const item of items) {
        if ((item.paidQuantity ?? 0) < item.quantity) {
          await tx
            .update(tableSessionItems)
            .set({ paidQuantity: item.quantity, updatedAt: now })
            .where(eq(tableSessionItems.id, item.id));
        }
      }
    }

    const existingPayments = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(tableSessionPayments)
      .where(eq(tableSessionPayments.sessionId, session.id));
    const paymentNumber = (existingPayments[0]?.count ?? 0) + 1;

    const totalSessionCash = session.paidCashInKurus + paidCashInKurus;
    const totalSessionCard = session.paidCardInKurus + paidCardInKurus;
    const totalSessionDiscount = session.discountInKurus + discountInKurus;

    await tx
      .update(tableSessions)
      .set({
        settledKurus: nextSettled,
        paidCashInKurus: totalSessionCash,
        paidCardInKurus: totalSessionCard,
        discountInKurus: totalSessionDiscount,
        ...(autoClosed
          ? {
              status: "closed",
              paymentMethod: resolveOverallMethod(
                totalSessionCash,
                totalSessionCard,
                paymentMethod,
              ),
              closedAt: now,
            }
          : {}),
        updatedAt: now,
      })
      .where(eq(tableSessions.id, session.id));

    const [createdPayment] = await tx
      .insert(tableSessionPayments)
      .values({
        tableId,
        sessionId: session.id,
        paymentNumber,
        paymentMode: mode,
        paymentMethod,
        grossAmountInKurus: grossToSettle,
        discountInKurus,
        netAmountInKurus: payableInKurus,
        paidCashInKurus,
        paidCardInKurus,
        actorName: operator.actorName,
        itemsJson: JSON.stringify(receiptItems),
      })
      .returning();

    if (autoClosed && Array.isArray(body.onlineOrderIds) && body.onlineOrderIds.length > 0) {
      const cleanIds = body.onlineOrderIds
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      if (cleanIds.length > 0) {
        for (const ordId of cleanIds) {
          await tx
            .update(orders)
            .set({ status: "completed", updatedAt: now })
            .where(eq(orders.id, ordId));
        }
      }
    }

    const itemsSummary =
      mode === "items"
        ? receiptItems.map((i) => `${i.quantity}× ${i.productName}`).join(", ")
        : receiptItems[0]?.productName ?? "Kısmi ödeme";

    await logTableActivity({
      tableId,
      sessionId: session.id,
      operator,
      action: autoClosed ? "close" : "partial_pay",
      summary: autoClosed
        ? `${staffRoleLabel(operator.actorRole)} ${operator.actorName} son kısmi ödemeyi (${methodText(paymentMethod)} · ${formatTl(payableInKurus)} · ${itemsSummary}) alarak masayı kapattı.`
        : `${staffRoleLabel(operator.actorRole)} ${operator.actorName} kısmi ödeme aldı #${paymentNumber} (${methodText(paymentMethod)} · ${formatTl(payableInKurus)} · ${itemsSummary}). Kalan: ${formatTl(remainingAfter)}.`,
    });

    return {
      ok: true as const,
      autoClosed,
      remainingInKurus: remainingAfter,
      payment: {
        id: createdPayment.id,
        tableId,
        sessionId: session.id,
        paymentNumber,
        paymentMode: mode,
        paymentMethod,
        grossAmountInKurus: grossToSettle,
        discountInKurus,
        netAmountInKurus: payableInKurus,
        paidCashInKurus,
        paidCardInKurus,
        actorName: operator.actorName,
        items: receiptItems,
        createdAt: createdPayment.createdAt.toISOString(),
      },
    };
  });

  if ("error" in txResult) {
    return NextResponse.json({ error: txResult.error }, { status: txResult.status });
  }

  return NextResponse.json(txResult);
}

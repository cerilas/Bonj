import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  categories,
  menuItems,
  orderItems,
  productImages,
  tableSessionItems,
} from "@/db/schema";
import { getCurrentAdmin } from "@/lib/admin-auth";
import {
  buildUniqueProductSlug,
  ensureCatalogSchemaReady,
  formatCatalogDbError,
} from "@/lib/catalog-schema";

const accents = new Set(["berry", "cream", "coffee", "citrus", "avocado"]);

function productIdFrom(value: string) {
  const productId = Number(value);
  return Number.isInteger(productId) && productId > 0 ? productId : null;
}

function optionalText(value: unknown, maxLength: number) {
  return String(value ?? "").trim().slice(0, maxLength) || null;
}

function parseOptionalInt(
  raw: unknown,
  min: number,
  maxValue: number,
  errorMessage: string,
): number | null {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return null;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > maxValue) {
    throw new Error(errorMessage);
  }
  return num;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ error: "Geçersiz istek." }, { status: 415 });
  }

  const { id } = await context.params;
  const productId = productIdFrom(id);
  if (!productId) {
    return NextResponse.json({ error: "Ürün bulunamadı." }, { status: 404 });
  }

  try {
    await ensureCatalogSchemaReady();

    const body = (await request.json()) as Record<string, unknown>;
    const name = String(body.name ?? "").trim().slice(0, 120);
    const description = String(body.shortDescription ?? "").trim().slice(0, 500);
    const categoryId = Number(body.categoryId);

    if (!name) {
      return NextResponse.json({ error: "Ürün adı zorunludur." }, { status: 400 });
    }
    if (!description) {
      return NextResponse.json({ error: "Kısa açıklama zorunludur." }, { status: 400 });
    }
    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      return NextResponse.json({ error: "Lütfen geçerli bir kategori seçin." }, { status: 400 });
    }

    const priceInKurus = parseOptionalInt(
      body.priceInKurus,
      0,
      10_000_000,
      "Fiyat bilgisi geçersiz (0 ile 100.000 ₺ arasında olmalıdır).",
    );
    const estimatedCalories = parseOptionalInt(
      body.estimatedCalories,
      0,
      10_000,
      "Kalori bilgisi 0 ile 10.000 arasında bir tam sayı olmalıdır.",
    );
    const explicitSortOrder = parseOptionalInt(
      body.sortOrder,
      0,
      10_000,
      "Sıralama bilgisi 0 ile 10.000 arasında bir tam sayı olmalıdır.",
    );

    const db = getDb();
    const [categoryRow] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, categoryId))
      .limit(1);
    if (!categoryRow) {
      return NextResponse.json(
        { error: "Seçilen kategori bulunamadı." },
        { status: 400 },
      );
    }

    const rawAccent = String(body.accent ?? "cream");
    const rawSlug = typeof body.slug === "string" ? body.slug.trim() : "";
    const nextSlug = rawSlug
      ? await buildUniqueProductSlug(rawSlug, productId)
      : undefined;

    const updated = await db
      .update(menuItems)
      .set({
        categoryId,
        ...(nextSlug ? { slug: nextSlug } : {}),
        name,
        description,
        longDescription: optionalText(body.longDescription, 5000),
        allergenInfo: optionalText(body.allergenInfo, 1000),
        estimatedCalories,
        imageAlt: optionalText(body.imageAlt, 180),
        priceInKurus,
        badge: optionalText(body.badge, 40),
        accent: accents.has(rawAccent) ? rawAccent : "cream",
        prepStation: body.prepStation === "counter" ? "counter" : "kitchen",
        ...(explicitSortOrder !== null ? { sortOrder: explicitSortOrder } : {}),
        isFeatured: Boolean(body.isFeatured),
        isActive: body.isActive !== false,
        updatedAt: new Date(),
      })
      .where(eq(menuItems.id, productId))
      .returning({ id: menuItems.id });

    if (!updated.length) {
      return NextResponse.json({ error: "Ürün bulunamadı." }, { status: 404 });
    }

    return NextResponse.json({ ok: true, id: productId });
  } catch (error) {
    console.error("[admin/products/[id] PATCH]", error);
    const formatted = formatCatalogDbError(error, "Ürün güncellenemedi.");
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  const { id } = await context.params;
  const productId = productIdFrom(id);
  if (!productId) {
    return NextResponse.json({ error: "Ürün bulunamadı." }, { status: 404 });
  }

  try {
    await ensureCatalogSchemaReady();
    const db = getDb();

    try {
      await db
        .update(orderItems)
        .set({ menuItemId: null })
        .where(eq(orderItems.menuItemId, productId));
    } catch {
      // order_items table may not exist in minimal setups
    }
    try {
      await db
        .update(tableSessionItems)
        .set({ menuItemId: null })
        .where(eq(tableSessionItems.menuItemId, productId));
    } catch {
      // table_session_items table may not exist in minimal setups
    }

    await db.delete(productImages).where(eq(productImages.menuItemId, productId));
    const deleted = await db
      .delete(menuItems)
      .where(eq(menuItems.id, productId))
      .returning({ id: menuItems.id });

    if (!deleted.length) {
      return NextResponse.json({ error: "Ürün bulunamadı." }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[admin/products/[id] DELETE]", error);
    const formatted = formatCatalogDbError(error, "Ürün silinemedi.");
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}

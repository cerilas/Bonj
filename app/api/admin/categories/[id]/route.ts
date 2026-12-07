import { and, count, eq, ne, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { categories, categoryImages, menuItems } from "@/db/schema";
import { getCurrentAdmin } from "@/lib/admin-auth";
import { ensureCatalogSchemaReady, formatCatalogDbError } from "@/lib/catalog-schema";

function categoryIdFrom(value: string) {
  const categoryId = Number(value);
  return Number.isInteger(categoryId) && categoryId > 0 ? categoryId : null;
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
  const categoryId = categoryIdFrom(id);
  if (!categoryId) {
    return NextResponse.json({ error: "Kategori bulunamadı." }, { status: 404 });
  }

  try {
    await ensureCatalogSchemaReady();

    const body = (await request.json()) as Record<string, unknown>;
    const name = String(body.name ?? "").trim().slice(0, 80);
    const sortOrder = Number(body.sortOrder);
    if (!name) {
      return NextResponse.json({ error: "Kategori adı zorunludur." }, { status: 400 });
    }
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10_000) {
      return NextResponse.json(
        { error: "Sıralama bilgisi 0 ile 10000 arasında bir tam sayı olmalıdır." },
        { status: 400 },
      );
    }

    const db = getDb();
    const duplicate = await db
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(
          ne(categories.id, categoryId),
          sql`lower(trim(${categories.name})) = lower(${name})`,
        ),
      )
      .limit(1);
    if (duplicate.length > 0) {
      return NextResponse.json(
        { error: "Bu isimde başka bir kategori zaten var." },
        { status: 409 },
      );
    }

    const updated = await db
      .update(categories)
      .set({
        name,
        description: String(body.description ?? "").trim().slice(0, 2000) || null,
        imageAlt: String(body.imageAlt ?? "").trim().slice(0, 180) || null,
        sortOrder,
        isActive: body.isActive !== false,
        updatedAt: new Date(),
      })
      .where(eq(categories.id, categoryId))
      .returning({ id: categories.id });

    if (!updated.length) {
      return NextResponse.json({ error: "Kategori bulunamadı." }, { status: 404 });
    }
    return NextResponse.json({ ok: true, id: categoryId });
  } catch (error) {
    console.error("[admin/categories/[id] PATCH]", error);
    const formatted = formatCatalogDbError(error, "Kategori güncellenemedi.");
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
  const categoryId = categoryIdFrom(id);
  if (!categoryId) {
    return NextResponse.json({ error: "Kategori bulunamadı." }, { status: 404 });
  }

  try {
    await ensureCatalogSchemaReady();
    const db = getDb();
    const [usage] = await db
      .select({ value: count(menuItems.id) })
      .from(menuItems)
      .where(eq(menuItems.categoryId, categoryId));
    const productCount = Number(usage?.value ?? 0);
    if (productCount > 0) {
      return NextResponse.json(
        {
          error: `Bu kategoride ${productCount} ürün var. Silmeden önce ürünleri silin veya başka bir kategoriye taşıyın.`,
        },
        { status: 409 },
      );
    }

    await db.delete(categoryImages).where(eq(categoryImages.categoryId, categoryId));
    const deleted = await db
      .delete(categories)
      .where(eq(categories.id, categoryId))
      .returning({ id: categories.id });
    if (!deleted.length) {
      return NextResponse.json({ error: "Kategori bulunamadı." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[admin/categories/[id] DELETE]", error);
    const formatted = formatCatalogDbError(error, "Kategori silinemedi.");
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}

import { max, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { categories } from "@/db/schema";
import { getCurrentAdmin } from "@/lib/admin-auth";
import { getAdminCategories } from "@/lib/admin-data";
import {
  buildUniqueCategorySlug,
  ensureCatalogSchemaReady,
  formatCatalogDbError,
  isPrimaryKeySequenceError,
  syncCatalogSequences,
} from "@/lib/catalog-schema";

export async function GET() {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }
  try {
    return NextResponse.json({ categories: await getAdminCategories() });
  } catch (error) {
    console.error("[admin/categories GET]", error);
    const formatted = formatCatalogDbError(error, "Kategoriler yüklenemedi.");
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}

export async function POST(request: Request) {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ error: "Geçersiz istek." }, { status: 415 });
  }

  try {
    await ensureCatalogSchemaReady();

    const body = (await request.json()) as Record<string, unknown>;
    const name = String(body.name ?? "").trim().slice(0, 80);
    if (!name) {
      return NextResponse.json({ error: "Kategori adı zorunludur." }, { status: 400 });
    }

    const hasExplicitOrder =
      body.sortOrder !== undefined && body.sortOrder !== null && String(body.sortOrder).trim() !== "";
    const requestedOrder = Number(body.sortOrder);
    if (
      hasExplicitOrder &&
      (!Number.isInteger(requestedOrder) || requestedOrder < 0 || requestedOrder > 10_000)
    ) {
      return NextResponse.json({ error: "Sıralama bilgisi 0 ile 10000 arasında bir tam sayı olmalıdır." }, { status: 400 });
    }

    const db = getDb();

    const existingSameName = await db
      .select({ id: categories.id })
      .from(categories)
      .where(sql`lower(trim(${categories.name})) = lower(${name})`)
      .limit(1);
    if (existingSameName.length > 0) {
      return NextResponse.json(
        { error: "Bu isimde bir kategori zaten var." },
        { status: 409 },
      );
    }

    const [position] = await db
      .select({ value: max(categories.sortOrder) })
      .from(categories);
    const sortOrder = hasExplicitOrder ? requestedOrder : (position?.value ?? 0) + 1;

    const slug = await buildUniqueCategorySlug(name);
    const payload = {
      name,
      slug,
      description: String(body.description ?? "").trim().slice(0, 2000) || null,
      imageAlt: String(body.imageAlt ?? "").trim().slice(0, 180) || null,
      sortOrder,
      isActive: body.isActive !== false,
      updatedAt: new Date(),
    };

    let created: { id: number } | undefined;
    try {
      [created] = await db
        .insert(categories)
        .values(payload)
        .returning({ id: categories.id });
    } catch (insertError) {
      if (isPrimaryKeySequenceError(insertError)) {
        await syncCatalogSequences();
        const retrySlug = await buildUniqueCategorySlug(name);
        [created] = await db
          .insert(categories)
          .values({ ...payload, slug: retrySlug })
          .returning({ id: categories.id });
      } else {
        throw insertError;
      }
    }

    if (!created) {
      return NextResponse.json({ error: "Kategori oluşturulamadı." }, { status: 500 });
    }

    return NextResponse.json({ ok: true, id: created.id }, { status: 201 });
  } catch (error) {
    console.error("[admin/categories POST]", error);
    const formatted = formatCatalogDbError(error, "Kategori kaydedilemedi.");
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}

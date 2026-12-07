import { eq, max } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { categories, menuItems } from "@/db/schema";
import { getCurrentAdmin } from "@/lib/admin-auth";
import { getAdminProducts } from "@/lib/admin-data";
import {
  buildUniqueProductSlug,
  ensureCatalogSchemaReady,
  formatCatalogDbError,
  isPrimaryKeySequenceError,
  syncCatalogSequences,
} from "@/lib/catalog-schema";

const accents = new Set(["berry", "cream", "coffee", "citrus", "avocado"]);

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

function normalizeProductInput(body: Record<string, unknown>) {
  const name = String(body.name ?? "").trim().slice(0, 120);
  const description = String(body.shortDescription ?? "").trim().slice(0, 500);
  const categoryId = Number(body.categoryId);

  if (!name) {
    throw new Error("Ürün adı zorunludur.");
  }
  if (!description) {
    throw new Error("Kısa açıklama zorunludur.");
  }
  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    throw new Error("Lütfen geçerli bir kategori seçin.");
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

  const rawAccent = String(body.accent ?? "cream");

  return {
    categoryId,
    rawSlugSource: String(body.slug ?? "").trim() || name,
    name,
    description,
    longDescription: String(body.longDescription ?? "").trim().slice(0, 5000) || null,
    allergenInfo: String(body.allergenInfo ?? "").trim().slice(0, 1000) || null,
    estimatedCalories,
    imageAlt: String(body.imageAlt ?? "").trim().slice(0, 180) || null,
    priceInKurus,
    badge: String(body.badge ?? "").trim().slice(0, 40) || null,
    accent: accents.has(rawAccent) ? rawAccent : "cream",
    prepStation: body.prepStation === "counter" ? "counter" : "kitchen",
    explicitSortOrder,
    isFeatured: Boolean(body.isFeatured),
    isActive: body.isActive !== false,
  };
}

export async function GET(request: Request) {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }
  try {
    const url = new URL(request.url);
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 10);
    const query = url.searchParams.get("query") ?? "";
    const rawStatus = url.searchParams.get("status");
    const status = rawStatus === "active" || rawStatus === "passive" ? rawStatus : "all";
    return NextResponse.json(
      await getAdminProducts({
        page: Number.isFinite(page) ? page : 1,
        pageSize: Number.isFinite(pageSize) ? pageSize : 10,
        query,
        status,
      }),
    );
  } catch (error) {
    console.error("[admin/products GET]", error);
    const formatted = formatCatalogDbError(error, "Ürünler yüklenemedi.");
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
    const normalized = normalizeProductInput(body);
    const db = getDb();

    const [categoryRow] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, normalized.categoryId))
      .limit(1);
    if (!categoryRow) {
      return NextResponse.json(
        { error: "Seçilen kategori bulunamadı. Lütfen önce bir kategori seçin." },
        { status: 400 },
      );
    }

    const [position] = await db
      .select({ value: max(menuItems.sortOrder) })
      .from(menuItems);
    const sortOrder = normalized.explicitSortOrder ?? (position?.value ?? 0) + 1;
    const slug = await buildUniqueProductSlug(normalized.rawSlugSource);

    const payload = {
      categoryId: normalized.categoryId,
      slug,
      name: normalized.name,
      description: normalized.description,
      longDescription: normalized.longDescription,
      allergenInfo: normalized.allergenInfo,
      estimatedCalories: normalized.estimatedCalories,
      imageAlt: normalized.imageAlt,
      priceInKurus: normalized.priceInKurus,
      badge: normalized.badge,
      accent: normalized.accent,
      prepStation: normalized.prepStation,
      sortOrder,
      isFeatured: normalized.isFeatured,
      isActive: normalized.isActive,
      updatedAt: new Date(),
    };

    let created: { id: number } | undefined;
    try {
      [created] = await db
        .insert(menuItems)
        .values(payload)
        .returning({ id: menuItems.id });
    } catch (insertError) {
      if (isPrimaryKeySequenceError(insertError)) {
        await syncCatalogSequences();
        const retrySlug = await buildUniqueProductSlug(normalized.rawSlugSource);
        [created] = await db
          .insert(menuItems)
          .values({ ...payload, slug: retrySlug })
          .returning({ id: menuItems.id });
      } else {
        throw insertError;
      }
    }

    if (!created) {
      return NextResponse.json({ error: "Ürün oluşturulamadı." }, { status: 500 });
    }

    return NextResponse.json({ ok: true, id: created.id }, { status: 201 });
  } catch (error) {
    console.error("[admin/products POST]", error);
    const formatted = formatCatalogDbError(error, "Ürün kaydedilemedi.");
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}

import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { categories, categoryImages } from "@/db/schema";
import { getCurrentAdmin } from "@/lib/admin-auth";
import {
  ensureCatalogSchemaReady,
  formatCatalogDbError,
  isPrimaryKeySequenceError,
  syncCatalogSequences,
} from "@/lib/catalog-schema";

const mimeByExtension: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

const allowedTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const maxFileSize = 12 * 1024 * 1024;

function parseId(value: string) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function resolveMimeType(file: File): string | null {
  const rawType = (file.type || "").toLowerCase().trim();
  const normalized = rawType === "image/jpg" ? "image/jpeg" : rawType;
  if (allowedTypes.has(normalized)) return normalized;

  const ext = (file.name || "").split(".").pop()?.toLowerCase() ?? "";
  return mimeByExtension[ext] ?? null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }
  const { id } = await context.params;
  const categoryId = parseId(id);
  if (!categoryId) {
    return NextResponse.json({ error: "Kategori bulunamadı." }, { status: 404 });
  }

  try {
    await ensureCatalogSchemaReady();
    const db = getDb();

    const [exists] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, categoryId))
      .limit(1);
    if (!exists) {
      return NextResponse.json({ error: "Kategori bulunamadı." }, { status: 404 });
    }

    const formData = await request.formData();
    const image = formData.get("image");
    if (!(image instanceof File) || image.size <= 0) {
      return NextResponse.json(
        { error: "Lütfen geçerli bir görsel dosyası seçin." },
        { status: 400 },
      );
    }

    const mimeType = resolveMimeType(image);
    if (!mimeType) {
      return NextResponse.json(
        { error: "JPG, PNG, WebP, GIF veya AVIF formatında bir görsel seçin." },
        { status: 400 },
      );
    }
    if (image.size > maxFileSize) {
      return NextResponse.json(
        { error: "Görsel en fazla 12 MB olabilir." },
        { status: 400 },
      );
    }

    const imageBuffer = Buffer.from(await image.arrayBuffer());
    const now = new Date();
    const upsert = () =>
      db
        .insert(categoryImages)
        .values({
          categoryId,
          data: imageBuffer,
          mimeType,
          sizeInBytes: imageBuffer.byteLength,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: categoryImages.categoryId,
          set: {
            data: imageBuffer,
            mimeType,
            sizeInBytes: imageBuffer.byteLength,
            updatedAt: now,
          },
        });

    try {
      await upsert();
    } catch (upsertError) {
      if (isPrimaryKeySequenceError(upsertError)) {
        await syncCatalogSequences();
        await upsert();
      } else {
        throw upsertError;
      }
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[admin/categories/[id]/image POST]", error);
    const formatted = formatCatalogDbError(error, "Kategori görseli yüklenemedi.");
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
  const categoryId = parseId(id);
  if (!categoryId) {
    return NextResponse.json({ error: "Kategori bulunamadı." }, { status: 404 });
  }
  try {
    await ensureCatalogSchemaReady();
    const db = getDb();
    await db.delete(categoryImages).where(eq(categoryImages.categoryId, categoryId));
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[admin/categories/[id]/image DELETE]", error);
    const formatted = formatCatalogDbError(error, "Kategori görseli kaldırılamadı.");
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}

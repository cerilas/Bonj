import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { categoryImages } from "@/db/schema";
import { ensureCatalogSchemaReady } from "@/lib/catalog-schema";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const categoryId = Number(id);
  if (!Number.isInteger(categoryId) || categoryId < 1) {
    return new Response("Not found", { status: 404 });
  }

  try {
    await ensureCatalogSchemaReady();
    const db = getDb();
    const [image] = await db
      .select({
        data: categoryImages.data,
        mimeType: categoryImages.mimeType,
        updatedAt: categoryImages.updatedAt,
      })
      .from(categoryImages)
      .where(eq(categoryImages.categoryId, categoryId))
      .limit(1);
    if (!image) return new Response("Not found", { status: 404 });

    const hasVersion = new URL(request.url).searchParams.has("v");
    return new Response(new Uint8Array(image.data), {
      headers: {
        "Content-Type": image.mimeType,
        "Cache-Control": hasVersion
          ? "public, max-age=31536000, immutable"
          : "public, max-age=60, must-revalidate",
        "Last-Modified": image.updatedAt.toUTCString(),
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("[menu/category-images/[id] GET]", error);
    return new Response("Not found", { status: 404 });
  }
}

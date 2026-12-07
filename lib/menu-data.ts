import { and, asc, count, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  categories,
  categoryImages,
  menuItems as menuItemsTable,
  productImages,
} from "@/db/schema";
import {
  menuItems as fallbackMenuItems,
  type MenuItem,
} from "@/lib/menu";
import { ensureCatalogSchemaReady } from "@/lib/catalog-schema";

export async function getPublicMenuItems(): Promise<MenuItem[]> {
  await ensureCatalogSchemaReady();
  const db = getDb();
  const rows = await db
    .select({
      id: menuItemsTable.id,
      slug: menuItemsTable.slug,
      name: menuItemsTable.name,
      description: menuItemsTable.description,
      longDescription: menuItemsTable.longDescription,
      allergenInfo: menuItemsTable.allergenInfo,
      estimatedCalories: menuItemsTable.estimatedCalories,
      imageAlt: menuItemsTable.imageAlt,
      categoryId: categories.id,
      category: categories.slug,
      categoryName: categories.name,
      categoryDescription: categories.description,
      categoryImageAlt: categories.imageAlt,
      categoryImageId: categoryImages.id,
      categoryImageUpdatedAt: categoryImages.updatedAt,
      badge: menuItemsTable.badge,
      accent: menuItemsTable.accent,
      prepStation: menuItemsTable.prepStation,
      priceInKurus: menuItemsTable.priceInKurus,
      imageId: productImages.id,
      imageUpdatedAt: productImages.updatedAt,
    })
    .from(menuItemsTable)
    .innerJoin(categories, eq(menuItemsTable.categoryId, categories.id))
    .leftJoin(productImages, eq(productImages.menuItemId, menuItemsTable.id))
    .leftJoin(categoryImages, eq(categoryImages.categoryId, categories.id))
    .where(
      and(
        eq(menuItemsTable.isActive, true),
        eq(categories.isActive, true),
      ),
    )
    .orderBy(asc(categories.sortOrder), asc(menuItemsTable.sortOrder), asc(menuItemsTable.id));

  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    longDescription: row.longDescription,
    allergenInfo: row.allergenInfo,
    estimatedCalories: row.estimatedCalories,
    imageAlt: row.imageAlt,
    imageUrl: row.imageId
      ? `/api/menu/images/${row.id}?v=${row.imageUpdatedAt?.getTime() ?? 0}`
      : null,
    priceInKurus: row.priceInKurus,
    category: row.category || `kategori-${row.categoryId}`,
    categoryName: row.categoryName,
    categoryDescription: row.categoryDescription,
    categoryImageAlt: row.categoryImageAlt,
    categoryImageUrl: row.categoryImageId
      ? `/api/menu/category-images/${row.categoryId}?v=${row.categoryImageUpdatedAt?.getTime() ?? 0}`
      : null,
    badge: row.badge ?? undefined,
    accent: (["berry", "cream", "coffee", "citrus", "avocado"].includes(
      row.accent,
    )
      ? row.accent
      : "cream") as MenuItem["accent"],
    prepStation: row.prepStation === "counter" ? "counter" : "kitchen",
  }));
}

export async function getPublicMenuWithFallback() {
  try {
    const items = await getPublicMenuItems();
    if (items.length > 0) return items;

    const db = getDb();
    const [[itemCount], [catCount]] = await Promise.all([
      db.select({ value: count(menuItemsTable.id) }).from(menuItemsTable),
      db.select({ value: count(categories.id) }).from(categories),
    ]);
    const hasConfiguredCatalog =
      Number(itemCount?.value ?? 0) > 0 || Number(catCount?.value ?? 0) > 0;
    return hasConfiguredCatalog ? [] : fallbackMenuItems;
  } catch {
    console.warn("Menu database is unavailable; using the curated fallback.");
    return fallbackMenuItems;
  }
}

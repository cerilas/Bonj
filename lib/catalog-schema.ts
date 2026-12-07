import { and, like, ne, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { categories, menuItems } from "@/db/schema";
import { ensureKitchenSchemaReady } from "@/lib/admin-tables";

let catalogSchemaEnsured = false;
let catalogSchemaInFlight: Promise<void> | null = null;

export async function syncCatalogSequences() {
  const db = getDb();
  await db.execute(sql`
    select setval(
      pg_get_serial_sequence('categories', 'id'),
      coalesce((select max(id) from categories), 1),
      exists(select 1 from categories)
    )
    where pg_get_serial_sequence('categories', 'id') is not null
  `);
  await db.execute(sql`
    select setval(
      pg_get_serial_sequence('category_images', 'id'),
      coalesce((select max(id) from category_images), 1),
      exists(select 1 from category_images)
    )
    where pg_get_serial_sequence('category_images', 'id') is not null
  `);
  await db.execute(sql`
    select setval(
      pg_get_serial_sequence('menu_items', 'id'),
      coalesce((select max(id) from menu_items), 1),
      exists(select 1 from menu_items)
    )
    where pg_get_serial_sequence('menu_items', 'id') is not null
  `);
  await db.execute(sql`
    select setval(
      pg_get_serial_sequence('product_images', 'id'),
      coalesce((select max(id) from product_images), 1),
      exists(select 1 from product_images)
    )
    where pg_get_serial_sequence('product_images', 'id') is not null
  `);
}

export async function ensureCatalogSchemaReady() {
  await ensureKitchenSchemaReady();
  if (catalogSchemaEnsured) return;
  if (catalogSchemaInFlight) return catalogSchemaInFlight;

  catalogSchemaInFlight = (async () => {
    const db = getDb();

    await db.execute(sql`
      alter table categories
      add column if not exists description text
    `);
    await db.execute(sql`
      alter table categories
      add column if not exists image_alt varchar(180)
    `);
    await db.execute(sql`
      alter table categories
      add column if not exists sort_order integer not null default 0
    `);
    await db.execute(sql`
      alter table categories
      add column if not exists is_active boolean not null default true
    `);
    await db.execute(sql`
      alter table categories
      add column if not exists created_at timestamptz not null default now()
    `);
    await db.execute(sql`
      alter table categories
      add column if not exists updated_at timestamptz not null default now()
    `);
    await db.execute(sql`
      create unique index if not exists categories_slug_uidx
      on categories (slug)
    `);

    await db.execute(sql`
      create table if not exists category_images (
        id serial primary key,
        category_id integer not null references categories(id) on delete cascade,
        data bytea not null,
        mime_type varchar(48) not null,
        size_in_bytes integer not null,
        updated_at timestamptz not null default now()
      )
    `);
    await db.execute(sql`
      create unique index if not exists category_images_category_uidx
      on category_images (category_id)
    `);

    await db.execute(sql`
      alter table menu_items
      add column if not exists long_description text
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists allergen_info text
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists estimated_calories integer
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists image_alt varchar(180)
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists price_in_kurus integer
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists badge varchar(40)
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists accent varchar(24) not null default 'cream'
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists prep_station varchar(24) not null default 'kitchen'
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists sort_order integer not null default 0
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists is_featured boolean not null default false
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists is_active boolean not null default true
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists created_at timestamptz not null default now()
    `);
    await db.execute(sql`
      alter table menu_items
      add column if not exists updated_at timestamptz not null default now()
    `);
    await db.execute(sql`
      create unique index if not exists menu_items_slug_uidx
      on menu_items (slug)
    `);

    await db.execute(sql`
      create table if not exists product_images (
        id serial primary key,
        menu_item_id integer not null references menu_items(id) on delete cascade,
        data bytea not null,
        mime_type varchar(48) not null,
        size_in_bytes integer not null,
        updated_at timestamptz not null default now()
      )
    `);
    await db.execute(sql`
      create unique index if not exists product_images_menu_item_uidx
      on product_images (menu_item_id)
    `);

    await syncCatalogSequences();
    catalogSchemaEnsured = true;
  })();

  try {
    await catalogSchemaInFlight;
  } finally {
    catalogSchemaInFlight = null;
  }
}

export function slugifyCatalogText(value: string, maxLength = 60): string {
  const turkishMap: Record<string, string> = {
    ç: "c",
    Ç: "c",
    ğ: "g",
    Ğ: "g",
    ı: "i",
    I: "i",
    İ: "i",
    ö: "o",
    Ö: "o",
    ş: "s",
    Ş: "s",
    ü: "u",
    Ü: "u",
  };
  return value
    .replace(/[çÇğĞıIİöÖşŞüÜ]/g, (ch) => turkishMap[ch] ?? ch)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}

export async function buildUniqueCategorySlug(
  rawName: string,
  excludeCategoryId?: number,
): Promise<string> {
  const db = getDb();
  const base = slugifyCatalogText(rawName, 52) || "kategori";
  const rows = await db
    .select({ slug: categories.slug })
    .from(categories)
    .where(
      excludeCategoryId
        ? and(like(categories.slug, `${base}%`), ne(categories.id, excludeCategoryId))
        : like(categories.slug, `${base}%`),
    );

  const taken = new Set(rows.map((row) => row.slug));
  if (!taken.has(base)) return base;

  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export async function buildUniqueProductSlug(
  rawNameOrSlug: string,
  excludeProductId?: number,
): Promise<string> {
  const db = getDb();
  const base = slugifyCatalogText(rawNameOrSlug, 80) || "urun";
  const rows = await db
    .select({ slug: menuItems.slug })
    .from(menuItems)
    .where(
      excludeProductId
        ? and(like(menuItems.slug, `${base}%`), ne(menuItems.id, excludeProductId))
        : like(menuItems.slug, `${base}%`),
    );

  const taken = new Set(rows.map((row) => row.slug));
  if (!taken.has(base)) return base;

  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

type PgLikeError = {
  code?: string;
  constraint?: string;
  constraint_name?: string;
  detail?: string;
  message?: string;
};

export function extractPgError(error: unknown): PgLikeError | null {
  let cursor: unknown = error;
  for (let depth = 0; depth < 5 && cursor && typeof cursor === "object"; depth += 1) {
    const record = cursor as Record<string, unknown>;
    if (typeof record.code === "string") {
      return {
        code: record.code,
        constraint:
          typeof record.constraint_name === "string"
            ? record.constraint_name
            : typeof record.constraint === "string"
              ? record.constraint
              : undefined,
        detail: typeof record.detail === "string" ? record.detail : undefined,
        message: typeof record.message === "string" ? record.message : undefined,
      };
    }
    cursor = record.cause;
  }
  return null;
}

export function isPrimaryKeySequenceError(error: unknown): boolean {
  const pgErr = extractPgError(error);
  if (!pgErr || pgErr.code !== "23505") return false;
  const constraint = (pgErr.constraint ?? "").toLowerCase();
  const detail = (pgErr.detail ?? "").toLowerCase();
  return constraint.endsWith("_pkey") || detail.includes("key (id)=");
}

export function formatCatalogDbError(
  error: unknown,
  fallbackMessage: string,
): { message: string; status: number } {
  const pgErr = extractPgError(error);
  if (pgErr) {
    const constraint = (pgErr.constraint ?? "").toLowerCase();
    const detail = (pgErr.detail ?? "").toLowerCase();
    if (pgErr.code === "23505") {
      if (constraint.includes("categories_slug") || detail.includes("(slug)=")) {
        return { message: "Bu isimde veya bağlantıda bir kayıt zaten mevcut.", status: 409 };
      }
      if (constraint.includes("menu_items_slug")) {
        return { message: "Aynı bağlantıya sahip bir ürün zaten mevcut.", status: 409 };
      }
      return { message: "Bu kayıt zaten mevcut. Lütfen bilgileri kontrol edin.", status: 409 };
    }
    if (pgErr.code === "23503") {
      if (constraint.includes("category_id")) {
        return {
          message: "Seçilen kategori bulunamadı veya bu kategoriye bağlı ürünler var.",
          status: 409,
        };
      }
      return {
        message: "Bu kayıt başka verilerle ilişkili olduğu için işlem tamamlanamadı.",
        status: 409,
      };
    }
    if (pgErr.code === "22001") {
      return { message: "Girilen metinlerden biri izin verilen uzunluğu aşıyor.", status: 400 };
    }
    if (pgErr.code === "22P02" || pgErr.code === "22003") {
      return { message: "Sayısal alanlardan biri geçersiz.", status: 400 };
    }
    return { message: fallbackMessage, status: 500 };
  }

  if (error instanceof Error) {
    const raw = error.message || "";
    if (raw.startsWith("Failed query:") || raw.toLowerCase().includes("insert into ")) {
      return { message: fallbackMessage, status: 500 };
    }
    return { message: raw || fallbackMessage, status: 400 };
  }

  return { message: fallbackMessage, status: 500 };
}

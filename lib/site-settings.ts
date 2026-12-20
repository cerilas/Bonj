import { eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { siteSettings } from "@/db/schema";
import { BONJ_STORE_COORDS, type StoreOrderSettings } from "@/lib/delivery-zone";

const MENU_COMING_SOON_KEY = "menu_coming_soon";
const DELIVERY_ENABLED_KEY = "order_delivery_enabled";
const DELIVERY_CLOSED_MESSAGE_KEY = "order_delivery_closed_message";
const DELIVERY_RADIUS_METERS_KEY = "order_delivery_radius_meters";
const DEFAULT_DELIVERY_RADIUS_METERS = 5000;

let siteSettingsReady = false;

async function ensureSiteSettingsTable() {
  if (siteSettingsReady) return;
  const db = getDb();
  await db.execute(sql`
    create table if not exists site_settings (
      key varchar(64) primary key,
      value text not null,
      updated_at timestamptz not null default now()
    )
  `);
  siteSettingsReady = true;
}

async function upsertSetting(key: string, value: string, now = new Date()) {
  const db = getDb();
  await db
    .insert(siteSettings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value, updatedAt: now },
    });
}

/**
 * Whether the public QR menu (/menu) should show the "Yakında" screen.
 * Fails open (menu stays visible) if the database cannot be reached, so a
 * transient error never hides a menu that is meant to be live.
 */
export async function getMenuComingSoon(): Promise<boolean> {
  try {
    await ensureSiteSettingsTable();
    const db = getDb();
    const [row] = await db
      .select({ value: siteSettings.value })
      .from(siteSettings)
      .where(eq(siteSettings.key, MENU_COMING_SOON_KEY))
      .limit(1);
    return row?.value === "true";
  } catch (error) {
    console.error("[site-settings] Menü durumu okunamadı.", error);
    return false;
  }
}

export async function setMenuComingSoon(enabled: boolean): Promise<boolean> {
  await ensureSiteSettingsTable();
  await upsertSetting(MENU_COMING_SOON_KEY, String(enabled));
  return enabled;
}

export async function getStoreOrderSettings(): Promise<StoreOrderSettings> {
  try {
    await ensureSiteSettingsTable();
    const db = getDb();
    const rows = await db
      .select({ key: siteSettings.key, value: siteSettings.value })
      .from(siteSettings)
      .where(
        inArray(siteSettings.key, [
          DELIVERY_ENABLED_KEY,
          DELIVERY_CLOSED_MESSAGE_KEY,
          DELIVERY_RADIUS_METERS_KEY,
        ]),
      );

    const byKey = new Map(rows.map((r) => [r.key, r.value]));
    const rawEnabled = byKey.get(DELIVERY_ENABLED_KEY);
    const deliveryEnabled = rawEnabled === undefined ? true : rawEnabled !== "false";

    const rawMsg = byKey.get(DELIVERY_CLOSED_MESSAGE_KEY)?.trim() ?? "";
    const rawRadius = byKey.get(DELIVERY_RADIUS_METERS_KEY);
    const parsedRadius = rawRadius !== undefined ? Number(rawRadius) : DEFAULT_DELIVERY_RADIUS_METERS;
    const deliveryRadiusMeters =
      Number.isFinite(parsedRadius) && parsedRadius >= 0 && parsedRadius <= 100_000
        ? Math.round(parsedRadius)
        : DEFAULT_DELIVERY_RADIUS_METERS;

    return {
      deliveryEnabled,
      deliveryClosedMessage: rawMsg || null,
      deliveryRadiusMeters,
      storeLocation: { ...BONJ_STORE_COORDS },
    };
  } catch (error) {
    console.error("[site-settings] Sipariş ayarları okunamadı.", error);
    return {
      deliveryEnabled: true,
      deliveryClosedMessage: null,
      deliveryRadiusMeters: DEFAULT_DELIVERY_RADIUS_METERS,
      storeLocation: { ...BONJ_STORE_COORDS },
    };
  }
}

export async function updateStoreOrderSettings(patch: {
  deliveryEnabled?: boolean;
  deliveryClosedMessage?: string | null;
  deliveryRadiusMeters?: number;
}): Promise<StoreOrderSettings> {
  await ensureSiteSettingsTable();
  const current = await getStoreOrderSettings();
  const now = new Date();

  const nextEnabled =
    typeof patch.deliveryEnabled === "boolean"
      ? patch.deliveryEnabled
      : current.deliveryEnabled;

  const nextMessage =
    patch.deliveryClosedMessage !== undefined
      ? String(patch.deliveryClosedMessage ?? "").trim().slice(0, 300)
      : (current.deliveryClosedMessage ?? "");

  let nextRadius = current.deliveryRadiusMeters;
  if (patch.deliveryRadiusMeters !== undefined) {
    const val = Math.round(Number(patch.deliveryRadiusMeters));
    if (!Number.isFinite(val) || val < 0 || val > 100_000) {
      throw new Error("Teslimat mesafesi 0 ile 100.000 metre (100 km) arasında olmalıdır.");
    }
    nextRadius = val;
  }

  await upsertSetting(DELIVERY_ENABLED_KEY, String(nextEnabled), now);
  await upsertSetting(DELIVERY_CLOSED_MESSAGE_KEY, nextMessage, now);
  await upsertSetting(DELIVERY_RADIUS_METERS_KEY, String(nextRadius), now);

  return {
    deliveryEnabled: nextEnabled,
    deliveryClosedMessage: nextMessage || null,
    deliveryRadiusMeters: nextRadius,
    storeLocation: { ...BONJ_STORE_COORDS },
  };
}

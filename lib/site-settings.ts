import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { siteSettings } from "@/db/schema";

const MENU_COMING_SOON_KEY = "menu_coming_soon";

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
  const db = getDb();
  const now = new Date();
  await db
    .insert(siteSettings)
    .values({ key: MENU_COMING_SOON_KEY, value: String(enabled), updatedAt: now })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value: String(enabled), updatedAt: now },
    });
  return enabled;
}

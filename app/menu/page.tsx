import type { Metadata } from "next";
import { MenuExperience } from "./MenuExperience";
import { MenuComingSoon } from "./MenuComingSoon";
import { getPublicMenuWithFallback } from "@/lib/menu-data";
import { getMenuComingSoon } from "@/lib/site-settings";
import { getCurrentAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Dijital Menü",
  description: "Bonj Cake Story güncel dijital menüsü.",
};

export default async function MenuPage({
  searchParams,
}: {
  searchParams: Promise<{ onizleme?: string }>;
}) {
  if (await getMenuComingSoon()) {
    // Signed-in admins can preview the real menu with ?onizleme=1 while the
    // public "Yakında" screen stays on for customers.
    const { onizleme } = await searchParams;
    const isAdminPreview =
      onizleme === "1" && (await getCurrentAdmin().catch(() => null)) !== null;
    if (!isAdminPreview) return <MenuComingSoon />;
  }

  const items = await getPublicMenuWithFallback();
  return <MenuExperience items={items} />;
}

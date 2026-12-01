import { NextResponse } from "next/server";
import { getCurrentAdmin } from "@/lib/admin-auth";
import { getMenuComingSoon, setMenuComingSoon } from "@/lib/site-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }
  return NextResponse.json({ comingSoon: await getMenuComingSoon() });
}

export async function PUT(request: Request) {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { comingSoon?: unknown };
    if (typeof body.comingSoon !== "boolean") {
      return NextResponse.json({ error: "Geçersiz istek." }, { status: 400 });
    }
    const comingSoon = await setMenuComingSoon(body.comingSoon);
    return NextResponse.json({ ok: true, comingSoon });
  } catch (error) {
    console.error("[admin/menu-status] Menü durumu kaydedilemedi.", error);
    return NextResponse.json({ error: "Menü durumu kaydedilemedi." }, { status: 500 });
  }
}

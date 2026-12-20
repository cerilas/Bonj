import { NextResponse } from "next/server";
import { getCurrentAdmin } from "@/lib/admin-auth";
import { getStoreOrderSettings, updateStoreOrderSettings } from "@/lib/site-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }
  const settings = await getStoreOrderSettings();
  return NextResponse.json({ ok: true, ...settings });
}

export async function PUT(request: Request) {
  if (!(await getCurrentAdmin())) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as {
      deliveryEnabled?: unknown;
      deliveryClosedMessage?: unknown;
      deliveryRadiusMeters?: unknown;
    };

    const patch: {
      deliveryEnabled?: boolean;
      deliveryClosedMessage?: string | null;
      deliveryRadiusMeters?: number;
    } = {};

    if (typeof body.deliveryEnabled === "boolean") {
      patch.deliveryEnabled = body.deliveryEnabled;
    }
    if (body.deliveryClosedMessage !== undefined) {
      patch.deliveryClosedMessage =
        body.deliveryClosedMessage === null ? "" : String(body.deliveryClosedMessage);
    }
    if (body.deliveryRadiusMeters !== undefined) {
      const meters = Number(body.deliveryRadiusMeters);
      if (!Number.isFinite(meters) || meters < 0 || meters > 100_000) {
        return NextResponse.json(
          { error: "Teslimat menzili 0 ile 100.000 metre (100 km) arasında olmalıdır." },
          { status: 400 },
        );
      }
      patch.deliveryRadiusMeters = Math.round(meters);
    }

    const updated = await updateStoreOrderSettings(patch);
    return NextResponse.json({ ok: true, ...updated });
  } catch (error) {
    console.error("[admin/order-settings] Ayarlar kaydedilemedi.", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Sipariş ayarları kaydedilemedi." },
      { status: 400 },
    );
  }
}

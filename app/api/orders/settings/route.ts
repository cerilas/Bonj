import { NextResponse } from "next/server";
import { getStoreOrderSettings } from "@/lib/site-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await getStoreOrderSettings();
  return NextResponse.json(
    { ok: true, ...settings },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}

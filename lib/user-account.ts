import "server-only";

import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { userOtps, users } from "@/db/schema";
import { destroyUserSession, getCurrentUser } from "@/lib/user-auth";

export async function deleteAuthenticatedUserAccount() {
  const current = await getCurrentUser();
  if (!current) {
    return NextResponse.json({ error: "Oturum açmanız gerekiyor." }, { status: 401 });
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.delete(userOtps).where(eq(userOtps.phone, current.phone));
    await tx.delete(users).where(eq(users.id, current.id));
  });

  await destroyUserSession();

  return NextResponse.json({
    ok: true,
    deleted: true,
    message: "Hesabınız, kayıtlı adresleriniz ve aktif oturumlarınız kalıcı olarak silindi.",
  });
}

import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { staffUsers } from "@/db/schema";
import { verifyPassword } from "@/lib/admin-auth";
import { normalizeSmsPhone } from "@/lib/cerilas-sms";
import {
  ensureDemoStaffAccount,
  getDemoStaffOtp,
  getDemoStaffPassword,
  isDemoStaffPhone,
} from "@/lib/demo-accounts";
import { createStaffSession } from "@/lib/staff-auth";

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      phone?: string;
      password?: string;
      code?: string;
    };

    const secret = String(body.password ?? body.code ?? "").trim();
    if (!secret) {
      return NextResponse.json({ error: "Şifre veya doğrulama kodu zorunludur." }, { status: 400 });
    }

    let normalizedPhone: string;
    try {
      normalizedPhone = normalizeSmsPhone(String(body.phone ?? ""));
    } catch {
      return NextResponse.json({ error: "Geçerli bir telefon numarası girin." }, { status: 400 });
    }

    const db = getDb();

    if (isDemoStaffPhone(normalizedPhone)) {
      const demoStaff = await ensureDemoStaffAccount();
      const validDemoSecret =
        secret === getDemoStaffPassword() ||
        secret === getDemoStaffOtp() ||
        verifyPassword(secret, demoStaff.passwordHash);

      if (!validDemoSecret) {
        return NextResponse.json(
          { error: "Telefon numarası veya şifre hatalı." },
          { status: 401 },
        );
      }

      await createStaffSession(demoStaff.id);
      await db
        .update(staffUsers)
        .set({ lastLoginAt: new Date(), updatedAt: new Date() })
        .where(eq(staffUsers.id, demoStaff.id));

      return NextResponse.json({
        ok: true,
        isDemoAccount: true,
        staff: {
          id: demoStaff.id,
          fullName: demoStaff.fullName,
          phone: demoStaff.phone,
          role: demoStaff.role,
        },
      });
    }

    const [staff] = await db
      .select()
      .from(staffUsers)
      .where(eq(staffUsers.phone, normalizedPhone))
      .limit(1);

    if (!staff || !staff.isActive || !verifyPassword(secret, staff.passwordHash)) {
      return NextResponse.json(
        { error: "Telefon numarası veya şifre hatalı." },
        { status: 401 },
      );
    }

    await createStaffSession(staff.id);
    await db
      .update(staffUsers)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(staffUsers.id, staff.id));

    return NextResponse.json({
      ok: true,
      staff: {
        id: staff.id,
        fullName: staff.fullName,
        phone: staff.phone,
        role: staff.role,
      },
    });
  } catch (error) {
    console.error("[staff/login] Giriş başarısız:", error);
    return NextResponse.json({ error: "Giriş yapılamadı." }, { status: 500 });
  }
}

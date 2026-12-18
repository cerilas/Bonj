import "server-only";

import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { staffUsers, users } from "@/db/schema";
import { hashPassword } from "@/lib/admin-auth";
import { normalizeSmsPhone } from "@/lib/cerilas-sms";

export const DEMO_CUSTOMER_NAME = "App Review Müşteri";
export const DEMO_CUSTOMER_EMAIL = "review-customer@bonjcakestory.com";
export const DEMO_STAFF_NAME = "App Review Garson";

export function getDemoCustomerPhone() {
  return normalizeSmsPhone(process.env.DEMO_CUSTOMER_PHONE?.trim() || "5001112233");
}

export function getDemoCustomerOtp() {
  return process.env.DEMO_CUSTOMER_OTP?.trim() || "482910";
}

export function getDemoStaffPhone() {
  return normalizeSmsPhone(process.env.DEMO_STAFF_PHONE?.trim() || "5002223344");
}

export function getDemoStaffPassword() {
  return process.env.DEMO_STAFF_PASSWORD?.trim() || "BonjGarson2026!";
}

export function getDemoStaffOtp() {
  return process.env.DEMO_STAFF_OTP?.trim() || "739152";
}

export function isDemoCustomerPhone(normalizedPhone: string) {
  return normalizedPhone === getDemoCustomerPhone();
}

export function isDemoStaffPhone(normalizedPhone: string) {
  return normalizedPhone === getDemoStaffPhone();
}

export async function ensureDemoCustomerAccount() {
  const demoPhone = getDemoCustomerPhone();
  const db = getDb();

  const [existing] = await db
    .select()
    .from(users)
    .where(eq(users.phone, demoPhone))
    .limit(1);

  if (existing) {
    if (!existing.isActive || !existing.fullName) {
      const [updated] = await db
        .update(users)
        .set({
          isActive: true,
          fullName: existing.fullName || DEMO_CUSTOMER_NAME,
          email: existing.email || DEMO_CUSTOMER_EMAIL,
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing.id))
        .returning();
      return updated;
    }
    return existing;
  }

  const [created] = await db
    .insert(users)
    .values({
      phone: demoPhone,
      fullName: DEMO_CUSTOMER_NAME,
      email: DEMO_CUSTOMER_EMAIL,
      isActive: true,
    })
    .returning();

  return created;
}

export async function ensureDemoStaffAccount() {
  const demoPhone = getDemoStaffPhone();
  const demoPasswordHash = hashPassword(getDemoStaffPassword());
  const db = getDb();

  const [existing] = await db
    .select()
    .from(staffUsers)
    .where(eq(staffUsers.phone, demoPhone))
    .limit(1);

  if (existing) {
    if (!existing.isActive || existing.role !== "garson") {
      const [updated] = await db
        .update(staffUsers)
        .set({
          isActive: true,
          role: "garson",
          updatedAt: new Date(),
        })
        .where(eq(staffUsers.id, existing.id))
        .returning();
      return updated;
    }
    return existing;
  }

  const [created] = await db
    .insert(staffUsers)
    .values({
      fullName: DEMO_STAFF_NAME,
      phone: demoPhone,
      role: "garson",
      passwordHash: demoPasswordHash,
      isActive: true,
    })
    .returning();

  return created;
}

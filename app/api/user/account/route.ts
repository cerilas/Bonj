import { NextResponse } from "next/server";
import { deleteAuthenticatedUserAccount } from "@/lib/user-account";

export async function DELETE() {
  try {
    return await deleteAuthenticatedUserAccount();
  } catch (error) {
    console.error("[user/account DELETE]", error);
    return NextResponse.json({ error: "Hesap silinemedi." }, { status: 500 });
  }
}

export async function POST() {
  try {
    return await deleteAuthenticatedUserAccount();
  } catch (error) {
    console.error("[user/account POST]", error);
    return NextResponse.json({ error: "Hesap silinemedi." }, { status: 500 });
  }
}

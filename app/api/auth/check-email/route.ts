
import { NextRequest, NextResponse } from "next/server";
import { withClient } from "@/lib/db";
import { getRoleMapping } from "@/lib/role-mapping";
import { INACTIVE_ACCOUNT_MESSAGE, lookupAccount } from "@/lib/account-status";

function isSafeIdentifier(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

export async function POST(request: NextRequest) {
  try {
    const { email, role } = await request.json();

    if (
      typeof email !== "string" ||
      typeof role !== "string" ||
      !email.trim()
    ) {
      return NextResponse.json(
        { valid: false, message: "Email and role are required" },
        { status: 400 }
      );
    }

    const mapping = getRoleMapping(role);

    if (
      !mapping ||
      !isSafeIdentifier(mapping.table) ||
      !isSafeIdentifier(mapping.emailColumn)
    ) {
      return NextResponse.json(
        { valid: false, message: "Invalid role selected" },
        { status: 400 }
      );
    }

    const { status } = await withClient((client) =>
      lookupAccount(client, role, { email })
    );

    if (status === "not_found") {
      return NextResponse.json({
        valid: false,
        status,
        message: `No ${role} found with this email. Please contact your administrator.`,
      });
    }

    // Inactive: stop here, before the Google chooser opens. No role cookie is
    // set, so the Google callback refuses this login even if it is forced.
    if (status === "inactive") {
      return NextResponse.json({
        valid: false,
        status,
        message: INACTIVE_ACCOUNT_MESSAGE,
      });
    }

    // This is only email validation.
    // Login activity will be inserted after Google authentication succeeds.
    const response = NextResponse.json({
      valid: true,
      status,
      message: "User validated successfully",
    });

    // Pass the selected role securely to the Google authentication callback.
    response.cookies.set("pending_login_role", role, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 300,
    });

    return response;
  } catch (error) {
    console.error("Email validation error:", error);

    return NextResponse.json(
      {
        valid: false,
        message: "Unable to validate email. Please try again.",
      },
      { status: 500 }
    );
  }
}

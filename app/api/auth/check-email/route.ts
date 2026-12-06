
import { NextRequest, NextResponse } from "next/server";
import { withClient } from "@/lib/db";
import { getRoleMapping } from "@/lib/role-mapping";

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

    const emailLower = email.trim().toLowerCase();

    const result = await withClient(async (client) => {
      return client.query(
        `SELECT 1
         FROM ${mapping.table}
         WHERE LOWER(${mapping.emailColumn}::text) = $1
         LIMIT 1`,
        [emailLower]
      );
    });

    if (result.rows.length === 0) {
      return NextResponse.json({
        valid: false,
        message: `No ${role} found with this email. Please contact your administrator.`,
      });
    }

    // This is only email validation.
    // Login activity will be inserted after Google authentication succeeds.
    const response = NextResponse.json({
      valid: true,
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

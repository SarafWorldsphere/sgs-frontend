
import { NextResponse } from "next/server";
import { withClient } from "@/lib/db";

export async function GET() {
  try {
    const result = await withClient(async (client) => {
      return await client.query(
        `SELECT role_id, role_name
         FROM public.roles
         WHERE role_name IS NOT NULL
           AND TRIM(role_name) <> ''
         ORDER BY role_name`
      );
    });

    return NextResponse.json({
      roles: result.rows,
    });
  } catch (error) {
    console.error("Error fetching roles:", error);

    return NextResponse.json(
      { message: "Failed to fetch roles" },
      { status: 500 }
    );
  }
}

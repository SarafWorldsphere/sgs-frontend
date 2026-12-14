
// app/api/auth/check-phone/route.ts

import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";

import { withClient } from "@/lib/db";
import { getRoleMapping } from "@/lib/role-mapping";
import {
  SSS_STUDENT_TENANT,
  studentAccessSql,
  studentPhoneVariants,
  STUDENT_ACCESS_DENIED
} from "@/lib/student-identifiers";
import { sendOtpSms } from "@/lib/nimbus-sms";

import { publicSchoolConfig } from "@saraswati/tenant-kit/resolve";

// Normalize phone number
function normalizePhone(phone: string): string {
  return phone.replace(/[\s\-\(\)\.]/g, "");
}

// Validate phone number
function isValidPhone(phone: string, allowInternationalPrefix: boolean): boolean {
  const cleaned = normalizePhone(phone);

  const isIndianMobile = /^[6-9]\d{9}$/.test(cleaned);
  const isGenericPhone = (allowInternationalPrefix ? /^\+?[0-9]{10,15}$/ : /^[0-9]{10,15}$/).test(cleaned);

  return isIndianMobile || isGenericPhone;
}

// Generate possible phone lookup values
function phoneLookupValues(phone: string): string[] {
  const cleaned = normalizePhone(phone);

  if (!cleaned) return [];

  const values = [cleaned];

  if (cleaned.length === 10) {
    values.push(`+91${cleaned}`);
  }

  if (cleaned.startsWith("91") && cleaned.length === 12) {
    values.push(cleaned.slice(2));
  }

  return Array.from(new Set(values));
}

// Validate SQL identifiers
function isSafeIdentifier(identifier: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier);
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { phone, role } = body;

    // Validate required fields
    if (!phone || !role) {
      return NextResponse.json(
        {
          valid: false,
          message: "Phone number and role are required"
        },
        { status: 400 }
      );
    }

    // Validate role
    const mapping = getRoleMapping(role);

    if (!mapping) {
      return NextResponse.json(
        {
          valid: false,
          message: "Invalid role selected"
        },
        { status: 400 }
      );
    }

    // Validate phone number
    const tenantId = (await headers()).get("x-saraswati-tenant-id");
    const sssStudent = role === "Student" && tenantId === SSS_STUDENT_TENANT;
    const phoneValues = sssStudent ? studentPhoneVariants(phone) : phoneLookupValues(phone);
    const stripPhonePattern = sssStudent ? "[^0-9]" : "[^0-9+]";

    if (phoneValues.length === 0 || !isValidPhone(phone, sssStudent)) {
      return NextResponse.json(
        {
          valid: false,
          message: "Please enter a valid phone number."
        },
        { status: 400 }
      );
    }

    const { table, phoneColumn } = mapping;

    if (
      !isSafeIdentifier(table) ||
      !isSafeIdentifier(phoneColumn)
    ) {
      return NextResponse.json(
        {
          valid: false,
          message: "Phone login is not configured correctly."
        },
        { status: 500 }
      );
    }

    // Find user by phone number
    const placeholders = phoneValues
      .map((_, index) => `$${index + 1}`)
      .join(", ");

    const query = `
      SELECT ${sssStudent ? "1" : "*"}
      FROM ${table}
      WHERE REGEXP_REPLACE(
        COALESCE(${phoneColumn}::text, ''),
        '${stripPhonePattern}',
        '',
        'g'
      ) IN (${placeholders})
      ${studentAccessSql(role)}
      ${role === "Student" ? "AND COALESCE(is_active, true) AND COALESCE(record_status, 'Active') = 'Active'" : ""}
      LIMIT 1
    `;

    const result = await withClient(async (client) => {
      return await client.query(query, phoneValues);
    });

    if (result.rows.length === 0) {
      return NextResponse.json({
        valid: false,
        message:
          role === "Student"
            ? STUDENT_ACCESS_DENIED
            : `No ${role} found with this phone number. Please contact your administrator.`
      });
    }

    // Generate six-digit OTP
    const otp = Math.floor(
      100000 + Math.random() * 900000
    ).toString();

    // Store OTP with tenant isolation and 10-minute expiry
    await withClient(async (client) => {
      await client.query(
        `
          INSERT INTO otp_verifications
            (phone, role, otp, expires_at)
          VALUES
            ($1, $2, $3, NOW() + INTERVAL '10 minutes')
          ON CONFLICT ON CONSTRAINT otp_verifications_phone_role_key
          DO UPDATE SET
            otp = $3,
            expires_at = NOW() + INTERVAL '10 minutes'
        `,
        [phone.trim(), role, otp]
      );
    });

    if (!tenantId) {
      throw new Error(
        "Tenant ID is missing from the request."
      );
    }

    // Retrieve tenant-specific school configuration
    const schoolConfig = await publicSchoolConfig(tenantId);

    const schoolName =
      typeof schoolConfig?.schoolName === "string"
        ? schoolConfig.schoolName.trim()
        : "";

    if (!schoolName) {
      throw new Error(
        "School name is missing from tenant configuration."
      );
    }

    // Send tenant-specific OTP SMS through Nimbus
    const localOtp = process.env.NODE_ENV === "development" && process.env.SSS_LOCAL_OTP === "1";
    const smsResult = localOtp
      ? { success: false }
      : await sendOtpSms(phone.trim(), otp, schoolName);

    // Local development fallback
    if (
      !smsResult.success &&
      process.env.NODE_ENV !== "production"
    ) {
      console.log(
        `\nOTP for ${phone.trim()} (${role}) [${schoolName}]: ${otp}\n`
      );

      return NextResponse.json({
        valid: true,
        message: "OTP generated (check the server terminal)",
        ...(sssStudent ? {} : { user: result.rows[0] })
      });
    }

    // SMS failure handling
    if (!smsResult.success) {
      return NextResponse.json(
        {
          valid: false,
          message: "Failed to send OTP via SMS. Please try again."
        },
        { status: 500 }
      );
    }

    // Success response
    return NextResponse.json({
      valid: true,
      message: "OTP sent successfully",
      ...(sssStudent ? {} : { user: result.rows[0] })
    });

  } catch (error) {
    console.error("Phone validation error:", error);

    return NextResponse.json(
      {
        valid: false,
        message: "Unable to validate phone number. Please try again."
      },
      { status: 500 }
    );
  }
}

// app/api/auth/check-phone/route.ts

import { NextRequest, NextResponse } from 'next/server';
import { withClient } from '@/lib/db';
import { getRoleMapping } from '@/lib/role-mapping';
import { sendOtpSms } from '@/lib/nimbus-sms';
import { INACTIVE_ACCOUNT_MESSAGE, lookupAccount } from '@/lib/account-status';

// Normalize phone number
function normalizePhone(phone: string): string {
  return phone.replace(/[\s\-\(\)\.]/g, '');
}

// Validate phone number - Rewritten to avoid copy-paste symbol errors
function isValidPhone(phone: string): boolean {
  const cleaned = normalizePhone(phone);
  const isIndianMobile = /^[6-9]\d{9}$/.test(cleaned);
  const isGenericPhone = /^[0-9]{10,15}$/.test(cleaned);
  
  if (isIndianMobile) {
    return true;
  }
  
  if (isGenericPhone) {
    return true;
  }
  
  return false;
}

function phoneLookupValues(phone: string): string[] {
  const cleaned = normalizePhone(phone);
  if (!cleaned) return [];

  const values = [cleaned];
  
  if (cleaned.length === 10) {
    values.push(`+91${cleaned}`);
  }
  
  if (cleaned.startsWith('91') && cleaned.length === 12) {
    values.push(cleaned.slice(2));
  }

  return Array.from(new Set(values));
}

function isSafeIdentifier(identifier: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier);
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { phone, role } = body;

    if (!phone || !role) {
      return NextResponse.json(
        { valid: false, message: 'Phone number and role are required' },
        { status: 400 }
      );
    }

    const mapping = getRoleMapping(role);
    if (!mapping) {
      return NextResponse.json(
        { valid: false, message: 'Invalid role selected' },
        { status: 400 }
      );
    }

    const phoneValues = phoneLookupValues(phone);
    if (phoneValues.length === 0 || !isValidPhone(phone)) {
      return NextResponse.json(
        { valid: false, message: 'Please enter a valid phone number.' },
        { status: 400 }
      );
    }

    const { table, phoneColumn } = mapping;
    if (!isSafeIdentifier(table) || !isSafeIdentifier(phoneColumn)) {
      return NextResponse.json(
        { valid: false, message: 'Phone login is not configured correctly.' },
        { status: 500 }
      );
    }

    const { status } = await withClient((client) =>
      lookupAccount(client, role, { phone })
    );

    if (status === 'not_found') {
      return NextResponse.json({
        valid: false,
        status,
        message: `No ${role} found with this phone number. Please contact your administrator.`
      });
    }

    // Inactive: no OTP is generated or sent.
    if (status === 'inactive') {
      return NextResponse.json({
        valid: false,
        status,
        message: INACTIVE_ACCOUNT_MESSAGE
      });
    }

    // --- NEW OTP LOGIC ---
    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    await withClient(async (client) => {
      // 1. Auto-create the OTP table if it doesn't exist
      await client.query(`
        CREATE TABLE IF NOT EXISTS otp_verifications (
          phone VARCHAR(20) PRIMARY KEY,
          otp VARCHAR(6) NOT NULL,
          expires_at TIMESTAMP NOT NULL
        )
      `);
      
      // 2. Save/Update the OTP for this phone number
      await client.query(`
        INSERT INTO otp_verifications (phone, otp, expires_at)
        VALUES ($1, $2, NOW() + INTERVAL '10 minutes')
        ON CONFLICT (phone) DO UPDATE SET otp = $2, expires_at = NOW() + INTERVAL '10 minutes'
      `, [phone.trim(), otp]);
    });

    // 3. Send SMS via Nimbus
    const smsResult = await sendOtpSms(phone.trim(), otp);
    
    if (!smsResult.success) {
      return NextResponse.json(
        { valid: false, message: 'Failed to send OTP via SMS. Please try again.' },
        { status: 500 }
      );
    }

    // No user record in the response: this endpoint is called before anyone has
    // proved who they are, so it answers whether to continue and nothing more.
    return NextResponse.json({
      valid: true,
      status,
      message: 'OTP sent successfully'
    });
  } catch (error) {
    console.error('Phone validation error:', error);
    return NextResponse.json(
      { valid: false, message: 'Unable to validate phone number. Please try again.' },
      { status: 500 }
    );
  }
}
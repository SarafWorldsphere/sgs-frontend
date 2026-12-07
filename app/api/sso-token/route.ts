import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { withClient } from '@/lib/db';
import { lookupAccount, type AccountStatus } from '@/lib/account-status';

/**
 * Exchanges a Google-verified email OR OTP-verified phone for a signed dashboard token.
 *
 * Each dashboard backend mints and verifies its own tokens, so the login app
 * never shares a JWT secret between services — it only holds the SSO secret
 * that authorises it to *ask* for a token.
 *
 *   Faculty      -> SGS_BACKEND_URL + /api/v1/auth/sso-token
 *   Parent       -> SGS_PARENT_SSO_URL
 *   School Admin -> SGS_ADMIN_SSO_URL
 *
 * If a role's endpoint is not configured, respond with no token rather than
 * an error: the dashboard page then redirects without one.
 */

type SsoTarget = { url: string } | null;

function resolveTarget(role: string | undefined): SsoTarget {
  switch (role) {
    case 'Parent': {
      const url = process.env.SGS_PARENT_SSO_URL;
      return url ? { url } : null;
    }
    // 'School Admin' with a space — what the role selector sends, and what the
    // dashboard map is keyed on. Without this case the role fell through to
    // `default` and was sent to the *faculty* backend, which looks up a
    // teacher: an admin who is not also a teacher got a 404, the portal
    // redirected with no token, and the admin app bounced them straight back
    // here. That loop is what made admin unreachable.
    case 'School Admin': {
      return {
        url: process.env.SGS_ADMIN_SSO_URL || 'http://127.0.0.1:3001/api/auth/sso-token',
      };
    }
    // Named, not left to `default`. Every role reaches this function now, and
    // the default sends the caller to the *faculty* backend — which looks up a
    // teacher. A headmaster who is not also a teacher got a pointless 404, and
    // one who is would have been handed a faculty token for a different
    // dashboard. Returning null is the honest answer: the role is fine, there
    // is simply no token endpoint for it yet.
    case 'Headmaster': {
      const url = process.env.SGS_HEADMASTER_SSO_URL;
      return url ? { url } : null;
    }
    case 'Student':
      return null;

    // Faculty, and any caller predating the `role` field.
    default: {
      const base = process.env.SGS_BACKEND_URL;
      return base ? { url: `${base.replace(/\/$/, '')}/api/v1/auth/sso-token` } : null;
    }
  }
}

/**
 * Does this identity actually hold this role, and is the account active?
 *
 * The role arrives from the browser, where it was kept in sessionStorage, so it
 * is a request and not a fact. Without this check someone could sign in as
 * themselves, set the role to School Admin in devtools, and have an admin token
 * minted for them.
 */
async function roleStatus(role: string, email: string | null, phone: string | null): Promise<AccountStatus> {
  if (!email && !phone) return 'not_found';
  // Email first, as before; phone matching tolerates +91 and spaces (see
  // lib/account-status). Also refuses an account the admin has made inactive
  // since sign-in, so the dashboard is never reached with a stale session.
  const { status } = await withClient((client) => lookupAccount(client, role, { email, phone }));
  return status;
}

// A 403 the dashboard page can turn into the inactive popup instead of the
// generic "not authorised" message.
function refuse(status: AccountStatus) {
  return status === 'inactive'
    ? NextResponse.json({ error: 'Account is inactive', reason: 'inactive' }, { status: 403 })
    : NextResponse.json({ error: 'Not authorised for this role' }, { status: 403 });
}

const studentCookie = 'sgs_student_access';

export async function DELETE(req: NextRequest) {
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }
  const response = NextResponse.json({ signedOut: true });
  response.cookies.set(studentCookie, '', { path: '/', maxAge: 0, httpOnly: true });
  return response;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const role = body?.role;
    const studentId =
      role === 'Student' && Number.isInteger(body?.student_id) && body.student_id > 0
        ? (body.student_id as number)
        : null;
    // The sibling's admission number, picked alongside student_id. Forwarded
    // to the student backend so it can key the token on it; the backend still
    // checks it belongs to the verified email/phone. Plain text, capped.
    const rawAdmission = role === 'Student' && typeof body?.admission_no === 'string'
      ? body.admission_no.trim()
      : '';
    const admissionNo = /^[A-Za-z0-9\-\/]{1,50}$/.test(rawAdmission) ? rawAdmission : null;

    // The identity comes from the signed session, never from the request body.
    // The page used to send whichever email it had to hand; anything the
    // browser can set, the browser can change, so a token could be requested
    // for an address the caller had not authenticated as.
    const session = await auth();
    const sessionUser = session?.user as
      | (typeof session extends null ? never : { email?: string | null; phone?: string; role?: string })
      | undefined;

    const email = typeof sessionUser?.email === 'string' ? sessionUser.email.toLowerCase() : null;
    const phone = typeof sessionUser?.phone === 'string' ? sessionUser.phone : null;

    if (!email && !phone) {
      return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
    }

    const studentSsoUrl = process.env.SGS_STUDENT_SSO_URL;
    if (role === 'Student' && studentSsoUrl) {
      if (req.headers.get('sec-fetch-site') === 'cross-site') {
        return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
      }
      if (phone && sessionUser?.role !== 'Student') {
        return NextResponse.json({ error: 'Not authorised for this role' }, { status: 403 });
      }
      // Same identifier the student backend is about to be asked about.
      const studentStatus = await roleStatus('Student', phone ? null : email, phone);
      if (studentStatus !== 'active') {
        return refuse(studentStatus);
      }
      const secret = process.env.STUDENT_SSO_EXCHANGE_SECRET;
      if (!secret) return NextResponse.json({ error: 'Student SSO is not configured' }, { status: 503 });
      const res = await fetch(studentSsoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SSO-Secret': secret },
        // student_id is the sibling chosen on /dashboard. The student backend
        // only honours it when that student matches this verified email or
        // phone, so a changed id yields a refusal, not someone else's profile.
        body: JSON.stringify({
          method: phone ? 'phone' : 'email',
          identifier: phone || email,
          ...(studentId ? { student_id: studentId } : {}),
          ...(admissionNo ? { admission_no: admissionNo } : {}),
        }),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return NextResponse.json({ error: 'Unable to verify Student access' }, { status: res.status });
      const data = await res.json();
      const headers = { 'Cache-Control': 'no-store' };
      // Siblings sharing this email or phone: hand the page the list to pick
      // from. Only after sign-in, and only the fields the picker shows.
      if (Array.isArray(data.students) && data.students.length > 1) {
        const students = data.students.map((s: Record<string, unknown>) => ({
          student_id: Number(s.student_id),
          full_name: typeof s.full_name === 'string' ? s.full_name : '',
          class_name: s.class_name == null ? '' : String(s.class_name),
          section: s.section == null ? '' : String(s.section),
          admission_no: s.admission_no == null ? '' : String(s.admission_no),
        }));
        return NextResponse.json({ students }, { headers });
      }
      if (typeof data.access_token !== 'string' || !Number.isInteger(data.expires_in) || data.expires_in <= 0) {
        return NextResponse.json({ error: 'Invalid Student SSO response' }, { status: 502, headers });
      }
      const response = NextResponse.json({ authorized: true }, { headers });
      response.cookies.set(studentCookie, data.access_token, {
        httpOnly: true, secure: req.nextUrl.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https',
        sameSite: 'lax', path: '/', maxAge: data.expires_in,
      });
      return response;
    }

    const status = await roleStatus(role, email, phone);
    if (status !== 'active') {
      return refuse(status);
    }

    if (role === 'Student') {
      return NextResponse.json({ authorized: true, access_token: null });
    }

    const ssoSecret = process.env.SGS_SSO_SECRET;
    if (!ssoSecret) {
      console.error('SSO token exchange failed: SGS_SSO_SECRET is not configured');
      return NextResponse.json({ error: 'SSO is not configured' }, { status: 500 });
    }

    const target = resolveTarget(role);

    if (!target) {
      // Faculty has always failed loudly here; keep that. For newer roles a
      // missing endpoint is a deployment that hasn't opted in yet, not an error.
      if (role === undefined || role === 'Faculty') {
        return NextResponse.json({ error: 'SGS_BACKEND_URL is not configured' }, { status: 500 });
      }
      return NextResponse.json({ access_token: null });
    }

    const res = await fetch(target.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SSO-Secret': ssoSecret,
      },
      // Pass both email and phone; the backend will use whichever is populated
      body: JSON.stringify({ email, phone, role }),
    });

    if (!res.ok) {
      return NextResponse.json({ error: 'SSO failed' }, { status: res.status });
    }

    const data = await res.json();
    return NextResponse.json({ access_token: data.access_token });
  } catch {
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

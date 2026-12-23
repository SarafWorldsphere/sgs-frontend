import { NextRequest, NextResponse } from 'next/server';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { auth } from '@/auth';
import { withClient } from '@/lib/db';
import { getDashboardUrl, getRoleMapping } from '@/lib/role-mapping';
import { saveLoginActivity, type LoginAudit } from '@/lib/login-activity';
import { studentAccessSql } from '@/lib/student-identifiers';

/**
 * Exchanges a Google-verified email OR OTP-verified phone for a signed dashboard token.
 *
 * Each dashboard backend mints and verifies its own tokens, so the login app
 * never shares a JWT secret between services â€” it only holds the SSO secret
 * that authorises it to *ask* for a token.
 *
 *   Faculty      -> SGS_BACKEND_URL + /api/v1/auth/sso-token
 *   Parent       -> SGS_PARENT_SSO_URL
 *   School Admin -> SGS_ADMIN_SSO_URL
 *
 * Roles without an adopted SSO endpoint keep their existing redirect behavior.
 * Headmaster fails closed when the Planner issuer is not configured.
 */

type SsoTarget = { url: string } | null;

function resolveTarget(role: string | undefined): SsoTarget {
  switch (role) {
    case 'Parent': {
      const url = process.env.SGS_PARENT_SSO_URL;
      return url ? { url } : null;
    }
    // The role string is 'School Admin' with a space â€” that is what the login
    // page's role selector sends, and the dashboard map is keyed the same way.
    // Before this existed the role fell through to `default` and was sent to
    // the *faculty* backend, which looks up a teacher: a school admin who is
    // not also a teacher got a 404, and the portal then redirected to the
    // admin dashboard with no token at all.
    case 'School Admin': {
      const url = process.env.SGS_ADMIN_SSO_URL;
      return url ? { url } : null;
    }
    // Its own app (sgs-principal-admin), a copy of Admin with modify and
    // delete on. It mints its token only for a stored role of 'principal admin'.
    case 'Principal Admin': {
      const url = process.env.SGS_PRINCIPAL_ADMIN_SSO_URL;
      return url ? { url } : null;
    }
    // Headmaster tokens are issued by Planner and sent to the Headmaster
    // callback; the shared login app never signs a Planner token itself.
    case 'Headmaster': {
      const url = process.env.SGS_HEADMASTER_SSO_URL;
      return url ? { url } : null;
    }
    // Named rather than left to `default`. Every role reaches this function
    // now, and the default sends the caller to the *faculty* backend, which
    // looks up a teacher. A student would get a pointless 404, and one who is
    // somehow also a teacher would be handed a faculty token for a different
    // dashboard. Returning null is the honest answer.
    case 'Student':
      return null;

    // Faculty, and any caller predating the `role` field.
    default: {
      const base = process.env.SGS_BACKEND_URL;
      return base ? { url: `${base.replace(/\/$/, '')}/api/v1/auth/sso-token` } : null;
    }
  }
}

function usesSecureTransport(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ||
      ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * POST JSON to a backend, sending the Host header exactly as given.
 *
 * Deliberately not fetch. Node's fetch (undici) derives Host from the URL it
 * is called with and discards any Host header handed to it, so forwarding the
 * school's host through fetch silently did nothing: the backend kept seeing
 * `Host: 127.0.0.1:4106`, resolved no school, and answered 404 for every
 * sign-in â€” which meant no teacher ever received a token at all. node:http
 * sends the header as written.
 */
function postJson(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; text: string }> {
  const parsed = new URL(url);
  const send = parsed.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise((resolve, reject) => {
    const outbound = send(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    outbound.on('error', reject);
    outbound.end(body);
  });
}

/** Only ever interpolated from the fixed table in lib/role-mapping. */
function isSafeIdentifier(identifier: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier);
}

/**
 * Does this identity actually hold this role?
 *
 * The role arrives from the browser, where it was kept in sessionStorage, so it
 * is a request and not a fact. Without this check someone could sign in as
 * themselves, set the role to School Admin in devtools, and have an admin token
 * minted for them.
 *
 * The queries run through withClient, which binds the school for the request,
 * so this answers "does this person hold this role *at this school*" rather
 * than "anywhere".
 */
async function findRoleAccount(role: string, email: string | null, phone: string | null): Promise<{ full_name: string | null } | null> {
  const mapping = getRoleMapping(role);
  if (!mapping) return null;
  if (!isSafeIdentifier(mapping.table)) return null;
  if (!isSafeIdentifier(mapping.emailColumn) || !isSafeIdentifier(mapping.phoneColumn) || !isSafeIdentifier(mapping.nameColumn)) return null;

  if (email) {
    return withClient(async (client) => {
      const result = await client.query<{ full_name: string | null }>(
        `SELECT ${mapping.nameColumn} AS full_name FROM ${mapping.table} WHERE LOWER(${mapping.emailColumn}::text) = $1${studentAccessSql(role)} LIMIT 1`,
        [email]
      );
      return result.rows[0] ?? null;
    });
  }

  if (!phone) return null;

  // Phone numbers are not stored consistently â€” some rows carry +91, some do
  // not, some have spaces. Matching them literally would refuse a user whose
  // row happens to be written the other way, which is a lockout rather than a
  // refusal. This mirrors what auth.ts already does to find the same person.
  const cleaned = phone.replace(/[\s\-()\.]/g, "");
  if (!cleaned) return null;
  const candidates = [cleaned];
  if (cleaned.length === 10) candidates.push(`+91${cleaned}`);
  if (cleaned.startsWith("91") && cleaned.length === 12) candidates.push(cleaned.slice(2));
  const values = Array.from(new Set(candidates));

  return withClient(async (client) => {
    const placeholders = values.map((_, i) => `$${i + 1}`).join(", ");
    const result = await client.query<{ full_name: string | null }>(
      `SELECT ${mapping.nameColumn} AS full_name FROM ${mapping.table}
        WHERE REGEXP_REPLACE(COALESCE(${mapping.phoneColumn}::text, ''), '[^0-9+]', '', 'g')
              IN (${placeholders})
        ${studentAccessSql(role)}
        LIMIT 1`,
      values
    );
    return result.rows[0] ?? null;
  });
}

export async function POST(req: NextRequest) {
  try {
    const { role } = await req.json();
    if (typeof role !== 'string' || !getRoleMapping(role)) {
      return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
    }

    // The identity comes from the signed session, never from the request body.
    // The page used to send whichever email it had to hand; anything the
    // browser can set, the browser can change, so a token could be requested
    // for an address the caller had not authenticated as.
    const session = await auth();
    const sessionUser = session?.user as { email?: string | null; phone?: string; name?: string | null; loginAudit?: LoginAudit } | undefined;

    const email = typeof sessionUser?.email === 'string' ? sessionUser.email.toLowerCase() : null;
    const phone = typeof sessionUser?.phone === 'string' ? sessionUser.phone : null;

    if (!email && !phone) {
      return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
    }

    const isSssTestSchool = req.headers.get('x-saraswati-tenant-id') === 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const audit = isSssTestSchool ? sessionUser?.loginAudit : undefined;
    const account = await findRoleAccount(role, audit?.method === 'phone-otp' ? null : email, phone);
    if (!account) {
      return NextResponse.json({ error: 'Not authorised for this role' }, { status: 403 });
    }

    const target = resolveTarget(role);

    if (!target) {
      if (role === 'Headmaster') {
        return NextResponse.json({ error: 'Headmaster SSO is not configured' }, { status: 503 });
      }
      // Faculty has always failed loudly here; keep that. For newer roles a
      // missing endpoint is a deployment that hasn't opted in yet, not an error.
      if (role === undefined || role === 'Faculty') {
        return NextResponse.json({ error: 'SGS_BACKEND_URL is not configured' }, { status: 500 });
      }
      return NextResponse.json({ access_token: null });
    }

    const headmasterSecret = process.env.SGS_HEADMASTER_SSO_SECRET;
    if (role === 'Headmaster' && !headmasterSecret) {
      return NextResponse.json({ error: 'Headmaster SSO is not configured' }, { status: 503 });
    }
    if (role === 'Headmaster' && !usesSecureTransport(target.url)) {
      return NextResponse.json({ error: 'Headmaster SSO requires a secure upstream connection' }, { status: 503 });
    }

    // The backend decides which school a request belongs to from its Host
    // header. These URLs come from the environment and point at a port on
    // localhost, so without this the backend sees `Host: 127.0.0.1:4106`,
    // resolves no school, and answers 404 â€” the same for every school.
    //
    // Forwarding the host the browser used is what makes one deployment work
    // for several schools. An environment variable cannot do it: it holds one
    // value, and there is more than one school.
    const schoolHost = req.headers.get('host');
    if (role === 'Headmaster' && !schoolHost) {
      return NextResponse.json({ error: 'School host is not available' }, { status: 400 });
    }

    const res = await postJson(
      target.url,
      {
        'Content-Type': 'application/json',
        ...(role === 'Headmaster'
          ? { 'X-Headmaster-SSO-Secret': headmasterSecret || '' }
          : { 'X-SSO-Secret': process.env.SGS_SSO_SECRET || '' }),
        ...(schoolHost ? { Host: schoolHost } : {}),
      },
      // Pass both email and phone; the backend will use whichever is populated
      JSON.stringify(role === 'Headmaster' ? { email, phone } : { email, phone, role }),
    );

    if (res.status < 200 || res.status >= 300) {
      return NextResponse.json(
        { error: 'SSO failed' },
        { status: res.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const data = JSON.parse(res.text);
    const token = typeof data.access_token === 'string' ? data.access_token.trim() : '';
    const tenantId = req.headers.get('x-saraswati-tenant-id');
    const identifier = audit?.method === 'phone-otp' ? phone : email;
    const destination = getDashboardUrl(role);

    if (token && tenantId && audit && identifier && destination) {
      try {
        const pagePath = new URL(destination, req.nextUrl.origin).pathname;
        await saveLoginActivity(tenantId, identifier, account.full_name?.trim() || sessionUser?.name?.trim() || null, role, pagePath, audit);
      } catch (error) {
        // An audit outage should not prevent an already-authorized sign-in.
        console.error('Unable to save SSS login activity', { role, code: (error as { code?: string })?.code });
      }
    }

    return NextResponse.json(
      { access_token: data.access_token },
      { headers: { 'Cache-Control': 'no-store', 'Pragma': 'no-cache' } },
    );
  } catch {
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { SSS_STUDENT_TENANT } from "@/lib/student-identifiers";
import { matchingStudents, signStudentSelection, STUDENT_SELECTION_COOKIE, STUDENT_SELECTION_TTL } from "@/lib/student-selection";

async function selectionIdentity(request: NextRequest) {
  const tenantId = request.headers.get("x-saraswati-tenant-id");
  if (tenantId !== SSS_STUDENT_TENANT) return { enabled: false } as const;
  const secret = process.env.STUDENT_SELECTION_SECRET?.trim();
  if (!secret) return { enabled: false } as const;
  if (Buffer.byteLength(secret) < 32) {
    return { response: NextResponse.json({ error: "Student selection is not configured." }, { status: 503 }) } as const;
  }
  const session = await auth();
  const user = session?.user as { studentLogin?: { method: "email" | "phone"; identifier: string; tenantId: string } } | undefined;
  const login = user?.studentLogin;
  if (!session || !login || login.tenantId !== tenantId) {
    return { response: NextResponse.json({ error: "Please sign in as a student again." }, { status: 401 }) } as const;
  }
  return { enabled: true, tenantId, login, secret, sessionExpires: Date.parse(session.expires) } as const;
}

export async function GET(request: NextRequest) {
  const identity = await selectionIdentity(request);
  if (identity.response) return identity.response;
  if (!identity.enabled) return NextResponse.json({ enabled: false });
  const students = await matchingStudents(identity.tenantId, identity.login.method, identity.login.identifier);
  return NextResponse.json({ enabled: true, students }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const fetchSite = request.headers.get("sec-fetch-site");
  if ((fetchSite && fetchSite !== "same-origin") || !request.headers.get("content-type")?.startsWith("application/json")) {
    return NextResponse.json({ error: "Invalid student selection request." }, { status: 403 });
  }
  const identity = await selectionIdentity(request);
  if (identity.response) return identity.response;
  if (!identity.enabled) return NextResponse.json({ error: "Student selection is unavailable." }, { status: 404 });
  const body = await request.json().catch(() => null);
  const studentId = body?.studentId;
  if (typeof studentId !== "string" || !/^[1-9]\d{0,18}$/.test(studentId) || BigInt(studentId) > BigInt("9223372036854775807")) {
    return NextResponse.json({ error: "Choose a valid student." }, { status: 400 });
  }
  const [student] = await matchingStudents(identity.tenantId, identity.login.method, identity.login.identifier, studentId);
  if (!student) return NextResponse.json({ error: "This student is not available for your sign-in." }, { status: 403 });

  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Math.min(now + STUDENT_SELECTION_TTL, Math.floor(identity.sessionExpires / 1000));
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  }
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(STUDENT_SELECTION_COOKIE, signStudentSelection(identity.tenantId, studentId, identity.secret, expiresAt), {
    httpOnly: true, sameSite: "lax", secure: new URL(process.env.AUTH_URL || request.url).protocol === "https:",
    path: "/", maxAge: expiresAt - now,
  });
  return response;
}

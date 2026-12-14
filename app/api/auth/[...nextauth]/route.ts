import { handlers } from "@/auth";
import type { NextRequest } from "next/server";
import { STUDENT_SELECTION_COOKIE } from "@/lib/student-selection";

async function handle(request: NextRequest, method: "GET" | "POST") {
  const response = await handlers[method](request);
  const path = request.nextUrl.pathname;
  if (!path.includes("/api/auth/callback/") && !(method === "POST" && path.endsWith("/api/auth/signout"))) return response;
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", `${STUDENT_SELECTION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export const GET = (request: NextRequest) => handle(request, "GET");
export const POST = (request: NextRequest) => handle(request, "POST");

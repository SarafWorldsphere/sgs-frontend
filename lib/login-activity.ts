import { withClient } from "./db";

export type LoginAudit = {
  method: "google" | "phone-otp";
  signedInAt: string;
  
};

export async function saveLoginActivity(
  tenantId: string,
  identifier: string,
  name: string | null,
  role: string,
  pagePath: string,
  audit: LoginAudit,
) {
  const eventKey = JSON.stringify([tenantId, identifier, role, audit.method, audit.signedInAt]);
  await withClient(async (client) => {
    // Serialize retries for the same signed sign-in and role without a schema change.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [eventKey]);
    await client.query(
      `INSERT INTO public.platform_activity_logs
         (tenant_id, user_id, user_name, role_name, activity_type, login_method, page_path, created_at)
       SELECT $1::uuid, $2, $3, $4, $8, $5, $6, $7::timestamptz
       WHERE NOT EXISTS (
         SELECT 1 FROM public.platform_activity_logs
         WHERE tenant_id = $1::uuid AND user_id = $2 AND role_name = $4
          AND activity_type = $8 AND login_method = $5 AND created_at = $7::timestamptz
       )`,
      [tenantId, identifier, name, role, audit.method, pagePath, audit.signedInAt, "login"],
    );
  });
}

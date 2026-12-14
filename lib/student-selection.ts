import { createHmac } from "node:crypto";
import { withClient } from "./db";
import { studentAccessSql, studentPhoneVariants } from "./student-identifiers";

export const STUDENT_SELECTION_COOKIE = "sss_student_selection";
export const STUDENT_SELECTION_TTL = 8 * 60 * 60;

export function matchingStudents(tenantId: string, method: "email" | "phone", identifier: string, studentId?: string) {
  const contact = method === "phone"
    ? "REGEXP_REPLACE(student.student_phone::text, '[^0-9]', '', 'g') = ANY($2::text[])"
    : "LOWER(BTRIM(student.student_email)) = $2::text";
  const value = method === "phone" ? studentPhoneVariants(identifier) : identifier.trim().toLowerCase();
  return withClient(async (client) => {
    const result = await client.query<{ student_id: string; full_name: string; class_name: string; section: string | null }>(
      `SELECT student.student_id::text, student.full_name,
              COALESCE(NULLIF(BTRIM(classes.class_name), ''), NULLIF(BTRIM(student.class_name), ''), student.class_id::text, 'Unassigned') AS class_name,
              COALESCE(NULLIF(BTRIM(student.section), ''), classes.section_name) AS section
       FROM public.student_master student
       LEFT JOIN public.class_master classes ON classes.tenant_id = student.tenant_id AND classes.class_id = student.class_id
       WHERE student.tenant_id = $1 AND ${contact}
         AND COALESCE(student.is_active, true)
         AND COALESCE(student.record_status, 'Active') = 'Active'
         AND ($3::bigint IS NULL OR student.student_id = $3::bigint)
         ${studentAccessSql("Student", "student")}
       ORDER BY student.full_name, student.student_id`,
      [tenantId, value, studentId ?? null],
    );
    return result.rows;
  });
}

export function signStudentSelection(tenantId: string, studentId: string, secret: string, expiresAt: number) {
  const payload = Buffer.from(JSON.stringify({
    aud: "sss-student-selection", tenantId, studentId, exp: expiresAt,
  })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

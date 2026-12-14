export const STUDENT_ACCESS_DENIED =
  'You are not authorized to access the Student dashboard. Please contact your school administrator.';

export const SSS_STUDENT_TENANT = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

export function studentPhoneVariants(phone: string): string[] {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return [];
  const local = /^(?:91|0)?([6-9]\d{9})$/.exec(digits)?.[1];
  return local ? [local, "91" + local, "0" + local] : [digits];
}

// Roll this new access rule out to SSS only. The same service also serves SGS,
// whose existing admission policy must not change as part of this release.
export function studentAccessSql(role: string, tableAlias: "" | "student" = ""): string {
  const prefix = tableAlias ? tableAlias + '.' : '';
  return role === 'Student'
    ? ` AND (${prefix}tenant_id <> 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid OR (COALESCE(${prefix}roll_no::text, '') ~ '[^[:space:]]' AND COALESCE(${prefix}admission_no::text, '') ~ '[^[:space:]]'))`
    : '';
}

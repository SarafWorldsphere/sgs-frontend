export const STUDENT_ACCESS_DENIED =
  'You are not authorized to access the Student dashboard. Please contact your school administrator.';

// Roll this new access rule out to SSS only. The same service also serves SGS,
// whose existing admission policy must not change as part of this release.
export function studentAccessSql(role: string): string {
  if (role === 'Student') {
    return " AND (tenant_id <> 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid OR (COALESCE(roll_no::text, '') ~ '[^[:space:]]' AND COALESCE(admission_no::text, '') ~ '[^[:space:]]'))";
  }
  // Principal Admin shares users_masters with School Admin and Headmaster, so
  // the row alone does not say who may pick it: only a stored role of
  // 'principal admin' does. Without this a plain admin could choose Principal
  // Admin and get past the sign-in check (the Admin app would still refuse the
  // token, but with a confusing error instead of a clear "no such account").
  if (role === 'Principal Admin') {
    return " AND LOWER(TRIM(COALESCE(role::text, ''))) = 'principal admin'";
  }
  return '';
}

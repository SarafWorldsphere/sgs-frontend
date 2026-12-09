// lib/account-status.ts - Is this person allowed to sign in, by the status the
// admin module set on their record?
//
// Server-only: it builds SQL. lib/role-mapping stays free of this because the
// login page (a client component) imports it.
//
// The rule follows what the admin screens actually write:
//   - Student: the Active/Inactive switch and Delete set record_status
//     ('Active' | 'Inactive' | 'Deleted'). is_active is written alongside, but
//     hundreds of imported rows carry is_active = false while record_status is
//     'Active' and they sign in today, so is_active is not used for students.
//   - Faculty: the switch sets is_active; Delete sets record_status = 'Deleted'.
//   - School Admin / Headmaster: is_active only.
//   - Parent: no status of their own. A parent is inactive when they have linked
//     children and none of those children is active.
// An empty status counts as active, so no one who signs in today is locked out
// by a value the admin never set.

import { getRoleMapping } from "@/lib/role-mapping";

export type AccountStatus = "active" | "inactive" | "not_found";

export const INACTIVE_ACCOUNT_MESSAGE =
  "Your account is inactive. Please contact your school administrator.";

type Row = Record<string, unknown> & { account_status: "active" | "inactive" | "deleted" };

type Queryable = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
};

const STUDENT_ACTIVE = (alias: string) =>
  `COALESCE(NULLIF(BTRIM(${alias}.record_status), ''), 'Active') = 'Active'`;

function statusExpression(role: string): string | null {
  switch (role) {
    case "School Admin":
    case "Headmaster":
      return `CASE WHEN t.is_active IS FALSE THEN 'inactive' ELSE 'active' END`;
    case "Faculty":
      return `CASE
                WHEN t.record_status = 'Deleted' THEN 'deleted'
                WHEN t.is_active IS FALSE THEN 'inactive'
                ELSE 'active'
              END`;
    case "Student":
      return `CASE
                WHEN ${STUDENT_ACTIVE("t")} THEN 'active'
                WHEN t.record_status = 'Inactive' THEN 'inactive'
                ELSE 'deleted'
              END`;
    case "Parent":
      return `CASE
                WHEN NOT EXISTS (
                  SELECT 1 FROM sgs_parent_student_map m WHERE m.parent_id = t.parent_id
                ) THEN 'active'
                WHEN EXISTS (
                  SELECT 1
                  FROM sgs_parent_student_map m
                  JOIN sgs_student_master s ON s.student_id = m.student_id
                  WHERE m.parent_id = t.parent_id AND ${STUDENT_ACTIVE("s")}
                ) THEN 'active'
                ELSE 'inactive'
              END`;
    default:
      return null;
  }
}

// sgs_users_masters holds both School Admin and Headmaster, told apart by
// role_id. Match only rows of the selected role, so a phone or email shared by
// an admin and a headmaster resolves to the right person (name, user id,
// activity log), and an admin who picks Headmaster is told "not registered"
// before an OTP is sent. The names are the ones the Admin and Headmaster
// dashboards already require.
const USERS_MASTER_ROLE_NAME: Record<string, string> = {
  "School Admin": "admin",
  Headmaster: "headmaster",
};

function isSafeIdentifier(identifier: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier);
}

// Phone numbers are stored inconsistently (+91, spaces), so match every
// spelling the rest of the login already accepts.
export function phoneLookupValues(phone: string): string[] {
  const cleaned = phone.replace(/[\s\-()\.]/g, "");
  if (!cleaned) return [];
  const values = [cleaned];
  if (cleaned.length === 10) values.push(`+91${cleaned}`);
  if (cleaned.startsWith("91") && cleaned.length === 12) values.push(cleaned.slice(2));
  return Array.from(new Set(values));
}

/**
 * Find the account for this role by email or phone and decide its status.
 *
 * Several rows can match (siblings sharing a contact). The account is active
 * if any of them is active, inactive if none is active but one is inactive,
 * and not found if there is nothing, or only deleted records. A deleted record
 * reads as "not registered" so the popup never confirms it exists.
 *
 * `user` is the first active row, for callers that need the person's details.
 */
export async function lookupAccount(
  client: Queryable,
  role: string,
  identity: { email?: string | null; phone?: string | null },
): Promise<{ status: AccountStatus; user: Record<string, unknown> | null }> {
  const mapping = getRoleMapping(role);
  const expression = statusExpression(role);
  if (
    !mapping ||
    !expression ||
    !isSafeIdentifier(mapping.table) ||
    !isSafeIdentifier(mapping.emailColumn) ||
    !isSafeIdentifier(mapping.phoneColumn)
  ) {
    return { status: "not_found", user: null };
  }

  let where: string;
  let params: string[];
  const email = identity.email?.trim().toLowerCase();
  if (email) {
    where = `LOWER(t.${mapping.emailColumn}::text) = $1`;
    params = [email];
  } else {
    params = identity.phone ? phoneLookupValues(identity.phone) : [];
    if (params.length === 0) return { status: "not_found", user: null };
    const placeholders = params.map((_, i) => `$${i + 1}`).join(", ");
    where = `REGEXP_REPLACE(COALESCE(t.${mapping.phoneColumn}::text, ''), '[^0-9+]', '', 'g') IN (${placeholders})`;
  }

  const roleName = USERS_MASTER_ROLE_NAME[role];
  if (roleName) {
    params.push(roleName);
    where = `(${where}) AND EXISTS (
      SELECT 1 FROM sgs_role_response r
      WHERE r.role_id = t.role_id AND LOWER(BTRIM(r.role_name)) = $${params.length}
    )`;
  }

  const result = await client.query(
    `SELECT t.*, ${expression} AS account_status FROM ${mapping.table} t WHERE ${where}`,
    params,
  );
  const rows = result.rows as Row[];

  const active = rows.find((row) => row.account_status === "active");
  if (active) {
    const { account_status: _status, ...user } = active;
    return { status: "active", user };
  }
  if (rows.some((row) => row.account_status === "inactive")) {
    return { status: "inactive", user: null };
  }
  return { status: "not_found", user: null };
}

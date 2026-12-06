// lib/role-mapping.ts - Centralized role mappings

export type RoleMapping = {
  table: string;
  emailColumn: string;
  phoneColumn: string;
  nameColumn: string;
  dashboardUrl: string;
};

// Dashboard URLs come from the environment so each deployment points at its own
// host. School Admin defaults to the local dashboard for development; other
// roles retain relative paths until their own dashboard URLs are configured.
const dashboardUrls = {
  schoolAdmin: process.env.NEXT_PUBLIC_SCHOOL_ADMIN_DASHBOARD_URL || "http://127.0.0.1:3001/admin/students",
  headmaster: process.env.NEXT_PUBLIC_HEADMASTER_DASHBOARD_URL || "/headmaster",
  faculty: process.env.NEXT_PUBLIC_FACULTY_DASHBOARD_URL || "/faculty/dashboard",
  student: process.env.NEXT_PUBLIC_STUDENT_DASHBOARD_URL || "/student",
  parent: process.env.NEXT_PUBLIC_PARENT_DASHBOARD_URL || "/parent/dashboard",
};

// Role to table and column mapping
const ROLE_MAPPING: Record<string, RoleMapping> = {
  "School Admin": {
    table: "sgs_users_masters",
    emailColumn: "email_id",
    phoneColumn: "mobile_no",
    nameColumn: "full_name",
    dashboardUrl: dashboardUrls.schoolAdmin
  },
  "Headmaster": {
    table: "sgs_users_masters",
    emailColumn: "email_id",
    phoneColumn: "mobile_no",
    nameColumn: "full_name",
    dashboardUrl: dashboardUrls.headmaster
  },
  "Faculty": {
    table: "sgs_teacher_master",
    emailColumn: "email_id",
    phoneColumn: "phone",
    nameColumn: "full_name",
    dashboardUrl: dashboardUrls.faculty
  },
  "Student": {
    table: "sgs_student_master",
    emailColumn: "student_email",
    phoneColumn: "student_phone",
    nameColumn: "full_name",
    dashboardUrl: dashboardUrls.student
  },
  // Parents are their own records, linked to children through
  // sgs_parent_student_map. This used to validate against the *student's*
  // email in sgs_student_master, which meant a "parent" login resolved to a
  // student_id and the parent dashboard had no way to know who the parent was.
  "Parent": {
    table: "sgs_parent_master",
    emailColumn: "email",
    phoneColumn: "phone",
    nameColumn: "full_name",
    dashboardUrl: dashboardUrls.parent
  },
};

export function getRoleMapping(role: string): RoleMapping | null {
  return ROLE_MAPPING[role] || null;
}

export function getAllRoles(): string[] {
  return Object.keys(ROLE_MAPPING);
}

export function getDashboardUrl(role: string): string | null {
  return ROLE_MAPPING[role]?.dashboardUrl || null;
}

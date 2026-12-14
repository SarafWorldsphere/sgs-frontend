'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { InsideSurface, LoginSurface } from '../layouts';
import { STUDENT_ACCESS_DENIED } from '@/lib/student-identifiers';

// Disable all forms of prerendering for this page
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

// Role to Dashboard URL mapping
const ROLE_DASHBOARD_MAP: Record<string, string> = {
  "School Admin": process.env.NEXT_PUBLIC_SCHOOL_ADMIN_DASHBOARD_URL || "https://staging.sgs.swais.in/admin/students",
  "Headmaster":    process.env.NEXT_PUBLIC_HEADMASTER_DASHBOARD_URL || "https://staging.sgs.swais.in/headmaster",
  "Faculty":       process.env.NEXT_PUBLIC_FACULTY_DASHBOARD_URL || "https://staging.sgs.swais.in/faculty/dashboard",
  "Student":       process.env.NEXT_PUBLIC_STUDENT_DASHBOARD_URL || "https://staging.sgs.swais.in/student",
  "Parent":        process.env.NEXT_PUBLIC_PARENT_DASHBOARD_URL || "https://staging.sgs.swais.in/parent/dashboard",
};

// There is no longer a list of roles that get a token. Keeping one here meant
// every role missing from it skipped the check entirely â€” School Admin,
// Headmaster and Student were sent straight to their dashboards with nothing
// verified at all. The server decides now: it verifies the role for everyone,
// and returns a token only where one is configured.

type StudentOption = { student_id: string; full_name: string; class_name: string; section: string | null };

export default function DashboardPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [error, setError] = useState('');
  const [isRedirecting, setIsRedirecting] = useState(false);

  const [students, setStudents] = useState<StudentOption[] | null>(null);
  const [selectedStudent, setSelectedStudent] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const [saving, setSaving] = useState(false);

  async function openStudentDashboard() {
    setSaving(true);
    setSelectionError("");
    try {
      const destination = new URL(process.env.NEXT_PUBLIC_STUDENT_DASHBOARD_URL || "/student", window.location.origin);
      if (destination.hostname !== window.location.hostname || destination.protocol !== window.location.protocol) {
        throw new Error("The Student dashboard must use the same hostname and scheme as this login.");
      }
      const res = await fetch("/api/student-selection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: selectedStudent }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "Could not select this student.");
      window.location.assign(destination);
    } catch (err) {
      setSelectionError(err instanceof Error ? err.message : "Could not open the dashboard.");
      setSaving(false);
    }
  }

  useEffect(() => {
    // Wait for NextAuth session to resolve
    if (status === 'loading') return;
    if (isRedirecting) return;

    const userRole = sessionStorage.getItem('userRole');
    const dashboardUrl = sessionStorage.getItem('dashboardRedirectUrl');

    if (!userRole) {
      router.push('/');
      return;
    }

    // The address typed on the login page has to be the account signed in
    // with. It was previously only a pre-check and was then discarded, so
    // someone could type one address, pick a different Google account at the
    // chooser, and land on that second account's dashboard â€” correct in the
    // sense that they had authenticated, but not what they asked for. Anyone
    // with two registered addresses then has no idea whose data is on screen.
    //
    // This is a usability guard, not a security one: the server still decides
    // who you are from the session and whether you hold the role. Editing it
    // in the browser gains nothing beyond skipping this message.
    const typedEmail = sessionStorage.getItem('userEmail');
    const signedInEmail = session?.user?.email;
    if (
      typedEmail &&
      signedInEmail &&
      typedEmail.trim().toLowerCase() !== signedInEmail.trim().toLowerCase()
    ) {
      setError(
        `You signed in as ${signedInEmail} but entered ${typedEmail}. ` +
        `Please sign in with the account you entered.`
      );
      return;
    }

    setIsRedirecting(true);

    const targetUrl = dashboardUrl || ROLE_DASHBOARD_MAP[userRole];

    if (!targetUrl) {
      setError('Invalid role selected. Please contact administrator.');
      setIsRedirecting(false);
      return;
    }

    // Every role goes through this, not only the ones whose dashboard reads a
    // token. Verifying the role and issuing a token are two different things:
    // the first must happen for everyone, or a person can pick any role on the
    // login page and be sent to that dashboard unchecked. The second only
    // makes sense where the dashboard verifies it.
    //
    // No email is sent â€” the server reads the identity from the signed session.
    //
    // A 403 means the signed-in account does not hold this role. A 200 with no
    // token means the role is genuine but its dashboard has not adopted the
    // token yet â€” so redirect, as before, rather than locking those users out.
    async function startRedirect() {
      if (userRole === "Student") {
        const selection = await fetch("/api/student-selection", { cache: "no-store" });
        const data = await selection.json();
        if (!selection.ok) throw new Error(data.error || STUDENT_ACCESS_DENIED);
        if (data.enabled) {
          const options = Array.isArray(data.students) ? data.students as StudentOption[] : [];
          if (!options.length) throw new Error(STUDENT_ACCESS_DENIED);
          setStudents(options);
          return;
        }
      }
      const res = await fetch('/api/sso-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: userRole }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(userRole === "Student" ? STUDENT_ACCESS_DENIED : "Could not complete sign-in.");
      if (data.access_token) {
        const destination = new URL(targetUrl, window.location.origin);
        destination.searchParams.set("token", data.access_token);
        window.location.assign(destination);
      } else {
        window.location.assign(targetUrl);
      }
    }

    startRedirect().catch((err) => setError(err instanceof Error ? err.message : "Could not complete sign-in."));
  }, [router, isRedirecting, session, status]);

  if (students) {
    return (
      <LoginSurface>
        <form onSubmit={(event) => { event.preventDefault(); void openStudentDashboard(); }}
          style={{ display: "grid", gap: "14px", textAlign: "left" }}>
          <h2>Select a student</h2>
          <label htmlFor="student-profile">Student name, class and section</label>
          <select id="student-profile" value={selectedStudent} required disabled={saving}
            onChange={(event) => setSelectedStudent(event.target.value)}
            style={{ padding: "12px", border: "1px solid #a8afc3", borderRadius: "8px" }}>
            <option value="">Choose a student</option>
            {students.map((student) => (
              <option key={student.student_id} value={student.student_id}>
                {student.full_name} ? {student.class_name} ? {student.section || "No section"}
              </option>
            ))}
          </select>
          {selectionError && <p role="alert">{selectionError}</p>}
          <button type="submit" disabled={!selectedStudent || saving}
            style={{ padding: "12px", background: "#4338a8", color: "white", borderRadius: "8px", opacity: !selectedStudent || saving ? 0.55 : 1 }}>
            {saving ? "Opening dashboard..." : "Continue"}
          </button>
          <a href="/" style={{ textAlign: "center" }}>Back to login</a>
        </form>
      </LoginSurface>
    );
  }

  if (error) {
    return (
      <InsideSurface>
      <div className="flex flex-col justify-center items-center h-screen">
        <h1 className="text-2xl font-bold text-red-600">Access Denied</h1>
        <p className="text-gray-600 mt-2">{error}</p>
        <button 
          onClick={() => router.push('/')}
          className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
        >
          Go Back to Login
        </button>
      </div>
      </InsideSurface>
    );
  }

  return (
    <InsideSurface>
    <div className="flex justify-center items-center h-screen">
      <div className="text-center">
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mb-4"></div>
        <p>Redirecting to your dashboard...</p>
      </div>
    </div>
    </InsideSurface>
  );
}

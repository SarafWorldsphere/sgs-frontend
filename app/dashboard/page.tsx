'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { getDashboardUrl } from '@/lib/role-mapping';

// Disable all forms of prerendering for this page
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

// There is no longer a list of roles that get a token. Keeping one here meant
// every role missing from it skipped the check entirely, and the list drifted
// between branches — School Admin was on it here and not on saas. The server
// decides now: it verifies the role for everyone, and returns a token only
// where one is configured.

type StudentOption = { student_id: number; full_name: string; class_name: string; section: string };
type SsoResponse = { refused?: boolean; authorized?: boolean; access_token?: string; students?: StudentOption[] };

export default function DashboardPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [error, setError] = useState('');
  const [isRedirecting, setIsRedirecting] = useState(false);

  const [students, setStudents] = useState<StudentOption[]>([]);
  const [studentId, setStudentId] = useState('');
  const [selectingStudent, setSelectingStudent] = useState(false);

  async function continueAsStudent() {
    setSelectingStudent(true);
    try {
      const response = await fetch('/api/sso-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'Student', student_id: Number(studentId) }),
      });
      const data: SsoResponse = await response.json();
      if (!response.ok || data.authorized !== true) throw new Error();
      window.location.assign('/student');
    } catch {
      setError('Could not open the selected Student profile. Please sign in again.');
    } finally {
      setSelectingStudent(false);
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
    // chooser, and land on that second account's dashboard — correct in the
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

    const targetUrl = dashboardUrl || getDashboardUrl(userRole);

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
    // A 403 means the signed-in account does not hold this role. A 200 with no
    // token means the role is genuine but its dashboard has not adopted the
    // token yet — so redirect, as before, rather than locking those users out.
    fetch('/api/sso-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: userRole }),
    })
      .then(async res => {
        if (!res.ok) return { refused: true };
        return res.json().catch(() => ({}));
      })
      .then((data: SsoResponse) => {
        if (userRole === 'Student' && !data.refused && data.students?.length) {
          setStudents(data.students);
          return;
        }
        if (userRole === 'Student' && !data.refused && data.authorized === true) {
          window.location.assign('/student');
          return;
        }

        // Headmaster must never enter dashboard without JWT.
        if (userRole === "Headmaster" && !data.access_token) {
          setError("Unable to generate Headmaster access token. Please login again.");
          return;
        }

        if (!data.refused && data.access_token) {
          window.location.href =
            `${targetUrl}?token=${encodeURIComponent(data.access_token)}`;
          return;
        }
        // isRedirecting deliberately stays true. It is a dependency of this
        // effect, so clearing it re-runs the effect, which asks again, is
        // refused again, and clears it again — an endless retry against
        // /api/sso-token for as long as the page is open. Leaving it set
        // makes the guard at the top stop the second pass.
        setError(
          'Your account is not authorised for the selected role. ' +
          'Please choose the correct role, or contact your administrator.'
        );
      })
      .catch(() => {
        setError('Could not complete sign-in. Please try again.');
      });
  }, [router, isRedirecting, session, status]);

  if (error) {
    return (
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
    );
  }

  if (students.length) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <form className="w-full max-w-md rounded-xl bg-white p-6 shadow"
          onSubmit={(event) => { event.preventDefault(); void continueAsStudent(); }}>
          <label htmlFor="student-profile" className="block text-lg font-semibold">Select a Student profile</label>
          <select id="student-profile" className="my-4 w-full rounded border p-2"
            value={studentId} onChange={(event) => setStudentId(event.target.value)} required>
            <option value="">Choose a student</option>
            {students.map((student) => (
              <option key={student.student_id} value={student.student_id}>
                {[student.full_name, student.class_name, student.section].filter(Boolean).join(' ? ')}
              </option>
            ))}
          </select>
          <button type="submit" className="rounded bg-blue-700 px-4 py-2 text-white"
            disabled={!studentId || selectingStudent}>Continue</button>
        </form>
      </main>
    );
  }

  return (
    <div className="flex justify-center items-center h-screen">
      <div className="text-center">
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mb-4"></div>
        <p>Redirecting to your dashboard...</p>
      </div>
    </div>
  );
}

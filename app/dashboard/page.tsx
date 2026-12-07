'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { getDashboardUrl } from '@/lib/role-mapping';
import InactivePopup from '@/components/inactive-popup';

// Disable all forms of prerendering for this page
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

// There is no longer a list of roles that get a token. Keeping one here meant
// every role missing from it skipped the check entirely, and the list drifted
// between branches — School Admin was on it here and not on saas. The server
// decides now: it verifies the role for everyone, and returns a token only
// where one is configured.

type StudentOption = {
  student_id: number;
  full_name: string;
  class_name: string;
  section: string;
  admission_no: string;
};
type SsoResponse = {
  refused?: boolean;
  inactive?: boolean;
  authorized?: boolean;
  access_token?: string;
  students?: StudentOption[];
};

async function requestSso(body: Record<string, unknown>): Promise<SsoResponse> {
  const res = await fetch('/api/sso-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { refused: true, inactive: data?.reason === 'inactive' };
  return data;
}

// "Class 8 · Section A". Some schools store class_name as "8", some as
// "Class 8"; don't print "Class Class 8".
function classLine(student: StudentOption): string {
  const cls = student.class_name.trim();
  const section = student.section.trim();
  const classText = cls ? (/^class\b/i.test(cls) ? cls : `Class ${cls}`) : '';
  const sectionText = section ? `Section ${section}` : '';
  return [classText, sectionText].filter(Boolean).join(' · ');
}

function StudentLabel({ student }: { student: StudentOption }) {
  const line = classLine(student);
  return (
    <span className="student-option">
      <span className="student-option-name">{student.full_name || 'Student'}</span>
      {line ? <span className="student-option-class">{line}</span> : null}
    </span>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [error, setError] = useState('');
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [isInactive, setIsInactive] = useState(false);

  // Sibling picker: shown when one email or phone matches several students.
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [studentId, setStudentId] = useState<number | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isSelecting, setIsSelecting] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Closing the popup ends the session, so the next person starts clean.
  const closeInactive = useCallback(() => {
    signOut({ redirect: false }).finally(() => router.push('/'));
  }, [router]);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  async function continueAsStudent() {
    if (!studentId) return;
    setIsSelecting(true);
    try {
      // Both identifiers go to the server, which forwards them in the
      // handshake. The student backend keys the token on admission_no.
      const chosen = students.find((s) => s.student_id === studentId);
      const data = await requestSso({
        role: 'Student',
        student_id: studentId,
        ...(chosen?.admission_no ? { admission_no: chosen.admission_no } : {}),
      });
      if (data.inactive) {
        setIsInactive(true);
        return;
      }
      if (data.refused || data.authorized !== true) throw new Error();
      window.location.assign('/student');
    } catch {
      setError('Could not open the selected Student profile. Please sign in again.');
    } finally {
      setIsSelecting(false);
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
    // A 403 means the signed-in account does not hold this role, or is now
    // inactive. A 200 with no token means the role is genuine but its
    // dashboard has not adopted the token yet.
    requestSso({ role: userRole })
      .then((data) => {
        if (data.inactive) {
          setIsInactive(true);
          return;
        }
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

  if (isInactive) {
    return <InactivePopup onClose={closeInactive} />;
  }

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
    const selected = students.find((s) => s.student_id === studentId) ?? null;
    return (
      <main className="picker-page">
        <form
          className="card"
          aria-labelledby="picker-heading"
          onSubmit={(event) => { event.preventDefault(); void continueAsStudent(); }}
        >
          <h2 className="welcome-heading" id="picker-heading">Who is signing in?</h2>
          <p className="welcome-sub">
            This email or phone number is linked to more than one student.
          </p>

          <div className="field-group role-dropdown" ref={menuRef}>
            <span>
              Select Student <strong className="required-marker">*</strong>
            </span>
            <button
              className={`select-box student-select ${isMenuOpen ? 'open' : ''}`}
              type="button"
              aria-haspopup="listbox"
              aria-expanded={isMenuOpen}
              disabled={isSelecting}
              onClick={() => setIsMenuOpen((open) => !open)}
            >
              <span className="select-label">
                {selected
                  ? <StudentLabel student={selected} />
                  : <span className="is-placeholder">Choose a student</span>}
              </span>
              <svg className="chevron" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            {isMenuOpen ? (
              <div className="role-menu" role="listbox" aria-label="Students">
                {students.map((student) => (
                  <button
                    key={student.student_id}
                    className={`role-menu-option ${studentId === student.student_id ? 'selected' : ''}`}
                    type="button"
                    role="option"
                    aria-selected={studentId === student.student_id}
                    onClick={() => {
                      setStudentId(student.student_id);
                      setIsMenuOpen(false);
                    }}
                  >
                    <StudentLabel student={student} />
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <button className="sign-in" type="submit" disabled={!studentId || isSelecting}>
            {isSelecting ? <span className="loader" aria-hidden="true" /> : null}
            <span>{isSelecting ? 'Please wait...' : 'Continue'}</span>
          </button>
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

import NextAuth, { CredentialsSignin } from "next-auth";
import { encode } from "next-auth/jwt";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { cookies } from "next/headers";
import { randomUUID } from "node:crypto";
import { withClient } from "@/lib/db";
import { getRoleMapping } from "@/lib/role-mapping";
import { lookupAccount } from "@/lib/account-status";

// Lets the login page tell "inactive" apart from a wrong OTP: signIn() with
// redirect: false returns this code, and the page shows the inactive popup.
class InactiveAccountError extends CredentialsSignin {
  code = "inactive";
}

const STAFF_SESSION_SECONDS = 8 * 60 * 60;
const STUDENT_SESSION_SECONDS = 30 * 24 * 60 * 60;

function sessionLifetime(role: unknown): number {
  return role === "Student" ? STUDENT_SESSION_SECONDS : STAFF_SESSION_SECONDS;
}

function phoneLookupValues(phone: string): string[] {
  const cleaned = phone.replace(/[\s\-\(\)\.]/g, "");
  if (!cleaned) return [];

  const values = [cleaned];

  if (cleaned.length === 10) {
    values.push(`+91${cleaned}`);
  }

  if (cleaned.startsWith("91") && cleaned.length === 12) {
    values.push(cleaned.slice(2));
  }

  return Array.from(new Set(values));
}

function isSafeIdentifier(identifier: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier);
}

function getActualUserId(user: any, fallback: string): string {
  return String(
    user.user_id ??
    user.teacher_id ??
    user.student_id ??
    user.parent_id ??
    fallback
  );
}

export const { auth, handlers, signIn, signOut } = NextAuth({
    trustHost: true,
  useSecureCookies:
    process.env.AUTH_URL?.startsWith("https://") ??
    process.env.NODE_ENV === "production",

  // Set the cookie ceiling for students and apply each role's lifetime to the JWT.
  session: { maxAge: STUDENT_SESSION_SECONDS },
  jwt: {
    encode: (params) => encode({ ...params, maxAge: sessionLifetime(params.token?.role) }),
  },
  providers: [
    Google({
      authorization: {
        params: {
          prompt: "select_account",
        },
      },
    }),

    Credentials({
      id: "phone-otp",
      name: "Phone OTP",

      credentials: {
        phone: { label: "Phone", type: "text" },
        otp: { label: "OTP", type: "text" },
        role: { label: "Role", type: "text" },
      },

      async authorize(credentials) {
        const phone =
          typeof credentials.phone === "string"
            ? credentials.phone.trim()
            : "";

        const otp =
          typeof credentials.otp === "string"
            ? credentials.otp.trim()
            : "";

        const role =
          typeof credentials.role === "string"
            ? credentials.role.trim()
            : "";

        const mapping = getRoleMapping(role);

        if (!phone || !/^\d{6}$/.test(otp) || !mapping) {
          return null;
        }

        if (
          !isSafeIdentifier(mapping.table) ||
          !isSafeIdentifier(mapping.phoneColumn) ||
          !isSafeIdentifier(mapping.nameColumn)
        ) {
          return null;
        }

        const phoneValues = phoneLookupValues(phone);

        if (phoneValues.length === 0) {
          return null;
        }

        return withClient(async (client) => {
          await client.query("BEGIN");

          try {
            // 1. Verify OTP
            const otpResult = await client.query(
              `SELECT phone
               FROM otp_verifications
               WHERE phone = $1
                 AND otp = $2
                 AND expires_at > NOW()
               FOR UPDATE`,
              [phone, otp]
            );

            if (otpResult.rows.length === 0) {
              await client.query("ROLLBACK");
              return null;
            }

            // 2. Verify user against the selected role, and that the admin has
            //    not made them inactive since the OTP was sent.
            const account = await lookupAccount(client, role, { phone });

            if (account.status !== "active" || !account.user) {
              await client.query("ROLLBACK");
              if (account.status === "inactive") throw new InactiveAccountError();
              return null;
            }

            const dbUser = account.user as Record<string, any>;

            const userName =
              dbUser[mapping.nameColumn] ||
              dbUser.full_name ||
              dbUser.name ||
              null;

            const actualUserId = getActualUserId(dbUser, phone);

            // 3. Insert login activity only after OTP and user verification
            await client.query(
              `INSERT INTO public.sgs_user_activity_logs
               (
                 user_id,
                 user_name,
                 user_role,
                 activity_type,
                 module_name,
                 session_id,
                 login_method
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [
                actualUserId,
                userName,
                role,
                "login",
                "/dashboard",
                randomUUID(),
                "phone-otp",
              ]
            );

            // 4. Consume OTP only after successful activity insert
            await client.query(
              `DELETE FROM otp_verifications WHERE phone = $1`,
              [phone]
            );

            await client.query("COMMIT");

            console.log(
              "Phone OTP login activity saved:",
              role,
              userName
            );

            return {
              id: actualUserId,
              name: userName || phone,
              email:
                dbUser.email ||
                dbUser.email_id ||
                dbUser.student_email ||
                null,
              phone: dbUser[mapping.phoneColumn] || phone,
              role,
            };
          } catch (error) {
            if (error instanceof InactiveAccountError) throw error;
            await client.query("ROLLBACK");
            throw error;
          }
        });
      },
    }),
  ],

  pages: {
    signIn: "/",
    error: "/",
  },

  callbacks: {
    // GOOGLE LOGIN
    async signIn({ account, profile }) {
      if (account?.provider === "phone-otp") {
        return true;
      }

      if (account?.provider !== "google") {
        return false;
      }

      const email =
        typeof profile?.email === "string"
          ? profile.email.trim().toLowerCase()
          : "";

      const isVerified = profile?.email_verified === true;

      if (!email || !isVerified || !email.endsWith("@gmail.com")) {
        console.error("Google login rejected: Invalid email");
        return false;
      }

      try {
        // Get role selected and validated before Google login
        const cookieStore = await cookies();
        const role = cookieStore.get("pending_login_role")?.value;

        if (!role) {
          console.error("Google login rejected: Selected role not found");
          return false;
        }

        const mapping = getRoleMapping(role);

        if (
          !mapping ||
          !isSafeIdentifier(mapping.table) ||
          !isSafeIdentifier(mapping.emailColumn) ||
          !isSafeIdentifier(mapping.nameColumn)
        ) {
          console.error("Google login rejected: Invalid role mapping");
          return false;
        }

        const isInactive = await withClient(async (client) => {
          // Verify the authenticated Google email against the selected role,
          // and that the account is still active.
          const account = await lookupAccount(client, role, { email });

          if (account.status === "inactive") {
            return true;
          }

          if (account.status !== "active" || !account.user) {
            throw new Error("Google email does not match selected role");
          }

          const dbUser = account.user as Record<string, any>;

          const userName =
            dbUser[mapping.nameColumn] ||
            dbUser.full_name ||
            dbUser.name ||
            null;

          const actualUserId = getActualUserId(dbUser, email);

          // Insert only after successful Google authentication and role verification
          await client.query(
            `INSERT INTO public.sgs_user_activity_logs
             (
               user_id,
               user_name,
               user_role,
               activity_type,
               module_name,
               session_id,
               login_method
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              actualUserId,
              userName,
              role,
              "login",
              "/dashboard",
              randomUUID(),
              "google",
            ]
          );

          console.log(
            "Google login activity saved:",
            role,
            userName
          );
          return false;
        });

        // Back to the login page, which shows the inactive popup.
        if (isInactive) return "/?error=inactive";

        return true;
      } catch (error) {
        console.error("Google login/activity tracking failed:", error);

        // Do not create a successful login without the required activity record
        return false;
      }
    },

    // JWT
    async jwt({ token, user, account }) {
      if (user && account) {
        const phoneUser = user as typeof user & {
          phone?: string;
          role?: string;
        };

        token.phone = phoneUser.phone;
        // Google signIn has already verified this role against the account.
        token.role = account.provider === "google"
          ? (await cookies()).get("pending_login_role")?.value
          : phoneUser.role;
      }

      return token;
    },

    // SESSION
    session({ session, token }) {
      const sessionUser = session.user as typeof session.user & {
        phone?: string;
        role?: string;
      };

      sessionUser.phone =
        typeof token.phone === "string"
          ? token.phone
          : undefined;

      sessionUser.role =
        typeof token.role === "string"
          ? token.role
          : undefined;

      return { ...session, expires: new Date(Date.now() + sessionLifetime(token.role) * 1000).toISOString() };
    },

    authorized({ auth: session, request }) {
      const isDashboard =
        request.nextUrl.pathname.startsWith("/dashboard");

      return isDashboard ? !!session : true;
    },
  },
});

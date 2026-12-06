import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { cookies } from "next/headers";
import { randomUUID } from "node:crypto";
import { withClient } from "@/lib/db";
import { getRoleMapping } from "@/lib/role-mapping";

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

  session: {
    maxAge: 8 * 60 * 60,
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

            // 2. Verify user against the selected role
            const placeholders = phoneValues
              .map((_, index) => `$${index + 1}`)
              .join(", ");

            const userResult = await client.query(
              `SELECT *
               FROM ${mapping.table}
               WHERE REGEXP_REPLACE(
                 COALESCE(${mapping.phoneColumn}::text, ''),
                 '[^0-9+]',
                 '',
                 'g'
               ) IN (${placeholders})
               LIMIT 1`,
              phoneValues
            );

            if (userResult.rows.length === 0) {
              await client.query("ROLLBACK");
              return null;
            }

            const dbUser = userResult.rows[0];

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

        await withClient(async (client) => {
          // Verify the authenticated Google email against the selected role
          const result = await client.query(
            `SELECT *
             FROM ${mapping.table}
             WHERE LOWER(${mapping.emailColumn}::text) = $1
             LIMIT 1`,
            [email]
          );

          if (result.rows.length === 0) {
            throw new Error("Google email does not match selected role");
          }

          const dbUser = result.rows[0];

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
        });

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
        token.role = phoneUser.role;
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

      return session;
    },

    authorized({ auth: session, request }) {
      const isDashboard =
        request.nextUrl.pathname.startsWith("/dashboard");

      return isDashboard ? !!session : true;
    },
  },
});

"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useSchool } from "@saraswati/tenant-kit";
import { schoolAsset } from "@/lib/school-assets";

export function SaffronLogin({ children }: { children: ReactNode }) {
  const school = useSchool();
  const [html, setHtml] = useState("");

  useEffect(() => {
    let cancelled = false;
    const slug = school.slug;
    // The school's panel from S3 first, then a panel committed in this app
    // (older schools), then the shared default.
    const sources = [
      schoolAsset(school.tenantId, "login/panel.html"),
      `/login/${slug}-login.html`,
      "/login/default.html",
    ];
    (async () => {
      let response: Response | null = null;
      for (const url of sources) {
        try {
          const r = await fetch(url);
          if (r.ok) { response = r; break; }
        } catch {
          // S3 unreachable or blocked by CORS: try the next source.
        }
      }
      if (!response || cancelled) return;
      const text = await response.text();
      if (!cancelled) setHtml(text);
    })();
    return () => {
      cancelled = true;
    };
  }, [school.slug, school.tenantId]);

  return (
    <main className="login-page saffron-login">
      <section className="form-panel">
        {children}
        <footer className="page-footer">
          <span>&copy; 2026 {school.shortName}. All rights reserved.</span>
        </footer>
      </section>
      <aside
        className="saffron-panel"
        aria-label="School welcome"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </main>
  );
}

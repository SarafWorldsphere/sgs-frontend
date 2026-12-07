"use client";

import { useEffect, useRef } from "react";

// Shown when the admin has made the account inactive. Used on the login page
// (before Google or the OTP) and on /dashboard (if it changed after sign-in).
export default function InactivePopup({ onClose }: { onClose: () => void }) {
  const okRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    okRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="popup-backdrop" onClick={onClose}>
      <div
        className="popup"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="inactive-title"
        aria-describedby="inactive-text"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="popup-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="9" />
            <path d="M5.6 5.6l12.8 12.8" />
          </svg>
        </span>
        <h2 id="inactive-title">Account inactive</h2>
        <p id="inactive-text">
          Your account is inactive. Please contact your school administrator.
        </p>
        <button ref={okRef} type="button" className="sign-in" onClick={onClose}>
          OK
        </button>
      </div>
    </div>
  );
}

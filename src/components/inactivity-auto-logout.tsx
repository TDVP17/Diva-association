"use client";

import { useEffect } from "react";

/**
 * Legacy placeholder kept for layout compatibility.
 * Automatic inactivity logouts are intentionally disabled: signed-in members
 * on mobile/PWA remain connected indefinitely until they explicitly tap
 * "Sign out" ("Se déconnecter").
 */
export function InactivityAutoLogout() {
  useEffect(() => {
    try {
      localStorage.removeItem("diva_biometric_pin_hash");
    } catch {}
  }, []);

  return null;
}

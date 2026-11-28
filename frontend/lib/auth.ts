"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Auth tokens live in localStorage under the keys the login form has always used.
 * The login form is on "/" (app/page.tsx -> components/auth-form.tsx).
 */
export const LOGIN_PATH = "/";

const KEYS = {
  access: "access_token",
  refresh: "refresh_token",
  loggedIn: "isLoggedIn",
  userId: "user_id",
  email: "user_email",
} as const;

/** Keys from the old browser-only notebook store and the old LLM key setting. */
const LEGACY_KEYS = ["notebooklm_data", "anthropic_api_key"];

export interface StoredTokens {
  access_token: string;
  refresh_token?: string | null;
  user_id?: number | string | null;
  email?: string | null;
}

const hasWindow = () => typeof window !== "undefined";

export function getAccessToken(): string | null {
  return hasWindow() ? localStorage.getItem(KEYS.access) : null;
}

export function getRefreshToken(): string | null {
  return hasWindow() ? localStorage.getItem(KEYS.refresh) : null;
}

export function getUserEmail(): string | null {
  return hasWindow() ? localStorage.getItem(KEYS.email) : null;
}

export function isLoggedIn(): boolean {
  return Boolean(getAccessToken());
}

export function saveAuth(tokens: StoredTokens): void {
  if (!hasWindow()) return;
  localStorage.setItem(KEYS.access, tokens.access_token);
  localStorage.setItem(KEYS.loggedIn, "true");
  if (tokens.refresh_token) localStorage.setItem(KEYS.refresh, tokens.refresh_token);
  if (tokens.user_id != null) localStorage.setItem(KEYS.userId, String(tokens.user_id));
  if (tokens.email) localStorage.setItem(KEYS.email, tokens.email);
}

export function clearAuth(): void {
  if (!hasWindow()) return;
  Object.values(KEYS).forEach((key) => localStorage.removeItem(key));
}

/** Drop data from the retired localStorage notebook store (not migrated). */
export function clearLegacyStorage(): void {
  if (!hasWindow()) return;
  LEGACY_KEYS.forEach((key) => localStorage.removeItem(key));
}

/**
 * Client-side guard for signed-in pages. Redirects to the login page when there
 * is no access token; returns true once the page may render.
 */
export function useRequireAuth(): boolean {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    clearLegacyStorage();
    if (!getAccessToken()) {
      router.replace(LOGIN_PATH);
      return;
    }
    setReady(true);
  }, [router]);

  return ready;
}

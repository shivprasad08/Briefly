/**
 * Auth routes. Plain module (no "use client") so server components can use them;
 * lib/auth.ts re-exports them for client code.
 */
export const LOGIN_PATH = "/sign-in";
export const SIGN_UP_PATH = "/sign-up";
export const HOME_PATH = "/";

/**
 * Public pages: the landing page and the auth form. An expired session found here
 * is cleared quietly instead of sending the visitor to sign in.
 */
export function isPublicPath(pathname: string): boolean {
  return pathname === HOME_PATH || pathname === LOGIN_PATH || pathname === SIGN_UP_PATH;
}

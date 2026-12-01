/**
 * The sign-in form used to live on "/". Links that still point there with an auth
 * intent (?mode=signup, ?mode=forgot, ?login …) and the usual guessed paths map to
 * the auth pages; a plain "/" is the landing page. Used by middleware.ts.
 */
const MODE_TO_PATH: Record<string, string> = {
  login: "/sign-in",
  signin: "/sign-in",
  "sign-in": "/sign-in",
  signup: "/sign-up",
  "sign-up": "/sign-up",
  register: "/sign-up",
  forgot: "/sign-in?mode=forgot",
  reset: "/sign-in?mode=forgot",
};

const LEGACY_PATHS: Record<string, string> = {
  "/login": "/sign-in",
  "/signin": "/sign-in",
  "/signup": "/sign-up",
  "/register": "/sign-up",
};

export const AUTH_INTENT_PATHS = ["/", ...Object.keys(LEGACY_PATHS)];

/** Where an old auth link should go, or null to serve the page as is. */
export function authIntentTarget(pathname: string, params: URLSearchParams): string | null {
  if (LEGACY_PATHS[pathname]) return LEGACY_PATHS[pathname];
  if (pathname !== "/") return null;
  const mode = params.get("mode")?.toLowerCase();
  if (mode && MODE_TO_PATH[mode]) return MODE_TO_PATH[mode];
  for (const key of ["signup", "register", "login", "signin"]) {
    if (params.has(key)) return MODE_TO_PATH[key];
  }
  return null;
}

import { NextResponse, type NextRequest } from "next/server";
import { authIntentTarget } from "@/lib/auth-intent";

/** Old links to "/" with an auth intent go to /sign-in or /sign-up (see lib/auth-intent.ts). */
export function middleware(request: NextRequest) {
  const target = authIntentTarget(request.nextUrl.pathname, request.nextUrl.searchParams);
  if (!target) return NextResponse.next();
  return NextResponse.redirect(new URL(target, request.url), 307);
}

// A literal (Next.js reads it at build time); keep in step with AUTH_INTENT_PATHS.
export const config = {
  matcher: ["/", "/login", "/signin", "/signup", "/register"],
};

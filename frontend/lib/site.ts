/**
 * Site-wide strings for metadata, the landing page and the auth pages. A plain
 * module (no "use client"), so server components and metadata can import it.
 */
export const SITE_NAME = "Briefly";
export const SITE_TITLE = "Briefly — answers you can check";
export const SITE_DESCRIPTION =
  "Upload a PDF, ask a question, and every answer points to the exact passage on the exact page.";
export const SITE_HEADLINE = "Answers you can check.";

/** Absolute base for Open Graph URLs. Set NEXT_PUBLIC_SITE_URL in production. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/+$/, "");

export const GITHUB_URL = "https://github.com/shivprasad08/Briefly";

export const SIGN_IN_TITLE = "Sign in — Briefly";
export const SIGN_UP_TITLE = "Create an account — Briefly";

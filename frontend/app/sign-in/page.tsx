import type { Metadata } from "next";
import { AuthPage } from "@/components/auth-page";
import { SIGN_IN_TITLE } from "@/lib/site";

export const metadata: Metadata = {
  title: { absolute: SIGN_IN_TITLE },
  alternates: { canonical: "/sign-in" },
};

/** ?mode=forgot opens the password reset step directly (old "/?mode=forgot" links land here). */
export default function SignInPage({ searchParams }: { searchParams: { mode?: string | string[] } }) {
  return <AuthPage initialMode={searchParams.mode === "forgot" ? "forgot" : "login"} />;
}

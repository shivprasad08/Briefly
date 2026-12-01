import type { Metadata } from "next";
import { AuthPage } from "@/components/auth-page";
import { SIGN_UP_TITLE } from "@/lib/site";

export const metadata: Metadata = {
  title: { absolute: SIGN_UP_TITLE },
  alternates: { canonical: "/sign-up" },
};

export default function SignUpPage() {
  return <AuthPage initialMode="signup" />;
}

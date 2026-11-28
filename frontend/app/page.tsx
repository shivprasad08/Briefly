"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import AuthForm from "@/components/auth-form";
import { DocumentPreview } from "@/components/document-preview";
import { ThemeToggle } from "@/components/theme-toggle";
import { getCurrentUser } from "@/lib/api";
import { getAccessToken } from "@/lib/auth";

/** Shared horizontal frame for the header and the page so their edges line up. */
const frame = "mx-auto w-full max-w-6xl px-5 sm:px-8 lg:px-10";

export default function HomePage() {
  const router = useRouter();

  // The form renders straight away. If a stored session is still valid (the API
  // client refreshes an expired token once), go to the notebooks instead.
  useEffect(() => {
    if (!getAccessToken()) return;
    let active = true;
    getCurrentUser()
      .then(() => {
        if (active) router.replace("/dashboard");
      })
      .catch(() => {
        // Expired and not refreshable (tokens are cleared), or the server is unreachable: stay on the form.
      });
    return () => {
      active = false;
    };
  }, [router]);

  return (
    // --page-pad: the document page's inner text edge (also used to align the headline).
    <div className="min-h-dvh bg-paper text-ink [--page-pad:1.25rem] sm:[--page-pad:2rem] lg:[--page-pad:2.5rem]">
      <header className="border-b border-rule">
        <div className={`${frame} flex h-14 items-center justify-between`}>
          <span className="font-serif text-lg font-medium tracking-tight">Briefly</span>
          <ThemeToggle className="-mr-2 pointer-coarse:-mr-3 pointer-coarse:size-11" />
        </div>
      </header>

      {/* ≥1024px: the composition is centred in the space below the 56px header. */}
      <main
        className={`${frame} grid grid-cols-1 gap-y-10 pb-16 pt-10 sm:pt-14 lg:min-h-[calc(100dvh-3.5rem)] lg:grid-cols-12 lg:content-center lg:gap-x-12 lg:gap-y-8 lg:py-16`}
      >
        {/* Headline: indented to the document page's text edge (+1px border). */}
        <div className="lg:col-span-7 lg:row-start-1 lg:[padding-inline-start:calc(var(--page-pad)+1px)]">
          <h1 className="font-serif text-xl font-medium text-ink sm:text-2xl">Answers you can check.</h1>
          <p className="mt-3 max-w-reading text-balance text-base text-ink-2 sm:text-md">
            Upload PDFs, ask questions, and every answer points to the exact passage.
          </p>
        </div>

        {/* Form: on paper, no card. Its right edge lines up with the theme toggle's icon. */}
        <section
          aria-label="Sign in or create an account"
          className="w-full max-w-[360px] lg:col-span-5 lg:col-start-8 lg:row-span-2 lg:row-start-1 lg:ml-auto lg:self-center"
        >
          <AuthForm />
        </section>

        <DocumentPreview className="max-w-xl lg:col-span-7 lg:row-start-2 lg:max-w-none" />
      </main>
    </div>
  );
}

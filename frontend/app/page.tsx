import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDown } from "lucide-react";
import { DemoPoster } from "@/components/landing/demo-poster";
import { LazyDemo } from "@/components/landing/lazy-demo";
import { PageEffects } from "@/components/landing/page-effects";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { LOGIN_PATH, SIGN_UP_PATH } from "@/lib/auth-paths";
import { GITHUB_URL, SITE_DESCRIPTION, SITE_HEADLINE, SITE_NAME, SITE_TITLE } from "@/lib/site";
import { cn, focusRing } from "@/lib/utils";

/*
 * Landing page (marketing route: home). One idea: a document page where a
 * question is answered and the cited passage is highlighted. Server-rendered;
 * the only client code is PageEffects and the demo (loaded near view).
 */

export const metadata: Metadata = {
  title: { absolute: SITE_TITLE },
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
  // Metadata merges shallowly: openGraph and twitter replace the layout's, so restate type and card.
  openGraph: { type: "website", siteName: SITE_NAME, title: SITE_TITLE, description: SITE_DESCRIPTION, url: "/" },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION },
};

// Auth links don't prefetch: those routes are small, and prefetching them on load
// competes with the first paint on slow phones.

/** Shared horizontal frame: header, sections and footer share one left edge. */
const frame = "mx-auto w-full max-w-6xl px-5 sm:px-8 lg:px-10";
/** Space between sections: 64px on phones, 128px from 1024px. */
const sectionGap = "mt-16 lg:mt-32";

const textLink = cn(
  // Padding widens the hit area without moving the text: 36px, 44px on touch.
  "-my-2 inline-flex items-center gap-1.5 rounded-sm py-2 pointer-coarse:-my-3 pointer-coarse:py-3 text-base font-medium text-ink",
  "underline decoration-rule-control underline-offset-[3px] transition-colors duration-1 ease-standard hover:decoration-ink",
  "[&_svg]:size-4 [&_svg]:stroke-[1.5]",
  focusRing,
);

const footerLink = cn(
  "-my-2 inline-block rounded-sm py-2 pointer-coarse:-my-3 pointer-coarse:py-3 text-sm text-ink-2 transition-colors duration-1 ease-standard hover:text-ink",
  focusRing,
);

const STEPS = [
  { title: "Add PDFs", body: "Drop papers, reports or contracts into a notebook." },
  { title: "Ask in plain words", body: "Questions are answered only from your documents." },
  { title: "Check every claim", body: "Each answer cites the page; click to see the passage highlighted." },
];

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-paper text-ink">
      <a
        href="#main"
        className={cn(
          "sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-base focus:shadow-overlay",
          focusRing,
        )}
      >
        Skip to content
      </a>
      <PageEffects />

      {/* Stays at the top on scroll: paper background and a hairline, no blur. */}
      <header className="sticky top-0 z-40 border-b border-rule bg-paper">
        <div className={cn(frame, "flex h-14 items-center justify-between gap-4")}>
          <Link href="/" className={cn("rounded-sm font-serif text-lg font-medium tracking-tight", focusRing)}>
            {SITE_NAME}
          </Link>
          <nav aria-label="Account" className="flex items-center gap-1 sm:gap-2">
            <Button asChild variant="ghost">
              <Link prefetch={false} href={LOGIN_PATH}>Sign in</Link>
            </Button>
            <ThemeToggle className="pointer-coarse:size-11" />
            <Button asChild>
              <Link prefetch={false} href={SIGN_UP_PATH}>Get started</Link>
            </Button>
          </nav>
        </div>
      </header>

      <main id="main" tabIndex={-1} className={cn(frame, "outline-none")}>
        <section aria-labelledby="hero-title" className="pt-16 lg:pt-24">
          <h1 id="hero-title" className="font-serif text-3xl font-medium tracking-tight text-ink">
            {SITE_HEADLINE}
          </h1>
          <p className="mt-4 text-md text-ink-2 lg:text-lg">{SITE_DESCRIPTION}</p>
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-4">
            <Button asChild>
              <Link prefetch={false} href={SIGN_UP_PATH}>Get started</Link>
            </Button>
            <a href="#how-it-works" className={textLink}>
              See how it works <ArrowDown aria-hidden="true" />
            </a>
          </div>
        </section>

        <section aria-label="Example: a question answered from a PDF, with page citations" className="mt-12 lg:mt-16">
          <LazyDemo>
            <DemoPoster />
          </LazyDemo>
        </section>

        <section id="how-it-works" aria-labelledby="how-title" data-reveal className={cn(sectionGap, "scroll-mt-20")}>
          <h2 id="how-title" className="font-serif text-xl font-medium text-ink">
            How it works
          </h2>
          <ol className="mt-6 divide-y divide-rule border-y border-rule lg:mt-8 lg:grid lg:grid-cols-3 lg:divide-x lg:divide-y-0">
            {STEPS.map((step, i) => (
              <li key={step.title} className="py-6 lg:px-8 lg:py-8 lg:first:pl-0 lg:last:pr-0">
                <span className="font-mono text-xs tabular-nums text-ink-3" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3 className="mt-3 text-base font-medium text-ink">{step.title}</h3>
                <p className="mt-1 text-base text-ink-2">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="trust-title" data-reveal className={sectionGap}>
          <h2 id="trust-title" className="sr-only">
            Why you can trust the answers
          </h2>
          <div className="flex max-w-reading flex-col gap-5 font-serif text-md text-ink sm:text-lg">
            <p>
              Briefly answers only from the PDFs in your notebook. Every claim cites the page it came from, and opening
              the citation shows the passage highlighted in the document, so you can read the source instead of taking
              the summary on trust.
            </p>
            <p className="text-ink-2">
              Your notebooks are private to your account. The PDFs you upload, the questions you ask and the answers you
              get can only be opened when you are signed in.
            </p>
          </div>
        </section>

        <section aria-labelledby="cta-title" data-reveal className={cn(sectionGap, "pb-16 lg:pb-32")}>
          <h2 id="cta-title" className="font-serif text-xl font-medium text-ink">
            Read less. Check more.
          </h2>
          <Button asChild className="mt-6">
            <Link prefetch={false} href={SIGN_UP_PATH}>Get started</Link>
          </Button>
        </section>
      </main>

      <footer className="border-t border-rule">
        <div className={cn(frame, "flex flex-col gap-6 pb-6 pt-10 sm:flex-row sm:items-start sm:justify-between")}>
          <div className="flex flex-col gap-1">
            <span className="font-serif text-lg font-medium tracking-tight text-ink">{SITE_NAME}</span>
            <p className="text-sm text-ink-2">Answers from your PDFs, cited to the page.</p>
          </div>
          <nav aria-label="Footer">
            <ul className="flex gap-6">
              <li>
                <Link prefetch={false} href={LOGIN_PATH} className={footerLink}>
                  Sign in
                </Link>
              </li>
              <li>
                <a href={GITHUB_URL} className={footerLink}>
                  GitHub
                </a>
              </li>
            </ul>
          </nav>
        </div>
        <div className={frame}>
          <p className="pb-10 text-xs text-ink-3">© 2026 {SITE_NAME}</p>
        </div>
      </footer>
    </div>
  );
}

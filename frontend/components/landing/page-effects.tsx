"use client";

import { useEffect } from "react";
import { useRedirectIfSignedIn } from "@/lib/use-signed-in-redirect";

/**
 * The landing page's only always-on script (renders nothing):
 * - a signed-in visitor goes to /dashboard (same check as the sign-in page; the
 *   page shows straight away, no blank while it runs);
 * - sections marked data-reveal fade up once as they enter the view. CSS hides
 *   them only when this script runs and motion is allowed (app/globals.css).
 */
export function PageEffects() {
  useRedirectIfSignedIn();

  useEffect(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]:not([data-revealed])"));
    const reveal = (el: Element) => el.setAttribute("data-revealed", "");
    if (!("IntersectionObserver" in window)) {
      items.forEach(reveal);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          reveal(entry.target);
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    items.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  return null;
}

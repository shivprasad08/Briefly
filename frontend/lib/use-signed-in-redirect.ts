"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getCurrentUser } from "./api";
import { getAccessToken } from "./auth";

/**
 * For public pages ("/", /sign-in, /sign-up). The page renders straight away;
 * if a stored session is still valid (the API client refreshes an expired token
 * once), go to the notebooks instead. No token: no request at all.
 */
export function useRedirectIfSignedIn(to = "/dashboard"): void {
  const router = useRouter();

  useEffect(() => {
    if (!getAccessToken()) return;
    let active = true;
    getCurrentUser()
      .then(() => {
        if (active) router.replace(to);
      })
      .catch(() => {
        // Expired and not refreshable (tokens are cleared), or the server is unreachable: stay here.
      });
    return () => {
      active = false;
    };
  }, [router, to]);
}

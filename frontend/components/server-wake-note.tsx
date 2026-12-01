"use client";

import { useSyncExternalStore } from "react";
import { serverWake } from "@/lib/server-wake";
import { cn } from "@/lib/utils";

export const WAKE_MESSAGE = "Waking up the server — this can take up to a minute on the free plan.";

/** True while a request has been pending for 4 s on a server that was probably asleep. */
export function useServerWaking(): boolean {
  return useSyncExternalStore(serverWake.subscribe, serverWake.isWaking, () => false);
}

/**
 * A calm inline note while the free-tier backend wakes up (no spinner: the page
 * keeps its own loading state).
 *
 * The announcement lives in an always-mounted, visually hidden status region
 * (absolutely positioned, so it never adds a gap to flex layouts); the visible
 * note appears only while waking and is hidden from assistive tech to avoid a
 * double read.
 */
export function ServerWakeNote({ className }: { className?: string }) {
  const waking = useServerWaking();
  return (
    <>
      <p role="status" className="sr-only">
        {waking ? WAKE_MESSAGE : ""}
      </p>
      {waking ? (
        <p
          aria-hidden="true"
          className={cn("animate-fade-in rounded-md border border-rule bg-surface px-3 py-2 text-sm text-ink-2", className)}
        >
          {WAKE_MESSAGE}
        </p>
      ) : null}
    </>
  );
}

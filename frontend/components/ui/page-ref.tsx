import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * Page reference in mono with tabular figures: "p. 12".
 * With `count`, a page total instead: "13 pp."
 */
function PageRef({ page, count, className }: { page: number; count?: boolean; className?: string }) {
  return (
    <span className={cn("whitespace-nowrap font-mono text-xs tabular-nums text-ink-2", className)}>
      {count ? (
        <>
          {page}&nbsp;pp.
        </>
      ) : (
        <>p.&nbsp;{page}</>
      )}
    </span>
  )
}

export { PageRef }

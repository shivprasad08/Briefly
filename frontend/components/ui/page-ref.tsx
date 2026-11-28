import * as React from "react"

import { cn } from "@/lib/utils"

/** Page reference in mono with tabular figures: "p. 12". */
function PageRef({ page, className }: { page: number; className?: string }) {
  return (
    <span className={cn("whitespace-nowrap font-mono text-xs tabular-nums text-ink-2", className)}>
      p.&nbsp;{page}
    </span>
  )
}

export { PageRef }

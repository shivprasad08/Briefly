import * as React from "react"

import { cn } from "@/lib/utils"

export interface HighlightProps extends React.HTMLAttributes<HTMLElement> {
  /** When true the passage is marked; turning it on plays the left-to-right sweep. */
  active?: boolean
  /** Skip the sweep and show the mark at once. */
  instant?: boolean
}

/**
 * Evidence highlight (the quoted passage). Highlighter yellow is reserved for
 * evidence; use this only for text a citation points to. The sweep animates
 * background-size 0 -> 100% over 420ms and is instant under reduced motion.
 * To replay, remount it (change its `key`).
 */
const Highlight = React.forwardRef<HTMLElement, HighlightProps>(
  ({ active = true, instant = false, className, ...props }, ref) => (
    <mark
      ref={ref}
      data-active={active || undefined}
      className={cn(
        "rounded-[2px] bg-transparent px-[1px] text-inherit",
        active && "mark-fill",
        active && !instant && "mark-sweep",
        className,
      )}
      {...props}
    />
  ),
)
Highlight.displayName = "Highlight"

export { Highlight }

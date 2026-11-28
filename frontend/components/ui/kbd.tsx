import * as React from "react"

import { cn } from "@/lib/utils"

/** Keyboard key, e.g. <Kbd>⌘</Kbd><Kbd>K</Kbd>. */
const Kbd = React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(({ className, ...props }, ref) => (
  <kbd
    ref={ref}
    className={cn(
      "inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-rule-strong bg-surface px-1 font-mono text-xs font-medium leading-none text-ink-2",
      className,
    )}
    {...props}
  />
))
Kbd.displayName = "Kbd"

export { Kbd }

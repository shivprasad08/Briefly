import * as React from "react"

import { cn } from "@/lib/utils"

/** Loading placeholder. Pulses opacity only (static under reduced motion). */
function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-skeleton-pulse rounded-md bg-surface-2", className)}
      {...props}
    />
  )
}

export { Skeleton }

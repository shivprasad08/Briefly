import * as React from "react"

import { cn } from "@/lib/utils"

/** Shared look for single- and multi-line text fields. */
export const fieldControl = cn(
  "w-full rounded-md border border-rule-control bg-surface text-base text-ink placeholder:text-ink-3",
  "transition-colors duration-1 ease-standard",
  "hover:border-ink-3",
  "outline-none focus-visible:border-ink focus-visible:ring-1 focus-visible:ring-ink",
  "disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-ink-3 disabled:opacity-70",
  "aria-[invalid=true]:border-danger aria-[invalid=true]:focus-visible:ring-danger",
)

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = "text", ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        fieldControl,
        // 36px with a mouse/trackpad, 44px on touch.
        "h-11 px-2.5 pointer-fine:h-9 file:mr-2 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-ink",
        className,
      )}
      {...props}
    />
  ),
)
Input.displayName = "Input"

export { Input }

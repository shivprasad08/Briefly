"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn, focusRing, iconSlot } from "@/lib/utils"
import { Kbd } from "./kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip"

const iconButtonVariants = cva(
  cn(
    "inline-flex shrink-0 select-none items-center justify-center rounded-md",
    "transition-colors duration-1 ease-standard",
    "disabled:pointer-events-none disabled:opacity-45",
    focusRing,
    iconSlot,
  ),
  {
    variants: {
      variant: {
        ghost: "text-ink-2 hover:bg-surface-2 hover:text-ink active:bg-rule",
        secondary: "border border-rule-strong bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink active:bg-rule",
        danger: "text-ink-2 hover:bg-danger/10 hover:text-danger active:bg-danger/15",
      },
      size: {
        sm: "size-7",
        md: "size-8",
      },
    },
    defaultVariants: { variant: "ghost", size: "md" },
  },
)

export interface IconButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label">,
    VariantProps<typeof iconButtonVariants> {
  /** Required: used as the accessible name and the tooltip text. */
  label: string
  /** Optional shortcut shown in the tooltip, e.g. ["⌘", "K"]. */
  kbd?: string[]
  tooltipSide?: React.ComponentProps<typeof TooltipContent>["side"]
}

/** Square icon-only button. Always has an aria-label and a tooltip. */
const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, kbd, tooltipSide, className, variant, size, type = "button", children, ...props }, ref) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={ref}
          type={type}
          aria-label={label}
          aria-keyshortcuts={kbd?.join("+")}
          className={cn(iconButtonVariants({ variant, size }), className)}
          {...props}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>
        <span>{label}</span>
        {kbd?.length ? (
          <span className="flex gap-0.5" aria-hidden="true">
            {kbd.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  ),
)
IconButton.displayName = "IconButton"

export { IconButton, iconButtonVariants }

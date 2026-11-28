import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn, focusRing, iconSlot } from "@/lib/utils"

const buttonVariants = cva(
  cn(
    "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium",
    "transition-colors duration-1 ease-standard",
    "disabled:pointer-events-none disabled:opacity-45",
    focusRing,
    iconSlot,
  ),
  {
    variants: {
      variant: {
        /** Ink on paper. One per view. */
        primary: "bg-ink text-paper hover:bg-ink/85 active:bg-ink/75",
        secondary:
          "border border-rule-strong bg-surface text-ink hover:border-rule-control hover:bg-surface-2 active:bg-rule",
        ghost: "text-ink-2 hover:bg-surface-2 hover:text-ink active:bg-rule",
        danger: "bg-danger text-destructive-foreground hover:bg-danger/90 active:bg-danger/80",
      },
      size: {
        sm: "h-7 px-2.5 text-sm",
        // 36px with a mouse/trackpad, 44px on touch.
        md: "h-11 px-3 text-base pointer-fine:h-9",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : type ?? "button"}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    )
  },
)
Button.displayName = "Button"

export { Button, buttonVariants }

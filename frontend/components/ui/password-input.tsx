"use client"

import * as React from "react"
import { Eye, EyeOff } from "lucide-react"

import { cn } from "@/lib/utils"
import { IconButton } from "./icon-button"
import { Input } from "./input"

/** Password field with a show/hide toggle (the one functional icon inside the input). */
const PasswordInput = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">>(
  ({ className, ...props }, ref) => {
    const [visible, setVisible] = React.useState(false)
    return (
      <div className="relative">
        <Input ref={ref} type={visible ? "text" : "password"} className={cn("pr-11 pointer-fine:pr-9", className)} {...props} />
        <IconButton
          label={visible ? "Hide password" : "Show password"}
          size="sm"
          className="absolute right-1 top-1/2 size-9 -translate-y-1/2 pointer-fine:right-0.5 pointer-fine:size-8"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
        >
          {visible ? <EyeOff /> : <Eye />}
        </IconButton>
      </div>
    )
  },
)
PasswordInput.displayName = "PasswordInput"

export { PasswordInput }

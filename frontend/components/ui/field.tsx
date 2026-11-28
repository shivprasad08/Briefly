"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { Label } from "./label"

type ControlProps = { id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean }

export interface FieldProps {
  label: string
  /** Helper text under the control. Hidden while an error is shown. */
  hint?: string
  error?: string
  /** Optional action on the label row, right-aligned (e.g. a "Forgot password" link). */
  labelAction?: React.ReactNode
  /** A single control (Input, Textarea…). Field wires id, aria-describedby and aria-invalid. */
  children: React.ReactElement<ControlProps>
  className?: string
}

/** Label + control + hint/error, with the ARIA wiring done for you. */
function Field({ label, hint, error, labelAction, children, className }: FieldProps) {
  const autoId = React.useId()
  const id = children.props.id ?? autoId
  const messageId = `${id}-message`
  const message = error || hint

  const control = React.cloneElement(children, {
    id,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": message
      ? [children.props["aria-describedby"], messageId].filter(Boolean).join(" ")
      : children.props["aria-describedby"],
  })

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {labelAction ? (
        <div className="flex items-baseline justify-between gap-3">
          <Label htmlFor={id}>{label}</Label>
          {labelAction}
        </div>
      ) : (
        <Label htmlFor={id}>{label}</Label>
      )}
      {control}
      {message ? (
        <p
          id={messageId}
          className={cn("text-xs", error ? "text-danger" : "text-ink-2")}
          role={error ? "alert" : undefined}
        >
          {message}
        </p>
      ) : null}
    </div>
  )
}

export { Field }

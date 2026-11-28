"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { fieldControl } from "./input"

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Grow with the content up to this many lines, then scroll. */
  maxRows?: number
}

/** Auto-sizing textarea: starts at `rows` lines and grows to `maxRows`. */
const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, rows = 2, maxRows = 8, onChange, value, ...props }, forwardedRef) => {
    const innerRef = React.useRef<HTMLTextAreaElement | null>(null)

    const setRefs = React.useCallback(
      (node: HTMLTextAreaElement | null) => {
        innerRef.current = node
        if (typeof forwardedRef === "function") forwardedRef(node)
        else if (forwardedRef) forwardedRef.current = node
      },
      [forwardedRef],
    )

    const resize = React.useCallback(() => {
      const el = innerRef.current
      if (!el) return
      const style = window.getComputedStyle(el)
      const line = parseFloat(style.lineHeight) || 20
      const chrome =
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom) +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.borderBottomWidth)
      el.style.height = "auto"
      const max = line * maxRows + chrome
      el.style.height = `${Math.min(el.scrollHeight + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth), max)}px`
      el.style.overflowY = el.scrollHeight + chrome > max ? "auto" : "hidden"
    }, [maxRows])

    React.useLayoutEffect(resize, [resize, value])

    return (
      <textarea
        ref={setRefs}
        rows={rows}
        value={value}
        onChange={(event) => {
          onChange?.(event)
          resize()
        }}
        className={cn(fieldControl, "resize-none px-2.5 py-1.5", className)}
        {...props}
      />
    )
  },
)
Textarea.displayName = "Textarea"

export { Textarea }

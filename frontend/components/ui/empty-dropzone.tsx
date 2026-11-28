"use client"

import * as React from "react"
import { FileUp } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "./button"

export interface EmptyDropzoneProps {
  onFiles: (files: File[]) => void
  accept?: string
  multiple?: boolean
  disabled?: boolean
  /** Secondary line under the title. */
  description?: string
  /** "lg" for a page-level first-run state. */
  size?: "md" | "lg"
  /** Make "Choose file" the page's primary action (e.g. a first-run library). */
  primary?: boolean
  className?: string
}

/** One large dashed drop area for an empty notebook. */
function EmptyDropzone({
  onFiles,
  accept = ".pdf,application/pdf",
  multiple = true,
  disabled = false,
  description,
  size = "md",
  primary = false,
  className,
}: EmptyDropzoneProps) {
  const large = size === "lg"
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [isOver, setIsOver] = React.useState(false)
  const depth = React.useRef(0)

  const take = (list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (files.length && !disabled) onFiles(multiple ? files : files.slice(0, 1))
  }

  return (
    <div
      onDragEnter={(e) => {
        e.preventDefault()
        depth.current += 1
        if (!disabled) setIsOver(true)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setIsOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        depth.current = 0
        setIsOver(false)
        take(e.dataTransfer.files)
      }}
      data-over={isOver || undefined}
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-rule-control px-6 text-center",
        large ? "min-h-[320px] py-16" : "py-12",
        "transition-colors duration-2 ease-standard",
        isOver ? "border-ink bg-surface-2" : "bg-surface",
        disabled && "opacity-45",
        className,
      )}
    >
      <FileUp className="size-4 text-ink-2" strokeWidth={1.5} aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <p className={cn("font-medium text-ink", large ? "text-md" : "text-base")}>Drop a PDF to start</p>
        {description ? <p className="max-w-sm text-base text-ink-2">{description}</p> : null}
      </div>
      <Button
        variant={primary ? "primary" : "secondary"}
        size={large ? "md" : "sm"}
        className={large ? "mt-1" : undefined}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        Choose file
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ""
        }}
      />
    </div>
  )
}

export { EmptyDropzone }

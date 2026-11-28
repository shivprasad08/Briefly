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
  className?: string
}

/** One large dashed drop area for an empty notebook. */
function EmptyDropzone({
  onFiles,
  accept = ".pdf,application/pdf",
  multiple = true,
  disabled = false,
  className,
}: EmptyDropzoneProps) {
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
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-rule-control px-6 py-12 text-center",
        "transition-colors duration-2 ease-standard",
        isOver ? "border-ink bg-surface-2" : "bg-surface",
        disabled && "opacity-45",
        className,
      )}
    >
      <FileUp className="size-4 text-ink-2" strokeWidth={1.5} aria-hidden="true" />
      <p className="text-base font-medium text-ink">Drop a PDF to start</p>
      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => inputRef.current?.click()}>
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

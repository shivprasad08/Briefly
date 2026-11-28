"use client"

import { Toaster as Sonner, toast } from "sonner"

import { useTheme } from "@/components/theme-provider"

/** sonner, restyled to the paper/ink tokens. Mounted once in app/layout.tsx. */
function Toaster() {
  const { theme } = useTheme()
  return (
    <Sonner
      theme={theme}
      position="bottom-right"
      gap={8}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-[356px] items-start gap-3 rounded-lg border border-rule bg-surface p-3 text-base text-ink shadow-overlay",
          title: "font-medium text-ink",
          description: "text-sm text-ink-2",
          actionButton:
            "ml-auto h-7 shrink-0 rounded-md bg-ink px-2.5 text-sm font-medium text-paper hover:bg-ink/85",
          cancelButton:
            "h-7 shrink-0 rounded-md px-2.5 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink",
          closeButton: "text-ink-2 hover:text-ink",
          error: "[&_[data-icon]]:text-danger",
          icon: "mt-0.5 [&_svg]:size-4",
        },
      }}
    />
  )
}

export { Toaster, toast }

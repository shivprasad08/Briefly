import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Visible keyboard focus for every interactive element: an ink ring, never yellow. */
export const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-paper"

/** lucide icons inside controls: 16px, stroke 1.5. */
export const iconSlot = "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]"

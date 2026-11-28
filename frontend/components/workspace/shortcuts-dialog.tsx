"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

const SHORTCUTS: { keys: string[][]; action: string }[] = [
  { keys: [["/"]], action: "Focus the question box" },
  { keys: [["Enter"]], action: "Send the question" },
  { keys: [["Shift", "Enter"]], action: "New line in the question" },
  { keys: [["Alt", "1"], ["Alt", "9"]], action: "Open citation 1–9 of the latest answer" },
  { keys: [["Esc"]], action: "Clear the highlight" },
  { keys: [["J"], ["PageDown"]], action: "Next page (document focused)" },
  { keys: [["K"], ["PageUp"]], action: "Previous page (document focused)" },
  { keys: [["["]], action: "Show or hide sources" },
  { keys: [["?"]], action: "Show these shortcuts" },
];

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription className="sr-only">Shortcuts available in a notebook.</DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col divide-y divide-rule">
          {SHORTCUTS.map(({ keys, action }) => (
            <div key={action} className="flex items-center justify-between gap-4 py-2">
              <dt className="text-base text-ink">{action}</dt>
              <dd className="flex shrink-0 items-center gap-1 text-xs text-ink-3">
                {keys.map((combo, i) => (
                  <span key={combo.join("+")} className="flex items-center gap-0.5">
                    {i > 0 ? <span className="mx-0.5">or</span> : null}
                    {combo.map((k) => (
                      <Kbd key={k}>{k}</Kbd>
                    ))}
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

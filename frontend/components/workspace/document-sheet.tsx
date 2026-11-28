"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import type { DocumentResponse } from "@/lib/api";
import { PdfViewer, type CitationTarget, type LocateResult } from "./pdf-viewer";

interface DocumentSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: number;
  document: DocumentResponse | null;
  target: CitationTarget | null;
  onClearTarget: () => void;
  onLocate?: (result: LocateResult) => void;
}

/**
 * Phones: the document opens in a full-height sheet over the conversation, which
 * stays mounted underneath, so closing returns to the same scroll position.
 */
export function DocumentSheet({ open, onOpenChange, sessionId, document: pdfFile, target, onClearTarget, onLocate }: DocumentSheetProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-paper outline-none data-[state=open]:animate-fade-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-1"
        >
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-rule px-2">
            <DialogPrimitive.Close asChild>
              <IconButton label="Back to the answer" className="pointer-coarse:size-11">
                <X />
              </IconButton>
            </DialogPrimitive.Close>
            <DialogPrimitive.Title className="min-w-0 truncate text-sm font-medium text-ink">
              {pdfFile?.filename ?? "Document"}
            </DialogPrimitive.Title>
          </div>
          {pdfFile ? (
            <PdfViewer
              key={pdfFile.id}
              sessionId={sessionId}
              document={pdfFile}
              target={target}
              onClearTarget={onClearTarget}
              onLocate={onLocate}
              className="min-h-0 flex-1"
            />
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

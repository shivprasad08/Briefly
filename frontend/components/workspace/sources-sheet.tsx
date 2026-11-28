"use client";

import { useRef } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import type { DocumentResponse } from "@/lib/api";
import { SourceRail, type UploadItem } from "./source-rail";

interface SourcesSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documents: DocumentResponse[];
  uploads: UploadItem[];
  selectedId: number | null;
  /** A file was chosen: the caller opens it in the document sheet. */
  onOpenDocument: (documentId: number) => void;
  onUpload: (files: File[]) => void;
  onDelete: (document: DocumentResponse) => Promise<void> | void;
  onDismissUpload: (key: string) => void;
}

/** Phones: the source list in a bottom sheet (rows, upload, delete). */
export function SourcesSheet({
  open,
  onOpenChange,
  documents,
  uploads,
  selectedId,
  onOpenDocument,
  onUpload,
  onDelete,
  onDismissUpload,
}: SourcesSheetProps) {
  // When a file is chosen the document sheet takes focus; don't return it to the header button.
  const handingOff = useRef(false);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45 data-[state=open]:animate-fade-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-1 dark:bg-black/60" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            if (handingOff.current) {
              handingOff.current = false;
              e.preventDefault();
            }
          }}
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-lg border-t border-rule bg-surface pb-[env(safe-area-inset-bottom)] text-ink shadow-overlay outline-none data-[state=open]:animate-fade-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-1"
        >
          <div className="flex h-14 shrink-0 items-center justify-between pl-4 pr-2">
            <DialogPrimitive.Title className="text-lg font-medium text-ink">Sources</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <IconButton label="Close sources" className="pointer-coarse:size-11">
                <X />
              </IconButton>
            </DialogPrimitive.Close>
          </div>
          <SourceRail
            variant="sheet"
            documents={documents}
            uploads={uploads}
            selectedId={selectedId}
            collapsed={false}
            onToggle={() => onOpenChange(false)}
            onSelect={(id) => {
              handingOff.current = true;
              onOpenDocument(id);
            }}
            onUpload={onUpload}
            onDelete={onDelete}
            onDismissUpload={onDismissUpload}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

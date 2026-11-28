"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { PageRef } from "@/components/ui/page-ref";
import type { DocumentResponse } from "@/lib/api";
import { cn, focusRing } from "@/lib/utils";

export interface UploadItem {
  key: string;
  name: string;
  status: "indexing" | "failed";
  error?: string;
}

/** "Early detection of retinopathy … attention.pdf": keeps the end visible, truncates the middle. */
export function MiddleTruncate({ text, tail = 12, className }: { text: string; tail?: number; className?: string }) {
  if (text.length <= tail + 8) return <span className={cn("truncate", className)}>{text}</span>;
  const end = text.slice(-tail);
  const start = text.slice(0, -tail);
  return (
    <span className={cn("flex min-w-0", className)} title={text}>
      <span className="truncate">{start}</span>
      <span className="shrink-0 whitespace-pre">{end}</span>
    </span>
  );
}

interface SourceRailProps {
  documents: DocumentResponse[];
  uploads: UploadItem[];
  selectedId: number | null;
  collapsed: boolean;
  onToggle: () => void;
  onSelect: (documentId: number) => void;
  onUpload: (files: File[]) => void;
  onDelete: (document: DocumentResponse) => Promise<void> | void;
  onDismissUpload: (key: string) => void;
  /** "rail" (≥768px, left column) or "sheet" (phones: inside the Sources bottom sheet). */
  variant?: "rail" | "sheet";
}

export function SourceRail({
  documents,
  uploads,
  selectedId,
  collapsed,
  onToggle,
  onSelect,
  onUpload,
  onDelete,
  onDismissUpload,
  variant = "rail",
}: SourceRailProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const [confirming, setConfirming] = useState<DocumentResponse | null>(null);
  const [deleting, setDeleting] = useState(false);
  const railRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Set when Delete is chosen, so the closing menu does not pull focus back to its trigger.
  const openingDialog = useRef(false);
  // The file whose Delete dialog is open; outlives the state, for focus restore on close.
  const lastConfirmed = useRef<number | null>(null);
  const returnFocus = (e: Event) => {
    e.preventDefault();
    const id = lastConfirmed.current;
    const row = id != null ? railRef.current?.querySelector<HTMLElement>(`[data-doc-id="${id}"]`) : null;
    const trigger = row?.parentElement?.querySelector<HTMLElement>("button[aria-label^=\"Actions for\"]");
    (trigger ?? row ?? railRef.current?.querySelector<HTMLElement>("button"))?.focus();
  };

  const inline = variant === "sheet";
  useEffect(() => {
    if (inline && confirming) requestAnimationFrame(() => cancelRef.current?.focus());
  }, [inline, confirming]);
  const cancelInline = () => {
    setConfirming(null);
    requestAnimationFrame(() => {
      const id = lastConfirmed.current;
      const row = id != null ? railRef.current?.querySelector<HTMLElement>(`[data-doc-id="${id}"]`) : null;
      const trigger = row?.parentElement?.querySelector<HTMLElement>('button[aria-label^="Actions for"]');
      (trigger ?? row ?? railRef.current?.querySelector<HTMLElement>("button"))?.focus();
    });
  };

  const pick = () => inputRef.current?.click();

  const dropHandlers = {
    onDragEnter: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      depth.current += 1;
      setDragging(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) e.preventDefault();
    },
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length) onUpload(files);
    },
  };

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept=".pdf,application/pdf"
      multiple
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = "";
        if (files.length) onUpload(files);
      }}
    />
  );

  const confirmDelete = async () => {
    if (!confirming) return;
    setDeleting(true);
    try {
      await onDelete(confirming);
      setConfirming(null);
      if (inline) requestAnimationFrame(() => railRef.current?.querySelector<HTMLElement>("button")?.focus());
    } finally {
      setDeleting(false);
    }
  };

  const deleteDialog = (
    <Dialog open={!!confirming} onOpenChange={(open) => !open && !deleting && setConfirming(null)}>
      <DialogContent
        onCloseAutoFocus={returnFocus}
        onOpenAutoFocus={(e) => {
          // Cancel is the safe default for a destructive confirmation.
          e.preventDefault();
          requestAnimationFrame(() => cancelRef.current?.focus());
        }}
      >
        <DialogHeader>
          <DialogTitle className="break-words">Delete &ldquo;{confirming?.filename}&rdquo;?</DialogTitle>
          <DialogDescription>
            The PDF is removed from this notebook and its citations will no longer open. This can&apos;t be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button ref={cancelRef} variant="secondary" disabled={deleting}>
              Cancel
            </Button>
          </DialogClose>
          <Button variant="danger" onClick={confirmDelete} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete PDF"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  const rows = (
    <>
        {documents.map((doc) => {
          const selected = doc.id === selectedId;
          return (
            <li key={doc.id} className="group relative">
              <button
                type="button"
                data-doc-id={doc.id}
                aria-current={selected ? "true" : undefined}
                onClick={() => onSelect(doc.id)}
                className={cn(
                  "flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md py-2 pl-2.5 pr-9 text-left transition-colors duration-1",
                  selected ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink",
                  focusRing,
                )}
              >
                <MiddleTruncate text={doc.filename} className={cn("w-full text-base", selected && "font-medium")} />
                {doc.page_count != null ? <PageRef page={doc.page_count} count /> : <span className="text-xs text-ink-3">Not indexed</span>}
              </button>
              <div
                className={cn(
                  "absolute right-1 top-1.5 transition-opacity duration-1",
                  selected ? "opacity-100" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
                )}
              >
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton label={`Actions for ${doc.filename}`} size="sm">
                      <MoreHorizontal />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    // While the delete dialog opens, don't pull focus back to the menu trigger.
                    onCloseAutoFocus={(e) => {
                      if (openingDialog.current) {
                        openingDialog.current = false;
                        e.preventDefault();
                      }
                    }}
                  >
                    <DropdownMenuItem
                      tone="danger"
                      onSelect={() => {
                        openingDialog.current = true;
                        lastConfirmed.current = doc.id;
                        setConfirming(doc);
                      }}
                    >
                      <Trash2 /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </li>
          );
        })}

        {uploads.map((u) => (
          <li key={u.key} className="flex items-start gap-1 rounded-md py-2 pl-2.5 pr-1" aria-live="polite">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <MiddleTruncate text={u.name} className="w-full text-base text-ink-2" />
              <span className={cn("text-xs", u.status === "failed" ? "text-danger" : "text-ink-3")}>
                {u.status === "indexing" ? "Indexing…" : u.error}
              </span>
            </div>
            {u.status === "failed" ? (
              <IconButton label={`Dismiss ${u.name}`} size="sm" onClick={() => onDismissUpload(u.key)}>
                <X />
              </IconButton>
            ) : null}
          </li>
        ))}
    </>
  );

  // ---------- sheet: phones, inside the Sources bottom sheet ----------
  if (inline) {
    return (
      <div ref={railRef as React.RefObject<HTMLDivElement>} className="flex min-h-0 flex-1 flex-col">
        {confirming ? (
          <section role="alertdialog" aria-labelledby="delete-title" aria-describedby="delete-desc" className="flex flex-col gap-3 px-4 pb-4 pt-1">
            <h3 id="delete-title" className="break-words text-lg font-medium text-ink">
              Delete &ldquo;{confirming.filename}&rdquo;?
            </h3>
            <p id="delete-desc" className="text-base text-ink-2">
              The PDF is removed from this notebook and its citations will no longer open. This can&apos;t be undone.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button ref={cancelRef} variant="secondary" onClick={cancelInline} disabled={deleting}>
                Cancel
              </Button>
              <Button variant="danger" onClick={confirmDelete} disabled={deleting}>
                {deleting ? "Deleting…" : "Delete PDF"}
              </Button>
            </div>
          </section>
        ) : (
          <>
            <div className="shrink-0 px-4 pb-2">
              <Button variant="secondary" className="w-full" onClick={pick}>
                <Plus /> Add PDF
              </Button>
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="PDFs in this notebook">
              {documents.length === 0 && uploads.length === 0 ? (
                <li className="px-2.5 py-3 text-base text-ink-2">No PDFs yet. Add one to start asking questions.</li>
              ) : null}
              {rows}
            </ul>
          </>
        )}
        {fileInput}
      </div>
    );
  }

  // ---------- collapsed: 48px icon rail ----------
  if (collapsed) {
    return (
      <aside
        ref={railRef}
        aria-label="Sources"
        {...dropHandlers}
        className={cn(
          "flex w-12 shrink-0 flex-col items-center gap-1 border-r border-rule bg-surface py-2",
          dragging && "bg-surface-2 ring-2 ring-inset ring-ink",
        )}
      >
        <IconButton label="Show sources" kbd={["["]} tooltipSide="right" onClick={onToggle}>
          <PanelLeftOpen />
        </IconButton>
        <IconButton label="Add PDF" tooltipSide="right" onClick={pick}>
          <Plus />
        </IconButton>
        <span className="my-1 h-px w-6 bg-rule" aria-hidden="true" />
        {documents.map((doc) => (
          <IconButton
            key={doc.id}
            label={doc.filename}
            tooltipSide="right"
            data-doc-id={doc.id}
            aria-pressed={doc.id === selectedId}
            className={cn(doc.id === selectedId && "bg-surface-2 text-ink")}
            onClick={() => onSelect(doc.id)}
          >
            <FileText />
          </IconButton>
        ))}
        {uploads.map((u) => (
          <IconButton
            key={u.key}
            label={u.status === "indexing" ? `Indexing ${u.name}` : `${u.name}: ${u.error ?? "failed"}`}
            tooltipSide="right"
            className={u.status === "failed" ? "text-danger" : "animate-skeleton-pulse"}
            onClick={onToggle}
          >
            <FileText />
          </IconButton>
        ))}
        {fileInput}
        {deleteDialog}
      </aside>
    );
  }

  // ---------- expanded: 240px ----------
  return (
    <aside
      ref={railRef}
      aria-label="Sources"
      {...dropHandlers}
      className={cn("relative flex w-60 shrink-0 flex-col border-r border-rule bg-surface", dragging && "bg-surface-2")}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-rule pl-4 pr-2">
        <h2 className="flex-1 text-sm font-medium text-ink-2">Sources</h2>
        <IconButton label="Add PDF" size="sm" onClick={pick}>
          <Plus />
        </IconButton>
        <IconButton label="Hide sources" kbd={["["]} size="sm" onClick={onToggle}>
          <PanelLeftClose />
        </IconButton>
      </div>

      <ul className="flex-1 overflow-y-auto p-2" aria-label="PDFs in this notebook">
        {rows}
      </ul>

      <p className="shrink-0 border-t border-rule px-4 py-2.5 text-xs text-ink-3">
        {dragging ? "Drop to add" : "Drop PDFs here to add them."}
      </p>

      {dragging ? <div className="pointer-events-none absolute inset-0 ring-2 ring-inset ring-ink" aria-hidden="true" /> : null}
      {fileInput}
      {deleteDialog}
    </aside>
  );
}

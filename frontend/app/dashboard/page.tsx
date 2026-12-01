"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { AccountMenu } from "@/components/library/account-menu";
import { ServerWakeNote } from "@/components/server-wake-note";
import { NotebookList, NotebookListSkeleton, listFrame, rowElement } from "@/components/library/notebook-list";
import { PageDropIndicator, usePageDrop } from "@/components/library/page-drop";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyDropzone } from "@/components/ui/empty-dropzone";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { toast } from "@/components/ui/toast";
import {
  type SessionResponse,
  createSession,
  deleteSession,
  errorMessage,
  listSessions,
  logout,
  renameSession,
} from "@/lib/api";
import { HOME_PATH, getUserEmail, useRequireAuth } from "@/lib/auth";
import { isTypingTarget, useDelayedFlag } from "@/lib/hooks";
import { UNTITLED_NOTEBOOK, isPdf, matchesQuery, notebookNameFromFile } from "@/lib/library";
import { stashUploads } from "@/lib/pending-uploads";
import { cn, focusRing } from "@/lib/utils";

export default function Library() {
  const router = useRouter();
  const authReady = useRequireAuth();
  const [email, setEmail] = useState<string | null>(null);

  // ---------- data ----------
  const [notebooks, setNotebooks] = useState<SessionResponse[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const showSkeleton = useDelayedFlag(loading && !notebooks, 150);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setNotebooks(await listSessions());
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    setEmail(getUserEmail());
    void load();
  }, [authReady, load]);

  // ---------- search ----------
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const visible = useMemo(() => (notebooks ?? []).filter((n) => matchesQuery(n, query)), [notebooks, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      if (e.key === "/" && searchRef.current) {
        e.preventDefault();
        searchRef.current.focus();
        searchRef.current.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const clearSearch = () => {
    setQuery("");
    searchRef.current?.focus();
  };

  // ---------- create ----------
  const [creating, setCreating] = useState(false);

  const createBlank = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const created = await createSession(UNTITLED_NOTEBOOK);
      router.push(`/notebook/${created.id}?rename=1`);
    } catch (err) {
      toast.error("Couldn't create a notebook", { description: errorMessage(err) });
      setCreating(false);
    }
  };

  const createFromFiles = async (files: File[]) => {
    if (creating) return;
    const pdfs = files.filter(isPdf);
    if (!pdfs.length) {
      toast.error("Only PDF files can be added.");
      return;
    }
    setCreating(true);
    try {
      const created = await createSession(notebookNameFromFile(pdfs[0].name));
      stashUploads(created.id, pdfs);
      router.push(`/notebook/${created.id}`);
    } catch (err) {
      toast.error("Couldn't create a notebook", { description: errorMessage(err) });
      setCreating(false);
    }
  };

  const dragging = usePageDrop((files) => void createFromFiles(files), authReady && !creating);

  // ---------- rename ----------
  const [renamingId, setRenamingId] = useState<number | null>(null);

  const rename = async (notebook: SessionResponse, name: string) => {
    // Optimistic: show the new name now, put the old one back if the save fails.
    setNotebooks((current) => current?.map((n) => (n.id === notebook.id ? { ...n, name } : n)) ?? current);
    try {
      const updated = await renameSession(notebook.id, name);
      setNotebooks((current) => current?.map((n) => (n.id === notebook.id ? { ...n, name: updated.name } : n)) ?? current);
    } catch (err) {
      setNotebooks((current) => current?.map((n) => (n.id === notebook.id ? { ...n, name: notebook.name } : n)) ?? current);
      toast.error("Couldn't rename the notebook", { description: errorMessage(err) });
    }
  };

  // ---------- delete ----------
  const [deleteTarget, setDeleteTarget] = useState<SessionResponse | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Where focus goes when the dialog closes: the row (cancel), its neighbour (deleted), or search.
  const focusAfterDialog = useRef<() => void>(() => {});

  const requestDelete = (notebook: SessionResponse) => {
    setDeleteError(null);
    focusAfterDialog.current = () => rowElement(notebook.id)?.focus();
    setDeleteTarget(notebook);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteSession(target.id);
      const index = visible.findIndex((n) => n.id === target.id);
      const neighbour = visible[index + 1] ?? visible[index - 1];
      focusAfterDialog.current = neighbour
        ? () => rowElement(neighbour.id)?.focus()
        // No rows left in view: search, or "Choose file" once the library is empty.
        : () => (searchRef.current ?? document.querySelector<HTMLElement>("#notebook-results button"))?.focus();
      setNotebooks((current) => current?.filter((n) => n.id !== target.id) ?? current);
      setDeleteTarget(null);
      toast(`Deleted ${target.name}`);
    } catch (err) {
      setDeleteError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const signOut = async () => {
    await logout();
    router.replace(HOME_PATH);
  };

  if (!authReady) return <div className="min-h-dvh bg-paper" />;

  const firstRun = notebooks !== null && notebooks.length === 0;
  // Header and content share one 880px column, left-aligned in the page.
  const container = "mx-auto w-full max-w-6xl px-4 sm:px-6";
  const column = "max-w-[880px]";

  return (
    <div className="min-h-dvh bg-paper text-ink">
      <header className="border-b border-rule">
        <div className={container}>
          <div className={cn(column, "flex h-12 items-center justify-between")}>
          <Link href="/dashboard" className={cn("rounded-sm font-serif text-lg font-medium tracking-tight", focusRing)}>
            Briefly
          </Link>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <AccountMenu email={email} onSignOut={signOut} />
          </div>
          </div>
        </div>
      </header>

      <main className={cn(container, "pb-16 pt-10 sm:pt-12")}>
        <div className={cn(column, "flex flex-col gap-6")}>
          <div className="flex items-center justify-between gap-4">
            <h1 className="font-serif text-xl font-medium">Library</h1>
            {/* First run: the drop zone's "Choose file" is the one primary action. */}
            {firstRun ? null : (
              <Button id="new-notebook" onClick={createBlank} disabled={creating}>
                <Plus />
                New notebook
              </Button>
            )}
          </div>

          <ServerWakeNote />

          {firstRun ? null : (
            <div className="relative">
              <Search
                aria-hidden="true"
                strokeWidth={1.5}
                className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3"
              />
              <Input
                ref={searchRef}
                type="search"
                aria-label="Search notebooks"
                aria-keyshortcuts="/"
                aria-controls="notebook-results"
                placeholder="Search notebooks"
                autoComplete="off"
                spellCheck={false}
                value={query}
                disabled={!notebooks}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    if (query) setQuery("");
                    else e.currentTarget.blur();
                  } else if (e.key === "ArrowDown" && visible.length) {
                    e.preventDefault();
                    listRef.current?.querySelector<HTMLElement>("[data-notebook-row]")?.focus();
                  }
                }}
                className="pl-8 pr-9 [&::-webkit-search-cancel-button]:appearance-none"
              />
              {query ? null : (
                <Kbd aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 pointer-coarse:hidden">
                  /
                </Kbd>
              )}
            </div>
          )}

          <section id="notebook-results" aria-busy={loading || undefined}>
            {loadError ? (
              <div role="alert" className={cn(listFrame, "flex flex-col items-start gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between")}>
                <div className="flex flex-col gap-0.5">
                  <p className="text-base font-medium text-ink">Couldn&apos;t load your notebooks</p>
                  <p className="text-sm text-ink-2">{loadError}</p>
                </div>
                <Button variant="secondary" onClick={() => void load()} disabled={loading}>
                  Retry
                </Button>
              </div>
            ) : !notebooks ? (
              showSkeleton ? (
                <>
                  <span className="sr-only" role="status">Loading notebooks</span>
                  <NotebookListSkeleton rows={3} />
                </>
              ) : null
            ) : firstRun ? (
              <EmptyDropzone
                size="lg"
                primary
                disabled={creating}
                onFiles={(files) => void createFromFiles(files)}
                description="Briefly reads it, then answers your questions with page citations."
              />
            ) : visible.length ? (
              <NotebookList
                ref={listRef}
                notebooks={visible}
                renamingId={renamingId}
                onRenamingChange={setRenamingId}
                onRename={(n, name) => void rename(n, name)}
                onRequestDelete={requestDelete}
                onExitTop={() => searchRef.current?.focus()}
              />
            ) : (
              <div role="status" className={cn(listFrame, "flex flex-col items-start gap-1 px-4 py-5")}>
                <p className="text-base text-ink">No notebooks match &ldquo;{query.trim()}&rdquo;</p>
                <button
                  type="button"
                  onClick={clearSearch}
                  className={cn("rounded-sm text-base text-ink-2 underline underline-offset-4 hover:text-ink", focusRing)}
                >
                  Clear search
                </button>
              </div>
            )}
          </section>
        </div>
      </main>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <DialogContent
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            focusAfterDialog.current();
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-words">Delete &ldquo;{deleteTarget?.name}&rdquo;?</DialogTitle>
            <DialogDescription>
              Its PDFs and questions are removed for good. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p role="alert" className="text-sm text-danger">
              Couldn&apos;t delete the notebook. {deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()} disabled={deleting}>
              {deleting ? "Deleting…" : "Delete notebook"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PageDropIndicator visible={dragging} />
    </div>
  );
}

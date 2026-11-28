"use client";

import * as React from "react";
import Link from "next/link";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SessionResponse } from "@/lib/api";
import { parseApiDate } from "@/lib/api";
import { formatFullDate, formatPdfCount, formatRelativeDate } from "@/lib/library";
import { cn } from "@/lib/utils";

const ROW = "[data-notebook-row]";

/** One L1 surface for the whole list; hairlines between rows (no per-row cards). */
export const listFrame = "overflow-hidden rounded-lg border border-rule bg-surface";

/** Inset ink ring: rows touch each other, so an offset ring would overlap the neighbours. */
const rowFocus = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink";

export function rowElement(id: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`${ROW}[data-id="${id}"]`);
}

/** Two-line placeholder rows with the same height as real rows. */
export function NotebookListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <ul aria-hidden="true" className={listFrame}>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex h-[62px] items-center gap-6 border-b border-rule px-3 last:border-b-0">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5" style={{ width: ["42%", "56%", "34%"][i % 3] }} />
            <Skeleton className="h-3" style={{ width: ["64%", "48%", "58%"][i % 3] }} />
          </div>
          <Skeleton className="hidden h-3 w-24 sm:block" />
        </li>
      ))}
    </ul>
  );
}

interface NotebookListProps {
  notebooks: SessionResponse[];
  /** Id of the row being renamed, if any. */
  renamingId: number | null;
  onRenamingChange: (id: number | null) => void;
  onRename: (notebook: SessionResponse, name: string) => void;
  onRequestDelete: (notebook: SessionResponse) => void;
  /** ArrowUp on the first row. */
  onExitTop?: () => void;
}

/**
 * The notebook list. One row is in the tab order; ↑/↓ (and Home/End) move between rows,
 * Enter opens, F2 renames, Delete asks to delete.
 */
export const NotebookList = React.forwardRef<HTMLUListElement, NotebookListProps>(function NotebookList(
  { notebooks, renamingId, onRenamingChange, onRename, onRequestDelete, onExitTop },
  ref,
) {
  const [focusedId, setFocusedId] = React.useState<number | null>(null);
  const tabStop = notebooks.some((n) => n.id === focusedId) ? focusedId : notebooks[0]?.id ?? null;
  // Relative dates ("Just now", "5m ago") stay current while the page is open.
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    const target = event.target as HTMLElement;
    if (!target.matches(ROW)) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ROW));
    const index = rows.indexOf(target);
    const notebook = notebooks.find((n) => String(n.id) === target.dataset.id);
    let next: HTMLElement | undefined;
    if (event.key === "ArrowDown") next = rows[index + 1];
    else if (event.key === "ArrowUp") {
      if (index === 0 && onExitTop) {
        event.preventDefault();
        onExitTop();
        return;
      }
      next = rows[index - 1];
    } else if (event.key === "Home") next = rows[0];
    else if (event.key === "End") next = rows[rows.length - 1];
    else if (event.key === "F2" && notebook) {
      event.preventDefault();
      onRenamingChange(notebook.id);
      return;
    } else if (event.key === "Delete" && notebook) {
      event.preventDefault();
      onRequestDelete(notebook);
      return;
    } else return;
    event.preventDefault();
    next?.focus();
    next?.scrollIntoView({ block: "nearest" });
  };

  return (
    <ul ref={ref} aria-label="Notebooks" className={listFrame} onKeyDown={onKeyDown}>
      {notebooks.map((notebook) => (
        <NotebookRow
          key={notebook.id}
          notebook={notebook}
          now={now}
          tabbable={notebook.id === tabStop}
          renaming={notebook.id === renamingId}
          onFocusRow={() => setFocusedId(notebook.id)}
          onStartRename={() => onRenamingChange(notebook.id)}
          onFinishRename={(name) => {
            onRenamingChange(null);
            if (name !== null) onRename(notebook, name);
            requestAnimationFrame(() => rowElement(notebook.id)?.focus({ preventScroll: true }));
          }}
          onRequestDelete={() => onRequestDelete(notebook)}
        />
      ))}
    </ul>
  );
});

interface NotebookRowProps {
  notebook: SessionResponse;
  now: Date;
  tabbable: boolean;
  renaming: boolean;
  onFocusRow: () => void;
  onStartRename: () => void;
  /** `null` when cancelled. */
  onFinishRename: (name: string | null) => void;
  onRequestDelete: () => void;
}

function NotebookRow({
  notebook,
  now,
  tabbable,
  renaming,
  onFocusRow,
  onStartRename,
  onFinishRename,
  onRequestDelete,
}: NotebookRowProps) {
  const date = parseApiDate(notebook.updated_at);
  const relative = formatRelativeDate(date, now);
  const full = formatFullDate(date);
  const count = formatPdfCount(notebook.document_count);
  const question = notebook.last_question?.trim();
  // The full date shows on hover of the date and whenever the row has keyboard focus.
  const [keyboardFocus, setKeyboardFocus] = React.useState(false);
  const [dateHover, setDateHover] = React.useState(false);
  // A menu action moves focus itself (into the rename field or the dialog).
  const keepFocus = React.useRef(false);
  // The link unmounts while renaming without a blur event.
  React.useEffect(() => {
    if (renaming) setKeyboardFocus(false);
  }, [renaming]);

  const text = (
    <div className="flex min-w-0 flex-1 flex-col">
      {renaming ? (
        <RenameField initial={notebook.name} onDone={onFinishRename} />
      ) : (
        <span className="truncate text-base font-medium text-ink" title={notebook.name}>
          {notebook.name}
        </span>
      )}
      <span className="flex min-w-0 gap-1.5 text-sm">
        <span className={cn("truncate", question ? "text-ink-2" : "text-ink-3")} title={question || undefined}>
          {question || "No questions yet"}
        </span>
        {notebook.summary_pending ? (
          <span className="shrink-0 text-ink-3">· Summary pending</span>
        ) : null}
      </span>
    </div>
  );

  const meta = (
    <div className="flex shrink-0 flex-col items-end gap-0.5 font-mono text-sm tabular-nums text-ink-2 sm:flex-row sm:items-center sm:gap-6">
      <span className="sm:w-[7ch] sm:text-right">{count}</span>
      <Tooltip open={!renaming && (keyboardFocus || dateHover)} onOpenChange={setDateHover}>
        <TooltipTrigger asChild>
          <time dateTime={date.toISOString()} className="sm:w-[11ch] sm:text-right">
            {relative}
          </time>
        </TooltipTrigger>
        <TooltipContent side="top">{full}</TooltipContent>
      </Tooltip>
    </div>
  );

  const rowLayout = "flex min-h-[62px] items-center gap-4 py-3 pl-3 pr-12 sm:gap-6";

  return (
    <li className="group relative border-b border-rule last:border-b-0">
      {renaming ? (
        <div className={cn(rowLayout, "bg-surface-2")}>
          {text}
          {meta}
        </div>
      ) : (
        <Link
          href={`/notebook/${notebook.id}`}
          data-notebook-row=""
          data-id={notebook.id}
          tabIndex={tabbable ? 0 : -1}
          aria-label={`${notebook.name}. ${question ? `Last question: ${question}` : "No questions yet"}. ${count}.${notebook.summary_pending ? " Summary pending." : ""} Last active ${full}.`}
          aria-keyshortcuts="F2 Delete"
          onFocus={(e) => {
            onFocusRow();
            setKeyboardFocus(e.currentTarget.matches(":focus-visible"));
          }}
          onBlur={() => setKeyboardFocus(false)}
          className={cn(rowLayout, "transition-colors duration-1 ease-standard hover:bg-surface-2", rowFocus)}
        >
          {text}
          {meta}
        </Link>
      )}

      {renaming ? null : (
        <div className="absolute inset-y-0 right-2 flex items-center">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                label={`Show actions for ${notebook.name}`}
                tabIndex={tabbable ? 0 : -1}
                className={cn(
                  "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100",
                  "focus-visible:opacity-100 pointer-coarse:opacity-100",
                )}
              >
                <MoreHorizontal />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-44"
              onCloseAutoFocus={(e) => {
                if (keepFocus.current) {
                  e.preventDefault();
                  keepFocus.current = false;
                }
              }}
            >
              <DropdownMenuItem
                onSelect={() => {
                  keepFocus.current = true;
                  onStartRename();
                }}
              >
                <Pencil /> Rename
                <DropdownMenuShortcut>F2</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                tone="danger"
                onSelect={() => {
                  keepFocus.current = true;
                  onRequestDelete();
                }}
              >
                <Trash2 /> Delete
                <DropdownMenuShortcut>Del</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </li>
  );
}

/** Takes the title's place at the same size. Enter saves, Esc cancels, leaving the field saves. */
function RenameField({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = React.useState(initial);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const done = React.useRef(false);

  React.useLayoutEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);

  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = value.trim();
    onDone(save && next && next !== initial ? next : null);
  };

  return (
    <input
      ref={inputRef}
      aria-label="Notebook title"
      value={value}
      maxLength={200}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      }}
      // Same line box as the title: 20px, with the edit border drawn outside the text.
      className="-mx-1.5 h-5 min-w-0 rounded-sm bg-surface px-1.5 text-base font-medium text-ink outline-none ring-1 ring-ink"
    />
  );
}

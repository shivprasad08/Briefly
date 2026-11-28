"use client";

import { useEffect, useRef, useState } from "react";
import { cn, focusRing } from "@/lib/utils";

interface NotebookTitleProps {
  name: string;
  onRename: (name: string) => Promise<void>;
  /** Open in rename mode (a notebook that was just created). */
  autoEdit?: boolean;
}

/** Notebook title in Newsreader. Click (or Enter) to rename in place; nothing around it moves. */
export function NotebookTitle({ name, onRename, autoEdit = false }: NotebookTitleProps) {
  const [editing, setEditing] = useState(autoEdit);
  const [value, setValue] = useState(name);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!editing) setValue(name);
  }, [name, editing]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const finish = async (save: boolean) => {
    const next = value.trim();
    setEditing(false);
    if (save && next && next !== name) {
      setSaving(true);
      try {
        await onRename(next);
      } catch {
        setValue(name);
      } finally {
        setSaving(false);
      }
    } else {
      setValue(name);
    }
    requestAnimationFrame(() => buttonRef.current?.focus());
  };

  // The same box in both states: fixed height, same font, a transparent border that becomes visible.
  const box = "h-8 min-w-0 max-w-full rounded-md border px-2 font-serif text-md font-medium text-ink";

  return editing ? (
    <input
      ref={inputRef}
      aria-label="Notebook title"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
      size={Math.max(8, value.length + 1)}
      className={cn(box, "border-ink bg-surface outline-none")}
    />
  ) : (
    <button
      ref={buttonRef}
      type="button"
      title="Rename notebook"
      aria-label={`${name}. Rename notebook`}
      onClick={() => setEditing(true)}
      disabled={saving}
      className={cn(box, "truncate border-transparent text-left hover:border-rule-control", focusRing)}
    >
      {value}
    </button>
  );
}

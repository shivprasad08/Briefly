"use client";

import React, { useState } from 'react';
import Link from 'next/link';
import { MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { cn, focusRing } from '@/lib/utils';
import { IconButton } from './icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';

/** What a dashboard card shows for one notebook (a backend session). */
export interface NotebookCardData {
  id: number;
  title: string;
  /** Last activity. */
  date: Date;
  sourceCount: number;
  lastQuestion?: string | null;
}

interface NotebookCardProps {
  notebook?: NotebookCardData;
  isCreateCard?: boolean;
  onCreate?: () => void;
  onDelete?: (id: number) => void;
  onRename?: (id: number, newTitle: string) => void;
}

const cardBase = 'relative flex h-44 flex-col justify-between rounded-lg border p-4 transition-colors duration-1';

export function NotebookCard({ notebook, isCreateCard, onCreate, onDelete, onRename }: NotebookCardProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(notebook?.title || '');

  if (isCreateCard) {
    return (
      <button
        type="button"
        onClick={onCreate}
        className={cn(
          cardBase,
          'items-center justify-center gap-2 border-dashed border-rule-control bg-transparent text-ink-2 hover:bg-surface-2 hover:text-ink',
          focusRing,
        )}
      >
        <Plus className="size-4" strokeWidth={1.5} aria-hidden="true" />
        <span className="text-base font-medium">New notebook</span>
      </button>
    );
  }

  if (!notebook) return null;

  const commit = () => {
    const next = editTitle.trim();
    if (onRename && next && next !== notebook.title) onRename(notebook.id, next);
    setIsEditing(false);
  };

  const formattedDate = notebook.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  return (
    <div className={cn(cardBase, 'group border-rule bg-surface hover:border-rule-strong')}>
      {/* Whole-card link sits under the content; the menu and editor sit above it. */}
      {!isEditing && (
        <Link
          href={`/notebook/${notebook.id}`}
          aria-label={`Open ${notebook.title}`}
          className={cn('absolute inset-0 rounded-lg', focusRing)}
        />
      )}

      <div className="relative flex items-start justify-between gap-2">
        {isEditing ? (
          <input
            autoFocus
            aria-label="Notebook title"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') {
                setEditTitle(notebook.title);
                setIsEditing(false);
              }
            }}
            onBlur={commit}
            className="h-8 w-full rounded-md border border-ink bg-surface px-2 font-serif text-lg text-ink outline-none"
          />
        ) : (
          <h3 className="pointer-events-none line-clamp-2 font-serif text-lg font-medium text-ink">{notebook.title}</h3>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label="Notebook actions" size="sm" className="relative -mr-1 -mt-1">
              <MoreHorizontal />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem
              onSelect={() => {
                setEditTitle(notebook.title);
                setIsEditing(true);
              }}
            >
              <Pencil /> Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem tone="danger" onSelect={() => onDelete?.(notebook.id)}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="pointer-events-none relative">
        {notebook.lastQuestion && (
          <p className="mb-1 truncate text-sm text-ink-2" title={notebook.lastQuestion}>
            {notebook.lastQuestion}
          </p>
        )}
        <p className="text-xs tabular-nums text-ink-3">
          {formattedDate} · {notebook.sourceCount} {notebook.sourceCount === 1 ? 'source' : 'sources'}
        </p>
      </div>
    </div>
  );
}

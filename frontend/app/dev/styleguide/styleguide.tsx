"use client";

import React, { useState } from 'react';
import { ArrowUp, Copy, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { CitationMarker } from '@/components/CitationMarker';
import { MarkdownContent } from '@/components/MarkdownContent';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyDropzone } from '@/components/ui/empty-dropzone';
import { Field } from '@/components/ui/field';
import { Highlight } from '@/components/ui/highlight';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { PageRef } from '@/components/ui/page-ref';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { SimpleTooltip } from '@/components/ui/tooltip';
import type { Citation } from '@/lib/api';
import { cn } from '@/lib/utils';

// ---------- sample data ----------

const CITATIONS: Citation[] = [
  { n: 1, document_id: 1, filename: 'Annual report 2024.pdf', page: 4, chunk_id: 11, quote: 'Revenue grew 12 percent' },
  { n: 2, document_id: 1, filename: 'Annual report 2024.pdf', page: 12, chunk_id: 12, quote: 'approved in March' },
  { n: 3, document_id: 2, filename: 'Board minutes.pdf', page: 2, chunk_id: 21, quote: 'two new hires' },
];

const ANSWER = `Revenue grew 12 percent year over year, driven mostly by the enterprise plan [1]. The board approved the new budget in March [2], with two new hires planned for the data team [3].

The report lists three risks:

- Vendor delays on the ingestion pipeline [1]
- Unclear ownership of the reporting stack [2]
- Hiring gaps in the second half [3]

| Quarter | Revenue | Change |
|---|---|---|
| Q1 | 4.1 M | +8% |
| Q2 | 4.6 M | +12% |

Markers inside code stay literal: \`items[1]\`.`;

const onCite = (citation: Citation) => console.log('cite', citation);

const COLOR_TOKENS: { name: string; cls: string; note?: string }[] = [
  { name: '--paper', cls: 'bg-paper', note: 'app background' },
  { name: '--surface', cls: 'bg-surface', note: 'panels, PDF page' },
  { name: '--surface-2', cls: 'bg-surface-2', note: 'hover, selected' },
  { name: '--ink', cls: 'bg-ink', note: 'text, primary' },
  { name: '--ink-2', cls: 'bg-ink-2', note: 'secondary text' },
  { name: '--ink-3', cls: 'bg-ink-3', note: 'meta (AA-adjusted)' },
  { name: '--rule', cls: 'bg-rule', note: 'hairlines' },
  { name: '--rule-strong', cls: 'bg-rule-strong', note: 'emphasis rules' },
  { name: '--rule-control', cls: 'bg-rule-control', note: 'control borders 3:1' },
  { name: '--danger', cls: 'bg-danger', note: 'errors, destructive' },
];

// Evidence tokens are shown here only as documentation swatches.
const EVIDENCE_TOKENS = [
  { name: '--mark', style: { background: 'var(--mark)' }, note: 'highlight fill' },
  { name: '--mark-ink', style: { background: 'rgb(var(--mark-ink))' }, note: 'marker text' },
  { name: '--mark-strong', style: { background: 'rgb(var(--mark-strong))' }, note: 'marker underline' },
];

const TYPE_SCALE = [
  { cls: 'text-xs', spec: '12 / 16', sample: 'Meta, timestamps, page refs' },
  { cls: 'text-sm', spec: '13 / 18', sample: 'Labels, secondary UI' },
  { cls: 'text-base', spec: '14 / 20', sample: 'UI base: buttons, inputs, lists' },
  { cls: 'font-serif text-md', spec: '16 / 26 serif', sample: 'Reading: answers and summaries set in Newsreader.' },
  { cls: 'font-serif text-lg font-medium', spec: '20 / 28 serif', sample: 'Section heading' },
  { cls: 'font-serif text-xl font-medium', spec: '24 / 32 serif', sample: 'Document title' },
  { cls: 'font-serif text-2xl font-medium', spec: '32 / 38 serif', sample: 'Page title' },
  { cls: 'font-serif text-3xl', spec: '44 / 50 serif display', sample: 'Read with evidence' },
];

// ---------- layout helpers ----------

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 border-t border-rule pt-6">
      <h2 className="text-sm font-medium uppercase tracking-wide text-ink-2">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className="grid grid-cols-[88px_1fr] items-center gap-3">
      <span className="text-xs text-ink-3">{label}</span>
      <div className={cn('flex flex-wrap items-center gap-2', className)}>{children}</div>
    </div>
  );
}

/** Static stand-ins for :hover / :active / :focus-visible so every state is visible at once. */
const forced = {
  primary: { hover: 'bg-ink/85', active: 'bg-ink/75' },
  secondary: { hover: 'border-rule-control bg-surface-2', active: 'bg-rule' },
  ghost: { hover: 'bg-surface-2 text-ink', active: 'bg-rule text-ink' },
  danger: { hover: 'bg-danger/90', active: 'bg-danger/80' },
} as const;
const focusShown = 'ring-2 ring-ink ring-offset-2 ring-offset-paper';

// ---------- one full specimen (rendered once per theme) ----------

function Specimen({ theme }: { theme: 'light' | 'dark' }) {
  const [replay, setReplay] = useState(0);
  const [text, setText] = useState('A textarea grows with its content.\nUp to six lines, then it scrolls.');
  const [checked, setChecked] = useState(true);

  return (
    <div className="flex flex-col gap-8">
      <Section title="Colour">
        <div className="grid grid-cols-2 gap-2">
          {COLOR_TOKENS.map((t) => (
            <div key={t.name} className="flex items-center gap-2">
              <span className={cn('size-8 flex-none rounded-md border border-rule', t.cls)} />
              <span className="flex flex-col">
                <span className="font-mono text-xs text-ink">{t.name}</span>
                <span className="text-xs text-ink-3">{t.note}</span>
              </span>
            </div>
          ))}
        </div>
        <p className="text-xs text-ink-2">Evidence (reserved for highlights, citation markers and quoted passages)</p>
        <div className="grid grid-cols-2 gap-2">
          {EVIDENCE_TOKENS.map((t) => (
            <div key={t.name} className="flex items-center gap-2">
              <span className="size-8 flex-none rounded-md border border-rule" style={t.style} />
              <span className="flex flex-col">
                <span className="font-mono text-xs text-ink">{t.name}</span>
                <span className="text-xs text-ink-3">{t.note}</span>
              </span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Type">
        <div className="flex flex-col gap-3">
          {TYPE_SCALE.map((t) => (
            <div key={t.spec} className="grid grid-cols-[88px_1fr] items-baseline gap-3">
              <span className="font-mono text-xs tabular-nums text-ink-3">{t.spec}</span>
              <span className={cn('text-ink', t.cls)}>{t.sample}</span>
            </div>
          ))}
          <div className="grid grid-cols-[88px_1fr] items-baseline gap-3">
            <span className="font-mono text-xs text-ink-3">mono</span>
            <span className="font-mono text-sm tabular-nums text-ink-2">p. 12 · [3] · 2024-03-14</span>
          </div>
        </div>
      </Section>

      <Section title="Radius, rules, elevation">
        <div className="flex flex-wrap items-end gap-4">
          {[
            ['4px', 'rounded-sm', 'chips, markers'],
            ['6px', 'rounded-md', 'controls'],
            ['8px', 'rounded-lg', 'panels'],
          ].map(([size, cls, note]) => (
            <div key={size} className="flex flex-col items-center gap-1">
              <span className={cn('size-12 border border-rule-strong bg-surface', cls)} />
              <span className="font-mono text-xs text-ink-2">{size}</span>
              <span className="text-xs text-ink-3">{note}</span>
            </div>
          ))}
          <div className="flex flex-col items-center gap-1">
            <span className="size-12 rounded-md border border-rule bg-surface shadow-overlay" />
            <span className="font-mono text-xs text-ink-2">popover</span>
            <span className="text-xs text-ink-3">only shadow</span>
          </div>
        </div>
        <Separator />
        <Separator strong />
      </Section>

      <Section title="Button">
        {(['primary', 'secondary', 'ghost', 'danger'] as const).map((variant) => (
          <Row key={variant} label={variant}>
            <Button variant={variant}>Upload PDF</Button>
            <Button variant={variant} className={forced[variant].hover}>Hover</Button>
            <Button variant={variant} className={forced[variant].active}>Active</Button>
            <Button variant={variant} className={focusShown}>Focus</Button>
            <Button variant={variant} disabled>Disabled</Button>
          </Row>
        ))}
        <Row label="sizes">
          <Button size="sm">Small · 28px</Button>
          <Button size="md">Medium · 36px, 44px on touch</Button>
          <Button variant="secondary" size="sm">
            <Plus /> Add source
          </Button>
        </Row>
      </Section>

      <Section title="IconButton">
        <Row label="variants">
          <IconButton label="Search" kbd={['⌘', 'K']}>
            <Search />
          </IconButton>
          <IconButton label="Copy answer" variant="secondary">
            <Copy />
          </IconButton>
          <IconButton label="Delete" variant="danger">
            <Trash2 />
          </IconButton>
          <IconButton label="Send" variant="secondary" size="sm">
            <ArrowUp />
          </IconButton>
        </Row>
        <Row label="states">
          <IconButton label="Default">
            <Pencil />
          </IconButton>
          <IconButton label="Hover" className="bg-surface-2 text-ink">
            <Pencil />
          </IconButton>
          <IconButton label="Focus" className={focusShown}>
            <Pencil />
          </IconButton>
          <IconButton label="Disabled" disabled>
            <Pencil />
          </IconButton>
          <span className="text-xs text-ink-3">32px (28px small) at every pointer. Hover for the tooltip; the first one shows a shortcut.</span>
        </Row>
      </Section>

      <Section title="Fields">
        <p className="text-xs text-ink-3">Text inputs and md buttons are 36px with a mouse or trackpad and 44px on touch (pointer media query, not viewport width).</p>
        <Field label="Notebook title" hint="Shown on the dashboard.">
          <Input placeholder="Quarterly reviews" />
        </Field>
        <Field label="Focus">
          <Input defaultValue="Board minutes" className="border-ink ring-1 ring-ink" />
        </Field>
        <Field label="Email" error="Enter a valid email address.">
          <Input defaultValue="name@" />
        </Field>
        <Field label="Disabled">
          <Input disabled defaultValue="Read only" />
        </Field>
        <Field label="Question" hint="Autosizes from 2 to 6 lines.">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} maxRows={6} />
        </Field>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <Checkbox id={`cb-${theme}-1`} checked={checked} onCheckedChange={(v) => setChecked(v === true)} />
            <Label htmlFor={`cb-${theme}-1`}>Include in answers</Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id={`cb-${theme}-2`} />
            <Label htmlFor={`cb-${theme}-2`}>Unchecked</Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id={`cb-${theme}-3`} disabled />
            <Label htmlFor={`cb-${theme}-3`}>Disabled</Label>
          </div>
        </div>
      </Section>

      <Section title="Overlays">
        <p className="text-xs text-ink-3">Tooltips, menus, dialogs and toasts open in a portal and follow the page theme.</p>
        <Row label="tooltip">
          <SimpleTooltip content="Annual report 2024.pdf">
            <Button variant="secondary" size="sm">Hover or focus me</Button>
          </SimpleTooltip>
        </Row>
        <Row label="menu">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label="Notebook actions" variant="secondary">
                <MoreHorizontal />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>Notebook</DropdownMenuLabel>
              <DropdownMenuItem>
                <Pencil /> Rename <DropdownMenuShortcut>R</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem disabled>
                <Copy /> Duplicate
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem tone="danger">
                <Trash2 /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Row>
        <Row label="dialog">
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="secondary" size="sm">Delete notebook</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete “Quarterly reviews”?</DialogTitle>
                <DialogDescription>Its sources and chat history will be permanently removed.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="secondary">Cancel</Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button variant="danger">Delete notebook</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </Row>
        <Row label="toast">
          <Button variant="secondary" size="sm" onClick={() => toast('Notebook renamed')}>
            Show toast
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => toast.error("Couldn't process this PDF", { description: 'Try again or use another file.' })}
          >
            Show error
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => toast('Source removed', { action: { label: 'Undo', onClick: () => undefined } })}
          >
            With action
          </Button>
        </Row>
      </Section>

      <Section title="Skeleton, Kbd">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        <Row label="kbd">
          <span className="flex gap-0.5">
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </span>
          <Kbd>Enter</Kbd>
          <Kbd>Esc</Kbd>
        </Row>
      </Section>

      <Section title="Evidence">
        <Row label="marker">
          {CITATIONS.map((c) => (
            <CitationMarker key={c.n} n={c.n} citation={c} onCite={onCite} />
          ))}
          <span className="text-xs text-ink-3">Hover for file and page, click logs to the console.</span>
        </Row>
        <Row label="page ref">
          <PageRef page={4} />
          <PageRef page={128} />
        </Row>
        <Row label="highlight">
          <span className="font-serif text-md text-ink">
            The board <Highlight key={`a-${replay}`}>approved the new budget in March</Highlight>.
          </span>
        </Row>
        <div>
          <p className="font-serif text-md text-ink">
            Revenue grew 12 percent year over year, driven mostly by the enterprise plan
            <CitationMarker n={1} citation={CITATIONS[0]} onCite={onCite} />. According to the minutes,{' '}
            <Highlight key={`b-${replay}`}>the board approved the new budget in March, with two new hires planned for the data team</Highlight>
            <CitationMarker n={2} citation={CITATIONS[1]} onCite={onCite} />
            <CitationMarker n={3} citation={CITATIONS[2]} onCite={onCite} />.
          </p>
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => setReplay((r) => r + 1)}>
            Replay highlight
          </Button>
        </div>
      </Section>

      <Section title="Answer (MarkdownContent)">
        <div className="rounded-lg border border-rule bg-surface p-5">
          <MarkdownContent content={ANSWER} citations={CITATIONS} onCite={onCite} />
        </div>
      </Section>

      <Section title="EmptyDropzone">
        <EmptyDropzone onFiles={(files) => toast(`${files.length} file${files.length === 1 ? '' : 's'} selected`)} />
      </Section>
    </div>
  );
}

export function Styleguide() {
  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="flex h-14 items-center justify-between border-b border-rule px-6">
        <div className="flex items-baseline gap-3">
          <span className="font-serif text-lg font-medium">Briefly</span>
          <span className="text-sm text-ink-2">Design system</span>
        </div>
        <ThemeToggle />
      </header>
      <div className="grid grid-cols-1 xl:grid-cols-2">
        {(['light', 'dark'] as const).map((theme) => (
          <div
            key={theme}
            className={cn(theme, 'bg-paper px-6 py-8 text-ink xl:px-10', theme === 'light' && 'xl:border-r xl:border-rule')}
          >
            <p className="mb-6 font-mono text-xs uppercase tracking-wide text-ink-3">{theme}</p>
            <Specimen theme={theme} />
          </div>
        ))}
      </div>
    </div>
  );
}

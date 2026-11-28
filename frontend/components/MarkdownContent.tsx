"use client";

import { useMemo } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CitationMarker } from "@/components/CitationMarker";
import type { Citation } from "@/lib/api";
import { normalizeAssistantMarkdown } from "@/lib/markdown";

/** Answers read like a document: Newsreader 16/26, ink on paper, reading width. */
const answerClass = "max-w-reading font-serif text-md text-ink [&>*:first-child]:mt-0 [&>*:last-child]:mb-0";

// Minimal hast shapes (avoids depending on @types/hast).
interface HastText {
  type: "text";
  value: string;
}
interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}
type HastNode = HastText | HastElement | { type: string; children?: HastNode[] };

const MARKER_RE = /\[(\d+)\]/g;
const SKIP_TAGS = new Set(["code", "pre"]);

/**
 * Rehype plugin: replace [n] in text with <sup data-citation="n">, but only for
 * numbers that have a citation, and never inside code or pre.
 */
function rehypeCitations({ known }: { known: Set<number> }) {
  const split = (text: string): HastNode[] => {
    const out: HastNode[] = [];
    let last = 0;
    for (const match of text.matchAll(MARKER_RE)) {
      const n = Number(match[1]);
      if (!known.has(n)) continue;
      const start = match.index ?? 0;
      if (start > last) out.push({ type: "text", value: text.slice(last, start) });
      out.push({
        type: "element",
        tagName: "sup",
        properties: { dataCitation: String(n) },
        children: [{ type: "text", value: match[0] }],
      });
      last = start + match[0].length;
    }
    if (last === 0) return [{ type: "text", value: text }];
    if (last < text.length) out.push({ type: "text", value: text.slice(last) });
    return out;
  };

  const walk = (node: HastNode): void => {
    if (!("children" in node) || !node.children) return;
    if (node.type === "element" && SKIP_TAGS.has((node as HastElement).tagName)) return;
    const next: HastNode[] = [];
    for (const child of node.children) {
      if (child.type === "text") next.push(...split((child as HastText).value));
      else {
        walk(child);
        next.push(child);
      }
    }
    node.children = next;
  };

  return (tree: HastNode) => walk(tree);
}

interface MarkdownContentProps {
  content: string;
  /** Citations for this answer; [n] markers with a matching citation become buttons. */
  citations?: Citation[] | null;
  onCite?: (citation: Citation) => void;
  /** Number of the citation currently highlighted in the document (pressed marker). */
  activeN?: number | null;
}

export function MarkdownContent({ content, citations, onCite, activeN = null }: MarkdownContentProps) {
  const byNumber = useMemo(() => new Map((citations ?? []).map((c) => [c.n, c])), [citations]);

  const rehypePlugins = useMemo<Options["rehypePlugins"]>(
    () => (byNumber.size ? [[rehypeCitations, { known: new Set(byNumber.keys()) }]] : []),
    [byNumber],
  );

  const components = useMemo<Options["components"]>(
    () => ({
      p: ({ children }) => <p className="my-3">{children}</p>,
      h1: ({ children }) => <h2 className="mb-2 mt-6 font-serif text-lg font-medium text-ink">{children}</h2>,
      h2: ({ children }) => <h2 className="mb-2 mt-6 font-serif text-lg font-medium text-ink">{children}</h2>,
      h3: ({ children }) => <h3 className="mb-1 mt-5 font-serif text-md font-medium text-ink">{children}</h3>,
      h4: ({ children }) => <h4 className="mb-1 mt-4 font-serif text-md font-medium text-ink-2">{children}</h4>,
      ul: ({ children }) => <ul className="my-3 list-disc space-y-1.5 pl-5 marker:text-ink-3">{children}</ul>,
      ol: ({ children }) => <ol className="my-3 list-decimal space-y-1.5 pl-5 marker:font-sans marker:text-sm marker:text-ink-3">{children}</ol>,
      li: ({ children }) => <li className="pl-1">{children}</li>,
      strong: ({ children }) => <strong className="font-medium text-ink">{children}</strong>,
      em: ({ children }) => <em className="italic">{children}</em>,
      a: ({ children, href }) => (
        <a href={href} className="text-ink underline decoration-rule-control underline-offset-2 hover:decoration-ink">
          {children}
        </a>
      ),
      blockquote: ({ children }) => (
        <blockquote className="my-3 border-l border-rule-strong pl-4 text-ink-2">{children}</blockquote>
      ),
      hr: () => <hr className="my-5 border-rule" />,
      code: ({ children }) => (
        <code className="rounded-sm bg-surface-2 px-1 py-0.5 font-mono text-[0.85em] text-ink">{children}</code>
      ),
      pre: ({ children }) => (
        <pre className="my-3 overflow-x-auto rounded-md border border-rule bg-surface-2 p-3 font-mono text-sm leading-5 [&_code]:bg-transparent [&_code]:p-0">
          {children}
        </pre>
      ),
      // Hairline rules only: no zebra stripes, no colour.
      table: ({ children }) => (
        <div className="my-4 overflow-x-auto">
          <table className="w-full border-collapse text-left font-sans text-sm tabular-nums">{children}</table>
        </div>
      ),
      thead: ({ children }) => <thead className="border-b border-rule-strong">{children}</thead>,
      th: ({ children }) => <th className="px-3 py-2 font-medium text-ink first:pl-0">{children}</th>,
      td: ({ children }) => <td className="border-b border-rule px-3 py-2 align-top text-ink-2 first:pl-0">{children}</td>,
      sup: ({ node: _node, children, ...props }) => {
        const marker = (props as Record<string, unknown>)["data-citation"];
        const citation = marker != null ? byNumber.get(Number(marker)) : undefined;
        if (!citation) return <sup {...props}>{children}</sup>;
        return <CitationMarker n={citation.n} citation={citation} onCite={onCite} active={citation.n === activeN} />;
      },
    }),
    [byNumber, onCite, activeN],
  );

  return (
    <ReactMarkdown className={answerClass} remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>
      {normalizeAssistantMarkdown(content)}
    </ReactMarkdown>
  );
}

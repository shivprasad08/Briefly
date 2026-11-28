"use client";

import { useMemo } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CitationMarker } from "@/components/CitationMarker";
import type { Citation } from "@/lib/api";
import { normalizeAssistantMarkdown } from "@/lib/markdown";

const proseClass =
  "prose prose-invert prose-sm max-w-none prose-headings:text-white/90 prose-headings:font-semibold prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-p:leading-relaxed prose-li:my-0.5 prose-ul:my-2 prose-ol:my-2 prose-strong:text-white";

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
}

export function MarkdownContent({ content, citations, onCite }: MarkdownContentProps) {
  const byNumber = useMemo(() => new Map((citations ?? []).map((c) => [c.n, c])), [citations]);

  const rehypePlugins = useMemo<Options["rehypePlugins"]>(
    () => (byNumber.size ? [[rehypeCitations, { known: new Set(byNumber.keys()) }]] : []),
    [byNumber],
  );

  const components = useMemo<Options["components"]>(
    () => ({
      table: ({ children }) => (
        <div className="my-3 overflow-x-auto rounded-lg border border-white/10">
          <table className="w-full min-w-[20rem] border-collapse text-left text-xs">{children}</table>
        </div>
      ),
      thead: ({ children }) => <thead className="bg-white/10">{children}</thead>,
      th: ({ children }) => (
        <th className="border-b border-white/10 px-3 py-2 font-semibold text-white/90">{children}</th>
      ),
      td: ({ children }) => (
        <td className="border-b border-white/5 px-3 py-2 align-top text-neutral-300">{children}</td>
      ),
      ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 marker:text-blue-400">{children}</ul>,
      ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 marker:text-blue-400">{children}</ol>,
      li: ({ children }) => <li className="leading-relaxed text-neutral-200">{children}</li>,
      p: ({ children }) => <p className="my-2 leading-relaxed text-neutral-200">{children}</p>,
      h1: ({ children }) => <h2 className="text-base font-semibold text-white">{children}</h2>,
      h2: ({ children }) => <h2 className="text-base font-semibold text-white">{children}</h2>,
      h3: ({ children }) => <h3 className="text-sm font-semibold text-white/90">{children}</h3>,
      sup: ({ node: _node, children, ...props }) => {
        const marker = (props as Record<string, unknown>)["data-citation"];
        const citation = marker != null ? byNumber.get(Number(marker)) : undefined;
        if (!citation) return <sup {...props}>{children}</sup>;
        return <CitationMarker n={citation.n} citation={citation} onCite={onCite} />;
      },
    }),
    [byNumber, onCite],
  );

  return (
    <ReactMarkdown className={proseClass} remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>
      {normalizeAssistantMarkdown(content)}
    </ReactMarkdown>
  );
}

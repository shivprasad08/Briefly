/** Split jammed markdown table rows like `| a | b | |---|---| | c | d |` into real lines. */
export function splitJammedMarkdownTables(markdown: string): string {
  if (!markdown) return markdown;

  let text = markdown.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/\r\n/g, "\n");
  // End of a row glued to a separator: `| col | |---|`
  text = text.replace(/\|\s*\|\s*(-{2,})/g, "|\n|$1");
  // Separator glued to the next row: `|---| | Title |`
  text = text.replace(/(-{2,}\s*\|)\s*(?=\|)/g, "$1\n");
  return text;
}

function tableCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || trimmed.indexOf("|", 1) === -1) return [];
  return trimmed
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, "")));
}

function bulletsFromCell(body: string): string[] {
  const pieces = body
    .split(/\s*(?:•|[\u2022]|\n|;)\s*/)
    .map((part) => part.replace(/^[-*]\s+/, "").trim())
    .filter(Boolean);

  if (pieces.length > 1) return pieces;

  const sentences = body.split(/(?<=\.)\s+(?=[A-Z])/).map((part) => part.trim()).filter(Boolean);
  if (sentences.length > 2) return sentences;
  return body.trim() ? [body.trim()] : [];
}

/**
 * Convert "Section | Content" overview tables into headings and bullets.
 * Those tables are what the model emits for "what's in the paper", and they
 * scan poorly even when the markdown is valid.
 */
export function expandSectionContentTables(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const header = tableCells(lines[i]);
    const separator = i + 1 < lines.length ? tableCells(lines[i + 1]) : [];
    const isSectionTable =
      header.length >= 2 &&
      isSeparatorRow(separator) &&
      /^(section|topic|item|heading)$/i.test(header[0]);

    if (!isSectionTable) {
      out.push(lines[i]);
      i += 1;
      continue;
    }

    i += 2;
    while (i < lines.length) {
      const row = tableCells(lines[i]);
      if (row.length < 2 || isSeparatorRow(row)) break;
      const title = row[0].replace(/\*+/g, "").trim();
      const body = row.slice(1).join(" ").trim();
      if (title) out.push(`### ${title}`);
      for (const bullet of bulletsFromCell(body)) {
        out.push(`- ${bullet}`);
      }
      out.push("");
      i += 1;
    }
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function normalizeAssistantMarkdown(markdown: string): string {
  return expandSectionContentTables(splitJammedMarkdownTables(markdown));
}

export const DOCUMENT_ANSWER_FORMAT = `Format every answer in GitHub-flavored Markdown. Do not write paragraphs.

Required layout:
- Start with a short ## heading that names the answer
- Use ### subheadings for each topic (Title, Authors, Methods, Results, …)
- Under every heading, use bullet lists (- ) or numbered lists (1. )
- Keep each bullet to one or two short lines

Tables:
- Use a table ONLY for compact numeric comparisons (model vs accuracy, dataset sizes)
- Never summarize a whole paper as a two-column Section/Content table
- Every table row MUST be on its own line, including a header and a separator:
| Model | Accuracy |
| --- | --- |
| QMViT | 95.5% |

If the documents do not contain the answer, say so in one sentence.`;

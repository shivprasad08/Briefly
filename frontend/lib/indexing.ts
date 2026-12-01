import type { DocumentResponse } from "./api";

/**
 * Long uploads: the API answers 202 and keeps indexing in the background. The
 * document is listed with status "indexing" until it is "ready"; if indexing
 * fails, the API removes it. waitForIndexing polls the documents list until then.
 */
export const INDEXING_POLL_MS = 3000;
export const INDEXING_GIVE_UP_MS = 10 * 60 * 1000;

export const INDEXING_FAILED_MESSAGE = "Couldn't process this PDF. Please try again or use another file.";
export const INDEXING_SLOW_MESSAGE = "Still indexing. Reload the page to check again.";

export const isIndexing = (document: Pick<DocumentResponse, "status">) => document.status === "indexing";

interface WaitOptions {
  signal?: AbortSignal;
  pollMs?: number;
  giveUpMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

/** Resolves when the document is ready; rejects if it disappears (failed) or takes too long. */
export async function waitForIndexing(
  listDocuments: () => Promise<DocumentResponse[]>,
  documentId: number,
  { signal, pollMs = INDEXING_POLL_MS, giveUpMs = INDEXING_GIVE_UP_MS, sleep = defaultSleep, now = Date.now }: WaitOptions = {},
): Promise<DocumentResponse> {
  const started = now();
  for (;;) {
    await sleep(pollMs, signal);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    let documents: DocumentResponse[];
    try {
      documents = await listDocuments();
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
      // A failed poll (network blip, server restarting) is not a failed upload: keep waiting.
      if (now() - started < giveUpMs) continue;
      throw new Error(INDEXING_SLOW_MESSAGE);
    }
    const document = documents.find((d) => d.id === documentId);
    if (!document) throw new Error(INDEXING_FAILED_MESSAGE);
    if (!isIndexing(document)) return document;
    if (now() - started >= giveUpMs) throw new Error(INDEXING_SLOW_MESSAGE);
  }
}

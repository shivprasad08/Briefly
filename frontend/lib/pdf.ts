"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { fetchDocumentFile } from "./api";

type PdfjsModule = typeof import("pdfjs-dist");

let pdfjsPromise: Promise<PdfjsModule> | null = null;

/** Load pdf.js once, on the client, with the worker served from /public. */
export function loadPdfjs(): Promise<PdfjsModule> {
  pdfjsPromise ??= import("pdfjs-dist").then((lib) => {
    // public/pdf.worker.min.mjs is the worker build of the installed pdfjs-dist version.
    lib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
    return lib;
  });
  return pdfjsPromise;
}

// One parsed document per (session, document), kept in memory for this tab.
const documents = new Map<string, Promise<PDFDocumentProxy>>();
const tasks = new Map<string, { destroy: () => Promise<void> }>();
const keyOf = (sessionId: number, documentId: number) => `${sessionId}:${documentId}`;

/** Fetch (with the Authorization header) and parse a document's PDF. Cached per document. */
export function loadPdfDocument(sessionId: number, documentId: number): Promise<PDFDocumentProxy> {
  const key = keyOf(sessionId, documentId);
  let pending = documents.get(key);
  if (!pending) {
    pending = (async () => {
      const [lib, bytes] = await Promise.all([loadPdfjs(), fetchDocumentFile(sessionId, documentId)]);
      const task = lib.getDocument({ data: new Uint8Array(bytes) });
      tasks.set(key, task);
      return task.promise;
    })();
    documents.set(key, pending);
    // A failed load must not stay cached, so Retry fetches again.
    pending.catch(() => documents.delete(key));
  }
  return pending;
}

/** Drop a cached document (after delete, or before a retry). */
export function forgetPdfDocument(sessionId: number, documentId: number): void {
  const key = keyOf(sessionId, documentId);
  const pending = documents.get(key);
  documents.delete(key);
  const task = tasks.get(key);
  tasks.delete(key);
  pending?.catch(() => undefined).finally(() => task?.destroy().catch(() => undefined));
}

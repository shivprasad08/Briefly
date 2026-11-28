/**
 * Hands dropped files from the library to the notebook it just created. Lives in
 * memory only: client-side navigation keeps it; a full reload drops it (the
 * notebook then opens empty and the person can add the PDF again).
 */
const pending = new Map<number, File[]>();

export function stashUploads(sessionId: number, files: File[]): void {
  if (files.length) pending.set(sessionId, files);
}

/** Returns the files once and forgets them. */
export function takeUploads(sessionId: number): File[] {
  const files = pending.get(sessionId) ?? [];
  pending.delete(sessionId);
  return files;
}

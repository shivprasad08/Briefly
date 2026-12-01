import { describe, expect, it, vi } from "vitest";
import type { DocumentResponse } from "./api";
import { INDEXING_FAILED_MESSAGE, INDEXING_SLOW_MESSAGE, waitForIndexing } from "./indexing";

const doc = (id: number, status: string): DocumentResponse => ({
  id,
  filename: `${id}.pdf`,
  page_count: status === "ready" ? 13 : null,
  upload_timestamp: "2026-12-01T10:00:00",
  status,
});

const instant = () => Promise.resolve();

describe("waitForIndexing", () => {
  it("polls until the document is ready", async () => {
    const responses = [[doc(1, "indexing")], [doc(1, "indexing"), doc(2, "ready")], [doc(1, "ready")]];
    const list = vi.fn(async () => responses.shift()!);

    const ready = await waitForIndexing(list, 1, { sleep: instant });

    expect(ready.page_count).toBe(13);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("treats a document that disappeared as a failed upload", async () => {
    const list = vi.fn(async () => [doc(2, "ready")]);
    await expect(waitForIndexing(list, 1, { sleep: instant })).rejects.toThrow(INDEXING_FAILED_MESSAGE);
  });

  it("keeps waiting through a failed poll, then gives up after the limit", async () => {
    let clock = 0;
    const list = vi.fn(async () => {
      clock += 1000;
      if (list.mock.calls.length === 1) throw new Error("network");
      return [doc(1, "indexing")];
    });

    await expect(
      waitForIndexing(list, 1, { sleep: instant, now: () => clock, giveUpMs: 3000 }),
    ).rejects.toThrow(INDEXING_SLOW_MESSAGE);
    expect(list.mock.calls.length).toBeGreaterThan(1);
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const list = vi.fn(async () => [doc(1, "indexing")]);
    await expect(waitForIndexing(list, 1, { sleep: instant, signal: controller.signal })).rejects.toThrow("Aborted");
    expect(list).not.toHaveBeenCalled();
  });
});

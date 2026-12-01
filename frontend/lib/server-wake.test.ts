import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAKE_FOR_MS, SLOW_MS, createWakeTracker } from "./server-wake";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("server wake tracker", () => {
  let clock = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
  });
  afterEach(() => vi.useRealTimers());

  const advance = async (ms: number) => {
    clock += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };

  it("flags a first request that is still pending after 4 s, and clears when it answers", async () => {
    const tracker = createWakeTracker(() => clock);
    const changes = vi.fn();
    tracker.subscribe(changes);
    const request = deferred<string>();
    const tracked = tracker.track(request.promise);

    await advance(SLOW_MS - 1);
    expect(tracker.isWaking()).toBe(false);
    await advance(1);
    expect(tracker.isWaking()).toBe(true);

    request.resolve("ok");
    await expect(tracked).resolves.toBe("ok");
    expect(tracker.isWaking()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("never flags a quick first request", async () => {
    const tracker = createWakeTracker(() => clock);
    const request = deferred<string>();
    const tracked = tracker.track(request.promise);
    await advance(300);
    request.resolve("ok");
    await tracked;
    await advance(SLOW_MS);
    expect(tracker.isWaking()).toBe(false);
  });

  it("does not flag slow requests (uploads, answers) while the server is known to be awake", async () => {
    const tracker = createWakeTracker(() => clock);
    await tracker.track(Promise.resolve("warm"));
    const upload = deferred<string>();
    const tracked = tracker.track(upload.promise);
    await advance(20_000);
    expect(tracker.isWaking()).toBe(false);
    upload.resolve("done");
    await tracked;
  });

  it("flags again after the server has been idle long enough to sleep", async () => {
    const tracker = createWakeTracker(() => clock);
    await tracker.track(Promise.resolve("warm"));
    await advance(AWAKE_FOR_MS + 1);
    const request = deferred<string>();
    const tracked = tracker.track(request.promise);
    await advance(SLOW_MS);
    expect(tracker.isWaking()).toBe(true);
    request.resolve("ok");
    await tracked;
    expect(tracker.isWaking()).toBe(false);
  });

  it("an HTTP error still proves the server is awake; a network error does not", async () => {
    const tracker = createWakeTracker(() => clock);
    await expect(tracker.track(Promise.reject(new TypeError("Failed to fetch")))).rejects.toThrow();
    const stillCold = deferred<string>();
    const first = tracker.track(stillCold.promise);
    await advance(SLOW_MS);
    expect(tracker.isWaking()).toBe(true);
    stillCold.reject(Object.assign(new Error("Server error"), { status: 500 }));
    await expect(first).rejects.toThrow();
    expect(tracker.isWaking()).toBe(false);

    const next = deferred<string>();
    const second = tracker.track(next.promise);
    await advance(SLOW_MS * 3);
    expect(tracker.isWaking()).toBe(false);
    next.resolve("ok");
    await second;
  });
});

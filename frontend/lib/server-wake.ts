/**
 * Cold-start detection for a backend that sleeps when idle (Render free: after
 * 15 minutes). A request counts as "waking the server" when it is still pending
 * after SLOW_MS and the server hasn't answered anything for AWAKE_FOR_MS (or not
 * yet in this tab). Uploads and long answers on an awake server never trigger it.
 *
 * Plain store (no React) so it can be tested; components read it through
 * useServerWaking() in components/server-wake-note.tsx.
 */
export const SLOW_MS = 4000;
/** A little under the host's 15-minute idle timeout. */
export const AWAKE_FOR_MS = 14 * 60 * 1000;

type Listener = () => void;

export interface WakeTracker {
  track<T>(request: Promise<T>): Promise<T>;
  isWaking(): boolean;
  subscribe(listener: Listener): () => void;
}

export function createWakeTracker(now: () => number = Date.now): WakeTracker {
  let lastAnswerAt: number | null = null;
  let slowCold = 0;
  const listeners = new Set<Listener>();

  const emit = () => listeners.forEach((l) => l());
  const likelyAsleep = () => lastAnswerAt === null || now() - lastAnswerAt > AWAKE_FOR_MS;

  return {
    track(request) {
      if (!likelyAsleep()) {
        return request.then(
          (value) => {
            lastAnswerAt = now();
            return value;
          },
          (error) => {
            if (!isNetworkError(error)) lastAnswerAt = now();
            throw error;
          },
        );
      }
      let counted = false;
      const timer = setTimeout(() => {
        counted = true;
        slowCold += 1;
        if (slowCold === 1) emit();
      }, SLOW_MS);
      const settle = (answered: boolean) => {
        clearTimeout(timer);
        if (answered) lastAnswerAt = now();
        if (counted) {
          slowCold -= 1;
          if (slowCold === 0) emit();
        }
      };
      return request.then(
        (value) => {
          settle(true);
          return value;
        },
        (error) => {
          settle(!isNetworkError(error));
          throw error;
        },
      );
    },
    isWaking: () => slowCold > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** fetch() rejected before any HTTP response (offline, DNS, CORS, reset, aborted). */
function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if ((error as { name?: unknown } | null)?.name === "AbortError") return true;
  const status = (error as { status?: unknown } | null)?.status;
  return status === 0;
}

/** The app-wide tracker: every API call goes through it. */
export const serverWake = createWakeTracker();

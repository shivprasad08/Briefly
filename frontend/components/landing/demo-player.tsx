"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";
import { MarkdownContent } from "@/components/MarkdownContent";
import { Button } from "@/components/ui/button";
import type { Citation } from "@/lib/api";
import { DEMO_CITATIONS, DEMO_PAGES, DEMO_TOKENS, markerToken, streamedText } from "./demo-content";
import { DemoFooter, DemoLayout, DemoQuestion, DemoTranscript } from "./demo-layout";

/*
 * The landing demo, interactive. Plays once when 40% of it is in view: the
 * question appears, the answer streams word by word, and as each [n] arrives the
 * viewer turns to its page and the passage sweeps. Then it holds. Selecting a
 * marker shows its passage again; Replay starts over. Under reduced motion it
 * starts (and stays) finished. Loaded on demand by LazyDemo, so it never renders
 * on the server and may read window during the first render.
 */

const WORD_MS = 55;
const QUESTION_LEAD_MS = 500;
/** Wait for the page to turn (--dur-2) before sweeping, and let the sweep read. */
const PAGE_TURN_MS = 180;
const MARK_PAUSE_MS = 520;

type Phase = "idle" | "streaming" | "done";

interface State {
  phase: Phase;
  /** Answer words shown. */
  count: number;
  page: number;
  marked: Record<number, boolean>;
  sweep: Record<number, number>;
  activeN: number | null;
}

const pageOf = (n: number) => DEMO_PAGES[n - 1].page;
const firstPage = DEMO_PAGES[0].page;
const zeroSweep = () => Object.fromEntries(DEMO_PAGES.map((p) => [p.page, 0]));

const idle = (): State => ({ phase: "idle", count: 0, page: firstPage, marked: {}, sweep: zeroSweep(), activeN: null });

const finished = (): State => ({
  phase: "done",
  count: DEMO_TOKENS.length,
  page: pageOf(DEMO_CITATIONS.length),
  marked: Object.fromEntries(DEMO_PAGES.map((p) => [p.page, true])),
  sweep: zeroSweep(),
  activeN: DEMO_CITATIONS.length,
});

type Timers = React.MutableRefObject<number[]>;
const clearTimers = (timers: Timers) => {
  timers.current.forEach((t) => window.clearTimeout(t));
  timers.current = [];
};
const schedule = (timers: Timers, ms: number, fn: () => void) => {
  timers.current.push(window.setTimeout(fn, ms));
};

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function DemoPlayer() {
  const [reduced] = React.useState(prefersReducedMotion);
  const [state, setState] = React.useState<State>(() => (reduced ? finished() : idle()));
  const [asked, setAsked] = React.useState(reduced);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const liveRef = React.useRef<HTMLDivElement>(null);
  const timers = React.useRef<number[]>([]);

  const play = React.useCallback(() => {
    clearTimers(timers);
    const at = (ms: number, fn: () => void) => schedule(timers, ms, fn);
    setState(idle());
    setAsked(true);

    const markers = new Map(DEMO_CITATIONS.map((c) => [markerToken(c.n), c.n]));
    let t = QUESTION_LEAD_MS;
    at(t, () => setState((s) => ({ ...s, phase: "streaming" })));
    DEMO_TOKENS.forEach((_, i) => {
      t += WORD_MS;
      const n = markers.get(i);
      const count = i + 1;
      const last = count === DEMO_TOKENS.length;
      at(t, () =>
        setState((s) => ({
          ...s,
          count,
          phase: last ? "done" : s.phase,
          ...(n ? { page: pageOf(n), activeN: n } : {}),
        })),
      );
      if (n) {
        const page = pageOf(n);
        at(t + PAGE_TURN_MS, () =>
          setState((s) => ({
            ...s,
            marked: { ...s.marked, [page]: true },
            sweep: { ...s.sweep, [page]: s.sweep[page] + 1 },
          })),
        );
        t += MARK_PAUSE_MS;
      }
    });
  }, []);

  // Start once, when 40% of the demo is in view.
  React.useEffect(() => {
    const el = rootRef.current;
    if (reduced || !el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          play();
        }
      },
      { threshold: 0.4 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [reduced, play]);

  // Stop the timeline on unmount.
  React.useEffect(() => () => clearTimers(timers), []);

  // While the answer streams it is hidden from assistive tech and unreachable by
  // keyboard (DemoTranscript carries the text); once final it reads normally.
  const final = state.phase === "done";
  React.useEffect(() => {
    liveRef.current?.toggleAttribute("inert", !final);
  }, [final]);

  const cite = (c: Citation) => {
    if (!c.page) return;
    const page = c.page;
    setState((s) => ({
      ...s,
      page,
      activeN: c.n,
      marked: { ...s.marked, [page]: true },
      sweep: { ...s.sweep, [page]: s.sweep[page] + 1 },
    }));
  };

  return (
    <div ref={rootRef}>
      <DemoLayout
        view={{ page: state.page, marked: state.marked, sweep: state.sweep }}
        question={
          <DemoQuestion
            className={asked ? "animate-fade-in" : "invisible"}
            aria-hidden={final ? undefined : true}
          />
        }
        answer={
          <>
            {!final && <DemoTranscript />}
            <div ref={liveRef} aria-hidden={final ? undefined : true}>
              {state.count > 0 && (
                <MarkdownContent
                  content={streamedText(state.count)}
                  citations={DEMO_CITATIONS}
                  onCite={cite}
                  activeN={state.activeN}
                />
              )}
            </div>
          </>
        }
        footer={
          <DemoFooter
            replay={
              <Button variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={play}>
                <RotateCcw /> Replay
              </Button>
            }
          />
        }
      />
    </div>
  );
}

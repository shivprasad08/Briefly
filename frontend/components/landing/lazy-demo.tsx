"use client";

import * as React from "react";

type Player = React.ComponentType;

/**
 * Shows the server-rendered poster (children) and loads the interactive player
 * after the page has loaded, once the demo is near the viewport, so its code
 * (including the markdown renderer) stays off the critical path. Before that the
 * poster looks exactly like the player's first frame.
 */
export function LazyDemo({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [Player, setPlayer] = React.useState<Player | null>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const load = () =>
      import("./demo-player")
        .then((m) => {
          if (!cancelled) setPlayer(() => m.DemoPlayer);
        })
        .catch(() => {
          // Stay on the poster, switched to its finished state (it reads as a complete example).
          document.documentElement.classList.remove("js");
        });

    let observer: IntersectionObserver | null = null;
    const watch = () => {
      if (cancelled) return;
      if (!("IntersectionObserver" in window)) {
        load();
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer?.disconnect();
            load();
          }
        },
        { rootMargin: "400px 0px" },
      );
      observer.observe(el);
    };

    // Start watching only once the page has loaded and the main thread is idle,
    // so the player's code never competes with the first paint.
    let cancelIdle: (() => void) | undefined;
    const whenIdle = () => {
      if (typeof window.requestIdleCallback === "function") {
        const id = window.requestIdleCallback(watch, { timeout: 2000 });
        cancelIdle = () => window.cancelIdleCallback(id);
      } else {
        const id = globalThis.setTimeout(watch, 200);
        cancelIdle = () => globalThis.clearTimeout(id);
      }
    };
    if (document.readyState === "complete") whenIdle();
    else window.addEventListener("load", whenIdle, { once: true });

    return () => {
      cancelled = true;
      window.removeEventListener("load", whenIdle);
      cancelIdle?.();
      observer?.disconnect();
    };
  }, []);

  return <div ref={ref}>{Player ? <Player /> : children}</div>;
}

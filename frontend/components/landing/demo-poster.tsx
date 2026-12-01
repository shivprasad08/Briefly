import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DEMO_PAGES } from "./demo-content";
import { DemoFooter, DemoLayout, DemoQuestion, DemoTranscript, StaticAnswer, type DemoView } from "./demo-layout";

const [first, last] = [DEMO_PAGES[0].page, DEMO_PAGES[DEMO_PAGES.length - 1].page];

const FINAL: DemoView = { page: last, marked: { [first]: true, [last]: true } };
const IDLE: DemoView = { page: first, marked: {} };

/**
 * The demo before its script loads (server-rendered, no client JS). Two copies,
 * one shown by CSS:
 * - script will run and motion is allowed: the start of the demo (page 4, no
 *   answer yet), which the player then takes over without a visible change;
 * - no script, or reduced motion: the finished state, readable as is.
 */
export function DemoPoster() {
  const replay = (
    <Button variant="ghost" size="sm" className="pointer-coarse:h-11" disabled>
      <RotateCcw /> Replay
    </Button>
  );

  return (
    <>
      <div className="hidden motion-safe:[.js_&]:block">
        <DemoLayout
          view={IDLE}
          question={<DemoQuestion className="invisible" />}
          answer={<DemoTranscript />}
          footer={<DemoFooter replay={replay} />}
        />
      </div>
      <div className="motion-safe:[.js_&]:hidden">
        <DemoLayout
          view={FINAL}
          question={<DemoQuestion />}
          answer={<StaticAnswer activeN={2} />}
          footer={<DemoFooter replay={replay} />}
        />
      </div>
    </>
  );
}

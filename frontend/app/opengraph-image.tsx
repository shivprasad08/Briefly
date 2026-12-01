import { ImageResponse } from "next/og";
import { SITE_HEADLINE, SITE_NAME, SITE_TITLE } from "@/lib/site";
import { og, ogFonts } from "./_og/fonts";

export const alt = SITE_TITLE;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * Share image (1200×630), rendered at build time: paper, the headline in
 * Newsreader, and one cited passage in highlighter yellow (evidence, as in the app).
 */
export default async function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: og.paper,
          color: og.ink,
          padding: "72px 88px",
          fontFamily: "Geist",
        }}
      >
        <div style={{ display: "flex", fontFamily: "Newsreader", fontSize: 34, fontWeight: 500 }}>{SITE_NAME}</div>

        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontFamily: "Newsreader", fontSize: 92, fontWeight: 500, lineHeight: 1.08, letterSpacing: -1 }}>
            {SITE_HEADLINE}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 32,
              marginTop: 48,
              paddingTop: 32,
              borderTop: `2px solid ${og.rule}`,
            }}
          >
            <div style={{ display: "flex", flex: 1, fontFamily: "Newsreader Text", fontSize: 34, lineHeight: 1.45, color: og.ink }}>
              <span style={{ background: og.mark, padding: "0 4px", borderRadius: 3 }}>
                Weekday boardings before 9 a.m. fell 12 percent.
              </span>
            </div>
            <div style={{ display: "flex", fontFamily: "Geist Mono", fontSize: 24, color: og.ink2, paddingTop: 10 }}>p. 4</div>
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: await ogFonts() },
  );
}

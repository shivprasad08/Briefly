import { ImageResponse } from "next/og";
import { og, ogFonts } from "./_og/fonts";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

/** Favicon: a serif "B" in ink on paper, rendered at build time. */
export default async function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: og.paper,
          border: `1px solid ${og.rule}`,
          borderRadius: 6,
          color: og.ink,
          fontFamily: "Newsreader",
          fontWeight: 500,
          fontSize: 26,
          lineHeight: 1,
          paddingTop: 2,
        }}
      >
        B
      </div>
    ),
    { ...size, fonts: await ogFonts() },
  );
}

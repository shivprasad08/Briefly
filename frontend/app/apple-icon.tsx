import { ImageResponse } from "next/og";
import { og, ogFonts } from "./_og/fonts";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** Home-screen icon: the favicon's serif "B", full bleed (iOS rounds the corners). */
export default async function AppleIcon() {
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
          color: og.ink,
          fontFamily: "Newsreader",
          fontWeight: 500,
          fontSize: 132,
          lineHeight: 1,
          paddingTop: 10,
        }}
      >
        B
      </div>
    ),
    { ...size, fonts: await ogFonts() },
  );
}

import "./windows-fix";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Fonts for next/og (it needs TTF/OTF, not woff2). Newsreader is a Latin subset
 * vendored from Google Fonts (OFL), so the images render offline at build time;
 * Geist comes from the geist package.
 */
const read = (...parts: string[]) => readFile(join(process.cwd(), ...parts));

export async function ogFonts() {
  const [display, text, sans, mono] = await Promise.all([
    read("app", "_og", "Newsreader-Display-Medium.ttf"),
    read("app", "_og", "Newsreader-Text-Regular.ttf"),
    read("node_modules", "geist", "dist", "fonts", "geist-sans", "Geist-Regular.ttf"),
    read("node_modules", "geist", "dist", "fonts", "geist-mono", "GeistMono-Regular.ttf"),
  ]);
  return [
    { name: "Newsreader", data: display, weight: 500 as const, style: "normal" as const },
    { name: "Newsreader Text", data: text, weight: 400 as const, style: "normal" as const },
    { name: "Geist", data: sans, weight: 400 as const, style: "normal" as const },
    { name: "Geist Mono", data: mono, weight: 400 as const, style: "normal" as const },
  ];
}

/** Light theme tokens (app/globals.css), as hex for the image renderer. */
export const og = {
  paper: "#F7F5F0",
  surface: "#FFFFFF",
  ink: "#1D1C1A",
  ink2: "#57534C",
  ink3: "#706C64",
  rule: "#E5E1D8",
  /* --mark (rgba(247,214,46,0.45)) flattened onto paper; the renderer has no blending */
  mark: "#F7E799",
} as const;

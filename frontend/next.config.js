/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Only when NEXT_DIST_DIR is set (verification builds that must not touch the dev
  // server's .next); otherwise Next.js keeps its default output folder.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
}

module.exports = nextConfig

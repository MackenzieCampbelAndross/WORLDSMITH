import type { NextConfig } from "next";

// public/ is served with max-age=0; only seq/ is versioned by path (seq/hero/v2), so cache it forever.
// stills/ is not versioned (clay.webp is re-rendered with the scene), so it keeps the default.
const immutable = [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }];

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    agentUpgrade: "security",
  },
  images: {
    // 90 keeps the auth overlay's quality={90} valid.
    qualities: [60, 75, 90],
    formats: ["image/avif", "image/webp"],
  },
  async headers() {
    return [
      { source: "/seq/:path*", headers: immutable },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

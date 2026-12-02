import type { NextConfig } from "next";

// Founder tools live in the admin dashboard on the backend side (the engine
// machine), not on this client website. Old /ops links and bookmarks land there.
const ADMIN_URL = (process.env.CRESTION_ADMIN_URL || "http://localhost:3000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  async redirects() {
    return [
      { source: "/ops", destination: `${ADMIN_URL}/ops`, permanent: false },
      { source: "/ops/:path*", destination: `${ADMIN_URL}/ops/:path*`, permanent: false },
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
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

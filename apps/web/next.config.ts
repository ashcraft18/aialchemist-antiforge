import type { NextConfig } from "next";

// Cache Components is off: every page is a live, per-user dashboard that reads data through
// the /api/af proxy at request time, so there is nothing worth prerendering or caching.
const nextConfig: NextConfig = {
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

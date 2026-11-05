import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep Pino (and its pretty transport) out of the bundle so its worker-thread
  // transport resolves from node_modules at runtime instead of being bundled.
  serverExternalPackages: ["pino", "pino-pretty"],

  async headers() {
    return [
      {
        // The web-push service worker. Never cache it (so updates are picked up
        // immediately) and lock it down: it needs nothing but its own origin.
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;

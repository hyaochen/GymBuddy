import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emit a self-contained server (server.js + traced node_modules subset)
  // so the Docker runner stage doesn't need a full `npm ci` (T-GB-018).
  output: "standalone",
  // web-push is loaded at runtime via createRequire (push-scheduler.ts), which
  // file tracing cannot follow; keep it external so it ships in node_modules (T-GB-023).
  serverExternalPackages: ["web-push"],
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "wger.de",
      },
      {
        protocol: "https",
        hostname: "i.ytimg.com",
      },
      {
        protocol: "https",
        hostname: "upload.wikimedia.org",
      },
    ],
  },
};

export default nextConfig;

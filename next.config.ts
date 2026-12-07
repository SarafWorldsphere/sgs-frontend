import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.join(__dirname),
  },
  // Dev server only: local sign-in runs on 127.0.0.1 (AUTH_URL and the Google
  // redirect URI), and Next blocks its dev scripts for that host by default.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;

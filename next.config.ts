
import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@saraswati/tenant-kit"],

  allowedDevOrigins: [
    "sss-test.swais.in",
    "sgs-test.swais.in",
  ],

  turbopack: {
    root: path.join(__dirname),
  },
};

export default nextConfig;

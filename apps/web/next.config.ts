import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // @lomi/core is a workspace package; let Next compile its ESM output.
  transpilePackages: ["@lomi/core"],
};

export default nextConfig;

import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  async rewrites() {
    return [
      {
        source: "/workspace/project/:projectId/:section(endpoints|workflows|access|monitoring|account|workspace|automation)",
        destination: "/?page=:section&projectId=:projectId",
      },
      {
        source: "/workspace/project/:projectId",
        destination: "/?page=workspace&projectId=:projectId",
      },
      {
        source: "/workspace/:workspaceId/project/:projectId/:section(endpoints|workflows|access|monitoring|account|workspace|automation)",
        destination: "/?page=:section&workspaceId=:workspaceId&projectId=:projectId",
      },
    ];
  },
};

export default nextConfig;

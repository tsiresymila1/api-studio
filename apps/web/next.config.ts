import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  async rewrites() {
    return [
      {
        source: "/ws/:wsId/project/:projectId/:section(endpoints|workflows|access|monitoring|account|workspace|automation|marketplace|data|pages)",
        destination: "/?page=:section&workspaceId=:wsId&projectId=:projectId",
      },
      {
        source: "/ws/:wsId/project/:projectId",
        destination: "/?page=workspace&workspaceId=:wsId&projectId=:projectId",
      },
      {
        source: "/workspace/project/:projectId/:section(endpoints|workflows|access|monitoring|account|workspace|automation|marketplace|data|pages)",
        destination: "/?page=:section&projectId=:projectId",
      },
    ];
  },
};

export default nextConfig;

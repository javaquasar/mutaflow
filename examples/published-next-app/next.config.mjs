import { existsSync } from "node:fs";
import path from "node:path";

const repositoryRoot = path.join(import.meta.dirname, "../..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The CodeSandbox preview is served from *.csb.app; without this, the dev
  // server blocks its requests for dev resources and the page never hydrates.
  allowedDevOrigins: ["*.csb.app"],
  // Inside the repository, trace files from its root, which has the other
  // lockfile. Opened alone, as on CodeSandbox, this folder is the root.
  ...(existsSync(path.join(repositoryRoot, "packages/mutaflow/package.json")) ? { outputFileTracingRoot: repositoryRoot } : {}),
};

export default nextConfig;

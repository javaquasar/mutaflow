import path from "node:path";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // What new create-next-app projects turn on: prerendering fails the build
  // when a Client Component reads the clock or a random number while rendering.
  cacheComponents: true,
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
};

export default nextConfig;

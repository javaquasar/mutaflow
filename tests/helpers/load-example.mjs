// Imports a typed example from examples/integrations/src, so a test runs the
// code the docs link to rather than a copy of it. esbuild strips the types
// into node_modules/.cache; packages (mutaflow, react, TanStack) stay
// imports, so the example and the test share one mutaflow from dist.
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = join(root, "node_modules/.cache/mutaflow-examples");

export async function loadExample(path) {
  mkdirSync(outDir, { recursive: true });
  const outfile = join(outDir, `${path.replace(/[/]/g, "__").replace(/\.[jt]sx?$/, "")}.mjs`);
  await build({
    entryPoints: [join(root, "examples/integrations/src", path)],
    outfile,
    bundle: true, // the example's own relative imports (../todos)
    // Every package import stays one, even where the example's tsconfig maps
    // "mutaflow" to the sources: the test and the example must share dist.
    plugins: [
      {
        name: "packages-external",
        setup(context) {
          context.onResolve({ filter: /^[^./]/ }, (args) =>
            args.kind === "entry-point" ? undefined : { path: args.path, external: true },
          );
        },
      },
    ],
    format: "esm",
    platform: "node",
    jsx: "automatic",
    logLevel: "error",
  });
  return import(`${pathToFileURL(outfile).href}?${Date.now()}`);
}

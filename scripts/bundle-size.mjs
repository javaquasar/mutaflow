// Bundles what an app imports from the packages, minified as a bundler would,
// and checks two things: the gzip size of each import stays within its budget,
// and code an app does not import is left out (tree-shaking).
//
//   npm run size              check the budgets
//   npm run size -- --update  write the current sizes, plus headroom, as budgets
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const budgetFile = path.join(root, "scripts", "bundle-budget.json");

/**
 * What apps import. `excludes` are strings from modules the import must not
 * pull in: if one shows up in the bundle, tree-shaking broke.
 */
export const SCENARIOS = [
  {
    name: "core: createFlow + runFlow",
    code: `import { createFlow, runFlow } from "mutaflow"; export { createFlow, runFlow };`,
    excludes: ["parseRecording:", "mergeStrategies", "FlowFormValidationError", "createResourceStore"],
  },
  {
    name: "react: useFlow + createResourceStore + useResource",
    code: `import { createFlow, createResourceStore } from "mutaflow"; import { useFlow, useResource } from "mutaflow/react"; export { createFlow, createResourceStore, useFlow, useResource };`,
    excludes: ["parseRecording:", "mergeStrategies", "FlowFormValidationError"],
  },
  {
    name: "react: useOptimisticFlow",
    code: `import { createFlow } from "mutaflow"; import { useOptimisticFlow } from "mutaflow/react"; export { createFlow, useOptimisticFlow };`,
    excludes: ["parseRecording:", "mergeStrategies"],
  },
  {
    name: "next: defineMutation + server action adapter",
    code: `import { defineMutation, createServerActionAdapter } from "mutaflow/next"; export { defineMutation, createServerActionAdapter };`,
    excludes: ["parseRecording:"],
  },
  {
    name: "outbox: createMutationOutbox + IndexedDB",
    code: `import { createMutationOutbox, createIndexedDbOutboxStorage } from "mutaflow/outbox"; export { createMutationOutbox, createIndexedDbOutboxStorage };`,
    excludes: ["parseRecording:", "mergeStrategies"],
  },
  {
    name: "query: createQueryCacheStore",
    code: `import { createQueryCacheStore, invalidateQueriesOnSuccess } from "mutaflow/query"; export { createQueryCacheStore, invalidateQueriesOnSuccess };`,
    excludes: ["parseRecording:", "runFlow"],
  },
  {
    name: "devtools: MutationDevtoolsPanel",
    code: `import { MutationDevtoolsPanel } from "@mutaflow/devtools"; export { MutationDevtoolsPanel };`,
    excludes: [],
  },
  {
    name: "devtools: MutaflowDevtools overlay",
    code: `import { MutaflowDevtools } from "@mutaflow/devtools"; export { MutaflowDevtools };`,
    // The devtools only read an outbox they are given; they do not bring one.
    excludes: ["outbox flush failed"],
  },
  {
    name: "everything in mutaflow",
    code: `export * from "mutaflow";`,
    excludes: [],
  },
];

/** Bundles one scenario; returns its minified and gzip sizes in bytes, and the output. */
export async function measure(scenario) {
  const result = await build({
    stdin: { contents: scenario.code, resolveDir: root, loader: "js" },
    bundle: true,
    minify: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    write: false,
    // Peer dependencies: the app has them anyway.
    external: ["react", "react-dom", "react/jsx-runtime", "swr", "next", "next/*"],
    logLevel: "silent",
  });
  const text = result.outputFiles[0].text;
  return { text, minified: Buffer.byteLength(text), gzip: gzipSync(text, { level: 9 }).length };
}

const kb = (bytes) => `${(bytes / 1024).toFixed(2)} kB`;

async function main() {
  const update = process.argv.includes("--update");
  const budgets = update ? {} : JSON.parse(readFileSync(budgetFile, "utf8"));
  const problems = [];
  const rows = [];

  for (const scenario of SCENARIOS) {
    const { text, minified, gzip } = await measure(scenario);
    const leaked = scenario.excludes.filter((marker) => text.includes(marker));
    for (const marker of leaked) problems.push(`${scenario.name}: the bundle contains "${marker}", which it does not import`);

    if (update) {
      // 10% headroom, rounded up to 100 bytes: small changes pass, real growth fails.
      budgets[scenario.name] = Math.ceil((gzip * 1.1) / 100) * 100;
    } else if (budgets[scenario.name] === undefined) {
      problems.push(`${scenario.name}: no budget; run npm run size -- --update`);
    } else if (gzip > budgets[scenario.name]) {
      problems.push(`${scenario.name}: ${kb(gzip)} gzip is over its budget of ${kb(budgets[scenario.name])}`);
    }

    rows.push(`${scenario.name.padEnd(56)} ${kb(minified).padStart(10)} min ${kb(gzip).padStart(10)} gzip   budget ${kb(budgets[scenario.name] ?? 0)}`);
  }

  console.log(rows.join("\n"));

  if (update) {
    writeFileSync(budgetFile, `${JSON.stringify(budgets, null, 2)}\n`);
    console.log(`\nWrote ${path.relative(root, budgetFile)}.`);
  }

  if (problems.length > 0) {
    console.error(`\n${problems.join("\n")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

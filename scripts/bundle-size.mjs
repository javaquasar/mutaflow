// Bundles what an app imports from the packages, minified as a bundler would,
// and checks two things: the gzip size of each import stays within its budget,
// and code an app does not import is left out (tree-shaking), with esbuild and
// with Rollup (which Vite uses for production builds).
//
//   npm run size              check the budgets
//   npm run size -- --update  write the current sizes, plus headroom, as budgets
//   npm run size -- --readme  write the size table of packages/mutaflow/README.md
import { nodeResolve } from "@rollup/plugin-node-resolve";
import { build, transform } from "esbuild";
import { rollup } from "rollup";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const budgetFile = path.join(root, "scripts", "bundle-budget.json");
export const readmeFile = path.join(root, "packages", "mutaflow", "README.md");

/**
 * What apps import. `excludes` are strings from modules the import must not
 * pull in: if one shows up in the bundle, tree-shaking broke.
 */
export const SCENARIOS = [
  {
    name: "core: createFlow + runFlow",
    readme: "`createFlow`, `runFlow`",
    code: `import { createFlow, runFlow } from "mutaflow"; export { createFlow, runFlow };`,
    excludes: ["parseRecording:", "mergeStrategies", "FlowFormValidationError", "createResourceStore"],
  },
  {
    name: "react: useFlow + createResourceStore + useResource",
    readme: "`useFlow`, `createResourceStore`, `useResource`",
    code: `import { createFlow, createResourceStore } from "mutaflow"; import { useFlow, useResource } from "mutaflow/react"; export { createFlow, createResourceStore, useFlow, useResource };`,
    excludes: ["parseRecording:", "mergeStrategies", "FlowFormValidationError"],
  },
  {
    name: "react: useOptimisticFlow",
    readme: "`useOptimisticFlow`",
    code: `import { createFlow } from "mutaflow"; import { useOptimisticFlow } from "mutaflow/react"; export { createFlow, useOptimisticFlow };`,
    excludes: ["parseRecording:", "mergeStrategies"],
  },
  {
    name: "next: defineMutation + server action adapter",
    readme: "`defineMutation`, `createServerActionAdapter` (`mutaflow/next`)",
    code: `import { defineMutation, createServerActionAdapter } from "mutaflow/next"; export { defineMutation, createServerActionAdapter };`,
    excludes: ["parseRecording:"],
  },
  {
    name: "outbox: createMutationOutbox + IndexedDB",
    readme: "`createMutationOutbox`, IndexedDB storage",
    code: `import { createMutationOutbox, createIndexedDbOutboxStorage } from "mutaflow/outbox"; export { createMutationOutbox, createIndexedDbOutboxStorage };`,
    excludes: ["parseRecording:", "mergeStrategies"],
  },
  {
    name: "query: createQueryCacheStore",
    readme: "`createQueryCacheStore` (`mutaflow/query`)",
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
    readme: "`MutaflowDevtools` overlay (`@mutaflow/devtools`)",
    code: `import { MutaflowDevtools } from "@mutaflow/devtools"; export { MutaflowDevtools };`,
    // The devtools only read an outbox they are given; they do not bring one.
    excludes: ["outbox flush failed"],
  },
  {
    name: "everything in mutaflow",
    readme: "everything in `mutaflow`",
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

/** Bundles one scenario with Rollup: its code without comments (Rollup keeps them), to look for markers. */
export async function bundleWithRollup(scenario) {
  const entry = "\0scenario";
  const bundle = await rollup({
    input: entry,
    external: (id) => ["react", "react-dom", "react/jsx-runtime", "swr", "next"].includes(id) || id.startsWith("next/"),
    plugins: [
      { name: "scenario", resolveId: (id) => (id === entry ? id : null), load: (id) => (id === entry ? scenario.code : null) },
      nodeResolve({ browser: true, exportConditions: ["import", "browser"], rootDir: root }),
    ],
    onwarn: () => {},
  });
  const { output } = await bundle.generate({ format: "esm" });
  await bundle.close();
  const code = output.map((chunk) => (chunk.type === "chunk" ? chunk.code : "")).join("\n");
  // Whitespace only: removes the comments, and keeps all code Rollup kept.
  return (await transform(code, { loader: "js", minifyWhitespace: true, legalComments: "none" })).code;
}

const kb = (bytes) => `${(bytes / 1024).toFixed(2)} kB`;

const TABLE_START = "<!-- size-table:start (npm run size -- --readme) -->";
const TABLE_END = "<!-- size-table:end -->";

/** The README table: gzip sizes rounded to 0.1 kB, so it changes only when a size really does. */
export function readmeTable(sizes) {
  const rows = SCENARIOS.filter((scenario) => scenario.readme && sizes.has(scenario.name)).map(
    (scenario) => `| ${scenario.readme} | ${(sizes.get(scenario.name) / 1024).toFixed(1)} kB |`,
  );
  return [TABLE_START, "| Import | gzip |", "|---|---|", ...rows, TABLE_END].join("\n");
}

/**
 * The table as it stands in the README, with \n line ends (a Windows checkout
 * has \r\n), or undefined without the markers.
 */
export function currentReadmeTable(readme = readFileSync(readmeFile, "utf8")) {
  const text = readme.replace(/\r\n/g, "\n");
  const start = text.indexOf(TABLE_START);
  const end = text.indexOf(TABLE_END);
  return start === -1 || end === -1 ? undefined : text.slice(start, end + TABLE_END.length);
}

async function main() {
  const update = process.argv.includes("--update");
  const writeReadme = process.argv.includes("--readme");
  const sizes = new Map();
  const budgets = update ? {} : JSON.parse(readFileSync(budgetFile, "utf8"));
  const problems = [];
  const rows = [];

  for (const scenario of SCENARIOS) {
    const { text, minified, gzip } = await measure(scenario);
    sizes.set(scenario.name, gzip);
    const leaked = scenario.excludes.filter((marker) => text.includes(marker));
    for (const marker of leaked) problems.push(`${scenario.name}: the bundle contains "${marker}", which it does not import`);
    if (scenario.excludes.length > 0) {
      const rolled = await bundleWithRollup(scenario);
      for (const marker of scenario.excludes.filter((item) => rolled.includes(item))) {
        problems.push(`${scenario.name}: the Rollup bundle contains "${marker}", which it does not import`);
      }
    }

    if (update) {
      // 10% headroom, rounded up to 100 bytes: small changes pass, real growth fails.
      budgets[scenario.name] = Math.ceil((gzip * 1.1) / 100) * 100;
    } else if (budgets[scenario.name] === undefined) {
      problems.push(`${scenario.name}: no budget; run npm run size -- --update`);
    } else if (gzip > budgets[scenario.name]) {
      problems.push(`${scenario.name}: ${kb(gzip)} gzip is over its budget of ${kb(budgets[scenario.name])}`);
    }

    rows.push(
      `${scenario.name.padEnd(56)} ${kb(minified).padStart(10)} min ${kb(gzip).padStart(10)} gzip   budget ${kb(budgets[scenario.name] ?? 0)}`,
    );
  }

  console.log(rows.join("\n"));

  if (update) {
    writeFileSync(budgetFile, `${JSON.stringify(budgets, null, 2)}\n`);
    console.log(`\nWrote ${path.relative(root, budgetFile)}.`);
  }

  const readme = readFileSync(readmeFile, "utf8");
  const current = currentReadmeTable(readme);
  const table = readmeTable(sizes);
  if (writeReadme) {
    if (!current) throw new Error(`No size table markers in ${path.relative(root, readmeFile)}.`);
    // Keeps the file's own line ends.
    const eol = readme.includes("\r\n") ? "\r\n" : "\n";
    writeFileSync(readmeFile, readme.replace(/\r\n/g, "\n").replace(current, table).replace(/\n/g, eol));
    console.log(`\nWrote the size table of ${path.relative(root, readmeFile)}.`);
  } else if (current !== table) {
    problems.push(`The size table of ${path.relative(root, readmeFile)} is out of date: run npm run size -- --readme`);
  }

  if (problems.length > 0) {
    console.error(`\n${problems.join("\n")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

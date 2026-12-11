// Checks that the documentation imports only what the packages export: every
// `import { … } from "mutaflow/…"` in the READMEs, docs/, the site, the demo
// guide and the examples in JSDoc comments names an export of that entry
// point, as the API reports in api/ list them. A rename or a removal that
// leaves a stale example fails here, not in a user's editor.
//
//   node scripts/check-docs.mjs
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");

/** The exports of each entry point, from api/*.api.md: `## mutaflow/react` and the names declared under it. */
export function readApiExports() {
  const exports = new Map();
  for (const file of readdirSync(path.join(root, "api")).filter((name) => name.endsWith(".api.md"))) {
    let current;
    for (const line of readFileSync(path.join(root, "api", file), "utf8").split(/\r?\n/)) {
      const heading = /^## (\S+)/.exec(line);
      if (heading) {
        current = new Set();
        exports.set(heading[1], current);
        continue;
      }
      const declared =
        /^(?:declare\s+)?(?:abstract\s+)?(?:type|interface|function|const|let|class|enum|namespace)\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (current && declared) current.add(declared[1]);
    }
  }
  return exports;
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".vitepress/dist",
  ".vitepress/cache",
  ".next",
  "playwright-report",
  "test-results",
  ".git",
  ".claude",
]);

function walk(dir, accept, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = path.relative(root, full).replace(/\\/g, "/");
    if ([...SKIP_DIRS].some((skip) => rel === skip || rel.endsWith(`/${skip}`) || rel.includes(`/${skip}/`))) continue;
    if (statSync(full).isDirectory()) walk(full, accept, out);
    else if (accept(rel)) out.push(full);
  }
  return out;
}

/** Where the documentation is: Markdown, the demo guide, and the sources (for JSDoc examples). */
export function documentationFiles() {
  return [
    ...walk(root, (rel) => rel.endsWith(".md") && !rel.startsWith("api/") && !rel.startsWith("examples/") && rel !== "CHANGELOG.md"),
    path.join(root, "website/.vitepress/demo/Guide.tsx"),
    ...walk(path.join(root, "packages"), (rel) => /\/src\/.+\.tsx?$/.test(rel)),
  ];
}

const IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']((?:mutaflow|@mutaflow\/[\w-]+)(?:\/[\w/-]+)?)["']/g;

/** The imports of mutaflow packages in a text, with the line they start on. */
export function importsIn(text) {
  const found = [];
  for (const match of text.matchAll(IMPORT)) {
    const line = text.slice(0, match.index).split("\n").length;
    const names = match[2]
      .split(",")
      // A JSDoc example has " * " in front of each line.
      .map((part) =>
        part
          .replace(/^\s*\*?\s*/, "")
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0]
          .trim(),
      )
      .filter(Boolean);
    found.push({ specifier: match[3], names, line });
  }
  return found;
}

/** Code is checked where it is an example: Markdown code blocks, JSDoc comments, the demo guide's strings. */
function exampleText(file, text) {
  if (file.endsWith(".md")) {
    return text.replace(/^(?!```)[^\n]*$/gm, (line, offset) => (insideFence(text, offset) ? line : ""));
  }
  if (file.endsWith("Guide.tsx")) return text;
  // Sources: only what is inside /** … */ comments; the code itself is type-checked.
  return text.replace(/\/\*\*[\s\S]*?\*\/|[^\n]/g, (chunk) => (chunk.startsWith("/**") ? chunk : chunk === "\n" ? "\n" : ""));
}

function insideFence(text, offset) {
  const before = text.slice(0, offset);
  return (before.match(/^```/gm) ?? []).length % 2 === 1;
}

export function checkDocs() {
  const api = readApiExports();
  const problems = [];
  let checked = 0;
  for (const file of documentationFiles()) {
    const rel = path.relative(root, file).replace(/\\/g, "/");
    const text = readFileSync(file, "utf8");
    for (const { specifier, names, line } of importsIn(exampleText(rel, text))) {
      const exported = api.get(specifier);
      if (!exported) {
        problems.push(`${rel}:${line}: "${specifier}" is not an entry point`);
        continue;
      }
      for (const name of names) {
        checked += 1;
        if (!exported.has(name)) problems.push(`${rel}:${line}: "${name}" is not exported from "${specifier}"`);
      }
    }
  }
  return { problems, checked };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("check-docs.mjs")) {
  const { problems, checked } = checkDocs();
  if (problems.length > 0) {
    console.error(`The documentation imports what the packages do not export:\n${problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`The documentation imports ${checked} names, all exported.`);
}

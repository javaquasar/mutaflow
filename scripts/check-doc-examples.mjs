// Type-checks the code examples of the documentation against the built
// packages, so an example cannot call an API that changed, pass an option that
// is gone, or read a field of the wrong type. check-docs.mjs checks that the
// imported names exist; this checks how they are used.
//
// Every ```ts and ```tsx block of the Markdown docs is a module of its own,
// checked with `strict`. Examples are often excerpts, so:
//   - a name used but not declared in the block (a `todos` from the text around
//     it) is declared as `any`, and the rest is checked;
//   - so is a module that is not installed here (`next/cache`, `@sentry/nextjs`)
//     or a file of the reader's app (`./flows`). A mutaflow entry point that does
//     not exist is still an error;
//   - a mutaflow export used without an import is imported from its entry point,
//     so it is checked rather than `any`.
// A block that cannot be checked (pseudo-code, a shell session in a ts fence)
// is marked ```ts nocheck, and a historical document has a
// `<!-- check-doc-examples: skip -->` comment; both are visible in review.
//
//   npm run build && node scripts/check-doc-examples.mjs
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

import { documentationFiles, readApiExports } from "./check-docs.mjs";

const root = path.join(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const ts = require("typescript");

// A name the block does not declare: an excerpt, not a mistake.
const UNDECLARED = new Set([
  2304, // Cannot find name 'x'.
  2552, // Cannot find name 'x'. Did you mean 'y'?
  2582, // Cannot find name 'test' (test runner globals).
  2593, // Cannot find name 'describe'.
  18004, // No value exists in scope for the shorthand property 'x'.
]);

// A value from outside the block is `any`, and a generic inferred from it is
// `unknown`: `action: renameTodoAction` leaves `input` unknown, where the app's
// typed action would not. Only ignored in blocks that take names from outside.
const FROM_OUTSIDE = new Set([
  18046, // 'x' is of type 'unknown'.
  2571, // Object is of type 'unknown'.
  2698, // Spread types may only be created from object types.
  2347, // Untyped function calls may not accept type arguments: the function is from outside.
  2503, // Cannot find namespace 'Route': a type namespace from outside (React Router's typegen).
  2694, // Namespace has no exported member: same.
  2702, // 'Route' only refers to a type, but is being used as a namespace: same.
]);

// What an excerpt may do that a module may not.
const IGNORED = new Set([
  7006, // Parameter 'x' implicitly has an 'any' type: callbacks whose context is in the text around them.
  7031, // Binding element implicitly has an 'any' type.
  2451, // Cannot redeclare block-scoped variable (two alternatives in one block).
  2393, // Duplicate function implementation (same).
  1375, // 'await' at the top level needs a module: every block is one.
  1378, // Top-level await needs a target: same.
  6133, // 'x' is declared but never used.
  6192, // All imports in import declaration are unused.
  6196, // 'x' is declared but never used (types).
  6198, // All destructured elements are unused.
]);

/** The ts and tsx blocks of a Markdown file, with the line each starts on. */
export function codeBlocks(text) {
  const blocks = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const open = /^(\s*)```(ts|tsx|typescript)\b(.*)$/.exec(lines[index]);
    if (!open) continue;
    const indent = open[1].length;
    const start = index + 1;
    let end = start;
    while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end += 1;
    blocks.push({
      lang: open[2] === "typescript" ? "ts" : open[2],
      nocheck: /\bnocheck\b/.test(open[3]),
      line: start + 1,
      code: lines
        .slice(start, end)
        .map((line) => line.slice(Math.min(indent, line.length - line.trimStart().length)))
        .join("\n"),
    });
    index = end;
  }
  return blocks;
}

/** Imports for the mutaflow exports a block uses without importing them. */
function missingImports(code, exportsByName) {
  const declared = new Set();
  for (const match of code.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const part of match[1].split(",")) {
      const name = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)
        .at(-1)
        ?.trim();
      if (name) declared.add(name);
    }
  }
  for (const match of code.matchAll(/(?:const|let|var|function|class|type|interface)\s+([A-Za-z_$][\w$]*)/g)) declared.add(match[1]);
  const bySpecifier = new Map();
  for (const match of code.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
    const name = match[1];
    const specifier = exportsByName.get(name);
    if (!specifier || declared.has(name)) continue;
    declared.add(name);
    if (!bySpecifier.has(specifier)) bySpecifier.set(specifier, []);
    bySpecifier.get(specifier).push(name);
  }
  return [...bySpecifier].map(([specifier, names]) => `import { ${names.join(", ")} } from "${specifier}";`).join("\n");
}

/** Which entry point to import each name from: the root first, then the others in api/ order. */
function exportsByName() {
  const api = readApiExports();
  const byName = new Map();
  const order = [...api.keys()].sort((a, b) => (a === "mutaflow" ? -1 : b === "mutaflow" ? 1 : 0));
  for (const specifier of order) {
    for (const name of api.get(specifier)) if (!byName.has(name)) byName.set(name, specifier);
  }
  return byName;
}

/** The Markdown documents to check: path relative to the repository, and text. */
function documents() {
  return (
    documentationFiles()
      .filter((name) => name.endsWith(".md"))
      .map((file) => ({ rel: path.relative(root, file).replace(/\\/g, "/"), text: readFileSync(file, "utf8") }))
      // Pages generated from the READMEs and docs/ by website/scripts/sync.mjs are checked at their source.
      .filter(({ rel }) => !/^website\/(features|packages|api|recipes|migration)\/|^website\/guide\/concepts\.md$/.test(rel))
  );
}

export function checkDocExamples(sources = documents()) {
  // Inside node_modules, so the examples resolve the workspace packages and their peers.
  const dir = path.join(root, "node_modules/.cache/doc-examples");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const names = exportsByName();
  const files = new Map(); // generated file -> { source, line, offset }
  let skipped = 0;

  for (const { rel, text } of sources) {
    // A document that describes an API that is gone on purpose (a historical design) says so.
    if (text.includes("<!-- check-doc-examples: skip")) continue;
    codeBlocks(text).forEach((block, index) => {
      if (block.nocheck) {
        skipped += 1;
        return;
      }
      const header = missingImports(block.code, names);
      const name = `${files.size + skipped}_${rel.replace(/[^\w]/g, "_")}_${index}.${block.lang}`;
      // Files of the reader's app (`./flows`, `@/lib/db`) are outside the example.
      const code = block.code.replace(/(from\s+|import\s*\(\s*|import\s+)(["'])((?:\.{1,2}|@)\/[^"']*)\2/g, "$1$2doc-app:$3$2");
      const body = `${header}\n${code}\nexport {};\n`;
      writeFileSync(path.join(dir, name), body);
      files.set(path.join(dir, name).replace(/\\/g, "/"), { source: rel, line: block.line, offset: header.split("\n").length });
    });
  }

  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: ["node", "react", "react-dom"],
  };

  // First pass: which names and modules each block takes from outside.
  const outside = new Map();
  const modules = new Set();
  for (const diagnostic of ts.getPreEmitDiagnostics(ts.createProgram([...files.keys()], options))) {
    const fileName = diagnostic.file?.fileName.replace(/\\/g, "/");
    if (!files.has(fileName)) continue;
    const text = diagnostic.file.text.slice(diagnostic.start, diagnostic.start + diagnostic.length);
    if (UNDECLARED.has(diagnostic.code)) {
      if (!outside.has(fileName)) outside.set(fileName, new Set());
      outside.get(fileName).add(text);
    } else if (diagnostic.code === 2307) {
      const specifier = text.replace(/^["']|["']$/g, "");
      if (!/^(mutaflow|@mutaflow\/)/.test(specifier)) modules.add(specifier);
    }
  }
  // The reader's own files and packages not installed here: their imports are
  // taken out (keeping the lines) and what they bring in is outside the block.
  for (const fileName of files.keys()) {
    let body = readFileSync(fileName, "utf8");
    const names = outside.get(fileName) ?? new Set();
    body = body.replace(/import\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["'];?/g, (statement, _type, clause, specifier) => {
      if (!modules.has(specifier)) return statement;
      for (const match of clause.matchAll(/[A-Za-z_$][\w$]*(?=\s*(?:,|\}|$))/g)) names.add(match[0]);
      return statement.replace(/[^\n]/g, "");
    });
    names.delete("type");
    if (names.size > 0) outside.set(fileName, names);
    writeFileSync(fileName, `${[...names].map((name) => `declare const ${name}: any; type ${name} = any;`).join(" ")}${body}`);
  }

  const program = ts.createProgram([...files.keys()], options);
  const problems = [];
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    if (IGNORED.has(diagnostic.code)) continue;
    const fileName = diagnostic.file?.fileName.replace(/\\/g, "/");
    if (FROM_OUTSIDE.has(diagnostic.code) && outside.has(fileName)) continue;
    const origin = fileName && files.get(fileName);
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n  ");
    if (!origin) {
      problems.push(`${fileName ?? "(config)"}: TS${diagnostic.code} ${message}`);
      continue;
    }
    const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    problems.push(`${origin.source}:${origin.line + line - origin.offset}: TS${diagnostic.code} ${message}`);
  }
  return { problems, checked: files.size, skipped };
}

if (process.argv[1]?.endsWith("check-doc-examples.mjs")) {
  const { problems, checked, skipped } = checkDocExamples();
  if (problems.length > 0) {
    console.error(`${problems.length} problem(s) in the code examples of the documentation:\n${problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${checked} code examples of the documentation type-check (${skipped} marked nocheck).`);
}

// Checks the packages as users get them, before they are published: packs each
// one, installs the tarballs with their peer dependencies into an empty
// project, and checks that
//   - the metadata agrees across packages and with the changelog,
//   - each tarball holds only built code, sources, docs and the license,
//   - every source of every source map is in the package,
//   - every entry point of the exports map imports in Node,
//   - every entry point type-checks in a strict project (bundler and node16),
//     without skipLibCheck.
// Run by CI and by the release workflow before publishing.
//
//   npm run build && node scripts/check-packages.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import semver from "semver";

const root = path.join(import.meta.dirname, "..");
const PACKAGES = readdirSync(path.join(root, "packages")).map((name) => `packages/${name}`);
const ALLOWED_FILES = /^(package\.json|README\.md|LICENSE|dist\/.+\.(js|d\.ts|js\.map|d\.ts\.map)|src\/.+\.tsx?)$/;
const TEST_FILES = /(\.test\.|\.spec\.|__tests__|fixtures?\/)/;
const PLACEHOLDER_WORDS = /\b(prototype|todo|tbd|lorem|wip)\b/i;

const problems = [];
const fail = (message) => problems.push(message);

// npm's own script, run by this Node with no shell between: npm_execpath when
// an npm script started this one, else where Node's installers put it.
const npmCli = process.env.npm_execpath?.endsWith(".js")
  ? process.env.npm_execpath
  : process.platform === "win32"
    ? path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
    : null;

// Run from `npm publish` (a package's prepublishOnly), this process gets the
// publish's options as npm_config_* variables: dry_run, tag, access. Passed on,
// they would make the pack and install below a dry run, or install the peers
// at the `next` tag. The user's own npm settings (registry, cache) stay.
const PUBLISH_OPTIONS = /^npm_config_(dry_run|tag|access|provenance|otp|workspaces?|include_workspace_root)$/i;
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !PUBLISH_OPTIONS.test(name)));

function npm(args, cwd) {
  const options = { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
  return npmCli ? execFileSync(process.execPath, [npmCli, ...args], options) : execFileSync("npm", args, options);
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const manifests = PACKAGES.map((dir) => ({ dir, json: readJson(path.join(root, dir, "package.json")) }));
const byName = new Map(manifests.map((manifest) => [manifest.json.name, manifest]));

// 1. Metadata: what npm shows, and what the packages promise each other.
const changelog = readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
const versions = new Set(manifests.map(({ json }) => json.version));
if (versions.size !== 1) fail(`the packages have different versions: ${[...versions].join(", ")}`);
const engines = new Set(manifests.map(({ json }) => json.engines?.node));
if (engines.size !== 1) fail(`the packages require different Node versions: ${[...engines].join(", ")}`);

for (const { dir, json } of manifests) {
  const name = json.name;
  if (!json.description || PLACEHOLDER_WORDS.test(json.description))
    fail(`${name}: the description is missing or a placeholder: "${json.description ?? ""}"`);
  if (!Array.isArray(json.keywords) || json.keywords.length === 0) fail(`${name}: no keywords`);
  for (const field of ["license", "repository", "homepage", "bugs", "engines", "exports", "files"]) {
    if (!json[field]) fail(`${name}: no "${field}" in package.json`);
  }
  if (json.repository?.directory !== dir) fail(`${name}: repository.directory is "${json.repository?.directory}", not "${dir}"`);
  if (!json.files?.includes("dist") || !json.files?.includes("src"))
    fail(`${name}: "files" must hold dist and src (the source maps point to src)`);
  if (json.sideEffects !== false) fail(`${name}: sideEffects is not false`);
  if (!new RegExp(`^## ${json.version.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}\\s*$`, "m").test(changelog))
    fail(`${name}: CHANGELOG.md has no "## ${json.version}" section`);
  const readme = readFileSync(path.join(root, dir, "README.md"), "utf8");
  if (!readme.startsWith(`# ${name}`)) fail(`${name}: README.md does not start with "# ${name}"`);

  // A package of this repository is required at a range that holds the version here.
  for (const [dependency, range] of Object.entries({ ...json.dependencies, ...json.peerDependencies })) {
    const local = byName.get(dependency);
    if (local && !semver.satisfies(local.json.version, range, { includePrerelease: true })) {
      fail(`${name}: requires ${dependency}@${range}, which does not hold ${local.json.version}`);
    }
  }
  for (const [dependency, range] of Object.entries(json.peerDependencies ?? {})) {
    if (byName.has(dependency)) continue;
    if (!semver.validRange(range) || (/^\s*>=?/.test(range) && !range.includes("<")))
      fail(`${name}: peer ${dependency}@${range} has no upper bound`);
  }
}

// 2. The tarballs.
const work = mkdtempSync(path.join(tmpdir(), "mutaflow-packages-"));
const tarballs = path.join(work, "tarballs");
const project = path.join(work, "project");
mkdirSync(tarballs);
mkdirSync(project);
try {
  for (const { dir, json } of manifests) {
    const output = npm(["pack", "--json", "--pack-destination", tarballs.replace(/\\/g, "/")], path.join(root, dir));
    const parsed = JSON.parse(output);
    const pack = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
    const files = pack.files.map((file) => file.path.replace(/\\/g, "/"));
    for (const file of files) {
      if (!ALLOWED_FILES.test(file)) fail(`${json.name}: unexpected file in the package: ${file}`);
      if (TEST_FILES.test(file)) fail(`${json.name}: a test file in the package: ${file}`);
    }
  }

  // 3. An empty project with the tarballs and every peer dependency they declare.
  writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }, null, 2));
  const peers = new Map();
  for (const { json } of manifests) {
    for (const [dependency, range] of Object.entries(json.peerDependencies ?? {})) {
      if (!byName.has(dependency)) peers.set(dependency, range);
    }
  }
  // react-dom and the types go with react.
  if (peers.has("react")) {
    peers.set("react-dom", peers.get("react"));
    peers.set("@types/react", peers.get("react"));
    peers.set("@types/react-dom", peers.get("react"));
  }
  peers.set("@types/node", readJson(path.join(root, "package.json")).devDependencies["@types/node"]);
  const tarballFiles = readdirSync(tarballs).map((file) => `./${path.relative(project, path.join(tarballs, file)).replace(/\\/g, "/")}`);
  npm(
    ["install", "--no-audit", "--no-fund", ...tarballFiles, ...[...peers].map(([dependency, range]) => `${dependency}@${range}`)],
    project,
  );

  // 4. Source maps: each source is in the installed package.
  for (const { json } of manifests) {
    const installed = path.join(project, "node_modules", json.name);
    const walk = (dir) =>
      readdirSync(dir).flatMap((entry) => {
        const full = path.join(dir, entry);
        return statSync(full).isDirectory() ? walk(full) : [full];
      });
    for (const map of walk(path.join(installed, "dist")).filter((file) => file.endsWith(".map"))) {
      for (const source of readJson(map).sources) {
        try {
          statSync(path.resolve(path.dirname(map), source));
        } catch {
          fail(`${json.name}: ${path.relative(installed, map)} points to ${source}, which is not in the package`);
        }
      }
    }
  }

  // 5. Every entry point imports in Node.
  const specifiers = manifests.flatMap(({ json }) =>
    Object.keys(json.exports)
      .filter((key) => key !== "./package.json")
      .map((key) => (key === "." ? json.name : `${json.name}/${key.slice(2)}`)),
  );
  const importScript = `const failed = [];
for (const specifier of ${JSON.stringify(specifiers)}) {
  try { await import(specifier); } catch (error) { failed.push(specifier + ": " + String(error.message).split("\\n")[0]); }
}
console.log(JSON.stringify(failed));`;
  writeFileSync(path.join(project, "imports.mjs"), importScript);
  const importFailures = JSON.parse(execFileSync(process.execPath, ["imports.mjs"], { cwd: project, encoding: "utf8" }));
  for (const failure of importFailures) fail(`import ${failure}`);

  // 6. Every entry point type-checks in a strict project, without skipLibCheck.
  writeFileSync(
    path.join(project, "index.ts"),
    `${specifiers.map((specifier, index) => `import * as entry${index} from "${specifier}";`).join("\n")}
export const entries = [${specifiers.map((_, index) => `entry${index}`).join(", ")}];
`,
  );
  const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
  for (const moduleResolution of ["bundler", "node16"]) {
    const config = {
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        target: "ES2022",
        lib: ["ES2023", "DOM"],
        jsx: "react-jsx",
        module: moduleResolution === "bundler" ? "ESNext" : "Node16",
        moduleResolution,
        types: ["node"],
      },
      files: ["index.ts"],
    };
    writeFileSync(path.join(project, "tsconfig.json"), JSON.stringify(config, null, 2));
    try {
      execFileSync(process.execPath, [tsc, "-p", "tsconfig.json"], { cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      fail(
        `types do not check with moduleResolution ${moduleResolution}:\n${String(error.stdout).trim().split("\n").slice(0, 15).join("\n")}`,
      );
    }
  }

  if (problems.length > 0) {
    console.error(`The packages are not ready to publish:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log(
      `${manifests.length} packages, ${specifiers.length} entry points: the tarballs install, import and type-check as users get them.`,
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

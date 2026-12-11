// Publishes every workspace package whose version is not on npm yet, in
// dependency order. Used by .github/workflows/release.yml; set DRY_RUN=true to
// only pretend. A package whose version is already published is skipped, so a
// release that bumps only `mutaflow` publishes only `mutaflow`.
import { execFileSync, execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const packages = ["packages/mutaflow", "packages/devtools", "packages/testkit", "packages/eslint-plugin"];
const dryRun = process.env.DRY_RUN === "true";

// npm is a .cmd script on Windows, which only a shell can start. The arguments
// are package names, versions and fixed flags, so joining them is safe.
function npm(args, options) {
  return process.platform === "win32"
    ? execSync(`npm ${args.join(" ")}`, { cwd: root, ...options })
    : execFileSync("npm", args, { cwd: root, ...options });
}

function run(args) {
  return npm(args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function isPublished(name, version) {
  try {
    return run(["view", `${name}@${version}`, "version"]).trim() === version;
  } catch (error) {
    // A package that was never published.
    if (String(error.stderr).includes("E404")) {
      return false;
    }

    throw error;
  }
}

// The public API, the docs and the tarballs are checked before anything is
// published; the packages' prepublishOnly then knows it was done.
execFileSync(process.execPath, [path.join(root, "scripts/check-release.mjs")], { cwd: root, stdio: "inherit" });
process.env.MUTAFLOW_RELEASE_CHECKED = "true";

let published = 0;

for (const dir of packages) {
  const { name, version } = JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8"));

  if (isPublished(name, version)) {
    console.log(`${name}@${version} is already on npm, skipping.`);
    continue;
  }

  // 0.3.0-beta.1 goes to the "next" dist-tag, so `npm install` keeps the stable one.
  const tag = version.includes("-") ? "next" : "latest";
  const args = ["publish", "--workspace", name, "--access", "public", "--tag", tag];

  if (dryRun) {
    args.push("--dry-run");
  }

  console.log(`${dryRun ? "[dry run] " : ""}Publishing ${name}@${version} with tag ${tag}...`);
  npm(args, { stdio: "inherit" });
  published += 1;
}

console.log(published === 0 ? "Nothing to publish." : `${dryRun ? "Would publish" : "Published"} ${published} package(s).`);

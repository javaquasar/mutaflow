// The checks a release must pass, so code and docs cannot drift apart from what
// is published: the public API matches api/, every documented import exists, the
// tarballs install, import and type-check as users get them, and the code
// examples of the docs type-check against them, and what this version writes to
// storage and the wire is frozen in tests/fixtures/wire for later versions to read.
//
// scripts/publish.mjs runs it once before publishing. Each package runs it from
// `prepublishOnly` too, so a hand-run `npm publish` cannot skip it; the variable
// below keeps it from running again for each package of one release.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");

if (process.env.MUTAFLOW_RELEASE_CHECKED === "true") {
  process.exit(0);
}

// What this version writes to storage and the wire, frozen for the later versions to read.
const { version } = JSON.parse(readFileSync(path.join(root, "packages/mutaflow/package.json"), "utf8"));
if (!existsSync(path.join(root, "tests/fixtures/wire", `${version}.json`))) {
  console.error(`tests/fixtures/wire/${version}.json is missing: run npm run wire:fixtures and commit it (see RELEASING.md).`);
  process.exit(1);
}

for (const script of ["api:check", "check:docs", "check:packages", "check:examples"]) {
  console.log(`> npm run ${script}`);
  execSync(`npm run ${script}`, { cwd: root, stdio: "inherit" });
}

console.log("Release checks passed.");

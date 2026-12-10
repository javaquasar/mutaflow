// The checks a release must pass, so code and docs cannot drift apart from what
// is published: the public API matches api/, every documented import exists, the
// tarballs install, import and type-check as users get them, and the code
// examples of the docs type-check against them.
//
// scripts/publish.mjs runs it once before publishing. Each package runs it from
// `prepublishOnly` too, so a hand-run `npm publish` cannot skip it; the variable
// below keeps it from running again for each package of one release.
import { execSync } from "node:child_process";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");

if (process.env.MUTAFLOW_RELEASE_CHECKED === "true") {
  process.exit(0);
}

for (const script of ["api:check", "check:docs", "check:packages", "check:examples"]) {
  console.log(`> npm run ${script}`);
  execSync(`npm run ${script}`, { cwd: root, stdio: "inherit" });
}

console.log("Release checks passed.");

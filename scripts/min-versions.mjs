// Prints the lowest version each peer dependency of the packages allows, as
// npm install arguments: `react@19.0.0 react-dom@19.0.0 swr@2.3.0 …`. CI
// installs them and runs the tests, so a range never promises a version
// nobody tested. react-dom goes with react.
//
//   npm install --no-save $(node scripts/min-versions.mjs)
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import semver from "semver";

const root = path.join(import.meta.dirname, "..");
const manifests = readdirSync(path.join(root, "packages")).map((name) =>
  JSON.parse(readFileSync(path.join(root, "packages", name, "package.json"), "utf8")),
);
const local = new Set(manifests.map((manifest) => manifest.name));
const lowest = new Map();

for (const manifest of manifests) {
  for (const [dependency, range] of Object.entries(manifest.peerDependencies ?? {})) {
    if (local.has(dependency)) continue;
    const version = semver.minVersion(range)?.version;
    if (!version) throw new Error(`${manifest.name}: no lowest version for ${dependency}@${range}`);
    // Two packages that both need it: the higher of their lowest versions.
    if (!lowest.has(dependency) || semver.gt(version, lowest.get(dependency))) lowest.set(dependency, version);
  }
}
if (lowest.has("react")) lowest.set("react-dom", lowest.get("react"));

console.log([...lowest].map(([dependency, version]) => `${dependency}@${version}`).join(" "));

// Runs the tests of `npm test` with coverage of the package sources, and fails
// when it drops under the thresholds below. Expects `npm run build` first: the
// tests import dist, and the source maps lead back to packages/*/src.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Raise them as tests are added; never lower them to make a change pass.
const thresholds = { lines: 95, branches: 91.5, functions: 94 };

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const files = scripts.test.split("node --test ")[1].trim().split(/\s+/);

const result = spawnSync(
  process.execPath,
  [
    "--enable-source-maps",
    "--test",
    "--experimental-test-coverage",
    // Both: the source maps of dist lead to src, and the filter sees either.
    "--test-coverage-include=packages/*/src/**",
    "--test-coverage-include=packages/*/dist/**",
    `--test-coverage-lines=${thresholds.lines}`,
    `--test-coverage-branches=${thresholds.branches}`,
    `--test-coverage-functions=${thresholds.functions}`,
    "scripts/run-tests.mjs",
    ...files,
  ],
  { stdio: "inherit" },
);

process.exit(result.status ?? 1);

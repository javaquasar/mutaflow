// The tests Stryker runs for each mutant (stryker.config.mjs): the node:test
// suites of the core, with fewer property cases so that a mutant takes seconds.
// Not tests/replay.test.mjs: Stryker's sandbox links node_modules to the
// repository, so @mutaflow/testkit would load the mutaflow outside the sandbox.
import { spawnSync } from "node:child_process";

const files = [
  "core",
  "layers",
  "scenarios",
  "properties",
  "temp-ids",
  "faults",
  "outbox",
  "outbox-optimistic",
  "outbox-edges",
  "core-units",
  "tabs",
  "conflicts",
  "merge",
  "coalesce-batch",
  "wire-compat",
].map((name) => `tests/${name}.test.mjs`);

const result = spawnSync(process.execPath, ["--test", "--test-reporter=dot", ...files], {
  stdio: "inherit",
  env: { ...process.env, PROPERTY_RUNS: process.env.PROPERTY_RUNS ?? "20" },
});
process.exit(result.status ?? 1);

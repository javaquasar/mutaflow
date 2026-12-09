// Tree-shaking and bundle budgets: an app pays only for what it imports.
// `npm run size` checks the budgets in CI; these tests check the checks.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { measure, SCENARIOS } from "../scripts/bundle-size.mjs";

const budgets = JSON.parse(readFileSync(new URL("../scripts/bundle-budget.json", import.meta.url), "utf8"));
const packages = ["mutaflow", "devtools", "testkit", "eslint-plugin"];

test("every package is marked free of side effects, so bundlers can drop unused modules", () => {
  for (const name of packages) {
    const manifest = JSON.parse(readFileSync(new URL(`../packages/${name}/package.json`, import.meta.url), "utf8"));
    assert.equal(manifest.sideEffects, false, name);
  }
});

test("every scenario has a budget", () => {
  assert.deepEqual(Object.keys(budgets).sort(), SCENARIOS.map((scenario) => scenario.name).sort());
});

test("imports leave out the modules they do not use", async () => {
  for (const scenario of SCENARIOS) {
    const { text } = await measure(scenario);
    for (const marker of scenario.excludes) {
      assert.ok(!text.includes(marker), `${scenario.name} contains "${marker}"`);
    }
  }
});

test("the markers are real: the modules they stand for contain them", async () => {
  const markers = new Set(SCENARIOS.flatMap((scenario) => scenario.excludes));
  const { text: everything } = await measure({ code: `export * from "mutaflow"; export * from "mutaflow/next"; export * from "mutaflow/outbox";` });

  for (const marker of markers) {
    assert.ok(everything.includes(marker), `"${marker}" is not in any module: the check could not fail`);
  }
});

test("a small import is a fraction of the whole package", async () => {
  const core = await measure(SCENARIOS.find((scenario) => scenario.name.startsWith("core")));
  const everything = await measure(SCENARIOS.find((scenario) => scenario.name === "everything in mutaflow"));

  assert.ok(core.gzip < everything.gzip * 0.7, `core ${core.gzip} B vs everything ${everything.gzip} B`);
  assert.ok(core.gzip <= budgets[SCENARIOS[0].name]);
});

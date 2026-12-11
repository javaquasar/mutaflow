// Tree-shaking and bundle budgets: an app pays only for what it imports.
// `npm run size` checks the budgets in CI; these tests check the checks.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bundleWithRollup, currentReadmeTable, measure, readmeTable, SCENARIOS } from "../scripts/bundle-size.mjs";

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
  const { text: everything } = await measure({
    code: `export * from "mutaflow"; export * from "mutaflow/next"; export * from "mutaflow/outbox";`,
  });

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

test("Rollup (Vite's production bundler) leaves out the same modules", async () => {
  for (const scenario of SCENARIOS.filter((item) => item.excludes.length > 0)) {
    const text = await bundleWithRollup(scenario);
    for (const marker of scenario.excludes) {
      assert.ok(!text.includes(marker), `${scenario.name} contains "${marker}" with Rollup`);
    }
  }

  // And the markers are there when the modules are imported, so this could fail.
  const everything = await bundleWithRollup({
    code: `export * from "mutaflow"; export * from "mutaflow/next"; export * from "mutaflow/outbox";`,
  });
  for (const marker of new Set(SCENARIOS.flatMap((scenario) => scenario.excludes))) {
    assert.ok(everything.includes(marker), `"${marker}" is not in the Rollup bundle of everything`);
  }
});

test("the size table in the README is the measured one (npm run size -- --readme)", async () => {
  const sizes = new Map();
  for (const scenario of SCENARIOS.filter((item) => item.readme)) sizes.set(scenario.name, (await measure(scenario)).gzip);
  assert.equal(currentReadmeTable(), readmeTable(sizes), "run npm run size -- --readme");
});

test("the README table reads the same with Windows line ends", () => {
  const table = readmeTable(new Map([[SCENARIOS[0].name, 5000]]));
  const readme = `# Title\n\n${table}\n\nMore.\n`;
  assert.equal(currentReadmeTable(readme.replace(/\n/g, "\r\n")), table);
});

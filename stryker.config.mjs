// Mutation testing: Stryker changes the code of the core one small way at a
// time (a > for a >=, a removed call, a flipped condition) and runs the tests.
// A change no test notices is a "surviving mutant": code whose behavior the
// tests do not pin. It mutates the built JavaScript in dist, which tsc writes
// line for line from src, so no build is needed per mutant.
//
//   npm run build && npm run test:mutation
//
// The report is in reports/mutation/index.html. CI runs it weekly
// (.github/workflows/mutation.yml); it takes a while.
/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
export default {
  testRunner: "command",
  commandRunner: { command: "node scripts/mutation-tests.mjs" },
  mutate: ["packages/mutaflow/dist/core/*.js", "packages/mutaflow/dist/outbox.js", "packages/mutaflow/dist/tabs.js"],
  ignorePatterns: [".claude", "examples", "website", "reports", "coverage", "test-results", "playwright-report", "api", "docs"],
  coverageAnalysis: "off",
  concurrency: 6,
  // The tests take a few seconds, longer with several runs at once; a mutant
  // that makes them hang (a run that never ends) is stopped after this.
  timeoutMS: 20_000,
  reporters: ["progress", "clear-text", "html", "json"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  // The run fails below `break`: raise it as the score goes up.
  thresholds: { high: 85, low: 70, break: 60 },
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
};

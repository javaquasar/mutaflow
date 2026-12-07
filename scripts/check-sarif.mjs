// Fails when a SARIF report (from CodeQL) has a finding of medium severity or
// higher, or an error-level finding without a severity.
//
//   node scripts/check-sarif.mjs <directory or file> [--min-severity 4.0]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const target = args.find((arg) => !arg.startsWith("--"));
const minIndex = args.indexOf("--min-severity");
const minSeverity = minIndex >= 0 ? Number(args[minIndex + 1]) : 4.0;

if (!target) {
  console.error("Usage: node scripts/check-sarif.mjs <directory or file> [--min-severity 4.0]");
  process.exit(2);
}

const files = statSync(target).isDirectory()
  ? readdirSync(target).filter((name) => name.endsWith(".sarif")).map((name) => join(target, name))
  : [target];

if (files.length === 0) {
  console.error(`No SARIF files in ${target}: the scan did not produce results.`);
  process.exit(2);
}

let blocking = 0;
let reported = 0;

for (const file of files) {
  const sarif = JSON.parse(readFileSync(file, "utf8"));

  for (const run of sarif.runs ?? []) {
    const rules = new Map();

    for (const component of [run.tool?.driver, ...(run.tool?.extensions ?? [])]) {
      for (const rule of component?.rules ?? []) {
        rules.set(rule.id, rule);
      }
    }

    for (const result of run.results ?? []) {
      // Suppressed in code or dismissed: not a finding.
      if ((result.suppressions ?? []).length > 0) {
        continue;
      }

      reported += 1;
      const rule = rules.get(result.ruleId) ?? {};
      const severity = Number(rule.properties?.["security-severity"]);
      const level = result.level ?? rule.defaultConfiguration?.level ?? "warning";
      const location = result.locations?.[0]?.physicalLocation;
      const where = location
        ? `${location.artifactLocation?.uri}:${location.region?.startLine ?? "?"}`
        : "unknown location";
      const blocks = Number.isFinite(severity) ? severity >= minSeverity : level === "error";
      const label = Number.isFinite(severity) ? `severity ${severity}` : `level ${level}`;
      const line = `${result.ruleId} (${label}) at ${where}: ${result.message?.text ?? ""}`;

      if (blocks) {
        blocking += 1;
        console.log(`::error::${line}`);
      } else {
        console.log(`::warning::${line}`);
      }
    }
  }
}

console.log(`${reported} finding(s), ${blocking} at or above severity ${minSeverity}.`);
process.exit(blocking > 0 ? 1 : 0);

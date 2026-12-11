import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { InvalidateEntry } from "mutaflow";

import { checkContractCoverage, type ContractCoverageReport, type CoverageMutation } from "./index.js";

/** What `mutaflow.contracts.mjs` exports (as default, or a function that returns it). */
export type ContractConfig = {
  /** The cache tags and paths of each read, by a name for the report. */
  reads: Record<string, InvalidateEntry[]>;
  /** The mutations, each with a sample input and result to resolve its contract. */
  mutations: CoverageMutation[];
  /** Known exceptions that do not fail the check. */
  allow?: { staleReads?: string[]; unusedInvalidations?: boolean; silentMutations?: string[] };
};

export type ContractCliIo = {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
};

const DEFAULT_CONFIGS = ["mutaflow.contracts.mjs", "mutaflow.contracts.js"];

const USAGE = `Usage: mutaflow-contracts [config] [--markdown] [--json]

Prints which reads each mutation refreshes, and fails (exit 1) when a read
is never refreshed, an invalidation reaches no read, or a mutation
invalidates nothing.

  config      A module whose default export is { reads, mutations, allow? }
              (or a function returning it). Default: mutaflow.contracts.mjs
  --markdown  Print the matrix as a Markdown table, e.g. for a PR comment.
  --json      Print the report as JSON.
`;

/** The read × mutation matrix as aligned text. */
export function formatCoverageMatrix(report: ContractCoverageReport): string {
  const mutations = report.mutations.map((mutation) => mutation.name);
  const readWidth = Math.max(4, ...report.reads.map((read) => read.name.length));
  const header = ["Read".padEnd(readWidth), ...mutations].join("  ");
  const rows = report.reads.map((read) =>
    [
      read.name.padEnd(readWidth),
      ...report.mutations.map((mutation) => (mutation.refreshes.includes(read.name) ? "✓" : "·").padEnd(mutation.name.length)),
    ]
      .join("  ")
      .trimEnd(),
  );

  return [header, "-".repeat(header.length), ...rows].join("\n");
}

/** The problems that fail the check, after the allowed exceptions. */
export function coverageProblems(report: ContractCoverageReport, allow: ContractConfig["allow"] = {}): string[] {
  const problems: string[] = [];

  for (const read of report.staleReads.filter((name) => !allow.staleReads?.includes(name))) {
    problems.push(`no mutation refreshes the read "${read}"`);
  }

  if (!allow.unusedInvalidations) {
    for (const { mutation, entry } of report.unusedInvalidations) {
      problems.push(`${mutation} invalidates ${entry.kind} "${entry.value}", which no read uses`);
    }
  }

  for (const mutation of report.silentMutations.filter((name) => !allow.silentMutations?.includes(name))) {
    problems.push(`${mutation} invalidates nothing`);
  }

  return problems;
}

/**
 * Runs the contract check of `mutaflow-contracts` and returns the exit code:
 * 0 when every read is covered, 1 when there are gaps, 2 when the config
 * cannot be loaded.
 */
export async function runContractCli(args: string[], io: ContractCliIo): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout(USAGE);
    return 0;
  }

  const format = args.includes("--json") ? "json" : args.includes("--markdown") ? "markdown" : "text";
  const file = args.find((arg) => !arg.startsWith("--")) ?? DEFAULT_CONFIGS.find((name) => existsSync(resolve(io.cwd, name)));

  if (!file) {
    io.stderr(`mutaflow-contracts: no config. Create mutaflow.contracts.mjs or pass a path.\n\n${USAGE}`);
    return 2;
  }

  let config: ContractConfig;

  try {
    const loaded = (await import(pathToFileURL(resolve(io.cwd, file)).href)) as { default?: unknown };
    const value = typeof loaded.default === "function" ? await (loaded.default as () => unknown)() : loaded.default;
    config = value as ContractConfig;

    if (!config || typeof config.reads !== "object" || !Array.isArray(config.mutations)) {
      throw new Error("the default export must be { reads, mutations }");
    }
  } catch (error) {
    io.stderr(`mutaflow-contracts: cannot load ${file}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }

  const report = checkContractCoverage({ reads: config.reads, mutations: config.mutations });
  const problems = coverageProblems(report, config.allow);

  if (format === "json") {
    io.stdout(
      `${JSON.stringify(
        {
          reads: report.reads,
          mutations: report.mutations,
          staleReads: report.staleReads,
          unusedInvalidations: report.unusedInvalidations,
          silentMutations: report.silentMutations,
          problems,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    io.stdout(`${format === "markdown" ? report.toMarkdown() : formatCoverageMatrix(report)}\n`);

    if (problems.length > 0) {
      io.stdout(
        `\n${problems.length} gap${problems.length === 1 ? "" : "s"} in the cache contract:\n${problems.map((problem) => `  - ${problem}`).join("\n")}\n`,
      );
    } else {
      io.stdout(`\nEvery read is refreshed by a mutation (${report.reads.length} reads, ${report.mutations.length} mutations).\n`);
    }
  }

  return problems.length > 0 ? 1 : 0;
}

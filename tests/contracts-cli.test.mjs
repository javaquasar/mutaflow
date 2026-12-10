// mutaflow-contracts: the read × mutation matrix of an app, failing CI on gaps.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { runContractCli } from "../packages/testkit/dist/contracts-cli.js";

const nextUrl = pathToFileURL(resolve("packages/mutaflow/dist/next.js")).href;
const cliPath = resolve("packages/testkit/dist/cli.js");

function workspace(files) {
  const dir = mkdtempSync(join(tmpdir(), "mutaflow-contracts-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

const config = (extra = "") => `
import { consistency, defineMutation, tags } from ${JSON.stringify(nextUrl)};

const createTodo = defineMutation({ name: "createTodo", consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.list(), tags.todos.byId(result.id)] }) });
const renameTodo = defineMutation({ name: "renameTodo", consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.byId(result.id)] }) });
${extra}
export default {
  reads: {
    "todo list": [tags.todos.list()],
    "todo page": [tags.todos.byId("t1")],
    ${extra ? `"stats": [tags.stats()],` : ""}
  },
  mutations: [
    { mutation: createTodo, input: { title: "x" }, result: { id: "t1" } },
    { mutation: renameTodo, input: { id: "t1", title: "y" }, result: { id: "t1" } },
    ${extra ? `{ mutation: archiveTodo, input: { id: "t1" }, result: { id: "t1" } },` : ""}
  ],
};
`;

function capture() {
  const out = [];
  const err = [];
  return { out, err, io: (cwd) => ({ cwd, stdout: (text) => out.push(text), stderr: (text) => err.push(text) }) };
}

test("prints the matrix and exits 0 when every read is refreshed", async () => {
  const dir = workspace({ "mutaflow.contracts.mjs": config() });
  const { out, io } = capture();

  try {
    assert.equal(await runContractCli([], io(dir)), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const text = out.join("");
  assert.match(text, /Read\s+createTodo\s+renameTodo/);
  assert.match(text, /todo list\s+✓\s+·/);
  assert.match(text, /todo page\s+✓\s+✓/);
  assert.match(text, /Every read is refreshed by a mutation \(2 reads, 2 mutations\)/);
});

test("exits 1 and lists the gaps: a read nothing refreshes and an invalidation no read uses", async () => {
  const extra = `const archiveTodo = defineMutation({ name: "archiveTodo", consistency: () => consistency.immediate({ tags: [tags.todos.archive()] }) });\nconst noop = 1;`;
  const dir = workspace({
    "contracts.mjs": config(extra)
      .replace("export default {", "export default async () => ({")
      .replace(/};\s*$/, "});\n"),
  });
  const { out, io } = capture();

  try {
    assert.equal(await runContractCli(["contracts.mjs"], io(dir)), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const text = out.join("");
  assert.match(text, /2 gaps in the cache contract/);
  assert.match(text, /no mutation refreshes the read "stats"/);
  assert.match(text, /archiveTodo invalidates tag "todos.archive", which no read uses/);
});

test("--markdown and --json; allow turns a known gap off", async () => {
  const dir = workspace({
    "mutaflow.contracts.mjs": config().replace("export default {", 'export default {\n  allow: { staleReads: ["todo list"] },'),
  });
  const markdown = capture();
  const json = capture();

  try {
    assert.equal(await runContractCli(["--markdown"], markdown.io(dir)), 0);
    assert.equal(await runContractCli(["--json"], json.io(dir)), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  assert.match(markdown.out.join(""), /^\| Read \| createTodo \| renameTodo \|/);
  const report = JSON.parse(json.out.join(""));
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.reads.find((read) => read.name === "todo page").refreshedBy, ["createTodo", "renameTodo"]);
});

test("exits 2 without a config or with a broken one", async () => {
  const empty = workspace({});
  const broken = workspace({ "mutaflow.contracts.mjs": "export default { reads: {} };" });
  const missing = capture();
  const invalid = capture();

  try {
    assert.equal(await runContractCli([], missing.io(empty)), 2);
    assert.equal(await runContractCli([], invalid.io(broken)), 2);
  } finally {
    rmSync(empty, { recursive: true, force: true });
    rmSync(broken, { recursive: true, force: true });
  }

  assert.match(missing.err.join(""), /no config/);
  assert.match(invalid.err.join(""), /must be \{ reads, mutations \}/);
});

test("the bin runs as a process and sets the exit code", async () => {
  const dir = workspace({
    "mutaflow.contracts.mjs": config().replace(
      `"todo list": [tags.todos.list()],`,
      `"todo list": [tags.todos.list()],\n    "orphan": [tags.orphan()],`,
    ),
  });

  try {
    await assert.rejects(promisify(execFile)(process.execPath, [cliPath], { cwd: dir }), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /no mutation refreshes the read "orphan"/);
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

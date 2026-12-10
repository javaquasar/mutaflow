// The cache contract as a whole: typed tags for reads, and a check that every
// read is refreshed by some mutation and every invalidation reaches a read.
import test from "node:test";
import assert from "node:assert/strict";

import { createFlow } from "../packages/mutaflow/dist/index.js";
import {
  cacheTags,
  consistency,
  createInvalidationRegistry,
  defineMutation,
  definePaths,
  defineTags,
} from "../packages/mutaflow/dist/next.js";
import { checkContractCoverage, expectContractCoverage } from "../packages/testkit/dist/index.js";

const todos = createInvalidationRegistry({
  tags: defineTags((tags) => ({ todos: { list: () => tags.todos.list(), byId: (id) => tags.todos.byId(id) } })),
  paths: definePaths((paths) => ({ todos: { byId: (id) => paths.todos(id) } })),
});

const createTodo = defineMutation({
  name: "createTodo",
  consistency: ({ result }) => consistency.immediate({ tags: [todos.tags.todos.list(), todos.tags.todos.byId(result.id)] }),
});
const renameTodo = defineMutation({
  name: "renameTodo",
  consistency: ({ result }) =>
    consistency.immediate({
      tags: [todos.tags.todos.byId(result.id)],
      paths: [todos.paths.todos.byId(result.id)],
    }),
});

const reads = {
  "todo list": [todos.tags.todos.list()],
  "todo page": [todos.tags.todos.byId("t1"), todos.paths.todos.byId("t1")],
};

test("cacheTags gives a read the same strings the mutations invalidate", () => {
  assert.deepEqual(cacheTags(todos.tags.todos.list(), todos.tags.todos.byId("t1")), ["todos.list", "todos.byId.t1"]);
  assert.throws(() => cacheTags(todos.paths.todos.byId("t1")), /is a path, not a cache tag/);
});

test("the report maps each read to the mutations that refresh it", () => {
  const report = checkContractCoverage({
    reads,
    mutations: [
      { mutation: createTodo, input: { title: "x" }, result: { id: "t1" } },
      { mutation: renameTodo, input: { id: "t1", title: "y" }, result: { id: "t1" } },
    ],
  });

  assert.deepEqual(
    report.reads.map((read) => [read.name, read.refreshedBy]),
    [
      ["todo list", ["createTodo"]],
      ["todo page", ["createTodo", "renameTodo"]],
    ],
  );
  assert.deepEqual(
    report.mutations.map((mutation) => [mutation.name, mutation.refreshes]),
    [
      ["createTodo", ["todo list", "todo page"]],
      ["renameTodo", ["todo page"]],
    ],
  );
  assert.deepEqual(report.staleReads, []);
  assert.deepEqual(report.unusedInvalidations, []);
  assert.doesNotThrow(() => expectContractCoverage(report));
  assert.equal(
    report.toMarkdown(),
    ["| Read | createTodo | renameTodo |", "|---|:-:|:-:|", "| todo list | ✓ |  |", "| todo page | ✓ | ✓ |"].join("\n"),
  );
});

test("a read no mutation refreshes is reported as stale", () => {
  const report = checkContractCoverage({
    reads: { ...reads, "todo count": [{ kind: "tag", value: "todos.count" }] },
    mutations: [{ mutation: createTodo, input: {}, result: { id: "t1" } }],
  });

  assert.deepEqual(report.staleReads, ["todo count"]);
  assert.throws(() => expectContractCoverage(report), /no mutation refreshes the read "todo count"/);
  assert.doesNotThrow(() => expectContractCoverage(report, { staleReads: ["todo count"] }));
});

test("a typo in a tag shows up as an invalidation no read uses", () => {
  const typo = defineMutation({
    name: "deleteTodo",
    consistency: () => consistency.immediate({ tags: [{ kind: "tag", value: "todo.list" }] }),
  });

  const report = checkContractCoverage({
    reads,
    mutations: [
      { mutation: createTodo, input: {}, result: { id: "t1" } },
      { mutation: typo, input: { id: "t1" }, result: { id: "t1" } },
    ],
  });

  assert.deepEqual(report.unusedInvalidations, [{ mutation: "deleteTodo", entry: { kind: "tag", value: "todo.list" } }]);
  assert.throws(() => expectContractCoverage(report), /deleteTodo invalidates tag "todo.list", which no read uses/);
  assert.doesNotThrow(() => expectContractCoverage(report, { unusedInvalidations: true }));
});

test("a mutation that invalidates nothing is reported, and flows and bare contracts count too", () => {
  const flow = createFlow({ name: "toggleFlow", action: async () => {}, invalidate: [todos.tags.todos.list()] });

  const report = checkContractCoverage({
    reads,
    mutations: [
      { flow, input: {}, result: {} },
      {
        name: "markAllDone",
        contract: { invalidate: ({ input }) => input.ids.map((id) => todos.tags.todos.byId(id)) },
        input: { ids: ["t1"] },
        result: null,
      },
      { name: "logOnly", contract: {}, input: {}, result: null },
    ],
  });

  assert.deepEqual(
    report.mutations.map((mutation) => mutation.name),
    ["toggleFlow", "markAllDone", "logOnly"],
  );
  assert.deepEqual(report.reads.find((read) => read.name === "todo page").refreshedBy, ["markAllDone"]);
  assert.deepEqual(report.silentMutations, ["logOnly"]);
  assert.throws(() => expectContractCoverage(report), /logOnly invalidates nothing/);
  assert.doesNotThrow(() => expectContractCoverage(report, { silentMutations: ["logOnly"] }));
});

test("the failure message lists every problem and the matrix", () => {
  const report = checkContractCoverage({
    reads: { "a | b": [{ kind: "tag", value: "x" }] },
    mutations: [{ name: "m", contract: {}, input: {}, result: {} }],
  });

  assert.throws(
    () => expectContractCoverage(report),
    (error) => {
      assert.match(error.message, /no mutation refreshes the read "a \| b"/);
      assert.match(error.message, /m invalidates nothing/);
      assert.match(error.message, /\| a \\\| b \|/);
      return true;
    },
  );
});

test("the Markdown table escapes pipes and backslashes in names", () => {
  const report = checkContractCoverage({
    reads: { ["a|b " + "\\"]: [{ kind: "tag", value: "x" }] },
    mutations: [{ name: String.raw`save\|it`, contract: { invalidate: [{ kind: "tag", value: "x" }] }, input: {}, result: {} }],
  });

  // A backslash before a pipe is escaped too, so the pipe stays escaped.
  assert.equal(report.toMarkdown(), [String.raw`| Read | save\\\|it |`, "|---|:-:|", String.raw`| a\|b \\ | ✓ |`].join("\n"));
});

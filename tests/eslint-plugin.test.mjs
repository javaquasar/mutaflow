// The ESLint rules, on JavaScript and on TypeScript.
import test from "node:test";
import assert from "node:assert/strict";

import { Linter, RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";

import mutaflow from "../packages/eslint-plugin/dist/index.js";

RuleTester.describe = (name, fn) => fn();
RuleTester.it = (name, fn) => fn();
RuleTester.itOnly = RuleTester.it;

const js = new RuleTester({ languageOptions: { ecmaVersion: 2024, sourceType: "module" } });
const ts = new RuleTester({ languageOptions: { parser: tsParser, sourceType: "module" } });

test('server-action-contract: exported actions in a "use server" module need a contract', () => {
  const rule = mutaflow.rules["server-action-contract"];
  const valid = [
    `"use server";\nexport const renameTodoAction = createMutationAction(renameTodo, handler, cache, { idempotency });`,
    `"use server";\nexport const batch = mutaflow.createBatchAction({ renameTodo: renameTodoAction });`,
    `"use server";\nexport const ping = withFlowContract({}, async () => 1, {}, { idempotency });`,
    // Not a server module: any function is fine.
    `export async function helper() { return 1; }`,
    // A directive later than the first statements does not count.
    `const x = 1;\n"use server";\nexport async function helper() {}`,
    { code: `"use server";\nexport async function signOut() {}`, options: [{ allow: ["signOut"] }] },
    { code: `"use server";\nexport const save = safeAction(async () => 1);`, options: [{ wrappers: ["safeAction"] }] },
    `"use server";\nexport const LIMIT = 10;`,
  ];

  js.run("server-action-contract", rule, {
    valid,
    invalid: [
      {
        code: `"use server";\nexport async function renameTodo(input) { await db.save(input); }`,
        errors: [{ messageId: "missing", data: { name: "renameTodo" } }],
      },
      { code: `"use strict";\n"use server";\nexport const deleteTodo = async (id) => db.delete(id);`, errors: [{ messageId: "missing" }] },
      { code: `"use server";\nexport default async function () {}`, errors: [{ messageId: "missing", data: { name: "default" } }] },
    ],
  });

  ts.run("server-action-contract (TypeScript)", rule, {
    valid: [`"use server";\nexport const renameTodoAction = createMutationAction(renameTodo, handler, cache) satisfies Action;`],
    invalid: [
      {
        code: `"use server";\nexport const rename = (async (input: { id: string }) => input) as Action;`,
        errors: [{ messageId: "missing" }],
      },
    ],
  });
});

test("idempotent-writes: server writes need idempotency or a precondition", () => {
  const rule = mutaflow.rules["idempotent-writes"];

  js.run("idempotent-writes", rule, {
    valid: [
      `createMutationAction(renameTodo, handler, cache, { idempotency: { store } });`,
      `createMutationAction(renameTodo, handler, cache, { precondition: { current } });`,
      `withFlowContract(contract, handler, cache, { "idempotency": { store } });`,
      `createMutationHandler(renameTodo, handler, { idempotency: { store } });`,
      `createMutationAction(renameTodo, handler, cache, options);`, // not an object literal: not checked
      `createMutationAction(renameTodo, handler, cache, { ...shared });`,
      { code: `createMutationAction(signOut, handler, cache);`, options: [{ allow: ["signOut"] }] },
    ],
    invalid: [
      {
        code: `createMutationAction(renameTodo, handler, cache);`,
        errors: [{ messageId: "missing", data: { wrapper: "createMutationAction" } }],
      },
      {
        code: `server.withFlowContract(contract, handler, cache, { tracer });`,
        errors: [{ messageId: "missing", data: { wrapper: "withFlowContract" } }],
      },
      { code: `createMutationHandler(renameTodo, handler, { authorize });`, errors: [{ messageId: "missing" }] },
    ],
  });
});

test("no-string-tags: tags come from the registry", () => {
  const rule = mutaflow.rules["no-string-tags"];

  ts.run("no-string-tags", rule, {
    valid: [
      `cacheTag(...cacheTags(tags.todos.list()));`,
      `revalidateTag(tag);`,
      `const entry = { kind: "path", value: "/todos" };`,
      `const entry = { kind: "tag", value: tagFor(id) };`,
      `const tags = defineTags((tag) => ({ todos: { list: () => tag.todos.list() } }));`,
    ],
    invalid: [
      { code: `revalidateTag("todos");`, errors: [{ messageId: "call", data: { fn: "revalidateTag" } }] },
      { code: "cacheTag(`todo:${id}`);", errors: [{ messageId: "call", data: { fn: "cacheTag" } }] },
      { code: `next.updateTag("todos" as const);`, errors: [{ messageId: "call" }] },
      { code: `const contract = { invalidate: [{ kind: "tag", value: "todos" }] };`, errors: [{ messageId: "entry" }] },
    ],
  });
});

test("flow-name: createFlow needs a stable string name", () => {
  const rule = mutaflow.rules["flow-name"];

  js.run("flow-name", rule, {
    valid: [
      `createFlow({ name: "renameTodo", action });`,
      "createFlow({ name: `renameTodo`, action });",
      `createFlow({ ...base, action });`,
      `createFlow(config);`,
      `defineMutation({ name: "renameTodo" });`,
    ],
    invalid: [
      { code: `createFlow({ action });`, errors: [{ messageId: "missing" }] },
      { code: `createFlow({ name: action.name, action });`, errors: [{ messageId: "unstable" }] },
      { code: "createFlow({ name: `rename-${Date.now()}`, action });", errors: [{ messageId: "unstable" }] },
      { code: `createFlow({ name: "", action });`, errors: [{ messageId: "unstable" }] },
    ],
  });
});

test("the recommended config turns the rules on in a flat config", () => {
  const linter = new Linter({ configType: "flat" });
  const messages = linter.verify(
    `"use server";\nexport async function renameTodo() {}\nexport const deleteTodoAction = createMutationAction(deleteTodo, handler, cache);\nrevalidateTag("todos");\ncreateFlow({ action });`,
    [{ files: ["**/*.js"], ...mutaflow.configs.recommended }],
    "actions.js",
  );

  assert.deepEqual(
    messages.map((message) => [message.ruleId, message.severity]),
    [
      ["mutaflow/server-action-contract", 2],
      ["mutaflow/idempotent-writes", 2],
      ["mutaflow/no-string-tags", 1],
      ["mutaflow/flow-name", 2],
    ],
  );
  assert.equal(mutaflow.meta.name, "@mutaflow/eslint-plugin");
  for (const rule of Object.values(mutaflow.rules)) {
    assert.match(rule.meta.docs.url, /packages\/eslint-plugin#/);
  }
});

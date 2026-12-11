// The code examples of the documentation type-check against the built
// packages (scripts/check-doc-examples.mjs), and the check catches what it
// is there to catch.
import test from "node:test";
import assert from "node:assert/strict";

import { checkDocExamples, codeBlocks } from "../scripts/check-doc-examples.mjs";

const doc = (code, lang = "ts") => ({ rel: "doc.md", text: `# Doc\n\nText.\n\n\`\`\`${lang}\n${code}\n\`\`\`\n` });

test("every code example of the documentation type-checks", () => {
  const { problems, checked } = checkDocExamples();
  assert.deepEqual(problems, []);
  assert.ok(checked > 60, `${checked} examples checked`);
});

test("the check catches a wrong option, a wrong type, a missing export and a missing entry point, at their lines", () => {
  const { problems } = checkDocExamples([
    doc(`import { createFlow } from "mutaflow";
export const flow = createFlow({
  name: "save",
  action: async (input: { id: string }) => input.id,
  concurrency: { mode: "lates" },
});`),
    doc(`const store = createResourceStore({ count: 0 });
const count: string = store.pendingLayers("count");`),
    doc(`import { createFlo } from "mutaflow";`),
    doc(`import { createFlow } from "mutaflow/nope";`),
  ]);
  assert.equal(problems.length, 4, problems.join("\n"));
  assert.match(problems[0], /^doc\.md:10: TS2820 .*"lates"/);
  assert.match(problems[1], /^doc\.md:7: TS2322 .*number.*string/);
  assert.match(problems[2], /^doc\.md:6: TS2724 .*createFlo/);
  assert.match(problems[3], /^doc\.md:6: TS2307 .*mutaflow\/nope/);
});

test("an excerpt may use names and modules from the text around it, and the rest is still checked", () => {
  const ok = checkDocExamples([
    doc(`import { db } from "@/lib/db";
import * as Sentry from "@sentry/nextjs";
export const toggleTodoFlow = createFlow({
  name: "toggleTodo",
  action: toggleTodoAction,
  optimistic: { target: "todos", apply: (todos, input) => todos.map((todo: Todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)) },
});
await db.todo.update(Sentry);`),
  ]);
  assert.deepEqual(ok.problems, []);

  // The name from outside is any, but what mutaflow gives back is checked.
  const wrong = checkDocExamples([doc(`const flow = createFlow({ name: "x", action: toggleTodoAction });\nflow.nothing();`)]);
  assert.equal(wrong.problems.length, 1);
  assert.match(wrong.problems[0], /TS2339 .*nothing/);
});

test("ts nocheck blocks and historical documents are skipped, and only ts and tsx blocks are read", () => {
  assert.deepEqual(
    codeBlocks("```ts nocheck\nnot code\n```\n```js\nalso skipped\n```\n```tsx\nconst a = <div />;\n```").map((block) => [
      block.lang,
      block.nocheck,
    ]),
    [
      ["ts", true],
      ["tsx", false],
    ],
  );
  const skipped = checkDocExamples([
    doc("not code at all", "ts nocheck"),
    { rel: "old.md", text: "<!-- check-doc-examples: skip -->\n```ts\nnot code at all\n```\n" },
  ]);
  assert.deepEqual(skipped, { problems: [], checked: 0, skipped: 1 });
});

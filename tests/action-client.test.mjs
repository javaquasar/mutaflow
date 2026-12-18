// createActionClient: what the server actions of an app share, declared once.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure } from "../packages/mutaflow/dist/index.js";
import { consistency, defineMutation, tags } from "../packages/mutaflow/dist/next.js";
import { createActionClient } from "../packages/mutaflow/dist/next/server.js";

const idSchema = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => (typeof value?.id === "string" ? { value } : { issues: [{ message: "id is required", path: ["id"] }] }),
  },
};
const deleteTodo = defineMutation({
  name: "deleteTodo",
  input: idSchema,
  consistency: ({ input }) => consistency.immediate({ tags: [tags.todos.byId(input.id)] }),
});
const renameTodo = defineMutation({ name: "renameTodo", input: idSchema });
const users = { alice: { id: "u1", admin: false }, root: { id: "u0", admin: true } };

function setup() {
  const log = [];
  const entries = [];
  const base = createActionClient({
    cache: { revalidateTag: (tag) => log.push(`revalidate ${tag}`), updateTag: (tag) => log.push(`update ${tag}`) },
    audit: { write: (entry) => entries.push(entry), actor: () => undefined },
  });
  const userAction = base.extend({
    ctx: (_none, context) => (users[context?.who] ? { user: users[context.who] } : actionFailure({ code: "unauthorized" })),
    audit: { write: (entry) => entries.push(entry), actor: ({ user }) => user.id },
  });
  const adminAction = userAction.extend({
    ctx: (ctx) => (ctx.user.admin ? { ...ctx, admin: true } : actionFailure({ code: "forbidden", message: "Admins only." })),
  });
  return { log, entries, base, userAction, adminAction };
}

test("the client's cache bindings and audit apply to every action, and ctx reaches the handler", async () => {
  const { log, entries, userAction } = setup();
  const remove = userAction.mutation(
    deleteTodo,
    async (input, _call, { user }) => (log.push(`delete ${input.id} by ${user.id}`), { id: input.id }),
  );
  const rename = userAction.mutation(renameTodo, async (input) => ({ id: input.id }));

  assert.deepEqual(await remove({ id: "1" }, { who: "alice" }), { id: "1" });
  assert.deepEqual(await rename({ id: "2" }, { who: "alice" }), { id: "2" });
  assert.equal((await remove({ id: "3" })).code, "unauthorized");

  assert.deepEqual(log, ["delete 1 by u1", "update todos.byId.1"]);
  assert.deepEqual(
    entries.map((entry) => [entry.action, entry.outcome, entry.actor]),
    [
      ["deleteTodo", "success", "u1"],
      ["renameTodo", "success", "u1"],
      ["deleteTodo", "failure", undefined],
    ],
  );
});

test("extend chains the ctx: each gets the one before, and a failure from any ends the call", async () => {
  const { adminAction } = setup();
  const seen = [];
  const purge = adminAction.mutation(deleteTodo, async (input, _call, ctx) => (seen.push(ctx), { id: input.id }));

  assert.deepEqual(await purge({ id: "1" }, { who: "root" }), { id: "1" });
  assert.deepEqual(seen, [{ user: users.root, admin: true }]);
  assert.equal((await purge({ id: "2" }, { who: "alice" })).code, "forbidden");
  assert.equal((await purge({ id: "3" })).code, "unauthorized", "the first ctx refuses before the second runs");
  assert.equal(seen.length, 1);
});

test("authorize composes: the client's runs first, then the action's; other options of the action replace the client's", async () => {
  const calls = [];
  const entries = [];
  const client = createActionClient({
    ctx: () => ({ user: users.alice }),
    authorize: (input) => (calls.push(`client ${input.id}`), input.id !== "locked"),
    audit: { write: () => calls.push("client audit") },
  });
  const rename = client.mutation(renameTodo, async (input) => (calls.push(`handler ${input.id}`), { id: input.id }), {
    authorize: (input, _call, { user }) => (calls.push(`action ${input.id}`), input.id !== "theirs" || user.admin),
    audit: { write: (entry) => entries.push(entry) },
  });

  await rename({ id: "mine" });
  assert.equal((await rename({ id: "locked" })).code, "forbidden");
  assert.equal((await rename({ id: "theirs" })).code, "forbidden");

  assert.deepEqual(calls, ["client mine", "action mine", "handler mine", "client locked", "client theirs", "action theirs"]);
  assert.equal(entries.length, 3, "the action's audit replaced the client's");
});

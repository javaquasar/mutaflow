// Optimistic locking: an edit of a record that changed since the user loaded
// it comes back as a typed conflict, and "keep mine" saves it over the change.
import test from "node:test";
import assert from "node:assert/strict";

import { conflictFailure, createFlow, FlowActionError, getConflict, isActionFailure, runFlow } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import {
  checkPrecondition,
  createMemoryIdempotencyStore,
  createMutationAction,
  withFlowContract,
} from "../packages/mutaflow/dist/next/server.js";

// A minimal Standard Schema: { id: string, title: non-empty string, version: number }.
const renameSchema = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate(value) {
      const ok = value && typeof value.id === "string" && typeof value.title === "string" && value.title.trim().length > 0;
      return ok
        ? { value: { id: value.id, title: value.title.trim(), ...(value.version !== undefined ? { version: value.version } : {}) } }
        : { issues: [{ message: "Title is required", path: ["title"] }] };
    },
  },
};

function createTodoDatabase() {
  const todos = new Map([["t1", { id: "t1", title: "Buy milk", version: 1 }]]);
  return {
    todos,
    get: (id) => todos.get(id),
    /** A conditional write, as a real handler would do it. */
    rename(id, title, expectedVersion) {
      const todo = todos.get(id);
      if (!todo || todo.version !== expectedVersion) return undefined;
      const updated = { ...todo, title, version: todo.version + 1 };
      todos.set(id, updated);
      return updated;
    },
  };
}

const renameTodo = defineMutation({
  name: "renameTodo",
  input: renameSchema,
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version }) },
});

function createRenameAction(db, calls = { handler: 0 }) {
  return createMutationAction(
    renameTodo,
    async (input) => {
      calls.handler += 1;
      const updated = db.rename(input.id, input.title, input.version);
      if (!updated) {
        const current = db.get(input.id);
        return conflictFailure({ expectedVersion: input.version, currentVersion: current?.version ?? null, current });
      }
      return updated;
    },
    {},
    {
      precondition: {
        current: (input) => {
          const todo = db.get(input.id);
          return todo ? { version: todo.version, value: todo } : undefined;
        },
      },
    },
  );
}

test("conflictFailure is an action failure with code conflict, and survives FlowActionError", () => {
  const failure = conflictFailure({ expectedVersion: 1, currentVersion: 2, current: { title: "Theirs" } });

  assert.ok(isActionFailure(failure));
  assert.equal(failure.code, "conflict");
  assert.equal(failure.message, "This record was changed by someone else.");
  assert.deepEqual(failure.conflict, { expectedVersion: 1, currentVersion: 2, current: { title: "Theirs" } });

  const error = new FlowActionError(failure);
  assert.deepEqual(getConflict(error), failure.conflict);
  assert.deepEqual(error.toFailure(), failure);
  assert.equal(conflictFailure({ expectedVersion: 1, currentVersion: null }).message, "This record no longer exists.");
  assert.equal(getConflict(new FlowActionError({ code: "conflict" })), undefined);
  assert.equal(getConflict(new Error("x")), undefined);
});

test("a stale edit is answered with the record as it is now, and the handler does not run", async () => {
  const db = createTodoDatabase();
  const calls = { handler: 0 };
  const rename = createRenameAction(db, calls);

  assert.equal((await rename({ id: "t1", title: "Buy oat milk", version: 1 })).version, 2);

  // A second user still has version 1 on screen.
  const stale = await rename({ id: "t1", title: "Buy bread", version: 1 });

  assert.equal(stale.code, "conflict");
  assert.deepEqual(stale.conflict, {
    expectedVersion: 1,
    currentVersion: 2,
    current: { id: "t1", title: "Buy oat milk", version: 2 },
  });
  assert.equal(calls.handler, 1);
  assert.equal(db.get("t1").title, "Buy oat milk");
});

test("an edit without a version is refused unless the precondition allows it", async () => {
  const db = createTodoDatabase();
  const rename = createRenameAction(db);

  const missing = await rename({ id: "t1", title: "Overwrite" });
  assert.equal(missing.code, "precondition_required");
  assert.equal(db.get("t1").title, "Buy milk");

  const lenient = withFlowContract(
    {},
    async (input) => input.title,
    {},
    {
      precondition: { expected: (input) => input.version, current: () => ({ version: 1 }), required: false },
    },
  );
  assert.equal(await lenient({ title: "No version" }), "No version");
});

test("an edit of a deleted record is a conflict with currentVersion null", async () => {
  const db = createTodoDatabase();
  db.todos.delete("t1");

  const result = await createRenameAction(db)({ id: "t1", title: "x", version: 1 });

  assert.equal(result.code, "conflict");
  assert.deepEqual(result.conflict, { expectedVersion: 1, currentVersion: null });
});

test("the precondition runs on validated input, after the schema", async () => {
  const seen = [];
  const action = createMutationAction(
    renameTodo,
    async (input) => input,
    {},
    {
      precondition: {
        current: (input) => {
          seen.push(input.title);
          return { version: 1 };
        },
      },
    },
  );

  assert.equal((await action({ id: "t1", title: "   ", version: 1 })).code, "invalid_input");
  await action({ id: "t1", title: "  padded  ", version: 1 });

  assert.deepEqual(seen, ["padded"]);
});

test("a retry of a saved edit gets the saved result, not a conflict with itself", async () => {
  const db = createTodoDatabase();
  const action = createMutationAction(
    renameTodo,
    async (input) => db.rename(input.id, input.title, input.version),
    {},
    {
      idempotency: { store: createMemoryIdempotencyStore() },
      precondition: { current: (input) => ({ version: db.get(input.id).version }) },
    },
  );
  const input = { id: "t1", title: "Buy oat milk", version: 1 };

  const first = await action(input, { mutationId: "m-1" });
  // The response was lost; the retry carries the same mutation id and the old version.
  const retry = await action(input, { mutationId: "m-1" });

  assert.equal(first.version, 2);
  assert.deepEqual(retry, first);
});

test("a conflict from the handler's conditional write reaches the client too", async () => {
  const db = createTodoDatabase();
  // The precondition passes, then another request changes the record before the write.
  const action = createMutationAction(
    renameTodo,
    async (input) => {
      db.rename(input.id, "Changed meanwhile", 1);
      const updated = db.rename(input.id, input.title, input.version);
      return (
        updated ?? conflictFailure({ expectedVersion: input.version, currentVersion: db.get(input.id).version, current: db.get(input.id) })
      );
    },
    {},
    { precondition: { current: (input) => ({ version: db.get(input.id).version }) } },
  );

  const result = await action({ id: "t1", title: "Mine", version: 1 });

  assert.equal(result.conflict.currentVersion, 2);
  assert.equal(result.conflict.current.title, "Changed meanwhile");
});

test("on the client: the flow fails with the conflict, and rebase saves the edit over the change", async () => {
  const db = createTodoDatabase();
  const flow = renameTodo.client(createRenameAction(db));
  db.rename("t1", "Theirs", 1);
  const mine = { id: "t1", title: "Mine", version: 1 };

  const first = await runFlow(flow, mine);
  const conflict = getConflict(first.error);

  assert.equal(first.status, "error");
  assert.equal(first.attempts, 1, "a conflict is not retried");
  assert.equal(conflict.current.title, "Theirs");

  const second = await runFlow(flow, renameTodo.rebase(mine, conflict));

  assert.equal(second.status, "success");
  assert.deepEqual(db.get("t1"), { id: "t1", title: "Mine", version: 3 });
});

test("rebase needs a version field and an existing record", () => {
  const withoutVersion = defineMutation({ name: "plain" });

  assert.throws(() => withoutVersion.rebase({}, { expectedVersion: 1, currentVersion: 2 }), /needs `version`/);
  assert.throws(() => renameTodo.rebase({ id: "t1" }, { expectedVersion: 1, currentVersion: null }), /deleted/);
  assert.deepEqual(renameTodo.rebase({ id: "t1", version: 1 }, { expectedVersion: 1, currentVersion: "etag-7" }), {
    id: "t1",
    version: "etag-7",
  });
});

test("checkPrecondition compares versions strictly", async () => {
  const precondition = { expected: (input) => input.version, current: () => ({ version: "2" }) };

  assert.equal((await checkPrecondition(precondition, { version: 2 })).code, "conflict");
  assert.equal(await checkPrecondition(precondition, { version: "2" }), undefined);
});

test("a conflict is an answer: the outbox does not queue it", async () => {
  const { createMemoryOutboxStorage, createMutationOutbox } = await import("../packages/mutaflow/dist/outbox.js");
  const storage = createMemoryOutboxStorage();
  const flow = createFlow({ name: "rename", action: async () => conflictFailure({ expectedVersion: 1, currentVersion: 2 }) });
  const outbox = createMutationOutbox({ storage, flows: [flow] });

  const run = await runFlow(flow, {}, { outbox });

  assert.equal(run.queued, undefined);
  assert.ok(getConflict(run.error));
  assert.equal(storage.size(), 0);
});

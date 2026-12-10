// Three-way merge: an edit and a change saved meanwhile, both made from the
// same record, merge field by field; only fields both changed are conflicts.
import test from "node:test";
import assert from "node:assert/strict";

import { conflictFailure, getConflict, mergeChanges, mergeStrategies, mergeText, runFlow } from "../packages/mutaflow/dist/index.js";
// Internal: not exported from an entry point.
import { deepEqual } from "../packages/mutaflow/dist/core/merge.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMutationAction } from "../packages/mutaflow/dist/next/server.js";

test("fields only one side changed merge on their own", () => {
  const result = mergeChanges({
    base: { title: "Milk", notes: "2l", done: false },
    mine: { title: "Oat milk", notes: "2l", done: false },
    theirs: { title: "Milk", notes: "2l", done: true },
  });

  assert.deepEqual(result, { merged: { title: "Oat milk", notes: "2l", done: true }, conflicts: [], clean: true });
});

test("a field both sides changed differently is a conflict that keeps theirs", () => {
  const result = mergeChanges({
    base: { title: "Milk", done: false },
    mine: { title: "Oat milk", done: false },
    theirs: { title: "Soy milk", done: true },
  });

  assert.equal(result.clean, false);
  assert.deepEqual(result.conflicts, [{ path: "title", base: "Milk", mine: "Oat milk", theirs: "Soy milk" }]);
  assert.deepEqual(result.merged, { title: "Soy milk", done: true });
});

test("the same change on both sides is no conflict, and nested objects merge field by field", () => {
  const result = mergeChanges({
    base: { title: "Milk", address: { city: "Oslo", zip: "0150" } },
    mine: { title: "Oat milk", address: { city: "Bergen", zip: "0150" } },
    theirs: { title: "Oat milk", address: { city: "Oslo", zip: "5003" } },
  });

  assert.deepEqual(result.merged, { title: "Oat milk", address: { city: "Bergen", zip: "5003" } });
  assert.equal(result.clean, true);

  const deep = mergeChanges({ base: { a: { b: 1 } }, mine: { a: { b: 2 } }, theirs: { a: { b: 3 } } });
  assert.equal(deep.conflicts[0].path, "a.b");
});

test("a field removed on one side stays removed; ignore keeps mine", () => {
  const removed = mergeChanges({ base: { a: 1, b: 2 }, mine: { a: 1 }, theirs: { a: 5, b: 2 } });
  assert.deepEqual(removed.merged, { a: 5 });

  const ignored = mergeChanges({ base: { v: 1, a: 1 }, mine: { v: 1, a: 2 }, theirs: { v: 7, a: 1 } }, { ignore: ["v"] });
  assert.deepEqual(ignored.merged, { v: 1, a: 2 });
});

test("strategies: union for tags, max for counters, mine and theirs", () => {
  const result = mergeChanges(
    {
      base: { tags: ["a", "b"], views: 10, color: "red", size: "s" },
      mine: { tags: ["a", "c"], views: 12, color: "blue", size: "m" },
      theirs: { tags: ["a", "b", "d"], views: 15, color: "green", size: "l" },
    },
    {
      strategies: {
        tags: mergeStrategies.union(),
        views: mergeStrategies.max(),
        color: mergeStrategies.mine(),
        size: mergeStrategies.theirs(),
      },
    },
  );

  assert.deepEqual(result.merged, { tags: ["a", "d", "c"], views: 15, color: "blue", size: "l" });
  assert.equal(result.clean, true);
});

test("text merges line by line, and the same lines changed twice are a conflict", () => {
  const base = "Buy milk\nBuy bread\nCall mom";
  assert.equal(
    mergeText(base, "Buy oat milk\nBuy bread\nCall mom", "Buy milk\nBuy bread\nCall mom tonight"),
    "Buy oat milk\nBuy bread\nCall mom tonight",
  );
  assert.equal(mergeText(base, "Buy milk\nBuy bread\nCall mom\nPay rent", base), "Buy milk\nBuy bread\nCall mom\nPay rent");
  assert.equal(mergeText(base, "Buy soy milk\nBuy bread\nCall mom", "Buy oat milk\nBuy bread\nCall mom"), undefined);
  assert.equal(mergeText(base, "Buy bread\nCall mom", "Buy bread\nCall mom"), "Buy bread\nCall mom");

  const merged = mergeChanges(
    { base: { notes: base }, mine: { notes: "Buy oat milk\nBuy bread\nCall mom" }, theirs: { notes: "Buy milk\nBuy rye bread\nCall mom" } },
    { strategies: { notes: mergeStrategies.text() } },
  );
  assert.equal(merged.merged.notes, "Buy oat milk\nBuy rye bread\nCall mom");

  const conflict = mergeChanges(
    { base: { notes: base }, mine: { notes: "A" }, theirs: { notes: "B" } },
    { strategies: { notes: mergeStrategies.text() } },
  );
  assert.equal(conflict.conflicts[0].path, "notes");
});

test("deepEqual compares data by value", () => {
  assert.ok(deepEqual({ a: [1, { b: new Date(5) }] }, { a: [1, { b: new Date(5) }] }));
  assert.ok(!deepEqual({ a: 1 }, { a: 1, b: 2 }));
  assert.ok(!deepEqual([1], { 0: 1 }));
});

// A note editor end to end: two users edit different fields of the same note.
const updateNote = defineMutation({
  name: "updateNote",
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version }) },
});

function createNoteServer() {
  let note = { id: "n1", title: "Groceries", body: "Milk", pinned: false, version: 1 };
  const action = createMutationAction(
    updateNote,
    async (input) => {
      if (input.version !== note.version)
        return conflictFailure({ expectedVersion: input.version, currentVersion: note.version, current: note });
      note = { ...input, version: note.version + 1 };
      return note;
    },
    {},
    { precondition: { current: () => ({ version: note.version, value: note }) } },
  );
  return {
    action,
    get note() {
      return note;
    },
    set note(value) {
      note = value;
    },
  };
}

test("mutation.merge saves an edit over a change to other fields without asking", async () => {
  const server = createNoteServer();
  const flow = updateNote.client(server.action);
  const loaded = { ...server.note };
  // Someone pins the note meanwhile.
  server.note = { ...server.note, pinned: true, version: 2 };

  const mine = { ...loaded, title: "Groceries for Friday" };
  const first = await runFlow(flow, mine);
  const conflict = getConflict(first.error);
  const { input, clean, conflicts } = updateNote.merge(mine, conflict, loaded);

  assert.equal(clean, true);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(input, { id: "n1", title: "Groceries for Friday", body: "Milk", pinned: true, version: 2 });

  const second = await runFlow(flow, input);
  assert.equal(second.status, "success");
  assert.deepEqual(server.note, { id: "n1", title: "Groceries for Friday", body: "Milk", pinned: true, version: 3 });
});

test("mutation.merge reports fields both changed, with the current version", async () => {
  const server = createNoteServer();
  const loaded = { ...server.note };
  server.note = { ...server.note, title: "Shopping", version: 2 };
  const mine = { ...loaded, title: "Groceries for Friday" };

  const first = await runFlow(updateNote.client(server.action), mine);
  const result = updateNote.merge(mine, getConflict(first.error), loaded);

  assert.equal(result.clean, false);
  assert.deepEqual(
    result.conflicts.map((conflict) => [conflict.path, conflict.mine, conflict.theirs]),
    [["title", "Groceries for Friday", "Shopping"]],
  );
  assert.equal(result.input.version, 2);
});

test("mutation.merge needs a version, an existing record and its current value", () => {
  assert.throws(
    () => defineMutation({ name: "plain" }).merge({}, { expectedVersion: 1, currentVersion: 2, current: {} }, {}),
    /needs `version`/,
  );
  assert.throws(() => updateNote.merge({ version: 1 }, { expectedVersion: 1, currentVersion: null }, {}), /deleted/);
  assert.throws(() => updateNote.merge({ version: 1 }, { expectedVersion: 1, currentVersion: 2 }, {}), /current record/);
});

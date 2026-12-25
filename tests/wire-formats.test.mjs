// The wire formats: data that leaves one process and is read by another,
// possibly a different version of mutaflow (a server deployed before its
// clients, a recording attached to a bug report, an outbox entry written
// before an upgrade). docs/STABILITY.md lists them. A test here failing means
// a format changed: that needs a new format version, not just a new release.
//
// The policy allows new optional fields in a minor release, so these tests
// check that the known fields are there with their values (extra ones are
// fine), and that readers accept data with fields they do not know.
import test from "node:test";
import assert from "node:assert/strict";

import "./helpers/web-locks.mjs";
import {
  actionFailure,
  conflictFailure,
  createFlow,
  createMutationEventStore,
  createRecording,
  parseRecording,
  PROTOCOL_VERSION,
  runFlow,
  serializeMutationEvent,
} from "../packages/mutaflow/dist/index.js";
import { createHttpAction, createMutationHandler, MUTATION_ID_HEADER } from "../packages/mutaflow/dist/http.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore } from "../packages/mutaflow/dist/next/server.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";
import { createInvalidationHub } from "../packages/mutaflow/dist/realtime.js";

const wire = (value) => JSON.parse(JSON.stringify(value));

/** Every field of `expected` is in `actual` with the same value, at any depth; `actual` may have more. */
function assertHasFields(actual, expected, path = "value") {
  if (expected === null || typeof expected !== "object") {
    assert.deepEqual(actual, expected, path);
    return;
  }
  assert.ok(actual !== null && typeof actual === "object", `${path} is an object`);
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual) && actual.length === expected.length, `${path} has ${expected.length} items`);
  }
  for (const [key, value] of Object.entries(expected)) {
    assert.ok(key in actual, `${path}.${key} is there`);
    assertHasFields(actual[key], value, `${path}.${key}`);
  }
}

test("assertHasFields allows more fields, not fewer or other values", () => {
  assertHasFields({ a: 1, b: { c: [1, { d: 2, e: 3 }] }, extra: true }, { a: 1, b: { c: [1, { d: 2 }] } });
  assert.throws(() => assertHasFields({ a: 1 }, { a: 1, b: 2 }), /value\.b is there/);
  assert.throws(() => assertHasFields({ a: 2 }, { a: 1 }));
  assert.throws(() => assertHasFields({ a: [1, 2] }, { a: [1] }), /has 1 items/);
});

test("the protocol is version 1", () => {
  // Bump it, and say how older readers cope, when a format below changes.
  assert.equal(PROTOCOL_VERSION, 1);
});

test("ActionFailure: a plain object marked with its kind", () => {
  assertHasFields(wire(actionFailure({ code: "invalid_input", fieldErrors: { title: ["Required"] } })), {
    kind: "mutaflow.action-failure",
    message: "Required", // the first error, when no message is given
    code: "invalid_input",
    fieldErrors: { title: ["Required"] },
    formErrors: [],
  });

  const conflict = wire(conflictFailure({ expectedVersion: 3, currentVersion: 4, current: { id: "t1" } }));
  assert.equal(conflict.code, "conflict");
  assertHasFields(conflict.conflict, { expectedVersion: 3, currentVersion: 4, current: { id: "t1" } });
});

test("HTTP: the request carries { input } and the mutation id header; the answer is { ok, result } or { ok, failure }", async () => {
  assert.equal(MUTATION_ID_HEADER, "x-mutaflow-mutation-id");
  const renameTodo = defineMutation({ name: "renameTodo" });
  const handler = createMutationHandler(
    renameTodo,
    async (input) => (input.title ? { id: input.id } : actionFailure({ code: "invalid_input" })),
    {
      idempotency: { store: createMemoryIdempotencyStore() },
    },
  );
  const seen = [];
  const action = createHttpAction("http://app.test/rename", {
    fetch: async (url, init) => {
      seen.push({ body: JSON.parse(init.body), header: new Headers(init.headers).get(MUTATION_ID_HEADER) });
      return handler(new Request(url, init));
    },
  });

  assert.deepEqual(await action({ id: "t1", title: "Oat" }, { mutationId: "m-1" }), { id: "t1" });
  assertHasFields(seen[0], { body: { input: { id: "t1", title: "Oat" } }, header: "m-1" });

  const ok = await handler(
    new Request("http://app.test/rename", {
      method: "POST",
      headers: { "content-type": "application/json", [MUTATION_ID_HEADER]: "m-2" },
      body: JSON.stringify({ input: { id: "t1", title: "Soy" } }),
    }),
  );
  assert.equal(ok.status, 200);
  assertHasFields(await ok.json(), { ok: true, result: { id: "t1" } });

  const failed = await handler(
    new Request("http://app.test/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "t1", title: "" } }),
    }),
  );
  assert.equal(failed.status, 422);
  const body = await failed.json();
  assertHasFields(body, { ok: false, failure: { kind: "mutaflow.action-failure", code: "invalid_input" } });
});

test("events and recordings: version 1, with the fields a replay needs", async () => {
  const events = createMutationEventStore();
  const flow = createFlow({ name: "renameTodo", action: async (input) => ({ id: input.id }) });
  await runFlow(flow, { id: "t1" }, { events, flowId: "f-1", mutationId: "m-1" });

  const success = serializeMutationEvent(
    events.getEvents().find((event) => event.type === "flow:success"),
    { includeInput: true, includeResult: true },
  );
  for (const field of ["type", "timestamp", "flowName", "flowId", "attempt", "stage", "mutationId", "input", "result"]) {
    assert.ok(field in success, `serialized events keep ${field}`);
  }

  const recording = wire(createRecording(events));
  assertHasFields(recording, { format: "mutaflow.recording", version: 1 });
  assert.equal(typeof recording.createdAt, "number");
  assert.ok(Array.isArray(recording.events));
  assert.equal(parseRecording(JSON.stringify(recording)).events.length, recording.events.length);
  assert.throws(() => parseRecording(JSON.stringify({ ...recording, version: 2 })), /version 2 is not supported/);
});

test("outbox entries: what a page wrote before a reload or an upgrade", async () => {
  const storage = createMemoryOutboxStorage();
  const flow = createFlow({
    name: "saveNote",
    action: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const outbox = createMutationOutbox({ storage, flows: [flow] });

  await runFlow(flow, { title: "Draft" }, { outbox, mutationId: "m-1", flowId: "f-1" });
  const [entry] = await storage.list();

  assertHasFields(entry, { mutationId: "m-1", flowName: "saveNote", flowId: "f-1", input: { title: "Draft" }, attempts: 1 });
  for (const field of ["createdAt", "nextAttemptAt", "lastError", "notBefore"]) assert.ok(field in entry, `entries keep ${field}`);
});

test("idempotency records: pending, then done with the result", async () => {
  const store = createMemoryIdempotencyStore();
  await store.claim("k", "fp", 60_000);
  assert.deepEqual(await store.get("k"), { state: "pending", fingerprint: "fp" });
  await store.complete("k", { state: "done", fingerprint: "fp", result: { id: 1 } }, 60_000);
  assert.deepEqual(await store.get("k"), { state: "done", fingerprint: "fp", result: { id: 1 } });
});

test("realtime: Server-Sent Events of type invalidate, with the message as JSON", async () => {
  const hub = createInvalidationHub();
  const controller = new AbortController();
  const response = hub.sseResponse(new Request("http://app.test/events", { signal: controller.signal }));
  const reader = response.body.getReader();

  await hub.publish({ id: "e-1", action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }], mutationId: "m-1", at: 1 });
  let text = "";
  while (!text.includes("event: invalidate")) text += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  await reader.cancel().catch(() => {});
  hub.close();

  const frame = text.slice(text.indexOf("id: e-1"));
  assert.match(frame, /^id: e-1\nevent: invalidate\ndata: /);
  const message = JSON.parse(
    frame
      .split("\n")
      .find((line) => line.startsWith("data: "))
      .slice(6),
  );
  assertHasFields(message, { id: "e-1", action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }], mutationId: "m-1", at: 1 });
});

test("readers accept fields they do not know, as a newer writer may add them", async () => {
  // A recording from a newer minor release.
  const events = createMutationEventStore();
  await runFlow(createFlow({ name: "renameTodo", action: async () => ({}) }), {}, { events });
  const recording = wire(createRecording(events));
  const newer = { ...recording, source: "future", events: recording.events.map((event) => ({ ...event, region: "eu" })) };
  assert.equal(parseRecording(JSON.stringify(newer)).events.length, recording.events.length);

  // An outbox entry written by a newer release, read after a downgrade.
  const flow = createFlow({ name: "saveNote", action: async (input) => input });
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [flow] });
  await runFlow(
    createFlow({
      name: "saveNote",
      action: async () => {
        throw new TypeError("Failed to fetch");
      },
    }),
    { title: "Draft" },
    { outbox, mutationId: "m-1" },
  );
  const [entry] = await storage.list();
  await storage.put({ ...entry, priority: "high" });
  assert.equal((await outbox.flush({ force: true })).settled, 1);
  assert.deepEqual(await storage.list(), []);

  // An HTTP answer with a field the client does not know.
  const action = createHttpAction("http://app.test/rename", {
    fetch: async () => Response.json({ ok: true, result: { id: "t1" }, servedBy: "edge" }),
  });
  assert.deepEqual(await action({ id: "t1" }, { mutationId: "m-2" }), { id: "t1" });
});

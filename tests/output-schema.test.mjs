// `output` in defineMutation: what the server action may send back. The hard
// part is a result that does not match: the change was made by then, so the
// answer must not make the client, a retry or an outbox make it again.
import test from "node:test";
import assert from "node:assert/strict";

import { z } from "zod";

import { actionFailure, createFlow, runFlow } from "../packages/mutaflow/dist/index.js";
import { createHttpAction, createMutationHandler } from "../packages/mutaflow/dist/http.js";
import { consistency, defineMutation, tags } from "../packages/mutaflow/dist/next.js";
import { createActionClient, createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";

const User = z.object({ id: z.string(), name: z.string() });
const row = { id: "u1", name: "Ann", passwordHash: "s3cret" };
const saveUser = defineMutation({
  name: "saveUser",
  output: User,
  consistency: ({ result }) => consistency.immediate({ tags: [tags.users.byId(result.id)] }),
});

function setup() {
  const cache = [];
  const audited = [];
  return {
    cache,
    audited,
    bindings: { updateTag: (tag) => cache.push(tag), revalidateTag: (tag) => cache.push(tag) },
    audit: { write: (entry) => audited.push([entry.outcome, entry.code]) },
  };
}

function quiet(t) {
  return t.mock.method(console, "error", () => {});
}

test("the client gets what output lets out, not what the handler returned", async () => {
  const { bindings, cache, audit, audited } = setup();
  const action = createMutationAction(saveUser, async () => row, bindings, { audit });

  assert.deepEqual(await action({}), { id: "u1", name: "Ann" });
  assert.deepEqual(cache, ["users.byId.u1"]);
  assert.deepEqual(audited, [["success", undefined]]);
  assert.equal(row.passwordHash, "s3cret", "the handler's object is not changed");
});

test("a transform and an async schema apply, and the contract sees the value of the schema", async () => {
  const { bindings, cache } = setup();
  const mutation = defineMutation({
    name: "saveUser",
    output: z.object({ id: z.string().transform(async (id) => id.toUpperCase()) }),
    consistency: ({ result }) => consistency.immediate({ tags: [tags.users.byId(result.id)] }),
  });

  assert.deepEqual(await createMutationAction(mutation, async () => row, bindings)({}), { id: "U1" });
  assert.deepEqual(cache, ["users.byId.U1"]);
});

test("without output the result goes out as it is, and a failure of the handler is not checked", async () => {
  const { bindings } = setup();
  assert.deepEqual(await createMutationAction(defineMutation({ name: "saveUser" }), async () => row, bindings)({}), row);

  const taken = await createMutationAction(saveUser, async () => actionFailure({ code: "taken" }), bindings)({});
  assert.equal(taken.code, "taken");
});

test("a result that does not match is not sent: the caches are refreshed, and the log says why without the value", async (t) => {
  const logged = quiet(t);
  const { bindings, cache, audit, audited } = setup();
  const attributes = {};
  const span = {
    setAttribute() {},
    setAttributes: (values) => Object.assign(attributes, values),
    setStatus() {},
    recordException() {},
    end() {},
  };
  const tracer = { startSpan: () => span, startActiveSpan: (...args) => args.at(-1)(span) };
  const action = createMutationAction(saveUser, async () => ({ ...row, name: null }), bindings, { audit, tracer });

  const answer = await action({});

  assert.equal(answer.code, "invalid_output");
  assert.doesNotMatch(JSON.stringify(answer), /s3cret|u1/);
  assert.deepEqual(cache, ["users.byId.u1"]);
  assert.deepEqual(audited, [["success", "invalid_output"]], "the change was made");
  assert.equal(attributes["mutaflow.status"], "success");
  assert.equal(attributes["mutaflow.output_error"], true);

  assert.equal(logged.mock.callCount(), 1);
  const [message, issues] = logged.mock.calls[0].arguments;
  assert.match(message, /saveUser: the result does not match `output`/);
  assert.match(issues[0], /^name: /);
  assert.doesNotMatch(JSON.stringify(issues), /s3cret/);
});

test("invalidateOnFailure is not applied, and a schema that throws counts as a result that does not match", async (t) => {
  quiet(t);
  const { bindings, cache } = setup();
  const mutation = defineMutation({
    name: "saveUser",
    output: {
      "~standard": {
        version: 1,
        vendor: "test",
        validate() {
          throw new Error("broken schema");
        },
      },
    },
    consistency: consistency.immediate({ tags: [tags.users.list()] }),
    invalidateOnFailure: [tags.stock.list()],
  });

  assert.equal((await createMutationAction(mutation, async () => row, bindings)({})).code, "invalid_output");
  assert.deepEqual(cache, ["users.list"]);
});

test("idempotency stores what was sent, and a retry gets the same answer without running the handler", async (t) => {
  quiet(t);

  for (const [result, expected] of [
    [row, (answer) => assert.deepEqual(answer, { id: "u1", name: "Ann" })],
    [{ ...row, name: null }, (answer) => assert.equal(answer.code, "invalid_output")],
  ]) {
    const { bindings, audit, audited } = setup();
    const memory = createMemoryIdempotencyStore();
    const stored = [];
    // As Redis and Postgres keep it.
    const store = {
      ...memory,
      complete: (key, record, ttlMs) => {
        const text = JSON.stringify(record);
        stored.push(text);
        return memory.complete(key, JSON.parse(text), ttlMs);
      },
    };
    let handled = 0;
    const action = createMutationAction(saveUser, async () => ((handled += 1), result), bindings, { idempotency: { store }, audit });

    expected(await action({}, { mutationId: "m1" }));
    expected(await action({}, { mutationId: "m1" }));

    assert.equal(handled, 1, "the change is made once");
    assert.equal(stored.length, 1);
    assert.doesNotMatch(stored[0], /s3cret/);
    assert.deepEqual(
      audited.map(([outcome]) => outcome),
      ["success", "replayed"],
    );
  }
});

test("over HTTP the client takes it as an answer: no retry, no outbox", async (t) => {
  quiet(t);
  let handled = 0;
  const handle = createMutationHandler(saveUser, async () => ((handled += 1), { ...row, name: null }));
  const statuses = [];
  const action = createHttpAction("http://localhost/api/save", {
    fetch: async (url, init) => {
      const response = await handle(new Request(url, init));
      statuses.push(response.status);
      return response;
    },
  });

  const run = await runFlow(createFlow({ name: "saveUser", action }), {}, { retries: 3 });

  assert.equal(run.status, "error");
  assert.equal(run.error.code, "invalid_output");
  assert.match(run.error.message, /was saved/);
  assert.deepEqual(statuses, [400]);
  assert.equal(handled, 1);
});

test("an action of createActionClient checks it too", async () => {
  const { bindings } = setup();
  const action = createActionClient({ cache: bindings }).mutation(saveUser, async () => row);
  assert.deepEqual(await action({}), { id: "u1", name: "Ann" });
});

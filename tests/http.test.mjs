// Mutations over plain HTTP (React Router 7, TanStack Start, any Request → Response
// server): the same validation, preconditions, idempotency and retries as a
// Next.js server action.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import { conflictFailure, createMutationEventStore, getConflict, runFlow } from "../packages/mutaflow/dist/index.js";
import { createHttpAction, createMutationHandler, MUTATION_ID_HEADER, MutationHttpError } from "../packages/mutaflow/dist/http.js";
import { consistency, defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore } from "../packages/mutaflow/dist/next/server.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

const renameSchema = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate(value) {
      const ok = value && typeof value.id === "string" && typeof value.title === "string" && value.title.trim().length > 0;
      const version = value?.version === undefined ? undefined : Number(value.version);
      return ok
        ? { value: { id: value.id, title: value.title.trim(), ...(version !== undefined ? { version } : {}) } }
        : { issues: [{ message: "Title is required", path: ["title"] }] };
    },
  },
};

const renameTodo = defineMutation({
  name: "renameTodo",
  input: renameSchema,
  version: { read: (input) => input.version, write: (input, version) => ({ ...input, version }) },
  consistency: ({ result }) => consistency.immediate({ tags: [{ kind: "tag", value: `todos.byId.${result.id}` }] }),
});

function createDatabase() {
  const todos = new Map([["t1", { id: "t1", title: "Milk", version: 1 }]]);
  let writes = 0;
  return {
    todos,
    get writes() {
      return writes;
    },
    rename(input) {
      writes += 1;
      const todo = todos.get(input.id);
      const updated = { ...todo, title: input.title, version: todo.version + 1 };
      todos.set(input.id, updated);
      return updated;
    },
  };
}

function createHandler(db, options = {}) {
  return createMutationHandler(renameTodo, async (input) => db.rename(input), {
    idempotency: { store: createMemoryIdempotencyStore() },
    precondition: {
      current: (input) => {
        const todo = db.todos.get(input.id);
        return todo && { version: todo.version, value: todo };
      },
    },
    ...options,
  });
}

/** A fetch that calls the handler in-process, as a framework would. */
function fetchTo(handler, log = []) {
  return async (url, init) => {
    const request = new Request(new URL(url, "http://app.test"), init);
    log.push(request);
    return handler({ request, params: {}, context: {} });
  };
}

/** A real HTTP server that passes Web Requests to the handler. */
async function listen(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers,
      ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
    });
    const response = await handler(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/api/todos/rename`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("a flow saves over a real HTTP server, with the mutation id and the contract", async () => {
  const db = createDatabase();
  const server = await listen(createHandler(db));

  try {
    const events = createMutationEventStore();
    const flow = renameTodo.client(createHttpAction(server.url));
    const run = await runFlow(flow, { id: "t1", title: " Oat milk ", version: 1 }, { events, mutationId: "m-1" });

    assert.equal(run.status, "success");
    assert.deepEqual(run.data, { id: "t1", title: "Oat milk", version: 2 });
    assert.deepEqual(run.invalidations, [{ kind: "tag", value: "todos.byId.t1" }]);
    assert.equal(db.writes, 1);
  } finally {
    await server.close();
  }
});

test("the handler answers React Router's and TanStack Start's { request } and a bare Request", async () => {
  const db = createDatabase();
  const handler = createHandler(db);
  const body = JSON.stringify({ input: { id: "t1", title: "A", version: 1 } });
  const init = { method: "POST", headers: { "content-type": "application/json" }, body };

  const viaArgs = await handler({ request: new Request("http://app.test/a", init), params: {}, context: {} });
  const viaRequest = await handler(
    new Request("http://app.test/a", { ...init, body: JSON.stringify({ input: { id: "t1", title: "B", version: 2 } }) }),
  );

  assert.equal(viaArgs.status, 200);
  assert.equal(viaArgs.headers.get("cache-control"), "no-store");
  assert.deepEqual(await viaArgs.json(), { ok: true, result: { id: "t1", title: "A", version: 2 } });
  assert.equal((await viaRequest.json()).result.version, 3);
});

test("a retry with the same mutation id gets the saved result and does not write again", async () => {
  const db = createDatabase();
  const handler = createHandler(db);
  const send = () =>
    handler(
      new Request("http://app.test/a", {
        method: "POST",
        headers: { "content-type": "application/json", [MUTATION_ID_HEADER]: "m-7" },
        body: JSON.stringify({ input: { id: "t1", title: "Oat milk", version: 1 } }),
      }),
    );

  const first = await (await send()).json();
  const retry = await (await send()).json();

  assert.deepEqual(retry, first);
  assert.equal(db.writes, 1);
});

test("failures are answers with 4xx: invalid input, conflicts, missing versions", async () => {
  const db = createDatabase();
  db.todos.set("t1", { id: "t1", title: "Theirs", version: 5 });
  const action = createHttpAction("/api/todos/rename", { fetch: fetchTo(createHandler(db)) });

  const invalid = await action({ id: "t1", title: "  ", version: 5 });
  assert.equal(invalid.code, "invalid_input");
  assert.deepEqual(invalid.fieldErrors, { title: ["Title is required"] });

  const conflict = await action({ id: "t1", title: "Mine", version: 1 });
  assert.equal(conflict.code, "conflict");
  assert.deepEqual(conflict.conflict, { expectedVersion: 1, currentVersion: 5, current: { id: "t1", title: "Theirs", version: 5 } });

  assert.equal((await action({ id: "t1", title: "Mine" })).code, "precondition_required");
  assert.equal(db.writes, 0);

  const statuses = [];
  const handler = createHandler(db);
  for (const input of [
    { id: "t1", title: "", version: 5 },
    { id: "t1", title: "x", version: 1 },
    { id: "t1", title: "x" },
  ]) {
    const response = await handler(
      new Request("http://app.test/a", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input }),
      }),
    );
    statuses.push(response.status);
  }
  assert.deepEqual(statuses, [422, 409, 428]);
});

test("on the client a conflict fails the flow once, and rebase saves over it", async () => {
  const db = createDatabase();
  db.todos.set("t1", { id: "t1", title: "Theirs", version: 2 });
  const flow = renameTodo.client(createHttpAction("/api/todos/rename", { fetch: fetchTo(createHandler(db)) }));
  const mine = { id: "t1", title: "Mine", version: 1 };

  const first = await runFlow(flow, mine, { retries: 3 });
  assert.equal(first.status, "error");
  assert.equal(first.attempts, 1);

  const second = await runFlow(flow, renameTodo.rebase(mine, getConflict(first.error)));
  assert.equal(second.status, "success");
  assert.equal(db.todos.get("t1").title, "Mine");
});

test("a 5xx is no answer: the flow retries it with the same mutation id", async () => {
  const db = createDatabase();
  const handler = createHandler(db);
  const seen = [];
  let calls = 0;
  const flaky = async (url, init) => {
    calls += 1;
    const request = new Request(new URL(url, "http://app.test"), init);
    seen.push(request.headers.get(MUTATION_ID_HEADER));
    return calls === 1 ? new Response("Bad gateway", { status: 502 }) : handler(request);
  };

  const run = await runFlow(
    renameTodo.client(createHttpAction("/x", { fetch: flaky })),
    { id: "t1", title: "A", version: 1 },
    { retries: 2, mutationId: "m-9" },
  );

  assert.equal(run.status, "success");
  assert.equal(run.attempts, 2);
  assert.deepEqual(seen, ["m-9", "m-9"]);
});

test("offline, the outbox keeps the run and sends it later with the same mutation id", async () => {
  const db = createDatabase();
  const handler = createHandler(db);
  let online = false;
  const fetch = async (url, init) => {
    if (!online) throw new TypeError("Failed to fetch");
    return fetchTo(handler)(url, init);
  };
  const flow = renameTodo.client(createHttpAction("/x", { fetch }));
  const storage = createMemoryOutboxStorage();
  const outbox = createMutationOutbox({ storage, flows: [flow], retryDelayMs: () => 0 });

  const run = await runFlow(flow, { id: "t1", title: "Offline edit", version: 1 }, { outbox });
  assert.equal(run.queued, true);
  assert.equal(storage.size(), 1);

  online = true;
  const flushed = await outbox.flush();

  assert.equal(flushed.settled, 1);
  assert.equal(storage.size(), 0);
  assert.equal(db.todos.get("t1").title, "Offline edit");
});

test("a thrown handler error is a 500 without its message, and the client throws MutationHttpError", async () => {
  const reported = [];
  const handler = createMutationHandler(
    renameTodo,
    async () => {
      throw new Error("password=hunter2 in the SQL");
    },
    {
      onError: (error) => reported.push(error.message),
    },
  );
  const response = await handler(
    new Request("http://app.test/a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { id: "t1", title: "x", version: 1 } }),
    }),
  );

  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /hunter2/);
  assert.deepEqual(reported, ["password=hunter2 in the SQL"]);

  const action = createHttpAction("/x", { fetch: fetchTo(handler) });
  await assert.rejects(action({ id: "t1", title: "x", version: 1 }), (error) => error instanceof MutationHttpError && error.status === 500);
});

test("form posts work without JavaScript, and bad requests are refused", async () => {
  const db = createDatabase();
  const handler = createHandler(db);
  const form = new FormData();
  form.set("id", "t1");
  form.set("title", "From a form");
  form.set("version", "1");

  const posted = await handler(new Request("http://app.test/a", { method: "POST", body: form }));
  assert.equal(posted.status, 200);
  assert.equal(db.todos.get("t1").title, "From a form");

  const get = await handler(new Request("http://app.test/a"));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");

  const broken = await handler(
    new Request("http://app.test/a", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }),
  );
  assert.equal(broken.status, 400);
  assert.equal((await broken.json()).failure.code, "invalid_request");

  const noInput = await handler(
    new Request("http://app.test/a", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
  );
  assert.equal((await noInput.json()).failure.code, "invalid_request");

  const text = await handler(new Request("http://app.test/a", { method: "POST", headers: { "content-type": "text/plain" }, body: "hi" }));
  assert.equal(text.status, 400);
});

test("cache bindings receive the invalidations, and headers are sent with each attempt", async () => {
  const db = createDatabase();
  const purged = [];
  const handler = createHandler(db, { cache: { revalidateTag: (tag) => purged.push(tag) } });
  const log = [];
  const action = createHttpAction("/x", { fetch: fetchTo(handler, log), headers: () => ({ "x-csrf-token": "abc" }) });

  await action(
    { id: "t1", title: "A", version: 1 },
    { mutationId: "m-1", traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" },
  );

  assert.deepEqual(purged, ["todos.byId.t1"]);
  assert.equal(log[0].headers.get("x-csrf-token"), "abc");
  assert.equal(log[0].headers.get(MUTATION_ID_HEADER), "m-1");
  assert.equal(log[0].headers.get("traceparent"), "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
});

test("in a Next.js route handler, the next/cache functions work: updateTag is left out, as Next.js allows it only in Server Actions", async () => {
  const db = createDatabase();
  const calls = [];
  // As in a Next.js route handler: updateTag throws there.
  const nextCache = {
    revalidateTag: (tag, profile) => calls.push(["revalidateTag", tag, profile]),
    updateTag: () => {
      throw new Error("updateTag can only be called from within a Server Action.");
    },
    revalidatePath: (path) => calls.push(["revalidatePath", path]),
  };
  const handler = createHandler(db, { cache: nextCache });
  const action = createHttpAction("/x", { fetch: fetchTo(handler) });

  const result = await action({ id: "t1", title: "A", version: 1 }, { mutationId: "m-next" });

  assert.equal(result.title, "A");
  // Read-your-own-writes: the tag expires now instead.
  assert.deepEqual(calls, [["revalidateTag", "todos.byId.t1", { expire: 0 }]]);
});

test("a handler may return conflictFailure itself, from its conditional write", async () => {
  const handler = createMutationHandler(renameTodo, async (input) =>
    conflictFailure({ expectedVersion: input.version, currentVersion: 9 }),
  );
  const action = createHttpAction("/x", { fetch: fetchTo(handler) });

  const result = await action({ id: "t1", title: "x", version: 1 });

  assert.equal(result.conflict.currentVersion, 9);
});

test("createMutationHandler passes the handler the mutation id and trace context of the request", async () => {
  const seen = [];
  const plainRename = defineMutation({ name: "plainRename", input: renameSchema });
  const handler = createMutationHandler(plainRename, async (input, context) => {
    seen.push(context);
    return { id: input.id, title: input.title, version: 1 };
  });
  const post = (headers) =>
    handler(
      new Request("http://app.test/rename", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ input: { id: "a", title: "Milk" } }),
      }),
    );

  assert.equal(
    (await post({ [MUTATION_ID_HEADER]: "m-1", traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" })).status,
    200,
  );
  assert.equal((await post({})).status, 200);

  assert.equal(seen[0].mutationId, "m-1");
  assert.equal(seen[0].traceparent, "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
  assert.equal(seen[1].mutationId, undefined);
});

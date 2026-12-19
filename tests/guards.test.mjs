// Server guards declared with the mutation: who may call it, how often, and
// an audit entry for every call.
import test from "node:test";
import assert from "node:assert/strict";

import { FlowActionError, actionFailure, runFlow } from "../packages/mutaflow/dist/index.js";
import { createHttpAction, createMutationHandler } from "../packages/mutaflow/dist/http.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import {
  createMemoryIdempotencyStore,
  createMemoryRateLimiter,
  createMutationAction,
  withFlowContract,
} from "../packages/mutaflow/dist/next/server.js";
import { createRedisRateLimiter } from "../packages/mutaflow/dist/redis.js";

const schema = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value?.id === "string"
        ? { value: { ...value, id: value.id.trim() } }
        : { issues: [{ message: "id is required", path: ["id"] }] },
  },
};
const deleteTodo = defineMutation({ name: "deleteTodo", input: schema });

test("authorize runs on the validated input; false is a forbidden failure and the handler does not run", async () => {
  const seen = [];
  let deleted = 0;
  const action = createMutationAction(
    deleteTodo,
    async () => {
      deleted += 1;
      return { ok: true };
    },
    {},
    {
      authorize: (input) => {
        seen.push(input.id);
        return input.id !== "theirs";
      },
    },
  );

  assert.deepEqual(await action({ id: " mine " }), { ok: true });
  const refused = await action({ id: "theirs" });
  const invalid = await action({});

  assert.equal(refused.code, "forbidden");
  assert.equal(invalid.code, "invalid_input");
  assert.deepEqual(seen, ["mine", "theirs"], "not called for invalid input, and called with the trimmed id");
  assert.equal(deleted, 1);
});

test("authorize can return its own failure, and runs before the precondition", async () => {
  const order = [];
  const action = withFlowContract(
    {},
    async () => {
      order.push("handler");
      return 1;
    },
    {},
    {
      authorize: () => {
        order.push("authorize");
        return actionFailure({ code: "plan_limit", message: "Upgrade to delete more." });
      },
      precondition: {
        expected: () => 1,
        current: () => {
          order.push("precondition");
          return { version: 1 };
        },
      },
    },
  );

  const result = await action({});

  assert.equal(result.code, "plan_limit");
  assert.deepEqual(order, ["authorize"]);
});

test("the rate limit answers with rate_limited and retryAfterMs; keys are counted apart", async () => {
  let now = 1_000;
  const limiter = createMemoryRateLimiter({ now: () => now });
  let calls = 0;
  const action = createMutationAction(
    deleteTodo,
    async () => {
      calls += 1;
      return true;
    },
    {},
    {
      rateLimit: { limiter, limit: 2, windowMs: 60_000, key: (input, context) => context?.userId ?? input.user },
    },
  );

  assert.equal(await action({ id: "1", user: "ann" }), true);
  assert.equal(await action({ id: "2", user: "ann" }), true);
  const limited = await action({ id: "3", user: "ann" });
  assert.equal(await action({ id: "4", user: "bob" }), true);

  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.retryAfterMs, 60_000);
  assert.equal(calls, 3);

  now += 60_000;
  assert.equal(await action({ id: "5", user: "ann" }), true, "a new window");
});

test("on the client, rate_limited fails the flow without retries and carries retryAfterMs", async () => {
  const action = createMutationAction(
    deleteTodo,
    async () => true,
    {},
    {
      rateLimit: { limiter: createMemoryRateLimiter(), limit: 0, windowMs: 5_000, key: () => "u1" },
    },
  );

  const run = await runFlow(deleteTodo.client(action), { id: "1" }, { retries: 3 });

  assert.equal(run.attempts, 1);
  assert.ok(run.error instanceof FlowActionError);
  assert.equal(run.error.code, "rate_limited");
  assert.ok(run.error.retryAfterMs > 4_000);
});

test("the audit log gets one entry per call, without input unless picked", async () => {
  const entries = [];
  const store = createMemoryIdempotencyStore();
  let fail = false;
  const action = createMutationAction(
    deleteTodo,
    async (input) => {
      if (input.id === "boom") throw new Error("db down");
      return fail ? actionFailure({ code: "not_found" }) : { deleted: input.id };
    },
    {},
    {
      idempotency: { store },
      audit: { write: (entry) => entries.push(entry), input: (input) => ({ id: input.id }) },
    },
  );

  await action({ id: "t1", secret: "x" }, { mutationId: "m-1", traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" });
  await action({ id: "t1", secret: "x" }, { mutationId: "m-1" });
  fail = true;
  await action({ id: "t2" });
  await assert.rejects(action({ id: "boom" }), /db down/);

  assert.deepEqual(
    entries.map((entry) => [entry.outcome, entry.code, entry.mutationId]),
    [
      ["success", undefined, "m-1"],
      ["replayed", undefined, "m-1"],
      ["failure", "not_found", undefined],
      ["error", undefined, undefined],
    ],
  );
  assert.equal(entries[0].action, "deleteTodo");
  assert.deepEqual(entries[0].input, { id: "t1" });
  assert.equal(entries[0].traceparent, "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
  assert.match(entries[0].at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(typeof entries[0].durationMs, "number");
});

test("forbidden and rate-limited calls are audited too, and a failing audit write does not change the answer", async () => {
  const entries = [];
  const action = withFlowContract(
    {},
    async () => "done",
    {},
    {
      name: "publish",
      authorize: () => false,
      audit: {
        write: (entry) => {
          entries.push(entry.code);
          throw new Error("log store down");
        },
      },
    },
  );
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args[0]);

  try {
    assert.equal((await action({})).code, "forbidden");
  } finally {
    console.error = original;
  }

  assert.deepEqual(entries, ["forbidden"]);
  assert.match(errors[0], /audit write failed/);
});

test("over HTTP, forbidden is 403 and rate_limited is 429 with Retry-After", async () => {
  const handler = createMutationHandler(deleteTodo, async () => true, {
    authorize: (input) => input.id !== "theirs",
    rateLimit: { limiter: createMemoryRateLimiter(), limit: 1, windowMs: 30_000, key: () => "ip" },
  });
  const post = (input) =>
    handler(
      new Request("http://app.test/x", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input }),
      }),
    );

  const forbidden = await post({ id: "theirs" });
  const limited = await post({ id: "mine" });

  assert.equal(forbidden.status, 403);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "30");

  const action = createHttpAction("/x", { fetch: async (url, init) => post(JSON.parse(init.body).input) });
  const answer = await action({ id: "mine" });
  assert.equal(answer.code, "rate_limited");
  assert.ok(answer.retryAfterMs > 0);
});

test("the Redis rate limiter counts with one atomic script", async () => {
  const counts = new Map();
  const sent = [];
  const redis = async (args) => {
    sent.push(args);
    const [, , , key, windowMs] = args;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return [count, Number(windowMs) - 10];
  };
  const limiter = createRedisRateLimiter(redis, { prefix: "app:" });

  assert.deepEqual(await limiter.hit("u1", 2, 1_000), { allowed: true, remaining: 1, retryAfterMs: 990 });
  await limiter.hit("u1", 2, 1_000);
  assert.deepEqual(await limiter.hit("u1", 2, 1_000), { allowed: false, remaining: 0, retryAfterMs: 990 });
  assert.equal(sent[0][0], "EVAL");
  assert.match(sent[0][1], /INCR/);
  assert.equal(sent[0][3], "app:u1");
  await assert.rejects(createRedisRateLimiter(async () => "OK").hit("u1", 1, 1_000), /unexpected reply/);
});

// The cache step runs after the handler: the change is made by then. A cache
// that fails must not turn it into a failure the client rolls back, or free
// the mutation id so that a retry makes the change again.
test("a cache that fails after the handler ran is logged, and the caller gets the handler's answer", async () => {
  const saved = [];
  const renameItem = defineMutation({
    name: "renameItem",
    consistency: ({ result }) => ({
      strategy: "immediate",
      readYourOwnWrites: true,
      invalidations: [{ kind: "tag", value: `items.byId.${result.id}` }],
    }),
  });
  const failingCache = {
    revalidateTag: () => {
      throw new Error("cache unavailable");
    },
    updateTag: () => {
      throw new Error("cache unavailable");
    },
  };
  const action = createMutationAction(
    renameItem,
    async (input) => {
      saved.push(input);
      return { id: input.id, title: input.title };
    },
    failingCache,
    { idempotency: { store: createMemoryIdempotencyStore() } },
  );
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.map(String).join(" "));

  try {
    const context = { flowId: "f-1", mutationId: "m-1", attempt: 1 };
    assert.deepEqual(await action({ id: "i1", title: "A" }, context), { id: "i1", title: "A" });
    // A retry of the same run gets the stored result: the handler ran once.
    assert.deepEqual(await action({ id: "i1", title: "A" }, { ...context, attempt: 2 }), { id: "i1", title: "A" });
    assert.equal(saved.length, 1);
    assert.equal(logged.length, 2);
    assert.match(logged[0], /renameItem.*cache.*the change was made.*cache unavailable/);

    // Over HTTP too: a 200 with the result, not a 500.
    const handler = createMutationHandler(renameItem, async (input) => ({ id: input.id, title: input.title }), { cache: failingCache });
    const response = await handler(
      new Request("http://app.test/rename", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { id: "i2", title: "B" } }),
      }),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, result: { id: "i2", title: "B" } });
  } finally {
    console.error = original;
  }
});

test("ctx is resolved once per call and passed to every check and the handler", async () => {
  const resolved = [];
  const seen = [];
  const store = createMemoryIdempotencyStore();
  const users = { "s-ann": { id: "ann", admin: false }, "s-bob": { id: "bob", admin: true } };
  const action = createMutationAction(
    deleteTodo,
    async (input, call, ctx) => {
      seen.push(["handler", ctx.user.id, call?.mutationId]);
      return { deletedBy: ctx.user.id, id: input.id };
    },
    {},
    {
      ctx: (call) => {
        resolved.push(call?.session);
        const user = users[call?.session];
        return user ? { user } : actionFailure({ code: "unauthorized", message: "Sign in first." });
      },
      rateLimit: {
        limiter: createMemoryRateLimiter(),
        limit: 10,
        windowMs: 60_000,
        key: (_input, _call, ctx) => (seen.push(["rate", ctx.user.id]), ctx.user.id),
      },
      idempotency: { store, scope: (_input, ctx) => (seen.push(["scope", ctx.user.id]), ctx.user.id) },
      authorize: (input, _call, ctx) => (seen.push(["authorize", ctx.user.id]), ctx.user.admin || input.id !== "shared"),
      precondition: {
        required: false,
        expected: () => 1,
        current: (_input, ctx) => (seen.push(["current", ctx.user.id]), { version: 1 }),
      },
    },
  );

  assert.deepEqual(await action({ id: " t1 " }, { mutationId: "m-1", session: "s-ann" }), { deletedBy: "ann", id: "t1" });
  assert.deepEqual(resolved, ["s-ann"], "once per call");
  assert.deepEqual(seen, [
    ["rate", "ann"],
    ["scope", "ann"],
    ["authorize", "ann"],
    ["current", "ann"],
    ["handler", "ann", "m-1"],
  ]);

  // The scope keeps users apart: bob's call with the same mutation id runs.
  assert.deepEqual(await action({ id: "t1" }, { mutationId: "m-1", session: "s-bob" }), { deletedBy: "bob", id: "t1" });
  assert.equal((await action({ id: "shared" }, { session: "s-ann" })).code, "forbidden");

  // A failure from ctx ends the call before anything else runs.
  seen.length = 0;
  const failure = await action({ id: "t1" }, { mutationId: "m-2" });
  assert.equal(failure.code, "unauthorized");
  assert.deepEqual(seen, []);
});

test("without ctx the handler and the plain action keep their arguments", async () => {
  const calls = [];
  const plain = withFlowContract({}, async (...args) => (calls.push(args.length), "ok"), {});
  await plain({ id: "a" });
  await plain({ id: "a" }, { mutationId: "m" });
  const withCtx = withFlowContract({}, async (...args) => (calls.push(args.length), args[2].tenant), {}, { ctx: () => ({ tenant: "t" }) });
  assert.equal(await withCtx({ id: "a" }), "t");
  assert.deepEqual(calls, [1, 2, 3]);
});

test("over HTTP, ctx gets the request; unauthorized is 401", async () => {
  const handler = createMutationHandler(
    deleteTodo,
    async (input, context, ctx) => ({ id: input.id, by: ctx.user, mutationId: context.mutationId }),
    {
      ctx: (request, context) => {
        const user = request.headers.get("authorization")?.replace(/^Bearer /, "");
        assert.equal(typeof context, "object");
        return user ? { user } : actionFailure({ code: "unauthorized" });
      },
    },
  );
  const post = (headers) =>
    handler(
      new Request("http://app.test/x", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ input: { id: "t1" } }),
      }),
    );

  const signedIn = await post({ authorization: "Bearer ann", "x-mutaflow-mutation-id": "m-9" });
  assert.equal(signedIn.status, 200);
  assert.deepEqual(await signedIn.json(), { ok: true, result: { id: "t1", by: "ann", mutationId: "m-9" } });

  const anonymous = await post({});
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).failure.code, "unauthorized");
});

test("isFlowActionError with a mutation answers like without: the mutation only types the code", async () => {
  const { createFlow, isFlowActionError } = await import("../packages/mutaflow/dist/index.js");
  const failure = await runFlow(createFlow({ name: "deleteTodo", action: async () => actionFailure({ code: "taken" }) }), { id: "1" });
  assert.equal(failure.status, "error");
  assert.equal(isFlowActionError(failure.error, deleteTodo), true);
  assert.equal(failure.error.code, "taken");
  assert.equal(isFlowActionError(new Error("boom"), deleteTodo), false);
  assert.equal(isFlowActionError(undefined, deleteTodo), false);
});

test("audit.actor reads who made the call from ctx; a call ctx refused has none, and an actor that throws is logged", async () => {
  const entries = [];
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.map(String).join(" "));
  const users = { alice: { id: "u1" }, bob: { id: "u2", broken: true } };
  const action = createMutationAction(
    deleteTodo,
    async (input) => ({ id: input.id }),
    {},
    {
      ctx: (context) => users[context?.who] ?? actionFailure({ code: "unauthorized" }),
      audit: {
        write: (entry) => entries.push(entry),
        actor: (user) => {
          if (user.broken) throw new Error("no id");
          return user.id;
        },
      },
    },
  );

  try {
    await action({ id: "1" }, { who: "alice" });
    await action({ id: "2" });
    const answer = await action({ id: "3" }, { who: "bob" });
    assert.deepEqual(answer, { id: "3" }, "a throwing actor does not change the answer");
  } finally {
    console.error = originalError;
  }

  assert.deepEqual(
    entries.map((entry) => [entry.outcome, entry.code, entry.actor]),
    [
      ["success", undefined, "u1"],
      ["failure", "unauthorized", undefined],
      ["success", undefined, undefined],
    ],
  );
  assert.ok(!("actor" in entries[1]), "no actor key when there is none");
  assert.match(errors[0], /audit actor failed/);
});

test("handleError gets an unexpected error with the call's details, and the failure it returns is the answer", async () => {
  const seen = [];
  const entries = [];
  const action = createMutationAction(
    deleteTodo,
    async () => {
      throw new Error("connection refused");
    },
    {},
    {
      ctx: () => ({ user: "u1" }),
      audit: { write: (entry) => entries.push(entry) },
      handleError: (error, info) => {
        seen.push([error.message, info]);
        return actionFailure({ code: "internal", message: "Something went wrong." });
      },
    },
  );

  const answer = await action({ id: " 1 " }, { mutationId: "m1" });

  assert.equal(answer.code, "internal");
  assert.equal(answer.message, "Something went wrong.");
  // The input as it was sent: the error may come before validation.
  assert.deepEqual(seen, [["connection refused", { action: "deleteTodo", input: { id: " 1 " }, mutationId: "m1", ctx: { user: "u1" } }]]);
  assert.deepEqual(
    entries.map((entry) => [entry.outcome, entry.code]),
    [["error", "internal"]],
    "audited as the error it was, with the code of the answer",
  );
});

test("handleError: nothing returned rethrows the error; a hook that throws is logged; expected failures and redirects never reach it", async () => {
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.map(String).join(" "));
  const calls = [];
  const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/todos;307;" });
  const outcomes = {
    crash: () => {
      throw new Error("crash");
    },
    redirect: () => {
      throw redirect;
    },
    expected: () => {
      throw new FlowActionError({ code: "not_found", message: "Gone" });
    },
  };
  const make = (handleError) =>
    createMutationAction(
      deleteTodo,
      async (input) => outcomes[input.id](),
      {},
      { handleError: (error, info) => (calls.push(info.input.id), handleError(error)) },
    );

  try {
    await assert.rejects(make(() => undefined)({ id: "crash" }), /crash/);
    await assert.rejects(
      make(() => {
        throw new Error("hook broke");
      })({ id: "crash" }),
      /^Error: crash$/,
    );
    await assert.rejects(make(() => actionFailure({ code: "internal" }))({ id: "redirect" }), (error) => error === redirect);
    assert.equal((await make(() => actionFailure({ code: "internal" }))({ id: "expected" })).code, "not_found");
  } finally {
    console.error = originalError;
  }

  assert.deepEqual(calls, ["crash", "crash"], "only the unexpected errors");
  assert.match(errors[0], /handleError threw/);
});

test("with after, the audit write and the broadcast wait until the response is out, and record the same", async () => {
  const deferred = [];
  const order = [];
  const entries = [];
  const messages = [];
  const renameTodo = defineMutation({ name: "renameTodo", invalidate: [{ kind: "tag", value: "todos" }] });
  const action = createMutationAction(
    renameTodo,
    async (input) => (order.push("handler"), { id: input.id }),
    { revalidateTag: () => {} },
    {
      audit: { write: (entry) => (order.push("audit"), entries.push(entry)) },
      broadcast: (message) => (order.push("broadcast"), messages.push(message)),
      after: (task) => deferred.push(task),
    },
  );

  const answer = await action({ id: "1" }, { mutationId: "m1" });
  order.push("answered");
  assert.deepEqual(answer, { id: "1" });
  assert.equal(deferred.length, 2);
  assert.deepEqual(entries, [], "nothing written before the answer");

  for (const task of deferred) await task();
  assert.deepEqual(order, ["handler", "answered", "broadcast", "audit"]);
  assert.equal(entries[0].outcome, "success");
  assert.equal(entries[0].mutationId, "m1");
  assert.deepEqual(messages, [{ action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }], mutationId: "m1" }]);
});

test("a deferred audit write that throws is logged, after the answer went out", async () => {
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.map(String).join(" "));
  const deferred = [];
  try {
    const action = createMutationAction(
      deleteTodo,
      async () => ({ ok: true }),
      {},
      {
        audit: {
          write: () => {
            throw new Error("disk full");
          },
        },
        after: (task) => deferred.push(task),
      },
    );
    assert.deepEqual(await action({ id: "1" }), { ok: true });
    await deferred[0]();
  } finally {
    console.error = originalError;
  }
  assert.match(errors[0], /audit write failed.*disk full/);
});

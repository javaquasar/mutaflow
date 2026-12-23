// What 1.1 adds for mutations whose failure changes data too, such as a saga
// that undid its steps: the run result carries the mutation id the server
// got, and the contract can say what to invalidate when the handler fails.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure, createFlow, FlowActionError, runFlow } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMutationAction, withFlowContract } from "../packages/mutaflow/dist/next/server.js";

function cacheSpy() {
  const calls = [];
  return {
    calls,
    bindings: {
      updateTag: (tag) => calls.push(`update:${tag}`),
      revalidateTag: (tag) => calls.push(`revalidate:${tag}`),
      revalidatePath: (path) => calls.push(`path:${path}`),
    },
  };
}

const tag = (value) => ({ kind: "tag", value });

test("the run result carries the mutation id that the action got", async () => {
  const seen = [];
  const flow = createFlow({
    name: "placeOrder",
    action: async (_input, context) => {
      seen.push(context.mutationId);
      throw new Error("declined");
    },
  });

  const failed = await runFlow(flow, {});
  assert.equal(failed.status, "error");
  assert.equal(failed.mutationId, seen[0]);

  const given = await runFlow(flow, {}, { mutationId: "m-1" });
  assert.equal(given.mutationId, "m-1");
  assert.equal(seen[1], "m-1");
});

test("a retried run keeps one mutation id in the result", async () => {
  const seen = [];
  const flow = createFlow({
    name: "placeOrder",
    action: async (_input, context) => {
      seen.push(context.mutationId);
      if (seen.length === 1) throw new TypeError("Failed to fetch");
      return { ok: true };
    },
  });

  const result = await runFlow(flow, {}, { retries: 1 });
  assert.equal(result.status, "success");
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1]);
  assert.equal(result.mutationId, seen[0]);
});

test("runs merged by coalesce report the id of the call that carried them", async () => {
  const seen = [];
  const flow = createFlow({
    name: "saveDraft",
    action: async (input, context) => {
      seen.push(context.mutationId);
      return input;
    },
    coalesce: { merge: (earlier, later) => ({ ...earlier, ...later }), key: (input) => input.id },
  });

  const runs = await Promise.all([runFlow(flow, { id: "d1", title: "H" }), runFlow(flow, { id: "d1", title: "Hi" })]);
  assert.equal(seen.length, 1);
  assert.deepEqual(
    runs.map((run) => run.mutationId),
    [seen[0], seen[0]],
  );
});

test("invalidateOnFailure is applied when the handler returns a failure, with updateTag", async () => {
  const cache = cacheSpy();
  const action = withFlowContract(
    {
      invalidate: [tag("orders")],
      invalidateOnFailure: ({ input, failure }) => [tag(`checkout:${input.id}`), tag(`code:${failure.code}`)],
    },
    async () => actionFailure({ code: "declined", message: "The card was declined" }),
    cache.bindings,
  );

  const result = await action({ id: "c1" });
  assert.equal(result.code, "declined");
  assert.deepEqual(cache.calls, ["update:checkout:c1", "update:code:declined"]);
});

test("invalidateOnFailure also covers a thrown FlowActionError, and takes a plain list", async () => {
  const cache = cacheSpy();
  const action = withFlowContract(
    { invalidateOnFailure: [tag("stock"), { kind: "path", value: "/shop" }, tag("stock")] },
    async () => {
      throw new FlowActionError({ code: "confirm_failed", message: "The order service is down" });
    },
    cache.bindings,
  );

  const result = await action({});
  assert.equal(result.code, "confirm_failed");
  assert.deepEqual(cache.calls, ["update:stock", "path:/shop"]);
});

test("without updateTag the failure invalidations expire the tag now", async () => {
  const calls = [];
  const action = withFlowContract({ invalidateOnFailure: [tag("stock")] }, async () => actionFailure({ message: "no" }), {
    revalidateTag: (value, profile) => calls.push([value, profile]),
  });

  await action({});
  assert.deepEqual(calls, [["stock", { expire: 0 }]]);
});

test("a success applies the contract, not invalidateOnFailure", async () => {
  const cache = cacheSpy();
  const action = withFlowContract(
    { invalidate: [tag("orders")], invalidateOnFailure: [tag("stock")] },
    async () => ({ id: "o1" }),
    cache.bindings,
  );

  await action({});
  assert.deepEqual(cache.calls, ["revalidate:orders"]);
});

test("a call refused before the handler ran invalidates nothing", async () => {
  const cache = cacheSpy();
  const placeOrder = defineMutation({
    name: "placeOrder",
    input: {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) => (value?.id ? { value } : { issues: [{ message: "Required", path: ["id"] }] }),
      },
    },
    version: { read: (input) => input.version, write: (input, version) => ({ ...input, version }) },
    invalidateOnFailure: [tag("stock")],
  });
  let handled = 0;
  const handler = async () => {
    handled += 1;
    return actionFailure({ message: "declined" });
  };

  const invalid = await createMutationAction(placeOrder, handler, cache.bindings)({});
  assert.equal(invalid.code, "invalid_input");

  const forbidden = await createMutationAction(placeOrder, handler, cache.bindings, { authorize: () => false })({ id: "c1" });
  assert.equal(forbidden.code, "forbidden");

  const stale = await createMutationAction(placeOrder, handler, cache.bindings, {
    precondition: { current: () => ({ version: 2 }) },
  })({ id: "c1", version: 1 });
  assert.equal(stale.code, "conflict");

  const refused = await createMutationAction(placeOrder, handler, cache.bindings, {
    ctx: () => actionFailure({ code: "unauthorized", message: "Sign in" }),
  })({ id: "c1" });
  assert.equal(refused.code, "unauthorized");

  assert.equal(handled, 0);
  assert.deepEqual(cache.calls, []);

  // The same mutation, once the handler runs and fails.
  const declined = await createMutationAction(placeOrder, handler, cache.bindings)({ id: "c1" });
  assert.equal(declined.message, "declined");
  assert.equal(handled, 1);
  assert.deepEqual(cache.calls, ["update:stock"]);
});

test("a check that throws a FlowActionError instead of returning a failure is a refusal too", async () => {
  const cache = cacheSpy();
  const invalidateOnFailure = [tag("stock")];
  const placeOrder = defineMutation({ name: "placeOrder", version: { read: (input) => input.version }, invalidateOnFailure });
  let handled = 0;
  const handler = async () => {
    handled += 1;
    throw new FlowActionError({ message: "declined" });
  };
  const authorize = async () => {
    throw new FlowActionError({ code: "forbidden", message: "Not yours" });
  };
  const precondition = {
    expected: (input) => input.version,
    current: async () => {
      throw new FlowActionError({ code: "gone", message: "No such order" });
    },
  };
  const input = { id: "c1", version: 1 };

  for (const [options, code] of [
    [{ authorize }, "forbidden"],
    [{ precondition }, "gone"],
  ]) {
    const fromMutation = await createMutationAction(placeOrder, handler, cache.bindings, options)(input);
    assert.equal(fromMutation.code, code);
    const fromContract = await withFlowContract({ invalidateOnFailure }, handler, cache.bindings, options)(input);
    assert.equal(fromContract.code, code);
  }

  assert.equal(handled, 0);
  assert.deepEqual(cache.calls, []);

  // Thrown by the handler, it is a failure of the handler.
  assert.equal((await createMutationAction(placeOrder, handler, cache.bindings)(input)).message, "declined");
  assert.deepEqual(cache.calls, ["update:stock"]);
});

test("an error the handler throws is rethrown and invalidates nothing", async () => {
  const cache = cacheSpy();
  const action = withFlowContract(
    { invalidateOnFailure: [tag("stock")] },
    async () => {
      throw new Error("bug");
    },
    cache.bindings,
  );

  await assert.rejects(action({}), /bug/);
  assert.deepEqual(cache.calls, []);
});

test("a cache error while invalidating on failure is logged, and the failure is still returned", async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);

  try {
    const action = withFlowContract({ invalidateOnFailure: [tag("stock")] }, async () => actionFailure({ message: "declined" }), {
      updateTag: () => {
        throw new Error("cache down");
      },
    });

    const result = await action({});
    assert.equal(result.message, "declined");
    assert.equal(logged.length, 1);
    assert.match(String(logged[0][0]), /invalidateOnFailure/);
  } finally {
    console.error = original;
  }
});

test("the client flow of a mutation does not report invalidateOnFailure", async () => {
  const placeOrder = defineMutation({ name: "placeOrder", invalidate: [tag("orders")], invalidateOnFailure: [tag("stock")] });
  const flow = placeOrder.client(async () => actionFailure({ message: "declined" }));

  assert.equal("invalidateOnFailure" in flow.config, false);
  assert.deepEqual(placeOrder.contract.invalidateOnFailure, [tag("stock")]);

  const result = await runFlow(flow, {});
  assert.equal(result.status, "error");
  assert.equal(typeof result.mutationId, "string");
});

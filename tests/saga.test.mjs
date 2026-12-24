// Sagas: mutations of several steps that all happen or are undone, and that
// go on from where they stopped when retried with the same mutation id.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure, runFlow } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore, createMutationAction } from "../packages/mutaflow/dist/next/server.js";
import { createRedisSagaStore } from "../packages/mutaflow/dist/redis.js";
import { createMemorySagaStore, createSagaRunner, defineSaga } from "../packages/mutaflow/dist/saga.js";

/** A shop: stock, a card processor and orders, with a log of what happened. */
function createShop({ declineCard = false, failConfirm = false } = {}) {
  const log = [];
  const shop = {
    log,
    charges: 0,
    saga: defineSaga({
      name: "checkout",
      steps: [
        {
          name: "reserve",
          run: async ({ input }) => {
            log.push(`reserve ${input.sku}`);
            return { reservation: "r1" };
          },
          compensate: async ({ result }) => {
            log.push(`release ${result.reservation}`);
          },
        },
        {
          name: "charge",
          run: async ({ input }) => {
            if (declineCard) return actionFailure({ code: "card_declined", message: "The card was declined." });
            shop.charges += 1;
            log.push(`charge ${input.total}`);
            return { chargeId: `ch_${shop.charges}` };
          },
          compensate: async ({ result }) => {
            log.push(`refund ${result.chargeId}`);
          },
        },
        {
          name: "confirm",
          run: async ({ results }) => {
            if (failConfirm) throw new Error("orders db: connection refused at 10.0.0.5");
            log.push(`confirm ${results.charge.chargeId}`);
            return { orderId: "o1" };
          },
        },
      ],
      result: (results) => ({ orderId: results.confirm.orderId, chargeId: results.charge.chargeId }),
    }),
  };
  return shop;
}

const input = { sku: "book", total: 42 };

test("all steps run in order and the saga returns its result", async () => {
  const shop = createShop();
  const store = createMemorySagaStore();
  const checkout = createSagaRunner(shop.saga, { store });

  const result = await checkout(input, { mutationId: "m-1" });

  assert.deepEqual(result, { orderId: "o1", chargeId: "ch_1" });
  assert.deepEqual(shop.log, ["reserve book", "charge 42", "confirm ch_1"]);
  assert.deepEqual(await checkout.status("m-1"), {
    status: "done",
    steps: [
      { name: "reserve", state: "done" },
      { name: "charge", state: "done" },
      { name: "confirm", state: "done" },
    ],
  });
});

test("an expected failure undoes the steps before it and comes back as the step's failure", async () => {
  const shop = createShop({ declineCard: true });
  const checkout = createSagaRunner(shop.saga, { store: createMemorySagaStore() });

  const result = await checkout(input, { mutationId: "m-1" });

  assert.equal(result.code, "card_declined");
  assert.deepEqual(shop.log, ["reserve book", "release r1"]);
  assert.deepEqual(
    (await checkout.status("m-1")).steps.map((step) => step.state),
    ["compensated", "pending", "pending"],
  );
});

test("a thrown error undoes every step done, in reverse, and hides its message", async () => {
  const shop = createShop({ failConfirm: true });
  const events = [];
  const checkout = createSagaRunner(shop.saga, {
    store: createMemorySagaStore(),
    onStep: (event) => events.push(`${event.step} ${event.phase}`),
  });

  const result = await checkout(input, { mutationId: "m-1" });

  assert.equal(result.code, "saga_failed");
  assert.doesNotMatch(result.message, /10\.0\.0\.5/);
  assert.deepEqual(shop.log, ["reserve book", "charge 42", "refund ch_1", "release r1"]);
  assert.deepEqual(events, ["reserve done", "charge done", "confirm failed", "charge compensated", "reserve compensated"]);
});

test("after a crash, a retry with the same mutation id goes on from the step it stopped at", async () => {
  const shop = createShop();
  const inner = createMemorySagaStore();
  let saves = 0;
  // The server dies right after the charge was saved.
  const crashing = {
    get: inner.get,
    set: (key, state, ttl) => {
      inner.set(key, state, ttl);
      saves += 1;
      if (saves === 2) throw new Error("process killed");
    },
  };

  await assert.rejects(createSagaRunner(shop.saga, { store: crashing })(input, { mutationId: "m-1" }), /process killed/);
  assert.equal(shop.charges, 1);

  const result = await createSagaRunner(shop.saga, { store: inner })(input, { mutationId: "m-1" });

  assert.deepEqual(result, { orderId: "o1", chargeId: "ch_1" });
  assert.equal(shop.charges, 1, "the card is not charged again");
  assert.deepEqual(shop.log, ["reserve book", "charge 42", "confirm ch_1"]);
});

test("a retry of a saga that ended returns its result or failure without running a step", async () => {
  const shop = createShop();
  const store = createMemorySagaStore();
  const checkout = createSagaRunner(shop.saga, { store });
  const first = await checkout(input, { mutationId: "m-1" });

  assert.deepEqual(await checkout(input, { mutationId: "m-1" }), first);
  assert.equal(shop.charges, 1);

  const declined = createShop({ declineCard: true });
  const failing = createSagaRunner(declined.saga, { store });
  const failure = await failing(input, { mutationId: "m-2" });
  assert.deepEqual(await failing(input, { mutationId: "m-2" }), failure);
  assert.deepEqual(declined.log, ["reserve book", "release r1"]);
});

test("a compensation that throws stops there; a retry finishes the compensations", async () => {
  let refundFails = true;
  const log = [];
  const saga = defineSaga({
    name: "transfer",
    steps: [
      {
        name: "debit",
        run: async () => "d1",
        compensate: async () => {
          log.push("credit back");
        },
      },
      {
        name: "credit",
        run: async () => "c1",
        compensate: async () => {
          if (refundFails) throw new Error("bank offline");
          log.push("debit back");
        },
      },
      {
        name: "notify",
        run: async () => {
          throw new Error("mail down");
        },
      },
    ],
  });
  const store = createMemorySagaStore();
  const transfer = createSagaRunner(saga, { store });

  await assert.rejects(transfer({}, { mutationId: "m-1" }), /bank offline/);
  assert.deepEqual(log, []);

  refundFails = false;
  const result = await transfer({}, { mutationId: "m-1" });
  assert.equal(result.code, "saga_failed");
  assert.deepEqual(log, ["debit back", "credit back"]);
});

test("without a store or a mutation id, a saga still compensates, but keeps nothing", async () => {
  const shop = createShop({ failConfirm: true });

  const result = await createSagaRunner(shop.saga)(input);

  assert.equal(result.code, "saga_failed");
  assert.deepEqual(shop.log, ["reserve book", "charge 42", "refund ch_1", "release r1"]);
  assert.equal((await createSagaRunner(shop.saga).status("m-1")).status, "unknown");
});

test("step names must be unique", () => {
  assert.throws(
    () =>
      defineSaga({
        name: "x",
        steps: [
          { name: "a", run: async () => 1 },
          { name: "a", run: async () => 2 },
        ],
      }),
    /two steps are named "a"/,
  );
});

test("a saga behind a mutation action: concurrent retries charge once", async () => {
  const shop = createShop();
  const checkout = createSagaRunner(shop.saga, { store: createMemorySagaStore() });
  const checkoutMutation = defineMutation({ name: "checkout" });
  // The handler gets the call's mutation id: the saga keeps its progress under it.
  const action = createMutationAction(
    checkoutMutation,
    (body, context) => checkout(body, { mutationId: context?.mutationId }),
    {},
    {
      idempotency: { store: createMemoryIdempotencyStore() },
    },
  );

  const flow = checkoutMutation.client(action);
  const run = await runFlow(flow, input, { mutationId: "m-9" });
  const again = await action(input, { mutationId: "m-9", flowId: "f", attempt: 2 });

  assert.equal(run.status, "success");
  assert.deepEqual(again, run.data);
  assert.equal(shop.charges, 1);
});

test("with a scope, two users with the same mutation id run their own sagas", async () => {
  const store = createMemorySagaStore();
  const charged = [];
  const saga = defineSaga({
    name: "checkout",
    steps: [{ name: "charge", run: async ({ input }) => (charged.push(input.user), { order: `order-of-${input.user}` }) }],
  });
  const checkout = createSagaRunner(saga, { store });
  const checkoutMutation = defineMutation({ name: "checkout" });
  const action = createMutationAction(
    checkoutMutation,
    (body, context) => checkout(body, { mutationId: context?.mutationId, scope: body.user }),
    {},
    { idempotency: { store: createMemoryIdempotencyStore(), scope: (body) => body.user } },
  );

  // Mutation ids come from the client: Bob sends the id of Ann's run.
  assert.deepEqual(await action({ user: "ann" }, { mutationId: "same-id" }), { order: "order-of-ann" });
  assert.deepEqual(await action({ user: "bob" }, { mutationId: "same-id" }), { order: "order-of-bob" });
  assert.deepEqual(charged, ["ann", "bob"]);

  assert.equal((await checkout.status("same-id", { scope: "ann" })).status, "done");
  assert.equal((await checkout.status("same-id")).status, "unknown");
});

test("the Redis saga store keeps progress with a TTL", async () => {
  const data = new Map();
  const commands = [];
  const redis = async (args) => {
    commands.push(args.slice(0, 1).concat(args.slice(3)));
    if (args[0] === "SET") {
      data.set(args[1], args[2]);
      return "OK";
    }
    if (args[0] === "GET") return data.get(args[1]) ?? null;
    throw new Error(`unexpected ${args[0]}`);
  };
  const shop = createShop();
  const checkout = createSagaRunner(shop.saga, { store: createRedisSagaStore(redis, { prefix: "shop:" }), ttlMs: 60_000 });

  await checkout(input, { mutationId: "m-1" });

  assert.ok(data.has("shop:mutaflow:saga:checkout:m-1"));
  assert.deepEqual(
    commands.find((command) => command[0] === "SET"),
    ["SET", "PX", "60000"],
  );
  assert.equal((await checkout.status("m-1")).status, "done");
});

test("a step that returns nothing is done: not run again on a retry, and undone after a failure", async () => {
  // A store that writes JSON, as Redis and Postgres do: `undefined` is lost in it.
  const saved = new Map();
  const store = {
    get: (key) => (saved.has(key) ? JSON.parse(saved.get(key)) : undefined),
    set: (key, state) => void saved.set(key, JSON.stringify(state)),
  };
  const log = [];
  let refundFails = true;
  const run = createSagaRunner(
    defineSaga({
      name: "void",
      steps: [
        { name: "reserve", run: async () => void log.push("reserve"), compensate: async () => void log.push("release") },
        {
          name: "charge",
          run: async () => void log.push("charge"),
          compensate: async () => {
            if (refundFails) throw new Error("payments are down");
            log.push("refund");
          },
        },
        {
          name: "confirm",
          run: async () => {
            throw new Error("orders are down");
          },
        },
      ],
    }),
    { store },
  );

  await assert.rejects(run({}, { mutationId: "m1" }), /payments are down/);
  assert.deepEqual(
    (await run.status("m1")).steps.map((step) => step.state),
    ["done", "done", "pending"],
  );

  refundFails = false;
  assert.equal((await run({}, { mutationId: "m1" })).code, "saga_failed");
  assert.deepEqual(log, ["reserve", "charge", "refund", "release"]);
});

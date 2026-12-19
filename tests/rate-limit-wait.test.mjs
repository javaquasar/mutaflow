// waitOnRateLimit: a run answered with "rate_limited" and retryAfterMs waits
// that long, keeps its optimistic update, and calls again with the same
// mutation id. On a fake clock, so the waits are exact.
import test from "node:test";
import assert from "node:assert/strict";

import { actionFailure, createFlow, createResourceStore, defineResource, runFlow } from "../packages/mutaflow/dist/index.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryRateLimiter, createMutationAction } from "../packages/mutaflow/dist/next/server.js";

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const limited = (retryAfterMs) => actionFailure({ code: "rate_limited", message: "Too many requests.", retryAfterMs });

function scripted(answers) {
  const calls = [];
  const action = async (input, context) => {
    calls.push({ at: Date.now(), mutationId: context.mutationId });
    const answer = answers.shift();
    return typeof answer === "function" ? answer(input) : answer;
  };
  return { calls, action };
}

test("a rate-limited run waits retryAfterMs with its optimistic update on screen, then is sent again with the same id", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const counter = defineResource("counter");
  const store = createResourceStore();
  store.set(counter, 0);
  const { calls, action } = scripted([limited(1500), { value: 1 }]);
  const flow = createFlow({
    name: "increment",
    action,
    waitOnRateLimit: true,
    optimistic: { target: counter, apply: (value) => value + 1 },
  });

  const run = runFlow(flow, {}, { store });
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(store.get(counter), 1, "the optimistic update stays while it waits");

  t.mock.timers.tick(1499);
  await settle();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await settle();

  const result = await run;
  assert.equal(result.status, "success");
  assert.deepEqual(
    calls.map((call) => call.at),
    [0, 1500],
  );
  assert.equal(calls[0].mutationId, calls[1].mutationId);
});

test("a wait longer than maxWaitMs, more waits than maxWaits, or no option at all end the run with the failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });

  const long = scripted([limited(20_000)]);
  const tooLong = await runFlow(createFlow({ name: "a", action: long.action, waitOnRateLimit: true }), {});
  assert.equal(tooLong.status, "error");
  assert.equal(tooLong.error.code, "rate_limited");
  assert.equal(long.calls.length, 1);

  const often = scripted([limited(10), limited(10), limited(10), { ok: true }]);
  const run = runFlow(createFlow({ name: "b", action: often.action, waitOnRateLimit: { maxWaits: 2 } }), {});
  for (let i = 0; i < 3; i += 1) {
    await settle();
    t.mock.timers.tick(10);
  }
  const tooOften = await run;
  assert.equal(tooOften.status, "error");
  assert.equal(often.calls.length, 3, "two waits, then the third answer ends the run");

  const plain = scripted([limited(10)]);
  assert.equal((await runFlow(createFlow({ name: "c", action: plain.action }), {})).status, "error");
  assert.equal(plain.calls.length, 1);
});

test("cancelling while it waits cancels the run and rolls the update back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const counter = defineResource("counter");
  const store = createResourceStore();
  store.set(counter, 0);
  const { calls, action } = scripted([limited(5000), { value: 1 }]);
  const controller = new AbortController();
  const flow = createFlow({
    name: "increment",
    action,
    waitOnRateLimit: true,
    optimistic: { target: counter, apply: (value) => value + 1 },
  });

  const run = runFlow(flow, {}, { store, signal: controller.signal });
  await settle();
  controller.abort();
  const result = await run;

  assert.equal(result.status, "cancelled");
  assert.equal(calls.length, 1);
  assert.equal(store.get(counter), 0);
});

test("with createMutationAction's rateLimit, a second quick run waits for the window and then goes through", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const save = defineMutation({ name: "save" });
  const saved = [];
  const serverAction = createMutationAction(
    save,
    async (input) => (saved.push([Date.now(), input.n]), { n: input.n }),
    {},
    {
      rateLimit: { limiter: createMemoryRateLimiter(), limit: 1, windowMs: 1000, key: () => "user" },
    },
  );
  const flow = save.client(serverAction, { waitOnRateLimit: true });

  assert.equal((await runFlow(flow, { n: 1 })).status, "success");
  const second = runFlow(flow, { n: 2 });
  await settle();
  t.mock.timers.tick(1000);
  await settle();

  assert.equal((await second).status, "success");
  assert.deepEqual(saved, [
    [0, 1],
    [1000, 2],
  ]);
});

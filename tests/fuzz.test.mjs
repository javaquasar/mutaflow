// Race fuzzing: the same mutations in many random orders of starts, answers
// and cancels, with an invariant checked after each case.
import test from "node:test";
import assert from "node:assert/strict";

import { createFlow, createResourceStore } from "../packages/mutaflow/dist/index.js";
import { createFuzzRandom, expectNoRaces, fuzzRaces, replayRecording } from "../packages/testkit/dist/index.js";

// The server's row, fresh for every case.
let db;

const renameFlow = (concurrency) =>
  createFlow({
    name: "renameTodo",
    action: async () => undefined, // replaced by the fuzzer's server
    ...(concurrency ? { concurrency } : {}),
    optimistic: { target: "todo", apply: (todo, input) => ({ ...todo, title: input.title }) },
    reconcile: { target: "todo", onSuccess: (_todo, saved) => saved },
  });

const setup = () => {
  db = { title: "Milk", version: 1 };
  return {
    store: createResourceStore({ todo: { ...db } }),
    server: {
      renameTodo: (input) => {
        db = { title: input.title, version: db.version + 1 };
        return { ...db };
      },
    },
  };
};

const renames = (flow) => (random) =>
  Array.from({ length: random.int(2, 4) }, () => ({
    flow,
    input: { title: random.pick(["Oat milk", "Soy milk", "Rice milk"]) },
  }));

/** What the user sees is what the server has, once every run ended. */
const screenMatchesServer = ({ store }) => {
  assert.equal(store.get("todo").title, db.title, "the screen shows another title than the server has");
};

test("finds a lost update: parallel renames whose answers come back out of order", async () => {
  const flow = renameFlow();
  const result = await fuzzRaces({ setup, operations: renames(flow), invariant: screenMatchesServer, iterations: 200 });

  assert.equal(result.ok, false);
  const { failure } = result;
  assert.match(failure.message, /another title than the server has/);
  assert.equal(failure.operations.length, 2, "shrunk to the two runs the race needs");
  assert.ok(failure.steps.some((step) => step.startsWith("answer #1")));
  assert.ok(failure.steps.indexOf("answer #1") < failure.steps.indexOf("answer #0"), "the newer answer came first");
  assert.throws(() => expectNoRaces(result), new RegExp(`seed ${failure.seed}`));
});

test("the seed repeats the failing case, and its recording replays the same wrong end state", async () => {
  const flow = renameFlow();
  const first = await fuzzRaces({ setup, operations: renames(flow), invariant: screenMatchesServer, iterations: 200 });
  const again = await fuzzRaces({
    setup,
    operations: renames(flow),
    invariant: screenMatchesServer,
    seed: first.failure.seed,
    iterations: 1,
  });

  assert.equal(again.ok, false);
  assert.deepEqual(again.failure.steps, first.failure.steps);

  const recording = JSON.parse(JSON.stringify(first.failure.recording));
  const replay = await replayRecording(recording, { flows: [flow], store: createResourceStore({ todo: { title: "Milk", version: 1 } }) });
  const lastSent = first.failure.operations.at(-1).input.title;
  assert.equal(replay.matches, true, replay.differences.join("\n"));
  assert.notEqual(replay.store.get("todo").title, lastSent, "the replay shows the stale title, as the fuzzed case did");
});

test("passes once the flow sends renames one at a time", async () => {
  const result = await fuzzRaces({ setup, operations: renames(renameFlow("queue")), invariant: screenMatchesServer, iterations: 150 });

  expectNoRaces(result);
  assert.deepEqual(result, { ok: true, cases: 150 });
});

test("faults: a lost response or a cancel after the server applied the change also loses it", async () => {
  const flow = renameFlow("queue");
  const lost = await fuzzRaces({
    setup,
    operations: renames(flow),
    invariant: screenMatchesServer,
    faults: { lostResponse: 0.3 },
    iterations: 100,
  });
  const cancelled = await fuzzRaces({
    setup,
    operations: renames(flow),
    invariant: screenMatchesServer,
    faults: { cancel: 0.3 },
    iterations: 100,
  });

  assert.equal(lost.ok, false);
  assert.equal(cancelled.ok, false);
  assert.ok(cancelled.failure.steps.some((step) => step.startsWith("cancel #")));
  assert.equal(
    lost.failure.recording.events.some((event) => event.type === "flow:error"),
    true,
  );
});

test("an invariant that returns false fails the case, and the random source is seeded", async () => {
  const result = await fuzzRaces({
    setup,
    operations: () => [{ flow: renameFlow(), input: { title: "x" } }],
    invariant: () => false,
    iterations: 3,
  });

  assert.equal(result.cases, 1);
  assert.equal(result.failure.message, "the invariant returned false");

  const a = createFuzzRandom(42);
  const b = createFuzzRandom(42);
  const draws = Array.from({ length: 5 }, () => a.next());
  assert.deepEqual(
    Array.from({ length: 5 }, () => b.next()),
    draws,
  );
  assert.ok(draws.every((value) => value >= 0 && value < 1));
  assert.ok([1, 2, 3].includes(createFuzzRandom(7).int(1, 3)));
});

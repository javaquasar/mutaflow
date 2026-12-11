// How much mutaflow costs per call, and how that grows with subscribers and
// history. Each benchmark is timed in "reference units": its time divided by
// the time of a fixed piece of plain JavaScript measured in the same run, so
// the numbers mean the same on a laptop and on a CI runner. A benchmark that
// costs more than its budget in scripts/bench-budget.json fails.
//
// Scaling checks compare one benchmark with another (1 000 subscribers against
// 10, say) and catch work that grows faster than it should.
//
//   npm run bench               check the budgets
//   npm run bench -- --update   write the current costs, plus headroom, as budgets
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createFlow,
  createMutationEventStore,
  createResourceStore,
  defineResource,
  optimistic,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";
import { createMemoryIdempotencyStore, withFlowContract } from "../packages/mutaflow/dist/next/server.js";
import { createInvalidationHub } from "../packages/mutaflow/dist/realtime.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const budgetFile = path.join(root, "scripts", "bench-budget.json");
const update = process.argv.includes("--update");
const HEADROOM = 2;
const SAMPLES = 7;
const SAMPLE_MS = 150;

/** The fixed work every benchmark is compared with: a little of everything mutaflow does. */
function reference() {
  const todos = [];
  for (let index = 0; index < 20; index += 1) todos.push({ id: String(index), done: index % 2 === 0 });
  const next = todos.map((todo) => (todo.id === "7" ? { ...todo, done: !todo.done } : todo));
  const set = new Set(next.map((todo) => todo.id));
  return JSON.stringify(next).length + set.size;
}

/** Median nanoseconds per call of `fn` (awaited when it returns a promise). */
async function measure(fn) {
  const probe = fn();
  const isAsync = probe instanceof Promise;
  await probe;

  // Warm up, and find how many calls fill a sample.
  let batch = 1;
  for (;;) {
    const start = performance.now();
    if (isAsync) for (let index = 0; index < batch; index += 1) await fn();
    else for (let index = 0; index < batch; index += 1) fn();
    if (performance.now() - start > SAMPLE_MS / 4) break;
    batch *= 2;
  }
  batch *= 4;

  const samples = [];
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const start = performance.now();
    if (isAsync) for (let index = 0; index < batch; index += 1) await fn();
    else for (let index = 0; index < batch; index += 1) fn();
    samples.push(((performance.now() - start) * 1e6) / batch);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

const todosKey = defineResource("todos");
let calls = 0;
/** A new listener each time: subscribing the same function twice counts once. */
const listener = () => () => {
  calls += 1;
};

function subscribed(count, subscribe) {
  for (let index = 0; index < count; index += 1) subscribe(listener());
}

/** Each returns the function to time. Setup is not timed. */
const BENCHMARKS = {
  "runFlow: a run with no options": () => {
    const flow = createFlow({ name: "save", action: async (input) => input });
    return () => runFlow(flow, { id: "1" });
  },
  "runFlow: optimistic update, events and a resource store": () => {
    const events = createMutationEventStore();
    const store = createResourceStore();
    store.set(
      todosKey,
      Array.from({ length: 20 }, (_, index) => ({ id: String(index), done: false })),
    );
    const flow = createFlow({
      name: "toggle",
      action: async (input) => input,
      optimistic: optimistic.update({
        target: todosKey,
        match: (todo, input) => todo.id === input.id,
        update: (todo, input) => ({ ...todo, done: input.done }),
      }),
    });
    let done = false;
    return () => runFlow(flow, { id: "7", done: (done = !done) }, { events, store });
  },
  "runFlow: a failure that rolls back": () => {
    const store = createResourceStore();
    store.set(todosKey, [{ id: "1", done: false }]);
    const flow = createFlow({
      name: "toggle",
      action: async () => {
        throw new Error("offline");
      },
      optimistic: optimistic.update({ target: todosKey, match: (todo) => todo.id === "1", update: (todo) => ({ ...todo, done: true }) }),
    });
    return () => runFlow(flow, { id: "1" }, { store });
  },
  "events: a run seen by 10 subscribers": () => {
    const events = createMutationEventStore({ limit: 30 });
    subscribed(10, events.subscribe);
    const flow = createFlow({ name: "save", action: async (input) => input });
    return () => runFlow(flow, {}, { events });
  },
  "events: a run seen by 1 000 subscribers": () => {
    const events = createMutationEventStore({ limit: 30 });
    subscribed(1000, events.subscribe);
    const flow = createFlow({ name: "save", action: async (input) => input });
    return () => runFlow(flow, {}, { events });
  },
  "events: a run with a full log of 30 events": () => {
    const events = createMutationEventStore({ limit: 30 });
    const flow = createFlow({ name: "save", action: async (input) => input });
    return () => runFlow(flow, {}, { events });
  },
  "events: a run with a full log of 1 000 events": () => {
    const events = createMutationEventStore();
    const flow = createFlow({ name: "save", action: async (input) => input });
    return async () => {
      while (events.getEvents().length < 1000) await runFlow(flow, {}, { events });
      return runFlow(flow, {}, { events });
    };
  },
  "store: set a resource with 10 subscribers on other resources": () => {
    const store = createResourceStore();
    for (let index = 0; index < 10; index += 1) store.subscribe(`other-${index}`, listener());
    let value = 0;
    return () => store.set(todosKey, (value += 1));
  },
  "store: set a resource with 1 000 subscribers on other resources": () => {
    const store = createResourceStore();
    for (let index = 0; index < 1000; index += 1) store.subscribe(`other-${index}`, listener());
    let value = 0;
    return () => store.set(todosKey, (value += 1));
  },
  "store: set a resource with 1 000 subscribers on it": () => {
    const store = createResourceStore();
    for (let index = 0; index < 1000; index += 1) store.subscribe(todosKey, listener());
    let value = 0;
    return () => store.set(todosKey, (value += 1));
  },
  "outbox: a run kept in memory storage until it succeeds": () => {
    const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [] });
    const flow = createFlow({ name: "save", action: async (input) => input });
    return () => runFlow(flow, { id: "1" }, { outbox });
  },
  "server: an action with idempotency, in memory": () => {
    const action = withFlowContract(
      {},
      async (input) => input,
      {},
      { name: "save", idempotency: { store: createMemoryIdempotencyStore() } },
    );
    let id = 0;
    return () => action({ id: "1" }, { mutationId: `m${(id += 1)}` });
  },
  "realtime: a message to 1 000 subscribers": () => {
    const hub = createInvalidationHub();
    subscribed(1000, hub.subscribe);
    return () => hub.publish({ action: "rename", invalidations: [{ kind: "tag", value: "todos" }] });
  },
};

/** [slower, faster, at most]: `slower` may cost at most `at most` times `faster`. */
const SCALING = [
  // 100 times the subscribers: the listeners are called, so it costs more, but not 100 times the run.
  ["events: a run seen by 1 000 subscribers", "events: a run seen by 10 subscribers", 30],
  // Subscribers of other resources are not called and cost nothing.
  ["store: set a resource with 1 000 subscribers on other resources", "store: set a resource with 10 subscribers on other resources", 3],
  // A full log is copied on every event, so that each snapshot stays the same object for React.
  ["events: a run with a full log of 1 000 events", "events: a run with a full log of 30 events", 8],
];

const referenceNs = await measure(reference);
const results = {};

for (const [name, setup] of Object.entries(BENCHMARKS)) {
  const ns = await measure(setup());
  results[name] = { ns, units: ns / referenceNs };
}

// The subscriber benchmarks call their listeners, or they measure nothing.
if (calls === 0) throw new Error("No listener was called: the subscriber benchmarks are broken.");

/** The budgets; none before the first `--update`. */
function readBudgets() {
  try {
    return JSON.parse(readFileSync(budgetFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

const budgets = readBudgets();
const failures = [];
const rows = [];

for (const [name, { ns, units }] of Object.entries(results)) {
  const budget = budgets[name];
  const over = budget !== undefined && units > budget;
  if (over) failures.push(`${name}: ${units.toFixed(2)} units, budget ${budget}`);
  rows.push(
    `${over ? "✗" : "✓"} ${name.padEnd(68)} ${(ns / 1000).toFixed(2).padStart(8)} µs ${units.toFixed(2).padStart(7)} units${budget === undefined ? "" : ` / ${budget}`}`,
  );
}

for (const [slower, faster, limit] of SCALING) {
  const ratio = results[slower].ns / results[faster].ns;
  const over = ratio > limit;
  if (over) failures.push(`${slower} costs ${ratio.toFixed(1)}× ${faster}, at most ${limit}×`);
  rows.push(
    `${over ? "✗" : "✓"} ${`${slower} / ${faster.split(": ")[1]}`.slice(0, 68).padEnd(68)} ${ratio.toFixed(1).padStart(8)} ×  (at most ${limit}×)`,
  );
}

console.log(`Reference: ${referenceNs.toFixed(0)} ns. Units: the cost of one call in references.\n`);
console.log(rows.join("\n"));

if (update) {
  const next = Object.fromEntries(
    Object.entries(results).map(([name, { units }]) => [name, Math.max(0.05, Math.ceil(units * HEADROOM * 100) / 100)]),
  );
  writeFileSync(budgetFile, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`\nWrote ${path.relative(root, budgetFile)}: the current costs times ${HEADROOM}.`);
} else if (failures.length > 0) {
  console.error(`\n${failures.length} over budget:\n${failures.map((failure) => `  ${failure}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log("\nAll within budget.");
}

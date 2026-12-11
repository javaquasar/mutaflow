// Property tests: what the README promises, checked over hundreds of random
// sequences of runs, answers, failures, cancels, refetches, lost connections and
// reloads, against a model small enough to be obviously right.
//
// Each case is made from a seed. A failure prints the seed and the steps; run
//   PROPERTY_SEED=<seed> PROPERTY_RUNS=1 node --test tests/properties.test.mjs
// to repeat it. PROPERTY_RUNS=5000 looks harder.
import test from "node:test";
import assert from "node:assert/strict";

import {
  createFlow,
  createIdRegistry,
  createResourceStore,
  isDependencyError,
  isMutationSkippedError,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { createMemoryIdempotencyStore, withFlowContract } from "../packages/mutaflow/dist/next/server.js";
import { createMemoryOutboxStorage, createMutationOutbox } from "../packages/mutaflow/dist/outbox.js";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 200);
const FIRST_SEED = Number(process.env.PROPERTY_SEED ?? 1);

/** mulberry32: small, fast, and the same sequence for the same seed everywhere. */
function createRandom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (items) => items[Math.floor(next() * items.length)],
    chance: (p) => next() < p,
  };
}

/** Runs the property once per seed; a failure names the seed and the steps that led to it. */
async function forAll(property) {
  for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed += 1) {
    const steps = [];
    try {
      await property(createRandom(seed), (step) => steps.push(step));
    } catch (error) {
      error.message = `seed ${seed} (PROPERTY_SEED=${seed} PROPERTY_RUNS=1), after:\n  ${steps.join("\n  ")}\n${error.message}`;
      throw error;
    }
  }
}

/** Lets promises, timers of 0 ms and the runs they start settle. */
async function settle() {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const offline = () => new TypeError("Failed to fetch");

// --- The store: layers over a confirmed value ----------------------------------

const layerKinds = {
  append:
    (tag) =>
    (list = []) => [...list, tag],
  dropFirst:
    () =>
    (list = []) =>
      list.slice(1),
  // An update of an item that may be gone from fresh data: it throws then.
  mark:
    (tag) =>
    (list = []) => {
      if (!list.includes(tag)) throw new Error(`${tag} is gone`);
      return list.map((item) => (item === tag ? `${item}!` : item));
    },
};

function randomLayer(random, tags) {
  const kind = random.pick(["append", "append", "dropFirst", "mark"]);
  const tag = random.pick(tags);
  return { label: `${kind}(${tag})`, apply: layerKinds[kind](tag) };
}

/** The model: the view is the confirmed value with each layer applied in order, skipping those that throw. */
function viewOf(base, layers) {
  return layers.reduce((value, layer) => {
    try {
      return layer.apply(value);
    } catch {
      return value;
    }
  }, base);
}

test("store: the view is always the confirmed value with the pending layers on top, in order", async () => {
  await forAll(async (random, step) => {
    const tags = ["a", "b", "c", "d"];
    const store = createResourceStore({ list: [] });
    let base = [];
    let layers = []; // { id, label, apply }
    let notified = 0;
    store.subscribe("list", () => (notified += 1));
    let nextId = 0;

    for (let i = 0; i < random.int(5, 30); i += 1) {
      const op = random.pick(["add", "add", "replace", "remove", "commit", "commit", "set", "update"]);
      const before = notified;
      if (op === "add" || (op === "replace" && layers.length > 0)) {
        const id = op === "add" ? `run-${nextId++}` : random.pick(layers).id;
        const layer = randomLayer(random, tags);
        step(`${op} ${id} ${layer.label}`);
        // Added on top, or replaced where it is: it must apply, or nothing changes.
        const next =
          op === "add" ? [...layers, { id, ...layer }] : layers.map((existing) => (existing.id === id ? { id, ...layer } : existing));
        let throws = false;
        try {
          next.reduce((value, current) => (current.id === id ? current.apply(value) : viewOf(value, [current])), base);
        } catch {
          throws = true;
        }
        if (throws) {
          assert.throws(() => store.addLayer("list", id, layer.apply));
        } else {
          store.addLayer("list", id, layer.apply);
          layers = next;
        }
      } else if (op === "remove" && layers.length > 0) {
        const { id } = random.pick(layers);
        step(`remove ${id}`);
        assert.equal(store.removeLayer("list", id), true);
        layers = layers.filter((layer) => layer.id !== id);
      } else if (op === "commit" && layers.length > 0) {
        const layer = random.pick(layers);
        const reconcile = random.chance(0.3) ? (list = []) => list.filter((item) => item !== "c") : undefined;
        step(`commit ${layer.id}${reconcile ? " then drop c" : ""}`);
        assert.equal(store.commitLayer("list", layer.id, reconcile), true);
        base = viewOf(base, [layer]);
        if (reconcile) base = reconcile(base);
        layers = layers.filter((existing) => existing.id !== layer.id);
      } else if (op === "set") {
        const fresh = tags.filter(() => random.chance(0.5));
        step(`set ${JSON.stringify(fresh)}`);
        store.set("list", fresh);
        base = fresh;
      } else if (op === "update") {
        step("update: append z");
        store.update("list", (list = []) => [...list, "z"]);
        base = [...base, "z"];
      } else {
        // A layer that is not there: nothing to take away or commit.
        step(`${op} of an unknown run`);
        assert.equal(op === "commit" ? store.commitLayer("list", "nobody") : store.removeLayer("list", "nobody"), false);
        continue;
      }

      assert.deepEqual(store.getConfirmed("list"), base, "the confirmed value");
      assert.deepEqual(store.get("list"), viewOf(base, layers), "the view");
      assert.equal(store.pendingLayers("list"), layers.length, "the pending layers");
      const view = store.get("list");
      assert.equal(store.get("list"), view, "the same reference between reads");
      if (op !== "add" && op !== "replace") assert.ok(notified > before, "subscribers hear every change");
    }
  });
});

// --- Runs: what the user sees, whatever the order of answers ---------------------

test("runs: in flight, the screen is the confirmed state plus each pending change in start order; at the end, the server's", async () => {
  await forAll(async (random, step) => {
    const keys = ["a", "b", "c"];
    const server = { flags: { a: false, b: false, c: false } };
    const pending = new Map(); // run id -> { input, answer, controller, promise, applied }
    const flow = createFlow({
      name: "setFlag",
      action: (input, context) => {
        const answer = deferred();
        const entry = pending.get(input.run);
        entry.answer = answer;
        // Like fetch(url, { signal }): stops when the run is cancelled. A Server Action cannot.
        if (entry.honorsSignal) context.signal.addEventListener("abort", () => answer.reject(new DOMException("Aborted", "AbortError")));
        return answer.promise;
      },
      optimistic: { target: "flags", apply: (flags, input) => ({ ...flags, [input.key]: input.value }) },
    });
    const store = createResourceStore({ flags: { ...server.flags } });
    let confirmed = { ...server.flags };
    const order = []; // runs in flight, in start order
    const ended = new Map(); // run id -> expected status
    let runs = 0;

    for (let i = 0; i < random.int(4, 25); i += 1) {
      const live = order.filter((run) => pending.get(run).answer);
      const op = random.pick(["start", "start", "succeed", "fail", "cancel", "apply-then-refetch", "refetch"]);
      if (op === "start" || live.length === 0) {
        const run = `r${runs++}`;
        const input = { run, key: random.pick(keys), value: random.chance(0.5) };
        const controller = new AbortController();
        pending.set(run, { input, controller, applied: false, honorsSignal: random.chance(0.5) });
        step(`start ${run} ${input.key}=${input.value}${pending.get(run).honorsSignal ? "" : " (cannot be stopped)"}`);
        pending.get(run).promise = runFlow(flow, input, { store, signal: controller.signal });
        order.push(run);
      } else {
        const run = random.pick(live);
        const entry = pending.get(run);
        if (op === "succeed") {
          step(`${run} succeeds`);
          // An answer the server gave is kept, even for a run cancelled after it was sent.
          if (!entry.applied) server.flags[entry.input.key] = entry.input.value;
          entry.answer.resolve({ ok: true });
          confirmed = { ...confirmed, [entry.input.key]: entry.input.value };
          ended.set(run, "success");
          order.splice(order.indexOf(run), 1);
        } else if (op === "fail" && !entry.applied) {
          step(`${run} fails`);
          entry.answer.reject(new Error("refused"));
          // A run whose cancel came while its request was out ends as cancelled.
          ended.set(run, entry.controller.signal.aborted ? "cancelled" : "error");
          order.splice(order.indexOf(run), 1);
        } else if (op === "cancel" && !entry.applied && !entry.controller.signal.aborted) {
          entry.controller.abort();
          if (entry.honorsSignal) {
            step(`${run} is cancelled, and its request stops`);
            ended.set(run, "cancelled");
            order.splice(order.indexOf(run), 1);
          } else {
            // The request is out and cannot be stopped: the run waits for its answer.
            step(`${run} is cancelled, but its request cannot be stopped`);
          }
        } else if (op === "apply-then-refetch" && !entry.applied) {
          // The server applied it, the answer is still on its way, and a refetch lands first.
          step(`${run} applied on the server, then a refetch`);
          server.flags[entry.input.key] = entry.input.value;
          entry.applied = true;
          store.set("flags", { ...server.flags });
          confirmed = { ...server.flags };
        } else {
          step("refetch");
          store.set("flags", { ...server.flags });
          confirmed = { ...server.flags };
        }
      }
      await settle();

      const expected = order.reduce((flags, run) => ({ ...flags, [pending.get(run).input.key]: pending.get(run).input.value }), confirmed);
      assert.deepEqual(store.get("flags"), expected, "the screen");
      assert.deepEqual(store.getConfirmed("flags"), confirmed, "the confirmed state");
      assert.equal(store.pendingLayers("flags"), order.length, "one layer per run in flight");
    }

    // Every run ends, then a refetch: the screen is what the server has.
    for (const run of [...order]) {
      const entry = pending.get(run);
      if (!entry.answer) continue;
      if (!entry.applied) server.flags[entry.input.key] = entry.input.value;
      entry.answer.resolve({ ok: true });
      ended.set(run, "success");
    }
    await settle();
    for (const [run, status] of ended) assert.equal((await pending.get(run).promise).status, status, `${run} ended as ${status}`);
    store.set("flags", { ...server.flags });
    assert.deepEqual(store.get("flags"), server.flags, "after a refetch, the server's state and nothing else");
    assert.equal(store.pendingLayers("flags"), 0);
  });
});

// --- Concurrency per key -----------------------------------------------------------

test("queue: per key, one action at a time, in the order the runs started; a run cancelled before its turn is never sent", async () => {
  await forAll(async (random, step) => {
    const calls = []; // { run, key, answer }
    const flow = createFlow({
      name: "save",
      concurrency: { mode: "queue", key: (input) => input.key },
      action: (input) => {
        const answer = deferred();
        calls.push({ run: input.run, key: input.key, answer });
        return answer.promise;
      },
    });
    const runs = new Map(); // run -> { key, controller, promise, cancelled }
    let count = 0;

    for (let i = 0; i < random.int(4, 25); i += 1) {
      const open = calls.filter((call) => !call.done);
      const op = random.pick(["start", "start", "answer", "answer", "cancel"]);
      if (op === "answer" && open.length > 0) {
        const call = random.pick(open);
        step(`answer ${call.run}`);
        call.done = true;
        call.answer.resolve(call.run);
      } else if (op === "cancel" && runs.size > 0) {
        const [run, entry] = random.pick([...runs]);
        step(`cancel ${run}`);
        if (!calls.some((call) => call.run === run)) entry.cancelledBeforeTurn = true;
        entry.controller.abort();
      } else {
        const run = `r${count++}`;
        const key = random.pick(["a", "b"]);
        step(`start ${run} on ${key}`);
        const controller = new AbortController();
        runs.set(run, { key, controller, promise: runFlow(flow, { run, key }, { signal: controller.signal }) });
      }
      await settle();

      for (const key of ["a", "b"]) {
        const inFlight = calls.filter((call) => call.key === key && !call.done);
        assert.ok(inFlight.length <= 1, `at most one action in flight for ${key}: ${inFlight.map((call) => call.run)}`);
      }
    }

    // Answer everything that is still asked.
    for (let guard = 0; guard < 100 && calls.some((call) => !call.done); guard += 1) {
      for (const call of calls.filter((current) => !current.done)) {
        call.done = true;
        call.answer.resolve(call.run);
      }
      await settle();
    }

    for (const key of ["a", "b"]) {
      const started = [...runs].filter(([, entry]) => entry.key === key).map(([run]) => run);
      const sent = calls.filter((call) => call.key === key).map((call) => call.run);
      assert.deepEqual(
        sent,
        started.filter((run) => sent.includes(run)),
        `${key}: sent in the order they started`,
      );
      for (const run of started) {
        if (runs.get(run).cancelledBeforeTurn) assert.ok(!sent.includes(run), `${run} was cancelled before its turn and not sent`);
      }
    }
    for (const [run, entry] of runs) {
      const result = await entry.promise;
      if (!entry.controller.signal.aborted) assert.equal(result.status, "success", `${run} was not cancelled and is saved`);
    }
  });
});

test("drop: while a run of a key is in flight, the other runs of that key are skipped and never sent", async () => {
  await forAll(async (random, step) => {
    const calls = [];
    const flow = createFlow({
      name: "pay",
      concurrency: { mode: "drop", key: (input) => input.key },
      action: (input) => {
        const answer = deferred();
        calls.push({ ...input, answer });
        return answer.promise;
      },
    });
    const results = [];
    let count = 0;
    for (let i = 0; i < random.int(4, 25); i += 1) {
      const open = calls.filter((call) => !call.done);
      if (random.chance(0.4) && open.length > 0) {
        const call = random.pick(open);
        step(`answer ${call.run}`);
        call.done = true;
        call.answer.resolve(call.run);
      } else {
        const run = `r${count++}`;
        const key = random.pick(["a", "b"]);
        const busy = open.some((call) => call.key === key);
        step(`start ${run} on ${key}${busy ? " (busy)" : ""}`);
        results.push({ run, busy, promise: runFlow(flow, { run, key }) });
      }
      await settle();
    }
    for (const call of calls.filter((current) => !current.done)) call.answer.resolve(call.run);
    await settle();
    for (const { run, busy, promise } of results) {
      const result = await promise;
      if (busy) {
        assert.equal(result.status, "cancelled", `${run} was skipped`);
        assert.ok(isMutationSkippedError(result.error));
        assert.ok(!calls.some((call) => call.run === run), `${run} was not sent`);
      } else {
        assert.equal(result.status, "success", `${run} went through`);
      }
    }
  });
});

test("latest: only the newest run of a key is sent, the ones it replaced are not, and the last value typed is what stays", async () => {
  await forAll(async (random, step) => {
    const calls = [];
    const flow = createFlow({
      name: "rename",
      concurrency: { mode: "latest", key: (input) => input.key },
      action: (input) => {
        // Sent only while it is the newest run of its key: older ones are superseded, not sent.
        assert.equal(input.value, last[input.key], `${input.value} sent while ${last[input.key]} was typed after it`);
        const answer = deferred();
        calls.push({ ...input, answer });
        return answer.promise;
      },
      optimistic: { target: "names", apply: (names, input) => ({ ...names, [input.key]: input.value }) },
      reconcile: { target: "names", onSuccess: (names, result) => ({ ...names, [result.key]: result.value }) },
    });
    const store = createResourceStore({ names: { a: "", b: "" } });
    const last = {};
    const promises = [];
    let count = 0;
    for (let i = 0; i < random.int(3, 20); i += 1) {
      const open = calls.filter((call) => !call.done);
      if (random.chance(0.45) && open.length > 0) {
        const call = random.pick(open);
        step(`answer ${call.value}`);
        call.done = true;
        call.answer.resolve({ key: call.key, value: call.value });
      } else {
        const key = random.pick(["a", "b"]);
        const value = `${key}${count++}`;
        step(`type ${value}`);
        last[key] = value;
        promises.push(runFlow(flow, { key, value }, { store }).then((result) => ({ value, result })));
      }
      await settle();
      // On screen, at every moment: the last value typed for each key.
      for (const [key, value] of Object.entries(last)) assert.equal(store.get("names")[key], value, `${key} on screen`);
    }
    // Answer until nothing is asked: the run that waited goes once the one before it ends.
    for (let guard = 0; guard < 100 && calls.some((call) => !call.done); guard += 1) {
      for (const call of calls.filter((current) => !current.done)) {
        call.done = true;
        call.answer.resolve({ key: call.key, value: call.value });
      }
      await settle();
    }
    const sent = new Set(calls.map((call) => call.value));
    for (const { value, result } of await Promise.all(promises)) {
      if (sent.has(value)) {
        assert.equal(result.status, "success", `${value} was sent and saved`);
      } else {
        assert.equal(result.status, "cancelled", `${value} was superseded`);
        assert.equal(result.error.reason, "superseded");
      }
    }
    for (const key of ["a", "b"]) {
      const inFlightAtOnce = calls.filter((call) => call.key === key && !call.done).length;
      assert.equal(inFlightAtOnce, 0);
    }
    for (const [key, value] of Object.entries(last)) {
      assert.equal(store.get("names")[key], value, `${key} on screen at the end`);
      assert.equal(store.getConfirmed("names")[key], value, `${key} confirmed at the end`);
    }
    assert.equal(store.pendingLayers("names"), 0);
  });
});

// --- Outbox: each change reaches the server exactly once ---------------------------

test("outbox: through lost connections, lost answers and reloads, every change is applied once", async () => {
  await forAll(async (random, step) => {
    const applied = new Map(); // title -> times the server applied it
    const network = { online: true, loseAnswers: false };
    const handler = withFlowContract(
      {},
      async (input) => {
        applied.set(input.title, (applied.get(input.title) ?? 0) + 1);
        return { title: input.title };
      },
      {},
      { name: "save", idempotency: { store: createMemoryIdempotencyStore() } },
    );
    const flow = createFlow({
      name: "save",
      action: async (input, context) => {
        await new Promise((resolve) => setImmediate(resolve));
        if (!network.online) throw offline();
        const result = await handler(input, { mutationId: context.mutationId });
        if (network.loseAnswers) throw offline(); // applied, but the answer never came back
        return result;
      },
    });
    const storage = createMemoryOutboxStorage();
    const open = () => createMutationOutbox({ storage, flows: [flow], retryDelayMs: () => 0 });
    let outbox = open();
    const titles = [];
    let inFlight = [];

    for (let i = 0; i < random.int(4, 20); i += 1) {
      const op = random.pick(["save", "save", "save", "network", "answers", "flush", "reload"]);
      if (op === "save") {
        const title = `t${titles.length}`;
        titles.push(title);
        step(`save ${title} (${network.online ? "online" : "offline"}${network.loseAnswers ? ", answers lost" : ""})`);
        inFlight.push(runFlow(flow, { title }, { outbox, retries: random.int(0, 1) }));
      } else if (op === "network") {
        network.online = !network.online;
        step(network.online ? "back online" : "offline");
      } else if (op === "answers") {
        network.loseAnswers = !network.loseAnswers;
        step(network.loseAnswers ? "answers get lost" : "answers arrive");
      } else if (op === "flush") {
        step("flush");
        await outbox.flush({ force: true });
      } else {
        // The page closes once what it was doing is done, and opens again.
        step("reload");
        await Promise.all(inFlight);
        inFlight = [];
        outbox = open();
      }
      await settle();
      for (const [title, times] of applied) assert.ok(times <= 1, `${title} applied ${times} times`);
    }

    // Back online with answers: everything queued goes out.
    await Promise.all(inFlight);
    network.online = true;
    network.loseAnswers = false;
    step("online, flush until empty");
    for (let guard = 0; guard < 20 && outbox.getSnapshot().length > 0; guard += 1) await outbox.flush({ force: true });

    assert.deepEqual(outbox.getSnapshot(), [], "nothing left in the outbox");
    for (const title of titles) assert.equal(applied.get(title), 1, `${title} applied exactly once`);
  });
});

// --- Temporary ids: the server never sees one --------------------------------------

test("temporary ids: the server never gets one; runs on an item whose create failed fail without a request", async () => {
  await forAll(async (random, step) => {
    const ids = createIdRegistry();
    const creates = []; // { tempId, answer, done }
    const toggled = []; // ids the server got in toggles
    const createTodo = createFlow({
      name: "createTodo",
      tempId: { from: (input) => input.id, to: (result) => result.id },
      action: (input) => {
        const answer = deferred();
        creates.push({ tempId: input.id, answer });
        return answer.promise;
      },
    });
    const toggleTodo = createFlow({
      name: "toggleTodo",
      action: async (input) => {
        toggled.push(input.id);
        return input;
      },
    });
    const todos = []; // { tempId, fate: "pending" | "created" | "failed", real }
    const toggles = []; // { todo, promise, fateAtStart }
    let real = 0;

    for (let i = 0; i < random.int(4, 25); i += 1) {
      const open = creates.filter((create) => !create.done);
      const op = random.pick(["create", "toggle", "toggle", "answer", "answer"]);
      if (op === "create" || todos.length === 0) {
        const tempId = ids.create();
        step(`create ${tempId}`);
        const todo = { tempId, fate: "pending" };
        todos.push(todo);
        todo.promise = runFlow(createTodo, { id: tempId, title: "x" }, { ids });
      } else if (op === "toggle") {
        const todo = random.pick(todos);
        step(`toggle ${todo.tempId} (${todo.fate})`);
        toggles.push({ todo, fateAtStart: todo.fate, promise: runFlow(toggleTodo, { id: todo.tempId, done: true }, { ids }) });
      } else if (open.length > 0) {
        const create = random.pick(open);
        const todo = todos.find((current) => current.tempId === create.tempId);
        create.done = true;
        if (random.chance(0.75)) {
          todo.fate = "created";
          todo.real = `real-${real++}`;
          step(`${todo.tempId} created as ${todo.real}`);
          create.answer.resolve({ id: todo.real });
        } else {
          todo.fate = "failed";
          step(`${todo.tempId} failed`);
          create.answer.reject(new Error("refused"));
        }
      }
      await settle();
      for (const id of toggled) assert.doesNotMatch(id, /^tmp_/, "the server got a temporary id");
    }

    for (const create of creates.filter((current) => !current.done)) {
      const todo = todos.find((current) => current.tempId === create.tempId);
      todo.fate = "created";
      todo.real = `real-${real++}`;
      create.answer.resolve({ id: todo.real });
    }
    await settle();

    for (const { todo, promise } of toggles) {
      const result = await promise;
      if (todo.fate === "failed") {
        assert.equal(result.status, "error");
        assert.ok(isDependencyError(result.error), "a run on a failed create fails with DependencyError");
      } else {
        assert.equal(result.status, "success");
        assert.equal(result.data.id, todo.real, "sent with the real id");
      }
    }
    const sentForFailed = toggled.filter((id) => !todos.some((todo) => todo.real === id));
    assert.deepEqual(sentForFailed, [], "no request for an item whose create failed");
    for (const id of toggled) assert.doesNotMatch(id, /^tmp_/);
  });
});

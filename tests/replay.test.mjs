// Record and replay: the runs of a page as they happened, run again in a test
// in the same order, against the flow code of now.
import test from "node:test";
import assert from "node:assert/strict";

import {
  conflictFailure,
  createFlow,
  createMutationEventStore,
  createRecording,
  createResourceStore,
  getConflict,
  parseRecording,
  runFlow,
} from "../packages/mutaflow/dist/index.js";
import { expectReplayToMatch, replayRecording } from "../packages/testkit/dist/index.js";

/** An action whose calls the test answers by hand, in any order. */
function createServer() {
  const calls = [];
  const action = (input, context) =>
    new Promise((resolve, reject) => {
      calls.push({ input, context, resolve, reject });
    });
  return { calls, action };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function until(condition) {
  for (let i = 0; i < 200 && !condition(); i += 1) await tick();
  assert.ok(condition(), "timed out");
}

/** A rename that shows the new title at once and writes the server's answer back. */
function renameFlow(action, extra = {}) {
  return createFlow({
    name: "renameTodo",
    action,
    optimistic: {
      target: "todo:t1",
      apply: (current, input) => ({ ...current, title: input.title }),
    },
    reconcile: { target: "todo:t1", onSuccess: (_current, result) => result },
    ...extra,
  });
}

/** Records the race: two renames, the second answered first. Returns the recording and the store. */
async function recordLostUpdate(flow, server) {
  const events = createMutationEventStore();
  const store = createResourceStore({ "todo:t1": { id: "t1", title: "Milk", version: 1 } });

  const first = runFlow(flow, { id: "t1", title: "Oat milk" }, { events, store });
  await until(() => server.calls.length === 1);
  const second = runFlow(flow, { id: "t1", title: "Soy milk" }, { events, store });
  await until(() => server.calls.length === 2);

  server.calls[1].resolve({ id: "t1", title: "Soy milk", version: 3 });
  await second;
  server.calls[0].resolve({ id: "t1", title: "Oat milk", version: 2 });
  await first;

  return { recording: createRecording(events), store };
}

test("a recording keeps the runs in order with their data, and survives JSON", async () => {
  const events = createMutationEventStore();
  const flow = createFlow({ name: "save", action: async (input) => ({ saved: input.text }) });
  await runFlow(flow, { text: "hello" }, { events, mutationId: "m-1" });

  const recording = parseRecording(JSON.stringify(createRecording(events)));

  assert.equal(recording.format, "mutaflow.recording");
  assert.equal(recording.version, 1);
  assert.deepEqual(
    recording.events.map((event) => event.type),
    ["flow:start", "flow:success"],
  );
  assert.deepEqual(recording.events[0].input, { text: "hello" });
  assert.equal(recording.events[0].mutationId, "m-1");
  assert.deepEqual(recording.events[1].result, { saved: "hello" });
});

test("createRecording filters runs, leaves out other tabs and cut runs, and redacts", async () => {
  const events = createMutationEventStore();
  const save = createFlow({ name: "save", action: async () => "ok" });
  const pay = createFlow({ name: "pay", action: async () => "paid" });
  await runFlow(save, { secret: "s3cret" }, { events, flowId: "f-save" });
  await runFlow(pay, { card: "4242" }, { events, flowId: "f-pay" });
  const log = [
    // A run whose start fell out of the log, and an event of another tab.
    { type: "flow:success", flowId: "f-cut", flowName: "save", attempt: 1, stage: "success", timestamp: 1 },
    ...events.getEvents(),
    { type: "flow:start", flowId: "f-remote", flowName: "save", attempt: 1, stage: "running", timestamp: 2, origin: "tab_2" },
  ];

  assert.deepEqual([...new Set(createRecording(log).events.map((event) => event.flowId))], ["f-save", "f-pay"]);
  assert.deepEqual([...new Set(createRecording(log, { flowNames: ["pay"] }).events.map((event) => event.flowId))], ["f-pay"]);
  assert.deepEqual([...new Set(createRecording(log, { flowIds: ["f-save"] }).events.map((event) => event.flowId))], ["f-save"]);
  assert.equal(createRecording(log, { includeData: false }).events[0].input, undefined);

  const redacted = createRecording(log, {
    redact: (event) => (event.input?.card ? { ...event, input: { card: "****" } } : event),
  });
  assert.deepEqual(redacted.events.find((event) => event.flowId === "f-pay").input, { card: "****" });
});

test("parseRecording refuses what is not a recording", () => {
  assert.throws(() => parseRecording("[]"), /not a mutaflow recording/);
  assert.throws(() => parseRecording({ format: "mutaflow.recording", version: 2, events: [] }), /version 2 is not supported/);
});

test("a race that lost an update replays to the same wrong state", async () => {
  const server = createServer();
  const { recording, store } = await recordLostUpdate(renameFlow(server.action), server);
  // The bug: the first answer arrived last and overwrote the newer title.
  assert.equal(store.get("todo:t1").title, "Oat milk");

  const replay = await replayRecording(JSON.stringify(recording), {
    flows: [
      renameFlow(async () => {
        throw new Error("the replay answers with the recorded results");
      }),
    ],
    store: createResourceStore({ "todo:t1": { id: "t1", title: "Milk", version: 1 } }),
  });

  expectReplayToMatch(replay);
  assert.equal(replay.runs.length, 2);
  assert.ok(replay.runs.every((run) => run.matches && run.result.status === "success"));
  assert.equal(replay.store.get("todo:t1").title, "Oat milk");
});

test("the replay checks a fix: with concurrency queue, the newer title stays", async () => {
  const server = createServer();
  const { recording } = await recordLostUpdate(renameFlow(server.action), server);

  const fixed = renameFlow(async () => {}, { concurrency: "queue" });
  const replay = await replayRecording(recording, {
    flows: [fixed],
    store: createResourceStore({ "todo:t1": { id: "t1", title: "Milk", version: 1 } }),
  });

  // The second rename now waits for the first, so the first answer cannot overwrite it.
  expectReplayToMatch(replay);
  assert.deepEqual(
    replay.runs.map((run) => run.result.data.title),
    ["Oat milk", "Soy milk"],
  );
  assert.equal(replay.store.get("todo:t1").title, "Soy milk");
});

test("a run that behaves differently is shown with both event sequences", async () => {
  const server = createServer();
  const { recording } = await recordLostUpdate(renameFlow(server.action), server);

  // A flow that now refuses the rename before calling the server.
  const changed = renameFlow(async () => {}, {
    beforeRun: () => {
      throw new Error("read-only");
    },
  });
  const replay = await replayRecording(recording, {
    flows: [changed],
    store: createResourceStore({ "todo:t1": { id: "t1", title: "Milk", version: 1 } }),
  });

  assert.equal(replay.matches, false);
  assert.throws(
    () => expectReplayToMatch(replay),
    (error) => {
      assert.match(error.message, /The replay differs from the recording/);
      assert.match(error.message, /recorded: flow:start → flow:optimistic-applied → flow:reconciled → flow:success/);
      assert.match(error.message, /replayed: flow:error/);
      return true;
    },
  );
});

test("retries, failures and conflicts are answered as recorded, with their classes", async () => {
  const events = createMutationEventStore();
  let calls = 0;
  const flow = createFlow({
    name: "rename",
    action: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return conflictFailure({ expectedVersion: 1, currentVersion: 2, current: { title: "Theirs" } });
    },
  });
  await runFlow(flow, { title: "Mine" }, { events, retries: 3 });

  const replay = await replayRecording(createRecording(events), { flows: [flow] });

  expectReplayToMatch(replay);
  assert.deepEqual(replay.runs[0].recorded, ["flow:start", "flow:retrying", "flow:error"]);
  assert.equal(replay.runs[0].result.attempts, 2);
  assert.equal(getConflict(replay.runs[0].result.error).current.title, "Theirs");
  assert.equal(calls, 2, "the replay does not call the real action");
});

test("an undo within the window is replayed: the action is never called", async () => {
  const events = createMutationEventStore();
  const controller = new AbortController();
  const server = createServer();
  const flow = createFlow({ name: "deleteTodo", action: server.action, undo: { delayMs: 5_000 } });

  const run = runFlow(flow, { id: "t1" }, { events, signal: controller.signal });
  await until(() => events.getEvents().some((event) => event.type === "flow:undo-window"));
  controller.abort();
  await run;
  assert.equal(server.calls.length, 0);

  const replayServer = createServer();
  const replay = await replayRecording(createRecording(events), {
    flows: [createFlow({ name: "deleteTodo", action: replayServer.action, undo: { delayMs: 5_000 } })],
  });

  expectReplayToMatch(replay);
  assert.equal(replay.runs[0].result.status, "cancelled");
  assert.deepEqual(replay.runs[0].replayed, ["flow:start", "flow:undo-window", "flow:cancelled"]);
});

test("queued runs wait for each other in the replay too", async () => {
  const events = createMutationEventStore();
  const server = createServer();
  const flow = createFlow({ name: "pay", action: server.action, concurrency: "queue" });

  const first = runFlow(flow, { amount: 1 }, { events });
  const second = runFlow(flow, { amount: 2 }, { events });
  await until(() => server.calls.length === 1);
  server.calls[0].resolve("one");
  await until(() => server.calls.length === 2);
  server.calls[1].resolve("two");
  await Promise.all([first, second]);

  const replay = await replayRecording(createRecording(events), { flows: [flow] });

  expectReplayToMatch(replay);
  assert.deepEqual(
    replay.runs.map((run) => run.result.data),
    ["one", "two"],
  );
});

test("a run of a flow that was not given is a difference", async () => {
  const events = createMutationEventStore();
  await runFlow(createFlow({ name: "gone", action: async () => 1 }), {}, { events });

  const replay = await replayRecording(createRecording(events), { flows: [] });

  assert.equal(replay.matches, false);
  assert.match(replay.differences[0], /gone .*no flow with this name/);
  assert.equal(replay.runs[0].result, undefined);
});

test("actions replace the recorded answers, e.g. with a fixed server", async () => {
  const events = createMutationEventStore();
  const flow = createFlow({
    name: "rename",
    action: async () => {
      throw new Error("500");
    },
  });
  await runFlow(flow, { title: "x" }, { events, mutationId: "m-7" });

  const seen = [];
  const replay = await replayRecording(createRecording(events), {
    flows: [flow],
    actions: {
      rename: async (input, context) => {
        seen.push([input.title, context.mutationId]);
        return "fixed";
      },
    },
  });

  assert.deepEqual(seen, [["x", "m-7"]]);
  assert.equal(replay.runs[0].result.data, "fixed");
  assert.deepEqual(replay.runs[0].replayed, ["flow:start", "flow:success"]);
  assert.equal(replay.matches, false);
});

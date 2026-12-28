import assert from "node:assert/strict";

import { JSDOM } from "jsdom";
import React, { startTransition, useEffect, useState } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";

import {
  actionFailure,
  FlowActionError,
  isActionFailure,
  isFlowActionError,
  unwrapActionResult,
  withActionFailures,
} from "../packages/mutaflow/dist/core/actionFailure.js";
import { isMutationSkippedError, MutationSkippedError } from "../packages/mutaflow/dist/core/concurrency.js";
import { defineFlowContract, resolveFlowContract } from "../packages/mutaflow/dist/core/contract.js";
import { createFlow } from "../packages/mutaflow/dist/core/createFlow.js";
import { createMutationEventStore } from "../packages/mutaflow/dist/core/events.js";
import { getMutationState } from "../packages/mutaflow/dist/core/mutationState.js";
import { serializeMutationEvent } from "../packages/mutaflow/dist/core/serialize.js";
import { formDataToObject, formParser, isFlowFormValidationError } from "../packages/mutaflow/dist/core/form.js";
import { useFlowForm } from "../packages/mutaflow/dist/react/useFlowForm.js";
import { z } from "zod";
import { createOpenTelemetrySink, formatTraceparent, parseTraceparent } from "../packages/mutaflow/dist/otel.js";
import { createSentrySink } from "../packages/mutaflow/dist/sentry.js";
import { runFlow } from "../packages/mutaflow/dist/core/runFlow.js";
import { createResourceStore } from "../packages/mutaflow/dist/core/store.js";
import { optimistic } from "../packages/mutaflow/dist/optimistic.js";
import {
  consistency,
  createInvalidationRegistry,
  createServerActionAdapter,
  defineMutation,
  definePaths,
  defineTags,
  paths,
  tags,
} from "../packages/mutaflow/dist/next.js";
import {
  createNextSafeActionAdapter,
  createNextSafeActionFlow,
  getNextSafeActionErrorKind,
  isNextSafeActionError,
  NextSafeActionError,
  unwrapNextSafeActionResult,
} from "../packages/mutaflow/dist/next-safe-action.js";
import {
  applyFlowContract,
  applyNextInvalidations,
  applyNextServerConsistency,
  createMemoryIdempotencyStore,
  createMutationAction,
  withFlowContract,
} from "../packages/mutaflow/dist/next/server.js";
import { useFlow } from "../packages/mutaflow/dist/react/useFlow.js";
import { useOptimisticFlow } from "../packages/mutaflow/dist/react/useOptimisticFlow.js";
import { useFlowState } from "../packages/mutaflow/dist/react/useFlowState.js";
import { useMutationEvents } from "../packages/mutaflow/dist/react/useMutationEvents.js";
import { useMutationState } from "../packages/mutaflow/dist/react/useMutationState.js";
import { useResource } from "../packages/mutaflow/dist/react/useResource.js";
import {
  MutationDevtoolsPanel,
  MutationEventInspector,
  MutationSummaryPanel,
  MutationTimelinePanel,
  serializeEventLog,
} from "../packages/devtools/dist/index.js";
import {
  createNextCacheRecorder,
  createTestStore,
  expectConsistency,
  expectEvents,
  expectInvalidations,
  expectNextCache,
  expectOptimisticState,
  expectReconciled,
  expectResource,
  expectRollback,
  expectSummary,
  recordFlow,
  runFlowAndCollectEvents,
} from "../packages/testkit/dist/index.js";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function createDeferred() {
  let resolve;
  let reject;

  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

async function flush() {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderWithRoot(Component) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(React.createElement(Component));
    await flush();
  });

  return {
    container,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
        await flush();
      });
      container.remove();
    },
  };
}

function createAbortError() {
  const error = new Error("Mutation cancelled");
  error.name = "AbortError";
  return error;
}

const tests = [
  {
    name: "a flow sends the traceparent of its client span to the server action",
    run: async () => {
      let next = 0;
      const tracer = {
        startSpan() {
          next += 1;
          const spanId = String(next).padStart(16, "a");
          return {
            spanContext: () => ({ traceId: "0af7651916cd43dd8448eb211c80319c", spanId, traceFlags: 1 }),
            setAttributes() {},
            addEvent() {},
            setStatus() {},
            recordException() {},
            end() {},
          };
        },
      };
      const sink = createOpenTelemetrySink({ tracer });
      const events = createMutationEventStore({ sinks: [() => {}, sink] });

      const received = [];
      const mutation = defineMutation({ name: "traced" });
      const flow = mutation.client(async (input, context) => {
        received.push(context.traceparent);
        return input;
      });
      const result = await runFlow(flow, { a: 1 }, { events });
      assert.equal(result.status, "success");
      assert.deepEqual(received, ["00-0af7651916cd43dd8448eb211c80319c-aaaaaaaaaaaaaaa1-01"]);
      // The span ended with the run.
      assert.equal(sink.traceparent(result.flowId), undefined);

      // No tracing sink: no traceparent in the context.
      const contexts = [];
      await runFlow(
        createFlow({ action: async (_input, context) => contexts.push(context) }),
        {},
        {
          events: createMutationEventStore(),
        },
      );
      assert.equal("traceparent" in contexts[0], false);

      assert.equal(parseTraceparent("00-00000000000000000000000000000000-aaaaaaaaaaaaaaa1-01"), undefined);
      assert.equal(parseTraceparent("01-0af7651916cd43dd8448eb211c80319c-aaaaaaaaaaaaaaa1-01"), undefined);
      assert.equal(parseTraceparent("<script>"), undefined);
      assert.equal(formatTraceparent({ traceId: "0".repeat(32), spanId: "a".repeat(16), traceFlags: 1 }), undefined);
    },
  },
  {
    name: "a server action links to the client span, or continues its trace with continueTrace",
    run: async () => {
      const started = [];
      const tracer = {
        startSpan(name, options, parent) {
          const record = { name, options, parent, ended: false };
          started.push(record);
          return {
            setAttributes() {},
            addEvent() {},
            setStatus() {},
            recordException() {},
            end() {
              record.ended = true;
            },
          };
        },
      };
      const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
      const clientSpan = { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", traceFlags: 1, isRemote: true };
      const contract = defineFlowContract({});

      const linked = withFlowContract(contract, async () => "ok", {}, { tracer, name: "save" });
      assert.equal(await linked({}, { traceparent }), "ok");
      assert.deepEqual(started[0].options.links, [{ context: clientSpan }]);
      assert.equal(started[0].parent, undefined);

      await linked({}, { traceparent: "not a traceparent" });
      assert.equal(started[1].options.links, undefined);

      const calls = [];
      let activeInHandler;
      const api = {
        trace: {
          setSpanContext: (ctx, spanContext) => ({ ctx, spanContext }),
          setSpan: (ctx, span) => ({ parent: ctx, span }),
        },
        context: {
          active: () => "root",
          with: (ctx, fn) => {
            calls.push(ctx);
            activeInHandler = ctx;
            return fn();
          },
        },
      };
      const continued = withFlowContract(contract, async () => "ok", {}, { tracer, name: "save", continueTrace: api });
      assert.equal(await continued({}, { traceparent }), "ok");
      assert.deepEqual(started[2].parent, { ctx: "root", spanContext: clientSpan });
      assert.equal(started[2].options.attributes["mutaflow.trace.continued"], true);
      assert.equal(started[2].ended, true);
      assert.equal(activeInHandler.parent, started[2].parent);
      assert.equal(calls.length, 1);

      // Without a traceparent, continueTrace changes nothing.
      await continued({});
      assert.equal(started[3].parent, undefined);
      assert.equal(calls.length, 1);
    },
  },
  {
    name: "useMutationState shows the undo window and re-renders when it ends",
    run: async () => {
      const events = createMutationEventStore();
      const deferred = createDeferred();
      const flow = createFlow({ name: "archive", undo: { delayMs: 150 }, action: () => deferred.promise });

      function Toast() {
        const { pendingRuns } = useMutationState(flow, { events });
        const run = pendingRuns[0];
        return React.createElement("div", { id: "toast" }, run ? (run.undoable ? "undo" : "saving") : "none");
      }

      const rendered = await renderWithRoot(Toast);
      const text = () => rendered.container.querySelector("#toast").textContent;
      try {
        let run;
        await act(async () => {
          run = runFlow(flow, {}, { events });
          await flush();
        });
        assert.equal(text(), "undo");
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 250));
        });
        assert.equal(text(), "saving");
        await act(async () => {
          deferred.resolve("ok");
          await run;
          await flush();
        });
        assert.equal(text(), "none");
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "undo holds the action, and cancelling within the window rolls back without calling it",
    run: async () => {
      const events = createMutationEventStore();
      const store = createResourceStore({ "todos:list": [{ id: "1" }, { id: "2" }] });
      const deleted = [];
      const flow = createFlow({
        name: "deleteTodo",
        undo: { delayMs: 300 },
        action: async (input) => {
          deleted.push(input.id);
          return input.id;
        },
        optimistic: {
          target: "todos:list",
          apply: (todos, input) => todos.filter((todo) => todo.id !== input.id),
        },
      });

      const controller = new AbortController();
      const before = Date.now();
      const undone = runFlow(flow, { id: "1" }, { store, events, signal: controller.signal, flowId: "undo-1" });
      assert.deepEqual(store.get("todos:list"), [{ id: "2" }]);
      await flush();
      const window = getMutationState(events.getEvents(), flow);
      assert.equal(window.pendingRuns[0].undoUntil >= before + 300, true);
      controller.abort();
      const result = await undone;
      assert.equal(result.status, "cancelled");
      assert.equal(result.attempts, 0);
      assert.equal(result.rolledBack, true);
      assert.deepEqual(store.get("todos:list"), [{ id: "1" }, { id: "2" }]);
      assert.deepEqual(deleted, []);
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:start", "flow:optimistic-applied", "flow:undo-window", "flow:rolled-back", "flow:cancelled"],
      );

      const kept = runFlow(flow, { id: "2" }, { store });
      await flush();
      assert.deepEqual(deleted, []);
      assert.equal((await kept).status, "success");
      assert.deepEqual(deleted, ["2"]);
    },
  },
  {
    name: "useOptimisticFlow cancel within the undo window brings the item back",
    run: async () => {
      const events = createMutationEventStore();
      const calls = [];
      let mutation;
      const flow = createFlow({
        name: "removeTodo",
        undo: { delayMs: 5_000 },
        action: async (input) => {
          calls.push(input.id);
          return input.id;
        },
        optimistic: { apply: (todos, input) => todos.filter((todo) => todo.id !== input.id) },
      });
      function List() {
        mutation = useOptimisticFlow(flow, [{ id: "a" }, { id: "b" }], { events });
        return React.createElement("div", null, mutation.state.map((todo) => todo.id).join(","));
      }
      const rendered = await renderWithRoot(List);
      try {
        let run;
        await act(async () => {
          run = mutation.run({ id: "a" }, { flowId: "remove-a" });
          await flush();
        });
        assert.equal(rendered.container.textContent, "b");
        await act(async () => {
          mutation.cancel("remove-a");
          assert.equal((await run).status, "cancelled");
          await flush();
        });
        assert.equal(rendered.container.textContent, "a,b");
        assert.deepEqual(calls, []);
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "a run sends one random mutation id with every attempt, and defineMutation flows forward it",
    run: async () => {
      const seen = [];
      let calls = 0;
      const flow = createFlow({
        action: async (_input, context) => {
          seen.push(context.mutationId);
          calls += 1;
          if (calls === 1) {
            throw new Error("network");
          }
          return "ok";
        },
      });

      const first = await runFlow(flow, {}, { retries: 1 });
      assert.equal(first.status, "success");
      assert.equal(seen.length, 2);
      assert.equal(seen[0], seen[1]);
      assert.match(seen[0], /^[0-9a-f-]{32,36}$/);

      await runFlow(flow, {}, { mutationId: "fixed-id" });
      assert.equal(seen[2], "fixed-id");

      const received = [];
      const mutation = defineMutation({ name: "rename" });
      const clientFlow = mutation.client(async (input, context) => {
        received.push(context);
        return input;
      });
      await runFlow(clientFlow, { title: "a" }, { mutationId: "m-1" });
      assert.deepEqual(received, [{ flowId: received[0].flowId, mutationId: "m-1", attempt: 1 }]);
    },
  },
  {
    name: "idempotency runs the handler once per mutation id and replays the result with its invalidations",
    run: async () => {
      const store = createMemoryIdempotencyStore();
      const cache = createNextCacheRecorder();
      let created = 0;
      const mutation = defineMutation({
        name: "createOrder",
        invalidate: ({ result }) => [tags.entity("orders", result.id)],
        consistency: ({ result }) => consistency.immediate({ tags: [tags.entity("orders", result.id)] }),
      });
      const createOrder = createMutationAction(
        mutation,
        async (input) => ({ id: `o${(created += 1)}`, total: input.total }),
        cache.bindings,
        { idempotency: { store } },
      );

      const first = await createOrder({ total: 10 }, { flowId: "f", mutationId: "m-1", attempt: 1 });
      const retry = await createOrder({ total: 10 }, { flowId: "f", mutationId: "m-1", attempt: 2 });
      assert.deepEqual(first, { id: "o1", total: 10 });
      assert.deepEqual(retry, first);
      assert.equal(created, 1);
      // Applied again for the retry: its response carries the fresh data.
      assert.deepEqual(cache.updatedTags, ["entity.orders.o1", "entity.orders.o1"]);

      const reused = await createOrder({ total: 99 }, { flowId: "f", mutationId: "m-1", attempt: 1 });
      assert.ok(isActionFailure(reused));
      assert.equal(reused.code, "idempotency_key_reused");

      // No mutation id: runs as usual.
      await createOrder({ total: 10 });
      await createOrder({ total: 10 }, { mutationId: 42 });
      assert.equal(created, 3);
    },
  },
  {
    name: "idempotency frees the id after a failure, waits for a call in flight, and scopes keys",
    run: async () => {
      const store = createMemoryIdempotencyStore();
      let attempts = 0;
      let outcome = "throw";
      const gate = createDeferred();
      const action = withFlowContract(
        {},
        async (input) => {
          attempts += 1;
          if (outcome === "throw") {
            throw new Error("db down");
          }
          if (outcome === "failure") {
            return actionFailure({ code: "conflict" });
          }
          await gate.promise;
          return { saved: input.text };
        },
        {},
        { name: "saveNote", idempotency: { store, scope: (input) => input.user } },
      );

      await assert.rejects(action({ user: "u1", text: "a" }, { mutationId: "m" }), /db down/);
      assert.equal(store.size(), 0);
      outcome = "failure";
      assert.equal((await action({ user: "u1", text: "a" }, { mutationId: "m" })).code, "conflict");
      assert.equal(store.size(), 0);

      outcome = "ok";
      const first = action({ user: "u1", text: "a" }, { mutationId: "m" });
      await flush();
      const retry = action({ user: "u1", text: "a" }, { mutationId: "m" });
      await new Promise((resolve) => setTimeout(resolve, 80));
      gate.resolve();
      assert.deepEqual(await first, { saved: "a" });
      assert.deepEqual(await retry, { saved: "a" });
      assert.equal(attempts, 3);

      // Another user with the same id is another key.
      assert.deepEqual(await action({ user: "u2", text: "a" }, { mutationId: "m" }), { saved: "a" });
      assert.equal(attempts, 4);

      const slow = withFlowContract(
        {},
        () => new Promise(() => {}),
        {},
        {
          name: "slow",
          idempotency: { store, waitMs: 30 },
        },
      );
      slow({}, { mutationId: "s" });
      const waited = await slow({}, { mutationId: "s" });
      assert.equal(waited.code, "mutation_in_progress");
    },
  },
  {
    name: "a retry after a lost response gets the stored result instead of repeating the mutation",
    run: async () => {
      let clock = 0;
      const store = createMemoryIdempotencyStore({ now: () => clock });
      const charges = [];
      const mutation = defineMutation({ name: "pay" });
      const payAction = createMutationAction(
        mutation,
        async (input) => {
          charges.push(input.amount);
          return { receipt: `r${charges.length}` };
        },
        {},
        { idempotency: { store, ttlMs: 1000 } },
      );
      let lose = true;
      // The response of the first call is lost on the way back.
      const flaky = async (input, context) => {
        const result = await payAction(input, context);
        if (lose) {
          lose = false;
          throw new Error("network timeout");
        }
        return result;
      };
      const flow = mutation.client(flaky);

      const run = await runFlow(flow, { amount: 5 }, { retries: 1, mutationId: "pay-1" });
      assert.equal(run.status, "success");
      assert.deepEqual(run.data, { receipt: "r1" });
      assert.equal(run.attempts, 2);
      assert.deepEqual(charges, [5]);
      assert.equal((await store.get("mutaflow:pay:pay-1")).state, "done");

      // After the TTL the id is forgotten.
      clock = 2000;
      assert.equal(await store.get("mutaflow:pay:pay-1"), undefined);
      await payAction({ amount: 5 }, { mutationId: "pay-1" });
      assert.deepEqual(charges, [5, 5]);
    },
  },
  {
    name: "getMutationState reports pending runs per key and the last run that reached the action",
    run: async () => {
      const events = createMutationEventStore();
      const pending = [];
      const flow = createFlow({
        name: "toggleTodo",
        concurrency: { mode: "latest", key: (input) => input.id },
        action: (input) => {
          const deferred = createDeferred();
          pending.push(deferred);
          return deferred.promise.then(() => ({ id: input.id, done: input.done }));
        },
      });
      const other = createFlow({ name: "renameTodo", action: async (input) => input });

      const a = runFlow(flow, { id: 1, done: true }, { events });
      const b = runFlow(flow, { id: 1, done: false }, { events });
      const c = runFlow(flow, { id: 1, done: true }, { events });
      const d = runFlow(flow, { id: 2, done: true }, { events });
      await runFlow(other, { id: 1 }, { events });
      await flush();

      let state = getMutationState(events.getEvents(), flow, { key: 1 });
      assert.equal(state.pending, true);
      // b was skipped by `latest`; a is in flight and c waits for it.
      assert.deepEqual(
        state.pendingRuns.map((run) => run.input.done),
        [true, true],
      );
      assert.equal(state.latest, undefined);
      assert.equal((await b).status, "cancelled");
      assert.equal(getMutationState(events.getEvents(), flow, { key: "2" }).pendingRuns.length, 1);
      assert.equal(getMutationState(events.getEvents(), flow).pendingRuns.length, 3);

      pending[0].resolve();
      await a;
      await flush();
      pending[2].resolve();
      await c;
      state = getMutationState(events.getEvents(), flow, { key: 1 });
      assert.equal(state.pending, false);
      assert.equal(state.latest.status, "success");
      assert.deepEqual(state.latest.result, { id: 1, done: true });
      assert.equal(typeof state.latest.settledAt, "number");

      const onlyDone = getMutationState(events.getEvents(), flow, { match: (input) => input.id === 2 });
      assert.equal(onlyDone.pending, true);
      pending[1].reject(new Error("offline"));
      await d;
      const failed = getMutationState(events.getEvents(), flow, { key: 2 });
      assert.equal(failed.latest.status, "error");
      assert.equal(failed.latest.error.message, "offline");

      assert.throws(() => getMutationState(events.getEvents(), other, { key: 1 }), /needs a flow with `concurrency: \{ mode, key \}`/);
    },
  },
  {
    name: "useMutationState updates a component that did not start the run",
    run: async () => {
      const events = createMutationEventStore();
      const deferred = createDeferred();
      const flow = createFlow({
        name: "saveNote",
        concurrency: { mode: "latest", key: (input) => input.id },
        action: () => deferred.promise,
      });

      function Badge() {
        const state = useMutationState(flow, { events, key: "n1" });
        return React.createElement("div", { id: "badge" }, state.pending ? "saving" : state.latest ? state.latest.status : "idle");
      }

      const rendered = await renderWithRoot(Badge);
      const badge = () => rendered.container.querySelector("#badge").textContent;
      try {
        assert.equal(badge(), "idle");
        let run;
        await act(async () => {
          run = runFlow(flow, { id: "n1" }, { events });
          runFlow(flow, { id: "n2" }, { events });
          await flush();
        });
        assert.equal(badge(), "saving");
        await act(async () => {
          deferred.resolve("ok");
          await run;
          await flush();
        });
        assert.equal(badge(), "success");
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "concurrency queue runs the actions of one key in order and other keys in parallel",
    run: async () => {
      const log = [];
      const pending = new Map();
      const flow = createFlow({
        name: "toggleTodo",
        concurrency: { mode: "queue", key: (input) => input.id },
        action: (input) => {
          log.push(`start:${input.id}:${input.done}`);
          const deferred = createDeferred();
          pending.set(`${input.id}:${input.done}`, deferred);
          return deferred.promise.then((value) => {
            log.push(`end:${input.id}:${input.done}`);
            return value;
          });
        },
      });

      const first = runFlow(flow, { id: "a", done: true });
      const second = runFlow(flow, { id: "a", done: false });
      const other = runFlow(flow, { id: "b", done: true });
      await flush();
      // "b" does not wait for "a"; the second "a" waits for the first.
      assert.deepEqual(log, ["start:a:true", "start:b:true"]);

      // A failure frees the key too.
      pending.get("a:true").reject(new Error("network"));
      assert.equal((await first).status, "error");
      await flush();
      assert.deepEqual(log, ["start:a:true", "start:b:true", "start:a:false"]);

      pending.get("a:false").resolve("ok");
      pending.get("b:true").resolve("ok");
      assert.equal((await second).status, "success");
      assert.equal((await other).status, "success");
    },
  },
  {
    name: "concurrency drop skips a run while one is in flight, before any optimistic update",
    run: async () => {
      const store = createResourceStore({ "orders:list": [] });
      const events = createMutationEventStore();
      const deferred = createDeferred();
      let calls = 0;
      const flow = createFlow({
        name: "placeOrder",
        concurrency: "drop",
        action: () => {
          calls += 1;
          return deferred.promise;
        },
        optimistic: optimistic.insert({ target: "orders:list", item: (input) => ({ id: "temp", ...input }) }),
      });

      const first = runFlow(flow, { total: 10 }, { store, events, flowId: "first" });
      const second = await runFlow(flow, { total: 10 }, { store, events, flowId: "second" });

      assert.equal(second.status, "cancelled");
      assert.equal(second.attempts, 0);
      assert.equal(second.rolledBack, false);
      assert.ok(isMutationSkippedError(second.error));
      assert.equal(second.error.reason, "busy");
      assert.equal(second.error.key, "*");
      assert.equal(calls, 1);
      // Only the first run's optimistic item is shown.
      assert.equal(store.get("orders:list").length, 1);
      assert.deepEqual(
        events
          .getEvents()
          .filter((event) => event.flowId === "second")
          .map((event) => event.type),
        ["flow:cancelled"],
      );

      deferred.resolve({ id: "order-1" });
      assert.equal((await first).status, "success");

      // The key is free again.
      const third = await runFlow(flow, { total: 5 }, { store });
      assert.equal(third.status, "success");
      assert.equal(calls, 2);
    },
  },
  {
    name: "concurrency latest keeps only the newest waiting run and rolls back the skipped one",
    run: async () => {
      const saved = [];
      const pending = [];
      const store = createResourceStore({ "draft:text": "" });
      const flow = createFlow({
        name: "saveDraft",
        concurrency: "latest",
        action: (input) => {
          const deferred = createDeferred();
          pending.push(deferred);
          return deferred.promise.then(() => {
            saved.push(input.text);
            return input.text;
          });
        },
        optimistic: {
          target: "draft:text",
          apply: (_current, input) => input.text,
          rollback: (current) => current,
        },
      });

      const a = runFlow(flow, { text: "h" }, { store });
      const b = runFlow(flow, { text: "he" }, { store });
      const c = runFlow(flow, { text: "hel" }, { store });
      await flush();
      assert.equal(pending.length, 1);
      assert.equal(store.get("draft:text"), "hel");

      const skipped = await b;
      assert.equal(skipped.status, "cancelled");
      assert.equal(skipped.error.reason, "superseded");
      assert.ok(skipped.error instanceof MutationSkippedError);

      pending[0].resolve();
      assert.equal((await a).status, "success");
      await flush();
      assert.equal(pending.length, 2);
      pending[1].resolve();
      assert.equal((await c).status, "success");
      // "he" never reached the server.
      assert.deepEqual(saved, ["h", "hel"]);
    },
  },
  {
    name: "a skipped run without rollback does not erase the optimistic value of a newer run",
    run: async () => {
      const store = createResourceStore({ "draft:text": "" });
      const deferred = createDeferred();
      const flow = createFlow({
        concurrency: "latest",
        action: (input) => (input.text === "a" ? deferred.promise : Promise.resolve(input.text)),
        optimistic: { target: "draft:text", apply: (_current, input) => input.text },
      });

      const a = runFlow(flow, { text: "a" }, { store });
      const b = runFlow(flow, { text: "ab" }, { store });
      const c = runFlow(flow, { text: "abc" }, { store });

      const skipped = await b;
      assert.equal(skipped.status, "cancelled");
      // Only its own layer is taken away: the newer run's value stays.
      assert.equal(skipped.rolledBack, true);
      assert.equal(store.get("draft:text"), "abc");

      deferred.resolve("a");
      await a;
      await c;
      assert.equal(store.get("draft:text"), "abc");
    },
  },
  {
    name: "concurrency lets a waiting run be cancelled without blocking the key",
    run: async () => {
      const deferred = createDeferred();
      const started = [];
      const flow = createFlow({
        concurrency: "queue",
        action: (input) => {
          started.push(input);
          return input === 1 ? deferred.promise : Promise.resolve(input);
        },
      });
      const controller = new AbortController();

      const first = runFlow(flow, 1);
      const waiting = runFlow(flow, 2, { signal: controller.signal });
      const third = runFlow(flow, 3);
      controller.abort();

      const cancelled = await waiting;
      assert.equal(cancelled.status, "cancelled");
      assert.equal(cancelled.attempts, 0);

      deferred.resolve(1);
      assert.equal((await first).status, "success");
      assert.equal((await third).status, "success");
      assert.deepEqual(started, [1, 3]);
    },
  },
  {
    name: "concurrency reports a failing key function as an error and parallel stays the default",
    run: async () => {
      const failing = createFlow({
        concurrency: {
          mode: "queue",
          key: () => {
            throw new Error("no key");
          },
        },
        action: async () => "never",
      });
      const result = await runFlow(failing, {});
      assert.equal(result.status, "error");
      assert.equal(result.error.message, "no key");

      const deferred = createDeferred();
      let calls = 0;
      const parallel = createFlow({
        action: () => {
          calls += 1;
          return deferred.promise;
        },
      });
      const runs = [runFlow(parallel, 1), runFlow(parallel, 2)];
      await flush();
      assert.equal(calls, 2);
      deferred.resolve("ok");
      await Promise.all(runs);
    },
  },
  {
    name: "resource store supports register, get, set, update, subscribe, and snapshot",
    run: async () => {
      const store = createResourceStore();
      let notifications = 0;
      store.register("todos:list", []);
      const unsubscribe = store.subscribe("todos:list", () => {
        notifications += 1;
      });
      assert.equal(store.has("todos:list"), true);
      assert.deepEqual(store.get("todos:list"), []);
      store.set("todos:list", [{ id: "1", title: "First" }]);
      store.update("todos:list", (current) => [...(Array.isArray(current) ? current : []), { id: "2", title: "Second" }]);
      assert.deepEqual(store.get("todos:list"), [
        { id: "1", title: "First" },
        { id: "2", title: "Second" },
      ]);
      assert.deepEqual(store.snapshot(), {
        "todos:list": [
          { id: "1", title: "First" },
          { id: "2", title: "Second" },
        ],
      });
      assert.equal(notifications, 2);
      unsubscribe();
      store.set("todos:list", []);
      assert.equal(notifications, 2);
    },
  },
  {
    name: "createFlow keeps action config and marks the definition",
    run: async () => {
      const action = async (input) => ({ id: `post:${input.title}` });
      const flow = createFlow({
        action,
        optimistic: optimistic.insert({
          target: "posts:list",
          position: "start",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
        invalidate: [{ kind: "tag", value: "posts.list" }],
        redirect: ({ result }) => `/posts/${result.id}`,
      });
      assert.equal(flow.kind, "mutaflow.flow");
      assert.equal(typeof flow.config.action, "function");
      assert.equal(flow.config.optimistic?.target, "posts:list");
      assert.deepEqual(flow.config.invalidate, [{ kind: "tag", value: "posts.list" }]);
      assert.equal(flow.config.redirect?.({ input: { title: "Hello" }, result: { id: "post:Hello" } }), "/posts/post:Hello");
    },
  },
  {
    name: "server action adapter calls the action with input only by default",
    run: async () => {
      let receivedArgs;
      const adapter = createServerActionAdapter(async (...args) => {
        receivedArgs = args;
        return { id: `todo:${args[0].title}` };
      });
      const result = await adapter.run(
        { title: "Hello" },
        {
          flowId: "flow-server",
          attempt: 1,
          signal: new AbortController().signal,
        },
      );
      assert.deepEqual(result, { id: "todo:Hello" });
      assert.deepEqual(receivedArgs, [{ title: "Hello" }]);
    },
  },
  {
    name: "server action adapter forwards only serializable context when asked",
    run: async () => {
      let receivedContext;
      const adapter = createServerActionAdapter(
        async (input, context) => {
          receivedContext = context;
          return { id: `${context.flowId}:${input.title}` };
        },
        { forwardContext: true, name: "createThing" },
      );
      const result = await adapter.run(
        { title: "Hello" },
        {
          flowId: "flow-server",
          mutationId: "m-server",
          attempt: 2,
          signal: new AbortController().signal,
        },
      );
      assert.equal(adapter.name, "createThing");
      assert.deepEqual(result, { id: "flow-server:Hello" });
      // Must be a plain object without AbortSignal so React can serialize it.
      assert.deepEqual(receivedContext, { flowId: "flow-server", mutationId: "m-server", attempt: 2 });
      assert.equal(Object.getPrototypeOf(receivedContext), Object.prototype);
    },
  },
  {
    name: "runFlow does not retry or roll back when a post-success hook throws",
    run: async () => {
      let calls = 0;
      const settled = [];
      const store = createResourceStore({ "todos:list": [] });
      const events = createMutationEventStore();
      const flow = createFlow({
        action: async function createTodo(input) {
          calls += 1;
          return { id: "todo:1", title: input.title };
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
        reconcile: {
          target: "todos:list",
          onSuccess: (current, result) =>
            current.map((todo) => (todo.title === result.title ? { ...todo, id: result.id, pending: false } : todo)),
        },
        onSuccess: () => {
          throw new Error("analytics failed");
        },
        onSettled: ({ error, result }) => {
          settled.push({ message: error?.message, result });
        },
      });
      const result = await runFlow(flow, { title: "A" }, { store, events, retries: 2 });
      assert.equal(calls, 1);
      assert.equal(result.status, "error");
      assert.equal(result.error.message, "analytics failed");
      assert.equal(result.rolledBack, false);
      assert.deepEqual(result.data, { id: "todo:1", title: "A" });
      assert.deepEqual(store.get("todos:list"), [{ id: "todo:1", title: "A", pending: false }]);
      assert.deepEqual(settled, [{ message: "analytics failed", result: { id: "todo:1", title: "A" } }]);
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:start", "flow:optimistic-applied", "flow:reconciled", "flow:error"],
      );
      assert.equal(events.getEvents().at(-1).stage, "error");
    },
  },
  {
    name: "runFlow reports falsy rejections as errors via status",
    run: async () => {
      const flow = createFlow({
        action: async () => {
          throw undefined;
        },
      });
      const result = await runFlow(flow, {});
      assert.equal(result.status, "error");
      assert.equal(result.cancelled, false);
      assert.equal("data" in result, false);
    },
  },
  {
    name: "runFlow settles as an error when beforeRun throws, without calling the action",
    run: async () => {
      let calls = 0;
      const hooks = [];
      const store = createResourceStore({ "todos:list": ["existing"] });
      const events = createMutationEventStore();
      const flow = createFlow({
        action: async () => {
          calls += 1;
          return "ok";
        },
        optimistic: { target: "todos:list", apply: (current) => [...current, "temp"] },
        beforeRun: () => {
          throw new Error("guard");
        },
        onError: () => hooks.push("onError"),
        onSettled: ({ error }) => hooks.push(`onSettled:${error.message}`),
      });
      const result = await runFlow(flow, {}, { store, events });
      assert.equal(calls, 0);
      assert.equal(result.status, "error");
      assert.equal(result.attempts, 0);
      assert.equal(result.error.message, "guard");
      assert.deepEqual(hooks, ["onError", "onSettled:guard"]);
      assert.deepEqual(store.get("todos:list"), ["existing"]);
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:error"],
      );
    },
  },
  {
    name: "runFlow collects error-hook failures without skipping onSettled",
    run: async () => {
      let settledCalled = false;
      const flow = createFlow({
        action: async () => {
          throw new Error("boom");
        },
        onError: () => {
          throw new Error("onError failed");
        },
        onSettled: () => {
          settledCalled = true;
        },
      });
      const result = await runFlow(flow, {});
      assert.equal(settledCalled, true);
      assert.equal(result.status, "error");
      assert.equal(result.error.message, "boom");
      assert.deepEqual(
        result.hookErrors.map((error) => error.message),
        ["onError failed"],
      );
    },
  },
  {
    name: "runFlow keeps success status when only onSettled throws",
    run: async () => {
      const flow = createFlow({
        action: async () => "ok",
        onSettled: () => {
          throw new Error("settled failed");
        },
      });
      const result = await runFlow(flow, {});
      assert.equal(result.status, "success");
      assert.equal(result.data, "ok");
      assert.deepEqual(
        result.hookErrors.map((error) => error.message),
        ["settled failed"],
      );
    },
  },
  {
    name: "runFlow removes its abort listener from the caller signal",
    run: async () => {
      const controller = new AbortController();
      let added = 0;
      let removed = 0;
      const originalAdd = controller.signal.addEventListener.bind(controller.signal);
      const originalRemove = controller.signal.removeEventListener.bind(controller.signal);
      controller.signal.addEventListener = (...args) => {
        added += 1;
        return originalAdd(...args);
      };
      controller.signal.removeEventListener = (...args) => {
        removed += 1;
        return originalRemove(...args);
      };
      const flow = createFlow({ action: async () => "ok" });
      await runFlow(flow, {}, { signal: controller.signal });
      await runFlow(flow, {}, { signal: controller.signal });
      assert.equal(added, 2);
      assert.equal(removed, 2);
    },
  },
  {
    name: "tags and paths builders are not thenable and serialize to entries",
    run: async () => {
      assert.equal(tags.todos.then, undefined);
      assert.equal(paths.todos.then, undefined);
      assert.equal(tags.todos[Symbol.iterator], undefined);
      const awaited = await Promise.race([
        (async () => {
          await tags.todos;
          return "settled";
        })(),
        new Promise((resolve) => setTimeout(() => resolve("hung"), 100)),
      ]);
      assert.equal(awaited, "settled");
      assert.equal(JSON.stringify({ entry: tags.todos.list }), '{"entry":{"kind":"tag","value":"todos.list"}}');
      assert.equal(JSON.stringify(paths.todos.byId("1")), '{"kind":"path","value":"/todos/byId/1"}');
      assert.equal(tags.todos.list.value, "todos.list");
      assert.equal(`${paths.todos}`, "/todos");
    },
  },
  {
    name: "next-safe-action adapter unwraps data and throws typed errors",
    run: async () => {
      const successAdapter = createNextSafeActionAdapter(async () => ({
        data: { id: "safe" },
      }));
      const successResult = await successAdapter.run(
        {},
        {
          flowId: "flow-safe",
          attempt: 1,
          signal: new AbortController().signal,
        },
      );
      assert.deepEqual(successResult, { id: "safe" });

      const failingAdapter = createNextSafeActionAdapter(async () => ({
        validationErrors: { title: ["Required"] },
      }));

      await assert.rejects(
        () =>
          failingAdapter.run(
            {},
            {
              flowId: "flow-safe-error",
              attempt: 1,
              signal: new AbortController().signal,
            },
          ),
        (error) => error instanceof NextSafeActionError && error.kind === "validation",
      );
    },
  },
  {
    name: "next-safe-action helper creates adapters with readable names",
    run: async () => {
      const adapter = createNextSafeActionAdapter(async () => ({ data: { id: "safe-helper" } }), {
        name: "createSafePost",
      });
      assert.equal(adapter.name, "createSafePost");
      const result = await adapter.run(
        {},
        {
          flowId: "flow-safe-helper",
          attempt: 1,
          signal: new AbortController().signal,
        },
      );
      assert.deepEqual(result, { id: "safe-helper" });
    },
  },
  {
    name: "next-safe-action helper flow wraps action without manual adapter boilerplate",
    run: async () => {
      const store = createResourceStore({ "todos:list": [] });
      const flow = createNextSafeActionFlow({
        action: async (input) => ({
          data: { id: `safe:${input.title}`, title: input.title },
        }),
        adapter: { name: "createTodoSafe" },
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
        reconcile: {
          target: "todos:list",
          onSuccess: (current, result) =>
            (Array.isArray(current) ? current : []).map((todo) =>
              todo.id === `temp:${result.title}` ? { ...todo, id: result.id, pending: false } : todo,
            ),
        },
      });
      const result = await runFlow(flow, { title: "Ship Safe Flow" }, { store, flowId: "safe-flow" });
      assert.equal(result.data?.id, "safe:Ship Safe Flow");
      assert.deepEqual(store.get("todos:list"), [{ id: "safe:Ship Safe Flow", title: "Ship Safe Flow", pending: false }]);
    },
  },
  {
    name: "next-safe-action helper exposes error guards and unwrap helpers",
    run: async () => {
      const data = unwrapNextSafeActionResult({ data: { id: "ok" } });
      assert.deepEqual(data, { id: "ok" });

      let validationError;
      try {
        unwrapNextSafeActionResult({ validationErrors: { title: ["Required"] } });
      } catch (error) {
        validationError = error;
      }
      assert.equal(isNextSafeActionError(validationError), true);
      assert.equal(getNextSafeActionErrorKind(validationError), "validation");
    },
  },
  {
    name: "runFlow executes middleware and lifecycle hooks with merged meta on success",
    run: async () => {
      const calls = [];
      const flow = createFlow({
        action: createServerActionAdapter(async (input) => ({ id: `todo:${input.title}`, title: input.title })),
        meta: {
          feature: "todos",
        },
        beforeRun: ({ meta, input }) => {
          calls.push(`beforeRun:${meta.feature}:${meta.requestId}:${input.title}`);
        },
        middleware: [
          async (context, next) => {
            calls.push(`middleware:before:${context.attempt}:${context.meta.feature}:${context.meta.requestId}`);
            const result = await next();
            calls.push(`middleware:after:${result.id}`);
            return result;
          },
        ],
        onSuccess: ({ result, meta }) => {
          calls.push(`onSuccess:${meta.feature}:${meta.requestId}:${result.id}`);
        },
        onSettled: ({ cancelled, meta }) => {
          calls.push(`onSettled:${meta.feature}:${meta.requestId}:${cancelled}`);
        },
      });
      const result = await runFlow(flow, { title: "Hooks" }, { meta: { requestId: "req-1" } });
      assert.deepEqual(calls, [
        "beforeRun:todos:req-1:Hooks",
        "middleware:before:1:todos:req-1",
        "middleware:after:todo:Hooks",
        "onSuccess:todos:req-1:todo:Hooks",
        "onSettled:todos:req-1:false",
      ]);
      assert.deepEqual(result.meta, { feature: "todos", requestId: "req-1" });
    },
  },
  {
    name: "runFlow executes onError and onSettled hooks on failure",
    run: async () => {
      const calls = [];
      const flow = createFlow({
        action: createServerActionAdapter(async function breakFlow() {
          throw new Error("boom");
        }),
        meta: {
          feature: "todos",
        },
        beforeRun: ({ meta }) => {
          calls.push(`beforeRun:${meta.feature}`);
        },
        middleware: [
          async (context, next) => {
            calls.push(`middleware:before:${context.attempt}`);
            try {
              return await next();
            } finally {
              calls.push(`middleware:finally:${context.attempt}`);
            }
          },
        ],
        onError: ({ cancelled, meta, error }) => {
          calls.push(`onError:${meta.feature}:${cancelled}:${error instanceof Error ? error.message : "unknown"}`);
        },
        onSettled: ({ cancelled, meta, error }) => {
          calls.push(`onSettled:${meta.feature}:${cancelled}:${error instanceof Error ? error.message : "unknown"}`);
        },
      });
      const result = await runFlow(flow, { title: "Broken" });
      assert.equal(result.cancelled, false);
      assert.deepEqual(calls, [
        "beforeRun:todos",
        "middleware:before:1",
        "middleware:finally:1",
        "onError:todos:false:boom",
        "onSettled:todos:false:boom",
      ]);
    },
  },
  {
    name: "testkit asserts consistency, invalidations, summaries, and recordFlow aliases",
    run: async () => {
      const flow = createFlow({
        action: createServerActionAdapter(async (input) => ({ id: `todo:${input.title}`, title: input.title })),
        consistency: consistency.immediate({
          tags: [{ kind: "tag", value: "todos.list" }],
        }),
      });
      const run = await recordFlow(flow, { title: "Record" });
      expectConsistency(run, { strategy: "immediate", readYourOwnWrites: true });
      expectInvalidations(run, [{ kind: "tag", value: "todos.list" }]);
      expectSummary(run, { total: 2, success: 1, retries: 0 });
    },
  },
  {
    name: "testkit creates a reusable store wrapper around resources and events",
    run: async () => {
      const testStore = createTestStore({
        "todos:list": [{ id: "1", title: "Existing", pending: false }],
      });
      expectResource(testStore, "todos:list", [{ id: "1", title: "Existing", pending: false }]);
      testStore.setResource("todos:list", [{ id: "2", title: "Updated", pending: true }]);
      expectResource(testStore, "todos:list", [{ id: "2", title: "Updated", pending: true }]);
      assert.deepEqual(testStore.snapshot(), {
        "todos:list": [{ id: "2", title: "Updated", pending: true }],
      });
      testStore.events.emit({
        type: "flow:start",
        timestamp: Date.now(),
        flowName: "testFlow",
        flowId: "test-flow-1",
        attempt: 1,
        stage: "running",
      });
      expectEvents(testStore, ["flow:start"]);
    },
  },
  {
    name: "testkit collects success events and reconciled resources",
    run: async () => {
      const testStore = createTestStore({
        "todos:list": [],
      });
      const flow = createFlow({
        action: createServerActionAdapter(async (input) => ({ id: `todo:${input.title}`, title: input.title })),
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
        reconcile: {
          target: "todos:list",
          onSuccess: (current, result) =>
            (Array.isArray(current) ? current : []).map((todo) =>
              todo.id === `temp:${result.title}` ? { ...todo, id: result.id, pending: false } : todo,
            ),
        },
      });
      const run = await runFlowAndCollectEvents(flow, { title: "Ship Testkit" }, testStore);
      expectEvents(run, ["flow:start", "flow:optimistic-applied", "flow:reconciled", "flow:success"]);
      expectReconciled(run, "todos:list", [{ id: "todo:Ship Testkit", title: "Ship Testkit", pending: false }]);
    },
  },
  {
    name: "testkit supports optimistic-state checks and rollback assertions",
    run: async () => {
      const testStore = createTestStore({ "todos:list": [] });
      const deferred = createDeferred();
      const flow = createFlow({
        action: async (_input, context) => {
          context.signal.addEventListener("abort", () => deferred.reject(createAbortError()), { once: true });
          return deferred.promise;
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
      });

      const pendingRun = runFlow(
        flow,
        { title: "Pending" },
        {
          store: testStore.store,
          events: testStore.events,
          flowId: "testkit-pending",
        },
      );
      expectOptimisticState(testStore, "todos:list", [{ id: "temp:Pending", title: "Pending", pending: true }]);
      deferred.resolve({ id: "todo:Pending", title: "Pending" });
      await pendingRun;

      const failingFlow = createFlow({
        action: createServerActionAdapter(async function breakTodo() {
          throw new Error("broken");
        }),
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
      });
      const rollbackRun = await runFlowAndCollectEvents(failingFlow, { title: "Rollback" }, createTestStore({ "todos:list": [] }));
      expectRollback(rollbackRun, "todos:list", []);
    },
  },
  {
    name: "runFlow applies optimistic patch and reconciles on success",
    run: async () => {
      const store = createResourceStore({
        "todos:list": [{ id: "1", title: "Existing", pending: false }],
      });
      const flow = createFlow({
        action: createServerActionAdapter(async (input) => ({ id: `todo:${input.title}` })),
        optimistic: optimistic.insert({
          target: "todos:list",
          position: "start",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
        reconcile: {
          target: "todos:list",
          onSuccess: (current, result) =>
            (Array.isArray(current) ? current : []).map((todo) =>
              todo.id === "temp:Ship Mutaflow" ? { ...todo, id: result.id, pending: false } : todo,
            ),
        },
      });
      const pendingPromise = runFlow(flow, { title: "Ship Mutaflow" }, { store, flowId: "flow-success" });
      assert.deepEqual(store.get("todos:list"), [
        { id: "temp:Ship Mutaflow", title: "Ship Mutaflow", pending: true },
        { id: "1", title: "Existing", pending: false },
      ]);
      const result = await pendingPromise;
      assert.equal(result.data?.id, "todo:Ship Mutaflow");
      assert.equal(result.flowId, "flow-success");
      assert.equal(result.optimisticTarget, "todos:list");
      assert.deepEqual(store.get("todos:list"), [
        { id: "todo:Ship Mutaflow", title: "Ship Mutaflow", pending: false },
        { id: "1", title: "Existing", pending: false },
      ]);
    },
  },
  {
    name: "runFlow retries failed mutation and then succeeds",
    run: async () => {
      let calls = 0;
      const events = createMutationEventStore();
      const flow = createFlow({
        action: createServerActionAdapter(
          async (_input, context) => {
            calls += 1;
            if (context.attempt === 1) {
              throw new Error("temporary");
            }
            return { id: "ok" };
          },
          { forwardContext: true },
        ),
      });
      const result = await runFlow(flow, { title: "Retry" }, { events, retries: 1, flowId: "retry-flow" });
      assert.equal(calls, 2);
      assert.equal(result.cancelled, false);
      assert.equal(result.attempts, 2);
      assert.equal(result.data?.id, "ok");
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:start", "flow:retrying", "flow:success"],
      );
    },
  },
  {
    name: "runFlow emits events and rolls back optimistic state on error",
    run: async () => {
      const store = createResourceStore({
        "todos:list": [{ id: "1", title: "Existing", pending: false }],
      });
      const events = createMutationEventStore();
      const flow = createFlow({
        action: createServerActionAdapter(async function createTodo() {
          throw new Error("boom");
        }),
        optimistic: optimistic.insert({
          target: "todos:list",
          position: "start",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
      });
      const result = await runFlow(flow, { title: "Broken" }, { store, events, flowId: "error-flow" });
      assert.equal(result.error instanceof Error, true);
      assert.equal(result.cancelled, false);
      assert.deepEqual(store.get("todos:list"), [{ id: "1", title: "Existing", pending: false }]);
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:start", "flow:optimistic-applied", "flow:rolled-back", "flow:error"],
      );
    },
  },
  {
    name: "runFlow reports cancellation and preserves flow id metadata",
    run: async () => {
      const deferred = createDeferred();
      const store = createResourceStore({ "todos:list": [] });
      const events = createMutationEventStore();
      const controller = new AbortController();
      const flow = createFlow({
        action: async (_input, context) => {
          context.signal.addEventListener("abort", () => deferred.reject(createAbortError()), { once: true });
          return deferred.promise;
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
      });
      const runPromise = runFlow(
        flow,
        { title: "Cancel me" },
        {
          store,
          events,
          signal: controller.signal,
          flowId: "cancel-flow",
        },
      );
      controller.abort();
      const result = await runPromise;
      assert.equal(result.flowId, "cancel-flow");
      assert.equal(result.cancelled, true);
      assert.equal(result.error instanceof Error, true);
      assert.deepEqual(store.get("todos:list"), []);
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:start", "flow:optimistic-applied", "flow:rolled-back", "flow:cancelled"],
      );
    },
  },
  {
    name: "optimistic.update, remove, and replace transform array resources",
    run: async () => {
      const items = [
        { id: "1", title: "First", completed: false },
        { id: "2", title: "Second", completed: false },
      ];
      const update = optimistic.update({
        target: "todos:list",
        match: (item, input) => item.id === input.id,
        update: (item) => ({ ...item, completed: true }),
      });
      const remove = optimistic.remove({
        target: "todos:list",
        match: (item, input) => item.id === input.id,
      });
      const replace = optimistic.replace({
        target: "todos:list",
        match: (item, input) => item.id === input.id,
        replace: (_, input) => ({ id: input.id, title: input.title, completed: true }),
      });
      assert.deepEqual(update.apply?.(items, { id: "2" }), [
        { id: "1", title: "First", completed: false },
        { id: "2", title: "Second", completed: true },
      ]);
      assert.deepEqual(remove.apply?.(items, { id: "1" }), [{ id: "2", title: "Second", completed: false }]);
      assert.deepEqual(replace.apply?.(items, { id: "1", title: "Updated" }), [
        { id: "1", title: "Updated", completed: true },
        { id: "2", title: "Second", completed: false },
      ]);
    },
  },
  {
    name: "resolveFlowContract merges and deduplicates invalidate and consistency entries",
    run: async () => {
      const contract = defineFlowContract({
        invalidate: ({ result }) => [tags.todos.list(), tags.todos.byId(result.id)],
        consistency: ({ result }) =>
          consistency.immediate({
            tags: [tags.todos.list()],
            paths: [paths.todos(result.id)],
          }),
      });
      const resolved = resolveFlowContract(contract, { title: "A" }, { id: "1" });
      assert.deepEqual(resolved.invalidations, [
        { kind: "tag", value: "todos.list" },
        { kind: "tag", value: "todos.byId.1" },
        { kind: "path", value: "/todos/1" },
      ]);
      assert.equal(resolved.consistency.strategy, "immediate");
      assert.deepEqual(resolveFlowContract({}, {}, {}), { invalidations: [], consistency: undefined });
    },
  },
  {
    name: "withFlowContract applies the contract on the server after the action succeeds",
    run: async () => {
      const calls = [];
      const summaries = [];
      const contract = defineFlowContract({
        consistency: ({ result }) =>
          consistency.immediate({
            tags: [tags.todos.list(), tags.todos.byId(result.id)],
            paths: [paths.todos(result.id)],
          }),
      });
      let receivedArgs;
      const action = withFlowContract(
        contract,
        async (...args) => {
          receivedArgs = args;
          calls.push("action");
          return { id: "todo-1", title: args[0].title };
        },
        {
          updateTag: async (tag) => calls.push(`updateTag:${tag}`),
          revalidateTag: async (tag) => calls.push(`revalidateTag:${tag}`),
          revalidatePath: async (path) => calls.push(`revalidatePath:${path}`),
        },
        { onApplied: (summary) => summaries.push(summary) },
      );
      const result = await action({ title: "Ship" });
      assert.deepEqual(result, { id: "todo-1", title: "Ship" });
      assert.deepEqual(receivedArgs, [{ title: "Ship" }]);
      assert.deepEqual(calls, ["action", "updateTag:todos.list", "updateTag:todos.byId.todo-1", "revalidatePath:/todos/todo-1"]);
      assert.equal(summaries.length, 1);
      assert.equal(summaries[0].strategy, "immediate");
    },
  },
  {
    name: "applyFlowContract applies a contract for a finished mutation, e.g. inside next-safe-action",
    run: async () => {
      const calls = [];
      const contract = defineFlowContract({
        invalidate: ({ input }) => [paths.todos(input.listId)],
        consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.byId(result.id)] }),
      });
      const bindings = {
        updateTag: async (tag) => calls.push(`updateTag:${tag}`),
        revalidateTag: async (tag) => calls.push(`revalidateTag:${tag}`),
        revalidatePath: async (path, type) => calls.push(`revalidatePath:${path}:${type}`),
      };

      // Shaped like a next-safe-action body: do the work, apply the contract, return the data.
      const safeActionBody = async ({ parsedInput }) => {
        const todo = { id: "todo-7", title: parsedInput.title };
        await applyFlowContract(contract, parsedInput, todo, bindings, { pathType: "page" });
        return todo;
      };

      assert.deepEqual(await safeActionBody({ parsedInput: { listId: "inbox", title: "Ship" } }), {
        id: "todo-7",
        title: "Ship",
      });
      assert.deepEqual(calls, ["updateTag:todos.byId.todo-7", "revalidatePath:/todos/inbox:page"]);

      // It returns what was applied.
      calls.length = 0;
      const summary = await applyFlowContract(defineFlowContract({ invalidate: [tags.todos.list()] }), {}, "ok", bindings);
      assert.deepEqual(calls, ["revalidateTag:todos.list"]);
      assert.equal(summary.strategy, "manual");
      assert.deepEqual(summary.revalidatedTags, ["todos.list"]);

      // An empty contract calls nothing.
      calls.length = 0;
      const empty = await applyFlowContract(defineFlowContract({}), {}, "ok", bindings);
      assert.deepEqual(calls, []);
      assert.deepEqual(empty.invalidations, []);
    },
  },
  {
    name: "withFlowContract does not invalidate when the action throws",
    run: async () => {
      const calls = [];
      const action = withFlowContract(
        defineFlowContract({ invalidate: [tags.todos.list()] }),
        async () => {
          throw new Error("db down");
        },
        { revalidateTag: async (tag) => calls.push(tag) },
      );
      await assert.rejects(action({}), /db down/);
      assert.deepEqual(calls, []);
    },
  },
  {
    name: "withFlowContract uses revalidateTag for plain invalidate entries",
    run: async () => {
      const calls = [];
      const action = withFlowContract(defineFlowContract({ invalidate: [tags.todos.list()] }), async () => "ok", {
        updateTag: async (tag) => calls.push(`updateTag:${tag}`),
        revalidateTag: async (tag, profile) => calls.push(`revalidateTag:${tag}:${JSON.stringify(profile)}`),
      });
      assert.equal(await action({}), "ok");
      // Expire now, like the one-argument call that Next.js 16 deprecates.
      assert.deepEqual(calls, ['revalidateTag:todos.list:{"expire":0}']);
    },
  },
  {
    name: "revalidateTag always gets a profile, and the profile can be overridden",
    run: async () => {
      const calls = [];
      // Shaped like Next.js 16: the profile is required, and a missing one is deprecated.
      const revalidateTag = (tag, profile) => {
        if (profile === undefined) {
          throw new Error(`revalidateTag(${tag}) without a profile`);
        }
        calls.push(`${tag}:${JSON.stringify(profile)}`);
      };

      await applyNextServerConsistency(consistency.staleWhileRevalidate({ tags: [tags.todos.list()] }), { revalidateTag });
      // immediate without updateTag (Next.js 15) falls back to expiring now.
      await applyNextServerConsistency(consistency.immediate({ tags: [tags.todos.byId("1")] }), { revalidateTag });
      const action = withFlowContract(
        defineFlowContract({ invalidate: [tags.todos.list()] }),
        async () => "ok",
        { revalidateTag },
        { revalidateProfile: "hours" },
      );
      await action({});

      assert.deepEqual(calls, ['todos.list:"max"', 'todos.byId.1:{"expire":0}', 'todos.list:"hours"']);
    },
  },
  {
    name: "defineMutation validates input on the server before the handler and invalidates nothing on issues",
    run: async () => {
      const calls = [];
      const createTodo = defineMutation({
        name: "createTodo",
        input: z.object({ title: z.string().trim().min(1, "Title is required") }),
        invalidate: [tags.todos.list()],
      });
      const action = createMutationAction(
        createTodo,
        async (input) => {
          calls.push(`handler:${input.title}`);
          return { id: "todo-1", title: input.title };
        },
        { revalidateTag: (tag) => calls.push(`revalidateTag:${tag}`) },
      );

      // A client can call a server action directly, skipping its validation.
      const failure = await action({ title: "   " });
      assert.equal(isActionFailure(failure), true);
      assert.equal(failure.code, "invalid_input");
      assert.deepEqual(failure.fieldErrors, { title: ["Title is required"] });
      assert.deepEqual(calls, []);

      // The handler gets the schema output (trimmed), then the contract is applied.
      assert.deepEqual(await action({ title: "  Ship it " }), { id: "todo-1", title: "Ship it" });
      assert.deepEqual(calls, ["handler:Ship it", "revalidateTag:todos.list"]);
    },
  },
  {
    name: "defineMutation client flow carries the name and reports what the server invalidated",
    run: async () => {
      const serverTags = [];
      const createTodo = defineMutation({
        name: "createTodo",
        consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.list(), tags.todos.byId(result.id)] }),
      });
      const createTodoAction = createMutationAction(
        createTodo,
        async (input) =>
          input.title === "taken"
            ? actionFailure({ code: "conflict", fieldErrors: { title: ["Already exists"] } })
            : { id: `todo-${input.title}`, title: input.title },
        { updateTag: (tag) => serverTags.push(tag) },
      );
      const flow = createTodo.client(createTodoAction, {
        optimistic: optimistic.insert({ item: (input) => ({ id: "temp", title: input.title }) }),
        meta: { source: "test" },
      });
      assert.equal(flow.config.name, "createTodo");
      assert.equal(typeof flow.config.optimistic?.apply, "function");
      assert.equal(flow.parse, createTodo.parse);

      const events = createMutationEventStore();
      const result = await runFlow(flow, { title: "a" }, { events });
      assert.equal(result.status, "success");
      assert.deepEqual(serverTags, ["todos.list", "todos.byId.todo-a"]);
      assert.deepEqual(
        result.invalidations.map((entry) => entry.value),
        serverTags,
      );
      assert.ok(events.getEvents().every((event) => event.flowName === "createTodo"));

      // An expected failure comes back as a FlowActionError and invalidates nothing.
      serverTags.length = 0;
      const failed = await runFlow(flow, { title: "taken" });
      assert.equal(failed.status, "error");
      assert.equal(isFlowActionError(failed.error), true);
      assert.deepEqual(failed.error.fieldErrors, { title: ["Already exists"] });
      assert.deepEqual(serverTags, []);
    },
  },
  {
    name: "defineMutation parse validates FormData with the input schema",
    run: async () => {
      const createTodo = defineMutation({
        name: "createTodo",
        input: z.object({ title: z.string().trim().min(1, "Title is required") }),
      });
      const valid = new FormData();
      valid.set("title", "  Hello ");
      assert.deepEqual(await createTodo.parse(valid), { title: "Hello" });

      const invalid = new FormData();
      invalid.set("title", " ");
      const error = await createTodo.parse(invalid).then(
        () => undefined,
        (caught) => caught,
      );
      assert.equal(isFlowFormValidationError(error), true);
      assert.deepEqual(error.fieldErrors, { title: ["Title is required"] });

      // Without a schema, parse returns the form values as they are.
      const untyped = defineMutation({ name: "untyped" });
      assert.deepEqual(await untyped.parse(valid), { title: "  Hello " });
    },
  },
  {
    name: "a shared contract yields identical invalidations on the server and in client flow events",
    run: async () => {
      const contract = defineFlowContract({
        consistency: ({ result }) =>
          consistency.staleWhileRevalidate({
            tags: [tags.todos.list(), tags.todos.byId(result.id)],
          }),
      });
      const serverTags = [];
      const serverAction = withFlowContract(contract, async (input) => ({ id: "todo-9", title: input.title }), {
        revalidateTag: async (tag) => serverTags.push(tag),
      });
      const events = createMutationEventStore();
      const flow = createFlow({ action: serverAction, ...contract });
      const result = await runFlow(flow, { title: "Same" }, { events });
      assert.equal(result.status, "success");
      assert.deepEqual(
        result.invalidations.filter((entry) => entry.kind === "tag").map((entry) => entry.value),
        serverTags,
      );
      const successEvent = events.getEvents().find((event) => event.type === "flow:success");
      assert.deepEqual(successEvent.invalidations, result.invalidations);
      assert.equal(successEvent.consistency.strategy, "stale-while-revalidate");
    },
  },
  {
    name: "next/server helpers apply consistency presets through cache bindings",
    run: async () => {
      const calls = [];
      const bindings = {
        revalidateTag: async (tag, profile) => calls.push(`revalidateTag:${tag}:${profile ?? "none"}`),
        updateTag: async (tag) => calls.push(`updateTag:${tag}`),
        revalidatePath: async (path) => calls.push(`revalidatePath:${path}`),
      };
      const preset = consistency.immediate({
        tags: [{ kind: "tag", value: "todos.list" }],
        paths: [{ kind: "path", value: "/todos/1" }],
      });
      const summary = await applyNextServerConsistency(preset, bindings);
      assert.deepEqual(calls, ["updateTag:todos.list", "revalidatePath:/todos/1"]);
      assert.deepEqual(summary.updatedTags, ["todos.list"]);
      assert.deepEqual(summary.revalidatedPaths, ["/todos/1"]);
    },
  },
  {
    name: "applyNextInvalidations can execute stale-while-revalidate invalidations directly",
    run: async () => {
      const summary = await applyNextInvalidations(
        [
          { kind: "tag", value: "todos.list" },
          { kind: "path", value: "/todos/1" },
        ],
        {
          revalidateTag: async () => {},
          revalidatePath: async () => {},
        },
        {
          strategy: "stale-while-revalidate",
          readYourOwnWrites: false,
        },
      );
      assert.equal(summary.strategy, "stale-while-revalidate");
      assert.equal(summary.readYourOwnWrites, false);
    },
  },
  {
    name: "consistency presets merge invalidations and expose strategy metadata",
    run: async () => {
      const flow = createFlow({
        action: createServerActionAdapter(async (input) => ({ id: `todo:${input.title}`, title: input.title })),
        invalidate: [{ kind: "tag", value: "todos.static" }],
        consistency: ({ result }) =>
          consistency.immediate({
            tags: [{ kind: "tag", value: `todos.byId.${result.id}` }],
            paths: [{ kind: "path", value: `/todos/${result.id}` }],
          }),
      });
      const result = await runFlow(flow, { title: "Consistency" });
      assert.equal(result.consistency?.strategy, "immediate");
      assert.equal(result.consistency?.readYourOwnWrites, true);
      assert.deepEqual(result.invalidations, [
        { kind: "tag", value: "todos.static" },
        { kind: "tag", value: "todos.byId.todo:Consistency" },
        { kind: "path", value: "/todos/todo:Consistency" },
      ]);
    },
  },
  {
    name: "typed invalidation registry builds reusable tag and path helpers",
    run: async () => {
      const registry = createInvalidationRegistry({
        tags: defineTags((tags) => ({
          todos: {
            list: () => tags.todos.list(),
            byId: (id) => tags.todos.byId(id),
          },
        })),
        paths: definePaths((paths) => ({
          todos: {
            byId: (id) => paths.todos.byId(id),
          },
        })),
      });
      assert.deepEqual(registry.tags.todos.list(), { kind: "tag", value: "todos.list" });
      assert.deepEqual(registry.tags.todos.byId("42"), { kind: "tag", value: "todos.byId.42" });
      assert.deepEqual(registry.paths.todos.byId("42"), { kind: "path", value: "/todos/byId/42" });
    },
  },
  {
    name: "tags builder creates dot-separated invalidation entries",
    run: async () => {
      assert.deepEqual(tags.posts.list(), { kind: "tag", value: "posts.list" });
      assert.deepEqual(tags.posts.byId(42), { kind: "tag", value: "posts.byId.42" });
    },
  },
  {
    name: "paths builder creates slash-separated invalidation entries",
    run: async () => {
      assert.deepEqual(paths.posts.list(), { kind: "path", value: "/posts/list" });
      assert.deepEqual(paths.dashboard.user("42", "settings"), {
        kind: "path",
        value: "/dashboard/user/42/settings",
      });
    },
  },
  {
    name: "useResource reacts to store changes in React",
    run: async () => {
      const store = createResourceStore({
        "todos:list": [{ id: "1", title: "First", pending: false }],
      });
      function Component() {
        const todos = useResource("todos:list", store) ?? [];
        return React.createElement("div", { "data-count": String(todos.length) }, todos.map((todo) => todo.title).join(","));
      }
      const rendered = await renderWithRoot(Component);
      try {
        assert.equal(rendered.container.firstChild?.getAttribute("data-count"), "1");
        assert.equal(rendered.container.textContent, "First");
        await act(async () => {
          store.set("todos:list", [
            { id: "1", title: "First", pending: false },
            { id: "2", title: "Second", pending: true },
          ]);
          await flush();
        });
        assert.equal(rendered.container.firstChild?.getAttribute("data-count"), "2");
        assert.equal(rendered.container.textContent, "First,Second");
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useFlow supports concurrent runs, flow ids, and cancellation in React",
    run: async () => {
      const store = createResourceStore({ "todos:list": [] });
      const events = createMutationEventStore();
      const deferredA = createDeferred();
      const deferredB = createDeferred();
      const flow = createFlow({
        action: async (input, context) => {
          const deferred = context.flowId === "flow-a" ? deferredA : deferredB;
          context.signal.addEventListener("abort", () => deferred.reject(createAbortError()), { once: true });
          const result = await deferred.promise;
          return { id: result.id, title: input.title };
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          position: "start",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title, pending: true }),
        }),
        reconcile: {
          target: "todos:list",
          onSuccess: (current, result) =>
            (Array.isArray(current) ? current : []).map((todo) =>
              String(todo.id).startsWith("temp:") && todo.title === result.title ? { ...todo, id: result.id, pending: false } : todo,
            ),
        },
      });
      function Component() {
        const mutation = useFlow(flow, { store, events });
        const todos = useResource("todos:list", store) ?? [];
        const flowState = useFlowState(events, "run");
        const mutationEvents = useMutationEvents(events);
        useEffect(() => {
          globalThis.__runA = () => mutation.run({ title: "A" }, { flowId: "flow-a" });
          globalThis.__runB = () => mutation.run({ title: "B" }, { flowId: "flow-b" });
          globalThis.__cancelB = () => mutation.cancel("flow-b");
          return () => {
            delete globalThis.__runA;
            delete globalThis.__runB;
            delete globalThis.__cancelB;
          };
        }, [mutation]);
        return React.createElement(
          "section",
          null,
          React.createElement("div", { id: "hook-stage" }, mutation.stage),
          React.createElement("div", { id: "event-stage" }, flowState),
          React.createElement("div", { id: "active-count" }, String(mutation.activeCount)),
          React.createElement("div", { id: "current-flow-id" }, mutation.currentFlowId ?? "none"),
          React.createElement("div", { id: "event-count" }, String(mutationEvents.length)),
          React.createElement(
            "div",
            { id: "todo-text" },
            todos.map((todo) => `${todo.title}:${todo.pending ? "pending" : "done"}`).join(","),
          ),
        );
      }
      const rendered = await renderWithRoot(Component);
      let runAPromise;
      let runBPromise;
      try {
        await act(async () => {
          runAPromise = globalThis.__runA();
          runBPromise = globalThis.__runB();
          await flush();
        });
        assert.equal(rendered.container.querySelector("#active-count")?.textContent, "2");
        assert.equal(rendered.container.querySelector("#current-flow-id")?.textContent, "flow-b");
        assert.equal(rendered.container.querySelector("#todo-text")?.textContent, "B:pending,A:pending");
        await act(async () => {
          globalThis.__cancelB();
          await flush();
        });
        await act(async () => {
          deferredA.resolve({ id: "todo:a" });
          await Promise.allSettled([runAPromise, runBPromise]);
          await flush();
        });
        assert.equal(rendered.container.querySelector("#active-count")?.textContent, "0");
        assert.equal(rendered.container.querySelector("#hook-stage")?.textContent, "success");
        assert.equal(rendered.container.querySelector("#todo-text")?.textContent, "A:done");
        assert.equal(
          events.getEvents().some((event) => event.type === "flow:cancelled" && event.flowId === "flow-b"),
          true,
        );
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useFlowState and useMutationEvents reflect retries and success in React",
    run: async () => {
      const events = createMutationEventStore();
      let calls = 0;
      const flow = createFlow({
        action: createServerActionAdapter(async function createTodo() {
          calls += 1;
          if (calls === 1) {
            throw new Error("retry me");
          }
          return { id: "todo:ok" };
        }),
      });
      function Component() {
        const mutation = useFlow(flow, { events, retries: 1 });
        const flowState = useFlowState(events, "createTodo");
        const mutationEvents = useMutationEvents(events);
        useEffect(() => {
          globalThis.__runRetry = () => mutation.run({ title: "Retry" }, { flowId: "retry-ui" });
          return () => {
            delete globalThis.__runRetry;
          };
        }, [mutation]);
        return React.createElement(
          "section",
          null,
          React.createElement("div", { id: "hook-stage" }, mutation.stage),
          React.createElement("div", { id: "event-stage" }, flowState),
          React.createElement("div", { id: "event-count" }, String(mutationEvents.length)),
        );
      }
      const rendered = await renderWithRoot(Component);
      try {
        await act(async () => {
          await globalThis.__runRetry();
          await flush();
        });
        assert.equal(rendered.container.querySelector("#hook-stage")?.textContent, "success");
        assert.equal(rendered.container.querySelector("#event-stage")?.textContent, "success");
        assert.equal(
          events.getEvents().some((event) => event.type === "flow:retrying"),
          true,
        );
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useFlow reports falsy rejections as errors and clears pending",
    run: async () => {
      const flow = createFlow({
        action: async () => {
          throw undefined;
        },
      });
      let mutation;
      function Component() {
        mutation = useFlow(flow);
        return React.createElement("div", null, `${mutation.stage}:${mutation.pending}`);
      }
      const rendered = await renderWithRoot(Component);
      try {
        await act(async () => {
          await mutation.run({});
          await flush();
        });
        assert.equal(rendered.container.textContent, "error:false");
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useFlow reset aborts in-flight runs and ignores their late results",
    run: async () => {
      const deferred = createDeferred();
      const flow = createFlow({
        action: async (_input, context) => {
          context.signal.addEventListener("abort", () => deferred.reject(createAbortError()), { once: true });
          return deferred.promise;
        },
      });
      let mutation;
      function Component() {
        mutation = useFlow(flow);
        return React.createElement("div", null, `${mutation.stage}:${mutation.activeCount}`);
      }
      const rendered = await renderWithRoot(Component);
      try {
        let runPromise;
        await act(async () => {
          runPromise = mutation.run({});
          await flush();
        });
        assert.equal(rendered.container.textContent, "running:1");
        await act(async () => {
          mutation.reset();
          const result = await runPromise;
          assert.equal(result.status, "cancelled");
          await flush();
        });
        assert.equal(rendered.container.textContent, "idle:0");
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useFlow with cancelOnUnmount aborts in-flight runs on unmount and rolls back optimistic state",
    run: async () => {
      const store = createResourceStore({ "todos:list": [] });
      const deferred = createDeferred();
      const flow = createFlow({
        action: async (_input, context) => {
          context.signal.addEventListener("abort", () => deferred.reject(createAbortError()), { once: true });
          return deferred.promise;
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: "temp", title: input.title }),
        }),
      });
      let mutation;
      function Component() {
        mutation = useFlow(flow, { store, cancelOnUnmount: true });
        return React.createElement("div", null, mutation.stage);
      }
      const rendered = await renderWithRoot(Component);
      let runPromise;
      await act(async () => {
        runPromise = mutation.run({ title: "A" });
        await flush();
      });
      assert.equal(rendered.container.textContent, "optimistic");
      assert.equal(store.get("todos:list").length, 1);
      await rendered.cleanup();
      const result = await runPromise;
      assert.equal(result.status, "cancelled");
      assert.deepEqual(store.get("todos:list"), []);
    },
  },
  {
    name: "runFlow hands optimistic updates to applyOptimistic instead of the store",
    run: async () => {
      const applied = [];
      const store = createResourceStore({ "todos:list": [] });
      const events = createMutationEventStore();
      const flow = createFlow({
        action: async () => {
          throw new Error("boom");
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: "temp", title: input.title }),
        }),
      });
      const result = await runFlow(
        flow,
        { title: "A" },
        {
          store,
          events,
          applyOptimistic: (input) => applied.push(input),
        },
      );
      assert.deepEqual(applied, [{ title: "A" }]);
      assert.deepEqual(store.get("todos:list"), []);
      assert.equal(result.status, "error");
      assert.equal(result.rolledBack, true);
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:start", "flow:optimistic-applied", "flow:rolled-back", "flow:error"],
      );
    },
  },
  {
    name: "useOptimisticFlow shows the optimistic item until revalidated server state arrives",
    run: async () => {
      const deferred = createDeferred();
      const events = createMutationEventStore();
      let setServerTodos;
      let mutation;
      const flow = createFlow({
        action: async function createTodo(_input) {
          const created = await deferred.promise;
          // Mimics Next.js applying the revalidated RSC payload inside the action's transition.
          startTransition(() => setServerTodos((current) => [created, ...current]));
          return created;
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          position: "start",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title }),
        }),
      });
      function List({ todos }) {
        mutation = useOptimisticFlow(flow, todos, { events });
        return React.createElement("div", null, `${mutation.stage}|${mutation.state.map((todo) => todo.id).join(",")}`);
      }
      function Page() {
        const [todos, setTodos] = useState([{ id: "todo-0", title: "Existing" }]);
        setServerTodos = setTodos;
        return React.createElement(List, { todos });
      }
      const rendered = await renderWithRoot(Page);
      try {
        let runPromise;
        await act(async () => {
          runPromise = mutation.run({ title: "A" });
          await flush();
        });
        assert.equal(rendered.container.textContent, "optimistic|temp:A,todo-0");
        await act(async () => {
          deferred.resolve({ id: "todo-1", title: "A" });
          const result = await runPromise;
          assert.equal(result.status, "success");
          await flush();
        });
        assert.equal(rendered.container.textContent, "success|todo-1,todo-0");
        assert.deepEqual(
          events.getEvents().map((event) => event.type),
          ["flow:start", "flow:optimistic-applied", "flow:success"],
        );
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useOptimisticFlow drops the optimistic item when the action fails",
    run: async () => {
      const deferred = createDeferred();
      const events = createMutationEventStore();
      let mutation;
      const flow = createFlow({
        action: async function createTodo() {
          return deferred.promise;
        },
        optimistic: optimistic.insert({
          target: "todos:list",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title }),
        }),
      });
      const serverTodos = [{ id: "todo-0", title: "Existing" }];
      function List() {
        mutation = useOptimisticFlow(flow, serverTodos, { events });
        return React.createElement("div", null, `${mutation.stage}|${mutation.state.map((todo) => todo.id).join(",")}`);
      }
      const rendered = await renderWithRoot(List);
      try {
        let runPromise;
        await act(async () => {
          runPromise = mutation.run({ title: "B" });
          await flush();
        });
        assert.equal(rendered.container.textContent, "optimistic|todo-0,temp:B");
        await act(async () => {
          deferred.reject(new Error("db down"));
          const result = await runPromise;
          assert.equal(result.status, "error");
          assert.equal(result.rolledBack, true);
          await flush();
        });
        assert.equal(rendered.container.textContent, "rolled_back|todo-0");
        assert.equal(
          events.getEvents().some((event) => event.type === "flow:rolled-back"),
          true,
        );
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "devtools render summary cards, grouped flows, filters, meta, consistency, and inspector details",
    run: async () => {
      const events = createMutationEventStore();
      const sampleStart = {
        type: "flow:start",
        timestamp: Date.now() - 20,
        flowName: "createTodo",
        flowId: "flow-1",
        attempt: 1,
        stage: "running",
        meta: { feature: "todos", source: "test" },
      };
      const sampleRetry = {
        type: "flow:retrying",
        timestamp: Date.now() - 10,
        flowName: "createTodo",
        flowId: "flow-1",
        attempt: 1,
        stage: "running",
        meta: { feature: "todos", source: "test" },
      };
      const sampleSuccess = {
        type: "flow:success",
        timestamp: Date.now(),
        flowName: "createTodo",
        flowId: "flow-1",
        attempt: 2,
        stage: "success",
        target: "todos:list",
        meta: { feature: "todos", source: "test" },
        consistency: {
          strategy: "immediate",
          readYourOwnWrites: true,
          invalidations: [
            { kind: "tag", value: "todos.list" },
            { kind: "path", value: "/todos/todo-1" },
          ],
        },
        invalidations: [
          { kind: "tag", value: "todos.list" },
          { kind: "path", value: "/todos/todo-1" },
        ],
        result: { id: "todo-1" },
      };
      const unrelated = {
        type: "flow:error",
        timestamp: Date.now() - 5,
        flowName: "deleteTodo",
        flowId: "flow-2",
        attempt: 1,
        stage: "error",
      };
      events.emit(sampleStart);
      events.emit(sampleRetry);
      events.emit(sampleSuccess);
      events.emit(unrelated);
      function Component() {
        return React.createElement(
          "section",
          null,
          React.createElement(MutationSummaryPanel, { events: events.getEvents() }),
          React.createElement(MutationTimelinePanel, {
            store: events,
            flowName: "createTodo",
            eventType: "all",
            groupByFlowId: true,
          }),
          React.createElement(MutationDevtoolsPanel, {
            store: events,
            initialFlowName: "createTodo",
            initialEventType: "flow:success",
          }),
          React.createElement(MutationEventInspector, { event: sampleSuccess }),
        );
      }
      const rendered = await renderWithRoot(Component);
      try {
        assert.equal(rendered.container.textContent?.includes("Mutation Summary"), true);
        assert.equal(rendered.container.textContent?.includes("Retries"), true);
        assert.equal(rendered.container.textContent?.includes("Devtools Filters"), true);
        assert.equal(rendered.container.textContent?.includes("createTodo"), true);
        assert.equal(rendered.container.textContent?.includes("flow-1"), true);
        assert.equal(rendered.container.textContent?.includes("consistency: immediate"), true);
        assert.equal(rendered.container.textContent?.includes("invalidations: tag:todos.list, path:/todos/todo-1"), true);
        assert.equal(rendered.container.textContent?.includes('"feature":"todos"'), true);
        assert.equal(rendered.container.textContent?.includes('"flowId": "flow-1"'), true);
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "devtools timeline shows the last event of a run when two share a millisecond",
    run: async () => {
      const events = createMutationEventStore();
      const at = Date.now();
      const base = { flowName: "toggleTodo", flowId: "flow-same-ms", attempt: 1 };
      events.emit({ ...base, type: "flow:start", timestamp: at - 700, stage: "optimistic" });
      events.emit({ ...base, type: "flow:reconciled", timestamp: at, stage: "success" });
      events.emit({ ...base, type: "flow:success", timestamp: at, stage: "success", durationMs: 700 });
      const rendered = await renderWithRoot(() => React.createElement(MutationTimelinePanel, { store: events, groupByFlowId: true }));
      try {
        const text = rendered.container.textContent ?? "";
        assert.equal(text.includes("duration: 700 ms"), true, text);
        assert.equal(text.includes("duration: pending"), false, text);
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "event store keeps the latest events up to its limit and forwards every event to sinks",
    run: async () => {
      const received = [];
      const sinkErrors = [];
      const events = createMutationEventStore({
        limit: 2,
        sinks: [
          (event) => received.push(event.flowId),
          () => {
            throw new Error("sink down");
          },
        ],
        onSinkError: (error, event) => sinkErrors.push(`${error.message}:${event.flowId}`),
      });
      let notifications = 0;
      events.subscribe(() => {
        notifications += 1;
      });

      for (const flowId of ["a", "b", "c"]) {
        events.emit({ type: "flow:start", flowId, flowName: "f", attempt: 1, stage: "running", timestamp: 1 });
      }

      assert.deepEqual(
        events.getEvents().map((event) => event.flowId),
        ["b", "c"],
      );
      assert.deepEqual(received, ["a", "b", "c"]);
      assert.deepEqual(sinkErrors, ["sink down:a", "sink down:b", "sink down:c"]);
      assert.equal(notifications, 3);

      const sinkOnly = [];
      const unbuffered = createMutationEventStore({ limit: 0, sinks: [(event) => sinkOnly.push(event.type)] });
      unbuffered.emit({ type: "flow:start", flowId: "x", flowName: "f", attempt: 1, stage: "running", timestamp: 1 });
      assert.deepEqual(unbuffered.getEvents(), []);
      assert.deepEqual(sinkOnly, ["flow:start"]);
    },
  },
  {
    name: "runFlow sets durationMs on terminal events only",
    run: async () => {
      const events = createMutationEventStore();
      const store = createResourceStore();
      store.register("todos:list", []);
      const flow = createFlow({
        action: async function createTodo(input) {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { id: "1", title: input.title };
        },
        optimistic: optimistic.insert({ target: "todos:list", item: (input) => ({ id: "temp", title: input.title }) }),
      });
      await runFlow(flow, { title: "a" }, { store, events });

      const failing = createFlow({
        action: async function failTodo() {
          throw new Error("nope");
        },
      });
      await runFlow(failing, { title: "b" }, { events });

      for (const event of events.getEvents()) {
        const terminal = ["flow:success", "flow:error", "flow:cancelled"].includes(event.type);
        assert.equal(typeof event.durationMs === "number", terminal, `${event.type} durationMs`);
      }

      const success = events.getEvents().find((event) => event.type === "flow:success");
      assert.ok(success.durationMs >= 10, `durationMs was ${success.durationMs}`);
    },
  },
  {
    name: "serializeMutationEvent keeps error details and leaves out input and result by default",
    run: async () => {
      const cause = new Error("db timeout");
      const error = new Error("Create failed", { cause });
      error.code = "E_CREATE";
      const circular = { name: "loop" };
      circular.self = circular;
      const event = {
        type: "flow:error",
        flowId: "flow-1",
        flowName: "createTodo",
        attempt: 2,
        stage: "rolled_back",
        timestamp: 1000,
        durationMs: 42,
        input: { title: "secret" },
        result: circular,
        error,
        meta: { at: new Date(0), big: 10n },
      };

      const plain = serializeMutationEvent(event);
      assert.equal("input" in plain, false);
      assert.equal("result" in plain, false);
      assert.equal(plain.error.name, "Error");
      assert.equal(plain.error.message, "Create failed");
      assert.equal(plain.error.code, "E_CREATE");
      assert.equal(plain.error.cause.message, "db timeout");
      assert.equal(typeof plain.error.stack, "string");
      assert.deepEqual(plain.meta, { at: "1970-01-01T00:00:00.000Z", big: "10" });
      assert.equal(plain.durationMs, 42);

      const full = serializeMutationEvent(event, { includeInput: true, includeResult: true, includeStack: false });
      assert.deepEqual(full.input, { title: "secret" });
      assert.deepEqual(full.result, { name: "loop", self: "[Circular]" });
      assert.equal("stack" in full.error, false);
      assert.doesNotThrow(() => JSON.stringify(full));
    },
  },
  {
    name: "server actions record a span with the outcome and what the cache got",
    run: async () => {
      const spans = [];
      let active = 0;
      function recordSpan(name, options) {
        const span = { name, options, attributes: {}, status: undefined, exceptions: [], ended: false };
        spans.push(span);
        return {
          setAttributes(attributes) {
            Object.assign(span.attributes, attributes);
          },
          addEvent() {},
          setStatus(status) {
            span.status = status;
          },
          recordException(exception) {
            span.exceptions.push(exception);
          },
          end() {
            span.ended = true;
          },
        };
      }
      // Shaped like @opentelemetry/api: startActiveSpan runs the action inside the span.
      const tracer = {
        startSpan: recordSpan,
        startActiveSpan(name, options, fn) {
          active += 1;
          return fn(recordSpan(name, options));
        },
      };

      const createTodo = defineMutation({
        name: "createTodo",
        input: z.object({ title: z.string().trim().min(1, "Title is required") }),
        consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.byId(result.id)], paths: [paths.todos()] }),
      });
      const cache = createNextCacheRecorder();
      const action = createMutationAction(
        createTodo,
        async (input) => {
          if (input.title === "boom") {
            throw new Error("db down");
          }
          return { id: "todo-1", title: input.title };
        },
        cache.bindings,
        { tracer },
      );

      await action({ title: "Ship" });
      assert.equal(active, 1);
      assert.equal(spans[0].name, "mutaflow server createTodo");
      assert.deepEqual(spans[0].options.attributes, { "mutaflow.flow.name": "createTodo", "mutaflow.side": "server" });
      assert.deepEqual(spans[0].attributes, {
        "mutaflow.status": "success",
        "mutaflow.consistency": "immediate",
        "mutaflow.invalidations": ["tag:todos.byId.todo-1", "path:/todos"],
        "mutaflow.updated_tags": ["todos.byId.todo-1"],
        "mutaflow.revalidated_tags": [],
        "mutaflow.revalidated_paths": ["/todos"],
      });
      assert.equal(spans[0].ended, true);
      assert.equal(spans[0].status, undefined);

      // An expected failure is recorded on the span, not as a span error.
      await action({ title: "  " });
      assert.deepEqual(spans[1].attributes, {
        "mutaflow.status": "failure",
        "mutaflow.failure.code": "invalid_input",
        "mutaflow.failure.fields": ["title"],
      });
      assert.equal(spans[1].status, undefined);

      // A thrown error is a span error, and it is rethrown.
      await assert.rejects(action({ title: "boom" }), /db down/);
      assert.equal(spans[2].attributes["mutaflow.status"], "error");
      assert.equal(spans[2].status.code, 2);
      assert.equal(spans[2].exceptions[0].message, "db down");
      assert.equal(spans[2].ended, true);

      // A tracer without startActiveSpan, and withFlowContract named after the function.
      const plain = withFlowContract(
        defineFlowContract({ invalidate: [tags.todos.list()] }),
        async function archiveTodos() {
          return "ok";
        },
        cache.bindings,
        { tracer: { startSpan: recordSpan } },
      );
      await plain({});
      assert.equal(spans[3].name, "mutaflow server archiveTodos");
      assert.equal(spans[3].ended, true);
    },
  },
  {
    name: "testkit records what a server action did to the Next.js cache",
    run: async () => {
      const createTodo = defineMutation({
        name: "createTodo",
        consistency: ({ result }) => consistency.immediate({ tags: [tags.todos.list(), tags.todos.byId(result.id)] }),
        invalidate: [paths.todos()],
      });
      const handler = async (input) => ({ id: "todo-9", title: input.title });

      const cache = createNextCacheRecorder();
      await createMutationAction(createTodo, handler, cache.bindings)({ title: "Ship" });
      expectNextCache(cache, {
        updatedTags: ["todos.list", "todos.byId.todo-9"],
        revalidatedTags: [],
        revalidatedPaths: ["/todos"],
      });
      assert.deepEqual(cache.calls.at(-1), { fn: "revalidatePath", value: "/todos" });
      assert.throws(() => expectNextCache(cache, { updatedTags: [] }), /Expected Next.js cache calls to match/);

      // Like Next.js 15: no updateTag, so the tags are revalidated and expire now.
      const next15 = createNextCacheRecorder({ updateTag: false });
      assert.equal(next15.bindings.updateTag, undefined);
      await createMutationAction(createTodo, handler, next15.bindings)({ title: "Ship" });
      expectNextCache(next15, { updatedTags: [], revalidatedTags: ["todos.list", "todos.byId.todo-9"] });
      assert.deepEqual(next15.calls[0], { fn: "revalidateTag", value: "todos.list", profile: { expire: 0 } });

      next15.clear();
      assert.deepEqual(next15.calls, []);
    },
  },
  {
    name: "OpenTelemetry sink records one span per run with events, status and attributes",
    run: async () => {
      const spans = [];
      const tracer = {
        startSpan(name, options) {
          const span = { name, options, attributes: {}, events: [], status: undefined, exceptions: [], endTime: undefined };
          spans.push(span);
          return {
            setAttributes(attributes) {
              Object.assign(span.attributes, attributes);
            },
            addEvent(eventName, attributes, time) {
              span.events.push({ name: eventName, attributes, time });
            },
            setStatus(status) {
              span.status = status;
            },
            recordException(exception) {
              span.exceptions.push(exception);
            },
            end(endTime) {
              span.endTime = endTime;
            },
          };
        },
      };

      const events = createMutationEventStore({
        sinks: [createOpenTelemetrySink({ tracer, attributes: (event) => ({ "app.user": event.meta?.user }) })],
      });
      const store = createResourceStore();
      store.register("todos:list", []);

      let calls = 0;
      const flow = createFlow({
        action: async function createTodo(input) {
          calls += 1;
          if (calls === 1) {
            throw new Error("flaky");
          }
          return { id: "todo-1", title: input.title };
        },
        optimistic: optimistic.insert({ target: "todos:list", item: (input) => ({ id: "temp", title: input.title }) }),
        invalidate: [{ kind: "tag", value: "todos.list" }],
        meta: { user: "u1" },
      });
      await runFlow(flow, { title: "a" }, { store, events, retries: 1 });

      const failing = createFlow({
        action: async function deleteTodo() {
          throw new Error("forbidden");
        },
      });
      await runFlow(failing, {}, { events });

      const broken = createFlow({
        action: async function neverRuns() {
          return 1;
        },
        beforeRun: () => {
          throw new Error("not allowed");
        },
      });
      await runFlow(broken, {}, { events });

      assert.equal(spans.length, 3);
      const [success, failure, early] = spans;

      assert.equal(success.name, "mutaflow createTodo");
      assert.equal(success.options.attributes["mutaflow.flow.name"], "createTodo");
      assert.equal(success.options.attributes["app.user"], "u1");
      assert.equal(success.options.attributes["mutaflow.target"], "todos:list");
      assert.deepEqual(
        success.events.map((event) => event.name),
        ["flow:optimistic-applied", "flow:retrying"],
      );
      assert.equal(success.events[1].attributes["mutaflow.error.message"], "flaky");
      assert.equal(success.attributes["mutaflow.status"], "success");
      assert.equal(success.attributes["mutaflow.attempts"], 2);
      assert.deepEqual(success.attributes["mutaflow.invalidations"], ["tag:todos.list"]);
      assert.equal(typeof success.attributes["mutaflow.duration_ms"], "number");
      assert.equal(success.status, undefined);
      assert.equal(typeof success.endTime, "number");
      assert.ok(success.endTime >= success.options.startTime);

      assert.equal(failure.attributes["mutaflow.status"], "error");
      assert.deepEqual(failure.status, { code: 2, message: "forbidden" });
      assert.equal(failure.exceptions[0].message, "forbidden");
      assert.equal(typeof failure.endTime, "number");

      assert.equal(early.name, "mutaflow neverRuns");
      assert.equal(early.status.code, 2);
      assert.equal(typeof early.endTime, "number");
    },
  },
  {
    name: "Sentry sink adds breadcrumbs and captures failed runs without input",
    run: async () => {
      const breadcrumbs = [];
      const captured = [];
      const sentry = {
        addBreadcrumb(breadcrumb) {
          breadcrumbs.push(breadcrumb);
        },
        captureException(exception, context) {
          captured.push({ exception, context });
        },
      };
      const events = createMutationEventStore({ sinks: [createSentrySink({ sentry })] });

      const failing = createFlow({
        action: async function deleteTodo() {
          throw new Error("forbidden");
        },
      });
      await runFlow(failing, { password: "hunter2" }, { events });

      const controller = new AbortController();
      controller.abort();
      await runFlow(failing, {}, { events, signal: controller.signal });

      assert.deepEqual(
        breadcrumbs.map((crumb) => crumb.message),
        ["deleteTodo flow:start", "deleteTodo flow:error", "deleteTodo flow:start", "deleteTodo flow:cancelled"],
      );
      assert.equal(breadcrumbs[1].level, "error");
      assert.equal(breadcrumbs[1].data.error, "forbidden");
      assert.equal(breadcrumbs[3].level, "warning");
      assert.equal(breadcrumbs[0].category, "mutaflow");

      assert.equal(captured.length, 1);
      assert.equal(captured[0].exception.message, "forbidden");
      assert.deepEqual(captured[0].context.tags, { "mutaflow.flow": "deleteTodo", "mutaflow.stage": "error" });
      assert.equal(JSON.stringify(captured[0].context).includes("hunter2"), false);

      const quiet = [];
      const noCapture = createMutationEventStore({
        sinks: [
          createSentrySink({
            sentry: { addBreadcrumb() {}, captureException: (error) => quiet.push(error) },
            breadcrumbs: false,
            captureError: false,
          }),
        ],
      });
      await runFlow(failing, {}, { events: noCapture });
      assert.equal(quiet.length, 0);
    },
  },
  {
    name: "devtools inspector shows error details and duration instead of an empty object",
    run: async () => {
      const event = {
        type: "flow:error",
        flowId: "flow-err",
        flowName: "createTodo",
        attempt: 1,
        stage: "error",
        timestamp: 1000,
        durationMs: 37,
        error: new Error("Title is required"),
      };
      function Component() {
        return React.createElement(MutationEventInspector, { event });
      }
      const rendered = await renderWithRoot(Component);
      try {
        const text = rendered.container.textContent ?? "";
        assert.equal(text.includes('"message": "Title is required"'), true);
        assert.equal(text.includes("duration: 37 ms"), true);
      } finally {
        await rendered.cleanup();
      }

      const log = serializeEventLog([event]);
      assert.equal(log[0].error.message, "Title is required");
    },
  },
  {
    name: "runFlow reports the flow name before the adapter and function names",
    run: async () => {
      const events = createMutationEventStore();
      const named = createFlow({
        name: "createTodo",
        action: createServerActionAdapter(
          async function a(input) {
            return input;
          },
          { name: "adapterName" },
        ),
      });
      const adapterNamed = createFlow({
        action: createServerActionAdapter(
          async function a(input) {
            return input;
          },
          { name: "adapterName" },
        ),
      });
      const functionNamed = createFlow({
        action: async function deleteTodo(input) {
          return input;
        },
      });
      const anonymous = createFlow({ action: (input) => Promise.resolve(input) });

      for (const flow of [named, adapterNamed, functionNamed, anonymous]) {
        await runFlow(flow, {}, { events });
      }

      const names = [...new Set(events.getEvents().map((event) => event.flowName))];
      assert.deepEqual(names, ["createTodo", "adapterName", "deleteTodo", "action"]);
    },
  },
  {
    name: "formParser validates FormData with a Standard Schema and reports field and form errors",
    run: async () => {
      const schema = z
        .object({
          title: z.string().trim().min(1, "Title is required"),
          tags: z.array(z.string()).default([]),
        })
        .refine((value) => value.title !== "forbidden", { message: "Not allowed" });
      const parse = formParser(schema);

      const valid = new FormData();
      valid.append("title", "  Ship it ");
      valid.append("tags", "a");
      valid.append("tags", "b");
      valid.append("$ACTION_ID_abc", "");
      assert.deepEqual(formDataToObject(valid), { title: "  Ship it ", tags: ["a", "b"] });
      assert.deepEqual(await parse(valid), { title: "Ship it", tags: ["a", "b"] });

      const empty = new FormData();
      empty.append("title", " ");
      const fieldError = await parse(empty).catch((error) => error);
      assert.equal(isFlowFormValidationError(fieldError), true);
      assert.deepEqual(fieldError.fieldErrors, { title: ["Title is required"] });

      const forbidden = new FormData();
      forbidden.append("title", "forbidden");
      const formError = await parse(forbidden).catch((error) => error);
      assert.deepEqual(formError.formErrors, ["Not allowed"]);
      assert.deepEqual(formError.fieldErrors, {});
    },
  },
  {
    name: "useFlowForm submits a form through useActionState with optimistic state and field errors",
    run: async () => {
      const previousFormData = globalThis.FormData;
      globalThis.FormData = dom.window.FormData;
      const events = createMutationEventStore();
      const calls = [];
      let deferred = createDeferred();
      let form;
      const flow = createFlow({
        action: async function createTodo(input) {
          calls.push(input);
          return deferred.promise;
        },
        optimistic: optimistic.insert({
          position: "start",
          item: (input) => ({ id: `temp:${input.title}`, title: input.title }),
        }),
      });
      const serverTodos = [{ id: "todo-0", title: "Existing" }];
      function TodoForm() {
        form = useFlowForm(flow, {
          parse: formParser(z.object({ title: z.string().trim().min(1, "Title is required") })),
          state: serverTodos,
          events,
        });
        return React.createElement(
          "form",
          { action: form.action },
          React.createElement("input", { name: "title", defaultValue: form.values.title ?? "" }),
          React.createElement(
            "output",
            null,
            [
              form.formState.status,
              form.stage,
              String(form.pending),
              form.state.map((todo) => todo.id).join(","),
              form.fieldErrors.title?.join(";") ?? "",
              form.formErrors.join(";"),
            ].join("|"),
          ),
        );
      }
      const rendered = await renderWithRoot(TodoForm);
      const output = () => rendered.container.querySelector("output").textContent;
      const formElement = rendered.container.querySelector("form");
      const input = () => rendered.container.querySelector("input");
      async function submit(value) {
        await act(async () => {
          input().value = value;
          formElement.requestSubmit();
          await flush();
        });
      }

      try {
        // Client-side validation: the flow does not run and the typed value is kept.
        await submit("   ");
        assert.equal(output(), "invalid|idle|false|todo-0|Title is required|");
        assert.equal(calls.length, 0);
        assert.equal(input().value, "   ");
        assert.equal(events.getEvents().length, 0);

        // Success: the optimistic item shows while the action is pending, and the
        // last submission's error does not (formState still has it).
        await submit("Write docs");
        assert.equal(output(), "invalid|optimistic|true|temp:Write docs,todo-0||");
        await act(async () => {
          deferred.resolve({ id: "todo-1", title: "Write docs" });
          await flush();
        });
        assert.equal(output(), "success|success|false|todo-0||");
        assert.equal(form.formState.result.id, "todo-1");
        assert.equal(input().value, "");
        assert.deepEqual(calls, [{ title: "Write docs" }]);

        // Server-side validation errors (next-safe-action flattened shape) map to fields.
        deferred = createDeferred();
        await submit("Taken");
        await act(async () => {
          deferred.reject(
            new NextSafeActionError(
              "Validation failed",
              { validationErrors: { formErrors: ["Try again"], fieldErrors: { title: ["Title already exists"] } } },
              "validation",
            ),
          );
          await flush();
        });
        assert.equal(output(), "invalid|rolled_back|false|todo-0|Title already exists|Try again");
        assert.equal(input().value, "Taken");

        // Other failures are reported as errors, not field errors.
        deferred = createDeferred();
        await submit("Boom");
        await act(async () => {
          deferred.reject(new Error("Server unavailable"));
          await flush();
        });
        assert.equal(output(), "error|rolled_back|false|todo-0||");
        assert.equal(form.formState.error.message, "Server unavailable");
        assert.equal(input().value, "Boom");
      } finally {
        await rendered.cleanup();
        globalThis.FormData = previousFormData;
      }
    },
  },
  {
    name: "useFlowForm uses the parse of a defineMutation flow and the server validates again",
    run: async () => {
      const previousFormData = globalThis.FormData;
      globalThis.FormData = dom.window.FormData;
      const handled = [];
      const serverTags = [];
      const createTodo = defineMutation({
        name: "createTodo",
        input: z.object({ title: z.string().trim().min(1, "Title is required") }),
        invalidate: [tags.todos.list()],
      });
      const createTodoAction = createMutationAction(
        createTodo,
        async (input) => {
          handled.push(input);
          return { id: "todo-1", title: input.title };
        },
        { revalidateTag: (tag) => serverTags.push(tag) },
      );
      const flow = createTodo.client(createTodoAction);
      let form;
      function TodoForm() {
        // No parse option: the flow brings the mutation's.
        form = useFlowForm(flow);
        return React.createElement(
          "form",
          { action: form.action },
          React.createElement("input", { name: "title", defaultValue: form.values.title ?? "" }),
          React.createElement("output", null, `${form.formState.status}|${form.fieldErrors.title?.join(";") ?? ""}`),
        );
      }
      const rendered = await renderWithRoot(TodoForm);
      const output = () => rendered.container.querySelector("output").textContent;
      async function submit(value) {
        await act(async () => {
          rendered.container.querySelector("input").value = value;
          rendered.container.querySelector("form").requestSubmit();
          await flush();
        });
      }

      try {
        await submit("  ");
        assert.equal(output(), "invalid|Title is required");
        assert.deepEqual(handled, []);

        await submit("  Ship it ");
        assert.equal(output(), "success|");
        assert.deepEqual(handled, [{ title: "Ship it" }]);
        assert.deepEqual(serverTags, ["todos.list"]);

        // Calling the server action directly skips the form, not the validation.
        const direct = await createTodoAction({ title: "" });
        assert.equal(direct.code, "invalid_input");
        assert.deepEqual(handled, [{ title: "Ship it" }]);
      } finally {
        await rendered.cleanup();
        globalThis.FormData = previousFormData;
      }
    },
  },
  {
    name: "useFlowForm maps formatted validation errors and custom errors through mapError",
    run: async () => {
      const previousFormData = globalThis.FormData;
      globalThis.FormData = dom.window.FormData;
      let form;
      const flow = createFlow({
        action: async function updateProfile(input) {
          if (input.name === "formatted") {
            throw new NextSafeActionError(
              "Validation failed",
              { validationErrors: { _errors: ["Profile is locked"], name: { _errors: ["Name is taken"] } } },
              "validation",
            );
          }
          throw Object.assign(new Error("Conflict"), { field: "name" });
        },
      });
      function ProfileForm() {
        form = useFlowForm(flow, {
          parse: (formData) => ({ name: String(formData.get("name") ?? "") }),
          mapError: (error) => (error?.field ? { fieldErrors: { [error.field]: [error.message] } } : undefined),
        });
        return React.createElement(
          "form",
          { action: form.action },
          React.createElement("input", { name: "name", defaultValue: form.values.name ?? "" }),
        );
      }
      const rendered = await renderWithRoot(ProfileForm);
      const formElement = rendered.container.querySelector("form");
      async function submit(value) {
        await act(async () => {
          rendered.container.querySelector("input").value = value;
          formElement.requestSubmit();
          await flush();
          await flush();
        });
      }

      try {
        await submit("formatted");
        assert.equal(form.formState.status, "invalid");
        assert.deepEqual(form.fieldErrors, { name: ["Name is taken"] });
        assert.deepEqual(form.formErrors, ["Profile is locked"]);

        await submit("custom");
        assert.equal(form.formState.status, "invalid");
        assert.deepEqual(form.fieldErrors, { name: ["Conflict"] });
        assert.equal(form.state, undefined);
      } finally {
        await rendered.cleanup();
        globalThis.FormData = previousFormData;
      }
    },
  },
  {
    name: "actionFailure values and FlowActionError convert both ways and survive serialization",
    run: async () => {
      const failure = actionFailure({ code: "conflict", fieldErrors: { title: ["Already exists"] } });
      assert.equal(isActionFailure(failure), true);
      assert.equal(failure.message, "Already exists");
      assert.deepEqual(JSON.parse(JSON.stringify(failure)), failure);
      assert.equal(actionFailure().message, "Action failed");
      assert.equal(actionFailure({ formErrors: ["Locked"] }).message, "Locked");

      const error = new FlowActionError(failure);
      assert.equal(error.code, "conflict");
      assert.deepEqual(error.fieldErrors, { title: ["Already exists"] });
      assert.deepEqual(error.toFailure(), failure);

      assert.throws(
        () => unwrapActionResult(failure),
        (thrown) => isFlowActionError(thrown) && thrown.code === "conflict",
      );
      assert.deepEqual(unwrapActionResult({ id: "1" }), { id: "1" });

      const wrapped = withActionFailures(async (input) => {
        if (input.fail === "expected") {
          throw new FlowActionError({ formErrors: ["Not allowed"] });
        }
        if (input.fail === "unexpected") {
          throw new Error("db down");
        }
        return { ok: true };
      });
      assert.deepEqual(await wrapped({}), { ok: true });
      const returned = await wrapped({ fail: "expected" });
      assert.equal(isActionFailure(returned), true);
      assert.deepEqual(returned.formErrors, ["Not allowed"]);
      await assert.rejects(() => wrapped({ fail: "unexpected" }), /db down/);
    },
  },
  {
    name: "runFlow turns a returned actionFailure into a FlowActionError, rolls back and does not retry",
    run: async () => {
      const events = createMutationEventStore();
      const store = createResourceStore();
      store.register("todos:list", [{ id: "1", title: "Existing" }]);
      let calls = 0;
      const flow = createFlow({
        name: "createTodo",
        action: createServerActionAdapter(async (input) => {
          calls += 1;
          return actionFailure({ code: "conflict", fieldErrors: { title: [`${input.title} already exists`] } });
        }),
        optimistic: optimistic.insert({ target: "todos:list", item: (input) => ({ id: "temp", title: input.title }) }),
      });

      const result = await runFlow(flow, { title: "Existing" }, { store, events, retries: 2 });

      assert.equal(result.status, "error");
      assert.equal(result.rolledBack, true);
      assert.equal(calls, 1);
      assert.equal(isFlowActionError(result.error), true);
      assert.deepEqual(result.error.fieldErrors, { title: ["Existing already exists"] });
      assert.deepEqual(store.get("todos:list"), [{ id: "1", title: "Existing" }]);
      assert.deepEqual(
        events.getEvents().map((event) => event.type),
        ["flow:start", "flow:optimistic-applied", "flow:rolled-back", "flow:error"],
      );
      assert.equal(serializeMutationEvent(events.getEvents()[3]).error.code, "conflict");
    },
  },
  {
    name: "withFlowContract returns failures without invalidating and converts thrown FlowActionError",
    run: async () => {
      const calls = [];
      const bindings = {
        revalidateTag: (tag) => calls.push(`tag:${tag}`),
        revalidatePath: (path) => calls.push(`path:${path}`),
      };
      const contract = defineFlowContract({ invalidate: [{ kind: "tag", value: "todos.list" }] });

      const action = withFlowContract(
        contract,
        async (input) => {
          if (input.mode === "return") {
            return actionFailure({ formErrors: ["Quota reached"] });
          }
          if (input.mode === "throw") {
            throw new FlowActionError({ code: "conflict", fieldErrors: { title: ["Taken"] } });
          }
          if (input.mode === "crash") {
            throw new Error("db down");
          }
          return { id: "todo-1" };
        },
        bindings,
      );

      const returned = await action({ mode: "return" });
      assert.equal(isActionFailure(returned), true);
      assert.deepEqual(returned.formErrors, ["Quota reached"]);

      const thrown = await action({ mode: "throw" });
      assert.equal(isActionFailure(thrown), true);
      assert.equal(thrown.code, "conflict");
      assert.deepEqual(thrown.fieldErrors, { title: ["Taken"] });

      await assert.rejects(() => action({ mode: "crash" }), /db down/);
      assert.deepEqual(calls, []);

      assert.deepEqual(await action({ mode: "ok" }), { id: "todo-1" });
      assert.deepEqual(calls, ["tag:todos.list"]);
    },
  },
  {
    name: "useFlowForm shows field and form errors returned by the action as actionFailure",
    run: async () => {
      const previousFormData = globalThis.FormData;
      globalThis.FormData = dom.window.FormData;
      let form;
      const flow = createFlow({
        name: "createTodo",
        action: createServerActionAdapter(async (input) => {
          if (input.title === "taken") {
            return actionFailure({ fieldErrors: { title: ["Title already exists"] } });
          }
          return actionFailure({ code: "rate_limited", message: "Too many todos today" });
        }),
      });
      function TodoForm() {
        form = useFlowForm(flow, { parse: (formData) => ({ title: String(formData.get("title") ?? "") }) });
        return React.createElement(
          "form",
          { action: form.action },
          React.createElement("input", { name: "title", defaultValue: form.values.title ?? "" }),
        );
      }
      const rendered = await renderWithRoot(TodoForm);
      async function submit(value) {
        await act(async () => {
          rendered.container.querySelector("input").value = value;
          rendered.container.querySelector("form").requestSubmit();
          await flush();
          await flush();
        });
      }

      try {
        await submit("taken");
        assert.equal(form.formState.status, "invalid");
        assert.deepEqual(form.fieldErrors, { title: ["Title already exists"] });
        assert.deepEqual(form.formErrors, []);
        assert.equal(rendered.container.querySelector("input").value, "taken");

        await submit("anything");
        assert.equal(form.formState.status, "invalid");
        assert.deepEqual(form.fieldErrors, {});
        assert.deepEqual(form.formErrors, ["Too many todos today"]);
        assert.equal(form.formState.error.code, "rate_limited");
      } finally {
        await rendered.cleanup();
        globalThis.FormData = previousFormData;
      }
    },
  },
  {
    name: "Sentry sink skips expected action failures by default but keeps the breadcrumb",
    run: async () => {
      const captured = [];
      const breadcrumbs = [];
      const sentry = {
        addBreadcrumb: (breadcrumb) => breadcrumbs.push(breadcrumb),
        captureException: (error) => captured.push(error),
      };
      const flow = createFlow({
        name: "createTodo",
        action: async () => actionFailure({ code: "conflict", formErrors: ["Taken"] }),
      });

      await runFlow(flow, {}, { events: createMutationEventStore({ sinks: [createSentrySink({ sentry })] }) });
      assert.equal(captured.length, 0);
      assert.equal(breadcrumbs.at(-1).level, "error");
      assert.equal(breadcrumbs.at(-1).data.error, "Taken");

      await runFlow(flow, {}, { events: createMutationEventStore({ sinks: [createSentrySink({ sentry, captureError: true })] }) });
      assert.equal(captured.length, 1);
      assert.equal(captured[0].code, "conflict");
    },
  },
  {
    name: "useFlow: cancel without a run does nothing, and a run whose event store throws is an error the hook shows",
    run: async () => {
      const flow = createFlow({ name: "save", action: async () => "ok" });
      // A hand-written event store that fails: runFlow rejects, and the hook says so.
      const brokenEvents = {
        emit() {
          throw new Error("events unavailable");
        },
        getEvents: () => [],
        subscribe: () => () => {},
        clear() {},
      };
      let hook;
      function Component() {
        hook = useFlow(flow, { events: brokenEvents });
        return React.createElement("output", null, `${hook.stage}|${hook.error?.message ?? ""}`);
      }
      const rendered = await renderWithRoot(Component);
      try {
        hook.cancel();
        hook.cancelAll();
        assert.equal(rendered.container.textContent, "idle|");

        let rejected;
        await act(async () => {
          rejected = await hook.run({}).catch((error) => error);
          await flush();
        });
        assert.equal(rejected.message, "events unavailable");
        assert.equal(rendered.container.textContent, "error|events unavailable");
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useOptimisticFlow: a run that cannot start rejects, and the optimistic item goes away",
    run: async () => {
      const flow = createFlow({
        name: "add",
        action: async () => "ok",
        optimistic: { apply: (todos, input) => [...todos, input] },
      });
      const brokenEvents = {
        emit() {
          throw new Error("events unavailable");
        },
        getEvents: () => [],
        subscribe: () => () => {},
        clear() {},
      };
      let mutation;
      function Component() {
        mutation = useOptimisticFlow(flow, [{ id: "a" }], { events: brokenEvents });
        return React.createElement("output", null, mutation.state.map((todo) => todo.id).join(","));
      }
      const rendered = await renderWithRoot(Component);
      try {
        let rejected;
        await act(async () => {
          rejected = await mutation.run({ id: "b" }).catch((error) => error);
          await flush();
        });
        assert.equal(rejected.message, "events unavailable");
        assert.equal(rendered.container.textContent, "a");
      } finally {
        await rendered.cleanup();
      }
    },
  },
  {
    name: "useFlowForm: needs a parse, and reads the formatted next-safe-action errors",
    run: async () => {
      const previousFormData = globalThis.FormData;
      globalThis.FormData = dom.window.FormData;
      const flow = createFlow({ name: "createTodo", action: async () => ({ id: "1" }) });

      // Without parse, it says what to pass.
      function Broken() {
        useFlowForm(flow);
        return null;
      }
      const originalError = console.error;
      console.error = () => {};
      try {
        await assert.rejects(() => renderWithRoot(Broken), /pass `parse` in the options/);
      } catch (error) {
        // React reports a render error through the root; it may surface as an uncaught error instead.
        assert.match(String(error?.message ?? error), /parse/);
      } finally {
        console.error = originalError;
      }

      let reject;
      const failing = createFlow({
        name: "createTodo",
        action: () =>
          new Promise((_, fail) => {
            reject = fail;
          }),
      });
      let form;
      function TodoForm() {
        form = useFlowForm(failing, { parse: (formData) => ({ title: String(formData.get("title")) }) });
        return React.createElement(
          "form",
          { action: form.action },
          React.createElement("input", { name: "title", defaultValue: "" }),
          React.createElement(
            "output",
            null,
            `${form.formState.status}|${form.fieldErrors.title?.join(";") ?? ""}|${form.formErrors.join(";")}`,
          ),
        );
      }
      const rendered = await renderWithRoot(TodoForm);
      const output = () => rendered.container.querySelector("output").textContent;
      async function submitAndFail(error) {
        await act(async () => {
          rendered.container.querySelector("input").value = "Taken";
          rendered.container.querySelector("form").requestSubmit();
          await flush();
        });
        await act(async () => {
          reject(error);
          await flush();
        });
      }
      try {
        // The formatted shape: { _errors, field: { _errors } }.
        await submitAndFail(
          new NextSafeActionError(
            "Validation failed",
            { validationErrors: { _errors: ["Check the form"], title: { _errors: ["Title already exists"] }, done: {} } },
            "validation",
          ),
        );
        assert.equal(output(), "invalid|Title already exists|Check the form");

        // Validation errors that are not an object: an error, not a field error.
        await submitAndFail(new NextSafeActionError("Validation failed", { validationErrors: "bad" }, "validation"));
        assert.equal(output(), "error||");
      } finally {
        await rendered.cleanup();
        globalThis.FormData = previousFormData;
      }
    },
  },
];

let failed = 0;
for (const testCase of tests) {
  try {
    await testCase.run();
    console.log(`PASS ${testCase.name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${testCase.name}`);
    console.error(error);
  }
}
if (failed > 0) {
  process.exitCode = 1;
  console.error(`\n${failed} test(s) failed.`);
} else {
  console.log(`\nAll ${tests.length} tests passed.`);
}

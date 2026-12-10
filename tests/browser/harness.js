// A page that uses the built mutaflow with the browser's own APIs: IndexedDB
// for the outbox, BroadcastChannel between tabs, Web Locks for `tabs: true`
// and the outbox, the online event, fetch. The tests drive it through
// `window.app`.
import { createFlow, createMutationEventStore, runFlow } from "/mutaflow/index.js";
import { createIndexedDbOutboxStorage, createMutationOutbox } from "/mutaflow/outbox.js";
import { pollingSource, subscribeToInvalidations } from "/mutaflow/realtime.js";
import { createTabSync } from "/mutaflow/tabs.js";

const tab = new URLSearchParams(location.search).get("tab") ?? "tab";

async function apply(input, context) {
  const response = await fetch("/api/apply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: input.key, value: input.value, delayMs: input.delayMs ?? 0, mutationId: context.mutationId }),
    signal: context.signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const flows = {
  save: createFlow({ name: "save", action: apply }),
  pay: createFlow({ name: "pay", concurrency: { mode: "drop", key: (input) => input.key, tabs: true }, action: apply }),
  queued: createFlow({ name: "queued", concurrency: { mode: "queue", key: (input) => input.key, tabs: true }, action: apply }),
};

const events = createMutationEventStore();
const outbox = createMutationOutbox({
  storage: createIndexedDbOutboxStorage({ database: "mutaflow-browser-test" }),
  flows: [flows.save],
  events,
  retryDelayMs: () => 0,
});
createTabSync({ events, channel: "mutaflow-browser-test" });
outbox.start({ intervalMs: 60_000 });

const invalidated = [];
const summary = (result) => ({
  status: result.status,
  queued: Boolean(result.queued),
  data: result.data,
  error: result.error ? { name: result.error.name, reason: result.error.reason, message: result.error.message } : undefined,
});

window.app = {
  tab,
  run: (name, input) => runFlow(flows[name], input, { events, ...(name === "save" ? { outbox } : {}) }).then(summary),
  // Started, not awaited: for runs that are still in flight when the test acts.
  start: (name, input) => {
    window.app.last = runFlow(flows[name], input, { events }).then(summary);
  },
  pending: async () => {
    await outbox.refresh();
    return outbox.getSnapshot().length;
  },
  flush: () => outbox.flush({ force: true }),
  otherTabsRuns: () =>
    events
      .getEvents()
      .filter((event) => event.origin)
      .map((event) => ({ flowId: event.flowId, type: event.type, origin: event.origin })),
  poll: () => {
    subscribeToInvalidations({
      // One URL for every tab: tabs polling the same URL share one poller.
      source: pollingSource("/api/poll", {
        intervalMs: 100,
        maxIntervalMs: 200,
        fetch: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, "x-tab": tab } }),
      }),
      onInvalidate: (_, message) => invalidated.push(message.id),
    });
  },
  invalidated,
};
window.ready = true;

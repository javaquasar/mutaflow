import { acquireLock, defaultLockManager } from "./core/locks.js";
import { reviveMutationError, serializeMutationEvent, type SerializedMutationEvent } from "./core/serialize.js";
import type { LockManagerLike, MutationEvent, MutationEventStore } from "./types.js";

/** The part of `BroadcastChannel` the tab sync uses. */
export type BroadcastChannelLike = {
  postMessage(message: unknown): void;
  close(): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

export type TabSyncOptions = {
  /** The event store of this tab. */
  events: MutationEventStore;
  /** The channel name: tabs with the same name share runs. Default: `"mutaflow"`. */
  channel?: string;
  /** The id of this tab in `event.origin` elsewhere. Default: a random id. */
  tabId?: string;
  /** Creates the channel. Default: `new BroadcastChannel(name)`. */
  createChannel?: (name: string) => BroadcastChannelLike;
  /**
   * Tells when another tab is gone. Each tab holds a Web Lock while it is open,
   * and the browser lets it go however the tab ends: closed, crashed, or
   * discarded in the background, when it had no time to say so. Default:
   * `navigator.locks`; `false`, or without it, a tab that ends without
   * `pagehide` leaves its runs in flight in the other tabs.
   */
  locks?: LockManagerLike | false;
};

export type TabSync = {
  readonly tabId: string;
  /** Stops sharing; the other tabs end this tab's runs in flight as cancelled. */
  close(): void;
};

type Message =
  { type: "hello"; tabId: string } | { type: "event"; tabId: string; event: SerializedMutationEvent } | { type: "bye"; tabId: string };

const TERMINAL = new Set(["flow:success", "flow:error", "flow:cancelled"]);

function randomTabId() {
  return `tab_${Math.random().toString(36).slice(2, 10)}`;
}

function isMessage(value: unknown): value is Message {
  if (!value || typeof value !== "object" || typeof (value as { tabId?: unknown }).tabId !== "string") {
    return false;
  }

  const { type, event } = value as { type?: unknown; event?: unknown };
  if (type === "hello" || type === "bye") {
    return true;
  }

  // Another script, or another version of this one, may post on the channel:
  // an event without the fields a run needs is not ours.
  return (
    type === "event" &&
    Boolean(event) &&
    typeof event === "object" &&
    typeof (event as { type?: unknown }).type === "string" &&
    typeof (event as { flowId?: unknown }).flowId === "string" &&
    typeof (event as { flowName?: unknown }).flowName === "string"
  );
}

/**
 * Shares the mutation events of this tab with the other tabs of the site, and
 * theirs with this one. Their runs show in `useMutationState`, devtools and
 * `getMutationState` as runs with `origin` set: "Paying…" shows in every tab
 * that has the order open, not only in the one where the user clicked.
 *
 * ```ts
 * // lib/client-store.ts ("use client")
 * export const events = createMutationEventStore();
 * if (typeof window !== "undefined") createTabSync({ events });
 * ```
 *
 * Events of other tabs are added to the log without going through the sinks
 * of this tab: the tab that ran the flow reports it to OpenTelemetry or
 * Sentry. Inputs and results are sent to the other tabs of the same origin,
 * as they are kept in this tab's log. A newly opened tab learns the runs in
 * flight in the others, and a closed tab's runs in flight end as cancelled.
 *
 * To also keep tabs from running the same mutation at once, set
 * `concurrency: { mode, key, tabs: true }` on the flow.
 */
export function createTabSync(options: TabSyncOptions): TabSync {
  const { events } = options;
  const tabId = options.tabId ?? randomTabId();
  const channelName = options.channel ?? "mutaflow";
  const channel = (options.createChannel ?? ((name) => new BroadcastChannel(name) as unknown as BroadcastChannelLike))(channelName);
  const locks = options.locks === false ? undefined : (options.locks ?? defaultLockManager());
  const lifeLock = (id: string) => `mutaflow:tab:${channelName}:${id}`;
  // Held while this tab is open. Requested before the first message, so a tab
  // that hears of this one asks for the lock after it.
  const alive = locks ? acquireLock(locks, lifeLock(tabId)).catch(() => null) : undefined;
  const watching = new Map<string, AbortController>();
  const seen = new WeakSet<MutationEvent>();
  // Runs of other tabs that have not ended, so a closed tab's runs can be ended here.
  const remoteRuns = new Map<string, { tabId: string; last: MutationEvent }>();
  let closed = false;

  function post(message: Message) {
    if (!closed) {
      channel.postMessage(message);
    }
  }

  function share(event: MutationEvent) {
    post({ type: "event", tabId, event: serializeMutationEvent(event, { includeInput: true, includeResult: true, includeStack: false }) });
  }

  function ingest(event: MutationEvent) {
    seen.add(event);
    (events.ingest ?? events.emit)(event);
  }

  for (const event of events.getEvents()) {
    seen.add(event);
  }

  // New events of this tab, in order: the log is replaced on every change.
  const unsubscribe = events.subscribe(() => {
    const log = events.getEvents();
    let start = log.length;

    while (start > 0 && !seen.has(log[start - 1]!)) {
      start -= 1;
    }

    for (const event of log.slice(start)) {
      seen.add(event);

      if (!event.origin) {
        share(event);
      }
    }
  });

  function ownRunsInFlight(): MutationEvent[] {
    const byFlow = new Map<string, MutationEvent[]>();

    for (const event of events.getEvents()) {
      if (event.origin) {
        continue;
      }

      const list = byFlow.get(event.flowId) ?? [];
      list.push(event);
      byFlow.set(event.flowId, list);
    }

    return [...byFlow.values()].filter((list) => !TERMINAL.has(list.at(-1)!.type)).flat();
  }

  function endRunsOf(closedTabId: string) {
    for (const [flowId, run] of remoteRuns) {
      if (run.tabId !== closedTabId) {
        continue;
      }

      remoteRuns.delete(flowId);
      const error = new Error("The tab that ran this mutation was closed");
      error.name = "TabClosedError";
      ingest({ ...run.last, type: "flow:cancelled", stage: "cancelled", error, timestamp: Date.now() });
    }
  }

  /** Ends the runs of another tab once the browser lets go of its lock, however it ended. */
  function watch(otherTabId: string) {
    if (!locks || watching.has(otherTabId)) {
      return;
    }

    const controller = new AbortController();
    watching.set(otherTabId, controller);
    acquireLock(locks, lifeLock(otherTabId), { signal: controller.signal })
      .then((lock) => {
        lock?.release();
        watching.delete(otherTabId);

        if (!closed) {
          endRunsOf(otherTabId);
        }
      })
      .catch(() => {
        // Aborted: this tab closed first.
      });
  }

  const onMessage = ({ data }: { data: unknown }) => {
    if (closed || !isMessage(data) || data.tabId === tabId) {
      return;
    }

    if (data.type === "hello") {
      watch(data.tabId);
      for (const event of ownRunsInFlight()) {
        share(event);
      }
      return;
    }

    if (data.type === "bye") {
      endRunsOf(data.tabId);
      return;
    }

    const event: MutationEvent = {
      ...(data.event as MutationEvent),
      origin: data.tabId,
      ...(data.event.error !== undefined ? { error: reviveMutationError(data.event.error) } : {}),
    };

    if (TERMINAL.has(event.type)) {
      remoteRuns.delete(event.flowId);
    } else {
      remoteRuns.set(event.flowId, { tabId: data.tabId, last: event });
      watch(data.tabId);
    }

    ingest(event);
  };

  channel.addEventListener("message", onMessage);
  post({ type: "hello", tabId });

  const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
  const onPageHide = () => sync.close();
  target.addEventListener?.("pagehide", onPageHide);

  const sync: TabSync = {
    tabId,
    close() {
      if (closed) {
        return;
      }

      post({ type: "bye", tabId });
      closed = true;
      unsubscribe();
      channel.removeEventListener("message", onMessage);
      channel.close();
      target.removeEventListener?.("pagehide", onPageHide);
      for (const controller of watching.values()) controller.abort();
      watching.clear();
      void alive?.then((lock) => lock?.release());
    },
  };

  return sync;
}

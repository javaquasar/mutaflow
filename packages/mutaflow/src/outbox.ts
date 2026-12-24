import { isFlowActionError } from "./core/actionFailure.js";
import { acquireLock, defaultLockManager } from "./core/locks.js";
import { getFlowName, runFlow } from "./core/runFlow.js";
import { defaultIdRegistry, idRegistryInternals, type IdRegistry } from "./core/tempIds.js";
import type {
  FlowRunInternalOptions,
  FlowDefinition,
  FlowJournalEntry,
  FlowRunJournal,
  LockManagerLike,
  MutationEventStore,
  ResourceStore,
} from "./types.js";
import { notifyListeners } from "./core/listeners.js";

export type { FlowJournalEntry, FlowRunJournal, LockManagerLike } from "./types.js";

/** A run the outbox keeps until the server answers. */
export type OutboxEntry = FlowJournalEntry & {
  /** How many times the action was called without an answer. */
  attempts: number;
  /** When the outbox may send it again (epoch milliseconds). */
  nextAttemptAt: number;
  /** The message of the last error without an answer, e.g. "Failed to fetch". */
  lastError?: string;
  /**
   * Set while a page runs the entry and waits for the server (epoch
   * milliseconds): until then no other tab sends it, even on a forced flush.
   * Past it, the page is taken to be gone (closed during the request).
   */
  runningUntil?: number;
  /** Whose change it is: what `owner` of the outbox returned when the run started. */
  owner?: string;
  /** The `version` of the outbox that recorded the input. */
  version?: number;
};

/** Where the outbox keeps its entries. Each method may be sync or async. */
export type OutboxStorage = {
  list(): OutboxEntry[] | Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): void | Promise<void>;
  delete(mutationId: string): void | Promise<void>;
};

export type MutationOutboxOptions = {
  /** Where entries are kept: `createIndexedDbOutboxStorage()` in the browser, so they survive a reload. */
  storage: OutboxStorage;
  /**
   * The flows the outbox may send again, found by name. A flow must have a
   * stable `name` (`defineMutation` flows do); entries of other flows wait.
   */
  flows: FlowDefinition<any, any, any, any>[];
  /** Passed to the runs the outbox sends, like `runFlow` options. */
  events?: MutationEventStore;
  /**
   * The store of the optimistic updates. With a store, a queued run keeps its
   * optimistic update on screen until it is sent (see `keepOptimistic`), and
   * after a reload the outbox shows the updates of its entries again.
   */
  store?: ResourceStore;
  /**
   * Whether a run queued for later keeps its optimistic update in `store`
   * until the outbox sends it, instead of rolling it back. The update is
   * removed when the server answers with a failure, or when the entry is
   * discarded or dropped. Runs must use the same `store` as the outbox.
   * Default: `true` when `store` is given.
   */
  keepOptimistic?: boolean;
  /**
   * The name of the outbox, part of its Web Lock: only one tab sends the
   * entries at a time. Default: `"default"`.
   */
  name?: string;
  /** Lock manager for that. Default: `navigator.locks`; without one, every tab may send. */
  locks?: LockManagerLike;
  /**
   * Delay before an entry is sent again after the `attempts`-th failure.
   * Default: 1 s, doubling, up to 5 minutes.
   */
  retryDelayMs?: (attempts: number) => number;
  /**
   * An entry older than this is dropped instead of sent: the server may have
   * forgotten its mutation id. Keep it below the `ttlMs` of `idempotency` on
   * the server. Default: 24 hours, the default `ttlMs`.
   */
  maxAgeMs?: number;
  /** Called for an entry that is dropped because it is older than `maxAgeMs`. */
  onDrop?: (entry: OutboxEntry, reason: "expired") => void;
  /**
   * Who is signed in, e.g. the user id; `undefined` when nobody is. Pass it
   * when people sign in: a change is then sent and shown only while the user
   * who made it is signed in, and waits otherwise. Without it, a change one
   * user queued is sent as whoever is signed in when the connection is back.
   *
   * Called at each read and flush, so return the current value, from
   * something all tabs share (a cookie, `localStorage`). Call `refresh()`
   * after a sign-in or sign-out without a page load.
   */
  owner?: () => string | null | undefined;
  /**
   * The version of the inputs, a whole number: raise it when an input schema
   * changes so that a queued input may no longer be valid, and pass
   * `upgrade`. An entry of a newer version (a tab that still runs the old
   * code) waits for a page that knows it.
   */
  version?: number;
  /**
   * Returns the input of an entry recorded with a lower `version` (or none)
   * in today's shape. It may be called more than once for an entry, so it
   * must not have side effects. When it throws, the entry is not sent, and is
   * dropped once it is older than `maxAgeMs`.
   */
  upgrade?: (entry: OutboxEntry) => unknown;
  /**
   * Called for an entry the outbox sent that ended without being saved: the
   * server refused it (invalid input, a conflict), or `concurrency` skipped
   * it. The entry is gone; `entry.input` has what the user entered.
   */
  onFailure?: (entry: OutboxEntry, error: unknown) => void;
  /** The registry of temporary ids. Default: the shared one `createTempId` uses. */
  ids?: IdRegistry;
  /** Clock, for tests. */
  now?: () => number;
};

export type OutboxFlushResult = {
  /** Entries the server answered (success or a failure such as a conflict). */
  settled: number;
  /** Entries that failed again without an answer and stay queued. */
  deferred: number;
  /** Entries not sent yet: waiting for their undo window, their next attempt or their `version`, or running in this tab. */
  waiting: number;
  /** Entries whose flow is not in `flows`. */
  unknown: number;
  /** Entries dropped as too old. */
  dropped: number;
  /** Entries of another user (see `owner`): not sent. */
  otherOwners: number;
  /** True when another tab holds the outbox lock and sends the entries. */
  skipped: boolean;
};

/**
 * Something that says when to flush: it calls `flush` (e.g. when the network
 * comes back), which sends entries without waiting for their next attempt,
 * and returns a function that stops. `netInfoTrigger` and
 * `appStateTrigger` in `mutaflow/react-native` are two.
 */
export type OutboxTrigger = (flush: () => void) => () => void;

export type OutboxStartOptions = {
  /** How often to flush anyway. Default: 30 s. */
  intervalMs?: number;
  /** More moments to flush, besides the browser's `online` event: on React Native, `netInfoTrigger(NetInfo)`. */
  triggers?: OutboxTrigger[];
};

export type MutationOutbox = FlowRunJournal & {
  /** The entries, oldest first, as last read from storage. Stable between changes (for `useSyncExternalStore`). */
  getSnapshot(): readonly OutboxEntry[];
  /** Reads the entries from storage again, e.g. after another tab changed them. */
  refresh(): Promise<readonly OutboxEntry[]>;
  subscribe(listener: () => void): () => void;
  /**
   * Sends every entry that is due: once per entry, with its own mutation id,
   * and without the undo window (it already passed). Runs in one tab at a time.
   * With `force`, entries waiting for their next attempt are sent now too, e.g.
   * from a "Retry now" button; entries in their undo window still wait.
   */
  flush(options?: { force?: boolean }): Promise<OutboxFlushResult>;
  /**
   * Flushes now, every `intervalMs` (default 30 s), and when the browser
   * comes back online or a trigger fires: then without waiting for the
   * entries' next attempt. Returns a function that stops it.
   */
  start(options?: OutboxStartOptions): () => void;
  /** Forgets an entry without sending it. */
  discard(mutationId: string): Promise<void>;
};

/** How long a page running an entry keeps the other tabs from sending it. */
const RUNNING_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function defaultRetryDelay(attempts: number) {
  return Math.min(1000 * 2 ** Math.max(0, attempts - 1), 5 * 60 * 1000);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === "string" ? error : "Unknown error";
}

function byCreatedAt(a: OutboxEntry, b: OutboxEntry) {
  return a.createdAt - b.createdAt;
}

/**
 * Keeps mutations until the server answers them, across reloads and lost
 * connections. Pass it to `runFlow(..., { outbox })` or `useFlow(flow, { outbox })`.
 *
 * A run is recorded before its action is called. When the action fails
 * without an answer (offline, a timeout), the run ends with `queued: true` and
 * the outbox sends it again later: after a reload too, and from one tab at a
 * time. It sends it with the same mutation id, so with `idempotency` on the
 * server the mutation happens once, however many times it is sent.
 *
 * ```ts
 * // lib/outbox.ts ("use client")
 * export const outbox = createMutationOutbox({
 *   storage: createIndexedDbOutboxStorage(),
 *   flows: [createTodoFlow, deleteTodoFlow],
 *   events,
 * });
 * outbox.start();
 * ```
 *
 * With an undo window, the entry is recorded when the window opens: a
 * change the user did not take back is sent even if the page was closed
 * within the window.
 */
export function createMutationOutbox(options: MutationOutboxOptions): MutationOutbox {
  const { storage, events, store } = options;
  const now = options.now ?? Date.now;
  const retryDelayMs = options.retryDelayMs ?? defaultRetryDelay;
  const maxAgeMs = options.maxAgeMs ?? DAY_MS;
  const locks = options.locks ?? defaultLockManager();
  const lockName = `mutaflow:outbox:${options.name ?? "default"}`;
  const flows = new Map(options.flows.map((flow) => [getFlowName(flow), flow]));
  const listeners = new Set<() => void>();
  // Runs of this page between `begin` and `finish` / `defer`: never sent twice from here.
  const inFlight = new Set<string>();

  const ids = options.ids ? idRegistryInternals(options.ids) : defaultIdRegistry;
  const keepOptimistic = Boolean(store?.addLayer && store.removeLayer) && options.keepOptimistic !== false;
  // Optimistic updates of queued entries this outbox keeps in `store`, by mutation id.
  const kept = new Map<string, { flowId: string; target: string }>();
  // `upgrade` threw for these: reported once.
  const notUpgraded = new Set<string>();
  let restored = false;
  let restoredFor: string | undefined;
  let snapshot: readonly OutboxEntry[] = [];
  let flushing: Promise<OutboxFlushResult> | undefined;

  // A temporary id got its real id: entries that use it keep the real id, so
  // they are sent with it even after a reload, when the registry is empty.
  ids.subscribe(() => {
    void (async () => {
      let changed = false;

      for (const entry of await storage.list()) {
        const input = ids.rewriteKnown(entry.input);

        if (input !== entry.input) {
          await storage.put({ ...entry, input });
          changed = true;
        }
      }

      if (changed) {
        await refresh();
      }
    })().catch((error: unknown) => {
      console.error("[mutaflow] outbox could not store a real id", error);
    });
  });

  function currentOwner() {
    return options.owner?.() ?? undefined;
  }

  /** The entries the user who is signed in may see and send, oldest first. */
  async function readOwn() {
    const all = await storage.list();
    // Read after the entries: the user may change while storage answers.
    const owner = currentOwner();
    const own = options.owner ? all.filter((entry) => entry.owner === owner) : all;
    return { owner, entries: own.map(upgraded).sort(byCreatedAt), others: all.length - own.length };
  }

  /** The entry with its input in today's shape. Storage keeps the old one until it is sent. */
  function upgraded(entry: OutboxEntry): OutboxEntry {
    const { version, upgrade } = options;

    if (version === undefined || !upgrade || (entry.version ?? -Infinity) >= version) {
      return entry;
    }

    try {
      return { ...entry, input: upgrade(entry), version };
    } catch (error) {
      if (!notUpgraded.has(entry.mutationId)) {
        notUpgraded.add(entry.mutationId);
        console.error(`[mutaflow] outbox could not upgrade a queued ${entry.flowName}`, error);
      }
      return entry;
    }
  }

  /** Whether the flows of this page understand the input. */
  function isReadable(entry: OutboxEntry) {
    const { version, upgrade } = options;
    // Without `upgrade`, an older input is sent as it is.
    return version === undefined || entry.version === version || (!upgrade && (entry.version ?? -Infinity) < version);
  }

  function notify() {
    notifyListeners(listeners, [], "outbox");
  }

  /** Where a flow shows its optimistic update as a store layer, if it does. */
  function layerTarget(flowName: string): string | undefined {
    const optimistic = flows.get(flowName)?.config.optimistic;
    // A custom `rollback` makes `runFlow` write the store directly, without layers.
    return optimistic?.apply && optimistic.target && !optimistic.rollback ? optimistic.target : undefined;
  }

  function dropLayer(mutationId: string) {
    const layer = kept.get(mutationId);

    if (layer) {
      kept.delete(mutationId);
      store?.removeLayer?.(layer.target, layer.flowId);
    }
  }

  /**
   * After a reload, shows the optimistic updates of the queued entries again;
   * removes the updates of entries that are gone (sent by another tab, or
   * deleted from storage).
   */
  function syncLayers(entries: readonly OutboxEntry[], owner: string | undefined) {
    if (!keepOptimistic || !store) {
      return;
    }

    const present = new Set(entries.map((entry) => entry.mutationId));

    // Another user signed in: their queued changes were not shown yet.
    if (!restored || restoredFor !== owner) {
      restored = true;
      restoredFor = owner;

      for (const entry of entries) {
        const target = layerTarget(entry.flowName);
        const apply = flows.get(entry.flowName)?.config.optimistic?.apply;

        if (!target || !apply || !isReadable(entry) || kept.has(entry.mutationId) || inFlight.has(entry.mutationId)) {
          continue;
        }

        try {
          store.addLayer!(target, entry.flowId, (current) => apply(current, entry.input));
          kept.set(entry.mutationId, { flowId: entry.flowId, target });
        } catch (error) {
          console.error(`[mutaflow] outbox could not show the queued change of ${entry.flowName} again`, error);
        }
      }
    }

    for (const mutationId of [...kept.keys()]) {
      if (!present.has(mutationId) && !inFlight.has(mutationId)) {
        dropLayer(mutationId);
      }
    }
  }

  async function refresh() {
    const { owner, entries } = await readOwn();
    snapshot = Object.freeze(entries);
    syncLayers(snapshot, owner);
    notify();
    return snapshot;
  }

  async function find(mutationId: string) {
    return (await storage.list()).find((entry) => entry.mutationId === mutationId);
  }

  function reportFailure(entry: OutboxEntry, error: unknown) {
    try {
      options.onFailure?.(entry, error);
    } catch (thrown) {
      console.error("[mutaflow] outbox onFailure threw", thrown);
    }
  }

  async function flushOnce(force: boolean): Promise<OutboxFlushResult> {
    const result: OutboxFlushResult = { settled: 0, deferred: 0, waiting: 0, unknown: 0, dropped: 0, otherOwners: 0, skipped: false };
    const lock = locks ? await acquireLock(locks, lockName, { ifAvailable: true }) : undefined;

    if (lock === null) {
      return { ...result, skipped: true };
    }

    try {
      const { entries, others } = await readOwn();
      result.otherOwners = others;
      const runs: Promise<void>[] = [];

      // Temporary ids created by queued entries (after a reload the registry
      // does not know them): the entries that use them wait for those first.
      for (const entry of entries) {
        if (entry.tempId && ids.status(entry.tempId) === undefined) {
          ids.queue(entry.tempId);
        }
      }

      for (const entry of entries) {
        if (now() - entry.createdAt > maxAgeMs) {
          await storage.delete(entry.mutationId);
          dropLayer(entry.mutationId);
          options.onDrop?.(entry, "expired");
          result.dropped += 1;
          continue;
        }

        const flow = flows.get(entry.flowName);

        if (!flow) {
          result.unknown += 1;
          continue;
        }

        if (
          !isReadable(entry) ||
          inFlight.has(entry.mutationId) ||
          // Running in another tab right now: sending it too would call the action twice.
          (entry.runningUntil !== undefined && entry.runningUntil > now()) ||
          entry.notBefore > now() ||
          (!force && entry.nextAttemptAt > now())
        ) {
          result.waiting += 1;
          continue;
        }

        // Concurrency still applies: runs of one key keep their order.
        // Sent without the undo window: the user already had it.
        const runOptions: FlowRunInternalOptions = {
          mutationId: entry.mutationId,
          flowId: entry.flowId,
          events,
          store,
          outbox: journal,
          ids,
          undoDelayMs: 0,
          resent: true,
          meta: { outbox: true },
        };
        runs.push(
          runFlow(flow, entry.input, runOptions).then(async (run) => {
            if (run.queued) {
              result.deferred += 1;
            } else if (run.status === "error" && (await find(entry.mutationId))) {
              // Ended before it was sent, e.g. `optimistic.apply` threw on an old input: it stays.
              result.waiting += 1;
            } else {
              result.settled += 1;

              // `invalid_output`: saved, only its result could not be sent.
              if (run.status === "error" && !(isFlowActionError(run.error) && run.error.code === "invalid_output")) {
                reportFailure(entry, run.error);
              }
            }
          }),
        );
      }

      await Promise.all(runs);
      return result;
    } finally {
      lock?.release();
      await refresh();
    }
  }

  const journal: MutationOutbox = {
    async begin(entry) {
      inFlight.add(entry.mutationId);
      // Before anything else: the user who started the run.
      const startedBy = currentOwner();
      const existing = await find(entry.mutationId);
      // Times are kept on the outbox's clock: the undo window counts from now.
      const notBefore = now() + Math.max(0, entry.notBefore - Date.now());
      const owner = existing ? existing.owner : startedBy;

      await storage.put({
        ...entry,
        // A run sent again keeps its place in line and its count.
        createdAt: existing?.createdAt ?? now(),
        notBefore,
        attempts: existing?.attempts ?? 0,
        nextAttemptAt: notBefore,
        runningUntil: notBefore + RUNNING_MS,
        ...(existing?.lastError ? { lastError: existing.lastError } : {}),
        ...(owner !== undefined ? { owner } : {}),
        ...(options.version !== undefined ? { version: options.version } : {}),
      });
      await refresh();
    },

    async finish(mutationId) {
      inFlight.delete(mutationId);
      // The run settled its optimistic update itself: committed, or rolled back.
      kept.delete(mutationId);
      await storage.delete(mutationId);
      await refresh();
    },

    async defer(mutationId, error) {
      inFlight.delete(mutationId);
      const entry = await find(mutationId);

      if (entry) {
        const attempts = entry.attempts + 1;
        const { runningUntil: _running, ...waiting } = entry;
        // A rate limit says when to come back.
        const delayMs = Math.max(retryDelayMs(attempts), (isFlowActionError(error) && error.retryAfterMs) || 0);
        await storage.put({ ...waiting, attempts, nextAttemptAt: now() + delayMs, lastError: errorMessage(error) });
        const target = keepOptimistic ? layerTarget(entry.flowName) : undefined;

        if (target) {
          kept.set(mutationId, { flowId: entry.flowId, target });
        }
      }

      await refresh();
    },

    getSnapshot() {
      return snapshot;
    },

    refresh,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    flush(flushOptions = {}) {
      // One flush at a time per page: a call during a flush waits for it, and
      // a forced one runs after it.
      if (flushing && !flushOptions.force) {
        return flushing;
      }

      const current: Promise<OutboxFlushResult> = (flushing ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => flushOnce(flushOptions.force === true))
        .finally(() => {
          if (flushing === current) {
            flushing = undefined;
          }
        });
      flushing = current;
      return current;
    },

    start(startOptions = {}) {
      const intervalMs = startOptions.intervalMs ?? 30_000;
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      const flushQuietly = () => {
        journal.flush().catch((error: unknown) => {
          console.error("[mutaflow] outbox flush failed", error);
        });
      };

      // The network is back: entries waiting out their backoff go now too.
      const flushNow = () => {
        journal.flush({ force: true }).catch((error: unknown) => {
          console.error("[mutaflow] outbox flush failed", error);
        });
      };

      flushQuietly();
      target.addEventListener?.("online", flushNow);
      const timer = setInterval(flushQuietly, intervalMs);
      const stops = (startOptions.triggers ?? []).map((trigger) => trigger(flushNow));

      return () => {
        target.removeEventListener?.("online", flushNow);
        clearInterval(timer);
        for (const stop of stops) stop();
      };
    },

    keepsOptimistic(runStore) {
      return keepOptimistic && runStore === store;
    },

    async discard(mutationId) {
      await storage.delete(mutationId);
      dropLayer(mutationId);
      await refresh();
    },
  };

  void refresh().catch(() => {
    // Storage that cannot be read yet: the snapshot stays empty until a flush.
  });

  return journal;
}

/** Entries in memory: for tests and for pages that only need to survive a lost connection. */
export function createMemoryOutboxStorage(): OutboxStorage & { size(): number } {
  const entries = new Map<string, OutboxEntry>();

  return {
    list: () => [...entries.values()].map((entry) => ({ ...entry })),
    put: (entry) => {
      entries.set(entry.mutationId, { ...entry });
    },
    delete: (mutationId) => {
      entries.delete(mutationId);
    },
    size: () => entries.size,
  };
}

type IndexedDbFactoryLike = {
  open(name: string, version?: number): IDBOpenDBRequest;
};

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Entries in IndexedDB: they survive reloads and are shared by the tabs of
 * the site. Inputs are stored by structured clone, so `Date`, `Map` and the
 * like keep their types.
 */
export function createIndexedDbOutboxStorage(
  options: {
    /** Default: `"mutaflow"`. */
    database?: string;
    /** Default: `"outbox"`. */
    objectStore?: string;
    /** Default: `globalThis.indexedDB`. */
    indexedDB?: IndexedDbFactoryLike;
  } = {},
): OutboxStorage {
  const databaseName = options.database ?? "mutaflow";
  const storeName = options.objectStore ?? "outbox";
  let database: Promise<IDBDatabase> | undefined;

  function open(): Promise<IDBDatabase> {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const factory = options.indexedDB ?? (globalThis as { indexedDB?: IndexedDbFactoryLike }).indexedDB;

      if (!factory) {
        reject(new Error("createIndexedDbOutboxStorage: IndexedDB is not available here."));
        return;
      }

      const request = factory.open(databaseName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(storeName)) {
          request.result.createObjectStore(storeName, { keyPath: "mutationId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      database = undefined;
      throw error;
    });

    return database;
  }

  async function transaction<T>(mode: IDBTransactionMode, run: (objectStore: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open();
    const tx = db.transaction(storeName, mode);
    const result = requestResult(run(tx.objectStore(storeName)));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
    return result;
  }

  return {
    list: () => transaction("readonly", (objectStore) => objectStore.getAll() as IDBRequest<OutboxEntry[]>),
    put: async (entry) => {
      await transaction("readwrite", (objectStore) => objectStore.put(entry));
    },
    delete: async (mutationId) => {
      await transaction("readwrite", (objectStore) => objectStore.delete(mutationId));
    },
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/**
 * Entries in `localStorage` under one key, as JSON: inputs must be plain
 * JSON data. Use it where IndexedDB is not available.
 */
export function createLocalStorageOutboxStorage(
  options: {
    /** Default: `"mutaflow:outbox"`. */
    key?: string;
    /** Default: `globalThis.localStorage`. */
    storage?: StorageLike;
  } = {},
): OutboxStorage {
  const key = options.key ?? "mutaflow:outbox";

  function target(): StorageLike {
    const storage = options.storage ?? (globalThis as { localStorage?: StorageLike }).localStorage;

    if (!storage) {
      throw new Error("createLocalStorageOutboxStorage: localStorage is not available here.");
    }

    return storage;
  }

  function read(): OutboxEntry[] {
    const text = target().getItem(key);

    if (!text) {
      return [];
    }

    try {
      const value: unknown = JSON.parse(text);
      return Array.isArray(value) ? (value as OutboxEntry[]) : [];
    } catch {
      return [];
    }
  }

  function write(entries: OutboxEntry[]) {
    target().setItem(key, JSON.stringify(entries));
  }

  return {
    list: read,
    put(entry) {
      write([...read().filter((existing) => existing.mutationId !== entry.mutationId), entry]);
    },
    delete(mutationId) {
      write(read().filter((existing) => existing.mutationId !== mutationId));
    },
  };
}

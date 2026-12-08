import type { InvalidateEntry, MutationEventStore } from "./types.js";

/**
 * Realtime invalidations: when a mutation succeeds on the server, the tags
 * and paths it invalidated are sent to the other users' browsers over
 * Server-Sent Events, so their pages refresh too. The browser that made the
 * mutation knows it by its mutation id and does not refresh twice.
 */

/** One invalidation as it is broadcast. */
export type InvalidationMessage = {
  /** Unique per message; the SSE event id, for replay after a reconnect. */
  id: string;
  /** The mutation or action name. */
  action: string;
  invalidations: InvalidateEntry[];
  /** The mutation id of the call, so the browser that made it can skip it. */
  mutationId?: string;
  at: number;
};

/** Carries messages between server instances, e.g. Redis pub/sub. */
export type InvalidationTransport = {
  publish(message: InvalidationMessage): void | Promise<void>;
  /** Delivers every message, from this instance too. Returns a function that stops. */
  subscribe(listener: (message: InvalidationMessage) => void): () => void;
};

export type InvalidationHubOptions = {
  /** Between server instances. Default: within this process. */
  transport?: InvalidationTransport;
  /** How many recent messages are kept to replay after a reconnect. Default: 100. */
  replay?: number;
};

export type SseOptions = {
  /**
   * Whether this client may see a message, e.g. only tags of the teams of the
   * signed-in user. Messages it may not see are left out.
   */
  filter?: (message: InvalidationMessage) => boolean;
  /** A comment line this often keeps proxies from closing the stream. Default: 15 s. */
  heartbeatMs?: number;
};

export type InvalidationHub = {
  /** Broadcasts an invalidation: pass it as `broadcast` to `createMutationAction`. */
  publish(message: Omit<InvalidationMessage, "id" | "at"> & { id?: string; at?: number }): Promise<void>;
  /** Called for every message, from any instance. */
  subscribe(listener: (message: InvalidationMessage) => void): () => void;
  /**
   * A `text/event-stream` response with the messages, for a route handler:
   * `export const GET = (request: Request) => hub.sseResponse(request)`.
   * A client that reconnects with `Last-Event-ID` gets the messages it
   * missed, or a `reset` event when they are no longer kept.
   */
  sseResponse(request: Request, options?: SseOptions): Response;
  /** Stops listening to the transport. */
  close(): void;
};

function randomId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Within one process: messages reach the listeners of this process only. */
export function createLocalInvalidationTransport(): InvalidationTransport {
  const listeners = new Set<(message: InvalidationMessage) => void>();

  return {
    publish(message) {
      for (const listener of [...listeners]) {
        listener(message);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The server side: broadcasts the invalidations of mutations, and streams them
 * to browsers.
 *
 * ```ts
 * // lib/realtime.ts (server)
 * export const hub = createInvalidationHub({ transport: createRedisInvalidationTransport(redis, redisSubscriber) });
 *
 * // app/actions.ts
 * export const renameTodoAction = createMutationAction(renameTodo, handler, cache, { broadcast: hub.publish });
 *
 * // app/api/invalidations/route.ts
 * export const GET = (request: Request) => hub.sseResponse(request);
 * ```
 */
export function createInvalidationHub(options: InvalidationHubOptions = {}): InvalidationHub {
  const transport = options.transport ?? createLocalInvalidationTransport();
  const keep = options.replay ?? 100;
  const recent: InvalidationMessage[] = [];
  const listeners = new Set<(message: InvalidationMessage) => void>();

  const stop = transport.subscribe((message) => {
    recent.push(message);
    if (recent.length > keep) {
      recent.splice(0, recent.length - keep);
    }

    for (const listener of [...listeners]) {
      listener(message);
    }
  });

  const hub: InvalidationHub = {
    async publish(message) {
      if (message.invalidations.length === 0) {
        return;
      }

      await transport.publish({ ...message, id: message.id ?? randomId(), at: message.at ?? Date.now() });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    sseResponse(request, sseOptions = {}) {
      const encoder = new TextEncoder();
      const heartbeatMs = sseOptions.heartbeatMs ?? 15_000;
      const allowed = (message: InvalidationMessage) => !sseOptions.filter || sseOptions.filter(message);
      let cleanup = () => {};

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (text: string) => {
            try {
              controller.enqueue(encoder.encode(text));
            } catch {
              cleanup();
            }
          };
          const sendMessage = (message: InvalidationMessage) => {
            if (allowed(message)) {
              send(`id: ${message.id}\nevent: invalidate\ndata: ${JSON.stringify(message)}\n\n`);
            }
          };

          send("retry: 3000\n\n");

          // Messages missed while reconnecting, or a reset when they are gone.
          const lastId = request.headers.get("last-event-id");
          if (lastId) {
            const index = recent.findIndex((message) => message.id === lastId);
            if (index === -1) {
              send("event: reset\ndata: {}\n\n");
            } else {
              recent.slice(index + 1).forEach(sendMessage);
            }
          }

          const unsubscribe = hub.subscribe(sendMessage);
          const heartbeat = setInterval(() => send(": ping\n\n"), heartbeatMs);
          const onAbort = () => {
            cleanup();
            try {
              controller.close();
            } catch {
              // Already closed.
            }
          };

          cleanup = () => {
            unsubscribe();
            clearInterval(heartbeat);
            request.signal.removeEventListener("abort", onAbort);
          };

          request.signal.addEventListener("abort", onAbort, { once: true });
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        },
      });
    },

    close() {
      stop();
      listeners.clear();
    },
  };

  return hub;
}

/** The part of `EventSource` the client uses. */
export type EventSourceLike = {
  addEventListener(type: string, listener: (event: { data: string; lastEventId?: string }) => void): void;
  close(): void;
};

export type InvalidationSubscriptionOptions = {
  /** The URL of the stream (`hub.sseResponse`). */
  url: string;
  /** Called with the invalidations of other users' mutations: refresh what shows them. */
  onInvalidate: (invalidations: InvalidateEntry[], message: InvalidationMessage) => void;
  /** Called when messages were missed for good (a long disconnect): refresh everything. */
  onReset?: () => void;
  /** This browser's event store: messages of its own runs are skipped. */
  events?: MutationEventStore;
  /** Default: `new EventSource(url, { withCredentials: true })`. */
  createEventSource?: (url: string) => EventSourceLike;
};

/**
 * The browser side: listens to the stream and calls `onInvalidate` for the
 * mutations of other users, e.g. with `router.refresh()`:
 *
 * ```ts
 * useEffect(() => subscribeToInvalidations({ url: "/api/invalidations", events, onInvalidate: () => router.refresh() }), [router]);
 * ```
 *
 * Returns a function that closes the stream.
 */
export function subscribeToInvalidations(options: InvalidationSubscriptionOptions): () => void {
  const source = (options.createEventSource ?? ((url) => new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike))(options.url);
  const ownMutationIds = new Set<string>();

  // This browser's mutations: their invalidations are applied already.
  const isOwn = (mutationId: string | undefined) => {
    if (!mutationId || !options.events) {
      return false;
    }

    if (ownMutationIds.has(mutationId)) {
      return true;
    }

    const own = options.events.getEvents().some((event) => event.mutationId === mutationId && !event.origin);
    if (own) {
      ownMutationIds.add(mutationId);
    }
    return own;
  };

  source.addEventListener("invalidate", (event) => {
    let message: InvalidationMessage;

    try {
      message = JSON.parse(event.data) as InvalidationMessage;
    } catch {
      return;
    }

    if (!Array.isArray(message.invalidations) || isOwn(message.mutationId)) {
      return;
    }

    options.onInvalidate(message.invalidations, message);
  });

  source.addEventListener("reset", () => options.onReset?.());

  return () => source.close();
}

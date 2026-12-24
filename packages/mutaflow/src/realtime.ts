import { defaultLockManager } from "./core/locks.js";
import type { InvalidateEntry, LockManagerLike, MutationEventStore } from "./types.js";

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
  /**
   * Delivers every message, from this instance too. Calls `onGap` when
   * messages may have been lost, e.g. while a connection was down. Returns a
   * function that stops.
   */
  subscribe(listener: (message: InvalidationMessage) => void, onGap?: () => void): () => void;
};

export type InvalidationHubOptions = {
  /** Between server instances. Default: within this process. */
  transport?: InvalidationTransport;
  /** How many recent messages are kept to replay after a reconnect. Default: 100. */
  replay?: number;
  /**
   * Where published messages are also written, for clients that poll
   * (`hub.pollResponse`, `pollingSource`): on serverless platforms, where a
   * stream cannot stay open and instances do not share memory.
   */
  log?: InvalidationLog;
};

/** A page of the log: the messages after a cursor, and the cursor to ask from next. */
export type InvalidationLogPage = {
  messages: InvalidationMessage[];
  /** Pass it as `after` next time. */
  cursor: string;
  /** True when messages after `after` are gone (pruned): refresh everything. */
  reset: boolean;
};

/**
 * Published messages in order, for polling: `createMemoryInvalidationLog`
 * in one process, `createPostgresInvalidationLog` (mutaflow/postgres) across
 * serverless instances.
 */
export type InvalidationLog = {
  append(message: InvalidationMessage): void | Promise<void>;
  /** The messages after `after`; without it, none, and the cursor of the newest. */
  read(after: string | undefined, limit: number): InvalidationLogPage | Promise<InvalidationLogPage>;
};

export type PollOptions = {
  /** Whether this client may see a message; others are left out (the cursor still moves past them). */
  filter?: (message: InvalidationMessage) => boolean;
  /** The most messages per answer. Default: 100. */
  limit?: number;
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
  /**
   * Called for every message, from any instance; `onReset` when the
   * transport may have lost messages: refresh everything.
   */
  subscribe(listener: (message: InvalidationMessage) => void, onReset?: () => void): () => void;
  /**
   * Where the messages are now. Read it on the server before the data of a
   * page, and pass it to `subscribeToInvalidations` as `since`: the browser
   * then also gets what changed between the render and its connection.
   */
  position(): Promise<string>;
  /**
   * A `text/event-stream` response with the messages, for a route handler:
   * `export const GET = (request: Request) => hub.sseResponse(request)`.
   * A client that reconnects with `Last-Event-ID` gets the messages it
   * missed, or a `reset` event when they are no longer kept.
   */
  sseResponse(request: Request, options?: SseOptions): Response;
  /**
   * Streams the messages over a WebSocket the runtime has accepted (Bun,
   * Deno, Cloudflare, `ws`): one JSON text frame per message,
   * `{ "type": "invalidate", "message": ... }`, and `{ "type": "reset" }` when
   * messages were lost. Returns a function that stops.
   *
   * Pass the URL of the request as `url`, and a page that connects with a
   * `since` position also gets what changed since it was rendered:
   * `hub.webSocket(socket, { url: request.url })`.
   */
  webSocket(socket: WebSocketLike, options?: HubWebSocketOptions): () => void;
  /**
   * A JSON response with the messages after `?after=<cursor>`, from `log`:
   * `{ messages, cursor, reset }`. For `pollingSource` in the browser:
   * `export const GET = (request: Request) => hub.pollResponse(request)`.
   */
  pollResponse(request: Request, options?: PollOptions): Promise<Response>;
  /** Stops listening to the transport. */
  close(): void;
};

export type HubWebSocketOptions = {
  /** Whether this client may see a message; others are left out. */
  filter?: (message: InvalidationMessage) => boolean;
  /** The URL the socket was opened with, absolute or a path (`request.url`): `webSocketSource` puts `since` in it. */
  url?: string;
};

/** The part of a server-side WebSocket the hub uses. */
export type WebSocketLike = {
  send(data: string): void;
  addEventListener(type: "close", listener: () => void): void;
};

function randomId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * What `hub.position()` returns, as text: the id of the last message of the
 * stream, and the cursor of the log if there is one. Unknown text gives a
 * position nothing is found at, which is a reset.
 */
function parsePosition(text: string | null): { stream: string; log: string } | undefined {
  if (!text) return undefined;
  try {
    const [stream, log] = JSON.parse(text) as unknown[];
    return { stream: String(stream), log: String(log) };
  } catch {
    return { stream: "unknown", log: "unknown" };
  }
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
 * Keeps the last `keep` messages (default 1000) in this process, for polling
 * on one server. Cursors are message ids.
 */
export function createMemoryInvalidationLog(keep = 1000): InvalidationLog {
  const messages: InvalidationMessage[] = [];
  let dropped = false;

  return {
    append(message) {
      messages.push(message);
      if (messages.length > keep) {
        messages.splice(0, messages.length - keep);
        dropped = true;
      }
    },
    read(after, limit) {
      // An empty log answers "start": before the first message it will keep.
      const newest = messages.at(-1)?.id ?? START;
      if (!after) {
        return { messages: [], cursor: newest, reset: false };
      }
      if (after === START) {
        const page = messages.slice(0, limit);
        return { messages: page, cursor: page.at(-1)?.id ?? START, reset: dropped };
      }

      const index = messages.findIndex((message) => message.id === after);
      if (index === -1) {
        // An unknown cursor: either nothing was published yet here, or it was dropped.
        return { messages: [], cursor: newest, reset: dropped || messages.length > 0 };
      }

      const page = messages.slice(index + 1, index + 1 + limit);
      return { messages: page, cursor: page.at(-1)?.id ?? after, reset: false };
    },
  };
}

/** The cursor of an empty memory log. */
const START = "start";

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
  // The position just before recent[0]: a client that reconnects from here
  // missed exactly what recent holds. A new marker after a gap, so a client
  // from before the gap gets a reset.
  let beforeFirst = `start-${randomId()}`;
  const streamPosition = () => recent.at(-1)?.id ?? beforeFirst;
  /** The messages after a position; undefined when they are no longer kept. */
  const messagesAfter = (id: string): InvalidationMessage[] | undefined => {
    if (id === beforeFirst) return [...recent];
    const index = recent.findIndex((message) => message.id === id);
    return index === -1 ? undefined : recent.slice(index + 1);
  };
  const listeners = new Set<(message: InvalidationMessage) => void>();
  const resetListeners = new Set<() => void>();

  const stop = transport.subscribe(
    (message) => {
      recent.push(message);
      if (recent.length > keep) {
        const dropped = recent.splice(0, recent.length - keep);
        beforeFirst = dropped[dropped.length - 1]!.id;
      }

      for (const listener of [...listeners]) {
        listener(message);
      }
    },
    () => {
      // Messages were lost: the replay buffer has a hole, and clients must refresh.
      recent.length = 0;
      beforeFirst = `start-${randomId()}`;
      for (const listener of [...resetListeners]) {
        listener();
      }
    },
  );

  const hub: InvalidationHub = {
    async publish(message) {
      if (message.invalidations.length === 0) {
        return;
      }

      const full = { ...message, id: message.id ?? randomId(), at: message.at ?? Date.now() };
      await options.log?.append(full);
      await transport.publish(full);
    },

    subscribe(listener, onReset) {
      listeners.add(listener);
      if (onReset) resetListeners.add(onReset);
      return () => {
        listeners.delete(listener);
        if (onReset) resetListeners.delete(onReset);
      };
    },

    async position() {
      const stream = streamPosition();
      return JSON.stringify(options.log ? [stream, (await options.log.read(undefined, 1)).cursor] : [stream]);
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
          // The first connection of a page has no Last-Event-ID, but may say
          // where the messages were when the page was rendered.
          const lastId = request.headers.get("last-event-id") || parsePosition(new URL(request.url).searchParams.get("since"))?.stream;
          if (lastId) {
            const missed = messagesAfter(lastId);
            if (missed) {
              missed.forEach(sendMessage);
            } else {
              send("event: reset\ndata: {}\n\n");
            }
          }
          // The position of the stream, without an event: a client that has
          // received nothing yet (or only messages its filter left out)
          // reconnects from here, and gets what it missed while it was down.
          send(`id: ${streamPosition()}\n\n`);

          const unsubscribe = hub.subscribe(sendMessage, () => send("event: reset\ndata: {}\n\n"));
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

    webSocket(socket, socketOptions = {}) {
      const sendFrame = (frame: unknown) => {
        try {
          socket.send(JSON.stringify(frame));
        } catch {
          unsubscribe();
        }
      };
      const sendMessage = (message: InvalidationMessage) => {
        if (socketOptions.filter && !socketOptions.filter(message)) return;
        sendFrame({ type: "invalidate", message });
      };
      const unsubscribe = hub.subscribe(sendMessage, () => sendFrame({ type: "reset" }));
      socket.addEventListener("close", unsubscribe);

      // What changed between the render of the page and this connection.
      const since = parsePosition(socketOptions.url ? new URL(socketOptions.url, "http://localhost").searchParams.get("since") : null);
      if (since) {
        const missed = messagesAfter(since.stream);
        if (missed) {
          missed.forEach(sendMessage);
        } else {
          sendFrame({ type: "reset" });
        }
      }
      return unsubscribe;
    },

    async pollResponse(request, pollOptions = {}) {
      if (!options.log) {
        throw new Error("createInvalidationHub: pollResponse needs a `log`.");
      }

      const params = new URL(request.url).searchParams;
      const after = params.get("after") || parsePosition(params.get("since"))?.log;
      const page = await options.log.read(after, Math.min(pollOptions.limit ?? 100, 1000));
      const body: InvalidationLogPage = {
        ...page,
        messages: pollOptions.filter ? page.messages.filter(pollOptions.filter) : page.messages,
      };

      return new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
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

/**
 * Where a browser gets messages from: Server-Sent Events (`eventSourceSource`),
 * a WebSocket (`webSocketSource`), polling (`pollingSource`), or a hosted
 * service (`pusherSource`, `ablySource`). `listen` delivers each message, and
 * `onReset` when some were missed for good; it returns a function that stops.
 * `since` is the position of `subscribeToInvalidations`: a source that can
 * starts from it, others start from now.
 */
export type InvalidationSource = {
  listen(onMessage: (message: InvalidationMessage) => void, onReset: () => void, since?: string): () => void;
};

function withParam(url: string, name: string, value: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${name}=${encodeURIComponent(value)}`;
}

/** Parses a message that came as text; undefined when it is not one. */
function parseMessage(data: unknown): InvalidationMessage | undefined {
  let value = data;
  if (typeof data === "string") {
    try {
      value = JSON.parse(data);
    } catch {
      return undefined;
    }
  }

  const message = value as InvalidationMessage | null;
  return message && typeof message === "object" && Array.isArray(message.invalidations) ? message : undefined;
}

/** Server-Sent Events from `hub.sseResponse`. Default: `new EventSource(url, { withCredentials: true })`. */
export function eventSourceSource(url: string, createEventSource?: (url: string) => EventSourceLike): InvalidationSource {
  return {
    listen(onMessage, onReset, since) {
      const source = (createEventSource ?? ((target) => new EventSource(target, { withCredentials: true }) as unknown as EventSourceLike))(
        since === undefined ? url : withParam(url, "since", since),
      );
      source.addEventListener("invalidate", (event) => {
        const message = parseMessage(event.data);
        if (message) onMessage(message);
      });
      source.addEventListener("reset", () => onReset());
      return () => source.close();
    },
  };
}

/** The part of a browser `WebSocket` the client uses. */
export type ClientWebSocketLike = {
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "open" | "close", listener: () => void): void;
  close(): void;
};

export type WebSocketSourceOptions = {
  /** Default: `new WebSocket(url)`. */
  createWebSocket?: (url: string) => ClientWebSocketLike;
  /**
   * Wait before reconnecting after the socket closed: doubles after each
   * failed try (with some jitter), up to `maxReconnectMs`, and starts over
   * once a socket opens. Default: 1000 ms.
   */
  reconnectMs?: number;
  /** Default: 30 s. */
  maxReconnectMs?: number;
};

/** A delay with ±20% jitter, so many clients do not come back in step. */
function jitter(ms: number): number {
  return Math.round(ms * (0.8 + Math.random() * 0.4));
}

/**
 * A WebSocket served with `hub.webSocket(socket)`. It reconnects when the
 * socket closes, waiting longer after each failed try, and then reports a
 * reset: messages sent meanwhile are lost.
 *
 * `since` is sent in the URL: pass it to the hub on the server,
 * `hub.webSocket(socket, { url: request.url })`.
 */
export function webSocketSource(url: string, options: WebSocketSourceOptions = {}): InvalidationSource {
  const firstDelay = options.reconnectMs ?? 1000;
  const maxDelay = options.maxReconnectMs ?? 30_000;

  return {
    listen(onMessage, onReset, since) {
      let stopped = false;
      let socket: ClientWebSocketLike | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let delay = firstDelay;

      const connect = (reconnecting: boolean) => {
        // A reconnect refreshes everything, so only the first connection says where the page is.
        const target = reconnecting || since === undefined ? url : withParam(url, "since", since);
        socket = (options.createWebSocket ?? ((address) => new WebSocket(address) as unknown as ClientWebSocketLike))(target);
        if (reconnecting) onReset();
        socket.addEventListener("open", () => {
          delay = firstDelay;
        });
        socket.addEventListener("message", (event) => {
          // `{ type: "invalidate", message }` or `{ type: "reset" }` from hub.webSocket.
          const frame = typeof event.data === "string" ? safeJson(event.data) : undefined;
          if (frame?.type === "reset") onReset();
          const message = frame?.type === "invalidate" ? parseMessage(frame.message) : undefined;
          if (message) onMessage(message);
        });
        socket.addEventListener("close", () => {
          if (stopped) return;
          timer = setTimeout(() => connect(true), jitter(delay));
          delay = Math.min(delay * 2, maxDelay);
        });
      };

      connect(false);
      return () => {
        stopped = true;
        clearTimeout(timer);
        socket?.close();
      };
    },
  };
}

function safeJson(text: string): { type?: unknown; message?: unknown } | undefined {
  try {
    return JSON.parse(text) as { type?: unknown; message?: unknown };
  } catch {
    return undefined;
  }
}

export type PollingSourceOptions = {
  /** How often to ask. Default: 5000 ms. */
  intervalMs?: number;
  /** After failed polls the wait doubles (with jitter) up to this. Default: 60 s. */
  maxIntervalMs?: number;
  /** Default: the global `fetch`, with cookies. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /**
   * One tab of the browser polls and passes the answers to the others, so N
   * open tabs make one request per interval, not N. Needs Web Locks and
   * BroadcastChannel; without them, or with `false`, every tab polls on its
   * own and pauses while it is hidden. Default: true.
   */
  tabs?: boolean | { locks?: LockManagerLike; createChannel?: (name: string) => PollChannelLike };
};

/** The part of `BroadcastChannel` polling uses between tabs. */
export type PollChannelLike = {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
};

type PollBroadcast = { type: "page"; messages: InvalidationMessage[]; cursor: string; reset: boolean; first: boolean };

/**
 * Asks `hub.pollResponse` for new messages every `intervalMs`: works on any
 * host, serverless included, with a log such as `createPostgresInvalidationLog`.
 * Without `since`, the first answer only sets the cursor. Failed polls (offline, 5xx, 429)
 * wait longer each time. One tab polls for all tabs of the browser.
 */
export function pollingSource(url: string, options: PollingSourceOptions = {}): InvalidationSource {
  const intervalMs = options.intervalMs ?? 5000;
  const maxIntervalMs = options.maxIntervalMs ?? 60_000;

  return {
    listen(onMessage, onReset, since) {
      const doFetch = options.fetch ?? ((target: string, init?: RequestInit) => fetch(target, init));
      const tabsOption = options.tabs ?? true;
      const tabs = typeof tabsOption === "object" ? tabsOption : {};
      const locks = tabsOption === false ? undefined : (tabs.locks ?? defaultLockManager());
      const createChannel =
        tabs.createChannel ??
        (typeof BroadcastChannel === "function" ? (name: string) => new BroadcastChannel(name) as unknown as PollChannelLike : undefined);
      const shared = Boolean(locks && createChannel && tabsOption !== false);
      const name = `mutaflow:poll:${url}`;
      const channel = shared ? createChannel!(name) : undefined;

      let cursor: string | undefined;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let wake: (() => void) | undefined;
      const controller = new AbortController();
      const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

      const apply = (page: { messages: InvalidationMessage[]; reset: boolean; cursor: string }, first: boolean) => {
        if (stopped) return;
        if (page.reset && !first) onReset();
        if (!first) page.messages.forEach((message) => onMessage(message));
        cursor = page.cursor;
      };

      // The tabs that do not poll take the answers of the one that does, and its cursor.
      channel?.addEventListener("message", (event) => {
        const data = event.data as PollBroadcast | undefined;
        if (data?.type === "page") apply(data, data.first && cursor === undefined);
      });

      /** One request; true when it was answered. */
      const pollOnce = async (): Promise<boolean> => {
        try {
          const fromSince = cursor === undefined && since !== undefined;
          const target = cursor !== undefined ? withParam(url, "after", cursor) : fromSince ? withParam(url, "since", since) : url;
          const response = await doFetch(target, { credentials: "include", headers: { accept: "application/json" } });
          if (!response.ok) return false;
          const page = (await response.json()) as InvalidationLogPage;
          if (stopped) return true;
          const first = cursor === undefined && !fromSince;
          apply(page, first);
          // What this page missed; the other tabs are further back or further on.
          if (fromSince) return true;
          channel?.postMessage({
            type: "page",
            messages: page.messages,
            cursor: page.cursor,
            reset: page.reset,
            first,
          } satisfies PollBroadcast);
          return true;
        } catch {
          return false; // Offline or the server is down.
        }
      };

      const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, ms);
        });

      /** Polls until stopped; `pauseWhenHidden` for a tab polling only for itself. */
      const loop = async (pauseWhenHidden: boolean) => {
        let wait = intervalMs;
        while (!stopped) {
          if (pauseWhenHidden && hidden()) {
            await sleep(intervalMs);
            continue;
          }
          const answered = await pollOnce();
          wait = answered ? intervalMs : Math.min(wait * 2, maxIntervalMs);
          if (!stopped) await sleep(answered ? wait : jitter(wait));
        }
      };

      /** What changed since the page was rendered: each tab asks for itself, once. */
      const catchUp = async () => {
        let wait = intervalMs;
        while (!stopped && !(await pollOnce())) {
          wait = Math.min(wait * 2, maxIntervalMs);
          await sleep(jitter(wait));
        }
      };

      const start = () => {
        if (stopped) return;
        if (shared) {
          // Whichever tab holds the lock polls; when it closes, the next one takes over.
          locks!.request(name, { signal: controller.signal }, () => loop(false)).catch(() => {});
        } else {
          void loop(true);
        }
      };

      if (since === undefined) {
        start();
      } else {
        void catchUp().then(start);
      }

      return () => {
        stopped = true;
        clearTimeout(timer);
        wake?.();
        controller.abort();
        channel?.close();
      };
    },
  };
}

export type HostedSourceOptions = {
  /**
   * The URL of `hub.pollResponse`. A hosted service does not know what
   * changed before the page subscribed; with this URL the browser asks the
   * hub's log for it once, from `since`. Pusher: also after a reconnect.
   * Publish through the hub (`broadcast: hub.publish`, with a transport that
   * sends to the service), so both routes carry the same message ids.
   */
  catchUpUrl?: string;
  /** For `catchUpUrl`. Default: the global `fetch`, with cookies. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
};

/** Reads the log from a position to its end, trying again while the server does not answer. */
function createCatchUp(
  options: HostedSourceOptions,
  since: string | undefined,
  onMessage: (message: InvalidationMessage) => void,
  onReset: () => void,
) {
  const url = options.catchUpUrl;
  const doFetch = options.fetch ?? ((target: string, init?: RequestInit) => fetch(target, init));
  let cursor = parsePosition(since ?? null)?.log;
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const read = async (current: number, wait: number): Promise<void> => {
    try {
      for (;;) {
        const first = cursor === undefined;
        const target = first ? url! : withParam(url!, "after", cursor!);
        const response = await doFetch(target, { credentials: "include", headers: { accept: "application/json" } });
        if (!response.ok) throw new Error(`catch-up answered ${response.status}`);
        const page = (await response.json()) as InvalidationLogPage;
        if (current !== run) return;
        cursor = page.cursor;
        // Without a position there is nothing to catch up with, only a cursor for later.
        if (first) return;
        if (page.reset) onReset();
        page.messages.forEach((message) => onMessage(message));
        if (page.messages.length === 0) return;
      }
    } catch {
      if (current !== run) return;
      timer = setTimeout(() => void read(current, Math.min(wait * 2, 60_000)), jitter(wait));
    }
  };

  return {
    /** Call it once the subscription is live: what comes later arrives on the channel. */
    start() {
      if (!url) return;
      run += 1;
      clearTimeout(timer);
      void read(run, 1000);
    },
    stop() {
      run += 1;
      clearTimeout(timer);
    },
  };
}

/** The part of a Pusher (or Soketi) channel the client uses: `pusher.subscribe(name)`. */
export type PusherChannelLike = {
  /** Whether the subscription is live already. */
  subscribed?: boolean;
  bind(event: string, callback: (data: unknown) => void): unknown;
  unbind(event: string, callback: (data: unknown) => void): unknown;
};

/**
 * A Pusher channel. The server publishes with
 * `broadcast: (message) => pusher.trigger("invalidations", "invalidate", message)`.
 * With `catchUpUrl` the page also gets what it missed before it subscribed,
 * and while Pusher was disconnected.
 */
export function pusherSource(channel: PusherChannelLike, options: HostedSourceOptions = {}): InvalidationSource {
  return {
    listen(onMessage, onReset, since) {
      const catchUp = createCatchUp(options, since, onMessage, onReset);
      const callback = (data: unknown) => {
        const message = parseMessage(data);
        if (message) onMessage(message);
      };
      channel.bind("invalidate", callback);
      if (options.catchUpUrl) {
        // Sent for the first subscription, and again after each reconnect.
        channel.bind("pusher:subscription_succeeded", catchUp.start);
        if (channel.subscribed) catchUp.start();
      }
      return () => {
        catchUp.stop();
        channel.unbind("invalidate", callback);
        if (options.catchUpUrl) channel.unbind("pusher:subscription_succeeded", catchUp.start);
      };
    },
  };
}

/** The part of an Ably channel the client uses: `ably.channels.get(name)`. */
export type AblyChannelLike = {
  subscribe(event: string, listener: (message: { data?: unknown }) => void): unknown;
  unsubscribe(event: string, listener: (message: { data?: unknown }) => void): unknown;
};

/**
 * An Ably channel. The server publishes with
 * `broadcast: (message) => ably.channels.get("invalidations").publish("invalidate", message)`.
 * With `catchUpUrl` the page also gets what it missed before it subscribed.
 */
export function ablySource(channel: AblyChannelLike, options: HostedSourceOptions = {}): InvalidationSource {
  return {
    listen(onMessage, onReset, since) {
      const catchUp = createCatchUp(options, since, onMessage, onReset);
      let stopped = false;
      const listener = (event: { data?: unknown }) => {
        const message = parseMessage(event.data);
        if (message) onMessage(message);
      };
      // Resolves once the channel is attached. Ably itself replays what a short disconnect missed.
      const attached = Promise.resolve(channel.subscribe("invalidate", listener));
      if (options.catchUpUrl && since !== undefined) {
        attached.then(
          () => {
            if (!stopped) catchUp.start();
          },
          () => {},
        );
      }
      return () => {
        stopped = true;
        catchUp.stop();
        void channel.unsubscribe("invalidate", listener);
      };
    },
  };
}

export type InvalidationSubscriptionOptions = {
  /** The URL of the stream (`hub.sseResponse`). Or pass `source`. */
  url?: string;
  /** Where messages come from instead of Server-Sent Events at `url`: `webSocketSource`, `pollingSource`, `pusherSource`, `ablySource`. */
  source?: InvalidationSource;
  /** Called with the invalidations of other users' mutations: refresh what shows them. */
  onInvalidate: (invalidations: InvalidateEntry[], message: InvalidationMessage) => void;
  /** Called when messages were missed for good (a long disconnect): refresh everything. */
  onReset?: () => void;
  /**
   * `await hub.position()`, read on the server before the data of the page:
   * changes made after that and before the browser was connected are
   * delivered too. `webSocketSource` needs `url` in `hub.webSocket`, and
   * `pusherSource` and `ablySource` need `catchUpUrl`. Pass the value the page
   * was first rendered with: a refresh renders a new one, and connecting
   * again for it is not needed.
   */
  since?: string;
  /** This browser's event store: messages of its own runs are skipped. */
  events?: MutationEventStore;
  /** Default: `new EventSource(url, { withCredentials: true })`. */
  createEventSource?: (url: string) => EventSourceLike;
};

/**
 * The browser side: listens for messages and calls `onInvalidate` for the
 * mutations of other users, e.g. with `router.refresh()`:
 *
 * ```ts
 * useEffect(() => subscribeToInvalidations({ url: "/api/invalidations", events, onInvalidate: () => router.refresh() }), [router]);
 * // On serverless hosts: poll, or use a hosted service.
 * useEffect(() => subscribeToInvalidations({ source: pollingSource("/api/invalidations"), events, onInvalidate: () => router.refresh() }), [router]);
 * ```
 *
 * Returns a function that stops listening.
 */
export function subscribeToInvalidations(options: InvalidationSubscriptionOptions): () => void {
  const source = options.source ?? (options.url !== undefined ? eventSourceSource(options.url, options.createEventSource) : undefined);
  if (!source) {
    throw new TypeError("subscribeToInvalidations: pass `url` or `source`.");
  }

  const ownMutationIds = new Set<string>();
  const seen = new Set<string>();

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

  return source.listen(
    (message) => {
      // A message delivered twice (a replay, two transports) is applied once.
      if (message.id) {
        if (seen.has(message.id)) return;
        seen.add(message.id);
        if (seen.size > 1000) seen.delete(seen.values().next().value as string);
      }

      if (isOwn(message.mutationId)) {
        return;
      }

      options.onInvalidate(message.invalidations, message);
    },
    () => options.onReset?.(),
    options.since,
  );
}

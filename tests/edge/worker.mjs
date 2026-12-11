// A Worker that runs the server entry points of mutaflow the way an app on an
// edge runtime would. scripts/check-edge.mjs bundles it and runs it in
// Cloudflare's workerd and in Vercel's Edge Runtime.
//
// Each route does one thing and answers with JSON; the checker compares.
import { actionFailure, createFlow, runFlow } from "mutaflow";
import { createHttpAction, createMutationHandler } from "mutaflow/http";
import { defineMutation } from "mutaflow/next";
import { createMemoryIdempotencyStore, createMemoryRateLimiter, createMutationAction } from "mutaflow/next/server";
import { createInvalidationHub, createMemoryInvalidationLog } from "mutaflow/realtime";
import { createRedisIdempotencyStore } from "mutaflow/redis";
import { createMemorySagaStore, createSagaRunner, defineSaga } from "mutaflow/saga";

const renameTodo = defineMutation({ name: "renameTodo", invalidate: [{ kind: "tag", value: "todos" }] });
let saved = 0;
const rename = async (input) => {
  saved += 1;
  return { id: input.id, title: input.title, version: saved };
};

// Module scope, as in an app: shared by the requests one isolate serves.
const idempotency = { store: createMemoryIdempotencyStore() };
const hub = createInvalidationHub({ log: createMemoryInvalidationLog() });
const handler = createMutationHandler(renameTodo, rename, {
  idempotency,
  rateLimit: { limiter: createMemoryRateLimiter(), limit: 100, windowMs: 60_000, key: () => "user" },
  broadcast: hub.publish,
});

const routes = {
  // An HTTP mutation endpoint, called from a flow in the same isolate: retried
  // after a lost answer, and run once.
  async "/flow"() {
    let attempt = 0;
    const flow = createFlow({
      name: "renameTodo",
      action: createHttpAction("/api/rename", {
        fetch: async (url, init) => {
          attempt += 1;
          const response = await handler(new Request(`https://edge.test${url}`, init));
          if (attempt === 1) throw new TypeError("fetch failed: the answer was lost");
          return response;
        },
      }),
    });
    const before = saved;
    const result = await runFlow(flow, { id: "t1", title: "Oat milk" }, { retries: 1 });
    return { status: result.status, attempts: result.attempts, runs: saved - before, data: result.data };
  },

  // A Server Action of createMutationAction, with the cache bindings of the app.
  async "/action"() {
    const tags = [];
    const action = createMutationAction(
      renameTodo,
      rename,
      { revalidateTag: (tag) => tags.push(tag), revalidatePath: () => {} },
      { idempotency },
    );
    const first = await action({ id: "t2", title: "Tea" }, { mutationId: "edge-action" });
    const retry = await action({ id: "t2", title: "Tea" }, { mutationId: "edge-action" });
    return { same: JSON.stringify(first) === JSON.stringify(retry), tags };
  },

  // A saga whose second step fails (the card is declined): the first is undone.
  async "/saga"() {
    const log = [];
    const saga = defineSaga({
      name: "checkout",
      steps: [
        { name: "reserve", run: async () => log.push("reserve"), compensate: async () => void log.push("release") },
        { name: "charge", run: async () => actionFailure({ code: "card_declined", message: "The card was declined." }) },
      ],
    });
    const checkout = createSagaRunner(saga, { store: createMemorySagaStore() });
    const result = await checkout({}, { mutationId: "edge-saga" });
    return { code: result.code, log };
  },

  // The Redis store over a client that sends raw commands (Upstash's REST
  // client, say, on an edge runtime): here an in-memory one.
  async "/redis"() {
    const data = new Map();
    const command = async ([name, key, value, ...flags]) => {
      if (name === "GET") return data.get(key) ?? null;
      if (name === "DEL") return data.delete(key) ? 1 : 0;
      if (flags.includes("NX") && data.has(key)) return null;
      data.set(key, value);
      return "OK";
    };
    const store = createRedisIdempotencyStore(command, { prefix: "edge:" });
    const first = await store.claim("k", "fp", 1000);
    const second = await store.claim("k", "fp", 1000);
    return { first: first ?? null, second };
  },

  // A browser's stream on the module's hub, and a mutation in another request
  // that publishes to it.
  async "/events"(request) {
    return hub.sseResponse(request);
  },
  async "/publish"() {
    await hub.publish({ action: "fromAnotherRequest", invalidations: [{ kind: "tag", value: "todos" }] });
    return { published: true };
  },

  // Polling: what a serverless platform can do.
  async "/poll"(request) {
    return hub.pollResponse(request);
  },

  // A stream opened, a message published, the message read: all in this request.
  async "/stream"() {
    const local = createInvalidationHub();
    const controller = new AbortController();
    const response = local.sseResponse(new Request("https://edge.test/events", { signal: controller.signal }));
    const reader = response.body.getReader();
    await local.publish({ id: "m1", action: "renameTodo", invalidations: [{ kind: "tag", value: "todos" }] });
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("event: invalidate")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    controller.abort();
    await reader.cancel().catch(() => {});
    return { contentType: response.headers.get("content-type"), received: text.includes('"action":"renameTodo"') };
  },
};

export async function handle(request) {
  const route = routes[new URL(request.url).pathname];
  if (!route) return new Response("not found", { status: 404 });
  try {
    const result = await route(request);
    return result instanceof Response ? result : Response.json(result);
  } catch (error) {
    return Response.json({ thrown: `${error?.name}: ${error?.message}` }, { status: 500 });
  }
}

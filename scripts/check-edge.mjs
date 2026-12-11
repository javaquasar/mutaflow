// Runs the server entry points in edge runtimes, which have the web APIs and
// not Node's: Cloudflare's workerd (through Miniflare) and Vercel's Edge
// Runtime. tests/edge/worker.mjs is bundled as an app would bundle it, and
// each of its routes is called; the answers must be the same in both.
//
// Also checks that a stream one request opened gets what another request
// publishes, within one isolate. Between isolates and instances, it takes a
// transport (Redis, Postgres) or polling, as on any serverless host.
//
//   npm run check:edge
import { build } from "esbuild";
import { EdgeRuntime } from "edge-runtime";
import { Miniflare } from "miniflare";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function bundle(footer, format) {
  const result = await build({
    stdin: {
      contents: `import { handle } from "./tests/edge/worker.mjs";\n${footer}`,
      resolveDir: root,
      loader: "js",
    },
    bundle: true,
    format,
    platform: "neutral",
    // What Cloudflare's and Vercel's bundlers resolve with.
    conditions: ["workerd", "worker", "edge-light", "browser", "import"],
    mainFields: ["module", "main"],
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles[0].text;
}

/** The routes, and what each must answer. */
const EXPECTED = {
  "/flow": (body) => {
    assert.equal(body.status, "success");
    assert.equal(body.attempts, 2, "the lost answer was retried");
    assert.equal(body.runs, 1, "and the handler ran once");
    assert.equal(body.data.title, "Oat milk");
  },
  "/action": (body) => {
    assert.equal(body.same, true, "the retry got the stored result");
    assert.deepEqual(body.tags, ["todos", "todos"], "the contract was applied for both answers");
  },
  "/saga": (body) => {
    assert.equal(body.code, "card_declined");
    assert.deepEqual(body.log, ["reserve", "release"]);
  },
  "/redis": (body) => {
    assert.equal(body.first, null, "the first claim wins");
    assert.deepEqual(body.second, { state: "pending", fingerprint: "fp" });
  },
  // A browser that polled before /flow ran: the mutation's broadcast went through the hub's log.
  "/poll?after=": (body) => {
    assert.ok(
      body.messages.some((message) => message.action === "renameTodo"),
      "the broadcast is in the log",
    );
  },
  "/stream": (body) => {
    assert.match(body.contentType, /^text\/event-stream/);
    assert.equal(body.received, true);
  },
};

const RUNTIMES = {
  async workerd() {
    const script = await bundle("export default { fetch: handle };", "esm");
    const mf = new Miniflare({
      workers: [
        {
          config: {
            name: "mutaflow",
            compatibilityDate: "2026-08-01",
            manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: script } } },
          },
        },
      ],
    });
    return { fetch: (url, init) => mf.dispatchFetch(url, init), close: () => mf.dispose() };
  },
  async "edge-runtime"() {
    const script = await bundle(`addEventListener("fetch", (event) => event.respondWith(handle(event.request)));`, "iife");
    const runtime = new EdgeRuntime({ initialCode: script });
    return { fetch: (url, init) => runtime.dispatchFetch(url, init), close: async () => {} };
  },
};

const failures = [];

for (const [name, start] of Object.entries(RUNTIMES)) {
  console.log(`\n${name}`);
  const runtime = await start();

  try {
    // Where the log stands before any mutation: polling from there must find /flow's message.
    const { cursor } = await (await runtime.fetch("https://edge.test/poll")).json();

    for (const [route, check] of Object.entries(EXPECTED)) {
      const response = await runtime.fetch(`https://edge.test${route}${route.endsWith("=") ? encodeURIComponent(cursor) : ""}`);
      const text = await response.text();
      try {
        const body = JSON.parse(text);
        if (body.thrown) throw new Error(`threw ${body.thrown}`);
        check(body);
        console.log(`✓ ${route}`);
      } catch (error) {
        console.log(`✗ ${route}: ${error.message.split("\n")[0]}\n    ${text.slice(0, 300)}`);
        failures.push(`${name} ${route}`);
      }
    }

    // A browser's stream, opened by one request, gets what another request publishes.
    try {
      const stream = await runtime.fetch("https://edge.test/events");
      const reader = stream.body.getReader();
      const decoder = new TextDecoder();
      await runtime.fetch("https://edge.test/publish").then((response) => response.text());
      let text = "";
      const deadline = Date.now() + 5000;
      while (!text.includes("fromAnotherRequest") && Date.now() < deadline) {
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ done: true }), 5000)),
        ]);
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      await reader.cancel().catch(() => {});
      assert.ok(text.includes("fromAnotherRequest"), "the stream got the message");
      console.log("✓ a stream gets what another request publishes (same isolate)");
    } catch (error) {
      console.log(`✗ a stream gets what another request publishes: ${error.message.split("\n")[0]}`);
      failures.push(`${name} stream across requests`);
    }
  } finally {
    await runtime.close();
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failed: ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("\nThe server entry points work in workerd and in the Edge Runtime.");
}

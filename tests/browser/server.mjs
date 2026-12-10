// The server of the browser tests: serves the built mutaflow and a page that
// loads it, and an API that applies each mutation id once (as a server with
// `idempotency` does) and counts what it got.
//
//   node tests/browser/server.mjs [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const root = path.join(import.meta.dirname, "../..");
const port = Number(process.argv[2] ?? 4180);

let state;
// A request still running when a test resets (from a tab it closed) is left out of the next test.
let epoch = 0;
function reset() {
  epoch += 1;
  state = { applied: {}, requests: {}, values: {}, inFlight: {}, maxInFlight: {}, polls: [], log: [] };
}
reset();

const json = (response, status, body) => {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const body = async (request) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text ? JSON.parse(text) : {};
};

createServer(async (request, response) => {
  const url = new URL(request.url, `http://localhost:${port}`);
  try {
    if (url.pathname === "/api/apply" && request.method === "POST") {
      const { key, value, mutationId, delayMs = 0 } = await body(request);
      const started = epoch;
      state.requests[mutationId] = (state.requests[mutationId] ?? 0) + 1;
      state.inFlight[key] = (state.inFlight[key] ?? 0) + 1;
      state.maxInFlight[key] = Math.max(state.maxInFlight[key] ?? 0, state.inFlight[key]);
      await sleep(delayMs);
      if (started !== epoch) return json(response, 200, { key, value });
      state.inFlight[key] -= 1;
      if (!state.applied[mutationId]) {
        state.applied[mutationId] = 1;
        state.values[key] = value;
        state.log.push({ key, value, mutationId });
      }
      return json(response, 200, { key, value: state.values[key] });
    }
    if (url.pathname === "/api/poll") {
      state.polls.push({ tab: request.headers["x-tab"], at: Date.now() });
      const after = Number(url.searchParams.get("after") ?? state.log.length);
      return json(response, 200, {
        messages: state.log.slice(after).map((entry, index) => ({
          id: String(after + index + 1),
          action: "save",
          invalidations: [{ kind: "tag", value: entry.key }],
          at: 1,
        })),
        cursor: String(state.log.length),
        reset: false,
      });
    }
    if (url.pathname === "/api/state") return json(response, 200, state);
    if (url.pathname === "/api/reset") {
      reset();
      return json(response, 200, {});
    }
    if (url.pathname === "/" || url.pathname === "/harness.js") {
      const file = url.pathname === "/" ? "harness.html" : "harness.js";
      response.writeHead(200, { "content-type": file.endsWith(".html") ? "text/html" : "text/javascript", "cache-control": "no-store" });
      return response.end(await readFile(path.join(import.meta.dirname, file)));
    }
    if (url.pathname.startsWith("/mutaflow/")) {
      const file = path.join(root, "packages/mutaflow/dist", path.normalize(url.pathname.slice("/mutaflow/".length)));
      if (!file.startsWith(path.join(root, "packages/mutaflow/dist"))) return json(response, 403, {});
      response.writeHead(200, { "content-type": file.endsWith(".map") ? "application/json" : "text/javascript" });
      return response.end(await readFile(file));
    }
    json(response, 404, {});
  } catch (error) {
    json(response, 500, { error: String(error) });
  }
}).listen(port, () => console.log(`browser test server on http://localhost:${port}`));

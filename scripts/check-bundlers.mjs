// Builds the packages the way apps do, with Vite (Rolldown) and webpack, in
// production mode, and checks three things:
//
// 1. A small app that imports every browser entry point builds, and works in a
//    real browser: it renders, a click runs a flow, and nothing is logged as
//    an error. A bundler that resolves an entry point wrongly, or code that
//    needs Node (process, Buffer), shows up here.
// 2. The app's bundle holds no server code (mutaflow/next/server, redis,
//    postgres): marker strings of those modules are not in it.
// 3. The scenarios of scripts/bundle-size.mjs leave out what they do not
//    import (tree-shaking), as they do with esbuild and Rollup.
//
//   npm run check:bundlers   (needs Playwright's Chromium: npx playwright install chromium)
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as viteBuild } from "vite";
import webpack from "webpack";

import { SCENARIOS } from "./bundle-size.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// Inside the repository, so that the bundlers resolve the packages from its node_modules.
const work = path.join(root, "node_modules", ".cache", "mutaflow-bundlers");
const dist = path.join(root, "packages", "mutaflow", "dist");

/** Strings that only server modules hold: none may end up in a browser bundle. */
const SERVER_MARKERS = [
  { marker: "[mutaflow] audit write failed", module: "next/server/index.js" },
  { marker: "mutaflow:rate:", module: "next/server/index.js" },
  { marker: "createRedisIdempotencyStore:", module: "redis.js" },
  { marker: "pg_notify", module: "postgres.js" },
];

const APP = `
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { createFlow, createMutationEventStore, createResourceStore, defineResource, optimistic } from "mutaflow";
import { useFlow, useResource } from "mutaflow/react";
import { createIndexedDbOutboxStorage, createMutationOutbox } from "mutaflow/outbox";
import { createTabSync } from "mutaflow/tabs";
import { MutaflowDevtools } from "@mutaflow/devtools";

const todosKey = defineResource("todos");
const events = createMutationEventStore();
const store = createResourceStore({ [todosKey]: [{ id: "1", title: "Milk", done: false }] });
const toggle = createFlow({
  name: "toggle",
  action: (input) => new Promise((resolve) => setTimeout(() => resolve(input), 100)),
  optimistic: optimistic.update({ target: todosKey, match: (todo, input) => todo.id === input.id, update: (todo, input) => ({ ...todo, done: input.done }) }),
});
const outbox = createMutationOutbox({ storage: createIndexedDbOutboxStorage(), flows: [toggle], events });
createTabSync({ events });

function App() {
  const save = useFlow(toggle, { events, store });
  const todos = useResource(todosKey, store) ?? [];
  return h(
    "main",
    null,
    h("p", { id: "status" }, save.stage),
    h("ul", null, todos.map((todo) => h("li", { key: todo.id }, todo.title + ":" + todo.done))),
    h("button", { id: "toggle", onClick: () => save.run({ id: "1", done: true }) }, "Toggle"),
    h(MutaflowDevtools, { store: events, outbox, storageKey: null }),
  );
}

createRoot(document.getElementById("root")).render(h(App));
`;

const html = (script) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>mutaflow</title></head><body><div id="root"></div>${script}</body></html>`;

function readAll(dir, extension = ".js") {
  return readdirSync(dir, { recursive: true })
    .filter((file) => String(file).endsWith(extension))
    .map((file) => readFileSync(path.join(dir, String(file)), "utf8"))
    .join("\n");
}

function runWebpack(config) {
  return new Promise((resolve, reject) => {
    webpack({ mode: "production", performance: { hints: false }, ...config }, (error, stats) => {
      if (error) reject(error);
      else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
      else resolve(stats);
    });
  });
}

const BUNDLERS = {
  async vite(entry, outDir, { library }) {
    const dir = path.dirname(entry);
    await viteBuild({
      root: dir,
      configFile: false,
      logLevel: "silent",
      build: {
        outDir,
        emptyOutDir: true,
        ...(library ? { lib: { entry, formats: ["es"], fileName: "bundle" } } : {}),
      },
    });
  },
  async webpack(entry, outDir, { library }) {
    await runWebpack({
      entry,
      output: { path: outDir, filename: "bundle.js", clean: true, ...(library ? { library: { type: "module" } } : {}) },
      ...(library ? { experiments: { outputModule: true } } : {}),
    });
    if (!library) writeFileSync(path.join(outDir, "index.html"), html(`<script src="./bundle.js"></script>`));
  },
};

/** Serves a directory over HTTP: module scripts do not load from file:// URLs. */
async function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const server = http.createServer((request, response) => {
    const file = path.join(dir, decodeURIComponent(new URL(request.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    if (!file.startsWith(dir)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = readFileSync(file);
      response.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Opens the app, clicks Toggle, and returns what it saw. */
async function tryInBrowser(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const seen = { errors };
  try {
    await page.goto(url);
    await page.locator("#status").waitFor({ timeout: 10_000 });
    seen.before = await page.locator("li").first().textContent();
    await page.click("#toggle");
    seen.optimistic = await page.locator("li").first().textContent();
    await page.locator("#status", { hasText: "success" }).waitFor({ timeout: 10_000 });
    seen.after = await page.locator("li").first().textContent();
    seen.devtools = await page.locator("button[aria-expanded]").count();
  } catch (error) {
    // E.g. the app never rendered: the checks below say what is missing, and the page errors why.
    errors.push(error.message.split("\n")[0]);
  } finally {
    await page.close();
  }
  return seen;
}

const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? "✓" : "✗"} ${message}`);
  if (!ok) failures.push(message);
};

for (const { marker, module } of SERVER_MARKERS) {
  if (!readFileSync(path.join(dist, module), "utf8").includes(marker)) {
    throw new Error(`The marker ${JSON.stringify(marker)} is no longer in dist/${module}: pick another one.`);
  }
}

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const browser = await chromium.launch();

try {
  for (const [name, bundle] of Object.entries(BUNDLERS)) {
    console.log(`\n${name}`);

    const appDir = path.join(work, `${name}-app`);
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, "app.js"), APP);
    writeFileSync(path.join(appDir, "index.html"), html(`<script type="module" src="./app.js"></script>`));
    const outDir = path.join(work, `${name}-app-dist`);
    await bundle(path.join(appDir, "app.js"), outDir, { library: false });

    const code = readAll(outDir);
    const leaked = SERVER_MARKERS.filter(({ marker }) => code.includes(marker));
    check(
      leaked.length === 0,
      `the app's bundle holds no server code${leaked.length ? `: found ${leaked.map((entry) => entry.marker).join(", ")}` : ""}`,
    );

    const server = await serve(outDir);
    try {
      const seen = await tryInBrowser(browser, server.url);
      check(seen.before === "Milk:false", `the app renders (${seen.before})`);
      check(seen.optimistic === "Milk:true", `a click shows the change at once (${seen.optimistic})`);
      check(seen.after === "Milk:true", "the flow succeeds and the change stays");
      check(seen.devtools === 1, "the devtools button renders");
      check(seen.errors.length === 0, `no errors in the console${seen.errors.length ? `: ${seen.errors.join(" | ")}` : ""}`);
    } finally {
      await server.close();
    }

    for (const scenario of SCENARIOS.filter((entry) => entry.excludes.length > 0)) {
      const dir = path.join(work, `${name}-${SCENARIOS.indexOf(scenario)}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "entry.js"), scenario.code);
      await bundle(path.join(dir, "entry.js"), path.join(dir, "dist"), { library: true });
      const text = readAll(path.join(dir, "dist"));
      const kept = scenario.excludes.filter((marker) => text.includes(marker));
      check(kept.length === 0, `${scenario.name}: leaves out what it does not import${kept.length ? `; kept ${kept.join(", ")}` : ""}`);
    }
  }
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failed.`);
  process.exitCode = 1;
} else {
  console.log("\nVite and webpack build the packages, and the app works.");
}

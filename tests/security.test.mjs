// Security tests. They run in CI and gate every release (see
// .github/workflows/security.yml). Each test pins down a property that keeps
// user data or the server safe; a failure here blocks publishing.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative } from "node:path";

import { createFlow } from "../packages/mutaflow/dist/core/createFlow.js";
import { createMutationEventStore } from "../packages/mutaflow/dist/core/events.js";
import { formDataToObject, formParser } from "../packages/mutaflow/dist/core/form.js";
import { runFlow } from "../packages/mutaflow/dist/core/runFlow.js";
import { serializeMutationEvent } from "../packages/mutaflow/dist/core/serialize.js";
import { isActionFailure } from "../packages/mutaflow/dist/core/actionFailure.js";
import { defineMutation } from "../packages/mutaflow/dist/next.js";
import { createMemoryIdempotencyStore, createMutationAction, withFlowContract } from "../packages/mutaflow/dist/next/server.js";
import { createOpenTelemetrySink, parseTraceparent } from "../packages/mutaflow/dist/otel.js";
import { createSentrySink } from "../packages/mutaflow/dist/sentry.js";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

// A minimal Standard Schema: { title: non-empty string }.
const titleSchema = {
  "~standard": {
    version: 1,
    vendor: "security-test",
    validate(value) {
      return value && typeof value.title === "string" && value.title.length > 0
        ? { value: { title: value.title } }
        : { issues: [{ message: "Title is required", path: ["title"] }] };
    },
  },
};

test("form field names cannot reach Object.prototype or the object's prototype", () => {
  const formData = new FormData();
  formData.append("__proto__", "polluted");
  formData.append("constructor", "x");
  formData.append("toString", "a");
  formData.append("toString", "b");
  formData.append("$ACTION_ID_123", "internal");

  const output = formDataToObject(formData);

  assert.equal(Object.getPrototypeOf(output), Object.prototype);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted"), false);
  assert.deepEqual(Object.keys(output), ["__proto__", "constructor", "toString"]);
  assert.equal(output.constructor, "x");
  assert.deepEqual(output.toString, ["a", "b"]);
  assert.equal("$ACTION_ID_123" in output, false);
});

test("form parsing with a schema rejects what the schema rejects", async () => {
  const parse = formParser(titleSchema);
  const empty = new FormData();
  empty.append("title", "");
  await assert.rejects(parse(empty), (error) => error.fieldErrors?.title?.[0] === "Title is required");
});

test("a mutation action validates its input on the server before the handler runs", async () => {
  let ran = 0;
  const mutation = defineMutation({ name: "createTodo", input: titleSchema });
  const action = createMutationAction(
    mutation,
    async (input) => {
      ran += 1;
      return input;
    },
    {},
  );

  // A server action is a public endpoint: a client can send anything.
  for (const input of [{}, { title: "" }, { title: 42 }, null, "title"]) {
    const result = await action(input);
    assert.ok(isActionFailure(result));
    assert.equal(result.code, "invalid_input");
  }
  assert.equal(ran, 0);

  assert.deepEqual(await action({ title: "ok", extra: "dropped" }), { title: "ok" });
  assert.equal(ran, 1);
});

test("unexpected server errors are rethrown, not returned to the client with their message", async () => {
  const action = withFlowContract(
    {},
    async () => {
      throw new Error("connection string postgres://user:secret@db");
    },
    {},
  );

  await assert.rejects(action({}), /postgres/);
});

test("idempotency keeps results apart per scope and per action, and rejects reused ids", async () => {
  const store = createMemoryIdempotencyStore();
  const handler = async (input) => ({ owner: input.user, amount: input.amount });
  const options = { idempotency: { store, scope: (input) => input.user } };
  const pay = withFlowContract({}, handler, {}, { name: "pay", ...options });
  const refund = withFlowContract({}, handler, {}, { name: "refund", ...options });

  assert.deepEqual(await pay({ user: "alice", amount: 5 }, { mutationId: "m-1" }), { owner: "alice", amount: 5 });
  // Another user who learns the id does not get alice's result.
  assert.deepEqual(await pay({ user: "mallory", amount: 5 }, { mutationId: "m-1" }), { owner: "mallory", amount: 5 });
  // Another action with the same id does not get pay's result.
  assert.deepEqual(await refund({ user: "alice", amount: 5 }, { mutationId: "m-1" }), { owner: "alice", amount: 5 });
  // The same id with another input is refused, not answered with the old result.
  const reused = await pay({ user: "alice", amount: 500 }, { mutationId: "m-1" });
  assert.equal(reused.code, "idempotency_key_reused");
  assert.equal("owner" in reused, false);
});

test("idempotency ignores mutation ids that are not short strings", async () => {
  const store = createMemoryIdempotencyStore();
  const action = withFlowContract({}, async () => "ok", {}, { name: "save", idempotency: { store } });

  for (const mutationId of [42, { toString: () => "x" }, "", "x".repeat(201), ["a"]]) {
    assert.equal(await action({}, { mutationId }), "ok");
  }
  assert.equal(store.size(), 0);
});

test("client trace context is validated and only continued when the server opts in", async () => {
  for (const value of [
    "00-00000000000000000000000000000000-b7ad6b7169203331-01",
    "00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01",
    "ff-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
    "00-0AF7651916CD43DD8448EB211C80319C-b7ad6b7169203331-01",
    "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\nx",
    `00-${"a".repeat(10_000)}`,
    42,
  ]) {
    assert.equal(parseTraceparent(value), undefined, String(value).slice(0, 60));
  }

  const parents = [];
  const tracer = {
    startSpan(_name, _options, parent) {
      parents.push(parent);
      return { setAttributes() {}, addEvent() {}, setStatus() {}, recordException() {}, end() {} };
    },
  };
  const action = withFlowContract({}, async () => "ok", {}, { tracer, name: "save" });
  await action({}, { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" });
  assert.deepEqual(parents, [undefined]);
});

test("events sent to logs, OpenTelemetry and Sentry leave out input and result by default", async () => {
  const secret = "4111 1111 1111 1111";
  const recorded = [];
  const tracer = {
    startSpan(name, options) {
      recorded.push(name, options);
      return {
        setAttributes: (attributes) => recorded.push(attributes),
        addEvent: (...args) => recorded.push(args),
        setStatus: (status) => recorded.push(status),
        recordException: (exception) => recorded.push(String(exception)),
        end() {},
      };
    },
  };
  const sentry = {
    addBreadcrumb: (breadcrumb) => recorded.push(breadcrumb),
    captureException: (_error, hint) => recorded.push(hint),
  };
  const events = createMutationEventStore({
    sinks: [createOpenTelemetrySink({ tracer }), createSentrySink({ sentry })],
  });
  const flow = createFlow({ name: "pay", action: async (input) => ({ charged: input.card }) });

  await runFlow(flow, { card: secret }, { events });

  for (const event of events.getEvents()) {
    assert.equal(JSON.stringify(serializeMutationEvent(event)).includes(secret), false);
  }
  assert.equal(JSON.stringify(recorded).includes(secret), false);
});

// The sources ship too, so the source maps and declaration maps lead to them;
// tests and fixtures do not.
const ALLOWED_PACKAGE_FILES = /^(package\.json|README\.md|LICENSE|dist\/.+\.(js|d\.ts|js\.map|d\.ts\.map)|src\/.+\.tsx?)$/;
const TEST_FILES = /(\.test\.|\.spec\.|__tests__|fixtures?\/)/;

for (const pkg of ["mutaflow", "devtools", "testkit", "eslint-plugin"]) {
  test(`the published ${pkg} package contains only built code, its sources, docs and the license`, () => {
    const cwd = join(root, "packages", pkg);
    const output = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--dry-run", "--json"], {
      cwd,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    // npm 10 and 11 print an array of packs, npm 12 an object keyed by package name.
    const parsed = JSON.parse(output);
    const pack = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
    assert.ok(pack?.files, `unexpected npm pack output: ${output.slice(0, 200)}`);
    const files = pack.files.map((file) => file.path.replace(/\\/g, "/"));

    assert.ok(files.length > 0);
    for (const file of files) {
      assert.match(file, ALLOWED_PACKAGE_FILES, `unexpected file in the package: ${file}`);
      assert.doesNotMatch(file, TEST_FILES, `a test file in the package: ${file}`);
    }

    // Every source of every map is in the package: debuggers and "go to
    // definition" open it instead of warning about a missing file.
    const shipped = new Set(files);
    const maps = files.filter((file) => file.endsWith(".map"));
    assert.ok(maps.length > 0);
    for (const map of maps) {
      const { sources } = JSON.parse(readFileSync(join(cwd, map), "utf8"));
      for (const source of sources) {
        const resolved = posix.normalize(posix.join(posix.dirname(map), source));
        assert.ok(shipped.has(resolved), `${map} points to ${source}, which is not in the package`);
      }
    }
  });
}

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

test("the built code does not evaluate strings as code or read secrets from the environment", () => {
  const forbidden = [
    [/\beval\s*\(/, "eval("],
    [/\bnew\s+Function\s*\(/, "new Function("],
    [/process\.env\b/, "process.env"],
    [/\bchild_process\b/, "child_process"],
    [/dangerouslySetInnerHTML/, "dangerouslySetInnerHTML"],
  ];

  for (const pkg of ["mutaflow", "devtools", "testkit", "eslint-plugin"]) {
    const dist = join(root, "packages", pkg, "dist");
    for (const file of listFiles(dist).filter((path) => path.endsWith(".js"))) {
      const source = readFileSync(file, "utf8");
      for (const [pattern, label] of forbidden) {
        assert.equal(pattern.test(source), false, `${label} in ${relative(root, file)}`);
      }
    }
  }
});

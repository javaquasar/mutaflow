// React Native and Expo: no navigator.locks, no BroadcastChannel, no
// IndexedDB and no `online` event. The outbox keeps entries in AsyncStorage
// or MMKV and flushes when NetInfo reports the network back or the app
// returns to the foreground.
import test, { describe } from "node:test";
import assert from "node:assert/strict";

// As on Hermes: none of the browser APIs the web build would use.
for (const name of ["BroadcastChannel", "indexedDB", "addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, name, { value: undefined, configurable: true, writable: true });
}
// React Native's navigator: no Web Locks (Node 24 has them).
Object.defineProperty(globalThis, "navigator", { value: { product: "ReactNative" }, configurable: true, writable: true });

const { createFlow, createResourceStore, runFlow } = await import("../packages/mutaflow/dist/index.js");
const { createMutationOutbox } = await import("../packages/mutaflow/dist/outbox.js");
const { appStateTrigger, createAsyncStorageOutboxStorage, createMmkvOutboxStorage, netInfoTrigger } =
  await import("../packages/mutaflow/dist/react-native.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** AsyncStorage: async, string values; getMany (v3), multiGet (v1, v2) or neither. */
function createAsyncStorage({ multiGet = true, getMany = false } = {}) {
  const data = new Map();
  const storage = {
    data,
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      data.set(key, value);
    },
    removeItem: async (key) => {
      data.delete(key);
    },
    getAllKeys: async () => [...data.keys()],
  };
  if (multiGet) storage.multiGet = async (keys) => keys.map((key) => [key, data.get(key) ?? null]);
  if (getMany) storage.getMany = async (keys) => Object.fromEntries(keys.map((key) => [key, data.get(key) ?? null]));
  return storage;
}

/** MMKV: synchronous; v4 has `remove`, v2 and v3 `delete`. */
function createMmkv(version) {
  const data = new Map();
  const mmkv = { data, getString: (key) => data.get(key), set: (key, value) => data.set(key, value), getAllKeys: () => [...data.keys()] };
  if (version >= 4) mmkv.remove = (key) => data.delete(key);
  else mmkv.delete = (key) => data.delete(key);
  return mmkv;
}

const entry = (mutationId, input = { title: mutationId }) => ({
  mutationId,
  flowName: "saveNote",
  flowId: `f-${mutationId}`,
  input,
  attempts: 1,
  createdAt: 1,
  notBefore: 0,
  nextAttemptAt: 0,
});

const storages = [
  ["AsyncStorage 3 (getMany)", () => createAsyncStorage({ multiGet: false, getMany: true })],
  ["AsyncStorage 2 (multiGet)", () => createAsyncStorage()],
  ["AsyncStorage without multiGet", () => createAsyncStorage({ multiGet: false })],
  ["MMKV v3", () => createMmkv(3)],
  ["MMKV v4", () => createMmkv(4)],
];

for (const [name, create] of storages) {
  describe(`outbox storage in ${name}`, () => {
    const open = (backend, prefix) =>
      name.startsWith("MMKV") ? createMmkvOutboxStorage(backend, { prefix }) : createAsyncStorageOutboxStorage(backend, { prefix });

    test("puts, lists, replaces and deletes entries", async () => {
      const backend = create();
      const storage = open(backend);
      await storage.put(entry("m-1"));
      await storage.put(entry("m-2"));
      await storage.put({ ...entry("m-1"), attempts: 2 });

      const listed = (await storage.list()).sort((a, b) => a.mutationId.localeCompare(b.mutationId));
      assert.deepEqual(
        listed.map((item) => [item.mutationId, item.attempts]),
        [
          ["m-1", 2],
          ["m-2", 1],
        ],
      );
      await storage.delete("m-1");
      assert.deepEqual(
        (await storage.list()).map((item) => item.mutationId),
        ["m-2"],
      );
    });

    test("keeps to its prefix, and skips a damaged entry", async () => {
      const backend = create();
      const notes = open(backend, "notes:");
      const tasks = open(backend, "tasks:");
      await notes.put(entry("n-1"));
      await tasks.put(entry("t-1"));
      backend.data.set("unrelated", "{}");
      backend.data.set("notes:broken", "{not json");

      assert.deepEqual(
        (await notes.list()).map((item) => item.mutationId),
        ["n-1"],
      );
      assert.deepEqual(
        (await tasks.list()).map((item) => item.mutationId),
        ["t-1"],
      );
    });
  });
}

/** NetInfo: listeners get the current state at once, then every change. */
function createNetInfo(state) {
  const listeners = new Set();
  return {
    set(next) {
      state = next;
      for (const listener of listeners) listener(state);
    },
    addEventListener(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    listeners,
  };
}

function createAppState() {
  const listeners = new Set();
  return {
    set(state) {
      for (const listener of listeners) listener(state);
    },
    addEventListener(type, listener) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    listeners,
  };
}

test("netInfoTrigger flushes when the device comes back online, not on the first report", () => {
  const netInfo = createNetInfo({ isConnected: true, isInternetReachable: true });
  let flushes = 0;
  const stop = netInfoTrigger(netInfo)(() => {
    flushes += 1;
  });

  assert.equal(flushes, 0, "already online when it started: start() flushes anyway");
  netInfo.set({ isConnected: true, isInternetReachable: false }); // wifi without internet
  netInfo.set({ isConnected: true, isInternetReachable: true });
  assert.equal(flushes, 1);
  netInfo.set({ isConnected: true, isInternetReachable: null }); // not known yet: still online
  assert.equal(flushes, 1);
  netInfo.set({ isConnected: false, isInternetReachable: false });
  netInfo.set({ isConnected: true, isInternetReachable: null });
  assert.equal(flushes, 2);

  stop();
  assert.equal(netInfo.listeners.size, 0);
});

test("appStateTrigger flushes when the app returns to the foreground", () => {
  const appState = createAppState();
  let flushes = 0;
  const stop = appStateTrigger(appState)(() => {
    flushes += 1;
  });
  appState.set("background");
  appState.set("active");
  assert.equal(flushes, 1);
  stop();
  assert.equal(appState.listeners.size, 0);
});

test("offline, the app restarts, the network comes back: the change is sent once, and stays on screen until then", async () => {
  const asyncStorage = createAsyncStorage();
  const server = { online: false, saved: [] };
  const saveNote = createFlow({
    name: "saveNote",
    action: async (input) => {
      if (!server.online) throw new TypeError("Network request failed"); // React Native's fetch error
      server.saved.push(input.title);
      return input;
    },
    optimistic: { target: "notes", apply: (notes, input) => [...notes, input] },
  });

  // First launch: offline.
  let store = createResourceStore({ notes: [] });
  let outbox = createMutationOutbox({ storage: createAsyncStorageOutboxStorage(asyncStorage), flows: [saveNote], store });
  const run = await runFlow(saveNote, { title: "Buy milk" }, { store, outbox });
  assert.equal(run.queued, true);
  assert.deepEqual(store.get("notes"), [{ title: "Buy milk" }]);
  const entryKeys = () => [...asyncStorage.data.keys()].filter((key) => !key.endsWith("#index"));
  assert.equal(entryKeys().length, 1);

  // The app is killed and opened again, still offline.
  store = createResourceStore({ notes: [] });
  outbox = createMutationOutbox({ storage: createAsyncStorageOutboxStorage(asyncStorage), flows: [saveNote], store });
  const netInfo = createNetInfo({ isConnected: false, isInternetReachable: false });
  const appState = createAppState();
  const stop = outbox.start({ intervalMs: 60_000, triggers: [netInfoTrigger(netInfo), appStateTrigger(appState)] });
  await sleep(10);
  assert.deepEqual(store.get("notes"), [{ title: "Buy milk" }], "shown again from the stored entry");
  assert.deepEqual(server.saved, []);

  server.online = true;
  netInfo.set({ isConnected: true, isInternetReachable: true });
  await sleep(20);
  appState.set("active"); // a flush with nothing left to send
  await sleep(10);
  stop();

  assert.deepEqual(server.saved, ["Buy milk"]);
  assert.deepEqual(entryKeys(), []);
  assert.equal(asyncStorage.data.get("mutaflow:outbox:#index"), "[]");
  assert.deepEqual(store.get("notes"), [{ title: "Buy milk" }]);
  assert.equal(netInfo.listeners.size, 0, "stop() removes the triggers");
});

test("without crypto (Hermes without a polyfill), mutation ids still work and a warning says how to fix it, once", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const warn = console.warn;
  const warnings = [];
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
  console.warn = (message) => warnings.push(String(message));
  try {
    const ids = [];
    const flow = createFlow({
      name: "saveNote",
      action: async (_, context) => {
        ids.push(context.mutationId);
        return {};
      },
    });
    await runFlow(flow, {});
    await runFlow(flow, {});

    assert.equal(new Set(ids).size, 2);
    assert.ok(ids.every((id) => /^[0-9a-f]{32}$/.test(id)));
    assert.equal(warnings.filter((message) => message.includes("react-native-get-random-values")).length, 1);
  } finally {
    console.warn = warn;
    Object.defineProperty(globalThis, "crypto", descriptor);
  }
});

describe("the AsyncStorage outbox keeps an index of its entries", () => {
  test("reading it does not list every key of the app", async () => {
    const backend = createAsyncStorage({ multiGet: false, getMany: true });
    let listings = 0;
    const getAllKeys = backend.getAllKeys;
    backend.getAllKeys = async () => {
      listings += 1;
      return getAllKeys();
    };
    for (let i = 0; i < 50; i += 1) backend.data.set(`app:${i}`, "x");

    const storage = createAsyncStorageOutboxStorage(backend);
    await storage.put(entry("m-1"));
    await storage.put(entry("m-2"));
    await storage.list();
    await storage.list();
    assert.equal(listings, 1, "once, to build the index the first time");

    // Another launch reads the index it left.
    listings = 0;
    const again = createAsyncStorageOutboxStorage(backend);
    assert.deepEqual((await again.list()).map((item) => item.mutationId).sort(), ["m-1", "m-2"]);
    assert.equal(listings, 0);
  });

  test("puts at the same time all end up in the index", async () => {
    const backend = createAsyncStorage();
    const storage = createAsyncStorageOutboxStorage(backend);
    await Promise.all(Array.from({ length: 10 }, (_, i) => storage.put(entry(`m-${i}`))));
    await Promise.all([storage.delete("m-3"), storage.delete("m-7"), storage.put(entry("m-10"))]);

    const fresh = createAsyncStorageOutboxStorage(backend);
    assert.equal((await fresh.list()).length, 9);
  });

  test("a crash between the index and the entry leaves nothing broken, and a damaged index is rebuilt", async () => {
    const backend = createAsyncStorage();
    const storage = createAsyncStorageOutboxStorage(backend);
    await storage.put(entry("m-1"));
    // The app died after writing the index for m-2 but before its entry.
    backend.data.set("mutaflow:outbox:#index", JSON.stringify(["m-1", "m-2"]));
    assert.deepEqual(
      (await createAsyncStorageOutboxStorage(backend).list()).map((item) => item.mutationId),
      ["m-1"],
    );

    backend.data.set("mutaflow:outbox:#index", "{oops");
    assert.deepEqual(
      (await createAsyncStorageOutboxStorage(backend).list()).map((item) => item.mutationId),
      ["m-1"],
    );
    assert.deepEqual(JSON.parse(backend.data.get("mutaflow:outbox:#index")), ["m-1"]);
  });
});

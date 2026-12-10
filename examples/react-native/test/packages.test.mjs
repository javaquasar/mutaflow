// mutaflow/react-native against the real packages: the in-memory mocks that
// AsyncStorage 3 and MMKV 4 ship for tests, with the outbox from the built
// mutaflow. As on Hermes: no navigator.locks, BroadcastChannel or IndexedDB.
//
//   npm run build (repository root), then: npm test
import test from "node:test";
import assert from "node:assert/strict";

for (const name of ["BroadcastChannel", "indexedDB", "addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, name, { value: undefined, configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: { product: "ReactNative" }, configurable: true, writable: true });

const { createAsyncStorage } = await import("@react-native-async-storage/async-storage/jest");
const { createMockMMKV } = await import("react-native-mmkv/lib/createMMKV/createMockMMKV.js");
const { createFlow, createResourceStore, runFlow } = await import("../../../packages/mutaflow/dist/index.js");
const { createMutationOutbox } = await import("../../../packages/mutaflow/dist/outbox.js");
const { createAsyncStorageOutboxStorage, createMmkvOutboxStorage } = await import("../../../packages/mutaflow/dist/react-native.js");

const backends = [
  ["AsyncStorage 3", (name) => createAsyncStorageOutboxStorage(createAsyncStorage(name)), (name) => createAsyncStorage(name)],
  [
    "MMKV 4",
    (name) => createMmkvOutboxStorage(mmkvs.get(name) ?? mmkvs.set(name, createMockMMKV({ id: name })).get(name)),
    (name) => mmkvs.get(name),
  ],
];
const mmkvs = new Map();

for (const [name, open, raw] of backends) {
  test(`${name}: a change made offline survives a restart and is sent once`, async () => {
    const db = `${name}-${Math.random()}`;
    const server = { online: false, saved: [] };
    const saveNote = createFlow({
      name: "saveNote",
      action: async (input) => {
        if (!server.online) throw new TypeError("Network request failed");
        server.saved.push(input.title);
        return input;
      },
      optimistic: { target: "notes", apply: (notes, input) => [...notes, input] },
    });

    let store = createResourceStore({ notes: [] });
    let outbox = createMutationOutbox({ storage: open(db), flows: [saveNote], store });
    assert.equal((await runFlow(saveNote, { title: "Buy milk" }, { store, outbox })).queued, true);
    // Something else of the app in the same storage is left alone.
    const backend = raw(db);
    if (backend.setItem) await backend.setItem("settings", "{}");
    else backend.set("settings", "{}");

    // Restart.
    store = createResourceStore({ notes: [] });
    outbox = createMutationOutbox({ storage: open(db), flows: [saveNote], store });
    assert.equal((await outbox.refresh()).length, 1);
    assert.deepEqual(store.get("notes"), [{ title: "Buy milk" }]);

    server.online = true;
    await outbox.flush({ force: true });
    assert.deepEqual(server.saved, ["Buy milk"]);
    assert.deepEqual(await outbox.refresh(), []);
    assert.ok((await backend.getAllKeys()).includes("settings"), "the app's own keys are left alone");
  });
}

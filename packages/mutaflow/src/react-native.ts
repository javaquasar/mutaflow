/**
 * React Native and Expo: outbox storage in AsyncStorage or MMKV, and flushing
 * when the network comes back (NetInfo) or the app returns to the foreground
 * (AppState). The rest of mutaflow runs on React Native as it is: without
 * `navigator.locks` the outbox and cross-tab concurrency work within the app,
 * which is one "tab". This module imports nothing from React Native: pass the
 * modules in.
 *
 * ```ts
 * import AsyncStorage from "@react-native-async-storage/async-storage";
 * import NetInfo from "@react-native-community/netinfo";
 * import { AppState } from "react-native";
 *
 * export const outbox = createMutationOutbox({ storage: createAsyncStorageOutboxStorage(AsyncStorage), flows, store });
 * outbox.start({ triggers: [netInfoTrigger(NetInfo), appStateTrigger(AppState)] });
 * ```
 */
import type { OutboxEntry, OutboxStorage, OutboxTrigger } from "./outbox.js";

export type { OutboxEntry, OutboxStorage, OutboxTrigger } from "./outbox.js";

/**
 * The part of AsyncStorage (`@react-native-async-storage/async-storage`) the
 * outbox uses: v3 (`getMany`) or v1 and v2 (`multiGet`).
 */
export type AsyncStorageLike = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  getAllKeys(): Promise<readonly string[]>;
  /** v3. */
  getMany?(keys: string[]): Promise<Record<string, string | null>>;
  /** v1 and v2. */
  multiGet?(keys: readonly string[]): Promise<readonly (readonly [string, string | null])[]>;
};

/** Reads many keys in one call where the storage can. */
async function readMany(storage: AsyncStorageLike, keys: string[]): Promise<(string | null)[]> {
  if (storage.getMany) {
    const values = await storage.getMany(keys);
    return keys.map((key) => values[key] ?? null);
  }
  if (storage.multiGet) {
    return (await storage.multiGet(keys)).map(([, value]) => value);
  }
  return Promise.all(keys.map((key) => storage.getItem(key)));
}

export type KeyValueOutboxOptions = {
  /** Keys start with this. Default: `mutaflow:outbox:`. Use one per outbox `name`. */
  prefix?: string;
};

function parseEntry(text: string | null | undefined): OutboxEntry[] {
  if (!text) return [];
  try {
    const entry = JSON.parse(text) as OutboxEntry;
    return entry && typeof entry.mutationId === "string" ? [entry] : [];
  } catch {
    return []; // A damaged entry is skipped rather than blocking the others.
  }
}

/**
 * Outbox entries in AsyncStorage, one key per entry, so they survive the app
 * being closed. Inputs must be JSON: plain objects, arrays, strings, numbers.
 *
 * The ids of the entries are kept under one more key (`<prefix>#index`), so
 * reading the outbox does not list every key of the app. The index is
 * written before an entry and cleared after it, so a crash in between leaves
 * at most an id without an entry, which is skipped.
 */
export function createAsyncStorageOutboxStorage(storage: AsyncStorageLike, options: KeyValueOutboxOptions = {}): OutboxStorage {
  const prefix = options.prefix ?? "mutaflow:outbox:";
  const indexKey = `${prefix}#index`;
  let index: Promise<string[]> | undefined;
  // Index changes one after another: two puts must not both write a stale copy.
  let writes: Promise<unknown> = Promise.resolve();

  const loadIndex = async (): Promise<string[]> => {
    const text = await storage.getItem(indexKey);
    if (text !== null) {
      try {
        const ids = JSON.parse(text) as unknown;
        if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === "string");
      } catch {
        // Damaged: rebuilt below.
      }
    }

    // No index yet (entries written before there was one) or a damaged one: list the keys once.
    const ids = (await storage.getAllKeys())
      .filter((key) => key.startsWith(prefix) && key !== indexKey)
      .map((key) => key.slice(prefix.length));
    await storage.setItem(indexKey, JSON.stringify(ids));
    return ids;
  };
  const ids = () =>
    (index ??= loadIndex().catch((error: unknown) => {
      index = undefined;
      throw error;
    }));

  const changeIndex = (change: (ids: string[]) => string[] | undefined) => {
    const next = writes.then(async () => {
      const current = await ids();
      const changed = change(current);
      if (!changed) return;
      index = Promise.resolve(changed);
      await storage.setItem(indexKey, JSON.stringify(changed));
    });
    writes = next.catch(() => {});
    return next;
  };

  return {
    async list() {
      await writes;
      const known = await ids();
      if (known.length === 0) return [];
      return (
        await readMany(
          storage,
          known.map((id) => prefix + id),
        )
      ).flatMap(parseEntry);
    },
    async put(entry) {
      await changeIndex((current) => (current.includes(entry.mutationId) ? undefined : [...current, entry.mutationId]));
      await storage.setItem(prefix + entry.mutationId, JSON.stringify(entry));
    },
    async delete(mutationId) {
      await storage.removeItem(prefix + mutationId);
      await changeIndex((current) => (current.includes(mutationId) ? current.filter((id) => id !== mutationId) : undefined));
    },
  };
}

/** The part of an MMKV instance (`react-native-mmkv`) the outbox uses; `remove` (v4) or `delete` (v2, v3). */
export type MmkvLike = {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  getAllKeys(): string[];
  remove?(key: string): unknown;
  delete?(key: string): unknown;
};

/** Outbox entries in MMKV: synchronous and fast, one key per entry. */
export function createMmkvOutboxStorage(mmkv: MmkvLike, options: KeyValueOutboxOptions = {}): OutboxStorage {
  const prefix = options.prefix ?? "mutaflow:outbox:";
  const remove = (key: string) => {
    if (mmkv.remove) mmkv.remove(key);
    else mmkv.delete?.(key);
  };

  return {
    list: () =>
      mmkv
        .getAllKeys()
        .filter((key) => key.startsWith(prefix))
        .flatMap((key) => parseEntry(mmkv.getString(key))),
    put: (entry) => mmkv.set(prefix + entry.mutationId, JSON.stringify(entry)),
    delete: (mutationId) => remove(prefix + mutationId),
  };
}

/** The part of NetInfo (`@react-native-community/netinfo`) the trigger uses. */
export type NetInfoLike = {
  addEventListener(listener: (state: { isConnected: boolean | null; isInternetReachable?: boolean | null }) => void): () => void;
};

/**
 * Flushes when the device goes from offline to online. "Online" is connected
 * with the internet not known to be unreachable.
 */
export function netInfoTrigger(netInfo: NetInfoLike): OutboxTrigger {
  return (flush) => {
    let online: boolean | undefined;
    return netInfo.addEventListener((state) => {
      const now = state.isConnected === true && state.isInternetReachable !== false;
      // The first report only says where we are; flush on the change to online.
      if (now && online === false) flush();
      online = now;
    });
  };
}

/** The part of React Native's `AppState` the trigger uses. */
export type AppStateLike = {
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void };
};

/** Flushes when the app returns to the foreground: timers do not run in the background. */
export function appStateTrigger(appState: AppStateLike): OutboxTrigger {
  return (flush) => {
    const subscription = appState.addEventListener("change", (state) => {
      if (state === "active") flush();
    });
    return () => subscription.remove();
  };
}

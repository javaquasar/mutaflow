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
 */
export function createAsyncStorageOutboxStorage(storage: AsyncStorageLike, options: KeyValueOutboxOptions = {}): OutboxStorage {
  const prefix = options.prefix ?? "mutaflow:outbox:";

  return {
    async list() {
      const keys = (await storage.getAllKeys()).filter((key) => key.startsWith(prefix));
      if (keys.length === 0) return [];
      return (await readMany(storage, keys)).flatMap(parseEntry);
    },
    put: (entry) => storage.setItem(prefix + entry.mutationId, JSON.stringify(entry)),
    delete: (mutationId) => storage.removeItem(prefix + mutationId),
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
    list: () => mmkv.getAllKeys().filter((key) => key.startsWith(prefix)).flatMap((key) => parseEntry(mmkv.getString(key))),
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

import type { LockManagerLike } from "../types.js";

export type LockHandle = {
  release(): void;
};

/** The browser's lock manager (`navigator.locks`), if there is one. */
export function defaultLockManager(): LockManagerLike | undefined {
  const navigatorLike = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator;
  const locks = navigatorLike?.locks;
  return locks && typeof locks.request === "function" ? locks : undefined;
}

/**
 * Takes a Web Lock and keeps it until `release()`. Resolves with `null` when
 * `ifAvailable` is set and another holder (in any tab) has the lock, and
 * rejects with an AbortError when the signal aborts while waiting.
 */
export function acquireLock(
  locks: LockManagerLike,
  name: string,
  options: { ifAvailable?: boolean; signal?: AbortSignal } = {},
): Promise<LockHandle | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });

    const request = locks.request(
      name,
      {
        mode: "exclusive",
        ...(options.ifAvailable ? { ifAvailable: true } : {}),
        ...(options.signal && !options.ifAvailable ? { signal: options.signal } : {}),
      },
      (lock) => {
        settled = true;

        if (!lock) {
          resolve(null);
          return undefined;
        }

        resolve({ release });
        // The lock is held until this promise settles.
        return held;
      },
    );

    request.catch((error: unknown) => {
      if (!settled) {
        reject(error);
      }
    });
  });
}

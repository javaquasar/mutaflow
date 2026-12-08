// The Web Locks API (`navigator.locks`) came to Node in 24.5. On older Node,
// the tests that coordinate "tabs" get this stand-in: exclusive locks within
// the process, with `ifAvailable` and `signal`, which is all mutaflow asks of it.
function abortError() {
  return new DOMException("The lock request was aborted.", "AbortError");
}

export function createMemoryLockManager() {
  const locks = new Map(); // name -> { held: boolean, waiting: Array<() => void> }

  const stateOf = (name) => {
    let state = locks.get(name);
    if (!state) {
      state = { held: false, waiting: [] };
      locks.set(name, state);
    }
    return state;
  };

  const release = (name) => {
    const state = stateOf(name);
    state.held = false;
    const next = state.waiting.shift();
    if (next) next();
  };

  return {
    request(name, options, callback) {
      const state = stateOf(name);

      if (options.ifAvailable && state.held) {
        return Promise.resolve().then(() => callback(null));
      }

      if (options.signal?.aborted) {
        return Promise.reject(abortError());
      }

      return new Promise((resolve, reject) => {
        const grant = () => {
          options.signal?.removeEventListener("abort", onAbort);
          state.held = true;
          Promise.resolve()
            .then(() => callback({ name, mode: "exclusive" }))
            .then(resolve, reject)
            .finally(() => release(name));
        };
        const onAbort = () => {
          const index = state.waiting.indexOf(grant);
          if (index !== -1) {
            state.waiting.splice(index, 1);
            reject(abortError());
          }
        };

        options.signal?.addEventListener("abort", onAbort, { once: true });

        if (state.held) {
          state.waiting.push(grant);
        } else {
          grant();
        }
      });
    },
  };
}

if (typeof globalThis.navigator?.locks?.request !== "function") {
  const locks = createMemoryLockManager();

  if (globalThis.navigator) {
    Object.defineProperty(globalThis.navigator, "locks", { value: locks, configurable: true });
  } else {
    Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true });
  }
}

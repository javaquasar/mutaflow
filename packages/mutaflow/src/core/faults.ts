import { conflictFailure, type ActionFailure } from "./actionFailure.js";

/**
 * Fault injection for development: makes the actions of a flow slow, offline,
 * failing with a server error, losing their answer, or answering with a
 * conflict, to see how the screen behaves without a broken server. Devtools
 * has a panel for it (`FaultInjectionPanel`). Not for production builds.
 */

export type Fault = {
  /** Waits this long before the action is called. */
  latencyMs?: number;
  /** Fails as if the network were down; the action is not called. */
  offline?: boolean;
  /** Fails as a server error with this HTTP status (e.g. 500); the action is not called. */
  serverError?: number;
  /** Calls the action, so the server saves the change, then fails as if the answer was lost. */
  lostResponse?: boolean;
  /** Answers with a conflict (`conflictFailure`); the action is not called. */
  conflict?: boolean | { currentVersion: string | number | null; current?: unknown };
  /** The chance that an attempt gets the fault, 0 to 1. Default: 1. */
  probability?: number;
  /** How many attempts get the fault; then it is removed. Default: every attempt. */
  times?: number;
};

/** The error of an injected fault that has no answer: the flow retries it and an outbox queues it. */
export class InjectedFaultError extends Error {
  readonly fault: "offline" | "server-error" | "lost-response";
  readonly status?: number;

  constructor(fault: InjectedFaultError["fault"], message: string, status?: number) {
    super(message);
    this.name = "InjectedFaultError";
    this.fault = fault;
    if (status !== undefined) {
      this.status = status;
    }
  }
}

export type FaultInjector = {
  /** Sets the fault for a flow, by flow name; `"*"` applies to every flow without its own. */
  set(flowName: string, fault: Fault): void;
  /** Removes the fault of a flow. */
  remove(flowName: string): void;
  clear(): void;
  get(flowName: string): Fault | undefined;
  list(): Array<{ flowName: string; fault: Fault }>;
  /** Called when the faults change, e.g. by a devtools panel. */
  subscribe(listener: () => void): () => void;
  /** Calls an action with the fault of its flow, if any. `runFlow` calls this for every attempt. */
  call<T>(flowName: string, action: () => Promise<T>, signal?: AbortSignal): Promise<T | ActionFailure<any>>;
};

export type FaultInjectorOptions = {
  /** A random source, for `probability`. Default: `Math.random`. */
  random?: () => number;
};

function abortError() {
  const error = new Error("Mutation cancelled");
  error.name = "AbortError";
  return error;
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Creates a fault injector. Pass it to `runFlow` / `useFlow` as `faults`, or
 * install it for every run of the page with `installFaultInjector`:
 *
 * ```ts
 * // In development builds only, behind your bundler's development flag:
 * installFaultInjector(faults);
 * faults.set("renameTodo", { latencyMs: 2000, lostResponse: true });
 * ```
 */
export function createFaultInjector(options: FaultInjectorOptions = {}): FaultInjector {
  const random = options.random ?? Math.random;
  const faults = new Map<string, Fault>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const injector: FaultInjector = {
    set(flowName, fault) {
      faults.set(flowName, { ...fault });
      changed();
    },
    remove(flowName) {
      if (faults.delete(flowName)) {
        changed();
      }
    },
    clear() {
      faults.clear();
      changed();
    },
    get(flowName) {
      return faults.get(flowName) ?? faults.get("*");
    },
    list() {
      return [...faults].map(([flowName, fault]) => ({ flowName, fault: { ...fault } }));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async call(flowName, action, signal) {
      const key = faults.has(flowName) ? flowName : "*";
      const fault = faults.get(key);

      if (!fault || (fault.probability !== undefined && random() >= fault.probability)) {
        return action();
      }

      if (fault.times !== undefined) {
        const left = fault.times - 1;
        if (left <= 0) {
          faults.delete(key);
        } else {
          faults.set(key, { ...fault, times: left });
        }
        changed();
      }

      if (fault.latencyMs) {
        await wait(fault.latencyMs, signal);
      }

      if (fault.offline) {
        throw new InjectedFaultError("offline", "Injected fault: the network is offline.");
      }

      if (fault.serverError) {
        throw new InjectedFaultError("server-error", `Injected fault: the server answered ${fault.serverError}.`, fault.serverError);
      }

      if (fault.conflict) {
        const conflict = fault.conflict === true ? { currentVersion: null as string | number | null } : fault.conflict;
        return conflictFailure({
          expectedVersion: null,
          currentVersion: conflict.currentVersion,
          ...("current" in conflict && conflict.current !== undefined ? { current: conflict.current } : {}),
        });
      }

      const result = await action();

      if (fault.lostResponse) {
        throw new InjectedFaultError("lost-response", "Injected fault: the answer was lost after the server saved the change.");
      }

      return result;
    },
  };

  return injector;
}

let installed: FaultInjector | undefined;

/** Applies an injector to every run that does not pass `faults` itself. Returns a function that uninstalls it. */
export function installFaultInjector(injector: FaultInjector): () => void {
  installed = injector;
  return () => {
    if (installed === injector) {
      installed = undefined;
    }
  };
}

/**
 * The injector `installFaultInjector` installed, if any.
 *
 * @deprecated since 0.8: use the injector you passed to installFaultInjector. Removed from the public API in 1.0.
 */
export function getInstalledFaultInjector(): FaultInjector | undefined {
  return installed;
}

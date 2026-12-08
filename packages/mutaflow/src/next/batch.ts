import type { ServerActionContext } from "./adapters.js";

/** One call in a batch: the name of the action, its input and the flow context. */
export type BatchItem = {
  name: string;
  input: unknown;
  context?: ServerActionContext;
};

/** The answer to one call: the action's return value (a result or an `ActionFailure`), or an error without details. */
export type BatchItemResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string };

export type BatchAction = (items: BatchItem[]) => Promise<BatchItemResult[]>;

/** A call that could not be answered within the batch: the flow may retry it. */
export class BatchCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BatchCallError";
  }
}

export type ActionBatcherOptions = {
  /** How long to collect calls before sending them. Default: 0 (calls made in the same tick). */
  delayMs?: number;
  /** Sends at once when this many calls are collected. Default: 25. */
  maxSize?: number;
};

export type ActionBatcher = {
  /** The action of one mutation, for `mutation.client(...)` or `createFlow({ action })`. */
  action<TInput, TResult>(name: string): (input: TInput, context?: ServerActionContext) => Promise<TResult>;
  /** Sends the collected calls now. */
  flush(): Promise<void>;
};

type Pending = BatchItem & { resolve: (value: unknown) => void; reject: (error: unknown) => void };

/**
 * Sends the calls of several mutations made at about the same time in one
 * server action call, instead of one request each. Next.js sends the server
 * actions of a page one after another, so ten quick changes are ten round
 * trips; batched, they are one.
 *
 * ```ts
 * // app/actions.ts
 * "use server";
 * export const todoBatch = createBatchAction({ renameTodo: renameTodoAction, toggleTodo: toggleTodoAction });
 *
 * // lib/flows.ts ("use client")
 * const batcher = createActionBatcher(todoBatch, { delayMs: 20 });
 * export const renameTodoFlow = renameTodo.client(batcher.action("renameTodo"));
 * export const toggleTodoFlow = toggleTodo.client(batcher.action("toggleTodo"));
 * ```
 *
 * Each call keeps its own mutation id, so idempotency and retries work per
 * call. A call whose action threw on the server rejects with
 * `BatchCallError`; a batch that did not reach the server rejects every call.
 */
export function createActionBatcher(batchAction: BatchAction, options: ActionBatcherOptions = {}): ActionBatcher {
  const delayMs = options.delayMs ?? 0;
  const maxSize = options.maxSize ?? 25;
  let pending: Pending[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function send() {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }

    const items = pending;
    pending = [];

    if (items.length === 0) {
      return;
    }

    let results: BatchItemResult[];

    try {
      results = await batchAction(items.map(({ name, input, context }) => ({ name, input, ...(context ? { context } : {}) })));
    } catch (error) {
      for (const item of items) {
        item.reject(error);
      }
      return;
    }

    items.forEach((item, index) => {
      const result = results?.[index];

      if (!result) {
        item.reject(new BatchCallError(`The batch has no answer for ${item.name}.`));
      } else if (result.ok) {
        item.resolve(result.value);
      } else {
        item.reject(new BatchCallError(result.error));
      }
    });
  }

  return {
    action<TInput, TResult>(name: string) {
      return (input: TInput, context?: ServerActionContext) =>
        new Promise<TResult>((resolve, reject) => {
          pending.push({
            name,
            input,
            ...(context ? { context } : {}),
            resolve: resolve as (value: unknown) => void,
            reject,
          });

          if (pending.length >= maxSize) {
            void send();
          } else {
            timer ??= setTimeout(() => void send(), delayMs);
          }
        });
    },

    flush: send,
  };
}

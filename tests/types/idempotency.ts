// Type-level tests: idempotency options and the server action context.
import { defineMutation } from "mutaflow/next";
import { createMemoryIdempotencyStore, createMutationAction, withFlowContract, type IdempotencyStore } from "mutaflow/next/server";

type PayInput = { orderId: string; amount: number };
type Receipt = { id: string };

const pay = defineMutation<PayInput, Receipt>({ name: "pay" });
const store = createMemoryIdempotencyStore();

export const payAction = createMutationAction(
  pay,
  async (input) => ({ id: input.orderId }),
  {},
  {
    idempotency: { store, ttlMs: 60_000, scope: (input) => input.orderId, waitMs: 5_000 },
  },
);

// The action takes the context the flow forwards, and the client accepts it.
export const callWithContext = () => payAction({ orderId: "o1", amount: 5 }, { flowId: "f", mutationId: "m", attempt: 1 });
export const payFlow = pay.client(payAction);

createMutationAction(
  pay,
  async (input) => ({ id: input.orderId }),
  {},
  {
    // @ts-expect-error scope reads the mutation input
    idempotency: { store, scope: (input) => input.missing },
  },
);

// @ts-expect-error a store is required
withFlowContract({}, async (input: PayInput) => input, {}, { idempotency: { ttlMs: 1 } });

// A store over another backend implements four methods.
export const redisLike: IdempotencyStore = {
  async claim(_key, _fingerprint, _ttlMs) {
    return undefined;
  },
  async get(_key) {
    return { state: "done", fingerprint: "{}", result: null };
  },
  async complete(_key, record) {
    const result: unknown = record.result;
    void result;
  },
  async release() {},
};

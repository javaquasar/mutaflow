// Recipe: a payment. Nothing optimistic about the money: the button shows
// "Paying…", a double click (in any tab) is dropped, a lost answer is retried
// with the same mutation id and charges once, and a failure after the charge
// refunds it.
import { actionFailure, createFlow } from "mutaflow";
import { defineMutation } from "mutaflow/next";
import { createMemoryIdempotencyStore, createMutationAction } from "mutaflow/next/server";
import { createSagaRunner, defineSaga } from "mutaflow/saga";

export type PayInput = { orderId: string; amountCents: number };
export type Receipt = { orderId: string; chargeId: string };

type Gateway = {
  /** The provider's own idempotency key makes a repeated charge return the first one. */
  charge(amountCents: number, idempotencyKey: string): Promise<{ id: string } | { declined: string }>;
  refund(chargeId: string): Promise<void>;
};
type Orders = {
  reserve(orderId: string): Promise<void>;
  release(orderId: string): Promise<void>;
  markPaid(orderId: string, chargeId: string): Promise<void>;
};

// Server
export function createPayAction(gateway: Gateway, orders: Orders, idempotencyStore = createMemoryIdempotencyStore()) {
  const checkout = defineSaga<PayInput & { mutationId: string }, Receipt>({
    name: "pay",
    steps: [
      { name: "reserve", run: ({ input }) => orders.reserve(input.orderId), compensate: ({ input }) => orders.release(input.orderId) },
      {
        name: "charge",
        run: async ({ input }) => {
          const charge = await gateway.charge(input.amountCents, input.mutationId);
          return "declined" in charge ? actionFailure({ code: "card_declined", message: charge.declined }) : charge.id;
        },
        compensate: async ({ results }) => gateway.refund(results.charge as string),
      },
      {
        name: "confirm",
        run: async ({ input, results }) => {
          await orders.markPaid(input.orderId, results.charge as string);
          return { orderId: input.orderId, chargeId: results.charge as string };
        },
      },
    ],
  });
  const runCheckout = createSagaRunner(checkout);
  const pay = defineMutation<PayInput, Receipt>({ name: "pay" });

  return createMutationAction(
    pay,
    async (input, context) => {
      // The client's mutation id: the same for every retry of this payment.
      const mutationId = context?.mutationId;
      if (!mutationId) return actionFailure({ code: "precondition_required", message: "A payment needs a mutation id." });
      return runCheckout({ ...input, mutationId }, { mutationId });
    },
    { revalidateTag: () => {} },
    { idempotency: { store: idempotencyStore } },
  );
}

// Client
export function createPayFlow(payAction: (input: PayInput, context: { mutationId: string }) => Promise<unknown>) {
  return createFlow({
    name: "pay",
    action: (input: PayInput, context) => payAction(input, { mutationId: context.mutationId }) as Promise<Receipt>,
    // One payment per order at a time, across tabs; a second click is dropped.
    concurrency: { mode: "drop", key: (input: PayInput) => input.orderId, tabs: true },
  });
}

// In a component (no outbox: a payment must not be sent later, unseen):
//   const payment = useFlow(payFlow, { retries: 2 });
//   <button disabled={payment.pending} onClick={() => payment.run({ orderId, amountCents })}>{payment.pending ? "Paying…" : "Pay"}</button>
//   {getConflict... / payment.error ? <Alert>{payment.error.message}</Alert> : null}

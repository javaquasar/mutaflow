# Recipe: Payment

Nothing optimistic about money: the button shows "Paying…" until the server answers. A double click, even in another tab, is dropped. A lost answer is retried with the same mutation id and charges once. A failure after the charge refunds it.

```ts
// Server: idempotent, step by step, with compensations.
const pay = defineSaga({
  name: "pay",
  steps: [
    { name: "reserve", run: ({ input }) => orders.reserve(input.orderId), compensate: ({ input }) => orders.release(input.orderId) },
    {
      name: "charge",
      run: async ({ input }) => {
        const charge = await gateway.charge(input.amountCents, input.mutationId); // the provider's idempotency key
        return "declined" in charge ? actionFailure({ code: "card_declined", message: charge.declined }) : charge.id;
      },
      compensate: ({ results }) => gateway.refund(results.charge),
    },
    { name: "confirm", run: ({ input, results }) => orders.markPaid(input.orderId, results.charge) },
  ],
});

export const payAction = createMutationAction(payMutation, async (input, context) =>
  runCheckout({ ...input, mutationId: context?.mutationId }, { mutationId: context?.mutationId }),
  { revalidateTag }, { idempotency: { store: idempotencyStore } });

// Client: one payment per order at a time, across tabs.
export const payFlow = createFlow({
  name: "pay",
  action: payAction,
  concurrency: { mode: "drop", key: (input) => input.orderId, tabs: true },
});
```

- **Three layers of "once":** `drop` stops the second click, the idempotency store answers a retry with the saved result, and the provider's idempotency key (the mutation id) stops a second charge if the server died mid-saga.
- **A declined card** is an `actionFailure`: the reservation is released and the user sees the message. A thrown error after the charge refunds it, and the answer is code `"saga_failed"`.
- **No optimistic update and no outbox.** A payment must not look done before it is, nor be sent later without the user watching. Keep `retries` small (1–2) for lost answers.
- **In production** use a shared store: `createRedisIdempotencyStore` or `createPostgresIdempotencyStore`, and the matching saga store.

The full example is [examples/integrations/src/recipes/payment.ts](../../examples/integrations/src/recipes/payment.ts); `tests/recipes.test.mjs` runs it.

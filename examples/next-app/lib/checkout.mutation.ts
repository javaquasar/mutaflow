// Shared by the checkout server action and its client flow.
import { z } from "zod";

import { consistency, createInvalidationRegistry, defineMutation, defineTags } from "mutaflow/next";

// What should go wrong, for the demo: nothing, the card, or the last step.
export const checkoutScenarios = ["success", "decline", "confirm-fails"] as const;

export const placeOrderInput = z.object({
  checkoutId: z.string().min(1).max(100),
  scenario: z.enum(checkoutScenarios),
});

export type PlaceOrderInput = z.infer<typeof placeOrderInput>;

export type PlacedOrder = {
  orderId: string;
  chargeId: string;
};

export const checkoutInvalidation = createInvalidationRegistry({
  tags: defineTags((tags) => ({
    checkouts: {
      byId: (id: string) => tags.checkouts.byId(id),
    },
  })),
});

// The saga's own failures: out of stock (reserve) and a declined card
// (charge); a step that throws comes back as mutaflow's "saga_failed".
export const placeOrder = defineMutation<PlaceOrderInput, PlacedOrder, "out_of_stock" | "card_declined">({
  name: "placeOrderAction",
  input: placeOrderInput,
  consistency: ({ input }) => consistency.immediate({ tags: [checkoutInvalidation.tags.checkouts.byId(input.checkoutId)] }),
  // A failed saga changed data too: its undone steps put the mug back and
  // refunded the charge. Refused calls (bad input, signed out) change nothing
  // and invalidate nothing.
  invalidateOnFailure: ({ input }) => [checkoutInvalidation.tags.checkouts.byId(input.checkoutId)],
});

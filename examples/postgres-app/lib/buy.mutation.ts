// Shared by the server action and the client flow.
import { z } from "zod";

import { consistency, defineMutation, tags } from "mutaflow/next";

// What should go wrong, for the demo and the tests.
export const scenarios = ["nothing", "card-declined", "order-service-down", "server-dies-after-charge"] as const;

const buyInput = z.object({
  shopId: z.string().regex(/^[\w-]{1,60}$/),
  scenario: z.enum(scenarios),
});

export type BuyInput = z.infer<typeof buyInput>;

const purchase = z.object({ orderId: z.string() });
export type Purchase = z.infer<typeof purchase>;

export const buy = defineMutation<BuyInput, Purchase, "out_of_stock" | "card_declined">({
  name: "buy",
  input: buyInput,
  output: purchase,
  consistency: ({ input }) => consistency.immediate({ tags: [tags.shops.byId(input.shopId)] }),
  // A failed purchase changed the stock too: the item was taken and put back.
  invalidateOnFailure: ({ input }) => [tags.shops.byId(input.shopId)],
});

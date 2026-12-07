// Shared by the payment server action and its client flow.
import { z } from "zod";

import { consistency, createInvalidationRegistry, defineMutation, defineTags } from "mutaflow/next";

export const payOrderInput = z.object({
  orderId: z.string().min(1).max(100),
});

export type PayOrderInput = z.infer<typeof payOrderInput>;

export type Payment = {
  orderId: string;
  chargeId: string;
};

export const orderInvalidation = createInvalidationRegistry({
  tags: defineTags((tags) => ({
    orders: {
      byId: (id: string) => tags.orders.byId(id),
    },
  })),
});

export const payOrder = defineMutation<PayOrderInput, Payment>({
  name: "payOrderAction",
  input: payOrderInput,
  // getOrder in lib/payments.ts is cached under the same tag.
  consistency: ({ result }) => consistency.immediate({ tags: [orderInvalidation.tags.orders.byId(result.orderId)] }),
});

"use client";

import { placeOrderAction } from "../app/checkout-actions";
import { placeOrder } from "./checkout.mutation";

// One checkout at a time per checkout id: more clicks while it runs are dropped.
export const placeOrderFlow = placeOrder.client(placeOrderAction, {
  concurrency: { mode: "drop", key: (input) => input.checkoutId },
});

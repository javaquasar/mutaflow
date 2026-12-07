"use client";

import { payOrderAction } from "../app/payment-actions";
import { payOrder } from "./payments.mutation";

// "drop": while a payment for an order is in flight, more clicks on its Pay
// button are skipped on the client. Retries (see PayButton) reuse the run's
// mutation id, which the server uses as the idempotency key.
export const payOrderFlow = payOrder.client(payOrderAction, {
  concurrency: { mode: "drop", key: (input) => input.orderId },
});

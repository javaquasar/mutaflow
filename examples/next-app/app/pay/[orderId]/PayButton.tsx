"use client";

import { isFlowActionError, isMutationSkippedError } from "mutaflow";
import { useFlow } from "mutaflow/react";

import { events } from "../../../lib/client-store";
import { payOrderFlow } from "../../../lib/payment-flows";

export function PayButton({ orderId, total, paid }: { orderId: string; total: number; paid: boolean }) {
  // One retry for a request that failed on the way (a lost response): the
  // retry carries the same mutation id, so the server does not charge again.
  const pay = useFlow(payOrderFlow, { events, retries: 1 });
  const failure = isFlowActionError(pay.error)
    ? pay.error.formErrors[0]
    : pay.error && !isMutationSkippedError(pay.error)
      ? "The payment did not go through. Try again."
      : null;

  if (paid) {
    return (
      <p role="status" style={{ margin: 0, color: "#1a7f37", fontWeight: 600 }}>
        Paid
      </p>
    );
  }

  return (
    <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
      <button
        type="button"
        // Left enabled on purpose: quick clicks show the "drop" concurrency.
        onClick={() =>
          pay.run({ orderId }).catch(() => {
            // Shown from pay.error; clicks dropped while a payment runs end here too.
          })
        }
        style={{ padding: "12px 20px", borderRadius: 10, border: 0, background: "#145da0", color: "white" }}
      >
        {pay.pending ? "Paying…" : `Pay $${total.toFixed(2)}`}
      </button>
      {failure && !pay.pending ? (
        <div role="alert" style={{ color: "#d1242f", fontSize: 14 }}>
          {failure}
        </div>
      ) : null}
    </div>
  );
}

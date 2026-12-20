"use client";

import { useState } from "react";

import { getFormErrors, isMutationSkippedError } from "mutaflow";
import { useFlow } from "mutaflow/react";

import { events } from "../../../lib/client-store";
import { placeOrderFlow } from "../../../lib/checkout-flows";
import { checkoutScenarios, type PlaceOrderInput } from "../../../lib/checkout.mutation";
import { checkoutStatusAction } from "../../checkout-actions";

type Steps = NonNullable<Awaited<ReturnType<typeof checkoutStatusAction>>>["steps"];

const scenarioLabels: Record<PlaceOrderInput["scenario"], string> = {
  success: "Nothing",
  decline: "The card is declined",
  "confirm-fails": "The order service is down",
};

export function CheckoutForm({ checkoutId, price }: { checkoutId: string; price: number }) {
  const [scenario, setScenario] = useState<PlaceOrderInput["scenario"]>("success");
  const [steps, setSteps] = useState<Steps | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // One retry for a request whose response was lost: same mutation id, so
  // the saga goes on where it stopped and the card is not charged twice.
  const checkout = useFlow(placeOrderFlow, { events, retries: 1 });

  async function placeOrder() {
    setMessage(null);
    const result = await checkout.run({ checkoutId, scenario });
    if (result.status === "cancelled" || isMutationSkippedError(result.error)) return;

    if (result.status === "success") {
      setMessage({ ok: true, text: `Order placed: ${result.data.orderId}` });
    } else {
      setMessage({ ok: false, text: getFormErrors(result.error)?.formErrors[0] ?? "The order did not go through. Try again." });
    }

    // The run result has no mutation id; the events of the run do.
    const mutationId = events.getEvents().find((event) => event.flowId === result.flowId)?.mutationId;
    if (mutationId) setSteps((await checkoutStatusAction(mutationId))?.steps ?? null);
  }

  return (
    <div style={{ display: "grid", gap: 12, justifyItems: "start" }}>
      <label style={{ display: "grid", gap: 4 }}>
        What goes wrong
        <select value={scenario} onChange={(event) => setScenario(event.target.value as PlaceOrderInput["scenario"])}>
          {checkoutScenarios.map((value) => (
            <option key={value} value={value}>
              {scenarioLabels[value]}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        onClick={() => void placeOrder()}
        style={{ padding: "12px 20px", borderRadius: 10, border: 0, background: "#145da0", color: "white" }}
      >
        {checkout.pending ? "Placing the order…" : `Buy a mug for $${price.toFixed(2)}`}
      </button>
      {message && !checkout.pending ? (
        <div role={message.ok ? "status" : "alert"} style={{ color: message.ok ? "#1a7f37" : "#d1242f", fontSize: 14 }}>
          {message.text}
        </div>
      ) : null}
      {steps ? (
        <ol aria-label="Steps of the last order" style={{ margin: 0, paddingLeft: 20 }}>
          {steps.map((step) => (
            <li key={step.name} data-testid={`step-${step.name}`}>
              {step.name}: {step.state}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

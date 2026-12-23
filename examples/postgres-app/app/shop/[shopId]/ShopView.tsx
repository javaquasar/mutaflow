"use client";

import { useState } from "react";

import { getFormErrors } from "mutaflow";
import { useOptimisticFlow, useOutbox } from "mutaflow/react";

import { scenarios, type BuyInput } from "../../../lib/buy.mutation";
import { buyFlow, events, outbox } from "../../../lib/flows";
import type { Shop } from "../../../lib/shop";

const labels: Record<BuyInput["scenario"], string> = {
  nothing: "Nothing",
  "card-declined": "The card is declined",
  "order-service-down": "The order service is down",
  "server-dies-after-charge": "The server dies after the charge",
};

export function ShopView({ shopId, shop, price }: { shopId: string; shop: Shop; price: number }) {
  const [scenario, setScenario] = useState<BuyInput["scenario"]>("nothing");
  const buying = useOptimisticFlow(buyFlow, shop, { events, outbox });
  const { pending: waiting } = useOutbox(outbox);
  const errors = buying.pending ? [] : (getFormErrors(buying.error)?.formErrors ?? []);

  return (
    <>
      <p>
        <strong data-testid="stock">{buying.state.stock}</strong> left
      </p>
      <label>
        What goes wrong:{" "}
        <select value={scenario} onChange={(event) => setScenario(event.target.value as BuyInput["scenario"])}>
          {scenarios.map((value) => (
            <option key={value} value={value}>
              {labels[value]}
            </option>
          ))}
        </select>
      </label>
      <button type="button" disabled={buying.state.stock === 0} onClick={() => void buying.run({ shopId, scenario })}>
        {buying.pending ? "Buying…" : `Buy a mug for $${price}`}
      </button>
      {errors.map((error) => (
        <p key={error} role="alert">
          {error}
        </p>
      ))}
      {waiting > 0 && !buying.pending ? <p role="status">No answer from the server yet. Your purchase will go on by itself.</p> : null}
      <h2>Orders</h2>
      <ol data-testid="orders">
        {buying.state.orders.map((order) => (
          <li key={order}>{order}</li>
        ))}
      </ol>
    </>
  );
}

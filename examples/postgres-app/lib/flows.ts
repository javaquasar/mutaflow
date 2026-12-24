"use client";

import { createMutationEventStore } from "mutaflow";
import { createIndexedDbOutboxStorage, createMemoryOutboxStorage, createMutationOutbox } from "mutaflow/outbox";

import { buyAction } from "../app/actions";
import { buy, type BuyInput } from "./buy.mutation";
import type { Shop } from "./shop";

export const events = createMutationEventStore();

export const buyFlow = buy.client(buyAction, {
  // A double click buys once.
  concurrency: { mode: "drop", key: (input) => input.shopId },
  optimistic: { apply: (shop: Shop, _input: BuyInput) => ({ ...shop, stock: Math.max(0, shop.stock - 1) }) },
});

// A purchase whose answer never came is sent again with the same mutation id,
// also after a reload: the saga goes on from the step it stopped at.
export const outbox = createMutationOutbox({
  storage: typeof indexedDB === "undefined" ? createMemoryOutboxStorage() : createIndexedDbOutboxStorage(),
  flows: [buyFlow],
  events,
});

if (typeof window !== "undefined") outbox.start({ intervalMs: 1_000 });

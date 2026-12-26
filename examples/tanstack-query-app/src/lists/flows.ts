// The mutaflow half: what each change looks like before the server answers.
// The optimistic updates are layers over the data of the query.
import { createMutationEventStore } from "mutaflow";
import { createHttpAction } from "mutaflow/http";
import { createIndexedDbOutboxStorage, createMutationOutbox } from "mutaflow/outbox";
import { createQueryCacheStore, invalidateQueriesOnSuccess, queryTarget } from "mutaflow/query";

import { addItem, setBought, type AddItemInput, type Item, type SetBoughtInput } from "../lib/items.mutation";
import { apiUrl, demoFetch, isOffline, onOfflineChange } from "../lib/network";
import { queryClient, type ShownItem } from "../lib/queries";

const target = queryTarget<ShownItem[]>(["items", "mutaflow"]);
const fetchItems = demoFetch("mutaflow");

export const events = createMutationEventStore();
export const store = createQueryCacheStore(queryClient);
// After a success, refetches the queries that the mutation names in `invalidate`.
invalidateQueriesOnSuccess(events, queryClient);

export const addItemFlow = addItem.client(createHttpAction<AddItemInput, Item>(apiUrl("mutaflow", "add"), { fetch: fetchItems }), {
  optimistic: {
    target,
    apply: (items: ShownItem[] = [], { name }: AddItemInput) => [...items, { id: `temp:${name}`, name, bought: false, pending: true }],
  },
});

export const setBoughtFlow = setBought.client(
  createHttpAction<SetBoughtInput, Item>(apiUrl("mutaflow", "set-bought"), { fetch: fetchItems }),
  {
    // Quick clicks on one checkbox send the call in flight and the last click.
    concurrency: { mode: "latest", key: ({ id }) => id },
    optimistic: {
      target,
      apply: (items: ShownItem[] = [], { id, bought }: SetBoughtInput) =>
        items.map((item) => (item.id === id ? { ...item, bought } : item)),
    },
  },
);

// A change made offline waits in IndexedDB, a reload included, and is sent
// with the same mutation id when the connection is back.
export const outbox = createMutationOutbox({
  storage: createIndexedDbOutboxStorage(),
  flows: [addItemFlow, setBoughtFlow],
  events,
  store,
});
// Sends what waits now, every 30 seconds, and when the connection is back: the
// browser's "online" event, and here also the switch on the page.
outbox.start({
  triggers: [
    (flush) =>
      onOfflineChange(() => {
        if (!isOffline()) flush();
      }),
  ],
});

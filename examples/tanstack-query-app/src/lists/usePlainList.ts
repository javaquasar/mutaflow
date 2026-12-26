// The other half: `useMutation` with an optimistic update, as the TanStack
// Query guide writes it (cancel, snapshot, set; restore on error; refetch).
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { AddItemInput, Item, SetBoughtInput } from "../lib/items.mutation";
import { apiUrl, demoFetch } from "../lib/network";
import { itemsQuery, type ShownItem } from "../lib/queries";
import type { ItemList } from "./types";

const { queryKey } = itemsQuery("plain");
const fetchItems = demoFetch("plain");

class RefusedError extends Error {}

async function post<TInput>(path: string, input: TInput): Promise<Item> {
  const response = await fetchItems(apiUrl("plain", path), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = await response.json();
  if (!response.ok) throw new RefusedError(body.message);
  return body;
}

/** One optimistic mutation of the list. */
function useListMutation<TInput>(path: string, apply: (items: ShownItem[], input: TInput) => ShownItem[]) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["plain"],
    mutationFn: (input: TInput) => post(path, input),
    // The same as the other half: once more, unless the server said no.
    retry: (count, error) => count < 1 && !(error instanceof RefusedError),
    retryDelay: 0,
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<ShownItem[]>(queryKey);
      queryClient.setQueryData<ShownItem[]>(queryKey, (items = []) => apply(items, input));
      return { previous };
    },
    onError: (_error, _input, context) => {
      queryClient.setQueryData(queryKey, context?.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
}

export function usePlainList(): ItemList {
  const { data } = useQuery(itemsQuery("plain"));
  const [error, setError] = useState<string>();
  const unsaved = useIsMutating({ mutationKey: ["plain"] });
  const onError = (failure: Error) => setError(failure instanceof RefusedError ? failure.message : "Could not save the change.");

  const add = useListMutation<AddItemInput>("add", (items, { name }) => [
    ...items,
    { id: `temp:${name}`, name, bought: false, pending: true },
  ]);
  const setBought = useListMutation<SetBoughtInput>("set-bought", (items, { id, bought }) =>
    items.map((item) => (item.id === id ? { ...item, bought } : item)),
  );

  return {
    items: data,
    error,
    unsaved,
    add: (name) => {
      setError(undefined);
      add.mutateAsync({ name }).catch(onError);
    },
    setBought: (input) => {
      setError(undefined);
      setBought.mutateAsync(input).catch(onError);
    },
  };
}

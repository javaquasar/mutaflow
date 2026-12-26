import { QueryClient, queryOptions } from "@tanstack/react-query";

import type { Item } from "./items.mutation";
import { apiUrl, demoFetch, type Side } from "./network";

export type ShownItem = Item & { pending?: boolean };

export const queryClient = new QueryClient();

/** Both halves read their list with the same query. */
export const itemsQuery = (side: Side) =>
  queryOptions({
    queryKey: ["items", side] as const,
    queryFn: async ({ signal }): Promise<ShownItem[]> => {
      const response = await demoFetch(side)(apiUrl(side, "items"), { signal });
      if (!response.ok) throw new Error(`The list did not load (${response.status})`);
      return response.json();
    },
  });

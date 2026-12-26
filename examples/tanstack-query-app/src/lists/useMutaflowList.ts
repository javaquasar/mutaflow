import { useQuery } from "@tanstack/react-query";
import { getFormErrors } from "mutaflow";
import { useFlow, useOutbox } from "mutaflow/react";
import { useState } from "react";

import { itemsQuery } from "../lib/queries";
import { addItemFlow, events, outbox, setBoughtFlow, store } from "./flows";
import type { ItemList } from "./types";

export function useMutaflowList(): ItemList {
  const { data } = useQuery(itemsQuery("mutaflow"));
  const [error, setError] = useState<string>();
  const waiting = useOutbox(outbox);

  const options = {
    store,
    events,
    outbox,
    retries: 1,
    onError: (failure: unknown, _input: unknown, result: { queued?: boolean }) => {
      // Queued: the outbox sends it later, so there is nothing to report.
      if (!result.queued) setError(getFormErrors(failure)?.formErrors[0] ?? "Could not save the change.");
    },
  };
  const add = useFlow(addItemFlow, options);
  const setBought = useFlow(setBoughtFlow, options);

  return {
    items: data,
    error,
    unsaved: waiting.pending,
    add: (name) => {
      setError(undefined);
      void add.run({ name });
    },
    setBought: (input) => {
      setError(undefined);
      void setBought.run(input);
    },
  };
}

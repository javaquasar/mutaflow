import { useSyncExternalStore } from "react";

import type { MutationOutbox, OutboxEntry } from "../outbox.js";

export type UseOutboxResult = {
  /** The entries waiting for the server, oldest first. */
  entries: readonly OutboxEntry[];
  /** How many there are: "3 changes not saved yet". */
  pending: number;
  /** Sends the entries that are due; `flush({ force: true })` for a "Retry now" button. */
  flush: MutationOutbox["flush"];
};

/**
 * The entries of an outbox, kept up to date: show what has not reached the
 * server yet, and let the user send it again.
 *
 * ```tsx
 * const { pending, flush } = useOutbox(outbox);
 * if (pending > 0) return <button onClick={() => flush({ force: true })}>{pending} changes not saved. Retry</button>;
 * ```
 */
export function useOutbox(outbox: MutationOutbox): UseOutboxResult {
  const entries = useSyncExternalStore(outbox.subscribe, outbox.getSnapshot, outbox.getSnapshot);

  return { entries, pending: entries.length, flush: outbox.flush };
}

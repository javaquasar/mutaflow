import { useSyncExternalStore } from "react";

import type { MutationOutbox, OutboxEntry } from "../outbox.js";
import { required, useSettings } from "./MutaflowProvider.js";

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
 * server yet, and let the user send it again. Without `outbox`, those of the
 * `MutaflowProvider`.
 *
 * ```tsx
 * const { pending, flush } = useOutbox(outbox);
 * if (pending > 0) return <button onClick={() => flush({ force: true })}>{pending} changes not saved. Retry</button>;
 * ```
 */
export function useOutbox(outbox?: MutationOutbox): UseOutboxResult {
  const shared = useSettings().outbox;
  const source = required(outbox ?? shared, "useOutbox", "outbox");
  const entries = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);

  return { entries, pending: entries.length, flush: source.flush };
}

import { serializeMutationEvent, type SerializedMutationEvent } from "./serialize.js";
import type { MutationEvent, MutationEventStore } from "../types.js";

export const RECORDING_FORMAT = "mutaflow.recording";

/**
 * Runs of flows as they happened: their events in order, with inputs, results
 * and errors. `replayRecording` from `@mutaflow/testkit` runs them again
 * against the flow code, in the same order, as a test.
 */
export type MutationRecording = {
  format: typeof RECORDING_FORMAT;
  version: 1;
  /** When the recording was made (epoch milliseconds). */
  createdAt: number;
  events: SerializedMutationEvent[];
};

export type CreateRecordingOptions = {
  /** Only these runs. Default: every run in the log. */
  flowIds?: string[];
  /** Only runs of these flows. */
  flowNames?: string[];
  /**
   * Keep inputs and results. On by default: a replay needs them. They are user
   * data: turn this off, or `redact` them, before you share a recording.
   */
  includeData?: boolean;
  /** Changes each event before it is recorded, e.g. to mask fields of `input`. */
  redact?: (event: SerializedMutationEvent) => SerializedMutationEvent;
};

/**
 * Records the runs in an event log, for a bug report or a test:
 *
 * ```ts
 * const json = JSON.stringify(createRecording(events, { flowNames: ["toggleTodo"] }));
 * // in a test, with @mutaflow/testkit:
 * const replay = await replayRecording(parseRecording(json), { flows: [toggleTodoFlow] });
 * expectReplayToMatch(replay);
 * ```
 *
 * Events another tab passed on (`createTabSync`) are left out: that tab's
 * recording has them. Runs whose first events were dropped from the log
 * (see `limit`) are left out too, as they cannot be replayed.
 */
export function createRecording(
  source: MutationEventStore | readonly MutationEvent[],
  options: CreateRecordingOptions = {},
): MutationRecording {
  const log = "getEvents" in source ? source.getEvents() : source;
  const includeData = options.includeData ?? true;
  const flowIds = options.flowIds ? new Set(options.flowIds) : undefined;
  const flowNames = options.flowNames ? new Set(options.flowNames) : undefined;
  const complete = new Set<string>();
  const seen = new Set<string>();

  for (const event of log) {
    if (!seen.has(event.flowId)) {
      seen.add(event.flowId);
      // A run starts with flow:start, or ends at once with flow:cancelled when it is skipped.
      if (event.type === "flow:start" || event.type === "flow:cancelled") {
        complete.add(event.flowId);
      }
    }
  }

  const events = log
    .filter((event) => !event.origin)
    .filter((event) => complete.has(event.flowId))
    .filter((event) => !flowIds || flowIds.has(event.flowId))
    .filter((event) => !flowNames || flowNames.has(event.flowName))
    .map((event) => serializeMutationEvent(event, { includeInput: includeData, includeResult: includeData, includeStack: false }))
    .map((event) => (options.redact ? options.redact(event) : event));

  return { format: RECORDING_FORMAT, version: 1, createdAt: Date.now(), events };
}

/** Reads a recording from JSON (or a parsed object), checking that it is one. */
export function parseRecording(value: string | unknown): MutationRecording {
  const data: unknown = typeof value === "string" ? JSON.parse(value) : value;

  if (
    !data ||
    typeof data !== "object" ||
    (data as { format?: unknown }).format !== RECORDING_FORMAT ||
    !Array.isArray((data as { events?: unknown }).events)
  ) {
    throw new Error("parseRecording: this is not a mutaflow recording.");
  }

  if ((data as { version?: unknown }).version !== 1) {
    throw new Error(`parseRecording: version ${String((data as { version?: unknown }).version)} is not supported.`);
  }

  return data as MutationRecording;
}

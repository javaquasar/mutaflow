import type { FlowRunOptions } from "mutaflow";

/**
 * Run options that `runFlow` reads but does not export (`FlowRunInternalOptions`
 * in mutaflow): replays and fuzzing skip the undo window. testkit and mutaflow
 * are released together, so the two stay in step.
 */
export type InternalRunOptions = FlowRunOptions & { undoDelayMs?: number };

import React, { useState, useSyncExternalStore } from "react";

import { useMutationEvents } from "mutaflow/react";
import { createRecording, parseRecording, serializeMutationEvent } from "mutaflow";
import type {
  Fault,
  FaultInjector,
  MutationEvent,
  MutationEventStore,
  MutationEventType,
  MutationRecording,
  SerializedMutationEvent,
} from "mutaflow";

type MutationTimelinePanelProps = {
  store: MutationEventStore;
  flowName?: string;
  eventType?: MutationEventType | "all";
  maxItems?: number;
  groupByFlowId?: boolean;
  showSummary?: boolean;
  onSelectEvent?: (event: MutationEvent) => void;
};

type MutationSummaryPanelProps = {
  events: MutationEvent[];
};

type MutationDevtoolsPanelProps = {
  store: MutationEventStore;
  initialFlowName?: string;
  initialEventType?: MutationEventType | "all";
  maxItems?: number;
  groupByFlowId?: boolean;
  /** Shows the fault injection panel for this injector (`createFaultInjector`). */
  faults?: FaultInjector;
  /** Shows the time travel panel: step through the runs of the page, or a loaded recording. */
  timeTravel?: boolean;
};

type EventGroup = {
  flowId: string;
  flowName: string;
  latest: MutationEvent;
  events: MutationEvent[];
  retries: number;
};

const eventTypes: Array<MutationEventType | "all"> = [
  "all",
  "flow:start",
  "flow:optimistic-applied",
  "flow:undo-window",
  "flow:queued",
  "flow:retrying",
  "flow:success",
  "flow:error",
  "flow:cancelled",
  "flow:rolled-back",
  "flow:reconciled",
];

const panelStyle: React.CSSProperties = {
  border: "1px solid #d0d7de",
  borderRadius: 12,
  padding: 16,
  background: "#ffffff",
  fontFamily: "ui-sans-serif, system-ui, sans-serif",
};

const sectionTitleStyle: React.CSSProperties = {
  marginTop: 0,
  marginBottom: 12,
};

const listStyle: React.CSSProperties = {
  display: "grid",
  gap: 10,
  margin: 0,
  padding: 0,
  listStyle: "none",
};

const itemStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb",
  borderRadius: 10,
  padding: 12,
  cursor: "pointer",
  background: "#f8fafc",
};

const inlineMetaStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  marginTop: 8,
};

const badgeStyle: React.CSSProperties = {
  borderRadius: 999,
  padding: "4px 8px",
  fontSize: 12,
  background: "#e2e8f0",
};

const filterGridStyle: React.CSSProperties = {
  display: "grid",
  gap: 12,
  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
  marginBottom: 16,
};

const summaryGridStyle: React.CSSProperties = {
  display: "grid",
  gap: 12,
  gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
};

const summaryCardStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb",
  borderRadius: 10,
  padding: 12,
  background: "#f8fafc",
};

const groupHeaderStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  alignItems: "flex-start",
};

const buttonStyle: React.CSSProperties = {
  padding: "6px 12px",
  borderRadius: 8,
  border: "1px solid #cbd5e1",
  background: "#f8fafc",
  cursor: "pointer",
};

function formatInvalidations(event: MutationEvent) {
  return event.invalidations?.map((entry) => `${entry.kind}:${entry.value}`).join(", ") ?? "none";
}

function formatDuration(event: MutationEvent) {
  return event.durationMs === undefined ? "pending" : `${event.durationMs} ms`;
}

/**
 * Serializes events for the inspector and for the exported log. Errors keep
 * their message and stack (`JSON.stringify` turns them into `{}`).
 * Devtools run locally, so input and result are included.
 */
export function serializeEventLog(events: MutationEvent[]) {
  return events.map((event) => serializeMutationEvent(event, { includeInput: true, includeResult: true }));
}

function downloadJson(prefix: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${prefix}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadEventLog(events: MutationEvent[]) {
  downloadJson("mutaflow-events", serializeEventLog(events));
}

/** A recording of this tab's runs, for `replayRecording` from `@mutaflow/testkit`. */
function downloadRecording(events: MutationEvent[]) {
  downloadJson("mutaflow-recording", createRecording(events));
}

function formatMeta(event: MutationEvent) {
  return event.meta ? JSON.stringify(event.meta) : "none";
}

function filterEvents(
  events: MutationEvent[],
  flowName: string | undefined,
  eventType: MutationEventType | "all" | undefined,
) {
  const normalizedFlowName = flowName?.trim().toLowerCase();

  return events.filter((event) => {
    const matchesFlowName = normalizedFlowName
      ? event.flowName.toLowerCase().includes(normalizedFlowName)
      : true;
    const matchesEventType = eventType && eventType !== "all"
      ? event.type === eventType
      : true;

    return matchesFlowName && matchesEventType;
  });
}

function groupEvents(events: MutationEvent[]): EventGroup[] {
  const groups = new Map<string, EventGroup>();

  for (const event of events) {
    const existing = groups.get(event.flowId);

    if (existing) {
      existing.events.push(event);
      if (event.timestamp >= existing.latest.timestamp) {
        existing.latest = event;
      }
      if (event.type === "flow:retrying") {
        existing.retries += 1;
      }
      continue;
    }

    groups.set(event.flowId, {
      flowId: event.flowId,
      flowName: event.flowName,
      latest: event,
      events: [event],
      retries: event.type === "flow:retrying" ? 1 : 0,
    });
  }

  return [...groups.values()].sort((left, right) => right.latest.timestamp - left.latest.timestamp);
}

export function MutationSummaryPanel({ events }: MutationSummaryPanelProps) {
  const success = events.filter((event) => event.type === "flow:success").length;
  const errors = events.filter((event) => event.type === "flow:error").length;
  const cancelled = events.filter((event) => event.type === "flow:cancelled").length;
  const retries = events.filter((event) => event.type === "flow:retrying").length;

  return (
    <section style={panelStyle}>
      <h3 style={sectionTitleStyle}>Mutation Summary</h3>
      <div style={summaryGridStyle}>
        <div style={summaryCardStyle}>
          <strong>{events.length}</strong>
          <div>Total Events</div>
        </div>
        <div style={summaryCardStyle}>
          <strong>{success}</strong>
          <div>Success</div>
        </div>
        <div style={summaryCardStyle}>
          <strong>{errors}</strong>
          <div>Errors</div>
        </div>
        <div style={summaryCardStyle}>
          <strong>{cancelled}</strong>
          <div>Cancelled</div>
        </div>
        <div style={summaryCardStyle}>
          <strong>{retries}</strong>
          <div>Retries</div>
        </div>
      </div>
    </section>
  );
}

export function MutationTimelinePanel({
  store,
  flowName,
  eventType = "all",
  maxItems = 20,
  groupByFlowId = true,
  showSummary = true,
  onSelectEvent,
}: MutationTimelinePanelProps) {
  const events = useMutationEvents(store);
  const filteredEvents = filterEvents(events, flowName, eventType);
  const visibleEvents = filteredEvents.slice(-maxItems).reverse();
  const groupedEvents = groupByFlowId ? groupEvents(visibleEvents) : [];

  return (
    <section style={{ display: "grid", gap: 12 }}>
      {showSummary ? <MutationSummaryPanel events={filteredEvents} /> : null}
      <section style={panelStyle}>
        <h3 style={sectionTitleStyle}>Mutation Timeline</h3>
        <ul style={listStyle}>
          {groupByFlowId
            ? groupedEvents.map((group) => (
                <li
                  key={group.flowId}
                  style={itemStyle}
                  onClick={() => onSelectEvent?.(group.latest)}
                >
                  <div style={groupHeaderStyle}>
                    <div>
                      <strong>{group.latest.type}</strong>
                      <div>flow: {group.flowName}</div>
                      <div>id: {group.flowId}</div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div>stage: {group.latest.stage}</div>
                      <div>events: {group.events.length}</div>
                      <div>retries: {group.retries}</div>
                      <div>duration: {formatDuration(group.latest)}</div>
                    </div>
                  </div>
                  <div style={inlineMetaStyle}>
                    <span style={badgeStyle}>consistency: {group.latest.consistency?.strategy ?? "none"}</span>
                    <span style={badgeStyle}>read-your-own-writes: {String(group.latest.consistency?.readYourOwnWrites ?? false)}</span>
                    <span style={badgeStyle}>target: {group.latest.target ?? "none"}</span>
                  </div>
                  <div style={{ marginTop: 8 }}>invalidations: {formatInvalidations(group.latest)}</div>
                  <div style={{ marginTop: 4 }}>meta: {formatMeta(group.latest)}</div>
                </li>
              ))
            : visibleEvents.map((event) => (
                <li
                  key={`${event.flowId}:${event.type}:${event.timestamp}`}
                  style={itemStyle}
                  onClick={() => onSelectEvent?.(event)}
                >
                  <strong>{event.type}</strong>
                  <div>flow: {event.flowName}</div>
                  <div>id: {event.flowId}</div>
                  <div>attempt: {event.attempt}</div>
                  <div>stage: {event.stage}</div>
                  {event.durationMs !== undefined ? <div>duration: {formatDuration(event)}</div> : null}
                  <div>consistency: {event.consistency?.strategy ?? "none"}</div>
                  <div>invalidations: {formatInvalidations(event)}</div>
                  <div>meta: {formatMeta(event)}</div>
                  {event.target ? <div>target: {event.target}</div> : null}
                </li>
              ))}
        </ul>
      </section>
    </section>
  );
}

export function MutationEventInspector({ event }: { event: MutationEvent | null }) {
  return (
    <section style={panelStyle}>
      <h3 style={sectionTitleStyle}>Event Inspector</h3>
      {event ? (
        <div style={{ display: "grid", gap: 10 }}>
          <div><strong>type:</strong> {event.type}</div>
          <div><strong>flow:</strong> {event.flowName}</div>
          <div><strong>flowId:</strong> {event.flowId}</div>
          <div><strong>attempt:</strong> {event.attempt}</div>
          <div><strong>stage:</strong> {event.stage}</div>
          <div><strong>duration:</strong> {formatDuration(event)}</div>
          <div><strong>target:</strong> {event.target ?? "none"}</div>
          <div><strong>consistency:</strong> {event.consistency?.strategy ?? "none"}</div>
          <div><strong>read-your-own-writes:</strong> {String(event.consistency?.readYourOwnWrites ?? false)}</div>
          <div><strong>invalidations:</strong> {formatInvalidations(event)}</div>
          <div><strong>meta:</strong> {formatMeta(event)}</div>
          <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {JSON.stringify(serializeMutationEvent(event, { includeInput: true, includeResult: true }), null, 2)}
          </pre>
        </div>
      ) : (
        <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
          Select a timeline event to inspect it.
        </pre>
      )}
    </section>
  );
}

export function MutationDevtoolsPanel({
  store,
  initialFlowName = "",
  initialEventType = "all",
  maxItems = 20,
  groupByFlowId = true,
  faults,
  timeTravel = false,
}: MutationDevtoolsPanelProps) {
  const [selectedEvent, setSelectedEvent] = useState<MutationEvent | null>(null);
  const [flowNameFilter, setFlowNameFilter] = useState(initialFlowName);
  const [eventTypeFilter, setEventTypeFilter] = useState<MutationEventType | "all">(initialEventType);

  return (
    <section style={{ display: "grid", gap: 12 }}>
      <section style={panelStyle}>
        <h3 style={sectionTitleStyle}>Devtools Filters</h3>
        <div style={filterGridStyle}>
          <label style={{ display: "grid", gap: 6 }}>
            <span>Flow Name</span>
            <input
              value={flowNameFilter}
              onChange={(event) => setFlowNameFilter(event.target.value)}
              placeholder="createTodo"
              style={{ padding: 8, borderRadius: 8, border: "1px solid #cbd5e1" }}
            />
          </label>
          <label style={{ display: "grid", gap: 6 }}>
            <span>Event Type</span>
            <select
              value={eventTypeFilter}
              onChange={(event) => setEventTypeFilter(event.target.value as MutationEventType | "all")}
              style={{ padding: 8, borderRadius: 8, border: "1px solid #cbd5e1" }}
            >
              {eventTypes.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={() => downloadEventLog(store.getEvents())} style={buttonStyle}>
            Export log
          </button>
          <button
            type="button"
            onClick={() => downloadRecording(store.getEvents())}
            style={buttonStyle}
            title="Runs with inputs and results, to replay in a test with replayRecording"
          >
            Export recording
          </button>
          <button type="button" onClick={() => store.clear()} style={buttonStyle}>
            Clear
          </button>
        </div>
      </section>
      <MutationTimelinePanel
        store={store}
        flowName={flowNameFilter}
        eventType={eventTypeFilter}
        maxItems={maxItems}
        groupByFlowId={groupByFlowId}
        showSummary
        onSelectEvent={setSelectedEvent}
      />
      <MutationEventInspector event={selectedEvent} />
      {faults ? <FaultInjectionPanel injector={faults} flowNames={flowNamesOf(store.getEvents())} /> : null}
      {timeTravel ? <MutationTimeTravelPanel store={store} /> : null}
    </section>
  );
}

function flowNamesOf(events: readonly { flowName: string }[]) {
  return [...new Set(events.map((event) => event.flowName))].sort();
}

/** What a fault does, in a few words: `2000 ms, lost response`. */
export function describeFault(fault: Fault): string {
  const parts: string[] = [];

  if (fault.latencyMs) parts.push(`${fault.latencyMs} ms`);
  if (fault.offline) parts.push("offline");
  if (fault.serverError) parts.push(`server ${fault.serverError}`);
  if (fault.lostResponse) parts.push("lost response");
  if (fault.conflict) parts.push("conflict");
  if (fault.probability !== undefined && fault.probability < 1) parts.push(`${Math.round(fault.probability * 100)}%`);
  if (fault.times !== undefined) parts.push(`${fault.times}×`);

  return parts.join(", ") || "no effect";
}

type FaultInjectionPanelProps = {
  injector: FaultInjector;
  /** The flows to offer, e.g. the names in the event log. `*` (every flow) is always offered. */
  flowNames?: string[];
};

const fieldStyle: React.CSSProperties = { padding: 8, borderRadius: 8, border: "1px solid #cbd5e1" };

/**
 * Sets faults per flow while the app runs: latency, offline, a server error,
 * a lost answer or a conflict. Pass the injector you installed with
 * `installFaultInjector`, or gave to `useFlow` as `faults`.
 */
export function FaultInjectionPanel({ injector, flowNames = [] }: FaultInjectionPanelProps) {
  const active = useSyncExternalStore(
    injector.subscribe,
    () => JSON.stringify(injector.list()),
    () => "[]",
  );
  const faults = JSON.parse(active) as Array<{ flowName: string; fault: Fault }>;
  const [flowName, setFlowName] = useState("*");
  const [latencyMs, setLatencyMs] = useState("");
  const [serverError, setServerError] = useState("");
  const [probability, setProbability] = useState("");
  const [offline, setOffline] = useState(false);
  const [lostResponse, setLostResponse] = useState(false);
  const [conflict, setConflict] = useState(false);

  const apply = () => {
    const fault: Fault = {
      ...(Number(latencyMs) > 0 ? { latencyMs: Number(latencyMs) } : {}),
      ...(Number(serverError) > 0 ? { serverError: Number(serverError) } : {}),
      ...(probability !== "" && Number(probability) < 100 ? { probability: Math.max(0, Number(probability)) / 100 } : {}),
      ...(offline ? { offline: true } : {}),
      ...(lostResponse ? { lostResponse: true } : {}),
      ...(conflict ? { conflict: true } : {}),
    };
    injector.set(flowName, fault);
  };

  return (
    <section style={panelStyle} aria-label="Fault injection">
      <h3 style={sectionTitleStyle}>Fault Injection</h3>
      <div style={filterGridStyle}>
        <label style={{ display: "grid", gap: 6 }}>
          <span>Flow</span>
          <select value={flowName} onChange={(event) => setFlowName(event.target.value)} style={fieldStyle} name="fault-flow">
            {["*", ...flowNames.filter((name) => name !== "*")].map((name) => (
              <option key={name} value={name}>{name === "*" ? "* (every flow)" : name}</option>
            ))}
          </select>
        </label>
        <label style={{ display: "grid", gap: 6 }}>
          <span>Latency (ms)</span>
          <input name="fault-latency" inputMode="numeric" value={latencyMs} onChange={(event) => setLatencyMs(event.target.value)} style={fieldStyle} placeholder="2000" />
        </label>
        <label style={{ display: "grid", gap: 6 }}>
          <span>Server error status</span>
          <input name="fault-status" inputMode="numeric" value={serverError} onChange={(event) => setServerError(event.target.value)} style={fieldStyle} placeholder="500" />
        </label>
        <label style={{ display: "grid", gap: 6 }}>
          <span>Chance (%)</span>
          <input name="fault-probability" inputMode="numeric" value={probability} onChange={(event) => setProbability(event.target.value)} style={fieldStyle} placeholder="100" />
        </label>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
        <label><input type="checkbox" name="fault-offline" checked={offline} onChange={(event) => setOffline(event.target.checked)} /> Offline</label>
        <label><input type="checkbox" name="fault-lost" checked={lostResponse} onChange={(event) => setLostResponse(event.target.checked)} /> Lose the answer</label>
        <label><input type="checkbox" name="fault-conflict" checked={conflict} onChange={(event) => setConflict(event.target.checked)} /> Conflict</label>
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <button type="button" onClick={apply} style={buttonStyle}>Apply fault</button>
        <button type="button" onClick={() => injector.clear()} style={buttonStyle}>Clear faults</button>
      </div>
      {faults.length === 0 ? (
        <div>No faults: actions run as usual.</div>
      ) : (
        <ul style={listStyle}>
          {faults.map(({ flowName: name, fault }) => (
            <li key={name} style={{ ...itemStyle, cursor: "default", display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span><strong>{name}</strong>: {describeFault(fault)}</span>
              <button type="button" onClick={() => injector.remove(name)} style={buttonStyle} aria-label={`Remove the fault of ${name}`}>Remove</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Where a run stands after an event. */
export type TimeTravelRunState = {
  flowId: string;
  flowName: string;
  /** The type of its last event so far, without `flow:`: `start`, `optimistic-applied`, `success`, ... */
  state: string;
  attempt: number;
  /** Whether the run has ended at this point. */
  ended: boolean;
};

/** The page at one step of a recording: the event of the step and where every run stood. */
export type TimeTravelFrame = {
  index: number;
  event: SerializedMutationEvent | MutationEvent;
  /** Milliseconds since the first event. */
  elapsedMs: number;
  runs: TimeTravelRunState[];
};

const endingTypes = new Set(["flow:success", "flow:error", "flow:cancelled", "flow:queued"]);

/** One frame per event: step through them to see how the runs overlapped. */
export function timeTravelFrames(source: MutationRecording | readonly (SerializedMutationEvent | MutationEvent)[]): TimeTravelFrame[] {
  const events = "events" in source ? source.events : source;
  const runs = new Map<string, TimeTravelRunState>();
  const first = events[0]?.timestamp ?? 0;

  return events.map((event, index) => {
    const before = runs.get(event.flowId);
    // flow:rolled-back and flow:reconciled come after the end of the run.
    const ended = endingTypes.has(event.type) || (before?.ended ?? false);
    runs.set(event.flowId, {
      flowId: event.flowId,
      flowName: event.flowName,
      state: event.type.replace(/^flow:/, ""),
      attempt: event.attempt,
      ended,
    });

    return { index, event, elapsedMs: event.timestamp - first, runs: [...runs.values()].map((run) => ({ ...run })) };
  });
}

type MutationTimeTravelPanelProps = {
  /** Steps through the runs of this page. */
  store?: MutationEventStore;
  /** Or through a recording, e.g. one a user attached to a bug report. */
  recording?: MutationRecording;
};

/**
 * Steps through the runs of the page or of a recording, event by event, and
 * shows where every run stood at that moment: which answer came first, which
 * run was still waiting when another one rolled back.
 */
export function MutationTimeTravelPanel({ store, recording }: MutationTimeTravelPanelProps) {
  const live = useSyncExternalStore(
    store ? store.subscribe : () => () => {},
    store ? store.getEvents : () => emptyEvents,
    store ? store.getEvents : () => emptyEvents,
  );
  const [loaded, setLoaded] = useState<MutationRecording | undefined>(recording);
  const [loadError, setLoadError] = useState<string | undefined>();
  const frames = timeTravelFrames(loaded ?? live);
  const [step, setStep] = useState(0);
  const index = frames.length === 0 ? -1 : Math.min(step, frames.length - 1);
  const frame = index >= 0 ? frames[index] : undefined;

  const load = async (file: File | undefined) => {
    if (!file) return;
    try {
      setLoaded(parseRecording(await file.text()));
      setLoadError(undefined);
      setStep(0);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <section style={panelStyle} aria-label="Time travel">
      <h3 style={sectionTitleStyle}>Time Travel</h3>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <button type="button" style={buttonStyle} onClick={() => setStep(0)} disabled={index <= 0}>First</button>
        <button type="button" style={buttonStyle} onClick={() => setStep(Math.max(0, index - 1))} disabled={index <= 0}>Back</button>
        <span data-testid="time-travel-step">{frames.length === 0 ? "No events" : `Step ${index + 1} of ${frames.length}`}</span>
        <button type="button" style={buttonStyle} onClick={() => setStep(index + 1)} disabled={index >= frames.length - 1}>Next</button>
        <button type="button" style={buttonStyle} onClick={() => setStep(frames.length - 1)} disabled={index >= frames.length - 1}>Last</button>
        <input
          type="range"
          aria-label="Step"
          min={0}
          max={Math.max(0, frames.length - 1)}
          value={Math.max(0, index)}
          onChange={(event) => setStep(Number(event.target.value))}
        />
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <span>Load recording</span>
          <input type="file" accept="application/json,.json" onChange={(event) => void load(event.target.files?.[0])} />
        </label>
        {loaded && store ? <button type="button" style={buttonStyle} onClick={() => { setLoaded(undefined); setStep(0); }}>Back to this page</button> : null}
      </div>
      {loadError ? <div role="alert">Could not load the recording: {loadError}</div> : null}
      {frame ? (
        <div style={{ display: "grid", gap: 10 }}>
          <div>
            <strong>{frame.event.type}</strong> · {frame.event.flowName} · {frame.event.flowId} · attempt {frame.event.attempt} · +{frame.elapsedMs} ms
          </div>
          <ul style={listStyle}>
            {frame.runs.map((run) => (
              <li
                key={run.flowId}
                style={{
                  ...itemStyle,
                  cursor: "default",
                  borderColor: run.flowId === frame.event.flowId ? "#2563eb" : "#e5e7eb",
                  opacity: run.ended && run.flowId !== frame.event.flowId ? 0.6 : 1,
                }}
              >
                <strong>{run.flowName}</strong> ({run.flowId}): {run.state}{run.ended ? "" : " …"}
              </li>
            ))}
          </ul>
          <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {JSON.stringify(loaded ? frame.event : serializeMutationEvent(frame.event as MutationEvent, { includeInput: true, includeResult: true }), null, 2)}
          </pre>
        </div>
      ) : null}
    </section>
  );
}

const emptyEvents: MutationEvent[] = [];

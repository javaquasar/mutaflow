# @mutaflow/devtools

Devtools for Mutaflow: every mutation run on a timeline, fault injection, time travel through recordings and the offline outbox, in a floating panel you add in development.

## Current Components

- `MutaflowDevtools`: a floating button with the panels below behind it
- `MutationSummaryPanel`
- `MutationTimelinePanel`
- `MutationEventInspector`
- `MutationDevtoolsPanel`
- `FaultInjectionPanel`: break the network of one flow on purpose
- `MutationTimeTravelPanel` and `timeTravelFrames`: step through runs, live or from a recording
- `OutboxPanel`: the mutations waiting in the outbox, with "Send now" and "Discard"

## Current Direction

The package now helps answer the practical debugging questions behind a mutation flow:
- what happened
- which flow ran
- which `flowId` grouped the lifecycle
- where retries happened
- where rollback happened
- which invalidations were emitted
- which consistency strategy was applied
- what `meta` was attached to the run

## Highlights

- grouping by `flowId`
- filtering by `flowName`
- filtering by event type
- summary cards for success, errors, cancellations, and retries
- richer event inspection for `meta`, `consistency`, and merged invalidations

## Floating Devtools

Render `MutaflowDevtools` once, near the root of the app, in development only:

```tsx
import { MutaflowDevtools } from "@mutaflow/devtools";

{process.env.NODE_ENV === "development" && (
  <MutaflowDevtools store={events} faults={faults} outbox={outbox} />
)}
```

- A button floats in a corner (`position`, default `bottom-right`). It shows how many runs are going and how many failed since the panel was last open, and turns red on a new failure.
- It opens a panel with tabs: Timeline, Faults (with `faults`), Time travel and Outbox (with `outbox`). The focus moves to the selected tab; arrow keys, Home and End switch tabs; Escape (with the focus in the panel) closes it and puts the focus back on the button.
- The [live demo](https://javaquasar.github.io/mutaflow/demo) shows it in the bottom right corner.
- Whether it is open and which tab is shown survive a reload (`storageKey`, `null` to keep nothing). `initialIsOpen` opens it on the first load.
- `OutboxPanel` lists what waits in the outbox: each mutation's input, attempts, next attempt and last error. "Send now" flushes them; "Discard" forgets one.

## Example

```tsx
import { MutationDevtoolsPanel } from "@mutaflow/devtools";

<MutationDevtoolsPanel
  store={events}
  initialFlowName="createTodo"
/>
```

## Fault Injection

See how a screen behaves when the server is slow, the network drops, the answer is lost or someone else changed the record, without breaking the server. Create an injector in development, install it, and give it to the panel:

```tsx
import { createFaultInjector, installFaultInjector } from "mutaflow";
import { MutationDevtoolsPanel } from "@mutaflow/devtools";

export const faults = createFaultInjector();

if (process.env.NODE_ENV === "development") {
  installFaultInjector(faults); // every runFlow / useFlow of the page
}

<MutationDevtoolsPanel store={events} faults={faults} timeTravel />
```

The panel sets a fault per flow name (or `*` for every flow). Faults can also be set in code, e.g. in a Playwright test through `window`:

```ts
faults.set("renameTodo", { latencyMs: 2000 });              // slow
faults.set("renameTodo", { offline: true, times: 1 });      // one attempt fails offline, the retry goes through
faults.set("createTodo", { serverError: 503 });             // a 5xx: retried, then queued by an outbox
faults.set("payInvoice", { lostResponse: true });           // the server saves it, the answer is lost
faults.set("renameTodo", { conflict: { currentVersion: 7, current: theirs } }); // a conflict answer
faults.set("*", { offline: true, probability: 0.3 });       // 30% of all attempts
```

- `offline`, `serverError` and `conflict` do not call the action. `lostResponse` calls it, so the change is saved, then fails without an answer: the case idempotency keys and the outbox are for.
- Offline, server errors and lost answers throw an `InjectedFaultError` (no answer: retried, queued by an outbox); a conflict is an answer (`FlowActionError` with code `"conflict"`).
- `latencyMs` waits before the action and stops when the run is cancelled. `times` removes the fault after that many attempts.
- Without `installFaultInjector`, pass the injector to one run: `runFlow(flow, input, { faults })` or `useFlow(flow, { faults })`.

## Time Travel

`MutationTimeTravelPanel` steps through the runs of the page, or through a recording loaded from a file (**Export recording** in another browser, or one attached to a bug report). At each step it shows the event and where every run stood: which answer came first, which run was still waiting when another rolled back.

```tsx
import { MutationTimeTravelPanel, timeTravelFrames } from "@mutaflow/devtools";

const live = <MutationTimeTravelPanel store={events} />;
const replay = <MutationTimeTravelPanel recording={parseRecording(json)} />;

// The same frames without React, e.g. in a test:
const frames = timeTravelFrames(recording);
frames[3].runs; // [{ flowId, flowName, state: "optimistic-applied", attempt, ended: false }, ...]
```

---
title: Live Demo
outline: false
aside: false
---

<script setup>
import MutaflowDemo from "./.vitepress/components/MutaflowDemo.vue";
</script>

# Live Demo

The things that break mutations in production, made to happen on purpose: a slow network, going offline, an answer that never arrives, a colleague's edit, a change of mind. The todo list below runs on Mutaflow and stays correct through each one, and the devtools under it show what every run did.

The server is a pretend one, in the page too. It answers after a network delay, keeps its answers by mutation id as `idempotency` does, and refuses an edit made on an old version. Faults are set with [`createFaultInjector`](/features/fault-injection), the way you would set them in development.

<MutaflowDemo />

## Things to try

- **Optimistic updates.** Add or tick a todo: the list changes at once and shows *saving…* until the server answers. Tick the same todo several times quickly: the clicks are sent one after another (`concurrency: "queue"` by todo), so the last one wins.
- **Undo.** Delete a todo and press *Undo* within 4 seconds: the request is never sent ([Undo Window](/features/undo)).
- **Offline.** Pick *Offline*, then change a few todos. Each change stays on screen, marked *waiting*, and waits in the outbox. Pick *Normal*: the outbox sends them, with the same mutation ids ([Offline Outbox](/features/outbox)).
- **A lost answer.** Pick *Lost answer* and tick a todo. The server saves the change, but the answer never arrives; the retry gets the saved answer instead of saving twice. The server log shows *answered from the idempotency store* ([Idempotent Retries](/features/idempotency)).
- **Conflicts.** Press *Ann edits* on a todo, as if another user renamed it, then tick it here. The server answers with a conflict that carries the todo as it is now; choose to apply your change on top or keep Ann's ([Conflicts](/features/conflicts)).
- **Devtools.** *Timeline* lists every event of every run, *Faults* sets any fault per flow (latency, a 5xx, a conflict, a chance), and *Time travel* steps through the runs event by event ([`@mutaflow/devtools`](/packages/devtools)).

## How it is built

The flows are the ones an app would write; only the server actions are replaced by the pretend server. The source is in [`website/.vitepress/demo`](https://github.com/javaquasar/mutaflow/tree/main/website/.vitepress/demo):

```ts
const toggleTodo = createFlow({
  name: "toggleTodo",
  concurrency: { mode: "queue", key: (input) => input.id },
  action: (input, context) => server.toggleTodo(input, context), // context.mutationId
  optimistic: {
    target: todosKey,
    apply: (todos, input) => todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
    onSuccess: (todos, saved) => todos.map((todo) => (todo.id === saved.id ? saved : todo)),
  },
});

const outbox = createMutationOutbox({ storage: createMemoryOutboxStorage(), flows: [createTodo, toggleTodo, deleteTodo], events, store });
installFaultInjector(faults);

// In a component:
const toggle = useFlow(toggleTodo, { store, events, outbox, retries: 1 });
```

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

Start with **Try this** at the top of the demo: six short steps, each with what to do, what to watch for and the code behind it. *Reset demo* starts over at any time.

<MutaflowDemo />

## The network presets

- **Normal.** Every request is answered after 700 ms.
- **Offline.** Requests fail without an answer: changes stay on screen, marked *waiting*, and the outbox sends them when you go back to *Normal* ([Offline Outbox](/features/outbox)).
- **Lost answer.** The next request is saved, but its answer is lost; the retry is answered from the idempotency store ([Idempotent Retries](/features/idempotency)).
- **Server error.** The next two attempts fail with 503: the flow retries once, then the outbox sends the change later.
- **Slow network.** Every request waits 2.5 s more; the list does not.

The *Faults* tab sets any fault per flow: latency, a 5xx, a conflict, a chance ([Fault Injection](/features/fault-injection)).

The demo runs in this page, with a pretend server. To try a real Next.js server action, open [the published example on CodeSandbox](https://codesandbox.io/p/devbox/github/javaquasar/mutaflow/tree/main/examples/published-next-app).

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

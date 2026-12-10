// React Native / Expo: the outbox keeps changes in AsyncStorage while the
// phone is offline, shows them at once, and sends them when NetInfo says the
// network is back or the app returns to the foreground.
import { useEffect } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { AppState, Pressable, Text, View } from "react-native";
import { createFlow, createMutationEventStore, createResourceStore, type ResourceKey } from "mutaflow";
import { createMutationOutbox } from "mutaflow/outbox";
import { useFlow, useOutbox, useResource } from "mutaflow/react";
import { createMMKV } from "react-native-mmkv";
import { appStateTrigger, createAsyncStorageOutboxStorage, createMmkvOutboxStorage, netInfoTrigger } from "mutaflow/react-native";

type Todo = { id: string; title: string; done: boolean };

export const store = createResourceStore({ todos: [] as Todo[] });
const todosKey = "todos" as ResourceKey<Todo[]>;
export const events = createMutationEventStore();

export const toggleTodo = createFlow({
  name: "toggleTodo",
  action: async (input: { id: string; done: boolean }, { mutationId }) => {
    const response = await fetch(`https://api.example.com/todos/${input.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-mutaflow-mutation-id": mutationId },
      body: JSON.stringify({ done: input.done }),
    });
    return (await response.json()) as Todo;
  },
  optimistic: {
    target: "todos",
    apply: (todos: Todo[], input: { id: string; done: boolean }) =>
      todos.map((todo) => (todo.id === input.id ? { ...todo, done: input.done } : todo)),
  },
});

export const outbox = createMutationOutbox({ storage: createAsyncStorageOutboxStorage(AsyncStorage), flows: [toggleTodo], events, store });

// Or MMKV: synchronous and faster.
export const mmkvOutbox = createMutationOutbox({
  storage: createMmkvOutboxStorage(createMMKV({ id: "mutaflow" })),
  flows: [toggleTodo],
  events,
  store,
  name: "mmkv",
});

export function TodoScreen() {
  useEffect(() => outbox.start({ triggers: [netInfoTrigger(NetInfo), appStateTrigger(AppState)] }), []);
  const todos = useResource(todosKey, store) ?? [];
  const toggle = useFlow(toggleTodo, { store, events, outbox });
  const { entries } = useOutbox(outbox);

  return (
    <View>
      {todos.map((todo) => (
        <Pressable key={todo.id} onPress={() => toggle.run({ id: todo.id, done: !todo.done })}>
          <Text>
            {todo.done ? "✓" : "○"} {todo.title}
          </Text>
        </Pressable>
      ))}
      {entries.length > 0 ? <Text>{entries.length} changes will be sent when you are online</Text> : null}
    </View>
  );
}

// The "database": in memory, for the life of the server. Each visitor has two
// lists, one for each half of the page, so that nobody sees another's changes.
import type { Item } from "../src/lib/items.mutation.ts";

const MAX_LISTS = 1000;
const lists = new Map<string, Item[]>();

export function listFor(visitor: string, side: string): Item[] {
  const key = `${visitor}/${side}`;
  let list = lists.get(key);

  if (!list) {
    list = ["Milk", "Eggs"].map((name) => ({ id: crypto.randomUUID(), name, bought: false }));
    lists.set(key, list);
    // Forgets the oldest list, so the memory of a public demo does not grow.
    if (lists.size > MAX_LISTS) lists.delete(lists.keys().next().value!);
  }

  return list;
}

export function insertItem(list: Item[], name: string): Item {
  const item = { id: crypto.randomUUID(), name, bought: false };
  list.push(item);
  return item;
}

export function setBought(list: Item[], id: string, bought: boolean): Item | undefined {
  const item = list.find((entry) => entry.id === id);
  if (item) item.bought = bought;
  return item;
}

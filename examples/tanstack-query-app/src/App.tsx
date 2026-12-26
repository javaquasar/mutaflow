import { useState } from "react";

import { failNext, setOffline, useOffline, type Side } from "./lib/network";
import type { ItemList } from "./lists/types";
import { useMutaflowList } from "./lists/useMutaflowList";
import { usePlainList } from "./lists/usePlainList";

export function App() {
  const offline = useOffline();
  const mutaflow = useMutaflowList();
  const plain = usePlainList();
  const sides: [Side, ItemList][] = [
    ["mutaflow", mutaflow],
    ["plain", plain],
  ];
  const ready = Boolean(mutaflow.items && plain.items);

  /** Ticks the first two items, and the shop refuses the first. */
  function refuseFirst() {
    for (const [side, list] of sides) {
      const [first, second] = list.items!;
      failNext(side, "refuse");
      list.setBought({ id: first!.id, bought: !first!.bought });
      setTimeout(() => list.setBought({ id: second!.id, bought: !second!.bought }), 200);
    }
  }

  /** Adds bread; the shop saves it, and its answer never arrives. */
  function loseAnswer() {
    for (const [side, list] of sides) {
      failNext(side, "lose-answer");
      list.add("Bread");
    }
  }

  return (
    <main>
      <header>
        <h1>One shopping list, two ways to change it</h1>
        <p>
          Both lists are read with <code>useQuery</code> from the same API. Every button here does the same thing to both.
        </p>
      </header>

      <section className="scenarios" aria-label="Scenarios">
        <button type="button" disabled={!ready || offline} onClick={refuseFirst}>
          Tick two, the first is refused
        </button>
        <button type="button" disabled={!ready || offline} onClick={loseAnswer}>
          Add bread, lose the answer
        </button>
        <label>
          <input type="checkbox" checked={offline} onChange={(event) => setOffline(event.target.checked)} />
          Offline (change something, then reload the page)
        </label>
      </section>

      <div className="sides">
        <ListView title="mutaflow" list={mutaflow} offline={offline} />
        <ListView title="useMutation" list={plain} offline={offline} />
      </div>
    </main>
  );
}

function ListView({ title, list, offline }: { title: string; list: ItemList; offline: boolean }) {
  const [name, setName] = useState("");

  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim()) return;
          list.add(name.trim());
          setName("");
        }}
      >
        <input type="text" aria-label="New item" value={name} onChange={(event) => setName(event.target.value)} />
        <button>Add</button>
      </form>

      {list.items ? (
        <ul>
          {list.items.map((item, index) => (
            <li key={`${item.id}:${index}`} data-pending={item.pending || undefined}>
              <label>
                <input
                  type="checkbox"
                  checked={item.bought}
                  disabled={item.pending}
                  onChange={() => list.setBought({ id: item.id, bought: !item.bought })}
                />
                {item.name}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p>{offline ? "The list loads when you are back online." : "Loading…"}</p>
      )}

      {list.unsaved > 0 ? <p role="status">{list.unsaved} not saved yet</p> : null}
      {list.error ? <p role="alert">{list.error}</p> : null}
    </section>
  );
}

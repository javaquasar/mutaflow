import type { SetBoughtInput } from "../lib/items.mutation";
import type { ShownItem } from "../lib/queries";

/** What the page needs from each half: the same for both. */
export type ItemList = {
  items: ShownItem[] | undefined;
  error: string | undefined;
  /** Changes that the server does not have yet. */
  unsaved: number;
  add: (name: string) => void;
  setBought: (input: SetBoughtInput) => void;
};

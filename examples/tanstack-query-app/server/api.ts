// Both halves of the page have the same endpoints, delays and refusals. The
// mutaflow half answers through `createMutationHandler`; the other half is
// what one usually writes by hand.
import { Hono, type Context } from "hono";
import { actionFailure } from "mutaflow";
import { createMutationHandler, type MutationHandlerOptions } from "mutaflow/http";
import { createMemoryIdempotencyStore } from "mutaflow/next/server";

import { addItem, addItemInput, setBought as setBoughtMutation, setBoughtInput, type Item } from "../src/lib/items.mutation.ts";
import { insertItem, listFor, setBought } from "./items.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REFUSED = "The shop refused this change.";

/** Slow on purpose, so the optimistic update is visible. The page asks for a refusal with a header. */
async function work(request: Request): Promise<{ refused: boolean }> {
  const refused = request.headers.get("x-demo-refuse") === "1";
  await sleep(refused ? 600 : 1200);
  return { refused };
}

export const api = new Hono();

api.get("/api/:visitor/:side/items", async (c) => {
  await sleep(200);
  return c.json(listFor(c.req.param("visitor"), c.req.param("side")));
});

// --- mutaflow ---

type Ctx = { request: Request; visitor: string; list: Item[] };

// A retry with the same mutation id is answered from here. Use mutaflow/redis
// or mutaflow/postgres when there is more than one server process.
const store = createMemoryIdempotencyStore();

const options: MutationHandlerOptions<any, Ctx> = {
  ctx: (request) => {
    const visitor = new URL(request.url).pathname.split("/")[2]!;
    return { request, visitor, list: listFor(visitor, "mutaflow") };
  },
  idempotency: { store, scope: (_input, { visitor }) => visitor },
};

const handleAdd = createMutationHandler(
  addItem,
  async ({ name }, _context, { request, list }) =>
    (await work(request)).refused ? actionFailure({ code: "refused", message: REFUSED }) : insertItem(list, name),
  options,
);

const handleSetBought = createMutationHandler(
  setBoughtMutation,
  async ({ id, bought }, _context, { request, list }) => {
    if ((await work(request)).refused) return actionFailure({ code: "refused", message: REFUSED });
    return setBought(list, id, bought) ?? actionFailure({ code: "not_found", message: "This item is gone." });
  },
  options,
);

api.post("/api/:visitor/mutaflow/add", (c) => handleAdd(c.req.raw));
api.post("/api/:visitor/mutaflow/set-bought", (c) => handleSetBought(c.req.raw));

// --- useMutation ---

const plainList = (c: Context) => listFor(c.req.param("visitor")!, "plain");

api.post("/api/:visitor/plain/add", async (c) => {
  const input = addItemInput.safeParse(await c.req.json());
  if (!input.success) return c.json({ message: "Invalid input" }, 422);
  if ((await work(c.req.raw)).refused) return c.json({ message: REFUSED }, 409);
  return c.json(insertItem(plainList(c), input.data.name));
});

api.post("/api/:visitor/plain/set-bought", async (c) => {
  const input = setBoughtInput.safeParse(await c.req.json());
  if (!input.success) return c.json({ message: "Invalid input" }, 422);
  if ((await work(c.req.raw)).refused) return c.json({ message: REFUSED }, 409);
  const item = setBought(plainList(c), input.data.id, input.data.bought);
  return item ? c.json(item) : c.json({ message: "This item is gone." }, 404);
});

// Type-level tests: a saga behind a mutation action, with typed failure codes and a scope.
import { actionFailure } from "mutaflow";
import { defineMutation } from "mutaflow/next";
import { createMutationAction } from "mutaflow/next/server";
import { createMemorySagaStore, createSagaRunner, defineSaga } from "mutaflow/saga";

type CheckoutInput = { sku: string; userId: string };
type Order = { orderId: string };

const checkoutMutation = defineMutation<CheckoutInput, Order, "out_of_stock">({ name: "checkout" });

// A saga that declares the mutation's codes fits its handler.
const checkout = createSagaRunner(
  defineSaga<CheckoutInput, Order, "out_of_stock">({
    name: "checkout",
    steps: [{ name: "reserve", run: async () => actionFailure({ code: "out_of_stock" }) }],
  }),
  { store: createMemorySagaStore() },
);

createMutationAction(checkoutMutation, (input, context) => checkout(input, { mutationId: context?.mutationId, scope: input.userId }), {});

// Without the codes, its failures have any code, which the handler refuses.
const untyped = createSagaRunner(defineSaga<CheckoutInput, Order>({ name: "untyped", steps: [] }));

createMutationAction(
  checkoutMutation,
  // @ts-expect-error the saga's code is a plain string
  (input, context) => untyped(input, { mutationId: context?.mutationId }),
  {},
);

// status() takes the scope of the run.
void checkout.status("m-1", { scope: "user-1" });

// Regression guard. This file is checked first (the name sorts first).
//
// Inferring the generics of `runFlow` from a FormFlowDefinition made TypeScript
// cache a wrong variance for FlowDefinition. After that, a mismatched result or
// state type passed everywhere in the program, and the `@ts-expect-error`
// checks in failures.ts, forms.ts and resources.ts became unused. FlowDefinition
// now declares its variance (`in out`), so this call cannot change it.
import { runFlow, type FormFlowDefinition } from "mutaflow";

type Input = { title: string };

declare const formFlow: FormFlowDefinition<Input, { id: string; title: string }>;
export const runFormFlow = () => runFlow(formFlow, { title: "a" });

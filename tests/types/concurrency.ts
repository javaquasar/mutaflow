import { runFlow, type FlowDefinition, type FormFlowDefinition } from "mutaflow";
type T = { id: string; done: boolean };
declare const f: FlowDefinition<T, boolean>;
export const r = () => runFlow<T, boolean>(f, { id: "1", done: true });

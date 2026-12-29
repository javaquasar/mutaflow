import { createContext, createElement, useContext, useMemo, type ReactElement, type ReactNode } from "react";

import { getFlowName } from "../core/runFlow.js";
import type { MutationOutbox } from "../outbox.js";
import type { FlowDefinition, FlowRunJournal, UseFlowOptions } from "../types.js";

/** What the hooks below a `MutaflowProvider` use when they are not given their own. */
export type MutaflowSettings = Pick<UseFlowOptions, "store" | "events" | "retries" | "faults" | "cancelOnUnmount"> & {
  /**
   * Used by the flows it was created with (`flows`), and only by them: the
   * outbox could not send the others again. The other flows run without it.
   */
  outbox?: MutationOutbox;
  /** For `useOptimisticFlow` and `useFlowForm`; see their `refresh` option. */
  refresh?: () => unknown;
};

export type MutaflowProviderProps = MutaflowSettings & { children?: ReactNode };

const noSettings: MutaflowSettings = {};
const SettingsContext = /* @__PURE__ */ createContext(noSettings);

/** The settings of the providers above. */
export function useSettings(): MutaflowSettings {
  return useContext(SettingsContext);
}

/**
 * Settings for every mutaflow hook below it, instead of passing them to each:
 *
 * ```tsx
 * "use client";
 * export function Providers({ children }: { children: React.ReactNode }) {
 *   return (
 *     <MutaflowProvider store={store} events={events} outbox={outbox} retries={1}>
 *       {children}
 *     </MutaflowProvider>
 *   );
 * }
 *
 * const toggle = useFlow(toggleTodoFlow);
 * const todos = useResource(todosKey);
 * ```
 *
 * An option passed to a hook wins. A provider inside another one changes only
 * the settings it names.
 */
export function MutaflowProvider({ children, ...own }: MutaflowProviderProps): ReactElement {
  const above = useSettings();
  const { store, events, outbox, retries, faults, cancelOnUnmount, refresh } = own;

  const settings = useMemo(
    () => withDefaults({ store, events, outbox, retries, faults, cancelOnUnmount, refresh }, above),
    [above, store, events, outbox, retries, faults, cancelOnUnmount, refresh],
  );

  return createElement(SettingsContext.Provider, { value: settings }, children);
}

/** `options`, with what they leave out (or `undefined`) taken from `defaults`. */
function withDefaults<TOptions extends object>(options: TOptions, defaults: MutaflowSettings): TOptions & MutaflowSettings {
  const merged: Record<string, unknown> = { ...defaults };

  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined) {
      merged[name] = value;
    }
  }

  return merged as TOptions & MutaflowSettings;
}

/** The options of a hook that runs `flow`, completed by the provider. */
export function useFlowSettings<TOptions extends { outbox?: FlowRunJournal }>(
  flow: FlowDefinition<any, any, any, any>,
  options: TOptions,
): TOptions & Omit<MutaflowSettings, "outbox"> {
  const { outbox, ...settings } = useSettings();
  const shared = outbox && outbox.accepts?.(getFlowName(flow)) !== false ? { ...settings, outbox } : settings;

  return withDefaults(options, shared);
}

/** For a hook that cannot work without the setting. */
export function required<TValue>(value: TValue | undefined, hook: string, name: keyof MutaflowSettings): TValue {
  if (value === undefined) {
    throw new Error(`${hook}: pass \`${name}\`, or render the component inside <MutaflowProvider ${name}={${name}}>.`);
  }

  return value;
}

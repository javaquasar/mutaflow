/**
 * Calls each listener with the arguments. A listener that throws is reported
 * and the others are still called: a bug in a subscriber (a component, the
 * devtools, the app's own code) must not fail a run or hide a change.
 */
export function notifyListeners<TArgs extends unknown[]>(listeners: Iterable<(...args: TArgs) => void>, args: TArgs, what: string): void {
  // A copy: a listener may unsubscribe itself, or another, while it runs.
  for (const listener of [...listeners]) {
    try {
      listener(...args);
    } catch (error) {
      console.error(`[mutaflow] ${what} listener failed`, error);
    }
  }
}

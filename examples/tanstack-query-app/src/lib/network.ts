// The network of this page, with trouble on request: the buttons at the top
// make the next change of each half fail, and turn the connection off. Both
// halves send everything through `demoFetch`.
import { onlineManager } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

export type Side = "mutaflow" | "plain";
export type Fault = "refuse" | "lose-answer";

// Whose lists the server shows. Kept, so that a reload shows them again.
let visitor = localStorage.getItem("visitor");
if (!visitor) {
  visitor = crypto.randomUUID();
  localStorage.setItem("visitor", visitor);
}

export const apiUrl = (side: Side, path: string) => `/api/${visitor}/${side}/${path}`;

const faults = new Map<Side, Fault>();

/** The next change that `side` sends goes wrong in this way. */
export function failNext(side: Side, fault: Fault) {
  faults.set(side, fault);
}

// In sessionStorage, so the page is still offline after a reload.
let offline = sessionStorage.getItem("offline") === "1";
const listeners = new Set<() => void>();
onlineManager.setOnline(!offline);

export function setOffline(value: boolean) {
  offline = value;
  sessionStorage.setItem("offline", value ? "1" : "0");
  // TanStack Query pauses its queries and mutations while it is offline.
  onlineManager.setOnline(!value);
  for (const listener of listeners) listener();
}

export function onOfflineChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const isOffline = () => offline;
export const useOffline = () => useSyncExternalStore(onOfflineChange, isOffline);

const connectionLost = () => new TypeError("Failed to fetch");

export function demoFetch(side: Side): typeof fetch {
  return async (url, init) => {
    if (offline) throw connectionLost();

    const headers = new Headers(init?.headers);
    let fault: Fault | undefined;
    if (init?.method === "POST") {
      fault = faults.get(side);
      faults.delete(side);
    }
    if (fault === "refuse") headers.set("x-demo-refuse", "1");

    const response = await fetch(url, { ...init, headers });
    // The server has made the change, and the browser never hears of it.
    if (fault === "lose-answer") throw connectionLost();
    return response;
  };
}

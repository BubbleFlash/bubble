import { useSyncExternalStore } from "react";

const STORAGE_KEY = "bubble.snowfall";

function readPreference() {
  try {
    return localStorage.getItem(STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

let enabled = readPreference();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function syncPreference(next: boolean) {
  if (next === enabled) return;
  enabled = next;
  listeners.forEach((listener) => listener());
}

window.addEventListener("storage", (event) => {
  if (event.key === STORAGE_KEY || event.key === null) {
    syncPreference(readPreference());
  }
});

export function setSnowfallEnabled(next: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, next ? "on" : "off");
  } catch {
    // Keep the choice in memory if this browser blocks storage.
  }
  syncPreference(next);
}

export function useSnowfallEnabled() {
  return useSyncExternalStore(subscribe, () => enabled);
}

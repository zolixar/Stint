import { useSyncExternalStore } from "react";

/** The choices of this visit, for browsers that don't let Stint save them. */
const unsaved = new Map<string, string>();
const listeners = new Set<() => void>();

function read(key: string): string | null {
  try {
    return unsaved.get(key) ?? localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * A choice about how Stint looks, kept in this browser. `apply` puts it on the page: when it is
 * made here or in another tab, and when the computer switches between light and dark.
 */
export function preference<T extends string>(key: string, parse: (saved: string | null) => T, apply: (value: T) => void) {
  const current = () => parse(read(key));
  const subscribe = (onChange: () => void) => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key) return;
      apply(current());
      onChange();
    };
    const onSystem = () => apply(current());
    const system = matchMedia("(prefers-color-scheme: dark)");
    listeners.add(onChange);
    window.addEventListener("storage", onStorage);
    system.addEventListener("change", onSystem);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener("storage", onStorage);
      system.removeEventListener("change", onSystem);
    };
  };
  const choose = (value: T) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      unsaved.set(key, value);
    }
    apply(value);
    listeners.forEach((changed) => changed());
  };
  // The server doesn't know the choice. The script in <head> has already put it on the page.
  const usePreference = () => useSyncExternalStore(subscribe, current, () => parse(null));
  return [usePreference, choose] as const;
}

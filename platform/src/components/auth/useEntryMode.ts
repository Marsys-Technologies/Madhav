"use client";

import { useSyncExternalStore } from "react";

function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
}

// Only carry the choice of input mode through help links, never identifiers.
export function useEntryMode() {
  const email = useSyncExternalStore(
    subscribe,
    () => new URLSearchParams(window.location.search).get("mode") === "email",
    () => false,
  );
  return email ? "email" : "username";
}

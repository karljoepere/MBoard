"use client";

import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

/**
 * False during server rendering and hydration, true once the client has taken over. Controls that
 * only work with JavaScript (disclosures, "Show more") stay disabled until then, so an early click
 * is never silently lost.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false
  );
}

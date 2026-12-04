"use client";

import { useEffect } from "react";

/**
 * Sets `data-hydrated="true"` on the document element once React has hydrated the page, so the
 * end-to-end tests can wait for a page to be interactive instead of clicking server-rendered
 * controls whose handlers are not attached yet. It renders nothing and changes no behaviour.
 *
 * The root layout renders it after the page, and the app has no Suspense boundaries (no
 * `loading.tsx`), so the whole page hydrates in the same commit and this effect runs after it.
 * Client-side navigations keep the attribute; a full load starts without it.
 */
export function HydrationMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);
  return null;
}

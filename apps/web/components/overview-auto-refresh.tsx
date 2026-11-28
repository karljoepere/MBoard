"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

import {
  browserRefresherEnvironment,
  startVisibilityRefresher
} from "@/lib/client/visibility-refresher";

export const OVERVIEW_REFRESH_INTERVAL_MS = 60_000;

/**
 * Re-renders the Overview Server Component from the database (no provider call, no new endpoint)
 * while the tab is visible. `router.refresh()` runs inside a transition so its pending state
 * prevents overlapping refreshes.
 */
export function OverviewAutoRefresh({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const pendingRef = useRef(false);

  useEffect(() => {
    pendingRef.current = isPending;
  }, [isPending]);

  useEffect(() => {
    if (!enabled) return;
    return startVisibilityRefresher({
      environment: browserRefresherEnvironment(),
      intervalMs: OVERVIEW_REFRESH_INTERVAL_MS,
      resumeGapMs: 2_000,
      isBusy: () => pendingRef.current,
      refresh: () => startTransition(() => router.refresh())
    });
  }, [enabled, router]);

  return null;
}

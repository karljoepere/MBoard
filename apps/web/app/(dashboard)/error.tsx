"use client";

import { ErrorPanel } from "@/components/error-panel";

/**
 * A page of the dashboard failed (M12h): the layout with its navigation stays. "Try again" asks
 * the server for the page again. When the layout itself fails, `app/error.tsx` is shown.
 */
export default function DashboardError({ retry }: { error: Error; retry: () => void }) {
  return <ErrorPanel onRetry={retry} />;
}

"use client";

import { Brand } from "@/components/brand";
import { ErrorPanel } from "@/components/error-panel";

/**
 * Failures outside the dashboard pages and in the dashboard layout itself, for example a page that
 * is opened while the database is down (M12h). The navigation needs the account and its cars, so
 * it can't be shown here.
 */
export default function RootError({ retry }: { error: Error; retry: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-4">
      <Brand className="justify-center" />
      <ErrorPanel onRetry={retry} />
    </main>
  );
}

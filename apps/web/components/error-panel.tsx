"use client";

import { Button } from "@/components/ui/button";

/**
 * What the error pages show (M12h). It names no cause: the server's error reaches the browser only
 * as a digest, and the details are in the server log.
 */
export function ErrorPanel({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mx-auto max-w-md py-16 text-center" data-testid="page-error">
      <h1 className="text-2xl font-bold tracking-tight">This page couldn&apos;t be loaded</h1>
      <p className="mt-3 text-sm leading-6 text-muted">
        MBoard can&apos;t show it right now. Nothing you saved is lost. Try again in a moment.
      </p>
      <Button type="button" className="mt-6" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

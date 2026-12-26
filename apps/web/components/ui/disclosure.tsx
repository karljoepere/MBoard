import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A collapsed group on the native `<details>` element: it works without JavaScript, opens with
 * Enter or Space on its summary and is found by the browser's find-in-page. Used by the guest page
 * (M11b) and Settings › Help (M12c).
 */
export function Disclosure({
  heading,
  children,
  className,
  testId
}: {
  heading: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <details className={cn("rounded-2xl border border-border", className)} data-testid={testId}>
      <summary className="min-h-11 rounded px-4 py-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {heading}
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}

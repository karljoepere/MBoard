import Link from "next/link";

import { cn } from "@/lib/utils";

export function Brand({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)} aria-label="MBoard">
      <span className="flex -skew-x-[18deg] gap-1" aria-hidden="true">
        <span className="h-6 w-2.5 rounded-sm bg-accent" />
        <span className="h-6 w-2.5 rounded-sm bg-primary" />
        <span className="h-6 w-2.5 rounded-sm bg-danger-strong" />
      </span>
      <span>
        <span className="block text-xl font-extrabold tracking-tight text-foreground">MBoard</span>
        {!compact && (
          <span className="block text-[9px] font-semibold tracking-[0.18em] text-muted">
            YOUR M. IN FOCUS.
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * The MBoard logo as a link to Overview (desktop sidebar and phone header). The link's accessible
 * name replaces the logo text for assistive technology.
 */
export function BrandHomeLink({
  compact = false,
  className
}: {
  compact?: boolean;
  className?: string;
}) {
  return (
    <Link
      href="/"
      aria-label="MBoard, go to Overview"
      data-testid="brand-home-link"
      className={cn(
        "inline-flex min-h-11 items-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
    >
      <Brand compact={compact} />
    </Link>
  );
}

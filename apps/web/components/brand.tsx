import { cn } from "@/lib/utils";

export function Brand({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)} aria-label="MBoard">
      <span className="flex -skew-x-[18deg] gap-1" aria-hidden="true">
        <span className="h-6 w-2.5 rounded-sm bg-accent" />
        <span className="h-6 w-2.5 rounded-sm bg-primary" />
        <span className="h-6 w-2.5 rounded-sm bg-danger" />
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

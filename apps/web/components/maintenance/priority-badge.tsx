import type { ActionItemPriority } from "@mboard/domain";

import { priorityBadge } from "@/lib/action-item-presentation";
import { cn } from "@/lib/utils";

/** "High", "Medium" or "Low" in its token colour; the text is always shown (never colour alone). */
export function PriorityBadge({
  priority,
  className
}: {
  priority: ActionItemPriority;
  className?: string;
}) {
  const badge = priorityBadge(priority);
  return (
    <span
      data-testid="priority-badge"
      data-priority={priority}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-semibold",
        badge.className,
        className
      )}
    >
      <span className="sr-only">Priority: </span>
      {badge.label}
    </span>
  );
}

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { StampedText } from "@/components/measurement-time";
import { Card } from "@/components/ui/card";
import type { DetailLine } from "@/lib/overview-presentation";
import { cn } from "@/lib/utils";

/**
 * An Overview primary card. Each fact is its own line (no " · " separators, M6): the main value,
 * optional sub-lines and the detail lines, where the age in "BMW (2 h ago)" renders as `<time>`
 * with the exact time as its tooltip. With `accessibleDetail` the visible lines are hidden from screen readers in
 * favour of that one exact sentence.
 */
export function MetricCard({
  accessibleDetail,
  lines = [],
  icon: Icon,
  label,
  sublines = [],
  value,
  corner,
  note,
  children,
  className,
  testId
}: {
  accessibleDetail?: string;
  lines?: DetailLine[];
  icon: LucideIcon;
  label: string;
  /** Lines directly below the value, for example "226 km range". */
  sublines?: readonly string[];
  value?: string;
  /** For example the season icon of the Current tire setup card. */
  corner?: ReactNode;
  /** One quiet sentence below the detail lines, for example that the reading is old. */
  note?: string | null;
  /** Card-specific content below the label (instead of a single value). */
  children?: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <Card className={cn("min-w-0 p-3 sm:p-4", className)} aria-label={label} data-testid={testId}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent sm:size-9">
          <Icon className="size-4 sm:size-[18px]" aria-hidden="true" />
        </span>
        <p className="min-w-0 flex-1 text-xs leading-4 text-muted sm:text-sm">{label}</p>
        {corner}
      </div>
      {value !== undefined ? (
        <p className="mt-2 break-words text-lg font-bold leading-6 tracking-tight text-foreground sm:text-xl">
          {value}
        </p>
      ) : null}
      {sublines.map((line) => (
        <p key={line} className="mt-0.5 text-xs font-medium leading-4 text-foreground/90">
          {line}
        </p>
      ))}
      {children}
      {lines.length > 0 ? (
        <div className="mt-0.5 break-words text-[11px] leading-4 text-muted">
          <div aria-hidden={accessibleDetail ? true : undefined}>
            {lines.map((line, index) => (
              <p key={`${index}-${line.text}`}>
                <StampedText
                  text={line.text}
                  stamp={line.stamp}
                  announceExact={!accessibleDetail}
                />
              </p>
            ))}
          </div>
          {accessibleDetail ? <span className="sr-only">{accessibleDetail}</span> : null}
        </div>
      ) : null}
      {note ? <p className="mt-0.5 break-words text-[11px] leading-4 text-muted">{note}</p> : null}
    </Card>
  );
}

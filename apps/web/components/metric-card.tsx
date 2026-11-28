import type { LucideIcon } from "lucide-react";

import { Card } from "@/components/ui/card";

export function MetricCard({
  accessibleDetail,
  detail,
  icon: Icon,
  label,
  subline,
  value
}: {
  accessibleDetail?: string;
  detail: string;
  icon: LucideIcon;
  label: string;
  subline?: string | null;
  value: string;
}) {
  return (
    <Card className="min-w-0 p-3 sm:p-4" aria-label={label}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent sm:size-9">
          <Icon className="size-4 sm:size-[18px]" aria-hidden="true" />
        </span>
        <p className="min-w-0 text-xs leading-4 text-muted sm:text-sm">{label}</p>
      </div>
      <p className="mt-2 break-words text-lg font-bold leading-6 tracking-tight text-foreground sm:text-xl">
        {value}
      </p>
      {subline ? (
        <p className="mt-0.5 text-xs font-medium leading-4 text-foreground/90">{subline}</p>
      ) : null}
      <p className="mt-0.5 break-words text-[11px] leading-4 text-muted">
        {accessibleDetail ? (
          <>
            <span aria-hidden="true">{detail}</span>
            <span className="sr-only">{accessibleDetail}</span>
          </>
        ) : (
          detail
        )}
      </p>
    </Card>
  );
}

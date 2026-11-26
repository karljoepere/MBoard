import type { LucideIcon } from "lucide-react";

import { Card } from "@/components/ui/card";

export function MetricCard({
  detail,
  icon: Icon,
  label,
  secondary = false,
  value
}: {
  detail: string;
  icon: LucideIcon;
  label: string;
  secondary?: boolean;
  value: string;
}) {
  if (secondary) {
    return (
      <Card className="flex min-w-0 items-start gap-3 p-3.5 sm:p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
          <Icon className="size-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-xs leading-4 text-muted">{label}</p>
          <p className="mt-0.5 text-lg font-bold leading-6 tracking-tight text-foreground">
            {value}
          </p>
          <p className="mt-0.5 text-[11px] leading-4 text-muted">{detail}</p>
        </div>
      </Card>
    );
  }

  return (
    <Card className="min-w-0 p-3 sm:p-4">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent sm:size-9">
          <Icon className="size-4 sm:size-[18px]" aria-hidden="true" />
        </span>
        <p className="min-w-0 text-xs leading-4 text-muted sm:text-sm">{label}</p>
      </div>
      <p className="mt-2 break-words text-lg font-bold leading-6 tracking-tight text-foreground sm:text-xl">
        {value}
      </p>
      <p className="mt-0.5 text-[11px] leading-4 text-muted">{detail}</p>
    </Card>
  );
}

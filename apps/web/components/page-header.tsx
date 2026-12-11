import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function PageHeader({
  actions,
  description,
  eyebrow,
  icon: Icon,
  title
}: {
  /** Optional page-level actions: below the description, beside the title from the `lg` breakpoint. */
  actions?: ReactNode;
  description?: string;
  eyebrow?: string;
  icon?: LucideIcon;
  title: string;
}) {
  const heading = (
    <div className="flex items-center gap-3">
      {Icon && (
        <span className="hidden size-11 items-center justify-center rounded-xl border border-accent/20 bg-accent/[0.06] sm:flex">
          <Icon className="size-5 text-accent" aria-hidden="true" />
        </span>
      )}
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{title}</h1>
        {description ? (
          <p className="mt-1 max-w-3xl text-sm leading-6 text-muted sm:text-base">{description}</p>
        ) : null}
      </div>
    </div>
  );
  return (
    <header className="mb-6">
      {eyebrow && (
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          {eyebrow}
        </p>
      )}
      {actions ? (
        <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
          <div className="min-w-0">{heading}</div>
          <div
            data-testid="page-header-actions"
            className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1"
          >
            {actions}
          </div>
        </div>
      ) : (
        heading
      )}
    </header>
  );
}

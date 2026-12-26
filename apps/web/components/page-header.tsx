import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * An app page's title with its icon. Since M12c (owner's site sweep, 26 Dec 2026) app pages carry
 * no description line under the title; explanations live in Settings › Help.
 */
export function PageHeader({
  actions,
  icon: Icon,
  title
}: {
  /** Optional page-level actions: below the title, beside it from the `lg` breakpoint. */
  actions?: ReactNode;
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
      <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{title}</h1>
    </div>
  );
  return (
    <header className="mb-6">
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

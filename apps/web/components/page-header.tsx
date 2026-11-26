import type { LucideIcon } from "lucide-react";

export function PageHeader({
  description,
  eyebrow,
  icon: Icon,
  title
}: {
  description: string;
  eyebrow?: string;
  icon?: LucideIcon;
  title: string;
}) {
  return (
    <header className="mb-6">
      {eyebrow && (
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          {eyebrow}
        </p>
      )}
      <div className="flex items-center gap-3">
        {Icon && (
          <span className="hidden size-11 items-center justify-center rounded-xl border border-accent/20 bg-accent/[0.06] sm:flex">
            <Icon className="size-5 text-accent" aria-hidden="true" />
          </span>
        )}
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{title}</h1>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-muted sm:text-base">{description}</p>
        </div>
      </div>
    </header>
  );
}

import { CircleDashed, LockKeyhole, type LucideIcon } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

export function PlaceholderPage({
  description,
  icon,
  milestone,
  planned,
  title
}: {
  description: string;
  icon: LucideIcon;
  milestone: string;
  planned: readonly string[];
  title: string;
}) {
  return (
    <>
      <PageHeader description={description} icon={icon} title={title} eyebrow="Application shell" />
      <Card className="overflow-hidden">
        <div className="border-b border-border bg-[linear-gradient(110deg,rgba(40,85,169,0.16),transparent_58%)] p-6 sm:p-8">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-accent/20 bg-accent/[0.07]">
            <CircleDashed className="size-6 text-accent" aria-hidden="true" />
          </div>
          <h2 className="mt-5 text-xl font-semibold">No records loaded</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
            This route is part of the approved navigation shell. Its data model and workflows are
            intentionally deferred to {milestone}; no placeholder control on this page saves data.
          </p>
        </div>
        <div className="grid md:grid-cols-[1.2fr_0.8fr]">
          <CardContent className="p-6 sm:p-8">
            <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-muted">
              Approved future scope
            </h3>
            <ul className="mt-4 grid gap-3">
              {planned.map((item) => (
                <li key={item} className="flex gap-3 text-sm leading-6 text-foreground">
                  <span
                    className="mt-2 size-1.5 shrink-0 rounded-full bg-accent"
                    aria-hidden="true"
                  />
                  {item}
                </li>
              ))}
            </ul>
          </CardContent>
          <CardHeader className="flex-col justify-center border-t border-border bg-black/10 p-6 md:border-l md:border-t-0 sm:p-8">
            <LockKeyhole className="size-5 text-muted" aria-hidden="true" />
            <h3 className="mt-3 text-base font-semibold">Protected by milestone boundaries</h3>
            <p className="text-sm leading-6 text-muted">
              Authentication, persistence, uploads, and provider connections are not implemented in
              bootstrap. This is a visual shell only.
            </p>
          </CardHeader>
        </div>
      </Card>
    </>
  );
}

import type { OverviewSnapshot } from "@mboard/domain";
import { CarFront, RadioTower } from "lucide-react";
import Link from "next/link";

import { Card } from "@/components/ui/card";

export function OverviewHero({ overview }: { overview: OverviewSnapshot }) {
  return (
    <Card className="relative isolate mb-4 min-h-56 overflow-hidden p-5 sm:p-7">
      <div
        className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_76%_44%,rgba(40,85,169,0.42),transparent_24rem),linear-gradient(115deg,rgba(23,26,33,0.98),rgba(9,12,16,0.76))]"
        aria-hidden="true"
      />
      <div
        className="absolute -right-4 top-0 -z-10 flex -skew-x-[20deg] gap-2 opacity-70"
        aria-hidden="true"
      >
        <span className="h-64 w-9 bg-accent/70" />
        <span className="h-64 w-9 bg-primary" />
        <span className="h-64 w-9 bg-danger/80" />
      </div>
      <CarFront
        className="absolute bottom-4 right-16 -z-10 hidden size-56 text-white/[0.07] sm:block lg:size-64"
        strokeWidth={0.7}
        aria-hidden="true"
      />
      <div className="max-w-xl">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          Fictional demo vehicle
        </p>
        <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
          {overview.vehicle.model}
        </h2>
        <p className="mt-2 text-sm text-muted">
          {overview.vehicle.chassis} <span aria-hidden="true">·</span> {overview.vehicle.year}{" "}
          <span aria-hidden="true">·</span> Engine not recorded
        </p>
        <div className="mt-6 inline-flex items-center gap-2 rounded-full border border-accent/20 bg-background/50 px-3 py-2 text-xs font-medium text-foreground">
          <RadioTower className="size-4 text-muted" aria-hidden="true" />
          No live connection — deterministic demo snapshot
        </div>
        <div className="mt-5">
          <Link
            href="/factory-specification"
            className="inline-flex min-h-11 items-center text-sm font-semibold text-accent underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            View factory specification placeholder <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
    </Card>
  );
}

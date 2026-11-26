import { RadioTower } from "lucide-react";
import Link from "next/link";

import { Card } from "@/components/ui/card";

export function OverviewHero({
  vehicle,
  connectionMode = "manual"
}: {
  vehicle: {
    model: string;
    chassis: string | null;
    modelYear: number | null;
    engine: string | null;
  };
  connectionMode?: "manual" | "mock" | "personal";
}) {
  const identity = [vehicle.chassis, vehicle.modelYear, vehicle.engine]
    .filter((value) => value !== null)
    .join(" · ");
  return (
    <Card className="relative isolate mb-3 min-h-48 overflow-hidden p-4 sm:p-6">
      <div
        className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_76%_44%,rgba(40,85,169,0.42),transparent_24rem),linear-gradient(115deg,rgba(23,26,33,0.98),rgba(9,12,16,0.76))]"
        aria-hidden="true"
      />
      <div
        className="absolute right-0 top-0 -z-10 flex -skew-x-[20deg] gap-1.5 opacity-25 sm:-right-3 sm:gap-2 sm:opacity-55"
        aria-hidden="true"
      >
        <span className="h-52 w-5 bg-accent/70 sm:h-56 sm:w-8" />
        <span className="h-52 w-5 bg-primary sm:h-56 sm:w-8" />
        <span className="h-52 w-5 bg-danger/80 sm:h-56 sm:w-8" />
      </div>
      <div className="max-w-xl">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          Selected vehicle
        </p>
        <h2 className="mt-2 max-w-[85%] text-2xl font-bold tracking-tight sm:text-3xl">
          {vehicle.model}
        </h2>
        <p className="mt-1.5 text-sm text-muted">{identity || "Identity details not recorded"}</p>
        <div className="mt-4 inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border border-accent/20 bg-background/60 px-3 py-1.5 text-xs font-medium text-foreground">
          <RadioTower className="size-4 text-muted" aria-hidden="true" />
          {connectionMode === "mock"
            ? "Synthetic mock mode"
            : connectionMode === "personal"
              ? "Personal CarData mode"
              : "Manual mode"}
        </div>
        <div className="mt-3">
          <Link
            href="/factory-specification"
            className="inline-flex min-h-11 items-center text-sm font-semibold text-accent underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Factory specification <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
    </Card>
  );
}

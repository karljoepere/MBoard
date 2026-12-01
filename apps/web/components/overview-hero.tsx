import { RadioTower } from "lucide-react";

import { Card } from "@/components/ui/card";

export function OverviewHero({
  vehicle,
  modeLabel
}: {
  vehicle: {
    model: string;
    chassis: string | null;
    modelYear: number | null;
    engine: string | null;
  };
  modeLabel: string;
}) {
  // M6: no " · " separators on Overview cards; each identity fact is its own line.
  const identity = [vehicle.chassis, vehicle.modelYear, vehicle.engine]
    .filter((value) => value !== null)
    .map(String);
  return (
    <Card className="relative isolate mb-3 overflow-hidden p-4 sm:min-h-40 sm:p-6">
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
        <span className="h-52 w-5 bg-danger-strong/80 sm:h-56 sm:w-8" />
      </div>
      <div className="max-w-xl">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          Selected vehicle
        </p>
        <h2 className="mt-2 max-w-[85%] text-2xl font-bold tracking-tight sm:text-3xl">
          {vehicle.model}
        </h2>
        {identity.length > 0 ? (
          <ul className="mt-1.5 text-sm text-muted" data-testid="vehicle-identity">
            {identity.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-sm text-muted">Identity details not recorded</p>
        )}
        <div
          data-testid="mode-badge"
          className="mt-4 inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border border-accent/20 bg-background/60 px-3 py-1.5 text-xs font-medium text-foreground"
        >
          <RadioTower className="size-4 text-muted" aria-hidden="true" />
          {modeLabel}
        </div>
      </div>
    </Card>
  );
}

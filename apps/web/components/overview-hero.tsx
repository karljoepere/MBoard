import { ChevronRight, RadioTower } from "lucide-react";
import Link from "next/link";

import { Card } from "@/components/ui/card";
import { vehicleMetaLine } from "@/lib/overview-presentation";

/** The accent link style of Overview (as "Manage vehicle"). */
const accentLinkClassName =
  "inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function OverviewHero({
  vehicle,
  modeLabel,
  paint = null,
  image = null
}: {
  vehicle: {
    model: string;
    chassis: string | null;
    modelYear: number | null;
    engine: string | null;
  };
  modeLabel: string;
  /** M10a: the factory paint as text (no code, no colour swatch). */
  paint?: string | null;
  /** M10a: the BMW vehicle image, shown mirrored (CSS only; the stored file is unchanged). */
  image?: { src: string; alt: string } | null;
}) {
  // M6 follow-up: the known model metadata on one dense line, "F87 · 2020 · S55".
  const meta = vehicleMetaLine(vehicle);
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
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 max-w-xl sm:flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
            Selected vehicle
          </p>
          <h2 className="mt-2 max-w-[85%] text-2xl font-bold tracking-tight sm:text-3xl">
            {vehicle.model}
          </h2>
          {meta ? (
            <p className="mt-1.5 text-sm text-muted" data-testid="vehicle-identity">
              {meta}
            </p>
          ) : (
            <p className="mt-1.5 text-sm text-muted">Identity details not recorded</p>
          )}
          {paint ? (
            <p className="mt-1 break-words text-sm" data-testid="vehicle-paint">
              {paint}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <div
              data-testid="mode-badge"
              className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border border-accent/20 bg-background/60 px-3 py-1.5 text-xs font-medium text-foreground"
            >
              <RadioTower className="size-4 text-muted" aria-hidden="true" />
              {modeLabel}
            </div>
            <Link
              href="/factory-specification"
              className={accentLinkClassName}
              data-testid="factory-link"
            >
              Factory specification
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
        </div>
        {image ? (
          // Mirrored so the nose points left (owner decision); kept clear of the stripes from
          // 640 px, above the text at full card width on phones.
          // eslint-disable-next-line @next/next/no-img-element -- private, authenticated image route
          <img
            src={image.src}
            alt={image.alt}
            width={1000}
            height={600}
            className="order-first h-auto w-full object-contain [transform:scaleX(-1)] sm:order-none sm:mr-20 sm:w-[40%] sm:max-w-xs lg:mr-28 lg:max-w-sm"
            data-testid="hero-image"
          />
        ) : null}
      </div>
    </Card>
  );
}

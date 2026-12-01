import type { TireDistance, TireSetRecord, WheelSetRecord } from "@mboard/domain";
import type { ReactNode } from "react";

import { TireTypeBadge } from "@/components/tires/tire-type-icon";
import {
  distanceNote,
  distanceOnTiresLine,
  spacerLine,
  tiresBoxLine,
  wheelsBoxLine
} from "@/lib/tire-presentation";

/**
 * A generic top-down car outline (our own simple shapes, front at the top; no brand shapes). It is
 * decorative: the Front and Rear boxes carry all information.
 */
export function CarOutline({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 260"
      className={className}
      aria-hidden="true"
      focusable="false"
      data-testid="car-outline"
    >
      <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round">
        {/* Body */}
        <path d="M30 18 Q60 4 90 18 L98 70 L100 200 Q98 246 60 252 Q22 246 20 200 L22 70 Z" />
        {/* Windscreen and rear window */}
        <path d="M34 82 Q60 70 86 82 L82 110 Q60 102 38 110 Z" />
        <path d="M38 182 Q60 190 82 182 L86 206 Q60 216 34 206 Z" />
      </g>
      <g fill="currentColor" opacity="0.75">
        {/* Front axle wheels (y ≈ 58) and rear axle wheels (y ≈ 198) */}
        <rect x="8" y="40" width="12" height="36" rx="4" />
        <rect x="100" y="40" width="12" height="36" rx="4" />
        <rect x="8" y="180" width="12" height="36" rx="4" />
        <rect x="100" y="180" width="12" height="36" rx="4" />
      </g>
    </svg>
  );
}

type Axle = "front" | "rear";

function AxleBox({
  axle,
  set,
  wheels
}: {
  axle: Axle;
  set: TireSetRecord;
  wheels: WheelSetRecord | null;
}) {
  const heading = axle === "front" ? "Front" : "Rear";
  const spacer = wheels ? (axle === "front" ? wheels.frontSpacerMm : wheels.rearSpacerMm) : null;
  return (
    <section
      aria-label={`${heading} axle`}
      data-testid={`setup-${axle}`}
      className="min-w-0 rounded-xl border border-border bg-background/40 p-3"
    >
      <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">{heading}</h3>
      <dl className="mt-2 grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">Tires</dt>
        <dd className="min-w-0 break-words">{tiresBoxLine(set, set[axle])}</dd>
        <dt className="text-muted">Wheels</dt>
        <dd className="min-w-0 break-words">
          {wheelsBoxLine(wheels, wheels ? wheels[axle] : null)}
        </dd>
        <dt className="text-muted">Spacers</dt>
        <dd>{spacer === null ? "Not mounted on wheels" : spacerLine(spacer)}</dd>
      </dl>
    </section>
  );
}

/**
 * The set on the car: type, distance and the Front/Rear boxes. From 768 px a car outline sits
 * beside the boxes (Front beside the front axle, Rear beside the rear axle); below 768 px only the
 * boxes are shown, Front first. Square setups still show both boxes.
 */
export function CurrentSetup({
  set,
  wheels,
  distance,
  action
}: {
  set: TireSetRecord;
  wheels: WheelSetRecord | null;
  distance: TireDistance;
  action?: ReactNode;
}) {
  const note = distanceNote(distance);
  return (
    <div data-testid="current-setup">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <TireTypeBadge type={set.type} />
          <p className="mt-1 text-lg font-semibold" data-testid="current-setup-distance">
            {distanceOnTiresLine(distance)}
          </p>
          {note ? <p className="text-xs text-muted">{note}</p> : null}
        </div>
        {action}
      </div>
      <div className="mt-4 grid gap-3 md:grid-cols-[7rem_minmax(0,1fr)] md:grid-rows-[auto_auto] md:gap-x-6">
        <CarOutline className="hidden h-60 w-28 text-muted/70 md:row-span-2 md:block" />
        <div className="md:self-start md:pt-2">
          <AxleBox axle="front" set={set} wheels={wheels} />
        </div>
        <div className="md:self-end md:pb-2">
          <AxleBox axle="rear" set={set} wheels={wheels} />
        </div>
      </div>
    </div>
  );
}

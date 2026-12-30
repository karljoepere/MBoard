import type { TireDistance, TireSetRecord, WheelSetRecord } from "@mboard/domain";

import { TireTypeBadge } from "@/components/tires/tire-type-icon";
import {
  distanceNote,
  distanceOnTiresLine,
  spacerLine,
  tiresBoxLine,
  wheelsBoxLine
} from "@/lib/tire-presentation";

/**
 * A generic top-down car outline, front at the top (M6 follow-up redraw): about 1 : 2.4 width to
 * length, a rounded body, the wheels at the corners tucked under the body edges, and simple
 * windscreen, roof and rear-window shapes. Our own shapes (no brand features). It is decorative:
 * the Front and Rear boxes carry all information. Theme-aware through `currentColor` and the
 * surface token.
 */
export function CarOutline({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 100 240"
      className={className}
      aria-hidden="true"
      focusable="false"
      data-testid="car-outline"
    >
      {/* Wheels first: the body drawn over them hides all but a narrow strip at each corner. */}
      <g fill="currentColor" opacity="0.8">
        <rect x="1" y="36" width="14" height="34" rx="5" />
        <rect x="85" y="36" width="14" height="34" rx="5" />
        <rect x="1" y="166" width="14" height="34" rx="5" />
        <rect x="85" y="166" width="14" height="34" rx="5" />
      </g>
      <g stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round">
        {/* Body: rounded nose and tail, nearly straight sides (x 5–95, y 12–228 = 90 × 216). */}
        <path
          className="fill-surface"
          d="M50 12 C76 12 91 17 93 38 L95 118 L94 200 C93 220 80 228 50 228 C20 228 7 220 6 200 L5 118 L7 38 C9 17 24 12 50 12 Z"
        />
        <g fill="none">
          {/* Windscreen, roof and rear window. */}
          <path d="M19 74 Q50 63 81 74 L75 100 Q50 94 25 100 Z" />
          <rect x="25" y="104" width="50" height="54" rx="8" />
          <path d="M25 162 Q50 167 75 162 L80 186 Q50 194 20 186 Z" />
        </g>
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
      <dl className="mt-2 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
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
 * beside the boxes (Front beside the front axle, Rear beside the rear axle) and the boxes size to
 * their content (both as wide as the wider one); below 768 px only the boxes are shown, Front
 * first, at full width. Square setups still show both boxes. The actions ("Set details", "Switch
 * tires") sit next to the card title (M6 follow-up), not here.
 */
export function CurrentSetup({
  set,
  wheels,
  distance
}: {
  set: TireSetRecord;
  wheels: WheelSetRecord | null;
  distance: TireDistance;
}) {
  const note = distanceNote(distance);
  return (
    <div data-testid="current-setup">
      <TireTypeBadge type={set.type} />
      <p className="mt-1 text-lg font-semibold" data-testid="current-setup-distance">
        {distanceOnTiresLine(distance)}
      </p>
      {note ? <p className="text-xs text-muted">{note}</p> : null}
      <div className="mt-4 grid gap-3 md:grid-cols-[6rem_minmax(0,max-content)] md:grid-rows-[auto_auto] md:gap-x-6">
        <CarOutline className="hidden h-[14.4rem] w-24 text-muted/70 md:row-span-2 md:block" />
        <div className="md:self-start">
          <AxleBox axle="front" set={set} wheels={wheels} />
        </div>
        <div className="md:self-end">
          <AxleBox axle="rear" set={set} wheels={wheels} />
        </div>
      </div>
    </div>
  );
}

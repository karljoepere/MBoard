import { ChevronRight, FlaskConical } from "lucide-react";
import Link from "next/link";

import { HeroImageRow, MIRRORED_CLASS, heroImageClassName } from "@/components/hero-image-row";
import { Card } from "@/components/ui/card";
import { vehicleMetaLine } from "@/lib/overview-presentation";
import { cn } from "@/lib/utils";

/** The accent link style of Overview (as "Manage vehicle"). */
const accentLinkClassName =
  "inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The layout switches on the card's own content width (container query, 40 rem = 640 px), not
 * the viewport: with the 232 px sidebar the card's content box is only about 420 px wide at a
 * 768 px viewport (about 545 px at 640 px without it), too narrow for the car beside the text. From
 * 640 px (a viewport of about 1000 px with the sidebar) the text keeps its content width and the
 * car sits in the free space between it and the stripes, at most 11 rem (176 px) tall, inside the
 * card's vertical padding so the text alone sets the card height; the space left over is split 3:1
 * either side of the car, at least 16 px on the right (`HeroImageRow`). Narrower cards stack the car
 * above the text at 88 % of the inner width (at most 28 rem), with the stripes beside the text.
 */
export function OverviewHero({
  vehicle,
  mockLabel = null,
  image = null
}: {
  vehicle: {
    model: string;
    chassis: string | null;
    modelYear: number | null;
    engine: string | null;
  };
  /**
   * M12c: only mock vehicles keep a label in the hero ("Synthetic mock"), because synthetic data
   * must never look real; the "Personal CarData" and "Manual" chips are gone (the status line
   * states the connection).
   */
  mockLabel?: string | null;
  /**
   * M10a: the car's picture. BMW's is mirrored (CSS only; the stored file is unchanged), an own
   * one never is (M12i).
   */
  image?: { src: string; alt: string; mirrored: boolean } | null;
}) {
  // M6 follow-up: the known model metadata on one dense line, "F87 · 2020 · S55".
  const meta = vehicleMetaLine(vehicle);
  // With an image, stacked cards keep the stripes in the lower right, beside the text and clear
  // of the car; from 640 px they return to the top right with the car kept to their left.
  const stripes = image ? "bottom-0 @[40rem]:bottom-auto @[40rem]:top-0" : "top-0";
  const stripe = image ? "h-36 w-5 sm:w-8 @[40rem]:h-56" : "h-52 w-5 sm:h-56 sm:w-8";
  return (
    <Card
      className="@container relative isolate mb-3 overflow-hidden p-4 sm:p-6"
      data-testid="overview-hero"
    >
      <div
        className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_76%_44%,rgba(40,85,169,0.42),transparent_24rem),linear-gradient(115deg,rgba(23,26,33,0.98),rgba(9,12,16,0.76))]"
        aria-hidden="true"
      />
      <div
        className={`absolute right-0 -z-10 flex -skew-x-[20deg] gap-1.5 opacity-25 sm:-right-3 sm:gap-2 sm:opacity-55 ${stripes}`}
        aria-hidden="true"
        data-testid="hero-stripes"
      >
        <span className={`${stripe} bg-accent/70`} />
        <span className={`${stripe} bg-primary`} />
        <span className={`${stripe} bg-danger-strong/80`} />
      </div>
      <div className="flex flex-col gap-4 @[40rem]:flex-row @[40rem]:items-center @[40rem]:gap-6">
        <div className="min-w-0 @[40rem]:max-w-[60%] @[40rem]:flex-none" data-testid="hero-text">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
            Selected vehicle
          </p>
          <h2 className="mt-2 max-w-[85%] break-words text-2xl font-bold tracking-tight sm:text-3xl @[40rem]:max-w-none">
            {vehicle.model}
          </h2>
          {meta ? (
            <p className="mt-1.5 break-words text-sm text-muted" data-testid="vehicle-identity">
              {meta}
            </p>
          ) : (
            <p className="mt-1.5 text-sm text-muted">Identity details not recorded</p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link
              href="/factory-specification"
              className={accentLinkClassName}
              data-testid="factory-link"
            >
              Factory specification
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
            {mockLabel ? (
              <span
                data-testid="mock-label"
                className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border border-warning/40 bg-background/60 px-3 py-1 text-xs font-medium text-foreground"
              >
                <FlaskConical className="size-3.5 text-warning" aria-hidden="true" />
                {mockLabel}
              </span>
            ) : null}
          </div>
        </div>
        {image ? (
          // The free space between the text and the stripes (7 rem kept clear of their skewed
          // left edge); it reaches 20 px into the card padding above and below without adding to
          // the card's height, since the row inside is positioned absolutely.
          <div className="order-first @[40rem]:relative @[40rem]:order-none @[40rem]:-my-5 @[40rem]:mr-28 @[40rem]:min-w-0 @[40rem]:flex-1 @[40rem]:self-stretch">
            <HeroImageRow>
              {/* Sized by the trimmed image's own aspect ratio, never by fixed dimensions. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- private, authenticated image route */}
              <img
                src={image.src}
                alt={image.alt}
                className={cn(
                  image.mirrored && MIRRORED_CLASS,
                  "@[40rem]:h-[min(100%,11rem)]",
                  heroImageClassName
                )}
                data-testid="hero-image"
              />
            </HeroImageRow>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

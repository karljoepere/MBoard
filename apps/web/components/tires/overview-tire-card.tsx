import type { CurrentTireSetup } from "@mboard/domain";
import Link from "next/link";

import { TireIcon } from "@/components/icons/tire-icon";
import { MetricCard } from "@/components/metric-card";
import { TireTypeIcon } from "@/components/tires/tire-type-icon";
import { currentSetupCardLines } from "@/lib/tire-presentation";

/**
 * The Overview "Current tire setup" primary card (M6): tires, wheels and the distance on these
 * tires, with the season icon in the corner. "Tires" and "Wheels" are muted labels with the
 * values in the primary text colour, as in the Wheels & Tires setup boxes (M6 follow-up). Sizes
 * stay on the Wheels & Tires page. Without a mounted set it says so honestly and links there.
 */
export function CurrentTireSetupCard({
  setup,
  className
}: {
  setup: CurrentTireSetup | null;
  className?: string;
}) {
  if (!setup)
    return (
      <MetricCard
        icon={TireIcon}
        label="Current tire setup"
        testId="overview-tire-setup"
        {...(className ? { className } : {})}
      >
        <p className="mt-2 text-sm">No tire set is recorded on the car.</p>
        <Link
          className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          href="/wheels-tires"
        >
          Go to Wheels & Tires
        </Link>
      </MetricCard>
    );
  const lines = currentSetupCardLines(setup);
  return (
    <MetricCard
      icon={TireIcon}
      label="Current tire setup"
      testId="overview-tire-setup"
      corner={<TireTypeIcon type={setup.set.type} className="size-5" />}
      {...(className ? { className } : {})}
    >
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-sm">
        <dt className="text-muted">Tires</dt>
        <dd className="break-words font-semibold text-foreground" data-testid="overview-tires">
          {lines.tires}
        </dd>
        <dt className="text-muted">Wheels</dt>
        <dd className="break-words text-foreground" data-testid="overview-wheels">
          {lines.wheels}
        </dd>
      </dl>
      <p className="mt-1 text-xs font-medium text-foreground/90">{lines.distance}</p>
      {lines.note ? <p className="text-[11px] text-muted">{lines.note}</p> : null}
    </MetricCard>
  );
}

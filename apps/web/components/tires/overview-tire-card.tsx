import type { CurrentTireSetup } from "@mboard/domain";
import { Disc3 } from "lucide-react";
import Link from "next/link";

import { MetricCard } from "@/components/metric-card";
import { TireTypeIcon } from "@/components/tires/tire-type-icon";
import { currentSetupCardLines } from "@/lib/tire-presentation";

/**
 * The Overview "Current tire setup" primary card (M6): tires, wheels and the distance on these
 * tires, each on its own line, with the season icon in the corner. Sizes stay on the Wheels &
 * Tires page. Without a mounted set it says so honestly and links there.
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
        icon={Disc3}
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
      icon={Disc3}
      label="Current tire setup"
      testId="overview-tire-setup"
      corner={<TireTypeIcon type={setup.set.type} className="size-5" />}
      {...(className ? { className } : {})}
    >
      <div className="mt-2 space-y-0.5 text-sm">
        <p className="break-words font-semibold">{lines.tires}</p>
        <p className="break-words">{lines.wheels}</p>
        <p className="text-xs font-medium text-foreground/90">{lines.distance}</p>
        {lines.note ? <p className="text-[11px] text-muted">{lines.note}</p> : null}
      </div>
    </MetricCard>
  );
}

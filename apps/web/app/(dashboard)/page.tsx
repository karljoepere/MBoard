import {
  BatteryMedium,
  Disc3,
  Fuel,
  Gauge,
  MapPin,
  Wrench,
  CircleCheckBig,
  Clock3
} from "lucide-react";

import { MetricCard } from "@/components/metric-card";
import { OverviewHero } from "@/components/overview-hero";
import { PageHeader } from "@/components/page-header";
import { QuickActions } from "@/components/quick-actions";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getDemoOverview } from "@/lib/server/demo-overview";

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-GB").format(value);
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "Europe/Tallinn",
    year: "numeric"
  }).format(new Date(value));
}

export default async function OverviewPage() {
  const overview = await getDemoOverview();
  const measuredAt = overview.odometerKm?.measuredAt;

  return (
    <>
      <PageHeader
        title="Overview"
        description="Key readings and ownership context for the selected vehicle."
      />
      <OverviewHero overview={overview} />

      <div data-testid="primary-metrics" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <MetricCard
          icon={Gauge}
          label="Odometer"
          value={overview.odometerKm ? `${formatNumber(overview.odometerKm.value)} km` : "Unknown"}
          detail={measuredAt ? `Snapshot · ${formatDate(measuredAt)}` : "No reading recorded"}
        />
        <MetricCard
          icon={Fuel}
          label="Fuel level"
          value={overview.fuelLiters ? `${formatNumber(overview.fuelLiters.value)} L` : "Unknown"}
          detail="Tank percentage unavailable"
        />
        <MetricCard
          icon={MapPin}
          label="Remaining range"
          value={overview.rangeKm ? `${formatNumber(overview.rangeKm.value)} km` : "Unknown"}
          detail={measuredAt ? `Snapshot · ${formatDate(measuredAt)}` : "No reading recorded"}
        />
        <MetricCard
          icon={BatteryMedium}
          label="Battery voltage"
          value="Unavailable"
          detail="No measurement supplied"
        />
      </div>

      <div data-testid="secondary-metrics" className="mt-2 grid gap-2 sm:grid-cols-2">
        <MetricCard
          secondary
          icon={Wrench}
          label="Next custom service"
          value="Not calculated"
          detail="Requires schedules and confirmed work"
        />
        <MetricCard
          secondary
          icon={Disc3}
          label="Active tire set"
          value="Not recorded"
          detail="Unknown is kept distinct from zero"
        />
      </div>

      <Card className="mt-4">
        <CardHeader>
          <div>
            <h2 className="text-lg font-semibold">Quick actions</h2>
            <p className="mt-1 text-sm text-muted">
              These actions become available in later milestones.
            </p>
          </div>
        </CardHeader>
        <CardContent>
          <QuickActions />
        </CardContent>
      </Card>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <div>
              <h2 className="text-lg font-semibold">Upcoming maintenance</h2>
              <p className="mt-1 text-sm text-muted">No schedule configured.</p>
            </div>
          </CardHeader>
          <CardContent>
            <div className="rounded-xl border border-dashed border-border p-4 text-sm leading-6 text-muted">
              Service due states are unavailable until schedules exist.
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <h2 className="text-lg font-semibold">Recent events</h2>
              <p className="mt-1 text-sm text-muted">Latest recorded item.</p>
            </div>
          </CardHeader>
          <CardContent>
            {overview.events.map((event) => (
              <div
                key={event.id}
                className="flex items-start gap-3 rounded-xl border border-border p-4"
              >
                <Clock3 className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden="true" />
                <div>
                  <p className="font-medium">{event.title}</p>
                  <p className="mt-1 text-xs text-muted">{formatDate(event.occurredOn)}</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <h2 className="text-lg font-semibold">Action items</h2>
              <p className="mt-1 text-sm text-muted">Open items.</p>
            </div>
          </CardHeader>
          <CardContent>
            {overview.actionItems.map((item) => (
              <div
                key={item.id}
                className="flex items-start gap-3 rounded-xl border border-border p-4"
              >
                <CircleCheckBig className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden="true" />
                <div>
                  <p className="font-medium">{item.title}</p>
                  <p className="mt-1 text-xs capitalize text-muted">{item.type}</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold">Mileage and fuel summaries are unavailable</h2>
            <p className="mt-1 text-sm text-muted">
              One reading cannot support a truthful trend, consumption, or cost chart.
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-muted">
            Insufficient coverage
          </span>
        </CardContent>
      </Card>
    </>
  );
}

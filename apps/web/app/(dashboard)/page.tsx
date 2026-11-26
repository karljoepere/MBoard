import { BatteryMedium, Disc3, Fuel, Gauge, MapPin, Wrench } from "lucide-react";
import Link from "next/link";

import { MetricCard } from "@/components/metric-card";
import { OverviewHero } from "@/components/overview-hero";
import { PageHeader } from "@/components/page-header";
import { QuickActions } from "@/components/quick-actions";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { requirePrincipal } from "@/lib/server/session";
import { vehicleService } from "@/lib/server/services";

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-GB").format(value);
}

function formatDateTime(value: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Tallinn"
  }).format(value);
}

export default async function OverviewPage() {
  const principal = await requirePrincipal();
  const selected = await vehicleService.selected(principal);
  if (!selected) {
    return (
      <>
        <PageHeader
          title="Overview"
          description="Your selected vehicle and its latest recorded measurements."
        />
        <Card>
          <CardHeader>
            <div>
              <h2 className="text-xl font-semibold">Your garage is empty</h2>
              <p className="mt-2 text-sm text-muted">
                Add a vehicle manually to begin. BMW connectivity is not required.
              </p>
            </div>
          </CardHeader>
          <CardContent>
            <Link
              className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              href="/settings"
            >
              Add your first vehicle
            </Link>
          </CardContent>
        </Card>
      </>
    );
  }
  const latestOdometer = await vehicleService.latestOdometer(principal, selected.id);
  return (
    <>
      <PageHeader
        title="Overview"
        description="Actual entered identity and latest applicable manual measurement."
      />
      <OverviewHero vehicle={selected} />
      <div data-testid="primary-metrics" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <MetricCard
          icon={Gauge}
          label="Odometer"
          value={latestOdometer ? `${formatNumber(latestOdometer.km)} km` : "Unknown"}
          detail={
            latestOdometer
              ? `Manual · ${formatDateTime(latestOdometer.measuredAt)}`
              : "No reading recorded"
          }
        />
        <MetricCard
          icon={Fuel}
          label="Fuel level"
          value="Unavailable"
          detail="No measurement recorded"
        />
        <MetricCard
          icon={MapPin}
          label="Remaining range"
          value="Unavailable"
          detail="No measurement recorded"
        />
        <MetricCard
          icon={BatteryMedium}
          label="Battery voltage"
          value="Unavailable"
          detail="No measurement recorded"
        />
      </div>
      <div data-testid="secondary-metrics" className="mt-2 grid gap-2 sm:grid-cols-2">
        <MetricCard
          secondary
          icon={Wrench}
          label="Next custom service"
          value="Not calculated"
          detail="Deferred to the maintenance milestone"
        />
        <MetricCard
          secondary
          icon={Disc3}
          label="Active tire set"
          value="Not recorded"
          detail="Unknown is distinct from zero"
        />
      </div>
      <Card className="mt-4">
        <CardHeader>
          <div>
            <h2 className="text-lg font-semibold">Vehicle actions</h2>
            <p className="mt-1 text-sm text-muted">
              Vehicle identity and manual odometer are available in My Garage.
            </p>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <Link
            className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-semibold text-accent"
            href="/settings"
          >
            Manage vehicle and odometer
          </Link>
          <QuickActions />
        </CardContent>
      </Card>
      <Card className="mt-4">
        <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold">Telemetry and summaries are unavailable</h2>
            <p className="mt-1 text-sm text-muted">
              No fictional telemetry is mixed with this user-entered vehicle. BMW remains disabled.
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-muted">
            Manual mode
          </span>
        </CardContent>
      </Card>
    </>
  );
}

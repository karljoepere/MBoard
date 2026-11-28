import { BatteryMedium, Disc3, Fuel, Gauge, MapPin, Wrench } from "lucide-react";
import Link from "next/link";
import { BMW_DESCRIPTORS } from "@mboard/integrations";

import { MetricCard } from "@/components/metric-card";
import { OverviewHero } from "@/components/overview-hero";
import { PageHeader } from "@/components/page-header";
import { QuickActions } from "@/components/quick-actions";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { requirePrincipal } from "@/lib/server/session";
import {
  bmwConnectionRepository,
  telemetryRepository,
  vehicleService
} from "@/lib/server/services";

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

function measurementDetail(measuredAt: Date, source: string): string {
  const stale = Date.now() - measuredAt.getTime() > 24 * 60 * 60 * 1_000;
  const sourceLabel =
    source === "mock" ? "Synthetic mock" : source === "bmw_rest" ? "BMW REST" : "BMW MQTT";
  return `${sourceLabel} · ${formatDateTime(measuredAt)}${stale ? " · Stale" : ""}`;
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
  const linkedConnection = await bmwConnectionRepository.getLinkedConnection(
    principal.userId,
    selected.id
  );
  const [latestOdometer, telemetry] = await Promise.all([
    vehicleService.latestOdometer(principal, selected.id),
    linkedConnection
      ? telemetryRepository.latest(principal.userId, selected.id, linkedConnection.providerMode)
      : Promise.resolve([])
  ]);
  const byDescriptor = new Map(
    telemetry.map((measurement) => [measurement.descriptor, measurement])
  );
  const fuel = byDescriptor.get(BMW_DESCRIPTORS.FUEL_LITERS);
  const fuelPercent = byDescriptor.get(BMW_DESCRIPTORS.FUEL_PERCENT);
  const range = byDescriptor.get(BMW_DESCRIPTORS.REMAINING_RANGE);
  const voltage = byDescriptor.get(BMW_DESCRIPTORS.BATTERY_VOLTAGE);
  const batterySoc = byDescriptor.get(BMW_DESCRIPTORS.BATTERY_STATE_OF_CHARGE);
  const batteryCondition = byDescriptor.get(BMW_DESCRIPTORS.BATTERY_REPLACEMENT_DEMAND);
  const activeConnection = linkedConnection?.status === "disconnected" ? null : linkedConnection;
  return (
    <>
      <PageHeader
        title="Overview"
        description="Actual entered identity and latest applicable manual measurement."
      />
      <OverviewHero
        vehicle={selected}
        connectionMode={activeConnection?.providerMode ?? "manual"}
      />
      <div data-testid="primary-metrics" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <MetricCard
          icon={Gauge}
          label="Odometer"
          value={latestOdometer ? `${formatNumber(latestOdometer.km)} km` : "Unknown"}
          detail={
            latestOdometer
              ? `${latestOdometer.provenance === "manual" ? "Manual" : "BMW"} · ${formatDateTime(latestOdometer.measuredAt)}`
              : "No reading recorded"
          }
        />
        <MetricCard
          icon={Fuel}
          label="Fuel remaining"
          value={fuel ? `${Number(fuel.normalizedValue).toLocaleString("en-GB")} L` : "Unavailable"}
          detail={
            fuel ? measurementDetail(fuel.measuredAt, fuel.source) : "No measurement recorded"
          }
        />
        <MetricCard
          icon={MapPin}
          label="Remaining range"
          value={range ? `${formatNumber(Number(range.normalizedValue))} km` : "Unavailable"}
          detail={
            range ? measurementDetail(range.measuredAt, range.source) : "No measurement recorded"
          }
        />
        <MetricCard
          icon={Fuel}
          label="Fuel level"
          value={
            fuelPercent
              ? `${Number(fuelPercent.normalizedValue).toLocaleString("en-GB")}%`
              : "Unavailable"
          }
          detail={
            fuelPercent
              ? measurementDetail(fuelPercent.measuredAt, fuelPercent.source)
              : "No measurement recorded"
          }
        />
      </div>
      <div
        data-testid="secondary-metrics"
        className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
      >
        <Card className="min-w-0 p-3.5 sm:p-4">
          <div className="flex items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
              <BatteryMedium className="size-[18px]" aria-hidden="true" />
            </span>
            <div>
              <p className="text-xs leading-4 text-muted">12 V battery</p>
              <p className="mt-0.5 text-sm font-semibold">BMW-reported measurements</p>
            </div>
          </div>
          <dl className="mt-3 grid gap-3 text-xs">
            <div>
              <dt className="text-muted">Condition</dt>
              <dd className="font-semibold">
                {batteryCondition?.normalizedStatusCode
                  ? `BMW code ${batteryCondition.normalizedStatusCode}`
                  : "Unavailable"}
              </dd>
              <dd className="text-[11px] text-muted">
                {batteryCondition
                  ? measurementDetail(batteryCondition.measuredAt, batteryCondition.source)
                  : "No verified status mapping"}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Voltage</dt>
              <dd className="font-semibold">
                {voltage
                  ? `${Number(voltage.normalizedValue).toLocaleString("en-GB")} V`
                  : "Unavailable"}
              </dd>
              <dd className="text-[11px] text-muted">
                {voltage
                  ? measurementDetail(voltage.measuredAt, voltage.source)
                  : "No measurement recorded"}
              </dd>
            </div>
            <div>
              <dt className="text-muted">State of charge</dt>
              <dd className="font-semibold">
                {batterySoc
                  ? `${Number(batterySoc.normalizedValue).toLocaleString("en-GB")}%`
                  : "Unavailable"}
              </dd>
              <dd className="text-[11px] text-muted">
                {batterySoc
                  ? measurementDetail(batterySoc.measuredAt, batterySoc.source)
                  : "No measurement recorded"}
              </dd>
            </div>
          </dl>
        </Card>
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
            <h2 className="font-semibold">
              {activeConnection ? "Connection and measurement status" : "Telemetry is unavailable"}
            </h2>
            <p className="mt-1 text-sm text-muted">
              {activeConnection
                ? `${activeConnection.providerMode === "mock" ? "Synthetic mock" : "Personal CarData"} · ${activeConnection.status} · last successful sync ${activeConnection.lastSuccessfulSyncAt ? formatDateTime(activeConnection.lastSuccessfulSyncAt) : "never"}`
                : "No provider connection is configured. Manual odometer remains functional."}
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-muted">
            {activeConnection?.providerMode === "mock"
              ? "Mock mode"
              : activeConnection
                ? "Personal mode"
                : "Manual mode"}
          </span>
        </CardContent>
      </Card>
    </>
  );
}

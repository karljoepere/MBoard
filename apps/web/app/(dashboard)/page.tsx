import { BatteryMedium, Fuel, Gauge, MapPin, Zap } from "lucide-react";
import Link from "next/link";
import type { OverviewVehicleModel } from "@mboard/domain";

import { OverviewMaintenanceSections } from "@/components/maintenance/overview-sections";
import { MetricCard } from "@/components/metric-card";
import { OverviewAutoRefresh } from "@/components/overview-auto-refresh";
import { OverviewHero } from "@/components/overview-hero";
import { PageHeader } from "@/components/page-header";
import { QuickActionsMenu } from "@/components/quick-actions";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import {
  connectionStatusLine,
  formatQuantity,
  fuelPercentageLine,
  modeBadgeLabel,
  overviewSubtitle,
  presentField,
  shouldAutoRefresh
} from "@/lib/overview-presentation";
import { requirePrincipal } from "@/lib/server/session";
import { maintenanceService, overviewService } from "@/lib/server/services";
import { formatAbsoluteTime, formatAge } from "@/lib/time-format";

function OdometerCard({ model, now }: { model: OverviewVehicleModel; now: Date }) {
  const reading = model.odometer;
  if (!reading)
    return (
      <MetricCard icon={Gauge} label="Odometer" value="Unknown" detail="No reading recorded" />
    );
  const source = odometerProvenanceLabel(reading.provenance);
  const age = formatAge(reading.measuredAt, now);
  const absolute = formatAbsoluteTime(reading.measuredAt);
  return (
    <MetricCard
      icon={Gauge}
      label="Odometer"
      value={formatQuantity(reading.km, "km", 0)}
      detail={`${source} · ${age} · ${absolute}`}
      accessibleDetail={`${source} reading, ${age}, at ${absolute} Tallinn time`}
    />
  );
}

function BatterySection({ model, now }: { model: OverviewVehicleModel; now: Date }) {
  const { batteryVoltage, batteryStateOfCharge, batteryCondition } = model.telemetry;
  const anyValue = [batteryVoltage, batteryStateOfCharge, batteryCondition].some(
    (field) => field.state === "available"
  );
  const voltage = presentField(batteryVoltage, (value) => formatQuantity(value, "V", 2), now);
  return (
    <Card
      data-testid="battery-section"
      aria-label="12 V battery"
      className="mt-2 min-w-0 p-3.5 sm:p-4"
    >
      <div className="flex items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
          <BatteryMedium className="size-[18px]" aria-hidden="true" />
        </span>
        <h2 className="text-sm font-semibold">12 V battery</h2>
      </div>
      {!anyValue ? (
        <p className="mt-2 text-xs text-muted">No battery measurement is available.</p>
      ) : (
        <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
          <div>
            <dt className="text-muted">Voltage</dt>
            <dd className="font-semibold">{voltage.value}</dd>
            <dd className="text-[11px] text-muted">
              <span aria-hidden="true">{voltage.detail}</span>
              <span className="sr-only">{voltage.accessibleDetail}</span>
            </dd>
          </div>
          {batteryStateOfCharge.state === "available"
            ? (() => {
                const soc = presentField(
                  batteryStateOfCharge,
                  (value) => formatQuantity(value, "%", 1),
                  now
                );
                return (
                  <div>
                    <dt className="text-muted">State of charge</dt>
                    <dd className="font-semibold">{soc.value}</dd>
                    <dd className="text-[11px] text-muted">
                      <span aria-hidden="true">{soc.detail}</span>
                      <span className="sr-only">{soc.accessibleDetail}</span>
                    </dd>
                  </div>
                );
              })()
            : null}
          {batteryCondition.state === "available"
            ? (() => {
                const condition = presentField(
                  batteryCondition,
                  (code) => `Unmapped code ${code}`,
                  now
                );
                return (
                  <div>
                    <dt className="text-muted">Condition</dt>
                    <dd className="font-semibold">{condition.value}</dd>
                    <dd className="text-[11px] text-muted">
                      No verified status mapping ·{" "}
                      <span aria-hidden="true">{condition.detail}</span>
                      <span className="sr-only">{condition.accessibleDetail}</span>
                    </dd>
                  </div>
                );
              })()
            : null}
        </dl>
      )}
    </Card>
  );
}

function ConnectionStatus({ model }: { model: OverviewVehicleModel }) {
  const line = connectionStatusLine(model);
  if (!line) return null;
  return (
    <p
      data-testid="connection-status"
      className={
        model.health === "disconnected"
          ? "mb-3 text-sm font-medium text-warning"
          : "mb-3 text-sm text-muted"
      }
    >
      {line}
    </p>
  );
}

export default async function OverviewPage() {
  const principal = await requirePrincipal();
  const model = await overviewService.selected(principal);
  if (model.kind === "empty") {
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

  const now = new Date();
  const connected = model.health !== "none";
  const maintenance = await maintenanceService.overview(principal, model.vehicle.id);
  const fuel = presentField(
    model.telemetry.fuelLitres,
    (value) => formatQuantity(value, "L", 1),
    now
  );
  const range = presentField(
    model.telemetry.rangeKm,
    (value) => formatQuantity(value, "km", 0),
    now
  );

  return (
    <>
      <PageHeader title="Overview" description={overviewSubtitle(model)} />
      <OverviewAutoRefresh enabled={shouldAutoRefresh(model.health)} />
      <OverviewHero vehicle={model.vehicle} modeLabel={modeBadgeLabel(model.mode)} />
      <ConnectionStatus model={model} />
      <div
        data-testid="primary-metrics"
        className={
          connected
            ? "grid grid-cols-2 gap-2 sm:grid-cols-3 [&>section:first-child]:col-span-2 sm:[&>section:first-child]:col-span-1"
            : "grid gap-2 sm:max-w-sm"
        }
      >
        <OdometerCard model={model} now={now} />
        {connected ? (
          <>
            <MetricCard
              icon={Fuel}
              label="Fuel"
              value={fuel.value}
              subline={fuelPercentageLine(model.telemetry.fuelPercentage, now)}
              detail={fuel.detail}
              accessibleDetail={fuel.accessibleDetail}
            />
            <MetricCard
              icon={MapPin}
              label="Range"
              value={range.value}
              detail={range.detail}
              accessibleDetail={range.accessibleDetail}
            />
          </>
        ) : null}
      </div>
      {connected ? <BatterySection model={model} now={now} /> : null}
      {maintenance ? <OverviewMaintenanceSections summary={maintenance} /> : null}
      <Card className="mt-4">
        <CardContent className="flex flex-col gap-3 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-semibold">Vehicle actions</h2>
            <p className="mt-1 text-sm text-muted">
              Vehicle identity and odometer history are managed in My Garage.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <QuickActionsMenu
              vehicleId={model.vehicle.id}
              triggerClassName="hidden min-h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex"
            >
              <Zap className="size-4" aria-hidden="true" />
              Quick actions
            </QuickActionsMenu>
            <Link
              className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              href="/settings"
            >
              Manage vehicle and odometer
            </Link>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

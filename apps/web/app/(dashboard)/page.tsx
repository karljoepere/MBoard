import { BatteryMedium, Fuel, Gauge, Settings2, Zap } from "lucide-react";
import Link from "next/link";
import type { OverviewVehicleModel } from "@mboard/domain";

import {
  OverviewActionItemsCard,
  OverviewHistoryCard,
  OverviewMaintenanceCard
} from "@/components/maintenance/overview-sections";
import { StampedText } from "@/components/measurement-time";
import { MetricCard } from "@/components/metric-card";
import { OverviewAutoRefresh } from "@/components/overview-auto-refresh";
import { OverviewHero } from "@/components/overview-hero";
import { PageHeader } from "@/components/page-header";
import { QuickActionsMenu } from "@/components/quick-actions";
import { CurrentTireSetupCard } from "@/components/tires/overview-tire-card";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import {
  connectionStatusLine,
  formatQuantity,
  fuelCardPresentation,
  modeBadgeLabel,
  overviewSubtitle,
  presentField,
  shouldAutoRefresh,
  stampedDetail,
  type DetailLine
} from "@/lib/overview-presentation";
import { requirePrincipal } from "@/lib/server/session";
import { maintenanceService, overviewService, tireService } from "@/lib/server/services";

function OdometerCard({ model, now }: { model: OverviewVehicleModel; now: Date }) {
  const reading = model.odometer;
  if (!reading)
    return (
      <MetricCard
        icon={Gauge}
        label="Odometer"
        value="Unknown"
        lines={[{ text: "No reading recorded" }]}
      />
    );
  const detail = stampedDetail(
    odometerProvenanceLabel(reading.provenance),
    "reading",
    reading.measuredAt,
    now
  );
  return (
    <MetricCard
      icon={Gauge}
      label="Odometer"
      value={formatQuantity(reading.km, "km", 0)}
      lines={detail.lines}
      accessibleDetail={detail.accessibleDetail}
    />
  );
}

type BatteryValue = {
  label: string;
  value: string;
  lines: DetailLine[];
  accessibleDetail: string;
  note?: string;
};

/** The battery values that exist, in display order; unavailable or unreported values are omitted. */
function batteryValues(model: OverviewVehicleModel, now: Date): BatteryValue[] {
  const { batteryVoltage, batteryStateOfCharge, batteryCondition } = model.telemetry;
  const values: BatteryValue[] = [];
  if (batteryVoltage.state === "available")
    values.push({
      label: "Voltage",
      ...presentField(batteryVoltage, (value) => formatQuantity(value, "V", 2), now)
    });
  if (batteryStateOfCharge.state === "available")
    values.push({
      label: "State of charge",
      ...presentField(batteryStateOfCharge, (value) => formatQuantity(value, "%", 1), now)
    });
  if (batteryCondition.state === "available")
    values.push({
      label: "Condition",
      note: "No verified status mapping",
      ...presentField(batteryCondition, (code) => `Unmapped code ${code}`, now)
    });
  return values;
}

/** Compact secondary card; it is not rendered at all when no battery value exists. */
function BatteryCard({ model, now }: { model: OverviewVehicleModel; now: Date }) {
  const values = batteryValues(model, now);
  if (values.length === 0) return null;
  return (
    <Card data-testid="battery-section" aria-label="12 V battery" className="min-w-0 p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <BatteryMedium className="size-4 text-accent" aria-hidden="true" />
        12 V battery
      </h2>
      <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {values.map((entry) => (
          <div key={entry.label} className="min-w-0">
            <dt className="text-xs text-muted">{entry.label}</dt>
            <dd className="font-semibold">{entry.value}</dd>
            <dd className="break-words text-[11px] text-muted">
              {entry.note ? <span className="block">{entry.note}</span> : null}
              <span aria-hidden="true">
                {entry.lines.map((line, index) => (
                  <span key={`${index}-${line.text}`} className="block">
                    <StampedText text={line.text} stamp={line.stamp} />
                  </span>
                ))}
              </span>
              <span className="sr-only">{entry.accessibleDetail}</span>
            </dd>
          </div>
        ))}
      </dl>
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
  const [maintenance, tireSetup] = await Promise.all([
    maintenanceService.overview(principal, model.vehicle.id),
    tireService.currentSetup(principal, model.vehicle.id)
  ]);
  const fuel = fuelCardPresentation(model.telemetry, now);

  return (
    <>
      <PageHeader
        title="Overview"
        description={overviewSubtitle(model)}
        actions={
          <>
            <Link
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              href="/settings"
            >
              <Settings2 className="size-4" aria-hidden="true" />
              Manage vehicle
            </Link>
            {/* Desktop entry; phones use the "+" in the bottom navigation. */}
            <QuickActionsMenu
              vehicleId={model.vehicle.id}
              triggerClassName="hidden min-h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex"
            >
              <Zap className="size-4" aria-hidden="true" />
              Quick actions
            </QuickActionsMenu>
          </>
        }
      />
      <OverviewAutoRefresh enabled={shouldAutoRefresh(model.health)} />
      <OverviewHero vehicle={model.vehicle} modeLabel={modeBadgeLabel(model.mode)} />
      <ConnectionStatus model={model} />
      {/*
       * Primary cards (M6): Odometer, Fuel (fuel and range merged) and Current tire setup.
       * Manual-only vehicles have no fuel card. On phones Odometer and Fuel share a row and the
       * tire card spans it; from 640 px the cards sit side by side.
       */}
      <div
        data-testid="primary-metrics"
        className={
          connected
            ? "grid grid-cols-2 gap-2 sm:grid-cols-3"
            : "grid gap-2 sm:max-w-2xl sm:grid-cols-2"
        }
      >
        <OdometerCard model={model} now={now} />
        {connected ? (
          <MetricCard
            icon={Fuel}
            label="Fuel"
            value={fuel.value}
            subline={fuel.rangeLine}
            lines={fuel.lines}
            accessibleDetail={fuel.accessibleDetail}
          />
        ) : null}
        <CurrentTireSetupCard
          setup={tireSetup}
          {...(connected ? { className: "col-span-2 sm:col-span-1" } : {})}
        />
      </div>
      {/*
       * One secondary grid: two columns from the desktop breakpoint (1024 px), one on phones and
       * tablets. Order (M5d): Maintenance, Open action items, Recent history, 12 V battery, so
       * Maintenance and Open action items share the first desktop row. Cards render only with
       * content. Cards sharing a desktop row stretch to equal height (content stays top-aligned);
       * in one column each keeps its natural height. The grid itself is hidden when no card
       * renders.
       */}
      <div data-testid="overview-secondary" className="mt-3 grid gap-3 empty:hidden lg:grid-cols-2">
        {maintenance ? <OverviewMaintenanceCard summary={maintenance} /> : null}
        {maintenance ? <OverviewActionItemsCard summary={maintenance} /> : null}
        {maintenance ? <OverviewHistoryCard summary={maintenance} /> : null}
        {connected ? <BatteryCard model={model} now={now} /> : null}
      </div>
    </>
  );
}

import { BatteryMedium, Fuel, Gauge, Settings2, Zap } from "lucide-react";
import Link from "next/link";
import {
  odometerIsOld,
  vehicleImageAlt,
  vehicleImageMirrored,
  type OverviewVehicleModel
} from "@mboard/domain";

import {
  OverviewActionItemsCard,
  OverviewHistoryCard,
  OverviewMaintenanceCard
} from "@/components/maintenance/overview-sections";
import { MetricCard } from "@/components/metric-card";
import { UpdateOdometerButton } from "@/components/odometer-dialog";
import { OverviewAutoRefresh } from "@/components/overview-auto-refresh";
import { OverviewHero } from "@/components/overview-hero";
import { PageHeader } from "@/components/page-header";
import { QuickActionsMenu } from "@/components/quick-actions";
import { CurrentTireSetupCard } from "@/components/tires/overview-tire-card";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import {
  batteryCardPresentation,
  connectionStatusLine,
  formatQuantity,
  fuelCardPresentation,
  heroModeLabel,
  primaryGridClassName,
  shouldAutoRefresh,
  stampedDetail
} from "@/lib/overview-presentation";
import { vehicleImageUrl } from "@/lib/server/factory-routes";
import { requirePrincipal } from "@/lib/server/session";
import {
  factorySpecificationService,
  maintenanceService,
  overviewService,
  tireService
} from "@/lib/server/services";

function OdometerCard({ model, now }: { model: OverviewVehicleModel; now: Date }) {
  const reading = model.odometer;
  // Typed readings: the card offers the next one, and says when the last is old (M12i).
  const typed = !model.bmwData.receivesData;
  const corner = typed ? (
    <UpdateOdometerButton vehicleId={model.vehicle.id} hasReading={reading !== null} />
  ) : null;
  if (!reading)
    return (
      <MetricCard
        icon={Gauge}
        label="Odometer"
        value="Unknown"
        corner={corner}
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
      corner={corner}
      lines={detail.lines}
      accessibleDetail={detail.accessibleDetail}
      note={
        typed && odometerIsOld(reading.measuredAt, now)
          ? "Over 30 days old. Schedules by distance need a current reading."
          : null
      }
    />
  );
}

/** The 12 V battery primary card (M6 follow-up); not rendered when no battery value exists. */
function BatteryCard({ model, now }: { model: OverviewVehicleModel; now: Date }) {
  const battery = batteryCardPresentation(model.telemetry, now);
  if (!battery) return null;
  return (
    <MetricCard
      icon={BatteryMedium}
      label="12 V battery"
      testId="battery-section"
      value={battery.value}
      sublines={battery.sublines}
      lines={battery.lines}
      accessibleDetail={battery.accessibleDetail}
    />
  );
}

function ConnectionStatus({ model, now }: { model: OverviewVehicleModel; now: Date }) {
  const line = connectionStatusLine(model, now);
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
        <PageHeader title="Overview" />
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
              href="/settings/garage"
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
  const [maintenance, tireSetup, { image }] = await Promise.all([
    maintenanceService.overview(principal, model.vehicle.id),
    tireService.currentSetup(principal, model.vehicle.id),
    factorySpecificationService.overviewExtras(principal, model.vehicle.id)
  ]);
  const fuel = fuelCardPresentation(model.telemetry, now);
  const hasBattery = connected && batteryCardPresentation(model.telemetry, now) !== null;
  const primaryCount = 2 + Number(connected) + Number(hasBattery);

  return (
    <>
      <PageHeader
        title="Overview"

        actions={
          <>
            <Link
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              href="/settings/garage"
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
      <OverviewHero
        vehicle={model.vehicle}
        mockLabel={heroModeLabel(model.mode)}
        image={
          image
            ? {
                src: vehicleImageUrl(model.vehicle.id, image.attachmentId),
                alt: vehicleImageAlt(image.source, "overview", model.vehicle.model),
                mirrored: vehicleImageMirrored(image.source, "overview")
              }
            : null
        }
      />
      <ConnectionStatus model={model} now={now} />
      {/*
       * Primary cards (M6 follow-up): Odometer, Fuel (fuel and range merged), Current tire setup
       * and 12 V battery, each only when it has data (manual vehicles: Odometer and tires). One
       * column on phones, 2 × 2 from 768 px and all four side by side from 1280 px, where each
       * card is still about 240 px wide; at 1024 px a four-column row would leave about 180 px
       * per card, too narrow for "27 L (≈ 52 %)" or a tire name, so 2 × 2 continues up to 1280.
       */}
      <div data-testid="primary-metrics" className={primaryGridClassName(primaryCount)}>
        <OdometerCard model={model} now={now} />
        {connected ? (
          <MetricCard
            icon={Fuel}
            label="Fuel"
            value={fuel.value}
            sublines={fuel.rangeLine ? [fuel.rangeLine] : []}
            lines={fuel.lines}
            accessibleDetail={fuel.accessibleDetail}
          />
        ) : null}
        <CurrentTireSetupCard
          setup={tireSetup}
          className={cn(primaryCount === 3 && "md:col-span-2 xl:col-span-1")}
        />
        {hasBattery ? <BatteryCard model={model} now={now} /> : null}
      </div>
      {/*
       * Secondary grid (M6 follow-up): Next service | Open action items share the first row from
       * the desktop breakpoint (1024 px), then Recent history spans the full width with one line
       * per entry. One column on phones and 768 px tablets. Cards render only with content and
       * the grid is hidden when none renders. Later milestones (M7 fuel summary, M8 costs) add
       * their cards to this grid.
       */}
      <div data-testid="overview-secondary" className="mt-3 grid gap-3 empty:hidden lg:grid-cols-2">
        {maintenance ? <OverviewMaintenanceCard summary={maintenance} /> : null}
        {maintenance ? <OverviewActionItemsCard summary={maintenance} /> : null}
        {maintenance ? (
          <OverviewHistoryCard summary={maintenance} className="lg:col-span-2" />
        ) : null}
      </div>
    </>
  );
}

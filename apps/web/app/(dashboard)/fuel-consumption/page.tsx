import { REFUEL_PAGE_SIZE, type FuelPageView } from "@mboard/domain";
import { Droplets, Fuel, ReceiptText, Tag, Wallet } from "lucide-react";
import Link from "next/link";

import { ChainBadge } from "@/components/fuel/chain-badge";
import {
  MonthlySpendingChart,
  PricePerLitreChart,
  type MonthlyBar,
  type PriceDot
} from "@/components/fuel/fuel-charts";
import { AddRefuelLauncher, ManageStationsLauncher } from "@/components/fuel/launchers";
import { RefuelList, type RefuelRow } from "@/components/fuel/refuel-list";
import { MetricCard } from "@/components/metric-card";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { refuelFormProps } from "@/lib/fuel-context";
import {
  formatEuroCents,
  formatLitresTotal,
  formatPricePerLitre,
  fuelHref,
  fuelStationName,
  refuelCountLabel,
  yearFilterOptions
} from "@/lib/fuel-presentation";
import { parseYear } from "@/lib/server/fuel-validation";
import { requirePrincipal } from "@/lib/server/session";
import { fuelService, vehicleService } from "@/lib/server/services";
import { cn } from "@/lib/utils";

const TITLE = "Fuel";
const DESCRIPTION =
  "Your refuels: what you paid, where and for which grade. The price per litre is derived from litres and the total.";

function YearFilter({ years, year }: { years: number[]; year: number | null }) {
  return (
    <nav aria-label="Year" className="mb-4" data-testid="fuel-year-filter">
      <ul className="flex flex-wrap gap-2">
        {yearFilterOptions(years).map((option) => {
          const value = option.value === "" ? null : Number(option.value);
          const active = value === year;
          return (
            <li key={option.value || "all"}>
              <Link
                href={fuelHref(value)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-xl border border-border px-3 text-sm font-medium tabular-nums hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active && "border-accent bg-accent/10 text-foreground"
                )}
              >
                {option.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Summary({ view }: { view: FuelPageView }) {
  const { summary } = view;
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="fuel-summary">
      <MetricCard icon={Wallet} label="Total spent" value={formatEuroCents(summary.totalCents)} />
      <MetricCard icon={Droplets} label="Litres" value={formatLitresTotal(summary.centilitres)} />
      <MetricCard
        icon={ReceiptText}
        label="Refuels"
        value={summary.count.toLocaleString("en-GB")}
      />
      <MetricCard
        icon={Tag}
        label="Average price"
        value={
          summary.averageMilli === null ? "Unknown" : formatPricePerLitre(summary.averageMilli)
        }
        sublines={["Weighted by litres"]}
      />
    </div>
  );
}

function TopStations({ view }: { view: FuelPageView }) {
  const stations = view.stations.map((usage) => ({
    id: usage.station.id,
    chain: usage.station.chain,
    location: usage.station.location,
    refuelCount: usage.refuelCount
  }));
  return (
    <Card className="min-w-0 p-4 sm:p-5" aria-labelledby="top-stations-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id="top-stations-heading" className="text-lg font-semibold">
          Top stations
        </h2>
        <ManageStationsLauncher stations={stations} />
      </div>
      <ol className="space-y-2" data-testid="top-stations">
        {view.topStations.map((entry, index) => (
          <li
            key={entry.stationId}
            className="flex min-h-12 min-w-0 items-center gap-3"
            data-testid="top-station"
          >
            <span className="w-4 shrink-0 text-sm font-semibold tabular-nums text-muted">
              {index + 1}
            </span>
            <ChainBadge chain={entry.station.chain} />
            <span className="min-w-0 flex-1">
              <span className="block break-words font-medium">
                {fuelStationName(entry.station)}
              </span>
              <span className="block text-xs text-muted">
                {refuelCountLabel(entry.refuelCount)}
              </span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums">
              {formatEuroCents(entry.totalCents)}
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Charts({ view }: { view: FuelPageView }) {
  const months: MonthlyBar[] | null = view.monthly
    ? view.monthly.map((row) => ({
        month: row.month,
        totalCents: row.totalCents,
        count: row.count
      }))
    : null;
  const dots: PriceDot[] | null = view.prices
    ? view.prices.map((point) => ({
        refuelId: point.refuelId,
        time: point.refuelledAt.getTime(),
        grade: point.grade,
        priceMilli: point.priceMilli
      }))
    : null;
  if (!months && !dots) return null;
  return (
    <Card className="min-w-0 p-4 sm:p-5" aria-label="Charts" data-testid="fuel-charts">
      {/* Side by side from 1024 px only when both charts are shown; a single chart spans the card. */}
      <div className={cn("grid gap-6 lg:gap-8", months && dots && "lg:grid-cols-2")}>
        {months ? <MonthlySpendingChart months={months} /> : null}
        {dots ? <PricePerLitreChart dots={dots} /> : null}
      </div>
    </Card>
  );
}

function rows(view: FuelPageView): RefuelRow[] {
  return view.list.entries.map((entry) => ({
    id: entry.id,
    refuelledAt: entry.refuelledAt.toISOString(),
    station: { id: entry.station.id, chain: entry.station.chain, location: entry.station.location },
    grade: entry.grade,
    litres: entry.litres,
    totalCents: entry.totalCents,
    priceMilli: entry.priceMilli
  }));
}

export default async function FuelPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const principal = await requirePrincipal();
  const params = await searchParams;
  const vehicle = await vehicleService.selected(principal);
  if (!vehicle)
    return (
      <>
        <PageHeader title={TITLE} description={DESCRIPTION} icon={Fuel} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings">
              Settings
            </Link>{" "}
            to record its refuels.
          </CardContent>
        </Card>
      </>
    );

  // An unknown or malformed year falls back to All time.
  const year = parseYear(typeof params.year === "string" ? params.year : null) ?? null;
  const [view, form] = await Promise.all([
    fuelService.view(principal, vehicle.id, year, REFUEL_PAGE_SIZE),
    fuelService.formContext(principal, vehicle.id)
  ]);
  if (!view || !form) return null;
  const context = refuelFormProps(form);
  const supported = view.options.supported;
  const anyRefuels = view.years.length > 0;

  return (
    <>
      <PageHeader
        title={TITLE}
        description={DESCRIPTION}
        icon={Fuel}
        actions={
          supported ? (
            <div className="grid grid-cols-1 lg:flex" data-testid="fuel-actions">
              <AddRefuelLauncher context={context} className="w-full lg:w-auto" />
            </div>
          ) : null
        }
      />
      {view.options.supported ? null : (
        <Card className="mb-4" data-testid="refuels-unsupported">
          <CardContent className="p-5 text-sm text-muted">
            {view.options.reason}{" "}
            <Link className="text-accent underline" href="/settings">
              Settings
            </Link>
          </CardContent>
        </Card>
      )}
      {!anyRefuels ? (
        supported ? (
          <Card data-testid="fuel-empty">
            {/* One line only; the page header's "Add refuel" is the single add action. */}
            <CardContent className="p-5 text-sm text-muted">No refuels yet.</CardContent>
          </Card>
        ) : null
      ) : (
        <>
          <YearFilter years={view.years} year={view.year} />
          {view.summary.count === 0 ? (
            <Card data-testid="fuel-empty-year">
              <CardContent className="p-5 text-sm text-muted">
                No refuels in {view.year}.
              </CardContent>
            </Card>
          ) : (
            <>
              <Summary view={view} />
              <div className="mb-4 grid gap-4">
                <TopStations view={view} />
                <Charts view={view} />
              </div>
              <section aria-labelledby="refuels-heading">
                <h2 id="refuels-heading" className="mb-3 text-lg font-semibold">
                  Refuels
                </h2>
                <RefuelList
                  context={context}
                  year={view.year}
                  initialRows={rows(view)}
                  initialNextCursor={view.list.nextCursor}
                  totalCount={view.list.totalCount}
                  version={view.list.version}
                />
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}

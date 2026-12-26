import { expenseCategoryLabel, type ExpensesPageView } from "@mboard/domain";
import { CalendarRange, ChartNoAxesCombined, Gauge, ReceiptText, Wallet } from "lucide-react";
import Link from "next/link";

import { CostOfOwnershipCard } from "@/components/expenses/cost-of-ownership-card";
import { YearlyTotalsChart, type YearBar } from "@/components/expenses/yearly-totals-chart";
import { ExpenseLauncher } from "@/components/maintenance/launchers";
import { MetricCard } from "@/components/metric-card";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { YearFilter } from "@/components/year-filter";
import {
  categoryHref,
  costPerKmPresentation,
  expenseHref,
  expenseTitle,
  expensesHref,
  formatAmountSummary,
  formatApproximateEuro,
  formatShare,
  shareBarWidth,
  unknownAmountsLine,
  yearToDateLine
} from "@/lib/expense-presentation";
import { SPENDING_COLOUR } from "@/lib/fuel-presentation";
import { eventChoices } from "@/lib/maintenance-context";
import { formatDateRange } from "@/lib/maintenance-presentation";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { parseYear } from "@/lib/server/fuel-validation";
import { requirePrincipal } from "@/lib/server/session";
import {
  expenseStatisticsService,
  maintenanceService,
  modificationService,
  tireService,
  vehicleService
} from "@/lib/server/services";

const TITLE = "Expenses";
/**
 * Total spent, Average per month and the count; All time adds Cost per km (M12c), so the four
 * cards form a 2 × 2 grid on phones and one row from `lg`. A year view keeps three cards with
 * Total spent across the phone row.
 */
function Summary({ view }: { view: ExpensesPageView }) {
  const { total, averagePerMonth, comparison } = view;
  const totalLines = [
    comparison ? yearToDateLine(comparison) : null,
    unknownAmountsLine(total.unknownCount)
  ].filter((line): line is string => line !== null);
  const perKm = view.costPerKm ? costPerKmPresentation(view.costPerKm) : null;
  return (
    <div
      className={
        perKm
          ? "mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4"
          : "mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3"
      }
      data-testid="expenses-summary"
    >
      <MetricCard
        icon={Wallet}
        label="Total spent"
        value={formatAmountSummary(total)}
        sublines={totalLines}
        className={perKm ? "" : "col-span-2 lg:col-span-1"}
        testId="expenses-total"
      />
      <MetricCard
        icon={CalendarRange}
        label="Average per month"
        value={
          averagePerMonth === null
            ? "Unknown"
            : formatApproximateEuro(averagePerMonth.cents, averagePerMonth.approximate)
        }
        testId="expenses-average"
      />
      {perKm ? (
        <MetricCard
          icon={Gauge}
          label="Cost per km"
          value={perKm.value}
          sublines={[perKm.subline]}
          testId="expenses-cost-per-km"
        />
      ) : null}
      <MetricCard
        icon={ReceiptText}
        label="Expenses"
        value={total.count.toLocaleString("en-GB")}
        testId="expenses-count"
      />
    </div>
  );
}

function Categories({ view }: { view: ExpensesPageView }) {
  return (
    <Card className="min-w-0 p-4 sm:p-5" aria-labelledby="categories-heading">
      <h2 id="categories-heading" className="mb-3 text-lg font-semibold">
        By category
      </h2>
      <ul className="space-y-1" data-testid="expense-categories">
        {view.categories.map((entry) => {
          const share = formatShare(entry.sharePercent, entry.cents);
          const width = entry.knownCount > 0 ? shareBarWidth(entry.cents, view.total.cents) : 0;
          return (
            <li key={entry.category} data-testid="expense-category">
              <Link
                href={categoryHref(entry.category, view.year, entry.hasRefuels)}
                className="block min-h-11 rounded-xl px-2 py-2 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0 break-words font-medium">
                    {expenseCategoryLabel(entry.category)}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">
                    <span className="font-semibold">{formatAmountSummary(entry)}</span>
                    {share ? <span className="text-muted"> · {share}</span> : null}
                  </span>
                </span>
                {/* The bar repeats the share visually; the text above carries the values. */}
                <span
                  aria-hidden="true"
                  className="mt-1.5 block h-2 overflow-hidden rounded-full bg-white/[0.06]"
                >
                  {width > 0 ? (
                    <span
                      className="block h-full rounded-full"
                      style={{ width: `${width}%`, backgroundColor: SPENDING_COLOUR }}
                    />
                  ) : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function BiggestExpenses({ view }: { view: ExpensesPageView }) {
  return (
    <Card className="min-w-0 p-4 sm:p-5" aria-labelledby="biggest-heading">
      <h2 id="biggest-heading" className="mb-3 text-lg font-semibold">
        Biggest expenses
      </h2>
      {view.biggest.length === 0 ? (
        <p className="text-sm text-muted">No known amounts in this period.</p>
      ) : (
        <ol className="space-y-1" data-testid="biggest-expenses">
          {view.biggest.map((expense) => (
            <li key={expense.id} data-testid="biggest-expense">
              <Link
                href={expenseHref(expense)}
                className="flex min-h-11 min-w-0 items-start gap-3 rounded-xl px-2 py-2 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-medium">{expenseTitle(expense)}</span>
                  <span className="block text-xs text-muted">
                    {formatDateRange(expense.occurredOn, expense.occurredOnLatest)} ·{" "}
                    {expenseCategoryLabel(expense.category)}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {formatApproximateEuro(
                    expense.amountCents,
                    expense.amountPrecision === "approximate"
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function yearBars(view: ExpensesPageView): YearBar[] | null {
  return view.yearly
    ? view.yearly.map((year) => ({
        year: year.year,
        totalCents: year.knownCount > 0 ? year.cents : null,
        count: year.count,
        approximate: year.approximate
      }))
    : null;
}

export default async function ExpensesPage({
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
        <PageHeader title={TITLE} icon={ChartNoAxesCombined} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings/garage">
              Settings
            </Link>{" "}
            to see its expenses.
          </CardContent>
        </Card>
      </>
    );

  // An unknown or malformed year falls back to All time.
  const year = parseYear(typeof params.year === "string" ? params.year : null) ?? null;
  const [view, events, tireSets, modifications] = await Promise.all([
    expenseStatisticsService.view(principal, vehicle.id, year),
    maintenanceService.events(principal, vehicle.id),
    tireService.tireSetChoices(principal, vehicle.id),
    modificationService.choices(principal, vehicle.id)
  ]);
  if (!view) return null;
  const years = yearBars(view);
  // Expenses link only to the owner's own events (previous owners' work carries no costs).
  const choices = eventChoices(events.filter((event) => event.ownershipScope === "owner"));

  return (
    <>
      <PageHeader title={TITLE} icon={ChartNoAxesCombined} />
      {/*
       * M12c (owner's finding, 26 Dec 2026; ADR-020 amendment): the existing expense dialog and
       * API, as on History. Saving refreshes the page, so every figure is derived again. Fuel is
       * not offered (refuels are added on the Fuel page).
       */}
      <div data-testid="page-actions" className={pageActionRowClassName}>
        <ExpenseLauncher
          vehicleId={vehicle.id}
          today={view.today}
          events={choices}
          tireSets={tireSets}
          modifications={modifications}
          className={`col-span-2 ${pageActionButtonClassName}`}
        />
      </div>
      {view.years.length === 0 ? (
        <Card data-testid="expenses-empty">
          <CardContent className="p-5 text-sm text-muted">No expenses yet.</CardContent>
        </Card>
      ) : (
        <>
          <YearFilter
            years={view.years}
            year={view.year}
            href={expensesHref}
            testId="expenses-year-filter"
          />
          {view.total.count === 0 ? (
            <Card data-testid="expenses-empty-year">
              <CardContent className="p-5 text-sm text-muted">
                No expenses in {view.year}.
              </CardContent>
            </Card>
          ) : (
            <>
              <Summary view={view} />
              <div className="mb-4 grid gap-4 lg:grid-cols-2">
                <Categories view={view} />
                <BiggestExpenses view={view} />
              </div>
              {years ? (
                <Card className="mb-4 min-w-0 p-4 sm:p-5" aria-label="Per year chart">
                  <YearlyTotalsChart years={years} />
                </Card>
              ) : null}
              {view.ownership ? (
                <CostOfOwnershipCard
                  ownership={view.ownership}
                  acquiredOn={view.vehicle.acquiredOn}
                />
              ) : null}
            </>
          )}
        </>
      )}
    </>
  );
}

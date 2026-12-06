import { expenseCategoryLabel, type ExpensesPageView } from "@mboard/domain";
import { CalendarRange, ChartNoAxesCombined, ReceiptText, Wallet } from "lucide-react";
import Link from "next/link";

import { YearlyTotalsChart, type YearBar } from "@/components/expenses/yearly-totals-chart";
import { MetricCard } from "@/components/metric-card";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { YearFilter } from "@/components/year-filter";
import {
  categoryHref,
  costOfOwnershipLine,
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
import { formatDateRange } from "@/lib/maintenance-presentation";
import { parseYear } from "@/lib/server/fuel-validation";
import { requirePrincipal } from "@/lib/server/session";
import { expenseStatisticsService, vehicleService } from "@/lib/server/services";

const TITLE = "Expenses";
const DESCRIPTION =
  "What you have recorded spending on this car, refuels included. The purchase price is not a running cost.";

function Summary({ view }: { view: ExpensesPageView }) {
  const { total, averagePerMonth, comparison } = view;
  const totalLines = [
    comparison ? yearToDateLine(comparison) : null,
    unknownAmountsLine(total.unknownCount)
  ].filter((line): line is string => line !== null);
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="expenses-summary">
      <MetricCard
        icon={Wallet}
        label="Total spent"
        value={formatAmountSummary(total)}
        sublines={totalLines}
        className="col-span-2 lg:col-span-1"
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
        <PageHeader title={TITLE} description={DESCRIPTION} icon={ChartNoAxesCombined} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings">
              Settings
            </Link>{" "}
            to see its expenses.
          </CardContent>
        </Card>
      </>
    );

  // An unknown or malformed year falls back to All time.
  const year = parseYear(typeof params.year === "string" ? params.year : null) ?? null;
  const view = await expenseStatisticsService.view(principal, vehicle.id, year);
  if (!view) return null;
  const years = yearBars(view);

  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} icon={ChartNoAxesCombined} />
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
                <Card className="min-w-0 p-4 sm:p-5" aria-labelledby="ownership-heading">
                  <h2 id="ownership-heading" className="text-lg font-semibold">
                    Cost of ownership
                  </h2>
                  <p className="mt-1 break-words text-sm" data-testid="cost-of-ownership">
                    {costOfOwnershipLine(view.ownership)}
                  </p>
                </Card>
              ) : null}
            </>
          )}
        </>
      )}
    </>
  );
}

"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps
} from "recharts";

import {
  CHART_GRID,
  TableView,
  TooltipCard,
  axisTick,
  chartStyle,
  headerClassName,
  tdClassName,
  thClassName
} from "@/components/chart-parts";
import {
  expenseCountLabel,
  formatApproximateEuro,
  yearSlots,
  type YearBar,
  type YearSlot
} from "@/lib/expense-presentation";
import { SPENDING_COLOUR, formatEuroTick } from "@/lib/fuel-presentation";

export type { YearBar };

function YearTooltip({ active, payload }: TooltipContentProps) {
  const row = active ? (payload?.[0]?.payload as YearSlot | undefined) : undefined;
  if (!row || row.totalCents === null || row.count === null) return null;
  return (
    <TooltipCard
      value={formatApproximateEuro(row.totalCents, row.approximate)}
      label={`${row.year} · ${expenseCountLabel(row.count)}`}
    />
  );
}

/**
 * Recorded expenses per calendar year on a continuous axis (All time only, at least two years).
 * A year without expenses has no bar and no table row; an untracked year is never €0.
 */
export function YearlyTotalsChart({ years }: { years: YearBar[] }) {
  return (
    <figure className="min-w-0" data-testid="yearly-chart">
      <figcaption className={headerClassName}>
        <span className="text-sm font-semibold">Per year</span>
      </figcaption>
      <div className="mt-3 min-w-0" aria-hidden="true">
        <BarChart
          responsive
          style={chartStyle}
          data={yearSlots(years)}
          margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
          accessibilityLayer={false}
        >
          <CartesianGrid vertical={false} stroke={CHART_GRID} strokeWidth={1} />
          <XAxis
            dataKey="year"
            tick={axisTick}
            tickLine={false}
            tickMargin={6}
            axisLine={{ stroke: CHART_GRID }}
            interval="preserveStartEnd"
            minTickGap={12}
          />
          <YAxis
            tickFormatter={formatEuroTick}
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            width={56}
            allowDecimals={false}
          />
          <Tooltip content={YearTooltip} cursor={{ fill: "rgba(255,255,255,0.04)" }} />
          <Bar
            dataKey="totalCents"
            fill={SPENDING_COLOUR}
            maxBarSize={40}
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </div>
      <TableView caption="Recorded expenses per year">
        <thead>
          <tr>
            <th scope="col" className={thClassName}>
              Year
            </th>
            <th scope="col" className={`${thClassName} text-right`}>
              Expenses
            </th>
            <th scope="col" className={`${thClassName} text-right`}>
              Spent
            </th>
          </tr>
        </thead>
        <tbody>
          {[...years].reverse().map((row) => (
            <tr key={row.year}>
              <th scope="row" className={`${tdClassName} font-normal`}>
                {row.year}
              </th>
              <td className={`${tdClassName} text-right`}>{row.count}</td>
              <td className={`${tdClassName} text-right`}>
                {row.totalCents === null
                  ? "Unknown"
                  : formatApproximateEuro(row.totalCents, row.approximate)}
              </td>
            </tr>
          ))}
        </tbody>
      </TableView>
    </figure>
  );
}

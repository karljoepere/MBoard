"use client";

import type { FuelGrade } from "@mboard/domain";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps
} from "recharts";

import {
  GRADE_COLOURS,
  GRADE_ORDER,
  SPENDING_COLOUR,
  formatDayShort,
  formatEuroCents,
  formatEuroTick,
  formatMonthLong,
  formatMonthShort,
  formatPricePerLitre,
  formatPriceTick,
  formatRefuelTime,
  fuelGradeLabel,
  monthSlots,
  priceAxis,
  refuelCountLabel,
  timeAxis,
  type MonthSlot,
  type MonthlyBar
} from "@/lib/fuel-presentation";

import {
  SURFACE,
  TableView,
  TooltipCard,
  axisTick,
  chartStyle,
  CHART_GRID,
  headerClassName,
  tdClassName,
  thClassName
} from "../chart-parts";

/** Plain chart rows: dates cross the server/client boundary as epoch milliseconds. */
export type { MonthlyBar };
export type PriceDot = { refuelId: string; time: number; grade: FuelGrade; priceMilli: number };

function SpendingTooltip({ active, payload }: TooltipContentProps) {
  const row = active ? (payload?.[0]?.payload as MonthSlot | undefined) : undefined;
  if (!row || row.totalCents === null || row.count === null) return null;
  return (
    <TooltipCard
      value={formatEuroCents(row.totalCents)}
      label={`${formatMonthLong(row.month)} · ${refuelCountLabel(row.count)}`}
    />
  );
}

function PriceTooltip({ active, payload }: TooltipContentProps) {
  const dot = active ? (payload?.[0]?.payload as PriceDot | undefined) : undefined;
  if (!dot) return null;
  return (
    <TooltipCard
      value={formatPricePerLitre(dot.priceMilli)}
      label={`${fuelGradeLabel(dot.grade)} · ${formatRefuelTime(new Date(dot.time))}`}
    />
  );
}

/**
 * Fuel spending per Europe/Tallinn month on a continuous axis; months without refuels have no bar
 * and are not listed in the table.
 */
export function MonthlySpendingChart({ months }: { months: MonthlyBar[] }) {
  return (
    <figure className="min-w-0" data-testid="monthly-spending-chart">
      <figcaption className={headerClassName}>
        <span className="text-sm font-semibold">Spending per month</span>
      </figcaption>
      <div className="mt-3 min-w-0" aria-hidden="true">
        <BarChart
          responsive
          style={chartStyle}
          data={monthSlots(months)}
          margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
          accessibilityLayer={false}
        >
          <CartesianGrid vertical={false} stroke={CHART_GRID} strokeWidth={1} />
          <XAxis
            dataKey="month"
            tickFormatter={formatMonthShort}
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
            width={48}
            allowDecimals={false}
          />
          <Tooltip content={SpendingTooltip} cursor={{ fill: "rgba(255,255,255,0.04)" }} />
          <Bar
            dataKey="totalCents"
            fill={SPENDING_COLOUR}
            maxBarSize={24}
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </div>
      <TableView caption="Fuel spending per month">
        <thead>
          <tr>
            <th scope="col" className={thClassName}>
              Month
            </th>
            <th scope="col" className={`${thClassName} text-right`}>
              Refuels
            </th>
            <th scope="col" className={`${thClassName} text-right`}>
              Spent
            </th>
          </tr>
        </thead>
        <tbody>
          {months.map((row) => (
            <tr key={row.month}>
              <th scope="row" className={`${tdClassName} font-normal`}>
                {formatMonthLong(row.month)}
              </th>
              <td className={`${tdClassName} text-right`}>{row.count}</td>
              <td className={`${tdClassName} text-right`}>{formatEuroCents(row.totalCents)}</td>
            </tr>
          ))}
        </tbody>
      </TableView>
    </figure>
  );
}

type DotProps = { cx?: number | undefined; cy?: number | undefined };

function priceDot(colour: string) {
  function PriceMarker({ cx, cy }: DotProps) {
    if (cx === undefined || cy === undefined) return null;
    // A 2px surface ring separates overlapping markers; the transparent circle widens the hit area.
    return (
      <g>
        <circle cx={cx} cy={cy} r={12} fill="transparent" />
        <circle cx={cx} cy={cy} r={5} fill={colour} stroke={SURFACE} strokeWidth={2} />
      </g>
    );
  }
  return PriceMarker;
}

/** The price paid per litre for each refuel, one series per grade (colour follows the grade). */
export function PricePerLitreChart({ dots }: { dots: PriceDot[] }) {
  const grades = GRADE_ORDER.filter((grade) => dots.some((dot) => dot.grade === grade));
  const xAxis = timeAxis(dots.map((dot) => dot.time));
  const yAxis = priceAxis(dots.map((dot) => dot.priceMilli));
  return (
    <figure className="min-w-0" data-testid="price-chart">
      <figcaption className={headerClassName}>
        <span className="text-sm font-semibold">Price paid per litre</span>
        {grades.length > 1 ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden="true">
            {grades.map((grade) => (
              <li key={grade} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-0.5 w-4 rounded-full"
                  style={{ backgroundColor: GRADE_COLOURS[grade] }}
                />
                {fuelGradeLabel(grade)}
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-xs text-muted">{fuelGradeLabel(grades[0] ?? "98")}</span>
        )}
      </figcaption>
      <div className="mt-3 min-w-0" aria-hidden="true">
        <ScatterChart
          responsive
          style={chartStyle}
          margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
          accessibilityLayer={false}
        >
          <CartesianGrid vertical={false} stroke={CHART_GRID} strokeWidth={1} />
          <XAxis
            type="number"
            dataKey="time"
            scale="time"
            domain={xAxis.domain}
            ticks={xAxis.ticks}
            tickFormatter={formatDayShort}
            tick={axisTick}
            tickLine={false}
            tickMargin={6}
            axisLine={{ stroke: CHART_GRID }}
            interval="preserveStartEnd"
            minTickGap={16}
          />
          <YAxis
            type="number"
            dataKey="priceMilli"
            domain={yAxis.domain}
            ticks={yAxis.ticks}
            tickFormatter={formatPriceTick}
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            width={48}
          />
          <Tooltip content={PriceTooltip} cursor={false} />
          {grades.map((grade) => (
            <Scatter
              key={grade}
              name={fuelGradeLabel(grade)}
              data={dots.filter((dot) => dot.grade === grade)}
              fill={GRADE_COLOURS[grade]}
              line={{ stroke: GRADE_COLOURS[grade], strokeWidth: 2 }}
              shape={priceDot(GRADE_COLOURS[grade])}
              isAnimationActive={false}
            />
          ))}
        </ScatterChart>
      </div>
      <TableView caption="Price paid per litre for each refuel">
        <thead>
          <tr>
            <th scope="col" className={thClassName}>
              Date
            </th>
            <th scope="col" className={thClassName}>
              Grade
            </th>
            <th scope="col" className={`${thClassName} text-right`}>
              Price
            </th>
          </tr>
        </thead>
        <tbody>
          {[...dots].reverse().map((dot) => (
            <tr key={dot.refuelId}>
              <th scope="row" className={`${tdClassName} font-normal`}>
                {formatRefuelTime(new Date(dot.time))}
              </th>
              <td className={tdClassName}>{fuelGradeLabel(dot.grade)}</td>
              <td className={`${tdClassName} text-right`}>{formatPricePerLitre(dot.priceMilli)}</td>
            </tr>
          ))}
        </tbody>
      </TableView>
    </figure>
  );
}

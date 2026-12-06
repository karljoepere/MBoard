import type { ReactNode } from "react";

/*
 * Shared chart chrome for the Fuel (M7) and Expenses (M8) charts: recessive grid and axes from the
 * design tokens, the tooltip card and the "Show as table" text alternative.
 */

// Recessive chrome from the design tokens: 1px solid grid in --border, axis text in --muted.
export const CHART_GRID = "#292E38";
const AXIS_TEXT = "#A1A5AF";
export const SURFACE = "#171A21";
export const axisTick = { fill: AXIS_TEXT, fontSize: 11 };
export const chartStyle = { width: "100%", height: 224 };
/**
 * One header line per chart: the title with the legend (or the single grade) beside it, at the
 * same height for both charts so side-by-side plots and "Show as table" links line up.
 */
export const headerClassName =
  "flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1";

export function TooltipCard({ value, label }: { value: string; label: string }) {
  // Values lead, labels follow (values are the strong element, labels secondary).
  return (
    <div className="rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs shadow-lg">
      <p className="text-sm font-semibold tabular-nums text-foreground">{value}</p>
      <p className="text-muted">{label}</p>
    </div>
  );
}

export function TableView({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <details className="mt-3 text-sm">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-accent hover:underline">
        Show as table
      </summary>
      <div className="mt-2 max-h-72 overflow-auto rounded-xl border border-border/60">
        <table className="w-full text-left text-xs tabular-nums">
          <caption className="sr-only">{caption}</caption>
          {children}
        </table>
      </div>
    </details>
  );
}

export const thClassName = "sticky top-0 bg-surface px-3 py-2 font-semibold text-muted";
export const tdClassName = "border-t border-border/60 px-3 py-1.5";

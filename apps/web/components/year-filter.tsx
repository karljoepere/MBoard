import Link from "next/link";

import { yearFilterOptions } from "@/lib/fuel-presentation";
import { cn } from "@/lib/utils";

/**
 * One row of year chips: All time (no parameter) and then each year given, newest first, as links.
 * Shared by the Fuel (M7) and Expenses (M8) pages.
 */
export function YearFilter({
  years,
  year,
  href,
  testId
}: {
  years: readonly number[];
  /** The active year; `null` is All time. */
  year: number | null;
  href: (year: number | null) => string;
  testId: string;
}) {
  const options = yearFilterOptions(years).map((option) => ({
    value: option.value === "" ? null : Number(option.value),
    label: option.label
  }));
  return (
    <nav aria-label="Year" className="mb-4" data-testid={testId}>
      <ul className="flex flex-wrap gap-2">
        {options.map((option) => {
          const active = option.value === year;
          return (
            <li key={option.value ?? "all"}>
              <Link
                href={href(option.value)}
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

import {
  installedDateLabel,
  modificationCategoryLabel,
  modificationUrlHost,
  pointKmLabel,
  formatModificationDate,
  type ModificationCost,
  type ModificationFields,
  type ModificationFilter,
  type ModificationPoint
} from "@mboard/domain";

import { APPROXIMATE_MARK, formatEuroCents } from "./maintenance-presentation";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * The cost column of a list row: the derived amount (or none) and a short note under it, for
 * example "€3,050.00" / "2 expenses", "≈€900.00" / "2 expenses, 1 amount unknown", or no amount
 * with "No linked expenses" / "Came with the car". An unknown amount is never shown as €0.
 */
export function modificationCostCell(cost: ModificationCost): {
  amount: string | null;
  note: string;
} {
  if (cost.kind === "came_with_car") return { amount: null, note: "Came with the car" };
  if (cost.kind === "none") return { amount: null, note: "No linked expenses" };
  const { summary, expenseCount } = cost;
  const unknown =
    summary.unknownCount > 0
      ? `${summary.unknownCount} ${summary.unknownCount === 1 ? "amount" : "amounts"} unknown`
      : null;
  const note = [plural(expenseCount, "expense"), unknown].filter(Boolean).join(", ");
  if (summary.knownCount === 0) return { amount: null, note };
  return {
    amount: `${summary.approximateCount > 0 ? APPROXIMATE_MARK : ""}${formatEuroCents(
      summary.recordedCents
    )}`,
    note
  };
}

/**
 * The total in the detail's Costs section: "€3,050.00 (2 expenses)", "≈€900.00 (2 expenses,
 * 1 amount unknown)", "Amount unknown (1 expense)", "No linked expenses" or "Came with the car".
 */
export function modificationCostTotal(cost: ModificationCost): string {
  const cell = modificationCostCell(cost);
  if (cost.kind !== "recorded") return cell.note;
  return `${cell.amount ?? "Amount unknown"} (${cell.note})`;
}

/** The muted second line of a row: category, brand and the installed label, when known. */
export function modificationRowDetail(
  modification: Pick<
    ModificationFields,
    "category" | "brand" | "installed" | "fittedBeforeOwnership"
  >,
  acquiredOn: string | null
): string {
  return [
    modificationCategoryLabel(modification.category),
    modification.brand,
    installedDateLabel(modification, acquiredOn)
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The date and km lines of an installation or removal point; empty when nothing is known. */
export function pointLines(point: ModificationPoint): string[] {
  return [
    point.on && point.precision ? formatModificationDate(point.on, point.precision) : null,
    pointKmLabel(point)
  ].filter((line): line is string => line !== null);
}

/** "Yes", "No", or `null` (unknown: the row is hidden). */
export function originalPartKeptLabel(value: boolean | null): string | null {
  return value === null ? null : value ? "Yes" : "No";
}

/** The link text: the hostname, or the link itself when it cannot be parsed. */
export function modificationLinkText(url: string): string {
  return modificationUrlHost(url) ?? url;
}

export const MODIFICATION_FILTER_LABELS: Record<ModificationFilter, string> = {
  installed: "Installed",
  removed: "Removed",
  all: "All"
};

/** The empty-list text of a chip. */
export function emptyFilterText(filter: ModificationFilter): string {
  return filter === "removed" ? "No removed modifications." : "No installed modifications.";
}

export function modificationsHref(params: { filter?: ModificationFilter; mod?: string }): string {
  const query = new URLSearchParams();
  if (params.filter && params.filter !== "installed") query.set("status", params.filter);
  if (params.mod) query.set("mod", params.mod);
  const text = query.toString();
  return text ? `/modifications?${text}` : "/modifications";
}

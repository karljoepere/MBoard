import { modificationCategoryLabel, type ModificationCategory } from "@mboard/domain";
import {
  Armchair,
  ArrowUpDown,
  Car,
  CircleDot,
  Cpu,
  Disc,
  Filter,
  Wind,
  Wrench,
  type LucideIcon
} from "lucide-react";

import { cn } from "@/lib/utils";

const CATEGORY_ICONS: Record<ModificationCategory, LucideIcon> = {
  exhaust: Wind,
  suspension: ArrowUpDown,
  brakes: Disc,
  intake_engine: Filter,
  wheels_hubs: CircleDot,
  exterior: Car,
  interior: Armchair,
  electronics_coding: Cpu,
  other: Wrench
};

/** The category icon; the category label is its accessible name and tooltip. */
export function ModificationCategoryIcon({
  category,
  className
}: {
  category: ModificationCategory;
  className?: string;
}) {
  const Icon = CATEGORY_ICONS[category];
  const label = modificationCategoryLabel(category);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid="modification-category-icon"
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-white/[0.03] text-accent",
        className
      )}
    >
      <Icon className="size-5" aria-hidden="true" />
    </span>
  );
}

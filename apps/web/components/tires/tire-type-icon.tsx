import { tireTypeLabel, type TireType } from "@mboard/domain";
import { Flag, Snowflake, Sun, SunSnow, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** Season icon per tire type; "Other" has no season icon (text only). */
export const TIRE_TYPE_ICONS: Record<TireType, LucideIcon | null> = {
  summer: Sun,
  winter_friction: Snowflake,
  winter_studded: Snowflake,
  all_season: SunSnow,
  track: Flag,
  other: null
};

/**
 * The type's icon with an accessible name and tooltip (the type label), so the icon never carries
 * meaning alone. Returns nothing for "Other".
 */
export function TireTypeIcon({ type, className }: { type: TireType; className?: string }) {
  const Icon = TIRE_TYPE_ICONS[type];
  if (!Icon) return null;
  const label = tireTypeLabel(type);
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex shrink-0">
      <Icon className={cn("size-4 text-accent", className)} aria-hidden="true" />
    </span>
  );
}

/** Icon plus the visible type label, for rows and headings. */
export function TireTypeBadge({ type }: { type: TireType }) {
  const label = tireTypeLabel(type);
  const Icon = TIRE_TYPE_ICONS[type];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
      {Icon ? <Icon className="size-4 text-accent" aria-hidden="true" /> : null}
      {label}
    </span>
  );
}

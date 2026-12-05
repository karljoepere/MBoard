import type { FuelChain } from "@mboard/domain";
import { Fuel } from "lucide-react";

import { BADGE_INK, chainBadge } from "@/lib/fuel-presentation";
import { cn } from "@/lib/utils";

/**
 * A chain's coloured initials (CK, N, O, A, T) or, for Other, a neutral badge with the fuel icon.
 * The chain name is the accessible name and tooltip, so colour is never the only signal.
 */
export function ChainBadge({
  chain,
  className,
  decorative = false
}: {
  chain: FuelChain;
  className?: string;
  /** Hidden from assistive technology where the adjacent text already names the station. */
  decorative?: boolean;
}) {
  const badge = chainBadge(chain);
  const semantics = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": badge.label } as const);
  const base =
    "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tracking-tight";
  if (badge.kind === "neutral")
    return (
      <span
        {...semantics}
        title={badge.label}
        className={cn(base, "border border-border bg-white/[0.04] text-muted", className)}
      >
        <Fuel className="size-4" aria-hidden="true" />
      </span>
    );
  return (
    <span
      {...semantics}
      title={badge.label}
      className={cn(base, className)}
      style={{ backgroundColor: badge.fill, color: BADGE_INK }}
    >
      <span aria-hidden="true">{badge.initials}</span>
    </span>
  );
}

/** Text of Settings › Sharing and of the guest page (pure). */
import {
  formatWheelSpec,
  wheelSetName,
  type GuestCost,
  type GuestLinkStatus,
  type GuestModification,
  type GuestScopeKey,
  type GuestTireSet,
  type GuestView
} from "@mboard/domain";

import { formatApproximateEuro, unknownAmountsLine } from "./expense-presentation";
import { formatAge, formatCalendarDay } from "./time-format";

// ---------------------------------------------------------------------------------------------
// Settings › Sharing

/** The dialog's checkboxes in order; their defaults are the domain's `DEFAULT_GUEST_SCOPE`. */
export const GUEST_SCOPE_OPTIONS: ReadonlyArray<{
  key: GuestScopeKey;
  label: string;
  hint?: string;
  warning?: string;
}> = [
  { key: "vin", label: "VIN" },
  { key: "history", label: "Service history with notes" },
  { key: "maintenance", label: "Maintenance and open issues" },
  { key: "modifications", label: "Modifications" },
  { key: "wheelsTires", label: "Wheels & tires" },
  { key: "factory", label: "Factory specification" },
  { key: "costs", label: "Costs", hint: "(never the purchase price)" },
  {
    key: "documents",
    label: "Invoices and documents",
    warning: "May show your name, address or personal ID code."
  },
  { key: "photoPlaces", label: "Photo places" }
];

/** "Active · expires 18 Dec 2026", "Expired", "Revoked", or why an active link doesn't open. */
export function guestLinkStatusText(status: GuestLinkStatus, expiresAt: Date | string): string {
  switch (status) {
    case "active":
      return `Active · expires ${formatCalendarDay(expiresAt)}`;
    case "paused":
      return "Not working · the vehicle is archived";
    case "expired":
      return "Expired";
    case "revoked":
      return "Revoked";
  }
}

/** "Opened 3 times · last 2 h ago", "Opened once · last just now" or "Not opened yet". */
export function guestLinkViewsText(
  link: { viewCount: number; lastViewedAt: Date | string | null },
  now: Date
): string {
  if (link.viewCount === 0) return "Not opened yet";
  const opened = `Opened ${link.viewCount === 1 ? "once" : `${link.viewCount} times`}`;
  return link.lastViewedAt ? `${opened} · last ${formatAge(link.lastViewedAt, now)}` : opened;
}

// ---------------------------------------------------------------------------------------------
// The guest page

/** "≈€250.00", "€250.00 · 1 amount unknown, not included" or "Unknown"; never zero. */
export function guestCostText(cost: GuestCost): string {
  if (cost.cents === null) return "Unknown";
  return [
    formatApproximateEuro(cost.cents, cost.approximate),
    unknownAmountsLine(cost.unknownCount)
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "Apex VS-5 · front 18×9.5 ET35, rear 18×10.5 ET30" or "Not mounted on wheels". */
export function guestWheelsLine(wheels: GuestTireSet["wheels"]): string {
  if (!wheels) return "Not mounted on wheels";
  const front = formatWheelSpec(wheels.front);
  const rear = formatWheelSpec(wheels.rear);
  const spec =
    front === rear
      ? front
      : [front && `front ${front}`, rear && `rear ${rear}`].filter(Boolean).join(", ");
  return [wheelSetName(wheels), spec].filter(Boolean).join(" · ");
}

/** "Exhaust · Akrapovič · Part no. 123". */
export function guestModificationDetail(
  modification: Pick<GuestModification, "brand" | "partNumber">,
  category: string
): string {
  return [
    category,
    modification.brand,
    modification.partNumber ? `Part no. ${modification.partNumber}` : null
  ]
    .filter(Boolean)
    .join(" · ");
}

export const GUEST_SECTIONS = {
  history: "Service history",
  maintenance: "Maintenance",
  spending: "Spent on the car",
  modifications: "Modifications",
  tires: "Wheels & tires",
  factory: "Factory specification",
  photos: "Photos"
} as const;
export type GuestSectionKey = keyof typeof GUEST_SECTIONS;

/** The sections on the page, in order; only what the link includes. */
export function guestSections(view: GuestView): GuestSectionKey[] {
  const present: Record<GuestSectionKey, boolean> = {
    history: view.history !== undefined,
    maintenance: view.maintenance !== undefined,
    spending: view.spending !== undefined,
    modifications: view.modifications !== undefined,
    tires: view.wheelsTires !== undefined,
    factory: view.factory !== undefined,
    photos: view.albums !== undefined
  };
  return (Object.keys(GUEST_SECTIONS) as GuestSectionKey[]).filter((key) => present[key]);
}

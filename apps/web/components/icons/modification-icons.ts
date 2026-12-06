import type { ModificationCategory } from "@mboard/domain";
import {
  Car,
  Cpu,
  Engine,
  Wrench,
  createLucideIcon,
  type IconNode,
  type LucideIcon
} from "lucide-react";

import { TireIcon } from "./tire-icon";

// Modification category icons (M9 follow-up, chosen by the owner from previews on 6 Dec 2026).
// Lucide has no exhaust, coil-spring, brake-disc or steering-wheel icon, so these four are drawn
// to Lucide's grid with Lucide's own factory, exactly like `TireIcon`: 24 × 24 viewBox, 2 px
// stroke, round caps and joins, `currentColor`, no fills. The one documented exception is the
// brake disc's drilled holes, which are small filled dots without a stroke.

/** Two round tailpipes seen straight from behind; each inner pipe sits slightly off-centre. */
export const ExhaustIcon = createLucideIcon("exhaust", [
  ["circle", { cx: "6.5", cy: "12", r: "4.5", key: "left-pipe" }],
  ["circle", { cx: "7.2", cy: "11.3", r: "2", key: "left-inner" }],
  ["circle", { cx: "17.5", cy: "12", r: "4.5", key: "right-pipe" }],
  ["circle", { cx: "18.2", cy: "11.3", r: "2", key: "right-inner" }]
]);

/** A coil spring with five rounded turns and no end plates. */
export const SuspensionIcon = createLucideIcon("suspension", [
  [
    "path",
    {
      d: "M8.5 1.6L17.5 2.8a1.3 1.3 0 0 1 0 2.6L6.5 6.6a1.3 1.3 0 0 0 0 2.6L17.5 10.4a1.3 1.3 0 0 1 0 2.6L6.5 14.2a1.3 1.3 0 0 0 0 2.6L17.5 18a1.3 1.3 0 0 1 0 2.6L8.5 21.8",
      key: "coil"
    }
  ]
]);

/** Centres of the brake disc's six drilled holes, 5.6 from the disc's centre at 60° steps. */
const BRAKE_HOLES = [
  ["16.6", "13"],
  ["13.8", "17.85"],
  ["8.2", "17.85"],
  ["5.4", "13"],
  ["8.2", "8.15"],
  ["13.8", "8.15"]
] as const;

/** A drilled brake disc with its centre hat and a caliper over the top right of the disc. */
export const BrakesIcon = createLucideIcon("brakes", [
  ["circle", { cx: "11", cy: "13", r: "8", key: "disc" }],
  ["circle", { cx: "11", cy: "13", r: "3.2", key: "hat" }],
  // Six drilled holes: the documented exception, filled dots without a stroke.
  ...BRAKE_HOLES.map(
    ([cx, cy], index) =>
      [
        "circle",
        { cx, cy, r: "0.8", fill: "currentColor", stroke: "none", key: `hole-${index + 1}` }
      ] satisfies IconNode[number]
  ),
  // Caliper: an arc-shaped block outside the disc's edge.
  [
    "path",
    {
      d: "M13.54 3.53A9.8 9.8 0 0 1 20.47 10.46L22.88 9.82A12.3 12.3 0 0 0 14.18 1.12Z",
      key: "caliper"
    }
  ]
]);

/** A three-spoke steering wheel. */
export const InteriorIcon = createLucideIcon("interior", [
  ["circle", { cx: "12", cy: "12", r: "9", key: "rim" }],
  ["circle", { cx: "12", cy: "12", r: "2.5", key: "hub" }],
  ["path", { d: "M3 12h6.5", key: "spoke-left" }],
  ["path", { d: "M14.5 12H21", key: "spoke-right" }],
  ["path", { d: "M12 14.5V21", key: "spoke-bottom" }]
]);

/** The icon for each of the nine fixed categories (UI_SPECIFICATION §07). */
export const MODIFICATION_CATEGORY_ICONS: Record<ModificationCategory, LucideIcon> = {
  exhaust: ExhaustIcon,
  suspension: SuspensionIcon,
  brakes: BrakesIcon,
  intake_engine: Engine,
  wheels_hubs: TireIcon,
  exterior: Car,
  interior: InteriorIcon,
  electronics_coding: Cpu,
  other: Wrench
};

import { createLucideIcon } from "lucide-react";

/**
 * A tire on a five-spoke rim, seen from the side (M6 follow-up). Lucide has no tire icon, so this
 * one is drawn to Lucide's grid with Lucide's own factory: 24 × 24 viewBox, 2 px stroke, round caps
 * and joins, `currentColor`, no fills. It therefore takes the same size, colour and active styles
 * as every other navigation and card icon. Used for the Wheels & Tires navigation item, its page
 * header and the Overview "Current tire setup" card.
 */
export const TireIcon = createLucideIcon("tire", [
  // Tire (outer edge) and rim edge: the band between them is the tire's sidewall.
  ["circle", { cx: "12", cy: "12", r: "10", key: "tire" }],
  ["circle", { cx: "12", cy: "12", r: "6", key: "rim" }],
  // Hub and five spokes.
  ["circle", { cx: "12", cy: "12", r: "2", key: "hub" }],
  ["path", { d: "M12 10V6", key: "spoke-1" }],
  ["path", { d: "M13.9 11.38 17.71 10.15", key: "spoke-2" }],
  ["path", { d: "M13.18 13.62 15.53 16.85", key: "spoke-3" }],
  ["path", { d: "M10.82 13.62 8.47 16.85", key: "spoke-4" }],
  ["path", { d: "M10.1 11.38 6.29 10.15", key: "spoke-5" }]
]);

import { createLucideIcon } from "lucide-react";

/**
 * A filled map pin (M10b photo location): the classic marker with a round top, a pointed bottom and
 * a round hole in the middle. Lucide only has an outline pin, so this one is drawn on Lucide's
 * 24 × 24 grid with Lucide's own factory (same size and class handling as every other icon) as one
 * `currentColor` filled shape without a stroke; the hole is cut out with the even-odd fill rule so
 * the background shows through. The head is a circle of radius 7.5 around (12, 9); the sides are
 * its tangents from the tip at (12, 22.5); the hole has radius 3.
 */
export const MapPinFilledIcon = createLucideIcon("map-pin-filled", [
  [
    "path",
    {
      d: "M12 22.5L5.764 13.167A7.5 7.5 0 1 1 18.236 13.167ZM12 6a3 3 0 1 0 0 6a3 3 0 1 0 0-6Z",
      fill: "currentColor",
      fillRule: "evenodd",
      stroke: "none",
      key: "pin"
    }
  ]
]);

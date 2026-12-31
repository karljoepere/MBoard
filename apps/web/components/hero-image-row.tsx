import type * as React from "react";

/**
 * M10a follow-up 2: the car's picture in a hero card's free space (Overview and Factory
 * Specification). From a 640 px card content width (container query) the row fills that free space
 * and splits what the car leaves over 3:1 with two spacers (grow 3 and 1), so the car sits right of
 * centre; the right spacer is at least 16 px (`min-w-4`), so the car never reaches the stripe zone
 * or the card edge. Only when the free space is narrower than the car plus 16 px does the car
 * shrink (by width, keeping its aspect ratio). Narrower cards stack: the row is `display:
 * contents`, the spacers are hidden and the image keeps its stacked classes.
 */
export function HeroImageRow({ children }: { children: React.ReactNode }) {
  return (
    <div className="contents @[40rem]:absolute @[40rem]:inset-0 @[40rem]:flex @[40rem]:items-center">
      <span
        className="hidden @[40rem]:block @[40rem]:min-w-0 @[40rem]:flex-[3_1_0%]"
        aria-hidden="true"
      />
      {children}
      <span
        className="hidden @[40rem]:block @[40rem]:min-w-4 @[40rem]:flex-[1_0_0%]"
        aria-hidden="true"
      />
    </div>
  );
}

/**
 * The image classes shared by both heroes; each adds its own height cap, e.g.
 * `@[40rem]:h-[min(100%,11rem)]`. Stacked: centred at 88 % of the inner width (at most 28 rem).
 * Beside the text: the width follows the capped height and the image's own aspect ratio.
 */
export const heroImageClassName =
  "mx-auto block h-auto w-[88%] max-w-md @[40rem]:mx-0 @[40rem]:w-auto @[40rem]:min-w-0 @[40rem]:max-w-none @[40rem]:flex-[0_1_auto] @[40rem]:object-contain";

/** Turns a picture around; `vehicleImageMirrored` in the domain decides which ones (M12i). */
export const MIRRORED_CLASS = "[transform:scaleX(-1)]";

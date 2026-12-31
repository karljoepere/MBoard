import { vehicleImageMirrored, type VehicleImageSource } from "@mboard/domain";

import { MIRRORED_CLASS } from "@/components/hero-image-row";
import { cn } from "@/lib/utils";

/** The picture as the settings pages pass it on. */
export type VehicleStripImage = { src: string; source: VehicleImageSource };

/**
 * A vehicle's picture, small and decorative (M11a). BMW's is mirrored like the Overview hero, an
 * own one isn't (M12i). The height is fixed, so nothing moves when the image arrives; stored
 * images have no recorded dimensions, so the width follows the image's own aspect ratio.
 */
export function VehicleImageStrip({
  image,
  className = "h-[72px]"
}: {
  image: VehicleStripImage;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- private, authenticated image route
    <img
      src={image.src}
      alt=""
      data-testid="vehicle-image"
      className={cn(
        className,
        "w-auto max-w-full object-contain",
        vehicleImageMirrored(image.source, "garage") && MIRRORED_CLASS
      )}
    />
  );
}

/**
 * A vehicle's factory image, small and decorative (M11a). Mirrored like the Overview hero (owner
 * decision). The height is fixed, so nothing moves when the image arrives; stored images have no
 * recorded dimensions, so the width follows the image's own aspect ratio.
 */
export function VehicleImageStrip({
  src,
  className = "h-[72px]"
}: {
  src: string;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- private, authenticated image route
    <img
      src={src}
      alt=""
      data-testid="vehicle-image"
      className={`${className} w-auto max-w-full object-contain [transform:scaleX(-1)]`}
    />
  );
}

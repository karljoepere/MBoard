"use client";

import { useMemo } from "react";

import { QR_QUIET_ZONE, qrBitmap, qrPath } from "@/lib/qr";
import { cn } from "@/lib/utils";

/**
 * The setup QR code (M12b): generated in the browser and drawn as inline SVG, dark modules on
 * white with the quiet zone, as camera apps expect, also in the dark theme.
 */
export function QrCode({
  value,
  label,
  className
}: {
  value: string;
  label: string;
  className?: string;
}) {
  const { size, path } = useMemo(() => {
    const bitmap = qrBitmap(value);
    return { size: bitmap.size + 2 * QR_QUIET_ZONE, path: qrPath(bitmap) };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={cn("size-48 shrink-0 rounded-lg", className)}
      data-testid="two-factor-qr"
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

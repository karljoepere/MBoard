"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function VehicleSelector({
  vehicles,
  selectedId
}: {
  vehicles: Array<{ id: string; nickname: string }>;
  selectedId: string | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  if (vehicles.length === 0)
    return <p className="truncate text-xs text-muted">No vehicle selected</p>;
  if (vehicles.length === 1)
    return (
      <p className="truncate text-xs font-semibold text-foreground">{vehicles[0]?.nickname}</p>
    );
  return (
    <label className="block text-[11px] font-medium uppercase tracking-wide text-muted">
      Vehicle
      <select
        aria-label="Selected vehicle"
        className="mt-1 min-h-10 w-full rounded-lg border border-border bg-background px-2 text-sm normal-case text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        disabled={pending}
        value={selectedId ?? ""}
        onChange={async (event) => {
          setPending(true);
          await fetch(`/api/v1/vehicles/${event.target.value}/select`, { method: "POST" });
          setPending(false);
          router.refresh();
        }}
      >
        {vehicles.map((vehicle) => (
          <option key={vehicle.id} value={vehicle.id}>
            {vehicle.nickname}
          </option>
        ))}
      </select>
    </label>
  );
}

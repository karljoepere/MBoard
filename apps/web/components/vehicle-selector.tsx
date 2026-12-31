"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";

export function VehicleSelector({
  vehicles,
  selectedId
}: {
  vehicles: Array<{ id: string; label: string }>;
  selectedId: string | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  if (vehicles.length === 0)
    return <p className="truncate text-xs text-muted">No vehicle selected</p>;
  if (vehicles.length === 1)
    return <p className="truncate text-xs font-semibold text-foreground">{vehicles[0]?.label}</p>;
  return (
    <div>
      <label className="block text-[11px] font-medium uppercase tracking-wide text-muted">
        Vehicle
        <select
          aria-label="Selected vehicle"
          className="mt-1 min-h-10 w-full rounded-lg border border-border bg-background px-2 text-sm normal-case text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          disabled={pending}
          value={selectedId ?? ""}
          onChange={async (event) => {
            setPending(true);
            setError(undefined);
            const result = await sendJson(vehicleApiPath(event.target.value, "select"), "POST");
            setPending(false);
            if (result.ok) router.refresh();
            else setError(result.message);
          }}
        >
          {vehicles.map((vehicle) => (
            <option key={vehicle.id} value={vehicle.id}>
              {vehicle.label}
            </option>
          ))}
        </select>
      </label>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

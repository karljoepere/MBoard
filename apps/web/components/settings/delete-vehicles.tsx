"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import { confirmationMatches } from "@mboard/domain";

import { fieldClassName } from "@/components/auth-shell";
import {
  FormDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { ExportDownload } from "@/components/settings/export-download";
import {
  VehicleImageStrip,
  type VehicleStripImage
} from "@/components/settings/vehicle-image-strip";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/lib/client/use-hydrated";
import { deletionLines, type DeletionCounts } from "@/lib/settings-presentation";

export type ArchivedVehicleItem = {
  id: string;
  model: string;
  vin: string | null;
  /** "12 Nov 2026" (Tallinn). */
  archivedOn: string;
  image: VehicleStripImage | null;
  bmwLinked: boolean;
  counts: DeletionCounts;
};

function DeleteVehicleButton({ vehicle }: { vehicle: ArchivedVehicleItem }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const trigger = useRef<HTMLButtonElement>(null);
  const statusId = useId();
  const pending = state.kind === "pending";
  const confirmed = confirmationMatches(vehicle.model, typed);
  const lines = deletionLines(vehicle.counts);

  async function remove() {
    if (pending || !confirmed) return;
    setState({ kind: "pending" });
    const response = await fetch(`/api/v1/vehicles/${vehicle.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmModel: typed })
    }).catch(() => null);
    if (response?.ok) {
      setOpen(false);
      router.refresh();
      return;
    }
    const body = (await response?.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    setState({
      kind: "error",
      message: body?.error?.message ?? "The vehicle could not be deleted. Try again."
    });
  }

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!hydrated}
        className="border-danger/60 text-danger hover:border-danger"
        aria-label={`Delete permanently: ${vehicle.model}`}
        onClick={() => {
          setTyped("");
          setState({ kind: "idle" });
          setOpen(true);
        }}
      >
        Delete permanently
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : setOpen(next))}
        title={`Delete ${vehicle.model} permanently?`}
        description="This removes the vehicle with everything recorded for it. It can't be undone."
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <form
          className="mt-4 space-y-4"
          aria-describedby={statusId}
          onSubmit={(event) => {
            event.preventDefault();
            void remove();
          }}
        >
          {lines.length > 0 ? (
            <div className="rounded-xl border border-border p-3 text-sm">
              <p className="font-semibold">These will be deleted:</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-sm text-muted">Nothing else is recorded for this vehicle.</p>
          )}
          <div className="space-y-2 text-sm">
            <p>Download your data first if you might need it.</p>
            <ExportDownload />
          </div>
          <label className="block text-sm font-medium">
            Type {vehicle.model} to confirm
            <input
              className={fieldClassName}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
          </label>
          <MutationStatus id={statusId} state={state} />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              className="bg-danger-strong hover:bg-danger-strong/85"
              disabled={pending || !confirmed}
              aria-busy={pending}
            >
              {pending ? "Deleting…" : "Delete permanently"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      </FormDialog>
    </>
  );
}

export function DeleteVehicles({ vehicles }: { vehicles: ArchivedVehicleItem[] }) {
  if (vehicles.length === 0) return <p className="text-sm text-muted">No archived vehicles.</p>;
  return (
    <ul className="divide-y divide-border rounded-xl border border-border">
      {vehicles.map((vehicle) => (
        <li
          key={vehicle.id}
          data-testid="archived-vehicle"
          className="flex flex-wrap items-center justify-between gap-3 p-3"
        >
          <div className="flex min-w-0 items-center gap-3">
            {vehicle.image ? (
              <VehicleImageStrip image={vehicle.image} className="h-10 max-w-24 shrink-0" />
            ) : null}
            <div className="min-w-0 text-sm">
              <p className="break-words font-semibold">{vehicle.model}</p>
              {vehicle.vin ? <p className="break-all text-xs text-muted">{vehicle.vin}</p> : null}
              <p className="text-xs text-muted">Archived {vehicle.archivedOn}</p>
              {vehicle.bmwLinked ? (
                <p className="mt-1 text-xs text-warning">
                  This vehicle has BMW CarData history and can&apos;t be deleted yet.
                </p>
              ) : null}
            </div>
          </div>
          {vehicle.bmwLinked ? null : <DeleteVehicleButton vehicle={vehicle} />}
        </li>
      ))}
    </ul>
  );
}

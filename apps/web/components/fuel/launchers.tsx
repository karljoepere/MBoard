"use client";

import { FUEL_CHAINS, type FuelChain } from "@mboard/domain";
import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { ChainBadge } from "@/components/fuel/chain-badge";
import { RefuelForm } from "@/components/fuel/refuel-form";
import {
  ConfirmDialog,
  FormDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Launcher } from "@/components/maintenance/launchers";
import { Button } from "@/components/ui/button";
import type { RefuelDraft, StationOption } from "@/lib/client/fuel-forms";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import { refuelFormProps, type RefuelFormProps } from "@/lib/fuel-context";
import { fuelStationName } from "@/lib/fuel-presentation";
import type { RefuelFormContext } from "@mboard/domain";

const ADD_DESCRIPTION =
  "Station, grade, litres and the total you paid. The price per litre is derived.";

/** The Fuel page's primary "Add refuel" action. */
export function AddRefuelLauncher({
  context,
  className
}: {
  context: RefuelFormProps;
  className?: string;
}) {
  return (
    <Launcher
      label={
        <>
          <Plus className="size-4" aria-hidden="true" />
          Add refuel
        </>
      }
      {...(className ? { className } : {})}
      title="Add refuel"
      description={ADD_DESCRIPTION}
    >
      {(onSaved) => <RefuelForm context={context} onSaved={onSaved} />}
    </Launcher>
  );
}

export function EditRefuelLauncher({
  context,
  initial,
  label
}: {
  context: RefuelFormProps;
  initial: { id: string; draft: RefuelDraft; station: StationOption };
  label: string;
}) {
  return (
    <Launcher
      label={
        <>
          Edit<span className="sr-only"> refuel {label}</span>
        </>
      }
      variant="outline"
      size="sm"
      title="Edit refuel"
      description={`Correct the refuel of ${label}. Its fuel expense changes with it.`}
    >
      {(onSaved) => <RefuelForm context={context} initial={initial} onSaved={onSaved} />}
    </Launcher>
  );
}

export function DeleteRefuelButton({
  vehicleId,
  refuelId,
  label
}: {
  vehicleId: string;
  refuelId: string;
  label: string;
}) {
  const router = useRouter();
  return (
    <ConfirmDialog
      triggerLabel="Delete"
      triggerAccessibleName={`Delete refuel ${label}`}
      title="Delete this refuel?"
      description={
        <p>
          The refuel of {label} and its fuel expense are deleted together. This cannot be undone.
        </p>
      }
      confirmLabel="Delete refuel"
      onConfirm={async () => {
        const result = await sendJson(vehicleApiPath(vehicleId, "refuels", refuelId), "DELETE");
        if (!result.ok) return { ok: false, message: result.message };
        router.refresh();
        return { ok: true };
      }}
    />
  );
}

function RenameStationForm({
  station,
  onSaved,
  onCancel
}: {
  station: StationOption;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const [chain, setChain] = useState<FuelChain>(station.chain);
  const [location, setLocation] = useState(station.location);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const ids = useId();
  const pending = state.kind === "pending";
  return (
    <form
      className="mt-2 grid gap-3 rounded-xl border border-border p-3 sm:grid-cols-2"
      aria-label={`Rename ${fuelStationName(station)}`}
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        setState({ kind: "pending" });
        const result = await sendJson(
          `/api/v1/fuel-stations/${encodeURIComponent(station.id)}`,
          "PATCH",
          { chain, location }
        );
        if (!result.ok) {
          setState({ kind: "error", message: result.message });
          return;
        }
        setState({ kind: "idle" });
        onSaved("Station renamed.");
      }}
    >
      <label className="block text-sm font-medium">
        Chain
        <select
          className={fieldClassName}
          value={chain}
          onChange={(event) => setChain(event.target.value as FuelChain)}
        >
          {FUEL_CHAINS.map((entry) => (
            <option key={entry.key} value={entry.key}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium">
        Location
        <input
          className={fieldClassName}
          maxLength={60}
          required
          value={location}
          onChange={(event) => setLocation(event.target.value)}
        />
      </label>
      <div className="space-y-2 sm:col-span-2">
        <MutationStatus id={`${ids}-status`} state={state} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending} aria-busy={pending}>
            {pending ? "Saving…" : "Save name"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}

/**
 * "Manage stations": the owner's stations with their refuel counts; each can be renamed (chain and
 * location). A rename applies to every refuel; there is no delete in M7.
 */
export function ManageStationsLauncher({
  stations
}: {
  stations: Array<StationOption & { refuelCount: number }>;
}) {
  return (
    <Launcher
      label="Manage stations"
      variant="outline"
      size="sm"
      title="Your stations"
      description="Rename a station to correct it everywhere. A name another station already has is refused."
    >
      {(onSaved) => <StationList stations={stations} onSaved={onSaved} />}
    </Launcher>
  );
}

function StationList({
  stations,
  onSaved
}: {
  stations: Array<StationOption & { refuelCount: number }>;
  onSaved: (message: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  if (stations.length === 0)
    return <p className="mt-5 text-sm text-muted">No stations yet. Add a refuel to add one.</p>;
  return (
    <ul className="mt-5 space-y-2" data-testid="station-list">
      {stations.map((station) => (
        <li key={station.id} className="rounded-xl border border-border/60 p-2">
          <div className="flex min-h-11 items-center gap-3">
            <ChainBadge chain={station.chain} />
            <span className="min-w-0 flex-1">
              <span className="block break-words font-medium">{fuelStationName(station)}</span>
              <span className="block text-xs text-muted">
                {station.refuelCount} refuel{station.refuelCount === 1 ? "" : "s"}
              </span>
            </span>
            {editing === station.id ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Rename ${fuelStationName(station)}`}
                onClick={() => setEditing(station.id)}
              >
                Rename
              </Button>
            )}
          </div>
          {editing === station.id ? (
            <RenameStationForm
              station={station}
              onSaved={onSaved}
              onCancel={() => setEditing(null)}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

type LoadState =
  { kind: "loading" } | { kind: "error" } | { kind: "ready"; context: RefuelFormProps };

function QuickRefuelBody({
  vehicleId,
  onSaved
}: {
  vehicleId: string;
  onSaved: (message: string) => void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(vehicleApiPath(vehicleId, "refuel-form"), {
          cache: "no-store"
        });
        if (!response.ok) throw new Error("load failed");
        const context = ((await response.json()) as { data: RefuelFormContext }).data;
        if (!cancelled) setState({ kind: "ready", context: refuelFormProps(context) });
      } catch {
        if (!cancelled) setState({ kind: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [vehicleId]);
  if (state.kind === "loading")
    return (
      <p className="mt-5 text-sm text-muted" role="status">
        Loading your stations…
      </p>
    );
  if (state.kind === "error")
    return (
      <p className="mt-5 text-sm text-danger" role="alert">
        The refuel form could not be loaded. Close and try again.
      </p>
    );
  if (!state.context.options.supported)
    return (
      <p className="mt-5 text-sm text-muted" data-testid="refuel-unsupported">
        {state.context.options.reason}
      </p>
    );
  return <RefuelForm context={state.context} onSaved={onSaved} />;
}

/** The "Add refuel" quick action dialog (full-height sheet on phones). */
export function QuickRefuelDialog({
  open,
  vehicleId,
  session,
  onOpenChange,
  onCloseAutoFocus
}: {
  open: boolean;
  vehicleId: string;
  session: number;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const router = useRouter();
  const [announcement, setAnnouncement] = useState("");
  return (
    <>
      <span role="status" className="sr-only">
        {announcement}
      </span>
      <FormDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Add refuel"
        description={ADD_DESCRIPTION}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {open ? (
          <QuickRefuelBody
            key={session}
            vehicleId={vehicleId}
            onSaved={(message) => {
              setAnnouncement(message);
              onOpenChange(false);
              router.refresh();
            }}
          />
        ) : null}
      </FormDialog>
    </>
  );
}

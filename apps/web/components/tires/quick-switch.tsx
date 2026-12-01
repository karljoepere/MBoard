"use client";

import type { WheelsTiresView } from "@mboard/domain";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { FormDialog } from "@/components/maintenance/form-dialog";
import { SwitchTiresForm } from "@/components/tires/switch-forms";
import { tireApiPath } from "@/lib/client/tire-forms";
import { tireContextFromView, type TireContext } from "@/lib/tire-context";

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; context: TireContext };

/** Loads the vehicle's tire context; `reload` refetches it in place after a stale conflict. */
function useTireContext(vehicleId: string, reload: number): LoadState {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(tireApiPath(vehicleId, "wheels-tires"));
        if (!response.ok) throw new Error("load failed");
        const view = ((await response.json()) as { data: WheelsTiresView }).data;
        if (!cancelled) setState({ kind: "ready", context: tireContextFromView(view) });
      } catch {
        if (!cancelled)
          setState({
            kind: "error",
            message: "The vehicle's tire sets could not be loaded. Close and try again."
          });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [vehicleId, reload]);
  return state;
}

function QuickTireSwitchBody({
  vehicleId,
  onSaved
}: {
  vehicleId: string;
  onSaved: (message: string) => void;
}) {
  const [reload, setReload] = useState(0);
  const state = useTireContext(vehicleId, reload);
  if (state.kind === "loading")
    return (
      <p className="mt-5 text-sm text-muted" role="status">
        Loading the vehicle&apos;s tire sets…
      </p>
    );
  if (state.kind === "error")
    return (
      <p className="mt-5 text-sm text-danger" role="alert">
        {state.message}
      </p>
    );
  return (
    <SwitchTiresForm
      context={state.context}
      onSaved={onSaved}
      onStale={() => setReload((value) => value + 1)}
    />
  );
}

/** The "Tire switch" quick action dialog (full-height sheet on phones). */
export function QuickTireSwitchDialog({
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
        title="Switch tires"
        description="Removes the set on the car and mounts another set on its wheels at the date and odometer you confirm."
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {open ? (
          <QuickTireSwitchBody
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

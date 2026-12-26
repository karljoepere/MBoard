"use client";

import { Repeat2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, type ReactNode } from "react";

import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { AddLabel, Launcher } from "@/components/maintenance/launchers";
import { PeriodForm, TireSetForm, WheelSetForm } from "@/components/tires/record-forms";
import { ChangeWheelsForm, SwitchTiresForm } from "@/components/tires/switch-forms";
import {
  sendTireRequest,
  tireApiPath,
  type BoundaryDraft,
  type TireSetDraft,
  type WheelSetDraft
} from "@/lib/client/tire-forms";
import type { TireContext } from "@/lib/tire-context";

type ButtonVariant = "default" | "outline" | "subtle" | "ghost";

export function SwitchTiresLauncher({
  context,
  label = "Switch tires",
  variant,
  size,
  className
}: {
  context: TireContext;
  label?: ReactNode;
  variant?: ButtonVariant;
  size?: "sm" | "default";
  className?: string;
}) {
  const router = useRouter();
  return (
    <Launcher
      label={
        <>
          <Repeat2 className="size-4" aria-hidden="true" />
          {label}
        </>
      }
      {...(variant ? { variant } : {})}
      {...(size ? { size } : {})}
      {...(className ? { className } : {})}
      title="Switch tires"
      description="Removes the set on the car and mounts another set on its wheels at the date and odometer you confirm."
    >
      {(onSaved) => (
        <SwitchTiresForm context={context} onSaved={onSaved} onStale={() => router.refresh()} />
      )}
    </Launcher>
  );
}

export function TireSetLauncher({
  context,
  initial,
  label,
  variant,
  size,
  className,
  initiallyOpen
}: {
  context: TireContext;
  initial?: { id: string; draft: TireSetDraft; onCar: boolean };
  label: string;
  variant?: ButtonVariant;
  size?: "sm" | "default";
  className?: string;
  initiallyOpen?: boolean;
}) {
  return (
    <Launcher
      label={<AddLabel label={label} pageLevel={!initial && size !== "sm"} />}
      {...(variant ? { variant } : {})}
      {...(size ? { size } : {})}
      {...(className ? { className } : {})}
      {...(initiallyOpen ? { initiallyOpen } : {})}
      title={initial ? "Edit tire set" : "Add tire set"}
      description={
        initial
          ? "Correct the tire set. Past usage periods keep the wheels they were on."
          : "Tires, sizes, wheels and the distance so far. Add photos from the set's details afterwards."
      }
    >
      {(onSaved) => (
        <TireSetForm context={context} {...(initial ? { initial } : {})} onSaved={onSaved} />
      )}
    </Launcher>
  );
}

export function ChangeWheelsLauncher({
  context,
  tireSetId
}: {
  context: TireContext;
  tireSetId: string;
}) {
  const router = useRouter();
  return (
    <Launcher
      label="Change wheels"
      variant="outline"
      size="sm"
      title="Change wheels"
      description="Moves the tires on the car to other wheels. A new usage period starts; the distance on these tires continues."
    >
      {(onSaved) => (
        <ChangeWheelsForm
          context={context}
          tireSetId={tireSetId}
          onSaved={onSaved}
          onStale={() => router.refresh()}
        />
      )}
    </Launcher>
  );
}

export function PeriodLauncher({
  context,
  tireSetId,
  defaultWheelSetId,
  initial,
  label
}: {
  context: TireContext;
  tireSetId: string;
  defaultWheelSetId: string | null;
  initial?: { id: string; wheelSetId: string; start: BoundaryDraft; end: BoundaryDraft | null };
  label: string;
}) {
  return (
    <Launcher
      label={label}
      variant="outline"
      size="sm"
      title={initial ? "Edit usage period" : "Add past period"}
      description="When these tires were on the car. Use a month when the day is unknown, and leave km empty when unknown."
    >
      {(onSaved) => (
        <PeriodForm
          context={context}
          tireSetId={tireSetId}
          defaultWheelSetId={defaultWheelSetId}
          {...(initial ? { initial } : {})}
          onSaved={onSaved}
        />
      )}
    </Launcher>
  );
}

export function WheelSetLauncher({
  vehicleId,
  initial,
  label,
  variant,
  size
}: {
  vehicleId: string;
  initial?: { id: string; draft: WheelSetDraft };
  label: string;
  variant?: ButtonVariant;
  size?: "sm" | "default";
}) {
  return (
    <Launcher
      label={label}
      {...(variant ? { variant } : {})}
      {...(size ? { size } : {})}
      title={initial ? "Edit wheels" : "Add wheels"}
      description="Rim sizes, offset and spacers per axle. Wheels have no distance of their own; it follows the tires."
    >
      {(onSaved) => (
        <WheelSetForm
          vehicleId={vehicleId}
          {...(initial ? { initial } : {})}
          onSaved={(message) => onSaved(message)}
        />
      )}
    </Launcher>
  );
}

/** A confirmed POST/DELETE on a tire route that refreshes the page afterwards. */
export function TireActionButton({
  url,
  method,
  triggerLabel,
  title,
  description,
  confirmLabel,
  destructive = false,
  redirectTo
}: {
  url: string;
  method: "POST" | "DELETE";
  triggerLabel: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** For example back to the list after a delete; otherwise the page refreshes in place. */
  redirectTo?: string;
}) {
  const router = useRouter();
  return (
    <ConfirmDialog
      triggerLabel={triggerLabel}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      destructive={destructive}
      onConfirm={async () => {
        const result = await sendTireRequest(url, method);
        if (!result.ok) return { ok: false, message: result.message };
        if (redirectTo) router.push(redirectTo);
        router.refresh();
        return { ok: true };
      }}
    />
  );
}

/**
 * Archive a stored tire set (M6 follow-up). When the set is on wheels the dialog offers "Also
 * archive the {wheels} wheels" (unticked by default); the server archives both in one
 * transaction, or neither.
 */
export function ArchiveTireSetButton({
  vehicleId,
  tireSetId,
  wheelsName
}: {
  vehicleId: string;
  tireSetId: string;
  /** The set's current wheels, or `null` when it is not mounted on wheels. */
  wheelsName: string | null;
}) {
  const router = useRouter();
  const checkboxId = useId();
  const [alsoWheels, setAlsoWheels] = useState(false);
  return (
    <ConfirmDialog
      triggerLabel="Archive"
      title="Archive this tire set?"
      description={
        <p>
          For retired, sold or worn-out tires. Its usage history, distance and costs are kept; add
          any detail to the notes.
        </p>
      }
      confirmLabel="Archive"
      destructive={false}
      onOpen={() => setAlsoWheels(false)}
      onConfirm={async () => {
        const result = await sendTireRequest(
          tireApiPath(vehicleId, "tire-sets", tireSetId, "archive"),
          "POST",
          wheelsName && alsoWheels ? { alsoArchiveWheels: true } : undefined
        );
        if (!result.ok) return { ok: false, message: result.message };
        router.refresh();
        return { ok: true };
      }}
    >
      {wheelsName ? (
        <label
          htmlFor={checkboxId}
          className="flex min-h-11 items-center gap-2 text-sm"
          data-testid="archive-wheels-option"
        >
          <input
            id={checkboxId}
            type="checkbox"
            className="size-4"
            checked={alsoWheels}
            onChange={(event) => setAlsoWheels(event.target.checked)}
          />
          {`Also archive the ${wheelsName} wheels`}
        </label>
      ) : null}
    </ConfirmDialog>
  );
}

export { tireApiPath };

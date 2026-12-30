"use client";

import type { ModificationFields } from "@mboard/domain";
import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { AddLabel, Launcher } from "@/components/maintenance/launchers";
import { MarkRemovedForm, ModificationForm } from "@/components/modifications/modification-form";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";

type ButtonVariant = "default" | "outline" | "subtle" | "ghost";

const FORM_DESCRIPTION =
  "One record per part or change. Its cost comes from expenses linked to it in the expense form.";

/** Add a modification, or edit one (`initial`). Focus returns to the trigger on close. */
export function ModificationLauncher({
  vehicleId,
  today,
  initial,
  label,
  variant,
  size,
  className,
  initiallyOpen
}: {
  vehicleId: string;
  today: string;
  initial?: { id: string; fields: ModificationFields; updatedAt: string };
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
      title={initial ? "Edit modification" : "Add modification"}
      description={FORM_DESCRIPTION}
    >
      {(onSaved) => (
        <ModificationForm
          vehicleId={vehicleId}
          today={today}
          {...(initial ? { initial } : {})}
          onSaved={(message) => onSaved(message)}
        />
      )}
    </Launcher>
  );
}

export function MarkRemovedLauncher({
  vehicleId,
  today,
  modificationId,
  fields,
  updatedAt
}: {
  vehicleId: string;
  today: string;
  modificationId: string;
  fields: ModificationFields;
  updatedAt: string;
}) {
  return (
    <Launcher
      label="Mark as removed"
      variant="outline"
      size="sm"
      title="Mark as removed"
      description="The record, its linked expenses and files are kept. Date, odometer and note are optional."
    >
      {(onSaved) => (
        <MarkRemovedForm
          vehicleId={vehicleId}
          today={today}
          modificationId={modificationId}
          fields={fields}
          updatedAt={updatedAt}
          onSaved={(message) => onSaved(message)}
        />
      )}
    </Launcher>
  );
}

/** Deletes a modification without linked expenses or files, then returns to the list. */
export function DeleteModificationButton({
  vehicleId,
  modificationId
}: {
  vehicleId: string;
  modificationId: string;
}) {
  const router = useRouter();
  return (
    <ConfirmDialog
      triggerLabel="Delete"
      title="Delete this modification?"
      description={<p>It has no linked expenses or files, so nothing else is deleted with it.</p>}
      confirmLabel="Delete modification"
      onConfirm={async () => {
        const result = await sendJson(
          vehicleApiPath(vehicleId, "modifications", modificationId),
          "DELETE"
        );
        if (!result.ok) return { ok: false, message: result.message };
        router.push("/modifications");
        router.refresh();
        return { ok: true };
      }}
    />
  );
}

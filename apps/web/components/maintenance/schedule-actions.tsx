"use client";

import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { ScheduleLauncher } from "@/components/maintenance/launchers";
import {
  scheduleFieldsBody,
  sendJson,
  vehicleApiPath,
  type ScheduleDraft
} from "@/lib/client/maintenance-forms";

export function ScheduleActions({
  vehicleId,
  today,
  schedule
}: {
  vehicleId: string;
  today: string;
  schedule: { id: string; name: string; active: boolean; draft: ScheduleDraft };
}) {
  const router = useRouter();
  const toggle = async () => {
    const fields = scheduleFieldsBody(schedule.draft);
    if (!fields.ok) return { ok: false as const, message: fields.message };
    const result = await sendJson(
      vehicleApiPath(vehicleId, "maintenance-schedules", schedule.id),
      "PATCH",
      { ...fields.value, active: !schedule.active }
    );
    if (!result.ok) return { ok: false as const, message: result.message };
    router.refresh();
    return { ok: true as const };
  };
  return (
    <div className="flex flex-wrap gap-2">
      {schedule.active ? (
        <ScheduleLauncher
          vehicleId={vehicleId}
          today={today}
          customTypes={[]}
          existing={schedule}
          label="Edit or set baseline"
          variant="outline"
          size="sm"
        />
      ) : null}
      <ConfirmDialog
        triggerLabel={schedule.active ? "Deactivate" : "Reactivate"}
        triggerVariant="ghost"
        title={schedule.active ? `Deactivate ${schedule.name}?` : `Reactivate ${schedule.name}?`}
        description={
          schedule.active ? (
            <p>
              The schedule stops showing due status. Its service history is kept, and you can
              reactivate it later.
            </p>
          ) : (
            <p>The schedule shows due status again from its recorded history and baseline.</p>
          )
        }
        confirmLabel={schedule.active ? "Deactivate" : "Reactivate"}
        destructive={schedule.active}
        onConfirm={toggle}
      />
    </div>
  );
}

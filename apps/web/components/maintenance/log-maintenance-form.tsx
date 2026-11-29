"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { MutationStatus, type MutationState } from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import {
  eventCreateBody,
  newIdempotencyKey,
  schedulesToReset,
  sendJson,
  serviceEventBody,
  vehicleApiPath,
  type EventCostDraft,
  type ServiceEventDraft,
  type WorkItemDraft
} from "@/lib/client/maintenance-forms";
import { formatCalendarDate, formatEuroCents, formatKm } from "@/lib/maintenance-presentation";
import { formatAbsoluteTime } from "@/lib/time-format";

export type ScheduleChoice = { id: string; name: string; active: boolean };
export type OdometerHint = { km: number; measuredAt: string; provenance: "manual" | "bmw" } | null;

export type LogMaintenanceContext = {
  vehicleId: string;
  today: string;
  schedules: ScheduleChoice[];
  odometer: OdometerHint;
};

type Mode = { kind: "create" } | { kind: "edit"; eventId: string; initial: ServiceEventDraft };

let draftCounter = 0;
function emptyWorkItem(): WorkItemDraft {
  draftCounter += 1;
  return { key: `work-${draftCounter}`, description: "", scheduleId: "", performed: true };
}

export function LogMaintenanceForm({
  context,
  mode,
  onSaved
}: {
  context: LogMaintenanceContext;
  mode: Mode;
  /** The created event's id is passed after a create, so callers can offer "Add invoice". */
  onSaved: (message: string, createdEventId?: string) => void;
}) {
  const editing = mode.kind === "edit";
  const [draft, setDraft] = useState<ServiceEventDraft>(() =>
    mode.kind === "edit"
      ? mode.initial
      : {
          occurredOn: context.today,
          odometerKm: context.odometer ? String(context.odometer.km) : "",
          performer: "",
          notes: "",
          workItems: [emptyWorkItem()]
        }
  );
  const [cost, setCost] = useState<EventCostDraft>({
    record: false,
    category: "maintenance",
    amount: "",
    description: ""
  });
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  const linkedIds = new Set(draft.workItems.map((item) => item.scheduleId).filter(Boolean));
  const scheduleOptions = context.schedules.filter(
    (schedule) => schedule.active || linkedIds.has(schedule.id)
  );
  const resetNames = schedulesToReset(draft.workItems, context.schedules);
  const statusId = editing ? "edit-maintenance-status" : "log-maintenance-status";

  function updateItem(key: string, change: Partial<WorkItemDraft>) {
    setDraft((current) => ({
      ...current,
      workItems: current.workItems.map((item) => (item.key === key ? { ...item, ...change } : item))
    }));
  }

  async function save() {
    setState({ kind: "pending" });
    const result =
      mode.kind === "edit"
        ? await (async () => {
            const body = serviceEventBody(draft);
            if (!body.ok) return { ok: false as const, message: body.message };
            return sendJson(
              vehicleApiPath(context.vehicleId, "service-events", mode.eventId),
              "PATCH",
              body.value
            );
          })()
        : await (async () => {
            const body = eventCreateBody(draft, cost, idempotencyKey);
            if (!body.ok) return { ok: false as const, message: body.message };
            return sendJson<{ id: string }>(
              vehicleApiPath(context.vehicleId, "service-events"),
              "POST",
              body.value
            );
          })();
    if (!result.ok) {
      setState({ kind: "error", message: result.message });
      setStep("edit");
      return;
    }
    const duplicate = "duplicate" in result && result.duplicate;
    setState({ kind: "idle" });
    const createdId =
      !editing && result.data && typeof result.data === "object" && "id" in result.data
        ? String(result.data.id)
        : undefined;
    onSaved(
      editing
        ? "Service event updated."
        : duplicate
          ? "This visit was already recorded."
          : "Maintenance recorded.",
      createdId
    );
  }

  if (step === "review") {
    const body = editing ? serviceEventBody(draft) : eventCreateBody(draft, cost, idempotencyKey);
    if (!body.ok)
      return (
        <div className="mt-5 space-y-3">
          <p role="alert" className="text-sm text-danger">
            {body.message}
          </p>
          <Button type="button" variant="outline" onClick={() => setStep("edit")}>
            Back to edit
          </Button>
        </div>
      );
    const created = editing ? null : eventCreateBody(draft, cost, idempotencyKey);
    const expense = created?.ok ? created.value.expense : null;
    return (
      <section aria-labelledby="maintenance-review-heading" className="mt-5 space-y-4">
        <h3 id="maintenance-review-heading" className="font-semibold">
          Review before saving
        </h3>
        <dl className="grid gap-2 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-muted">Date</dt>
          <dd>{formatCalendarDate(body.value.occurredOn)}</dd>
          <dt className="text-muted">Odometer</dt>
          <dd>
            {body.value.odometerKm === null
              ? "Not recorded"
              : `${formatKm(body.value.odometerKm)} (stored on this event only)`}
          </dd>
          <dt className="text-muted">Work items</dt>
          <dd>
            <ul className="list-disc pl-5">
              {body.value.workItems.map((item, index) => (
                <li key={index}>
                  {item.description}
                  {item.performed ? "" : " (not performed)"}
                </li>
              ))}
            </ul>
          </dd>
          {!editing ? (
            <>
              <dt className="text-muted">Cost</dt>
              <dd>
                {expense
                  ? `${formatEuroCents(expense.amountCents)} · ${
                      expense.category === "repairs" ? "Repairs" : "Maintenance"
                    }`
                  : "No expense recorded"}
              </dd>
            </>
          ) : null}
        </dl>
        <div data-testid="reset-summary" className="rounded-xl border border-border p-3 text-sm">
          {resetNames.length > 0 ? (
            <>
              <p className="font-medium">These schedules will be reset:</p>
              <ul className="mt-1 list-disc pl-5">
                {resetNames.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>No schedule will be reset. Only performed work linked to a schedule resets it.</p>
          )}
        </div>
        <MutationStatus id={statusId} state={state} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={save} disabled={pending} aria-busy={pending}>
            {pending ? "Saving…" : editing ? "Save changes" : "Save maintenance"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => setStep("edit")}
          >
            Back to edit
          </Button>
        </div>
      </section>
    );
  }

  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby={statusId}
      onSubmit={(event) => {
        event.preventDefault();
        const body = editing
          ? serviceEventBody(draft)
          : eventCreateBody(draft, cost, idempotencyKey);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        setState({ kind: "idle" });
        setStep("review");
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          Date
          <input
            className={fieldClassName}
            type="date"
            name="occurredOn"
            max={context.today}
            required
            value={draft.occurredOn}
            onChange={(event) => setDraft({ ...draft, occurredOn: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Odometer (km)
          <input
            className={fieldClassName}
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            name="odometerKm"
            aria-describedby="odometer-hint"
            value={draft.odometerKm}
            onChange={(event) => setDraft({ ...draft, odometerKm: event.target.value })}
          />
          <span id="odometer-hint" className="mt-1 block text-xs font-normal text-muted">
            {context.odometer
              ? `Prefilled from the latest reading: ${formatKm(context.odometer.km)} · ${odometerProvenanceLabel(
                  context.odometer.provenance
                )} · ${formatAbsoluteTime(context.odometer.measuredAt)}. Stored on this event only.`
              : "No odometer reading is recorded. Leave empty if unknown."}
          </span>
        </label>
        <label className="block text-sm font-medium">
          Workshop or performer
          <input
            className={fieldClassName}
            name="performer"
            maxLength={120}
            value={draft.performer}
            onChange={(event) => setDraft({ ...draft, performer: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium sm:col-span-2">
          Notes
          <textarea
            className={`${fieldClassName} min-h-20`}
            name="notes"
            maxLength={2000}
            value={draft.notes}
            onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
          />
        </label>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Work items</legend>
        {draft.workItems.map((item, index) => (
          <div
            key={item.key}
            data-testid="work-item"
            className="grid gap-3 rounded-xl border border-border p-3 sm:grid-cols-[1fr_1fr_auto]"
          >
            <label className="block text-sm font-medium">
              Schedule
              <select
                className={fieldClassName}
                aria-label={`Work item ${index + 1} schedule`}
                value={item.scheduleId}
                onChange={(event) => {
                  const scheduleId = event.target.value;
                  const name = context.schedules.find(
                    (schedule) => schedule.id === scheduleId
                  )?.name;
                  updateItem(item.key, {
                    scheduleId,
                    ...(item.description.trim() === "" && name ? { description: name } : {})
                  });
                }}
              >
                <option value="">Not linked (free text)</option>
                {scheduleOptions.map((schedule) => (
                  <option key={schedule.id} value={schedule.id}>
                    {schedule.name}
                    {schedule.active ? "" : " (inactive)"}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium">
              Description
              <input
                className={fieldClassName}
                aria-label={`Work item ${index + 1} description`}
                maxLength={300}
                value={item.description}
                onChange={(event) => updateItem(item.key, { description: event.target.value })}
              />
            </label>
            <div className="flex items-end gap-2">
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={item.performed}
                  aria-label={`Work item ${index + 1} performed`}
                  onChange={(event) => updateItem(item.key, { performed: event.target.checked })}
                />
                Performed
              </label>
              {draft.workItems.length > 1 ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove work item ${index + 1}`}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      workItems: draft.workItems.filter((candidate) => candidate.key !== item.key)
                    })
                  }
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          </div>
        ))}
        {draft.workItems.length < 50 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDraft({ ...draft, workItems: [...draft.workItems, emptyWorkItem()] })}
          >
            <Plus className="size-4" aria-hidden="true" />
            Add work item
          </Button>
        ) : null}
      </fieldset>

      {!editing ? (
        <fieldset className="space-y-3 rounded-xl border border-border p-3">
          <legend className="px-1 text-sm font-semibold">Cost</legend>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={cost.record}
              onChange={(event) => setCost({ ...cost, record: event.target.checked })}
            />
            Record the payment for this visit as one expense
          </label>
          {cost.record ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-sm font-medium">
                Category
                <select
                  className={fieldClassName}
                  value={cost.category}
                  onChange={(event) =>
                    setCost({
                      ...cost,
                      category: event.target.value === "repairs" ? "repairs" : "maintenance"
                    })
                  }
                >
                  <option value="maintenance">Maintenance</option>
                  <option value="repairs">Repairs</option>
                </select>
              </label>
              <label className="block text-sm font-medium">
                Amount (EUR)
                <input
                  className={fieldClassName}
                  inputMode="decimal"
                  name="amount"
                  placeholder="Leave empty if unknown"
                  value={cost.amount}
                  onChange={(event) => setCost({ ...cost, amount: event.target.value })}
                />
              </label>
              <label className="block text-sm font-medium">
                Vendor or description
                <input
                  className={fieldClassName}
                  maxLength={200}
                  value={cost.description}
                  onChange={(event) => setCost({ ...cost, description: event.target.value })}
                />
              </label>
            </div>
          ) : null}
        </fieldset>
      ) : (
        <p className="text-xs text-muted">
          Costs linked to this event are edited separately in History.
        </p>
      )}

      <MutationStatus id={statusId} state={state} />
      <Button type="submit">Review</Button>
    </form>
  );
}

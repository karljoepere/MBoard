"use client";

import { COVERAGES, coverageLabel, localCalendarDate, type Coverage } from "@mboard/domain";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  MutationStatus,
  failedState,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { DetailCheckbox, MoreDetails } from "@/components/maintenance/more-details";
import { OdometerJumpQuestion } from "@/components/odometer-form";
import { Button } from "@/components/ui/button";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import {
  eventCreateBody,
  eventDetailsSet,
  newIdempotencyKey,
  odometerForDate,
  scheduleResets,
  sendJson,
  serviceEventBody,
  vehicleApiPath,
  type ErrorDetailJson,
  type EventCostDraft,
  type OdometerJumpJson,
  type ScheduleOption,
  type ServiceEventDraft,
  type WorkItemDraft
} from "@/lib/client/maintenance-forms";
import {
  formatCalendarDate,
  formatDateRange,
  formatEuroCentsWithPrecision,
  formatKm,
  formatKmWithPrecision
} from "@/lib/maintenance-presentation";
import { formatAbsoluteTime } from "@/lib/time-format";

export type ScheduleChoice = ScheduleOption & { active: boolean };
export type OdometerHint = { km: number; measuredAt: string; provenance: "manual" | "bmw" } | null;

export type LogMaintenanceContext = {
  vehicleId: string;
  today: string;
  schedules: ScheduleChoice[];
  odometer: OdometerHint;
};

type Mode =
  | { kind: "create" }
  | {
      kind: "edit";
      eventId: string;
      initial: ServiceEventDraft;
      /** Expenses linked to the event; while any exist it cannot become a previous owner's. */
      linkedExpenseCount: number;
      /** Linked expenses with the event's own date; they can move with it (M12h). */
      expensesOnSameDate: number;
    };

const COVERAGE_OPTIONS: Record<Coverage, string> = {
  none: "Paid normally",
  warranty: "Covered by warranty",
  insurance: "Covered by insurance"
};

/** Short collapsed summary of the "More details" values that are set. */
function detailsSummary(draft: ServiceEventDraft): string | null {
  const parts = [
    draft.previousOwner ? "Previous owner" : null,
    draft.dateApproximate ? "Approximate date" : null,
    draft.odometerApproximate ? "Approximate odometer" : null,
    coverageLabel(draft.coverage)
  ].filter((part): part is string => part !== null);
  return parts.length ? parts.join(", ") : null;
}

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
          previousOwner: false,
          occurredOn: context.today,
          dateApproximate: false,
          occurredOnLatest: "",
          odometerKm: context.odometer ? String(context.odometer.km) : "",
          odometerApproximate: false,
          performer: "",
          notes: "",
          coverage: "none",
          workItems: [emptyWorkItem()]
        }
  );
  const [cost, setCost] = useState<EventCostDraft>({
    record: false,
    category: "maintenance",
    amount: "",
    amountApproximate: false,
    description: ""
  });
  const [detailsInitiallyOpen] = useState(() => eventDetailsSet(draft));
  const previousOwnerLocked = mode.kind === "edit" && mode.linkedExpenseCount > 0;
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [jump, setJump] = useState<OdometerJumpJson | null>(null);
  const [odometerCleared, setOdometerCleared] = useState(false);
  const [moveExpenseDates, setMoveExpenseDates] = useState(true);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  const linkedIds = new Set(draft.workItems.map((item) => item.scheduleId).filter(Boolean));
  const scheduleOptions = context.schedules.filter(
    (schedule) => schedule.active || linkedIds.has(schedule.id)
  );
  const dateChanged =
    mode.kind === "edit" &&
    (draft.occurredOn !== mode.initial.occurredOn ||
      draft.dateApproximate !== mode.initial.dateApproximate ||
      (draft.dateApproximate && draft.occurredOnLatest !== mode.initial.occurredOnLatest));
  const movableExpenses = mode.kind === "edit" && dateChanged ? mode.expensesOnSameDate : 0;
  const statusId = editing ? "edit-maintenance-status" : "log-maintenance-status";

  function updateItem(key: string, change: Partial<WorkItemDraft>) {
    setDraft((current) => ({
      ...current,
      workItems: current.workItems.map((item) => (item.key === key ? { ...item, ...change } : item))
    }));
  }

  /** The prefilled kilometres follow the chosen day only when they can belong to it. */
  function changeDate(occurredOn: string) {
    if (editing) {
      setDraft({ ...draft, occurredOn });
      return;
    }
    const latest = context.odometer;
    const next = odometerForDate(
      { km: draft.odometerKm, cleared: odometerCleared },
      latest ? { km: latest.km, day: localCalendarDate(new Date(latest.measuredAt)) } : null,
      context.today,
      occurredOn
    );
    setOdometerCleared(next.cleared);
    setDraft({ ...draft, occurredOn, odometerKm: next.km });
  }

  async function save(confirmJump: boolean) {
    setState({ kind: "pending" });
    const invalid = (message: string) => ({
      ok: false as const,
      message,
      detail: {} as ErrorDetailJson
    });
    const result =
      mode.kind === "edit"
        ? await (async () => {
            const body = serviceEventBody(draft);
            if (!body.ok) return invalid(body.message);
            return sendJson(
              vehicleApiPath(context.vehicleId, "service-events", mode.eventId),
              "PATCH",
              {
                ...body.value,
                updatedAt: draft.updatedAt,
                confirmJump,
                moveExpenseDates: movableExpenses > 0 && moveExpenseDates
              }
            );
          })()
        : await (async () => {
            const body = eventCreateBody(draft, cost, idempotencyKey);
            if (!body.ok) return invalid(body.message);
            return sendJson<{ id: string }>(
              vehicleApiPath(context.vehicleId, "service-events"),
              "POST",
              { ...body.value, confirmJump }
            );
          })();
    if (!result.ok) {
      const question = result.detail.jump;
      if (question) {
        setJump(question);
        setState({ kind: "idle" });
        return;
      }
      setJump(null);
      setState(failedState(result));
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
    const { reset, doneLater } = scheduleResets(
      body.value,
      context.schedules,
      mode.kind === "edit" ? mode.eventId : null
    );
    return (
      <section aria-labelledby="maintenance-review-heading" className="mt-5 space-y-4">
        <h3 id="maintenance-review-heading" className="font-semibold">
          Review before saving
        </h3>
        <dl className="grid grid-cols-[minmax(0,1fr)] gap-2 break-words text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-muted">Date</dt>
          <dd>{formatDateRange(body.value.occurredOn, body.value.occurredOnLatest)}</dd>
          <dt className="text-muted">Odometer</dt>
          <dd>
            {body.value.odometerKm === null
              ? "Not recorded"
              : `${formatKmWithPrecision(
                  body.value.odometerKm,
                  body.value.odometerPrecision
                )} (stored on this event only)`}
          </dd>
          {body.value.ownershipScope === "previous_owner" ? (
            <>
              <dt className="text-muted">Done by</dt>
              <dd>A previous owner (history only, no costs)</dd>
            </>
          ) : null}
          {body.value.coverage !== "none" ? (
            <>
              <dt className="text-muted">Coverage</dt>
              <dd>{coverageLabel(body.value.coverage)}</dd>
            </>
          ) : null}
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
          {!editing && body.value.ownershipScope === "owner" ? (
            <>
              <dt className="text-muted">Cost</dt>
              <dd>
                {expense
                  ? `${formatEuroCentsWithPrecision(expense.amountCents, expense.amountPrecision)} · ${
                      expense.category === "repairs" ? "Repairs" : "Maintenance"
                    }`
                  : "No expense recorded"}
              </dd>
            </>
          ) : null}
        </dl>
        <div data-testid="reset-summary" className="rounded-xl border border-border p-3 text-sm">
          {reset.length > 0 ? (
            <>
              <p className="font-medium">These schedules will be reset:</p>
              <ul className="mt-1 list-disc pl-5">
                {reset.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>No schedule will be reset. Only performed work linked to a schedule resets it.</p>
          )}
          {doneLater.map(({ name, on }) => (
            <p key={name} className="mt-2 text-muted">
              {name} was also done later, on {formatCalendarDate(on)}, and keeps counting from
              there.
            </p>
          ))}
        </div>
        {movableExpenses > 0 && moveExpenseDates ? (
          <p className="text-sm">
            {movableExpenses === 1
              ? "Its linked expense moves to the new date too."
              : `Its ${movableExpenses} linked expenses move to the new date too.`}
          </p>
        ) : null}
        {jump ? (
          <OdometerJumpQuestion
            jump={jump}
            pending={pending}
            onConfirm={() => void save(true)}
            onBack={() => {
              setJump(null);
              setStep("edit");
            }}
          />
        ) : (
          <>
            <MutationStatus id={statusId} state={state} />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void save(false)}
                disabled={pending}
                aria-busy={pending}
              >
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
          </>
        )}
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
          {draft.dateApproximate ? "Earliest possible date" : "Date"}
          <input
            className={fieldClassName}
            type="date"
            name="occurredOn"
            max={context.today}
            required
            value={draft.occurredOn}
            onChange={(event) => changeDate(event.target.value)}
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
            onChange={(event) => {
              setOdometerCleared(false);
              setDraft({ ...draft, odometerKm: event.target.value });
            }}
          />
          <span id="odometer-hint" className="mt-1 block text-xs font-normal text-muted">
            {odometerCleared
              ? "Enter the kilometres of that day, or leave it empty if unknown."
              : context.odometer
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

      {movableExpenses > 0 ? (
        <DetailCheckbox
          label={
            movableExpenses === 1
              ? "Move its linked expense to this date too"
              : `Move its ${movableExpenses} linked expenses to this date too`
          }
          hint="They have the event's old date. Clear this if the payment was really made then."
          checked={moveExpenseDates}
          onChange={setMoveExpenseDates}
        />
      ) : null}

      <MoreDetails initiallyOpen={detailsInitiallyOpen} summary={detailsSummary(draft)}>
        <DetailCheckbox
          label="Approximate date"
          hint="The exact day is unknown: the date above is the earliest possible day."
          checked={draft.dateApproximate}
          onChange={(checked) => setDraft({ ...draft, dateApproximate: checked })}
        />
        {draft.dateApproximate ? (
          <label className="block text-sm font-medium">
            Latest possible date
            <input
              className={fieldClassName}
              type="date"
              name="occurredOnLatest"
              min={draft.occurredOn || undefined}
              max={context.today}
              required
              value={draft.occurredOnLatest}
              onChange={(event) => setDraft({ ...draft, occurredOnLatest: event.target.value })}
            />
          </label>
        ) : null}
        <DetailCheckbox
          label="Approximate odometer"
          hint="The odometer value is an estimate; it is shown with ≈."
          checked={draft.odometerApproximate}
          onChange={(checked) => setDraft({ ...draft, odometerApproximate: checked })}
        />
        <label className="block text-sm font-medium">
          Coverage
          <select
            className={fieldClassName}
            name="coverage"
            value={draft.coverage}
            onChange={(event) => {
              const coverage = COVERAGES.find((value) => value === event.target.value) ?? "none";
              setDraft({ ...draft, coverage });
            }}
          >
            {COVERAGES.map((value) => (
              <option key={value} value={value}>
                {COVERAGE_OPTIONS[value]}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs font-normal text-muted">
            Covered work records no €0 expense; add a real out-of-pocket cost (such as a deductible)
            as an expense.
          </span>
        </label>
        <DetailCheckbox
          label="Done by a previous owner"
          hint={
            previousOwnerLocked && !draft.previousOwner
              ? "This event has linked expenses. Delete them first: a previous owner's work carries no costs."
              : "Work from before your ownership. It is kept out of your timeline and costs and carries no costs."
          }
          checked={draft.previousOwner}
          disabled={previousOwnerLocked && !draft.previousOwner}
          onChange={(checked) => setDraft({ ...draft, previousOwner: checked })}
        />
      </MoreDetails>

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

      {!editing && draft.previousOwner ? (
        <p data-testid="previous-owner-cost-note" className="text-xs text-muted">
          Work done by a previous owner carries no costs, so no expense is recorded for it.
        </p>
      ) : !editing ? (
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
              <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-3">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={cost.amountApproximate}
                  onChange={(event) =>
                    setCost({ ...cost, amountApproximate: event.target.checked })
                  }
                />
                Approximate amount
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

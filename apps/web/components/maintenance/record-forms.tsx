"use client";

import {
  MAINTENANCE_CATALOGUE,
  expenseCategoryChoices,
  type ActionItemKind,
  type ActionItemPriority,
  type ActionItemStatus,
  type ExpenseCategory,
  type MaintenanceCatalogueKey
} from "@mboard/domain";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  MutationStatus,
  failedState,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { DetailCheckbox, MoreDetails } from "@/components/maintenance/more-details";
import { Button } from "@/components/ui/button";
import {
  actionItemBody,
  expenseBody,
  expenseDetailsSet,
  newIdempotencyKey,
  scheduleCreateBody,
  scheduleFieldsBody,
  sendJson,
  vehicleApiPath,
  type ActionItemDraft,
  type ExpenseDraft,
  type ScheduleDraft,
  type ScheduleTypeDraft
} from "@/lib/client/maintenance-forms";

export type EventChoice = { id: string; label: string };

/** M6: a tire set an expense can belong to (non-archived first, then archived). */
export type TireSetOption = { id: string; name: string; archived: boolean };

/** M9: a modification an expense can belong to (installed first, then removed). */
export type ModificationOption = { id: string; name: string; status: "installed" | "removed" };

// ---------------------------------------------------------------------------------------------
// Expense

export function ExpenseForm({
  vehicleId,
  today,
  events,
  tireSets = [],
  modifications = [],
  initial,
  onSaved
}: {
  vehicleId: string;
  today: string;
  events: EventChoice[];
  /** The vehicle's tire sets for the optional "Tire set" choice (M6). */
  tireSets?: TireSetOption[];
  /** The vehicle's modifications for the optional "Modification" choice (M9). */
  modifications?: ModificationOption[];
  /** Edit an existing expense, or preset a linked event for a new one. */
  initial?: { id?: string; draft: ExpenseDraft };
  onSaved: (message: string) => void;
}) {
  const expenseId = initial?.id;
  const [draft, setDraft] = useState<ExpenseDraft>(
    initial?.draft ?? {
      occurredOn: today,
      dateApproximate: false,
      occurredOnLatest: "",
      category: "maintenance",
      amount: "",
      amountApproximate: false,
      description: "",
      eventId: "",
      tireSetId: "",
      modificationId: ""
    }
  );
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [detailsInitiallyOpen] = useState(() => expenseDetailsSet(draft));
  // M7 follow-up: "Fuel" is offered only when editing an expense that already is a fuel expense.
  const [categoryChoices] = useState(() =>
    expenseCategoryChoices(expenseId ? (initial?.draft.category ?? null) : null)
  );
  const pending = state.kind === "pending";
  const summary =
    [
      draft.dateApproximate ? "Approximate date" : null,
      draft.amountApproximate ? "Approximate amount" : null,
      draft.tireSetId !== "" ? "Tire set" : null,
      draft.modificationId !== "" && draft.category !== "fuel" ? "Modification" : null
    ]
      .filter(Boolean)
      .join(", ") || null;
  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby="expense-status"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const body = expenseBody(draft);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        setState({ kind: "pending" });
        const result = expenseId
          ? await sendJson(vehicleApiPath(vehicleId, "expenses", expenseId), "PATCH", {
              ...body.value,
              updatedAt: draft.updatedAt
            })
          : await sendJson(vehicleApiPath(vehicleId, "expenses"), "POST", {
              ...body.value,
              idempotencyKey
            });
        if (!result.ok) {
          setState(failedState(result));
          return;
        }
        setState({ kind: "idle" });
        onSaved(
          expenseId
            ? "Expense updated."
            : result.duplicate
              ? "This expense was already recorded."
              : "Expense recorded."
        );
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          {draft.dateApproximate ? "Earliest possible payment date" : "Payment date"}
          <input
            className={fieldClassName}
            type="date"
            required
            max={today}
            value={draft.occurredOn}
            onChange={(event) => setDraft({ ...draft, occurredOn: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Category
          <select
            className={fieldClassName}
            value={draft.category}
            onChange={(event) => {
              const category = event.target.value as ExpenseCategory;
              // Fuel never belongs to a modification.
              setDraft({
                ...draft,
                category,
                modificationId: category === "fuel" ? "" : draft.modificationId
              });
            }}
          >
            {categoryChoices.map((category) => (
              <option key={category.key} value={category.key}>
                {category.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Amount (EUR)
          <input
            className={fieldClassName}
            inputMode="decimal"
            name="amount"
            placeholder="Leave empty if unknown"
            aria-describedby="expense-amount-hint"
            value={draft.amount}
            onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
          />
          <span id="expense-amount-hint" className="mt-1 block text-xs font-normal text-muted">
            An empty amount is stored as unknown, never as zero. One expense per payment.
          </span>
        </label>
        <label className="block text-sm font-medium">
          Vendor or description
          <input
            className={fieldClassName}
            maxLength={200}
            value={draft.description}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium sm:col-span-2">
          Linked service event
          <select
            className={fieldClassName}
            value={draft.eventId}
            onChange={(event) => setDraft({ ...draft, eventId: event.target.value })}
          >
            <option value="">Standalone expense</option>
            {events.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <MoreDetails initiallyOpen={detailsInitiallyOpen} summary={summary}>
        <DetailCheckbox
          label="Approximate date"
          hint="The exact payment day is unknown: the date above is the earliest possible day."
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
              max={today}
              required
              value={draft.occurredOnLatest}
              onChange={(event) => setDraft({ ...draft, occurredOnLatest: event.target.value })}
            />
          </label>
        ) : null}
        <DetailCheckbox
          label="Approximate amount"
          hint="The amount is an estimate of what was paid; it is shown with ≈ and still counted."
          checked={draft.amountApproximate}
          onChange={(checked) => setDraft({ ...draft, amountApproximate: checked })}
        />
        <label className="block text-sm font-medium">
          Tire set
          <select
            className={fieldClassName}
            name="tireSetId"
            value={draft.tireSetId}
            aria-describedby="expense-tire-set-hint"
            onChange={(event) =>
              setDraft({
                ...draft,
                tireSetId: event.target.value,
                // One link only: choosing a tire set clears the modification.
                modificationId: event.target.value === "" ? draft.modificationId : ""
              })
            }
          >
            <option value="">No tire set</option>
            {tireSets
              .filter((set) => !set.archived)
              .map((set) => (
                <option key={set.id} value={set.id}>
                  {set.name}
                </option>
              ))}
            {tireSets.some((set) => set.archived) ? (
              <optgroup label="Archived">
                {tireSets
                  .filter((set) => set.archived)
                  .map((set) => (
                    <option key={set.id} value={set.id}>
                      {set.name}
                    </option>
                  ))}
              </optgroup>
            ) : null}
          </select>
          <span id="expense-tire-set-hint" className="mt-1 block text-xs font-normal text-muted">
            For example new tires or a fitting: the tire set then lists this expense.
          </span>
        </label>
        {draft.category !== "fuel" ? (
          <div>
            <label className="block text-sm font-medium">
              Modification
              <select
                className={fieldClassName}
                name="modificationId"
                value={draft.modificationId}
                aria-describedby="expense-modification-hint"
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    modificationId: event.target.value,
                    // One link only: choosing a modification clears the tire set.
                    tireSetId: event.target.value === "" ? draft.tireSetId : ""
                  })
                }
              >
                <option value="">No modification</option>
                {modifications
                  .filter((modification) => modification.status === "installed")
                  .map((modification) => (
                    <option key={modification.id} value={modification.id}>
                      {modification.name}
                    </option>
                  ))}
                {modifications.some((modification) => modification.status === "removed") ? (
                  <optgroup label="Removed">
                    {modifications
                      .filter((modification) => modification.status === "removed")
                      .map((modification) => (
                        <option key={modification.id} value={modification.id}>
                          {modification.name}
                        </option>
                      ))}
                  </optgroup>
                ) : null}
              </select>
            </label>
            {/* Outside the label, so the select's accessible name stays "Modification". */}
            <p id="expense-modification-hint" className="mt-1 text-xs text-muted">
              An expense can belong to a tire set or a modification, not both.
            </p>
          </div>
        ) : null}
      </MoreDetails>
      <MutationStatus id="expense-status" state={state} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : expenseId ? "Save expense" : "Add expense"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Action item

const KIND_OPTIONS: Array<{ value: ActionItemKind; label: string }> = [
  { value: "issue", label: "Issue" },
  { value: "task", label: "Task" }
];
const STATUS_OPTIONS: Array<{ value: ActionItemStatus; label: string }> = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "completed", label: "Completed" }
];
const PRIORITY_OPTIONS: Array<{ value: ActionItemPriority; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" }
];

export function ActionItemForm({
  vehicleId,
  events,
  initial,
  onSaved
}: {
  vehicleId: string;
  events: EventChoice[];
  initial?: { id: string; draft: ActionItemDraft };
  onSaved: (message: string) => void;
}) {
  const itemId = initial?.id;
  const [draft, setDraft] = useState<ActionItemDraft>(
    initial?.draft ?? {
      kind: "task",
      title: "",
      status: "open",
      priority: "medium",
      deadlineOn: "",
      estimatedCost: "",
      notes: "",
      resolvedByEventId: ""
    }
  );
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby="action-item-status"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const body = actionItemBody(draft);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        setState({ kind: "pending" });
        const result = itemId
          ? await sendJson(vehicleApiPath(vehicleId, "action-items", itemId), "PATCH", {
              ...body.value,
              updatedAt: draft.updatedAt
            })
          : await sendJson(vehicleApiPath(vehicleId, "action-items"), "POST", {
              ...body.value,
              idempotencyKey
            });
        if (!result.ok) {
          setState(failedState(result));
          return;
        }
        setState({ kind: "idle" });
        onSaved(itemId ? "Action item updated." : "Action item added.");
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium sm:col-span-2">
          Title
          <input
            className={fieldClassName}
            required
            maxLength={160}
            value={draft.title}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Type
          <select
            className={fieldClassName}
            value={draft.kind}
            onChange={(event) => setDraft({ ...draft, kind: event.target.value as ActionItemKind })}
          >
            {KIND_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Priority
          <select
            className={fieldClassName}
            value={draft.priority}
            onChange={(event) =>
              setDraft({ ...draft, priority: event.target.value as ActionItemPriority })
            }
          >
            {PRIORITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Status
          <select
            className={fieldClassName}
            value={draft.status}
            onChange={(event) => {
              const status = event.target.value as ActionItemStatus;
              setDraft({
                ...draft,
                status,
                resolvedByEventId: status === "completed" ? draft.resolvedByEventId : ""
              });
            }}
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Deadline
          <input
            className={fieldClassName}
            type="date"
            value={draft.deadlineOn}
            onChange={(event) => setDraft({ ...draft, deadlineOn: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Estimated cost (EUR)
          <input
            className={fieldClassName}
            inputMode="decimal"
            aria-describedby="estimate-hint"
            value={draft.estimatedCost}
            onChange={(event) => setDraft({ ...draft, estimatedCost: event.target.value })}
          />
          <span id="estimate-hint" className="mt-1 block text-xs font-normal text-muted">
            An estimate for planning only; it is never counted as an expense.
          </span>
        </label>
        {draft.status === "completed" ? (
          <label className="block text-sm font-medium">
            Resolved by service event
            <select
              className={fieldClassName}
              value={draft.resolvedByEventId}
              onChange={(event) => setDraft({ ...draft, resolvedByEventId: event.target.value })}
            >
              <option value="">No linked event</option>
              {events.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block text-sm font-medium sm:col-span-2">
          Notes
          <textarea
            className={`${fieldClassName} min-h-20`}
            maxLength={2000}
            value={draft.notes}
            onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
          />
        </label>
      </div>
      <MutationStatus id="action-item-status" state={state} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : itemId ? "Save action item" : "Add action item"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Schedule

export function ScheduleForm({
  vehicleId,
  today,
  customTypes,
  existing,
  onSaved
}: {
  vehicleId: string;
  today: string;
  customTypes: Array<{ id: string; name: string }>;
  existing?: { id: string; name: string; active: boolean; draft: ScheduleDraft };
  onSaved: (message: string) => void;
}) {
  const [draft, setDraft] = useState<ScheduleDraft>(
    existing?.draft ?? {
      intervalKm: "",
      intervalMonths: "",
      notes: "",
      baselineOn: "",
      baselineKm: ""
    }
  );
  const [typeChoice, setTypeChoice] = useState<string>("catalogue:engine_oil_filter");
  const [customName, setCustomName] = useState("");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";

  function selectedType(): ScheduleTypeDraft {
    if (typeChoice === "new") return { kind: "new_custom", name: customName };
    const [kind, value] = typeChoice.split(":");
    return kind === "custom"
      ? { kind: "custom", customTypeId: value ?? "" }
      : { kind: "catalogue", key: (value ?? "other") as MaintenanceCatalogueKey };
  }

  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby="schedule-status"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        if (existing) {
          const fields = scheduleFieldsBody(draft);
          if (!fields.ok) {
            setState({ kind: "error", message: fields.message });
            return;
          }
          setState({ kind: "pending" });
          const result = await sendJson(
            vehicleApiPath(vehicleId, "maintenance-schedules", existing.id),
            "PATCH",
            { ...fields.value, active: existing.active, updatedAt: draft.updatedAt }
          );
          if (!result.ok) {
            setState(failedState(result));
            return;
          }
          setState({ kind: "idle" });
          onSaved("Schedule updated.");
          return;
        }
        const body = scheduleCreateBody(selectedType(), draft);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        setState({ kind: "pending" });
        const result = await sendJson(
          vehicleApiPath(vehicleId, "maintenance-schedules"),
          "POST",
          body.value
        );
        if (!result.ok) {
          setState(failedState(result));
          return;
        }
        setState({ kind: "idle" });
        onSaved("Schedule created.");
      }}
    >
      {existing ? (
        <p className="text-sm">
          <span className="text-muted">Type:</span> {existing.name}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">
            Maintenance type
            <select
              className={fieldClassName}
              value={typeChoice}
              onChange={(event) => setTypeChoice(event.target.value)}
            >
              <optgroup label="Built-in">
                {MAINTENANCE_CATALOGUE.map((entry) => (
                  <option key={entry.key} value={`catalogue:${entry.key}`}>
                    {entry.label}
                  </option>
                ))}
              </optgroup>
              {customTypes.length > 0 ? (
                <optgroup label="Your custom types">
                  {customTypes.map((type) => (
                    <option key={type.id} value={`custom:${type.id}`}>
                      {type.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              <option value="new">New custom type…</option>
            </select>
          </label>
          {typeChoice === "new" ? (
            <label className="block text-sm font-medium">
              Custom type name
              <input
                className={fieldClassName}
                maxLength={80}
                required
                value={customName}
                onChange={(event) => setCustomName(event.target.value)}
              />
            </label>
          ) : null}
        </div>
      )}
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold">Interval (whichever comes first)</legend>
        <label className="block text-sm font-medium">
          Every (km)
          <input
            className={fieldClassName}
            type="number"
            inputMode="numeric"
            min="1"
            step="1"
            value={draft.intervalKm}
            onChange={(event) => setDraft({ ...draft, intervalKm: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Every (months)
          <input
            className={fieldClassName}
            type="number"
            inputMode="numeric"
            min="1"
            max="600"
            step="1"
            value={draft.intervalMonths}
            onChange={(event) => setDraft({ ...draft, intervalMonths: event.target.value })}
          />
        </label>
      </fieldset>
      <fieldset className="grid gap-4 rounded-xl border border-border p-3 sm:grid-cols-2">
        <legend className="px-1 text-sm font-semibold">Baseline (optional)</legend>
        <p className="text-xs text-muted sm:col-span-2">
          When this was last done, if it is not recorded as a service event. A user-entered baseline
          is not a service event; a later logged event replaces it.
        </p>
        <label className="block text-sm font-medium">
          Last done on
          <input
            className={fieldClassName}
            type="date"
            max={today}
            value={draft.baselineOn}
            onChange={(event) => setDraft({ ...draft, baselineOn: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Last done at (km)
          <input
            className={fieldClassName}
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            value={draft.baselineKm}
            onChange={(event) => setDraft({ ...draft, baselineKm: event.target.value })}
          />
        </label>
        {existing && (draft.baselineOn !== "" || draft.baselineKm !== "") ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="justify-self-start"
            onClick={() => setDraft({ ...draft, baselineOn: "", baselineKm: "" })}
          >
            Clear baseline
          </Button>
        ) : null}
      </fieldset>
      <label className="block text-sm font-medium">
        Notes
        <textarea
          className={`${fieldClassName} min-h-16`}
          maxLength={2000}
          value={draft.notes}
          onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
        />
      </label>
      <MutationStatus id="schedule-status" state={state} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : existing ? "Save schedule" : "Create schedule"}
      </Button>
    </form>
  );
}

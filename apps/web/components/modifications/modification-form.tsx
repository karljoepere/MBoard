"use client";

import {
  CUSTOM_FIELDS_MAX,
  CUSTOM_FIELD_LABEL_MAX_LENGTH,
  CUSTOM_FIELD_VALUE_MAX_LENGTH,
  MODIFICATION_BRAND_MAX_LENGTH,
  MODIFICATION_CATEGORIES,
  MODIFICATION_NAME_MAX_LENGTH,
  MODIFICATION_NOTES_MAX_LENGTH,
  MODIFICATION_PART_NUMBER_MAX_LENGTH,
  MODIFICATION_URL_MAX_LENGTH,
  type ModificationCategory,
  type ModificationFields,
  type ModificationStatus
} from "@mboard/domain";
import { Plus, X } from "lucide-react";
import { useId, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  MutationStatus,
  failedState,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { OdometerField } from "@/components/tires/odometer-field";
import { Button } from "@/components/ui/button";
import { newIdempotencyKey, sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import {
  emptyModificationDraft,
  emptyPointDraft,
  markRemovedBody,
  modificationBody,
  modificationDraft,
  newCustomFieldKey,
  pointLookupDate,
  type CustomFieldDraft,
  type ModificationDraft,
  type OriginalPartChoice,
  type PointDraft
} from "@/lib/client/modification-forms";

const hintClassName = "mt-1 block text-xs font-normal text-muted";

/** An optional date (exact day, or month only) and an optional odometer with the nearest reading. */
function PointFields({
  legend,
  vehicleId,
  today,
  value,
  onChange,
  testId
}: {
  legend: string;
  vehicleId: string;
  today: string;
  value: PointDraft;
  onChange: (value: PointDraft) => void;
  testId: string;
}) {
  const hintId = useId();
  return (
    <fieldset className="space-y-2 rounded-xl border border-border p-3" data-testid={testId}>
      <legend className="px-1 text-sm font-semibold">{legend}</legend>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <label className="block text-sm font-medium">
          {value.monthOnly ? "Month" : "Date"}
          <input
            className={`${fieldClassName} w-48`}
            type={value.monthOnly ? "month" : "date"}
            max={value.monthOnly ? today.slice(0, 7) : today}
            aria-describedby={hintId}
            value={value.date}
            onChange={(event) => onChange({ ...value, date: event.target.value })}
          />
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={value.monthOnly}
            onChange={(event) =>
              onChange({
                ...value,
                monthOnly: event.target.checked,
                date: event.target.checked
                  ? value.date.slice(0, 7)
                  : value.date.length === 7
                    ? `${value.date}-01`
                    : value.date
              })
            }
          />
          Only the month is known
        </label>
      </div>
      <span id={hintId} className={hintClassName}>
        Optional. Leave the date empty if it is unknown.
      </span>
      <OdometerField
        vehicleId={vehicleId}
        label="Odometer (km, optional)"
        date={pointLookupDate(value)}
        value={{ km: value.km, kmPrecision: value.kmPrecision }}
        onChange={(odometer) => onChange({ ...value, ...odometer })}
      />
    </fieldset>
  );
}

function CustomFieldsEditor({
  rows,
  onChange
}: {
  rows: CustomFieldDraft[];
  onChange: (rows: CustomFieldDraft[]) => void;
}) {
  const hintId = useId();
  const full = rows.length >= CUSTOM_FIELDS_MAX;
  return (
    <fieldset className="space-y-2 rounded-xl border border-border p-3" data-testid="custom-fields">
      <legend className="px-1 text-sm font-semibold">Custom fields</legend>
      <p id={hintId} className="text-xs text-muted">
        Extra details as label and value pairs, for example a spring rate or a coding change. Up to{" "}
        {CUSTOM_FIELDS_MAX}.
      </p>
      {rows.length > 0 ? (
        <ul className="space-y-3">
          {rows.map((row, index) => (
            <li
              key={row.key}
              className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] sm:items-end"
              data-testid="custom-field-row"
            >
              <label className="block min-w-0 text-sm font-medium">
                Label
                <input
                  className={fieldClassName}
                  maxLength={CUSTOM_FIELD_LABEL_MAX_LENGTH}
                  value={row.label}
                  onChange={(event) =>
                    onChange(
                      rows.map((entry) =>
                        entry.key === row.key ? { ...entry, label: event.target.value } : entry
                      )
                    )
                  }
                />
              </label>
              <label className="block min-w-0 text-sm font-medium">
                Value
                <input
                  className={fieldClassName}
                  maxLength={CUSTOM_FIELD_VALUE_MAX_LENGTH}
                  value={row.value}
                  onChange={(event) =>
                    onChange(
                      rows.map((entry) =>
                        entry.key === row.key ? { ...entry, value: event.target.value } : entry
                      )
                    )
                  }
                />
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="justify-self-start"
                aria-label={`Remove custom field ${index + 1}${row.label.trim() ? `, ${row.label.trim()}` : ""}`}
                onClick={() => onChange(rows.filter((entry) => entry.key !== row.key))}
              >
                <X className="size-4" aria-hidden="true" />
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={full}
        aria-describedby={hintId}
        onClick={() => onChange([...rows, { key: newCustomFieldKey(), label: "", value: "" }])}
      >
        <Plus className="size-4" aria-hidden="true" />
        Add field
      </Button>
    </fieldset>
  );
}

/**
 * Add or edit a modification. The cost is never typed in: it derives from expenses linked from the
 * expense form. Status and the removal fields appear only when editing a removed modification.
 */
export function ModificationForm({
  vehicleId,
  today,
  initial,
  onSaved
}: {
  vehicleId: string;
  today: string;
  initial?: { id: string; fields: ModificationFields; updatedAt: string };
  onSaved: (message: string) => void;
}) {
  const modificationId = initial?.id;
  const [draft, setDraft] = useState<ModificationDraft>(() =>
    initial ? modificationDraft(initial.fields) : emptyModificationDraft()
  );
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [updatedAt] = useState(initial?.updatedAt);
  // Status is editable only for a modification that was removed when the form opened.
  const [editingRemoved] = useState(initial?.fields.status === "removed");
  const pending = state.kind === "pending";
  const update = (patch: Partial<ModificationDraft>) => setDraft({ ...draft, ...patch });
  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby="modification-status"
      data-testid="modification-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const body = modificationBody(draft);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        setState({ kind: "pending" });
        const result = modificationId
          ? await sendJson(vehicleApiPath(vehicleId, "modifications", modificationId), "PATCH", {
              ...body.value,
              updatedAt
            })
          : await sendJson(vehicleApiPath(vehicleId, "modifications"), "POST", {
              ...body.value,
              idempotencyKey
            });
        if (!result.ok) {
          setState(failedState(result));
          return;
        }
        setState({ kind: "idle" });
        onSaved(
          modificationId
            ? "Modification updated."
            : result.duplicate
              ? "This modification was already added."
              : "Modification added."
        );
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium sm:col-span-2">
          Name
          <input
            className={fieldClassName}
            name="name"
            required
            maxLength={MODIFICATION_NAME_MAX_LENGTH}
            aria-describedby="modification-name-hint"
            value={draft.name}
            onChange={(event) => update({ name: event.target.value })}
          />
          <span id="modification-name-hint" className={hintClassName}>
            What was fitted or changed, in your own words.
          </span>
        </label>
        <label className="block text-sm font-medium">
          Category
          <select
            className={fieldClassName}
            name="category"
            required
            value={draft.category}
            onChange={(event) =>
              update({ category: event.target.value as ModificationCategory | "" })
            }
          >
            <option value="" disabled>
              Choose a category
            </option>
            {MODIFICATION_CATEGORIES.map((category) => (
              <option key={category.key} value={category.key}>
                {category.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Brand
          <input
            className={fieldClassName}
            name="brand"
            maxLength={MODIFICATION_BRAND_MAX_LENGTH}
            value={draft.brand}
            onChange={(event) => update({ brand: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Part number
          <input
            className={fieldClassName}
            name="partNumber"
            maxLength={MODIFICATION_PART_NUMBER_MAX_LENGTH}
            value={draft.partNumber}
            onChange={(event) => update({ partNumber: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Link
          <input
            className={fieldClassName}
            name="url"
            inputMode="url"
            autoComplete="url"
            maxLength={MODIFICATION_URL_MAX_LENGTH}
            aria-describedby="modification-url-hint"
            value={draft.url}
            onChange={(event) => update({ url: event.target.value })}
          />
          <span id="modification-url-hint" className={hintClassName}>
            A product or shop page, starting with https://.
          </span>
        </label>
      </div>

      <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="size-4"
          name="fittedBeforeOwnership"
          checked={draft.fittedBeforeOwnership}
          onChange={(event) => update({ fittedBeforeOwnership: event.target.checked })}
        />
        Fitted before I bought it
      </label>
      {draft.fittedBeforeOwnership ? null : (
        <PointFields
          legend="Installed"
          vehicleId={vehicleId}
          today={today}
          value={draft.installed}
          onChange={(installed) => update({ installed })}
          testId="installed-fields"
        />
      )}

      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Original part kept</legend>
        <div className="flex flex-wrap gap-x-5">
          {(
            [
              ["unknown", "Unknown"],
              ["yes", "Yes"],
              ["no", "No"]
            ] as Array<[OriginalPartChoice, string]>
          ).map(([value, label]) => (
            <label key={value} className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="radio"
                className="size-4"
                name="originalPartKept"
                value={value}
                checked={draft.originalPartKept === value}
                onChange={() => update({ originalPartKept: value })}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <CustomFieldsEditor
        rows={draft.customFields}
        onChange={(customFields) => update({ customFields })}
      />

      <label className="block text-sm font-medium">
        Notes
        <textarea
          className={`${fieldClassName} min-h-24`}
          name="notes"
          maxLength={MODIFICATION_NOTES_MAX_LENGTH}
          value={draft.notes}
          onChange={(event) => update({ notes: event.target.value })}
        />
      </label>

      {editingRemoved ? (
        <>
          <label className="block text-sm font-medium">
            Status
            <select
              className={fieldClassName}
              name="status"
              aria-describedby="modification-status-hint"
              value={draft.status}
              onChange={(event) => update({ status: event.target.value as ModificationStatus })}
            >
              <option value="removed">Removed</option>
              <option value="installed">Installed</option>
            </select>
            <span id="modification-status-hint" className={hintClassName}>
              Choosing Installed clears the removal date and odometer.
            </span>
          </label>
          {draft.status === "removed" ? (
            <PointFields
              legend="Removed"
              vehicleId={vehicleId}
              today={today}
              value={draft.removed}
              onChange={(removed) => update({ removed })}
              testId="removed-fields"
            />
          ) : null}
        </>
      ) : null}

      <MutationStatus id="modification-status" state={state} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : modificationId ? "Save modification" : "Add modification"}
      </Button>
    </form>
  );
}

/** "Mark as removed": an optional removal date (exact or month), odometer and note. */
export function MarkRemovedForm({
  vehicleId,
  today,
  modificationId,
  fields: storedFields,
  updatedAt: storedVersion,
  onSaved
}: {
  vehicleId: string;
  today: string;
  modificationId: string;
  fields: ModificationFields;
  updatedAt: string;
  onSaved: (message: string) => void;
}) {
  // The fields and their version belong together, also when the page refreshes underneath.
  const [{ fields, updatedAt }] = useState({ fields: storedFields, updatedAt: storedVersion });
  const [removed, setRemoved] = useState<PointDraft>(emptyPointDraft);
  const [note, setNote] = useState("");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby="mark-removed-status"
      data-testid="mark-removed-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const body = markRemovedBody(fields, { removed, note });
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        setState({ kind: "pending" });
        const result = await sendJson(
          vehicleApiPath(vehicleId, "modifications", modificationId),
          "PATCH",
          { ...body.value, updatedAt }
        );
        if (!result.ok) {
          setState(failedState(result));
          return;
        }
        setState({ kind: "idle" });
        onSaved("Modification marked as removed.");
      }}
    >
      <PointFields
        legend="Removed"
        vehicleId={vehicleId}
        today={today}
        value={removed}
        onChange={setRemoved}
        testId="removed-fields"
      />
      <label className="block text-sm font-medium">
        Note
        <textarea
          className={`${fieldClassName} min-h-20`}
          name="removalNote"
          maxLength={MODIFICATION_NOTES_MAX_LENGTH}
          aria-describedby="removal-note-hint"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <span id="removal-note-hint" className={hintClassName}>
          Optional, for example why it was removed. It is added to the notes.
        </span>
      </label>
      <MutationStatus id="mark-removed-status" state={state} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : "Mark as removed"}
      </Button>
    </form>
  );
}

"use client";

import { TIRE_TYPES, rimDiameterMismatches, type TireType } from "@mboard/domain";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  MutationStatus,
  failedState,
  type MutationState
} from "@/components/maintenance/form-dialog";
import {
  ChronologyReview,
  OdometerField,
  type OdometerValue
} from "@/components/tires/odometer-field";
import { defaultOdometer, RimMismatchWarning } from "@/components/tires/switch-forms";
import { Button } from "@/components/ui/button";
import { newIdempotencyKey, sendJson, type ErrorDetailJson } from "@/lib/client/maintenance-forms";
import {
  boundaryBody,
  boundaryLookupDate,
  emptyTireSetDraft,
  emptyWheelSetDraft,
  swapPointBody,
  tireApiPath,
  tireSetBody,
  wheelSetBody,
  type BoundaryDraft,
  type TireSetDraft,
  type TireSizeDraft,
  type WheelAxleDraft,
  type WheelSetDraft
} from "@/lib/client/tire-forms";
import { formatCalendarDate, formatKmWithPrecision } from "@/lib/maintenance-presentation";
import type { TireContext, WheelChoice } from "@/lib/tire-context";

type Failure = { message: string; code: string; detail: ErrorDetailJson };

const errorState = (failure: Failure | null, state: MutationState): MutationState =>
  failure ? failedState(failure) : state;

// ---------------------------------------------------------------------------------------------
// Wheels

function WheelAxleFields({
  legend,
  hintId,
  value,
  onChange
}: {
  legend: string;
  hintId: string;
  value: WheelAxleDraft;
  onChange: (value: WheelAxleDraft) => void;
}) {
  return (
    <fieldset
      className="grid grid-cols-3 gap-2"
      aria-describedby={hintId}
      data-testid="wheel-axle-fields"
    >
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <label className="block text-xs font-medium">
        Diameter (in)
        <input
          className={fieldClassName}
          inputMode="decimal"
          value={value.diameter}
          onChange={(event) => onChange({ ...value, diameter: event.target.value })}
        />
      </label>
      <label className="block text-xs font-medium">
        Width (in)
        <input
          className={fieldClassName}
          inputMode="decimal"
          value={value.width}
          onChange={(event) => onChange({ ...value, width: event.target.value })}
        />
      </label>
      <label className="block text-xs font-medium">
        Offset ET (mm)
        <input
          className={fieldClassName}
          inputMode="numeric"
          value={value.offset}
          onChange={(event) => onChange({ ...value, offset: event.target.value })}
        />
      </label>
    </fieldset>
  );
}

/** Add or edit a wheel set. `compact` is the inline "+ New wheels" form inside the tire form. */
export function WheelSetForm({
  vehicleId,
  initial,
  compact = false,
  onSaved,
  onCancel
}: {
  vehicleId: string;
  initial?: { id: string; draft: WheelSetDraft };
  compact?: boolean;
  onSaved: (message: string, created?: { id: string; name: string }) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<WheelSetDraft>(initial?.draft ?? emptyWheelSetDraft());
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  const statusId = compact ? "new-wheels-status" : "wheels-status";

  async function save() {
    const body = wheelSetBody(draft);
    if (!body.ok) {
      setState({ kind: "error", message: body.message });
      return;
    }
    setState({ kind: "pending" });
    const result = initial
      ? await sendJson<{ id: string }>(tireApiPath(vehicleId, "wheel-sets", initial.id), "PATCH", {
          ...body.value,
          updatedAt: draft.updatedAt
        })
      : await sendJson<{ id: string }>(tireApiPath(vehicleId, "wheel-sets"), "POST", {
          ...body.value,
          idempotencyKey
        });
    if (!result.ok) {
      setState(failedState(result));
      return;
    }
    setState({ kind: "idle" });
    const name = [body.value.brand, body.value.model].filter(Boolean).join(" ");
    onSaved(initial ? "Wheels updated." : "Wheels added.", { id: result.data.id, name });
  }

  const fields = (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          Brand
          <input
            className={fieldClassName}
            maxLength={60}
            value={draft.brand}
            onChange={(event) => setDraft({ ...draft, brand: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Model
          <input
            className={fieldClassName}
            maxLength={60}
            value={draft.model}
            onChange={(event) => setDraft({ ...draft, model: event.target.value })}
          />
        </label>
      </div>
      <p className="text-xs text-muted">
        Brand or model is required; every size field is optional.
      </p>
      {/* M6 follow-up: the checkbox comes first, so Front and Rear are never split by it. */}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={draft.sameAxles}
          onChange={(event) =>
            setDraft({ ...draft, sameAxles: event.target.checked, rear: { ...draft.front } })
          }
        />
        Same front and rear
      </label>
      <p id={`${statusId}-size-hint`} className="-mt-2 text-xs text-muted">
        Diameter and width in inches (width in 0.5 steps), offset ET in mm (may be negative).
      </p>
      <WheelAxleFields
        legend={draft.sameAxles ? "Front and rear" : "Front"}
        hintId={`${statusId}-size-hint`}
        value={draft.front}
        onChange={(front) => setDraft({ ...draft, front })}
      />
      {!draft.sameAxles ? (
        <WheelAxleFields
          legend="Rear"
          hintId={`${statusId}-size-hint`}
          value={draft.rear}
          onChange={(rear) => setDraft({ ...draft, rear })}
        />
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          Front spacer (mm)
          <input
            className={fieldClassName}
            inputMode="numeric"
            placeholder="None"
            value={draft.frontSpacer}
            onChange={(event) => setDraft({ ...draft, frontSpacer: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Rear spacer (mm)
          <input
            className={fieldClassName}
            inputMode="numeric"
            placeholder="None"
            value={draft.rearSpacer}
            onChange={(event) => setDraft({ ...draft, rearSpacer: event.target.value })}
          />
        </label>
      </div>
      {!compact ? (
        <label className="block text-sm font-medium">
          Notes
          <textarea
            className={`${fieldClassName} min-h-16`}
            maxLength={2000}
            value={draft.notes}
            onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
          />
        </label>
      ) : null}
      <MutationStatus id={statusId} state={state} />
    </>
  );

  if (compact)
    return (
      <section
        aria-label="New wheels"
        className="space-y-3 rounded-xl border border-accent/40 p-3"
        data-testid="new-wheels-form"
      >
        <h4 className="text-sm font-semibold">New wheels</h4>
        {fields}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={pending}
            aria-busy={pending}
            onClick={() => void save()}
          >
            {pending ? "Saving…" : "Save wheels"}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </section>
    );

  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby={statusId}
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) void save();
      }}
    >
      {fields}
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : initial ? "Save wheels" : "Add wheels"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Tire sets

function TireSizeFields({
  legend,
  value,
  onChange
}: {
  legend: string;
  value: TireSizeDraft;
  onChange: (value: TireSizeDraft) => void;
}) {
  return (
    <fieldset
      className="grid grid-cols-2 gap-2 sm:grid-cols-4"
      aria-describedby="tire-size-hint"
      data-testid="tire-size-fields"
    >
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <label className="block text-xs font-medium">
        Width (mm)
        <input
          className={fieldClassName}
          inputMode="numeric"
          required
          value={value.width}
          onChange={(event) => onChange({ ...value, width: event.target.value })}
        />
      </label>
      <label className="block text-xs font-medium">
        Aspect ratio
        <input
          className={fieldClassName}
          inputMode="numeric"
          required
          value={value.aspect}
          onChange={(event) => onChange({ ...value, aspect: event.target.value })}
        />
      </label>
      <label className="block text-xs font-medium">
        Rim (in)
        <input
          className={fieldClassName}
          inputMode="decimal"
          required
          value={value.rim}
          onChange={(event) => onChange({ ...value, rim: event.target.value })}
        />
      </label>
      <label className="block text-xs font-medium">
        Load/speed (optional)
        <input
          className={fieldClassName}
          maxLength={16}
          value={value.marking}
          onChange={(event) => onChange({ ...value, marking: event.target.value })}
        />
      </label>
    </fieldset>
  );
}

const DISTANCE_CHOICES = [
  { value: "new", label: "New" },
  { value: "about", label: "About" },
  { value: "exactly", label: "Exactly" },
  { value: "unknown", label: "Unknown" }
] as const;

function wheelLabel(wheels: WheelChoice, tireSetId: string | undefined): string {
  if (!wheels.usedBy || wheels.usedBy.id === tireSetId) return wheels.name;
  return `${wheels.name} (on ${wheels.usedBy.name}${wheels.usedBy.onCar ? ", on the car" : ""})`;
}

/**
 * Add or edit a tire set: tires, sizes ("Same front and rear" by default), wheels with "+ New
 * wheels", the distance so far and, when adding, "On the car now?" (a first mount or a switch in
 * the same transaction, after a review). Photos are attached from the set's detail once it exists.
 */
export function TireSetForm({
  context,
  initial,
  onSaved
}: {
  context: TireContext;
  initial?: { id: string; draft: TireSetDraft; onCar: boolean };
  onSaved: (message: string) => void;
}) {
  const router = useRouter();
  const editing = Boolean(initial);
  const [draft, setDraft] = useState<TireSetDraft>(initial?.draft ?? emptyTireSetDraft());
  const [extraWheels, setExtraWheels] = useState<WheelChoice[]>([]);
  const [addingWheels, setAddingWheels] = useState(false);
  const [moveConfirmed, setMoveConfirmed] = useState(false);
  const [onCarNow, setOnCarNow] = useState(false);
  const [mountDate, setMountDate] = useState(context.today);
  const [mountOdometer, setMountOdometer] = useState<OdometerValue>(() =>
    defaultOdometer(context, context.today)
  );
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [failure, setFailure] = useState<Failure | null>(null);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  const wheels = [...context.wheels, ...extraWheels];
  const selectable = wheels.filter((entry) => !entry.archived || entry.id === draft.wheelSetId);
  const chosen = wheels.find((entry) => entry.id === draft.wheelSetId) ?? null;
  const usedByOther = chosen?.usedBy && chosen.usedBy.id !== initial?.id ? chosen.usedBy : null;
  const parsedForWarning = tireSetBody(draft);
  const mismatches =
    chosen && parsedForWarning.ok ? rimDiameterMismatches(parsedForWarning.value, chosen) : [];
  const wheelsLocked = initial?.onCar === true;
  // New tires on the wheels that are on the car (M12i): the set on them comes off now.
  const fitsCarWheels = !editing && onCarNow && usedByOther?.onCar === true;
  const wheelsOnCarText = usedByOther
    ? editing
      ? `These wheels are on the car with ${usedByOther.name}. Switch tires first.`
      : `These wheels are on the car with ${usedByOther.name}. Choose Yes under "On the car now?" if the new tires are on them now.`
    : "";

  function body() {
    const fields = tireSetBody(draft);
    if (!fields.ok) return fields;
    if (usedByOther?.onCar && !fitsCarWheels)
      return { ok: false as const, message: wheelsOnCarText };
    if (usedByOther && !fitsCarWheels && !moveConfirmed)
      return {
        ok: false as const,
        message: `Confirm moving these wheels from ${usedByOther.name}.`
      };
    if (!editing && onCarNow) {
      if (fields.value.wheelSetId === null)
        return {
          ok: false as const,
          message: "Choose the wheels the tires are on before mounting them."
        };
      const point = swapPointBody(
        { date: mountDate, km: mountOdometer.km, kmPrecision: mountOdometer.kmPrecision },
        context.today
      );
      if (!point.ok) return point;
      return { ok: true as const, fields: fields.value, mount: point.value };
    }
    return { ok: true as const, fields: fields.value, mount: null };
  }

  async function save(confirmChronology: boolean) {
    const parsed = body();
    if (!parsed.ok) return;
    setState({ kind: "pending" });
    setFailure(null);
    const result = initial
      ? await sendJson(tireApiPath(context.vehicleId, "tire-sets", initial.id), "PATCH", {
          ...parsed.fields,
          detachWheelsFromOtherSet: moveConfirmed,
          updatedAt: draft.updatedAt
        })
      : await sendJson(tireApiPath(context.vehicleId, "tire-sets"), "POST", {
          ...parsed.fields,
          detachWheelsFromOtherSet: moveConfirmed || fitsCarWheels,
          idempotencyKey,
          mount: parsed.mount
            ? {
                ...parsed.mount,
                expectedOpenPeriodId: context.openPeriod?.id ?? null,
                confirmChronology
              }
            : null
        });
    if (!result.ok) {
      setState({ kind: "idle" });
      setFailure({ message: result.message, code: result.code, detail: result.detail });
      if (result.code === "stale_tire_state") {
        setStep("edit");
        router.refresh();
      }
      return;
    }
    setState({ kind: "idle" });
    onSaved(
      initial
        ? "Tire set updated."
        : result.meta.duplicate
          ? "This tire set was already added."
          : parsed.mount
            ? "Tire set added and mounted."
            : "Tire set added."
    );
  }

  if (step === "review") {
    const parsed = body();
    if (!parsed.ok || !parsed.mount)
      return (
        <div className="mt-5 space-y-3">
          <p role="alert" className="text-sm text-danger">
            {parsed.ok ? "Nothing to review." : parsed.message}
          </p>
          <Button type="button" variant="outline" onClick={() => setStep("edit")}>
            Back to edit
          </Button>
        </div>
      );
    const when = `on ${formatCalendarDate(parsed.mount.date)}${
      parsed.mount.km === null
        ? " (odometer unknown)"
        : ` at ${formatKmWithPrecision(parsed.mount.km, parsed.mount.kmPrecision)}`
    }`;
    return (
      <section aria-labelledby="tire-set-review-heading" className="mt-5 space-y-4">
        <h3 id="tire-set-review-heading" className="font-semibold">
          Review before saving
        </h3>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>
            Adds {parsed.fields.brand} {parsed.fields.model}.
          </li>
          {context.current ? (
            <li>
              Removes {context.current.name} {when}.
            </li>
          ) : null}
          {fitsCarWheels ? (
            <li>
              Fits {parsed.fields.brand} {parsed.fields.model} onto the {chosen?.name} wheels;{" "}
              {usedByOther?.name} becomes Not mounted on wheels.
            </li>
          ) : (
            <li>
              Mounts {parsed.fields.brand} {parsed.fields.model} on {chosen?.name ?? "the chosen"}{" "}
              wheels
              {context.current ? "." : ` ${when}.`}
            </li>
          )}
        </ul>
        <RimMismatchWarning axles={mismatches} />
        {failure?.code === "chronology_review_required" ? (
          <ChronologyReview
            detail={failure.detail}
            pending={pending}
            onConfirm={() => void save(true)}
            onBack={() => {
              setFailure(null);
              setStep("edit");
            }}
          />
        ) : (
          <>
            <MutationStatus id="tire-set-status" state={errorState(failure, state)} />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void save(false)}
                disabled={pending}
                aria-busy={pending}
              >
                {pending ? "Saving…" : "Save and mount"}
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
      aria-describedby="tire-set-status"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const parsed = body();
        if (!parsed.ok) {
          setFailure({ message: parsed.message, code: "invalid", detail: {} });
          return;
        }
        setFailure(null);
        if (parsed.mount) setStep("review");
        else void save(false);
      }}
    >
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Tires</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm font-medium">
            Brand
            <input
              className={fieldClassName}
              required
              maxLength={60}
              value={draft.brand}
              onChange={(event) => setDraft({ ...draft, brand: event.target.value })}
            />
          </label>
          <label className="block text-sm font-medium">
            Model
            <input
              className={fieldClassName}
              required
              maxLength={60}
              value={draft.model}
              onChange={(event) => setDraft({ ...draft, model: event.target.value })}
            />
          </label>
          <label className="block text-sm font-medium">
            Type
            <select
              className={fieldClassName}
              value={draft.type}
              onChange={(event) => setDraft({ ...draft, type: event.target.value as TireType })}
            >
              {TIRE_TYPES.map((type) => (
                <option key={type.key} value={type.key}>
                  {type.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </fieldset>
      {/* M6 follow-up: the checkbox comes first, so Front and Rear are never split by it. */}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={draft.sameSizes}
          onChange={(event) =>
            setDraft({ ...draft, sameSizes: event.target.checked, rear: { ...draft.front } })
          }
        />
        Same front and rear
      </label>
      <p id="tire-size-hint" className="-mt-2 text-xs text-muted">
        As printed on the sidewall: width in mm, aspect ratio and rim in inches. The load and speed
        marking is optional.
      </p>
      <TireSizeFields
        legend={draft.sameSizes ? "Size (front and rear)" : "Front size"}
        value={draft.front}
        onChange={(front) => setDraft({ ...draft, front })}
      />
      {!draft.sameSizes ? (
        <TireSizeFields
          legend="Rear size"
          value={draft.rear}
          onChange={(rear) => setDraft({ ...draft, rear })}
        />
      ) : null}

      <div className="space-y-2">
        <label className="block text-sm font-medium">
          Wheels
          <select
            className={fieldClassName}
            value={draft.wheelSetId}
            disabled={wheelsLocked}
            aria-describedby="tire-wheels-hint"
            onChange={(event) => {
              if (event.target.value === "__new") {
                setAddingWheels(true);
                return;
              }
              setDraft({ ...draft, wheelSetId: event.target.value });
              setMoveConfirmed(false);
            }}
          >
            <option value="">Not mounted on wheels</option>
            {selectable.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {wheelLabel(entry, initial?.id)}
              </option>
            ))}
            {!wheelsLocked ? <option value="__new">+ New wheels</option> : null}
          </select>
          <span id="tire-wheels-hint" className="mt-1 block text-xs font-normal text-muted">
            {wheelsLocked
              ? "This set is on the car: use Change wheels to move it to other wheels."
              : "The wheels these tires are mounted on now."}
          </span>
        </label>
        {addingWheels ? (
          <WheelSetForm
            vehicleId={context.vehicleId}
            compact
            onCancel={() => setAddingWheels(false)}
            onSaved={(_, created) => {
              if (!created) return;
              const axle = { diameterIn: null, widthIn: null, offsetMm: null };
              setExtraWheels((current) => [
                ...current,
                {
                  id: created.id,
                  name: created.name,
                  front: axle,
                  rear: axle,
                  archived: false,
                  usedBy: null
                }
              ]);
              setDraft((current) => ({ ...current, wheelSetId: created.id }));
              setAddingWheels(false);
            }}
          />
        ) : null}
        {usedByOther ? (
          fitsCarWheels ? (
            <p className="text-sm text-muted" data-testid="fits-car-wheels">
              {usedByOther.name} comes off these wheels and becomes Not mounted on wheels.
            </p>
          ) : usedByOther.onCar ? (
            <p role="alert" className="text-sm text-danger">
              {wheelsOnCarText}
            </p>
          ) : (
            <label className="flex min-h-11 items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 size-4"
                checked={moveConfirmed}
                onChange={(event) => setMoveConfirmed(event.target.checked)}
              />
              Move these wheels from {usedByOther.name}; it becomes Not mounted on wheels.
            </label>
          )
        ) : null}
        <RimMismatchWarning axles={mismatches} />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Distance on these tires so far</legend>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {DISTANCE_CHOICES.map((choice) => (
            <label key={choice.value} className="flex min-h-11 items-center gap-1.5">
              <input
                type="radio"
                name="distance"
                className="size-4"
                checked={draft.distance === choice.value}
                onChange={() => setDraft({ ...draft, distance: choice.value })}
              />
              {choice.label}
            </label>
          ))}
        </div>
        {draft.distance === "about" || draft.distance === "exactly" ? (
          <label className="block text-sm font-medium">
            {draft.distance === "about" ? "About (km)" : "Exactly (km)"}
            <input
              className={`${fieldClassName} w-40`}
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              required
              value={draft.distanceKm}
              onChange={(event) => setDraft({ ...draft, distanceKm: event.target.value })}
            />
          </label>
        ) : null}
        <p className="text-xs text-muted">
          Driven before MBoard tracks these tires. Unknown is never counted as zero.
        </p>
      </fieldset>

      {!editing ? (
        <fieldset className="space-y-2 rounded-xl border border-border p-3">
          <legend className="px-1 text-sm font-semibold">On the car now?</legend>
          <div className="flex gap-4 text-sm">
            {[
              { value: false, label: "No" },
              { value: true, label: "Yes" }
            ].map((choice) => (
              <label key={choice.label} className="flex min-h-11 items-center gap-1.5">
                <input
                  type="radio"
                  name="on-car-now"
                  className="size-4"
                  checked={onCarNow === choice.value}
                  onChange={() => setOnCarNow(choice.value)}
                />
                {choice.label}
              </label>
            ))}
          </div>
          {onCarNow ? (
            <div className="space-y-3">
              <label className="block text-sm font-medium">
                On the car since
                <input
                  className={`${fieldClassName} w-48`}
                  type="date"
                  required
                  max={context.today}
                  value={mountDate}
                  onChange={(event) => {
                    setMountDate(event.target.value);
                    if (context.odometer && mountOdometer.km === String(context.odometer.km))
                      setMountOdometer(defaultOdometer(context, event.target.value));
                  }}
                />
              </label>
              <OdometerField
                vehicleId={context.vehicleId}
                date={/^\d{4}-\d{2}-\d{2}$/.test(mountDate) ? mountDate : null}
                value={mountOdometer}
                onChange={setMountOdometer}
                latest={context.odometer}
              />
              {context.current ? (
                <p className="text-xs text-muted">
                  {context.current.name} is removed from the car at this point.
                </p>
              ) : null}
            </div>
          ) : null}
        </fieldset>
      ) : null}

      <label className="block text-sm font-medium">
        Notes
        <textarea
          className={`${fieldClassName} min-h-16`}
          maxLength={2000}
          placeholder="DOT codes, purchase details, condition…"
          value={draft.notes}
          onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
        />
      </label>
      <MutationStatus id="tire-set-status" state={errorState(failure, state)} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending
          ? "Saving…"
          : editing
            ? "Save tire set"
            : onCarNow
              ? "Review and mount"
              : "Add tire set"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Usage periods

function BoundaryFields({
  legend,
  vehicleId,
  value,
  today,
  onChange
}: {
  legend: string;
  vehicleId: string;
  value: BoundaryDraft;
  today: string;
  onChange: (value: BoundaryDraft) => void;
}) {
  return (
    <fieldset className="space-y-2 rounded-xl border border-border p-3">
      <legend className="px-1 text-sm font-semibold">{legend}</legend>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block text-sm font-medium">
          {value.monthOnly ? "Month" : "Date"}
          <input
            className={`${fieldClassName} w-48`}
            type={value.monthOnly ? "month" : "date"}
            required
            max={value.monthOnly ? today.slice(0, 7) : today}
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
      <OdometerField
        vehicleId={vehicleId}
        date={boundaryLookupDate(value)}
        value={{ km: value.km, kmPrecision: value.kmPrecision }}
        onChange={(odometer) => onChange({ ...value, ...odometer })}
      />
    </fieldset>
  );
}

const emptyBoundary = (): BoundaryDraft => ({
  date: "",
  monthOnly: false,
  km: "",
  kmPrecision: "exact"
});

/** A stored usage period as the form edits it, with its version (M12h). */
export type PeriodDraft = {
  id: string;
  wheelSetId: string;
  start: BoundaryDraft;
  end: BoundaryDraft | null;
  updatedAt: string;
};

/**
 * Add or correct a usage period: start and end (exact day or month; km optional, About/Exactly)
 * and the wheels the tires were on. The current period keeps its open end; a switch ends it.
 */
export function PeriodForm({
  context,
  tireSetId,
  defaultWheelSetId,
  initial,
  onSaved
}: {
  context: TireContext;
  tireSetId: string;
  defaultWheelSetId: string | null;
  initial?: PeriodDraft;
  onSaved: (message: string) => void;
}) {
  const [start, setStart] = useState<BoundaryDraft>(initial?.start ?? emptyBoundary());
  const [end, setEnd] = useState<BoundaryDraft | null>(initial ? initial.end : emptyBoundary());
  const [wheelSetId, setWheelSetId] = useState(
    initial?.wheelSetId ?? defaultWheelSetId ?? context.wheels[0]?.id ?? ""
  );
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  const [updatedAt] = useState(initial?.updatedAt);
  const open = initial !== undefined && initial.end === null;

  async function save() {
    if (wheelSetId === "") {
      setState({
        kind: "error",
        message: "Choose the wheels the tires were on. Add wheels first if needed."
      });
      return;
    }
    const startBody = boundaryBody(start, "start");
    if (!startBody.ok) {
      setState({ kind: "error", message: startBody.message });
      return;
    }
    const endBody = end ? boundaryBody(end, "end") : null;
    if (endBody && !endBody.ok) {
      setState({ kind: "error", message: endBody.message });
      return;
    }
    setState({ kind: "pending" });
    const payload = {
      wheelSetId,
      start: startBody.value,
      end: endBody && endBody.ok ? endBody.value : null
    };
    const result = initial
      ? await sendJson(tireApiPath(context.vehicleId, "tire-periods", initial.id), "PATCH", {
          ...payload,
          updatedAt
        })
      : await sendJson(tireApiPath(context.vehicleId, "tire-sets", tireSetId, "periods"), "POST", {
          ...payload,
          idempotencyKey
        });
    if (!result.ok) {
      setState(failedState(result));
      return;
    }
    setState({ kind: "idle" });
    onSaved(initial ? "Usage period updated." : "Past period added.");
  }

  return (
    <form
      className="mt-5 space-y-4"
      aria-describedby="period-status"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) void save();
      }}
    >
      <BoundaryFields
        legend="Start"
        vehicleId={context.vehicleId}
        value={start}
        today={context.today}
        onChange={setStart}
      />
      {end ? (
        <BoundaryFields
          legend="End"
          vehicleId={context.vehicleId}
          value={end}
          today={context.today}
          onChange={setEnd}
        />
      ) : null}
      <label className="block text-sm font-medium">
        Wheels during this period
        <select
          className={fieldClassName}
          value={wheelSetId}
          disabled={open}
          onChange={(event) => setWheelSetId(event.target.value)}
        >
          {context.wheels.length === 0 ? <option value="">No wheels recorded yet</option> : null}
          {context.wheels.map((wheels) => (
            <option key={wheels.id} value={wheels.id}>
              {wheels.name}
              {wheels.archived ? " (archived)" : ""}
            </option>
          ))}
        </select>
        {open ? (
          <span className="mt-1 block text-xs font-normal text-muted">
            The current period&apos;s wheels change through Change wheels.
          </span>
        ) : null}
      </label>
      <MutationStatus id="period-status" state={state} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : initial ? "Save period" : "Add past period"}
      </Button>
    </form>
  );
}

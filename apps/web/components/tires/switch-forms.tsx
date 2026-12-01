"use client";

import { localCalendarDate, type RecordPrecision } from "@mboard/domain";
import Link from "next/link";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { MutationStatus, type MutationState } from "@/components/maintenance/form-dialog";
import { TireTypeIcon } from "@/components/tires/tire-type-icon";
import {
  ChronologyReview,
  OdometerField,
  type OdometerValue
} from "@/components/tires/odometer-field";
import { Button } from "@/components/ui/button";
import { newIdempotencyKey } from "@/lib/client/maintenance-forms";
import {
  fittingCostBody,
  sendTireRequest,
  swapPointBody,
  tireApiPath,
  type FittingCostDraft,
  type SwapPointBody,
  type TireErrorDetailJson
} from "@/lib/client/tire-forms";
import {
  formatCalendarDate,
  formatEuroCents,
  formatKmWithPrecision
} from "@/lib/maintenance-presentation";
import type { TireContext } from "@/lib/tire-context";

/** Exactly when the latest reading was taken on the swap date, otherwise About. */
export function defaultOdometer(
  context: Pick<TireContext, "odometer">,
  date: string
): OdometerValue {
  if (!context.odometer) return { km: "", kmPrecision: "exact" };
  const sameDay = localCalendarDate(new Date(context.odometer.measuredAt)) === date;
  return { km: String(context.odometer.km), kmPrecision: sameDay ? "exact" : "approximate" };
}

function pointText(point: SwapPointBody): string {
  const date = formatCalendarDate(point.date);
  return point.km === null
    ? `on ${date} (odometer unknown)`
    : `on ${date} at ${formatKmWithPrecision(point.km, point.kmPrecision as RecordPrecision)}`;
}

type Failure = { message: string; code: string; detail: TireErrorDetailJson };

function DateField({
  label = "Date",
  value,
  max,
  onChange
}: {
  label?: string;
  value: string;
  max: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block text-sm font-medium">
      {label}
      <input
        className={fieldClassName}
        type="date"
        required
        max={max}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/**
 * Switch tires: the current set (read-only) → target set → date → odometer → optional fitting cost
 * → review → one transaction. A changed tire state meanwhile returns a conflict: the dialog reloads
 * its context instead of creating anything twice.
 */
export function SwitchTiresForm({
  context,
  onSaved,
  onStale
}: {
  context: TireContext;
  onSaved: (message: string) => void;
  /** Reload the context after `409 stale_tire_state`. */
  onStale: () => void;
}) {
  const targets = context.sets.filter((set) => set.status === "stored");
  const [targetId, setTargetId] = useState(
    () => targets.find((set) => set.wheelSetId !== null)?.id ?? ""
  );
  const [date, setDate] = useState(context.today);
  const [odometer, setOdometer] = useState<OdometerValue>(() =>
    defaultOdometer(context, context.today)
  );
  const [cost, setCost] = useState<FittingCostDraft>({ amount: "", performer: "" });
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [failure, setFailure] = useState<Failure | null>(null);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  const target = targets.find((set) => set.id === targetId) ?? null;

  function body() {
    if (!target) return { ok: false as const, message: "Choose the tire set to mount." };
    if (target.wheelSetId === null)
      return { ok: false as const, message: "This tire set is not mounted on wheels." };
    const point = swapPointBody(
      { date, km: odometer.km, kmPrecision: odometer.kmPrecision },
      context.today
    );
    if (!point.ok) return point;
    if (context.openPeriod && point.value.date < context.openPeriod.start.on)
      return {
        ok: false as const,
        message: "The date cannot be before the current set was mounted."
      };
    const fitting = fittingCostBody(cost);
    if (!fitting.ok) return fitting;
    return { ok: true as const, point: point.value, fitting: fitting.value };
  }

  async function save(confirmChronology: boolean) {
    const parsed = body();
    if (!parsed.ok || !target) return;
    setState({ kind: "pending" });
    setFailure(null);
    const result = await sendTireRequest(tireApiPath(context.vehicleId, "tire-switches"), "POST", {
      ...parsed.point,
      targetTireSetId: target.id,
      expectedOpenPeriodId: context.openPeriod?.id ?? null,
      fittingCost: parsed.fitting,
      idempotencyKey,
      confirmChronology
    });
    if (!result.ok) {
      setState({ kind: "idle" });
      setFailure({ message: result.message, code: result.code, detail: result.detail });
      if (result.code === "stale_tire_state") {
        setStep("edit");
        onStale();
      }
      return;
    }
    setState({ kind: "idle" });
    onSaved(result.meta.duplicate ? "This tire switch was already recorded." : "Tires switched.");
  }

  const currentSummary = (
    <p className="rounded-xl border border-border p-3 text-sm" data-testid="switch-current">
      {context.current ? (
        <>
          <span className="block text-xs text-muted">On the car now</span>
          {context.current.name}
          {context.current.wheelsName ? ` on ${context.current.wheelsName} wheels` : ""}
        </>
      ) : (
        "No tire set is on the car yet: this is the first mount."
      )}
    </p>
  );

  if (targets.length === 0)
    return (
      <div className="mt-5 space-y-3 text-sm">
        {context.current ? currentSummary : null}
        <p>
          {context.current
            ? "There is no other tire set to switch to."
            : "There is no tire set to mount yet."}
        </p>
        <Link
          className="font-semibold text-accent hover:underline"
          href="/wheels-tires?add=tire-set"
        >
          Add tire set
        </Link>
      </div>
    );

  if (step === "review") {
    const parsed = body();
    if (!parsed.ok)
      return (
        <div className="mt-5 space-y-3">
          <p role="alert" className="text-sm text-danger">
            {parsed.message}
          </p>
          <Button type="button" variant="outline" onClick={() => setStep("edit")}>
            Back to edit
          </Button>
        </div>
      );
    const when = pointText(parsed.point);
    return (
      <section aria-labelledby="switch-review-heading" className="mt-5 space-y-4">
        <h3 id="switch-review-heading" className="font-semibold">
          Review before saving
        </h3>
        <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="switch-review">
          {context.current ? (
            <li>
              Removes {context.current.name} {when}.
            </li>
          ) : null}
          <li>
            Mounts {target?.name} on {target?.wheelsName ?? "its"} wheels
            {context.current ? "." : ` ${when}.`}
          </li>
          <li>
            {parsed.fitting
              ? `Records a Wheels & Tires expense of ${formatEuroCents(parsed.fitting.amountCents)}${
                  parsed.fitting.performer ? ` (${parsed.fitting.performer})` : ""
                } for ${target?.name}.`
              : "No fitting cost is recorded."}
          </li>
        </ul>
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
            <MutationStatus
              id="switch-status"
              state={failure ? { kind: "error", message: failure.message } : state}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void save(false)}
                disabled={pending}
                aria-busy={pending}
              >
                {pending ? "Saving…" : "Save tire switch"}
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
      aria-describedby="switch-status"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = body();
        if (!parsed.ok) {
          setFailure({ message: parsed.message, code: "invalid", detail: {} });
          return;
        }
        setFailure(null);
        setStep("review");
      }}
    >
      {currentSummary}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Mount this set</legend>
        {targets.map((set) => {
          const disabled = set.wheelSetId === null;
          return (
            <label
              key={set.id}
              className={`flex min-h-11 items-start gap-2 rounded-xl border border-border p-2 text-sm ${
                disabled ? "opacity-60" : ""
              }`}
            >
              <input
                type="radio"
                name="target"
                className="mt-1 size-4"
                checked={targetId === set.id}
                disabled={disabled}
                aria-describedby={disabled ? `target-reason-${set.id}` : undefined}
                onChange={() => setTargetId(set.id)}
              />
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 font-medium">
                  <TireTypeIcon type={set.type} />
                  {set.name}
                </span>
                <span id={`target-reason-${set.id}`} className="block text-xs text-muted">
                  {disabled
                    ? "Not mounted on wheels: choose its wheels first"
                    : `On ${set.wheelsName ?? "its"} wheels`}
                </span>
              </span>
            </label>
          );
        })}
        <Link
          className="inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline"
          href="/wheels-tires?add=tire-set"
        >
          Add tire set
        </Link>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <DateField
          value={date}
          max={context.today}
          onChange={(value) => {
            setDate(value);
            if (context.odometer && odometer.km === String(context.odometer.km))
              setOdometer(defaultOdometer(context, value));
          }}
        />
      </div>
      <OdometerField
        vehicleId={context.vehicleId}
        date={/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null}
        value={odometer}
        onChange={setOdometer}
        latest={context.odometer}
      />
      <fieldset className="grid gap-4 rounded-xl border border-border p-3 sm:grid-cols-2">
        <legend className="px-1 text-sm font-semibold">Fitting cost (optional)</legend>
        <label className="block text-sm font-medium">
          Amount (EUR)
          <input
            className={fieldClassName}
            inputMode="decimal"
            placeholder="Leave empty if none"
            value={cost.amount}
            onChange={(event) => setCost({ ...cost, amount: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Workshop or performer
          <input
            className={fieldClassName}
            maxLength={200}
            value={cost.performer}
            onChange={(event) => setCost({ ...cost, performer: event.target.value })}
          />
        </label>
        <p className="text-xs text-muted sm:col-span-2">
          Recorded as a Wheels & Tires expense linked to the mounted set, dated the switch date.
        </p>
      </fieldset>
      <MutationStatus
        id="switch-status"
        state={failure ? { kind: "error", message: failure.message } : state}
      />
      <Button type="submit">Review switch</Button>
    </form>
  );
}

/**
 * Change wheels on the set that is on the car: closes its period and opens a new one for the same
 * set with the new wheels, so its distance continues.
 */
export function ChangeWheelsForm({
  context,
  tireSetId,
  onSaved,
  onStale
}: {
  context: TireContext;
  tireSetId: string;
  onSaved: (message: string) => void;
  onStale: () => void;
}) {
  const set = context.sets.find((entry) => entry.id === tireSetId);
  const currentWheels = context.openPeriod?.wheelSetId ?? null;
  const choices = context.wheels.filter(
    (wheels) => !wheels.archived && wheels.id !== currentWheels
  );
  const [wheelSetId, setWheelSetId] = useState(
    () => choices.find((wheels) => !wheels.usedBy)?.id ?? choices[0]?.id ?? ""
  );
  const [moveConfirmed, setMoveConfirmed] = useState(false);
  const [date, setDate] = useState(context.today);
  const [odometer, setOdometer] = useState<OdometerValue>(() =>
    defaultOdometer(context, context.today)
  );
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [failure, setFailure] = useState<Failure | null>(null);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const pending = state.kind === "pending";
  const chosen = choices.find((wheels) => wheels.id === wheelSetId) ?? null;
  const usedByOther = chosen?.usedBy && chosen.usedBy.id !== tireSetId ? chosen.usedBy : null;

  function body() {
    if (!chosen) return { ok: false as const, message: "Choose the new wheels." };
    if (usedByOther && !moveConfirmed)
      return {
        ok: false as const,
        message: `Confirm moving these wheels from ${usedByOther.name}.`
      };
    const point = swapPointBody(
      { date, km: odometer.km, kmPrecision: odometer.kmPrecision },
      context.today
    );
    if (!point.ok) return point;
    return { ok: true as const, point: point.value };
  }

  async function save(confirmChronology: boolean) {
    const parsed = body();
    if (!parsed.ok || !chosen) return;
    setState({ kind: "pending" });
    setFailure(null);
    const result = await sendTireRequest(
      tireApiPath(context.vehicleId, "tire-sets", tireSetId, "change-wheels"),
      "POST",
      {
        ...parsed.point,
        wheelSetId: chosen.id,
        expectedOpenPeriodId: context.openPeriod?.id ?? null,
        idempotencyKey,
        confirmChronology,
        detachWheelsFromOtherSet: moveConfirmed
      }
    );
    if (!result.ok) {
      setState({ kind: "idle" });
      setFailure({ message: result.message, code: result.code, detail: result.detail });
      if (result.code === "stale_tire_state") {
        setStep("edit");
        onStale();
      }
      return;
    }
    setState({ kind: "idle" });
    onSaved(result.meta.duplicate ? "This wheel change was already recorded." : "Wheels changed.");
  }

  if (choices.length === 0)
    return (
      <p className="mt-5 text-sm">
        There are no other wheels to move this set to. Add wheels in the Wheels list first.
      </p>
    );

  if (step === "review") {
    const parsed = body();
    if (!parsed.ok)
      return (
        <div className="mt-5 space-y-3">
          <p role="alert" className="text-sm text-danger">
            {parsed.message}
          </p>
          <Button type="button" variant="outline" onClick={() => setStep("edit")}>
            Back to edit
          </Button>
        </div>
      );
    return (
      <section aria-labelledby="wheels-review-heading" className="mt-5 space-y-4">
        <h3 id="wheels-review-heading" className="font-semibold">
          Review before saving
        </h3>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>
            Moves {set?.name ?? "the set"} from {context.current?.wheelsName ?? "its"} wheels to{" "}
            {chosen?.name} wheels {pointText(parsed.point)}.
          </li>
          {usedByOther ? <li>{usedByOther.name} becomes Not mounted on wheels.</li> : null}
          <li>The distance on these tires continues.</li>
        </ul>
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
            <MutationStatus
              id="change-wheels-status"
              state={failure ? { kind: "error", message: failure.message } : state}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void save(false)}
                disabled={pending}
                aria-busy={pending}
              >
                {pending ? "Saving…" : "Save wheel change"}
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
      aria-describedby="change-wheels-status"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = body();
        if (!parsed.ok) {
          setFailure({ message: parsed.message, code: "invalid", detail: {} });
          return;
        }
        setFailure(null);
        setStep("review");
      }}
    >
      <label className="block text-sm font-medium">
        New wheels
        <select
          className={fieldClassName}
          value={wheelSetId}
          onChange={(event) => {
            setWheelSetId(event.target.value);
            setMoveConfirmed(false);
          }}
        >
          {choices.map((wheels) => (
            <option key={wheels.id} value={wheels.id}>
              {wheels.name}
              {wheels.usedBy ? ` (on ${wheels.usedBy.name})` : ""}
            </option>
          ))}
        </select>
      </label>
      {usedByOther ? (
        <label className="flex min-h-11 items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1 size-4"
            checked={moveConfirmed}
            onChange={(event) => setMoveConfirmed(event.target.checked)}
          />
          Move these wheels from {usedByOther.name}; it becomes Not mounted on wheels.
        </label>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <DateField
          value={date}
          max={context.today}
          onChange={(value) => {
            setDate(value);
            if (context.odometer && odometer.km === String(context.odometer.km))
              setOdometer(defaultOdometer(context, value));
          }}
        />
      </div>
      <OdometerField
        vehicleId={context.vehicleId}
        date={/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null}
        value={odometer}
        onChange={setOdometer}
        latest={context.odometer}
      />
      <MutationStatus
        id="change-wheels-status"
        state={failure ? { kind: "error", message: failure.message } : state}
      />
      <Button type="submit">Review wheel change</Button>
    </form>
  );
}

"use client";

import { nearestReadingUsePrecision, type RecordPrecision } from "@mboard/domain";
import { useEffect, useId, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import type { ErrorDetailJson } from "@/lib/client/maintenance-forms";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import { odometerJumpQuestion } from "@/lib/client/odometer-submission";
import { tireApiPath } from "@/lib/client/tire-forms";
import { formatKm } from "@/lib/maintenance-presentation";
import {
  latestReadingHint,
  nearestReadingLine,
  type NearestReadingLike
} from "@/lib/tire-presentation";
import { formatAbsoluteTime } from "@/lib/time-format";

/** Loads the known reading nearest to `date` (±60 days), debounced; `null` hides the line. */
function useNearestReading(vehicleId: string, date: string | null): NearestReadingLike | null {
  const [reading, setReading] = useState<{ date: string; value: NearestReadingLike | null } | null>(
    null
  );
  useEffect(() => {
    if (!date) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`${tireApiPath(vehicleId, "odometer-nearest")}?date=${encodeURIComponent(date)}`, {
        signal: controller.signal
      })
        .then(async (response) => {
          if (!response.ok) return;
          const payload = (await response.json()) as { data: NearestReadingLike | null };
          setReading({ date, value: payload.data });
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [vehicleId, date]);
  return date && reading?.date === date ? reading.value : null;
}

export type OdometerValue = { km: string; kmPrecision: RecordPrecision };

/**
 * Odometer input with About/Exactly and, for the entered date, one line with the nearest known
 * reading and a "Use" button (fills the km and sets About unless the reading is exact and on the
 * same date). The prefilled latest reading is described with its source and time.
 */
export function OdometerField({
  vehicleId,
  label = "Odometer (km)",
  date,
  value,
  onChange,
  latest
}: {
  vehicleId: string;
  label?: string;
  /** The date this odometer belongs to (`YYYY-MM-DD`), or `null` while incomplete. */
  date: string | null;
  value: OdometerValue;
  onChange: (value: OdometerValue) => void;
  latest?: { km: number; measuredAt: string; provenance: "manual" | "bmw" } | null;
}) {
  const inputId = useId();
  const hintId = useId();
  const nearest = useNearestReading(vehicleId, date);
  const prefilled = latest && value.km === String(latest.km);
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-sm font-medium">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <input
          id={inputId}
          className={`${fieldClassName} mt-0 w-40`}
          type="number"
          inputMode="numeric"
          min="0"
          step="1"
          value={value.km}
          aria-describedby={hintId}
          placeholder="Unknown"
          onChange={(event) => onChange({ ...value, km: event.target.value })}
        />
        <fieldset className="flex items-center gap-3 text-sm">
          <legend className="sr-only">{label} precision</legend>
          {(["approximate", "exact"] as const).map((precision) => (
            <label key={precision} className="flex min-h-11 items-center gap-1.5">
              <input
                type="radio"
                className="size-4"
                checked={value.kmPrecision === precision}
                onChange={() => onChange({ ...value, kmPrecision: precision })}
              />
              {precision === "approximate" ? "About" : "Exactly"}
            </label>
          ))}
        </fieldset>
      </div>
      <p id={hintId} className="text-xs text-muted">
        {prefilled && latest
          ? latestReadingHint(latest, formatAbsoluteTime(latest.measuredAt))
          : "Leave empty if unknown."}
      </p>
      {nearest && date ? (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="nearest-reading">
          <span>{nearestReadingLine(nearest)}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Use ${formatKm(nearest.km)} from the nearest known reading`}
            onClick={() =>
              onChange({
                km: String(nearest.km),
                kmPrecision: nearestReadingUsePrecision(
                  { ...nearest, source: nearest.source },
                  date
                )
              })
            }
          >
            Use
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The odometer review returned by the server, with "Save anyway": readings that disagree, or
 * (M12h) a value far above the last one.
 */
export function ChronologyReview({
  detail,
  pending,
  onConfirm,
  onBack
}: {
  detail: ErrorDetailJson;
  pending: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const lines = [
    detail.review?.before
      ? `A higher reading on an earlier day: ${formatKm(detail.review.before.km)} (${odometerProvenanceLabel(
          detail.review.before.provenance
        )}, ${formatAbsoluteTime(detail.review.before.measuredAt)})`
      : null,
    detail.review?.after
      ? `A lower reading on a later day: ${formatKm(detail.review.after.km)} (${odometerProvenanceLabel(
          detail.review.after.provenance
        )}, ${formatAbsoluteTime(detail.review.after.measuredAt)})`
      : null
  ].filter((line): line is string => line !== null);
  return (
    <div
      role="alert"
      className="space-y-2 rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm"
    >
      {lines.length > 0 ? (
        <>
          <p className="font-medium">This odometer value conflicts with other readings.</p>
          <ul className="list-disc pl-5">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      ) : null}
      {detail.review?.jump ? (
        <p className="font-medium">{odometerJumpQuestion(detail.review.jump)}</p>
      ) : null}
      <p className="text-xs text-muted">
        Check the value. The swap does not add an odometer reading; the km is stored on the usage
        period only.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={onConfirm} disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : "Save anyway"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onBack}>
          Back to edit
        </Button>
      </div>
    </div>
  );
}

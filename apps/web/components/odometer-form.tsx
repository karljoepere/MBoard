"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import {
  odometerJumpQuestion,
  odometerOutcomeMessage,
  odometerRequestBody,
  odometerTimeNow,
  submitOdometerReading,
  type OdometerRequestBody
} from "@/lib/client/odometer-submission";
import type { OdometerJumpJson } from "@/lib/client/maintenance-forms";
import { formatKm } from "@/lib/maintenance-presentation";
import { formatAbsoluteTime } from "@/lib/time-format";
import { cn } from "@/lib/utils";

/**
 * The question about an odometer far above the last reading (M12h), in every form that takes one.
 * Nothing is saved until "Save anyway".
 */
export function OdometerJumpQuestion({
  jump,
  pending,
  onConfirm,
  onBack
}: {
  jump: OdometerJumpJson;
  pending: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid="odometer-jump"
      className="space-y-2 rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm"
    >
      <p className="font-medium">{odometerJumpQuestion(jump)}</p>
      <p className="text-xs text-muted">
        Last reading: {formatKm(jump.lastKm)}, {formatAbsoluteTime(jump.lastMeasuredAt)}.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={pending} aria-busy={pending} onClick={onConfirm}>
          {pending ? "Saving…" : "Save anyway"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onBack}>
          Back to edit
        </Button>
      </div>
    </div>
  );
}

type State =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

/**
 * One odometer reading, in Quick actions and My Garage: the same request, answers and question
 * (M12h). `inline` is My Garage's row, whose time starts empty because it is rendered on the
 * server; the dialog starts with the current time.
 */
export function OdometerForm({
  vehicleId,
  inline = false
}: {
  vehicleId: string;
  inline?: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const [km, setKm] = useState("");
  const [measuredAt, setMeasuredAt] = useState(() => (inline ? "" : odometerTimeNow()));
  const [state, setState] = useState<State>({ kind: "idle" });
  const [question, setQuestion] = useState<{
    jump: OdometerJumpJson;
    body: OdometerRequestBody;
  } | null>(null);
  const pending = state.kind === "pending";

  async function save(body: OdometerRequestBody) {
    setState({ kind: "pending" });
    const result = await submitOdometerReading(vehicleId, body);
    if (!result.ok) {
      setQuestion(result.jump ? { jump: result.jump, body } : null);
      setState(result.jump ? { kind: "idle" } : { kind: "error", message: result.message });
      return;
    }
    setQuestion(null);
    setState({ kind: "success", message: odometerOutcomeMessage(result.outcome) });
    setKm("");
    if (inline) setMeasuredAt("");
    router.refresh();
  }

  return (
    <form
      className={inline ? "mt-3 space-y-3" : "mt-5 space-y-4"}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending || question) return;
        const body = odometerRequestBody(km, measuredAt);
        if (body) void save(body);
        else setState({ kind: "error", message: "Enter the kilometres and the measurement time." });
      }}
    >
      <div
        className={cn(
          inline ? "grid grid-cols-1 gap-3 @xl:grid-cols-[1fr_1fr_auto] @xl:items-end" : "space-y-4"
        )}
      >
        <label className="block min-w-0 text-sm font-medium">
          Kilometres
          <input
            className={fieldClassName}
            name="km"
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            required
            aria-describedby={`${ids}-status`}
            value={km}
            onChange={(event) => {
              setKm(event.target.value);
              setQuestion(null);
            }}
          />
        </label>
        <label className="block min-w-0 text-sm font-medium">
          Measured at
          <input
            className={fieldClassName}
            name="measuredAt"
            type="datetime-local"
            required
            aria-describedby={`${ids}-time`}
            value={measuredAt}
            onChange={(event) => {
              setMeasuredAt(event.target.value);
              setQuestion(null);
            }}
          />
        </label>
        {inline ? (
          <Button type="submit" disabled={pending || question !== null} aria-busy={pending}>
            {pending ? "Saving…" : "Add reading"}
          </Button>
        ) : null}
      </div>
      <p id={`${ids}-time`} className="text-xs text-muted">
        Tallinn time.
      </p>
      <div
        id={`${ids}-status`}
        aria-live="polite"
        className={cn("text-sm", inline ? "empty:hidden" : "min-h-5")}
      >
        {state.kind === "success" ? <p className="text-accent">{state.message}</p> : null}
        {state.kind === "error" ? (
          <p role="alert" className="text-danger">
            {state.message}
          </p>
        ) : null}
      </div>
      {question ? (
        <OdometerJumpQuestion
          jump={question.jump}
          pending={pending}
          onConfirm={() => void save({ ...question.body, confirmJump: true })}
          onBack={() => setQuestion(null)}
        />
      ) : null}
      {inline || question ? null : (
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : "Save reading"}
        </Button>
      )}
    </form>
  );
}

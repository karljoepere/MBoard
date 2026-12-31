"use client";

import { FUEL_CHAINS, fuelGradeLabel, type FuelChain, type FuelGrade } from "@mboard/domain";
import { useId, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { ChainBadge } from "@/components/fuel/chain-badge";
import {
  MutationStatus,
  failedState,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import {
  OTHER_STATION,
  chipsWithCurrent,
  livePricePerLitre,
  refuelBody,
  stationSuggestions,
  type RefuelDraft,
  type StationOption
} from "@/lib/client/fuel-forms";
import { newIdempotencyKey, sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import { emptyRefuelDraft, type RefuelFormProps } from "@/lib/fuel-context";
import { cn } from "@/lib/utils";

const chipClassName =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-border bg-surface/70 px-3 py-1.5 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent/10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring";

function stationLabel(station: StationOption): string {
  return station.chain === "other"
    ? station.location
    : `${FUEL_CHAINS.find((entry) => entry.key === station.chain)?.label ?? ""} ${station.location}`;
}

/**
 * Add or edit a refuel (M7). Field order: Station → Grade → Litres → Total paid → Date and time.
 * The price per litre appears as soon as litres and total are valid. A new chain + location
 * creates the station on save; creates are idempotent per dialog session.
 */
export function RefuelForm({
  context,
  initial,
  onSaved
}: {
  context: RefuelFormProps;
  initial?: { id: string; draft: RefuelDraft; station: StationOption };
  onSaved: (message: string) => void;
}) {
  const [draft, setDraft] = useState<RefuelDraft>(initial?.draft ?? emptyRefuelDraft(context));
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [idempotencyKey] = useState(newIdempotencyKey);
  const ids = useId();
  const pending = state.kind === "pending";
  const options = context.options;
  if (!options.supported) return null;
  const chips = chipsWithCurrent(context.chips, initial?.station ?? null);
  const other = draft.station === OTHER_STATION;
  const suggestions = other
    ? stationSuggestions(context.stations, draft.chain, draft.location).filter(
        (station) => station.location.toLowerCase() !== draft.location.trim().toLowerCase()
      )
    : [];
  const price = livePricePerLitre(draft.litres, draft.total);
  const statusId = `${ids}-status`;
  const priceId = `${ids}-price`;

  return (
    <form
      className="mt-5 space-y-5"
      aria-describedby={statusId}
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const body = refuelBody(draft);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        setState({ kind: "pending" });
        const result = initial
          ? await sendJson(vehicleApiPath(context.vehicleId, "refuels", initial.id), "PATCH", {
              ...body.value,
              updatedAt: draft.updatedAt
            })
          : await sendJson(vehicleApiPath(context.vehicleId, "refuels"), "POST", {
              ...body.value,
              idempotencyKey
            });
        if (!result.ok) {
          setState(failedState(result));
          return;
        }
        setState({ kind: "idle" });
        onSaved(
          initial
            ? "Refuel updated."
            : result.duplicate
              ? "This refuel was already recorded."
              : "Refuel recorded."
        );
      }}
    >
      <fieldset className="min-w-0">
        <legend className="text-sm font-medium">Station</legend>
        <div className="mt-2 flex flex-wrap gap-2" data-testid="station-chips">
          {chips.map((station) => (
            <label key={station.id} className={chipClassName}>
              <input
                type="radio"
                name={`${ids}-station`}
                className="sr-only"
                value={station.id}
                checked={draft.station === station.id}
                onChange={() => setDraft({ ...draft, station: station.id })}
              />
              <ChainBadge chain={station.chain} className="size-6 text-[9px]" decorative />
              <span className="min-w-0 break-words">{stationLabel(station)}</span>
            </label>
          ))}
          <label className={chipClassName}>
            <input
              type="radio"
              name={`${ids}-station`}
              className="sr-only"
              value={OTHER_STATION}
              checked={other}
              onChange={() => setDraft({ ...draft, station: OTHER_STATION })}
            />
            <span>{chips.length === 0 ? "New station" : "Other station…"}</span>
          </label>
        </div>
        {other ? (
          <div className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="other-station">
            <label className="block text-sm font-medium">
              Chain
              <select
                className={fieldClassName}
                value={draft.chain}
                required
                onChange={(event) =>
                  setDraft({ ...draft, chain: event.target.value as FuelChain | "" })
                }
              >
                <option value="">Choose a chain</option>
                {FUEL_CHAINS.map((chain) => (
                  <option key={chain.key} value={chain.key}>
                    {chain.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium">
              Location
              <input
                className={fieldClassName}
                maxLength={60}
                required
                autoComplete="off"
                aria-describedby={`${ids}-location-hint`}
                value={draft.location}
                onChange={(event) => setDraft({ ...draft, location: event.target.value })}
              />
              <span
                id={`${ids}-location-hint`}
                className="mt-1 block text-xs font-normal text-muted"
              >
                For example the street or area. A new location adds the station.
              </span>
            </label>
            {suggestions.length > 0 ? (
              <div className="sm:col-span-2">
                <p className="text-xs text-muted" id={`${ids}-suggestions`}>
                  Your stations of this chain
                </p>
                <ul aria-labelledby={`${ids}-suggestions`} className="mt-1 flex flex-wrap gap-2">
                  {suggestions.map((station) => (
                    <li key={station.id}>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setDraft({ ...draft, location: station.location })}
                      >
                        {station.location}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </fieldset>

      <fieldset className="min-w-0">
        <legend className="text-sm font-medium">Grade</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {options.grades.map((grade: FuelGrade) => (
            <label key={grade} className={cn(chipClassName, "min-w-16 justify-center")}>
              <input
                type="radio"
                name={`${ids}-grade`}
                className="sr-only"
                value={grade}
                checked={draft.grade === grade}
                onChange={() => setDraft({ ...draft, grade })}
              />
              <span className="font-semibold">{fuelGradeLabel(grade)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          Litres
          <input
            className={fieldClassName}
            name="litres"
            inputMode="decimal"
            autoComplete="off"
            required
            aria-describedby={priceId}
            value={draft.litres}
            onChange={(event) => setDraft({ ...draft, litres: event.target.value })}
          />
        </label>
        <label className="block text-sm font-medium">
          Total paid (EUR)
          <input
            className={fieldClassName}
            name="total"
            inputMode="decimal"
            autoComplete="off"
            required
            aria-describedby={priceId}
            value={draft.total}
            onChange={(event) => setDraft({ ...draft, total: event.target.value })}
          />
        </label>
      </div>
      <p id={priceId} aria-live="polite" className="min-h-5 text-sm" data-testid="live-price">
        {price ? (
          <>
            <span className="text-muted">Price paid </span>
            <span className="font-semibold tabular-nums">{price}</span>
          </>
        ) : (
          <span className="text-muted">The price per litre appears once both are entered.</span>
        )}
      </p>

      <label className="block text-sm font-medium">
        Date and time
        <input
          className={fieldClassName}
          name="refuelledAt"
          type="datetime-local"
          required
          aria-describedby={`${ids}-time-hint`}
          value={draft.refuelledAt}
          onChange={(event) => setDraft({ ...draft, refuelledAt: event.target.value })}
        />
        <span id={`${ids}-time-hint`} className="mt-1 block text-xs font-normal text-muted">
          Tallinn time.
        </span>
      </label>

      <MutationStatus id={statusId} state={state} />
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : initial ? "Save changes" : "Save refuel"}
      </Button>
    </form>
  );
}

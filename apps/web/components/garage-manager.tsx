"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  ConfirmSheet,
  MutationStatus,
  failedState,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { OdometerForm } from "@/components/odometer-form";
import { RowMenu, focusRowMenu } from "@/components/row-menu";
import {
  VehicleImageStrip,
  type VehicleStripImage
} from "@/components/settings/vehicle-image-strip";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import { useReturnFocus } from "@/lib/client/return-focus";
import { useHydrated } from "@/lib/client/use-hydrated";
import { vehicleUpdateOutcome } from "@/lib/client/vehicle-update";
import { cn } from "@/lib/utils";

type Vehicle = {
  id: string;
  registrationNumber: string | null;
  vin: string | null;
  model: string;
  chassis: string | null;
  modelYear: number | null;
  engine: string | null;
  fuelType: "gasoline" | "diesel" | "electric" | "hybrid" | "other" | null;
  preferredFuelGrade: string | null;
  fuelTankLiters: string | null;
  acquiredOn: string | null;
  acquisitionKm: number | null;
  acquisitionPriceEurCents: number | null;
  archivedAt: string | null;
  /** BMW-verified VIN (any personal link row); shown read-only. The server lock stays authoritative. */
  vinLocked: boolean;
  /** The factory vehicle image, or null. */
  image: VehicleStripImage | null;
  updatedAt: string;
};

type VehicleFieldValues = Omit<Vehicle, "id" | "archivedAt" | "vinLocked" | "image" | "updatedAt">;

type Reading = {
  id: string;
  km: number;
  measuredAt: string;
  reviewStatus: "accepted" | "needs_review" | "rejected";
  provenance: "manual" | "bmw";
  /** When the reading was marked as wrong. */
  rejectedAt: string | null;
};

const emptyVehicle = {
  registrationNumber: null,
  vin: null,
  model: "",
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: null,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
} satisfies VehicleFieldValues;

function optionalText(form: FormData, name: string): string | null {
  const value = String(form.get(name) ?? "").trim();
  return value ? value : null;
}

function optionalNumber(form: FormData, name: string): number | null {
  const value = optionalText(form, name);
  return value === null ? null : Number(value);
}

function vehiclePayload(form: FormData) {
  const priceEur = optionalNumber(form, "acquisitionPriceEur");
  return {
    registrationNumber: optionalText(form, "registrationNumber"),
    vin: optionalText(form, "vin"),
    model: String(form.get("model") ?? "").trim(),
    chassis: optionalText(form, "chassis"),
    modelYear: optionalNumber(form, "modelYear"),
    engine: optionalText(form, "engine"),
    fuelType: optionalText(form, "fuelType"),
    preferredFuelGrade: optionalText(form, "preferredFuelGrade"),
    fuelTankLiters: optionalNumber(form, "fuelTankLiters"),
    acquiredOn: optionalText(form, "acquiredOn"),
    acquisitionKm: optionalNumber(form, "acquisitionKm"),
    acquisitionPriceEurCents: priceEur === null ? null : Math.round(priceEur * 100)
  };
}

type VehiclePayload = ReturnType<typeof vehiclePayload>;

function VehicleFields({
  vehicle = emptyVehicle,
  vinLocked = false,
  idPrefix = "new-vehicle"
}: {
  vehicle?: VehicleFieldValues;
  vinLocked?: boolean;
  idPrefix?: string;
}) {
  const vinNoteId = `${idPrefix}-vin-locked-note`;
  return (
    <div className="grid gap-4 @md:grid-cols-2">
      <label className="block text-sm font-medium">
        Model *
        <input
          className={fieldClassName}
          name="model"
          defaultValue={vehicle.model}
          maxLength={120}
          required
        />
      </label>
      <label className="block text-sm font-medium">
        Registration number
        <input
          className={fieldClassName}
          name="registrationNumber"
          defaultValue={vehicle.registrationNumber ?? ""}
          maxLength={32}
        />
      </label>
      {vinLocked ? (
        <div>
          <label className="block text-sm font-medium">
            Private VIN
            {/* Read-only (not disabled), so the unchanged VIN is still submitted with the form. */}
            <input
              className={`${fieldClassName} cursor-default opacity-80`}
              name="vin"
              defaultValue={vehicle.vin ?? ""}
              readOnly
              aria-describedby={vinNoteId}
              data-testid="vin-locked"
            />
          </label>
          <p id={vinNoteId} className="mt-1 text-xs text-muted">
            Verified by BMW — to track a different car, add it as a new vehicle.
          </p>
        </div>
      ) : (
        <label className="block text-sm font-medium">
          Private VIN
          <input
            className={fieldClassName}
            name="vin"
            defaultValue={vehicle.vin ?? ""}
            minLength={17}
            maxLength={17}
            autoCapitalize="characters"
          />
        </label>
      )}
      <label className="block text-sm font-medium">
        Chassis / generation
        <input
          className={fieldClassName}
          name="chassis"
          defaultValue={vehicle.chassis ?? ""}
          maxLength={40}
        />
      </label>
      <label className="block text-sm font-medium">
        Model year
        <input
          className={fieldClassName}
          name="modelYear"
          type="number"
          min={1886}
          max={2200}
          defaultValue={vehicle.modelYear ?? ""}
        />
      </label>
      <label className="block text-sm font-medium">
        Engine
        <input
          className={fieldClassName}
          name="engine"
          defaultValue={vehicle.engine ?? ""}
          maxLength={80}
        />
      </label>
      <label className="block text-sm font-medium">
        Fuel type
        <select className={fieldClassName} name="fuelType" defaultValue={vehicle.fuelType ?? ""}>
          <option value="">Unknown</option>
          <option value="gasoline">Gasoline</option>
          <option value="diesel">Diesel</option>
          <option value="electric">Electric</option>
          <option value="hybrid">Hybrid</option>
          <option value="other">Other</option>
        </select>
      </label>
      <label className="block text-sm font-medium">
        Preferred fuel grade
        <input
          className={fieldClassName}
          name="preferredFuelGrade"
          defaultValue={vehicle.preferredFuelGrade ?? ""}
          maxLength={40}
        />
      </label>
      <label className="block text-sm font-medium">
        Tank capacity (L)
        <input
          className={fieldClassName}
          name="fuelTankLiters"
          type="number"
          min="0.01"
          max="9999.99"
          step="0.01"
          defaultValue={vehicle.fuelTankLiters ?? ""}
        />
      </label>
      <label className="block text-sm font-medium">
        Acquisition date
        <input
          className={fieldClassName}
          name="acquiredOn"
          type="date"
          defaultValue={vehicle.acquiredOn ?? ""}
        />
      </label>
      <label className="block text-sm font-medium">
        Acquisition mileage (km)
        <input
          className={fieldClassName}
          name="acquisitionKm"
          type="number"
          min="0"
          step="1"
          defaultValue={vehicle.acquisitionKm ?? ""}
        />
      </label>
      <label className="block text-sm font-medium">
        Acquisition price (EUR)
        <input
          className={fieldClassName}
          name="acquisitionPriceEur"
          type="number"
          min="0"
          step="0.01"
          defaultValue={
            vehicle.acquisitionPriceEurCents === null
              ? ""
              : (vehicle.acquisitionPriceEurCents / 100).toFixed(2)
          }
        />
      </label>
    </div>
  );
}

/**
 * "Add vehicle" (M5d): a disclosure button that opens the add form inline, below the owner's
 * vehicles. Closed by default and after a successful add. Opening moves focus to the first field;
 * Cancel or Escape closes it and returns focus to the button. With an empty garage the button is
 * the page's primary action.
 */
function AddVehicleSection({
  prominent,
  pending,
  onSubmit
}: {
  prominent: boolean;
  pending: boolean;
  onSubmit: (payload: VehiclePayload) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const toggled = useRef<"open" | "close" | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const formId = useId();
  // Until hydration a click could not open the form, so the button is not yet operable.
  const hydrated = useHydrated();

  useEffect(() => {
    const action = toggled.current;
    toggled.current = null;
    if (action === "open" && open)
      formRef.current?.querySelector<HTMLInputElement>('input[name="model"]')?.focus();
    if (action === "close" && !open) buttonRef.current?.focus();
  }, [open]);

  function close() {
    toggled.current = "close";
    setOpen(false);
  }

  return (
    <section aria-label="Add vehicle" data-testid="add-vehicle">
      <Button
        ref={buttonRef}
        type="button"
        variant={prominent ? "default" : "outline"}
        className="w-full md:w-auto"
        aria-expanded={open}
        aria-controls={formId}
        disabled={!hydrated}
        onClick={() => {
          toggled.current = open ? "close" : "open";
          setOpen((current) => !current);
        }}
      >
        <Plus className="size-4" aria-hidden="true" />
        Add vehicle
      </Button>
      <Card id={formId} hidden={!open} className="mt-3">
        <CardHeader>
          <div>
            <h3 className="text-lg font-semibold">New vehicle</h3>
            <p className="mt-1 text-sm text-muted">
              Model is required. Other unknown values stay unknown.
            </p>
          </div>
        </CardHeader>
        <CardContent>
          <form
            ref={formRef}
            aria-label="New vehicle"
            className="space-y-4"
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              close();
            }}
            onSubmit={async (event) => {
              event.preventDefault();
              const formElement = event.currentTarget;
              if (await onSubmit(vehiclePayload(new FormData(formElement)))) {
                formElement.reset();
                close();
              }
            }}
          >
            <VehicleFields />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                Save new vehicle
              </Button>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </section>
  );
}

/** Readings shown before "Show all (n)" (M12c: BMW adds one after every drive). */
const ODOMETER_HISTORY_SHOWN = 10;

const readingTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Tallinn"
});

const readingDateFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeZone: "Europe/Tallinn"
});

/** What a correction changed (M12h): the reading itself and the set-aside ones that fit now. */
function reviewMessage(action: "reject" | "restore", status: string, accepted: number): string {
  const first =
    action === "reject"
      ? "Reading marked as wrong. It isn't used any more."
      : status === "needs_review"
        ? "Reading restored, but it conflicts with other readings, so it isn't used."
        : "Reading restored.";
  if (accepted === 0) return first;
  return `${first} ${accepted} set-aside ${accepted === 1 ? "reading is" : "readings are"} used now.`;
}

/** The row's menu, "Mark as wrong" or "Restore", with the question first. Nothing is deleted. */
function ReadingMenu({
  vehicleId,
  reading,
  onDone
}: {
  vehicleId: string;
  reading: Reading;
  onDone: (message: string) => void;
}) {
  const rejected = reading.reviewStatus === "rejected";
  const action = rejected ? "restore" : "reject";
  const menuKey = `reading-${reading.id}`;
  const [asking, setAsking] = useState(false);
  const km = `${new Intl.NumberFormat("en-GB").format(reading.km)} km`;
  const time = readingTimeFormatter.format(new Date(reading.measuredAt));
  return (
    <>
      <RowMenu
        menuKey={menuKey}
        accessibleName={`Actions for ${km}, ${time}`}
        menuLabel={`${km}, ${time}`}
        items={[{ label: rejected ? "Restore" : "Mark as wrong", onSelect: () => setAsking(true) }]}
      />
      <ConfirmSheet
        open={asking}
        onOpenChange={setAsking}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusRowMenu(menuKey);
        }}
        title={rejected ? "Restore this reading?" : "Mark this reading as wrong?"}
        description={
          rejected ? (
            <p>
              {km} of {time} is used again if it fits the other readings.
            </p>
          ) : (
            <p>
              {km} of {time} stays in the history but isn&apos;t used any more. Readings that were
              set aside because of it are checked again. You can restore it later.
            </p>
          )
        }
        confirmLabel={rejected ? "Restore reading" : "Mark as wrong"}
        destructive={!rejected}
        onConfirm={async () => {
          const result = await sendJson<{ reviewStatus: string }>(
            vehicleApiPath(vehicleId, "odometer-readings", reading.id),
            "PATCH",
            { action }
          );
          if (!result.ok) return result;
          onDone(
            reviewMessage(action, result.data.reviewStatus, Number(result.meta.accepted ?? 0))
          );
          return { ok: true };
        }}
      />
    </>
  );
}

/**
 * The newest readings first (the server's order), the first ten with the rest one press away; the
 * full list stays on the page (M12c, owner's site sweep).
 */
function OdometerHistory({
  vehicleId,
  readings,
  editable,
  onReviewed
}: {
  vehicleId: string;
  readings: Reading[];
  /** An archived vehicle's history is read-only. */
  editable: boolean;
  onReviewed: (message: string) => void;
}) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  if (readings.length === 0)
    return <p className="mt-2 text-sm text-muted">No readings recorded.</p>;
  const shown = all ? readings : readings.slice(0, ODOMETER_HISTORY_SHOWN);
  return (
    <>
      <ul
        ref={list}
        className="mt-2 divide-y divide-border rounded-xl border border-border"
        data-testid="odometer-history"
      >
        {shown.map((reading, index) => (
          <li
            key={reading.id}
            tabIndex={index === ODOMETER_HISTORY_SHOWN ? -1 : undefined}
            data-first-revealed={index === ODOMETER_HISTORY_SHOWN ? "true" : undefined}
            className={cn(
              "flex min-w-0 items-center gap-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              editable ? "py-1 pl-3 pr-1" : "p-3"
            )}
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1">
              <span
                className={reading.reviewStatus === "rejected" ? "text-muted line-through" : ""}
              >
                {new Intl.NumberFormat("en-GB").format(reading.km)} km
              </span>
              <span className="text-muted">
                {readingTimeFormatter.format(new Date(reading.measuredAt))}
              </span>
              <span className="text-muted">{odometerProvenanceLabel(reading.provenance)}</span>
              {reading.reviewStatus === "needs_review" ? (
                <span className="text-warning">Needs chronological review</span>
              ) : null}
              {reading.reviewStatus === "rejected" ? (
                <span className="text-muted">
                  Marked as wrong
                  {reading.rejectedAt
                    ? ` on ${readingDateFormatter.format(new Date(reading.rejectedAt))}`
                    : ""}
                </span>
              ) : null}
            </div>
            {editable ? (
              <ReadingMenu vehicleId={vehicleId} reading={reading} onDone={onReviewed} />
            ) : null}
          </li>
        ))}
      </ul>
      {!all && readings.length > ODOMETER_HISTORY_SHOWN ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => {
            setAll(true);
            // The button disappears, so the keyboard goes on from the first revealed reading.
            requestAnimationFrame(() =>
              list.current?.querySelector<HTMLElement>('[data-first-revealed="true"]')?.focus()
            );
          }}
        >
          Show all ({readings.length})
        </Button>
      ) : null}
    </>
  );
}

/**
 * The edit form of one vehicle. It keeps the version that its fields were filled from, so a change
 * made elsewhere meanwhile is reported and not overwritten (M12h).
 */
function EditVehicleForm({
  vehicle,
  pending,
  onSubmit
}: {
  vehicle: Vehicle;
  pending: boolean;
  onSubmit: (
    payload: VehiclePayload,
    updatedAt: string,
    saveButton: HTMLButtonElement | null
  ) => void;
}) {
  const [updatedAt] = useState(vehicle.updatedAt);
  const saveButton = useRef<HTMLButtonElement>(null);
  return (
    <form
      className="space-y-4 pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(vehiclePayload(new FormData(event.currentTarget)), updatedAt, saveButton.current);
      }}
    >
      <VehicleFields
        vehicle={vehicle}
        vinLocked={vehicle.vinLocked}
        idPrefix={`vehicle-${vehicle.id}`}
      />
      <Button ref={saveButton} type="submit" disabled={pending}>
        Save vehicle
      </Button>
    </form>
  );
}

export function GarageManager({
  vehicles,
  selectedId,
  readings
}: {
  vehicles: Vehicle[];
  selectedId: string | null;
  readings: Record<string, Reading[]>;
}) {
  const router = useRouter();
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  /** The versions of vehicles saved here, newer than the ones their forms were opened with. */
  const savedVersions = useRef(new Map<string, string>());
  const [vinCorrection, setVinCorrection] = useState<{
    vehicleId: string;
    payload: VehiclePayload;
    updatedAt: string;
  } | null>(null);

  const { trigger: vinTrigger, onCloseAutoFocus: onVinCloseAutoFocus } = useReturnFocus(
    vinCorrection !== null
  );

  async function saveVehicle(
    vehicleId: string,
    payload: VehiclePayload,
    updatedAt: string,
    confirmVinCorrection: boolean
  ) {
    setState({ kind: "pending" });
    const outcome = vehicleUpdateOutcome(
      await sendJson<{ updatedAt: string }>(vehicleApiPath(vehicleId), "PATCH", {
        ...payload,
        updatedAt,
        ...(confirmVinCorrection ? { confirmVinCorrection: true } : {})
      })
    );
    if (outcome.kind === "confirmation_required") {
      setVinCorrection({ vehicleId, payload, updatedAt });
      setState({ kind: "idle" });
      return;
    }
    setVinCorrection(null);
    if (outcome.kind === "failed") {
      setState(failedState(outcome));
      return;
    }
    savedVersions.current.set(vehicleId, outcome.updatedAt);
    setState({ kind: "success", message: "Saved successfully." });
    router.refresh();
  }

  async function mutate(url: string, body?: unknown, message = "Saved successfully.") {
    setState({ kind: "pending" });
    const result = await sendJson(url, "POST", body);
    if (!result.ok) {
      setState(failedState(result));
      return false;
    }
    setState({ kind: "success", message });
    router.refresh();
    return true;
  }

  function renderVehicle(vehicle: Vehicle) {
    const archived = vehicle.archivedAt !== null;
    return (
      <Card key={vehicle.id}>
        <CardHeader>
          <div className="min-w-0">
            {vehicle.image ? (
              <div className="mb-3">
                <VehicleImageStrip image={vehicle.image} />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 break-words text-lg font-semibold">{vehicle.model}</h3>
              {selectedId === vehicle.id ? (
                <span className="rounded-full border border-accent/30 px-2 py-1 text-xs text-accent">
                  Selected
                </span>
              ) : null}
              {archived ? (
                <span className="rounded-full border border-border px-2 py-1 text-xs text-muted">
                  Archived
                </span>
              ) : null}
            </div>
            <p className="mt-1 break-words text-sm text-muted">
              {[vehicle.chassis, vehicle.modelYear, vehicle.engine].filter(Boolean).join(" · ") ||
                "Identity details not recorded"}
            </p>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {!archived ? (
            <div className="flex flex-wrap gap-2">
              {selectedId !== vehicle.id ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void mutate(vehicleApiPath(vehicle.id, "select"))}
                >
                  Select vehicle
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  if (
                    window.confirm(
                      "Archive this vehicle? It disappears from the dashboard until you restore it. History is kept."
                    )
                  ) {
                    // Restoring opens a new edit form with the version of then.
                    savedVersions.current.delete(vehicle.id);
                    void mutate(vehicleApiPath(vehicle.id, "archive"));
                  }
                }}
              >
                Archive
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  void mutate(vehicleApiPath(vehicle.id, "restore"), undefined, "Vehicle restored.")
                }
              >
                Restore vehicle
              </Button>
              <p className="text-xs text-muted">
                It returns to the dashboard with its whole history. A BMW connection needs a new
                sign-in.
              </p>
            </div>
          )}
          {!archived ? (
            <details>
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-accent">
                Edit vehicle information
              </summary>
              <EditVehicleForm
                vehicle={vehicle}
                pending={pending}
                onSubmit={(payload, updatedAt, saveButton) => {
                  // The question about the VIN can follow; it returns to this button.
                  vinTrigger.current = saveButton;
                  void saveVehicle(
                    vehicle.id,
                    payload,
                    savedVersions.current.get(vehicle.id) ?? updatedAt,
                    false
                  );
                }}
              />
            </details>
          ) : null}
          {!archived ? (
            <section>
              <h4 className="font-semibold">Manual odometer</h4>
              <OdometerForm vehicleId={vehicle.id} inline />
            </section>
          ) : null}
          <section>
            <h4 className="font-semibold">Odometer history</h4>
            <OdometerHistory
              vehicleId={vehicle.id}
              readings={readings[vehicle.id] ?? []}
              editable={!archived}
              onReviewed={(text) => {
                setState({ kind: "success", message: text });
                router.refresh();
              }}
            />
          </section>
        </CardContent>
      </Card>
    );
  }

  // The selected vehicle first, then the other active vehicles, then archived ones (M5d).
  const ordered = [...vehicles].sort(
    (a, b) =>
      Number(b.id === selectedId) - Number(a.id === selectedId) ||
      Number(a.archivedAt !== null) - Number(b.archivedAt !== null)
  );
  const active = ordered.filter((vehicle) => vehicle.archivedAt === null);
  const archived = ordered.filter((vehicle) => vehicle.archivedAt !== null);

  return (
    <div className="space-y-4">
      {vehicles.length === 0 ? (
        <Card data-testid="garage-empty">
          <CardHeader>
            <div>
              <h3 className="text-lg font-semibold">No vehicles yet</h3>
              <p className="mt-1 text-sm text-muted">
                Add your car to start tracking it. Only the model is required; anything you do not
                know yet stays unknown. BMW connectivity is not required.
              </p>
            </div>
          </CardHeader>
        </Card>
      ) : null}
      {active.map(renderVehicle)}
      <AddVehicleSection
        prominent={vehicles.length === 0}
        pending={pending}
        onSubmit={(payload) => mutate("/api/v1/vehicles", payload)}
      />
      <MutationStatus id="garage-status" state={state} />
      {archived.map(renderVehicle)}
      <Sheet
        open={vinCorrection !== null}
        onOpenChange={(open) => (open ? undefined : setVinCorrection(null))}
      >
        <SheetContent
          role="alertdialog"
          className="md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:w-[min(32rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-3xl md:pb-5"
          onCloseAutoFocus={onVinCloseAutoFocus}
        >
          <SheetTitle>Correct the VIN of this car?</SheetTitle>
          <SheetDescription asChild>
            <div className="mt-1 space-y-2 text-sm text-muted">
              <p>
                Only correct the VIN when it was entered wrongly for this same car. Its maintenance,
                expense and odometer history stay with it.
              </p>
              <p className="font-medium text-foreground">
                To track a different car, add it as a new vehicle instead, so the histories of two
                cars never mix.
              </p>
            </div>
          </SheetDescription>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={pending}
              aria-busy={pending}
              onClick={() => {
                if (vinCorrection)
                  void saveVehicle(
                    vinCorrection.vehicleId,
                    vinCorrection.payload,
                    vinCorrection.updatedAt,
                    true
                  );
              }}
            >
              {pending ? "Saving…" : "Correct VIN for the same car"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setVinCorrection(null)}
            >
              Cancel
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { VehicleImageStrip } from "@/components/settings/vehicle-image-strip";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { odometerProvenanceLabel } from "@/lib/client/odometer-provenance";
import { odometerRequestBody } from "@/lib/client/odometer-submission";
import { useHydrated } from "@/lib/client/use-hydrated";
import { vehicleUpdateOutcome, VIN_LOCKED_UI_MESSAGE } from "@/lib/client/vehicle-update";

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
  imageSrc: string | null;
};

type VehicleFieldValues = Omit<Vehicle, "id" | "archivedAt" | "vinLocked" | "imageSrc">;

type Reading = {
  id: string;
  km: number;
  measuredAt: string;
  reviewStatus: "accepted" | "needs_review";
  provenance: "manual" | "bmw";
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
  onSubmit: (payload: ReturnType<typeof vehiclePayload>) => Promise<boolean>;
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

/**
 * The newest readings first (the server's order), the first ten with the rest one press away; the
 * full list stays on the page (M12c, owner's site sweep).
 */
function OdometerHistory({ readings }: { readings: Reading[] }) {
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
            className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span>{new Intl.NumberFormat("en-GB").format(reading.km)} km</span>
            <span className="text-muted">
              {readingTimeFormatter.format(new Date(reading.measuredAt))}
            </span>
            <span className="text-muted">{odometerProvenanceLabel(reading.provenance)}</span>
            {reading.reviewStatus === "needs_review" ? (
              <span className="text-warning">Needs chronological review</span>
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
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [vinCorrection, setVinCorrection] = useState<{
    vehicleId: string;
    payload: ReturnType<typeof vehiclePayload>;
  } | null>(null);

  async function saveVehicle(
    vehicleId: string,
    payload: ReturnType<typeof vehiclePayload>,
    confirmVinCorrection: boolean
  ) {
    setPending(true);
    setError(undefined);
    setMessage(undefined);
    const response = await fetch(`/api/v1/vehicles/${vehicleId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        confirmVinCorrection ? { ...payload, confirmVinCorrection: true } : payload
      )
    }).catch(() => null);
    setPending(false);
    const outcome = await vehicleUpdateOutcome(response);
    if (outcome === "saved") {
      setVinCorrection(null);
      setMessage("Saved successfully.");
      router.refresh();
    } else if (outcome === "confirmation_required") setVinCorrection({ vehicleId, payload });
    else if (outcome === "vin_locked") {
      setVinCorrection(null);
      setError(VIN_LOCKED_UI_MESSAGE);
    } else {
      setVinCorrection(null);
      setError("The change could not be saved. Check the fields and try again.");
    }
  }

  async function mutate(url: string, method: string, body?: unknown) {
    setPending(true);
    setError(undefined);
    setMessage(undefined);
    const response = await fetch(url, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    });
    setPending(false);
    if (!response.ok) {
      setError("The change could not be saved. Check the fields and try again.");
      return false;
    }
    setMessage("Saved successfully.");
    router.refresh();
    return true;
  }

  function renderVehicle(vehicle: Vehicle) {
    const archived = vehicle.archivedAt !== null;
    return (
      <Card key={vehicle.id} className={archived ? "opacity-75" : undefined}>
        <CardHeader>
          <div className="min-w-0">
            {vehicle.imageSrc ? (
              <div className="mb-3">
                <VehicleImageStrip src={vehicle.imageSrc} />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-semibold">{vehicle.model}</h3>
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
            <p className="mt-1 text-sm text-muted">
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
                  onClick={() => mutate(`/api/v1/vehicles/${vehicle.id}/select`, "POST")}
                >
                  Select vehicle
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  if (window.confirm("Archive this vehicle? History will be preserved."))
                    void mutate(`/api/v1/vehicles/${vehicle.id}/archive`, "POST");
                }}
              >
                Archive
              </Button>
            </div>
          ) : null}
          {!archived ? (
            <details>
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-accent">
                Edit vehicle information
              </summary>
              <form
                className="space-y-4 pt-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveVehicle(
                    vehicle.id,
                    vehiclePayload(new FormData(event.currentTarget)),
                    false
                  );
                }}
              >
                <VehicleFields
                  vehicle={vehicle}
                  vinLocked={vehicle.vinLocked}
                  idPrefix={`vehicle-${vehicle.id}`}
                />
                <Button type="submit" disabled={pending}>
                  Save vehicle
                </Button>
              </form>
            </details>
          ) : null}
          {!archived ? (
            <section>
              <h4 className="font-semibold">Manual odometer</h4>
              <form
                className="mt-3 grid grid-cols-1 gap-3 @xl:grid-cols-[1fr_1fr_auto]"
                onSubmit={async (event) => {
                  event.preventDefault();
                  const formElement = event.currentTarget;
                  const form = new FormData(formElement);
                  const body = odometerRequestBody(
                    String(form.get("km") ?? ""),
                    String(form.get("measuredAt") ?? "")
                  );
                  if (!body) {
                    setMessage(undefined);
                    setError("The change could not be saved. Check the fields and try again.");
                    return;
                  }
                  if (
                    await mutate(`/api/v1/vehicles/${vehicle.id}/odometer-readings`, "POST", body)
                  )
                    formElement.reset();
                }}
              >
                <label className="min-w-0 text-sm font-medium">
                  Kilometres
                  <input
                    className={fieldClassName}
                    name="km"
                    type="number"
                    min="0"
                    step="1"
                    required
                  />
                </label>
                <label className="min-w-0 text-sm font-medium">
                  Measured at
                  <input
                    className={fieldClassName}
                    name="measuredAt"
                    type="datetime-local"
                    required
                  />
                </label>
                <Button className="self-end" type="submit" disabled={pending}>
                  Add reading
                </Button>
              </form>
            </section>
          ) : null}
          <section>
            <h4 className="font-semibold">Odometer history</h4>
            <OdometerHistory readings={readings[vehicle.id] ?? []} />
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
        onSubmit={(payload) => mutate("/api/v1/vehicles", "POST", payload)}
      />
      <div aria-live="polite">
        {message ? <p className="text-sm text-accent">{message}</p> : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
      {archived.map(renderVehicle)}
      <Sheet
        open={vinCorrection !== null}
        onOpenChange={(open) => (open ? undefined : setVinCorrection(null))}
      >
        <SheetContent
          role="alertdialog"
          className="md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:w-[min(32rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-3xl md:pb-5"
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
                  void saveVehicle(vinCorrection.vehicleId, vinCorrection.payload, true);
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

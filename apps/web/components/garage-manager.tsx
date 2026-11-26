"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

type Vehicle = {
  id: string;
  nickname: string;
  registrationNumber: string | null;
  vin: string | null;
  model: string | null;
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
};

type Reading = {
  id: string;
  km: number;
  measuredAt: string;
  reviewStatus: "accepted" | "needs_review";
  provenance: "manual" | "bmw";
};

const emptyVehicle = {
  nickname: "",
  registrationNumber: null,
  vin: null,
  model: null,
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: null,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
} satisfies Omit<Vehicle, "id" | "archivedAt">;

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
    nickname: String(form.get("nickname") ?? "").trim(),
    registrationNumber: optionalText(form, "registrationNumber"),
    vin: optionalText(form, "vin"),
    model: optionalText(form, "model"),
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
  vehicle = emptyVehicle
}: {
  vehicle?: Omit<Vehicle, "id" | "archivedAt">;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="block text-sm font-medium">
        Nickname *
        <input
          className={fieldClassName}
          name="nickname"
          defaultValue={vehicle.nickname}
          maxLength={80}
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
      <label className="block text-sm font-medium">
        Model
        <input
          className={fieldClassName}
          name="model"
          defaultValue={vehicle.model ?? ""}
          maxLength={120}
        />
      </label>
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

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div>
            <h2 className="text-lg font-semibold">Add vehicle</h2>
            <p className="mt-1 text-sm text-muted">
              Only a nickname is required. Unknown values stay unknown.
            </p>
          </div>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              const formElement = event.currentTarget;
              if (
                await mutate("/api/v1/vehicles", "POST", vehiclePayload(new FormData(formElement)))
              )
                formElement.reset();
            }}
          >
            <VehicleFields />
            <Button type="submit" disabled={pending}>
              Add vehicle
            </Button>
          </form>
        </CardContent>
      </Card>
      <div aria-live="polite">
        {message ? <p className="text-sm text-accent">{message}</p> : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
      {vehicles.length === 0 ? (
        <Card>
          <CardContent className="p-5 text-sm text-muted">No vehicles have been added.</CardContent>
        </Card>
      ) : null}
      {vehicles.map((vehicle) => {
        const archived = vehicle.archivedAt !== null;
        return (
          <Card key={vehicle.id} className={archived ? "opacity-75" : undefined}>
            <CardHeader>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-semibold">{vehicle.nickname}</h3>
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
                  {[vehicle.model, vehicle.chassis, vehicle.modelYear]
                    .filter(Boolean)
                    .join(" · ") || "Identity details not recorded"}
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
                        void mutate(`/api/v1/vehicles/${vehicle.id}`, "DELETE");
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
                      void mutate(
                        `/api/v1/vehicles/${vehicle.id}`,
                        "PATCH",
                        vehiclePayload(new FormData(event.currentTarget))
                      );
                    }}
                  >
                    <VehicleFields vehicle={vehicle} />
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
                    className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      const formElement = event.currentTarget;
                      const form = new FormData(formElement);
                      if (
                        await mutate(`/api/v1/vehicles/${vehicle.id}/odometer-readings`, "POST", {
                          km: Number(form.get("km")),
                          measuredAt: new Date(String(form.get("measuredAt"))).toISOString()
                        })
                      )
                        formElement.reset();
                    }}
                  >
                    <label className="text-sm font-medium">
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
                    <label className="text-sm font-medium">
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
                {(readings[vehicle.id] ?? []).length === 0 ? (
                  <p className="mt-2 text-sm text-muted">No readings recorded.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-border rounded-xl border border-border">
                    {(readings[vehicle.id] ?? []).map((reading) => (
                      <li
                        key={reading.id}
                        className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
                      >
                        <span>{new Intl.NumberFormat("en-GB").format(reading.km)} km</span>
                        <span className="text-muted">
                          {new Intl.DateTimeFormat("en-GB", {
                            dateStyle: "medium",
                            timeStyle: "short",
                            timeZone: "Europe/Tallinn"
                          }).format(new Date(reading.measuredAt))}
                        </span>
                        {reading.reviewStatus === "needs_review" ? (
                          <span className="text-warning">Needs chronological review</span>
                        ) : (
                          <span className="text-muted">Manual</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

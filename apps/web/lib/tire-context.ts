/**
 * Plain, serializable props for the wheels and tires dialogs, built from the service view on the
 * server or from the same view fetched as JSON by the Tire switch quick action (dates as strings).
 */
import {
  sameTireSize,
  sameWheelSpec,
  tireSetName,
  wheelSetName,
  type PeriodBoundary,
  type TireSetRecord,
  type TireSetStatus,
  type TireType,
  type WheelAxleSpec,
  type WheelSetRecord,
  type WheelsTiresView
} from "@mboard/domain";

import type { TireSetDraft, WheelSetDraft } from "./client/tire-forms";

export type WheelChoice = {
  id: string;
  name: string;
  front: WheelAxleSpec;
  rear: WheelAxleSpec;
  archived: boolean;
  /** The non-archived set these are the current wheels of. */
  usedBy: { id: string; name: string; onCar: boolean } | null;
};

export type TireChoice = {
  id: string;
  name: string;
  type: TireType;
  status: TireSetStatus;
  wheelSetId: string | null;
  wheelsName: string | null;
  frontRimIn: number;
  rearRimIn: number;
};

export type TireContext = {
  vehicleId: string;
  today: string;
  odometer: { km: number; measuredAt: string; provenance: "manual" | "bmw" } | null;
  openPeriod: {
    id: string;
    tireSetId: string;
    wheelSetId: string;
    start: PeriodBoundary;
  } | null;
  current: { id: string; name: string; wheelsName: string | null } | null;
  /** Every set of the vehicle, on car first, then stored and archived. */
  sets: TireChoice[];
  /** Every wheel set of the vehicle, archived last. */
  wheels: WheelChoice[];
};

function numberText(value: number | null): string {
  return value === null ? "" : String(value);
}

/** The edit-form draft of a stored tire set. */
export function tireSetDraft(set: TireSetRecord): TireSetDraft {
  const size = (axle: TireSetRecord["front"]) => ({
    width: String(axle.widthMm),
    aspect: String(axle.aspectRatio),
    rim: String(axle.rimDiameterIn),
    marking: axle.marking ?? ""
  });
  const before = set.distanceBefore;
  return {
    brand: set.brand,
    model: set.model,
    type: set.type,
    sameSizes: sameTireSize(set.front, set.rear),
    front: size(set.front),
    rear: size(set.rear),
    wheelSetId: set.wheelSetId ?? "",
    distance:
      before.kind === "new"
        ? "new"
        : before.kind === "unknown"
          ? "unknown"
          : before.kind === "approximate"
            ? "about"
            : "exactly",
    distanceKm:
      before.kind === "exact" || before.kind === "approximate" ? numberText(before.km) : "",
    notes: set.notes ?? "",
    updatedAt: set.updatedAt.toISOString()
  };
}

/** The edit-form draft of a stored wheel set. */
export function wheelSetDraft(wheels: WheelSetRecord): WheelSetDraft {
  const axle = (spec: WheelAxleSpec) => ({
    diameter: numberText(spec.diameterIn),
    width: numberText(spec.widthIn),
    offset: numberText(spec.offsetMm)
  });
  return {
    brand: wheels.brand ?? "",
    model: wheels.model ?? "",
    sameAxles: sameWheelSpec(wheels.front, wheels.rear),
    front: axle(wheels.front),
    rear: axle(wheels.rear),
    frontSpacer: wheels.frontSpacerMm > 0 ? String(wheels.frontSpacerMm) : "",
    rearSpacer: wheels.rearSpacerMm > 0 ? String(wheels.rearSpacerMm) : "",
    notes: wheels.notes ?? "",
    updatedAt: wheels.updatedAt.toISOString()
  };
}

/** Accepts the domain view or its JSON form (dates as ISO strings). */
export function tireContextFromView(view: WheelsTiresView): TireContext {
  const wheelNames = new Map(
    view.wheelSets.map((entry) => [entry.wheels.id, wheelSetName(entry.wheels)])
  );
  const current = view.current;
  return {
    vehicleId: view.vehicle.id,
    today: view.today,
    odometer: view.odometer
      ? {
          km: view.odometer.km,
          measuredAt: new Date(view.odometer.measuredAt).toISOString(),
          provenance: view.odometer.provenance
        }
      : null,
    openPeriod: view.openPeriod
      ? {
          id: view.openPeriod.id,
          tireSetId: view.openPeriod.tireSetId,
          wheelSetId: view.openPeriod.wheelSetId,
          start: view.openPeriod.start
        }
      : null,
    current: current
      ? {
          id: current.set.id,
          name: tireSetName(current.set),
          wheelsName: view.openPeriod ? (wheelNames.get(view.openPeriod.wheelSetId) ?? null) : null
        }
      : null,
    sets: view.tireSets.map((entry) => ({
      id: entry.set.id,
      name: tireSetName(entry.set),
      type: entry.set.type,
      status: entry.status,
      wheelSetId: entry.set.wheelSetId,
      wheelsName: entry.set.wheelSetId ? (wheelNames.get(entry.set.wheelSetId) ?? null) : null,
      frontRimIn: entry.set.front.rimDiameterIn,
      rearRimIn: entry.set.rear.rimDiameterIn
    })),
    wheels: view.wheelSets.map((entry) => ({
      id: entry.wheels.id,
      name: wheelSetName(entry.wheels),
      front: entry.wheels.front,
      rear: entry.wheels.rear,
      archived: entry.wheels.archivedAt !== null,
      usedBy: entry.usedBy
        ? { id: entry.usedBy.id, name: entry.usedBy.name, onCar: entry.usedBy.status === "on_car" }
        : null
    }))
  };
}

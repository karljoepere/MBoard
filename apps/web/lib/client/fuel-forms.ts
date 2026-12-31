/**
 * Request shaping for the Add/Edit refuel dialog (M7). The server stays authoritative for
 * validation, ownership, grade options, station identity and idempotency; these helpers turn form
 * text into the documented API body with friendly messages and derive the live price per litre.
 */
import {
  REFUEL_LITRES_MAX,
  REFUEL_TOTAL_MAX_CENTS,
  formatPricePerLitre,
  isValidStationLocation,
  litresToCentilitres,
  normalizeStationLocation,
  pricePerLitreMilli,
  stationLocationKey,
  zonedDateTimeToInstant,
  type FuelChain,
  type FuelGrade
} from "@mboard/domain";

import type { Parsed } from "./maintenance-forms";

/** "45.32" or "45,32" → 45.32; more than 0, at most 200, at most two decimals. */
export function parseLitresInput(text: string): Parsed<number> {
  const trimmed = text.trim().replace(",", ".");
  const value = Number(trimmed);
  const centilitres = /^\d{1,3}(\.\d{1,2})?$/.test(trimmed) ? litresToCentilitres(value) : null;
  if (centilitres === null || centilitres <= 0 || centilitres > REFUEL_LITRES_MAX * 100)
    return {
      ok: false,
      message: `Enter the litres, more than 0 and at most ${REFUEL_LITRES_MAX}, for example 45.32.`
    };
  return { ok: true, value: centilitres / 100 };
}

/** "81.08" or "81,08" → 8108 cents; more than €0 and at most €1,000. */
export function parseTotalInput(text: string): Parsed<number> {
  const trimmed = text.trim().replace(",", ".");
  const cents = /^\d{1,4}(\.\d{1,2})?$/.test(trimmed)
    ? Math.round(Number(trimmed) * 100)
    : Number.NaN;
  if (!Number.isInteger(cents) || cents < 1 || cents > REFUEL_TOTAL_MAX_CENTS)
    return {
      ok: false,
      message: "Enter the total paid in euros, more than €0 and at most €1,000, for example 81.08."
    };
  return { ok: true, value: cents };
}

/** The live "€1.789/L" once both litres and total are valid, else `null`. */
export function livePricePerLitre(litresText: string, totalText: string): string | null {
  const litres = parseLitresInput(litresText);
  const total = parseTotalInput(totalText);
  if (!litres.ok || !total.ok) return null;
  const milli = pricePerLitreMilli(total.value, Math.round(litres.value * 100));
  return milli === null ? null : formatPricePerLitre(milli);
}

export type StationOption = { id: string; chain: FuelChain; location: string };

/** "other" opens chain + location; any other value is a station id (a chip). */
export const OTHER_STATION = "other";

export type RefuelDraft = {
  station: string;
  chain: FuelChain | "";
  location: string;
  grade: FuelGrade;
  litres: string;
  total: string;
  /** Optional, and only offered for a new refuel of a car without BMW data (M12i). */
  odometerKm?: string;
  /** Europe/Tallinn wall time, "YYYY-MM-DDTHH:mm". */
  refuelledAt: string;
  /** The stored record's `updatedAt` when editing (M12h); sent back with the change. */
  updatedAt?: string;
};

export type RefuelBody = {
  station: { stationId: string } | { chain: FuelChain; location: string };
  refuelledAt: string;
  grade: FuelGrade;
  litres: number;
  totalCents: number;
  odometerKm?: number;
};

export function refuelBody(draft: RefuelDraft): Parsed<RefuelBody> {
  let station: RefuelBody["station"];
  if (draft.station === OTHER_STATION) {
    if (draft.chain === "") return { ok: false, message: "Choose the station's chain." };
    if (!isValidStationLocation(draft.location))
      return { ok: false, message: "Enter the station's location, up to 60 characters." };
    station = { chain: draft.chain, location: normalizeStationLocation(draft.location) };
  } else if (draft.station === "") return { ok: false, message: "Choose a station." };
  else station = { stationId: draft.station };
  const litres = parseLitresInput(draft.litres);
  if (!litres.ok) return litres;
  const total = parseTotalInput(draft.total);
  if (!total.ok) return total;
  const km = (draft.odometerKm ?? "").trim();
  if (km !== "" && !/^\d{1,7}$/.test(km))
    return { ok: false, message: "Enter the odometer in whole kilometres, or leave it empty." };
  const instant = zonedDateTimeToInstant(draft.refuelledAt);
  if (!instant) return { ok: false, message: "Enter the date and time of the refuel." };
  return {
    ok: true,
    value: {
      station,
      refuelledAt: instant.toISOString(),
      grade: draft.grade,
      litres: litres.value,
      totalCents: total.value,
      ...(km === "" ? {} : { odometerKm: Number(km) })
    }
  };
}

/** What the reading typed with a refuel became, as the answer's `meta.odometer` says it. */
export type RefuelSavedMessage = {
  message: string;
  /** The reading isn't in use, so the message stays until it is closed. */
  needsAttention: boolean;
};

export function refuelSavedMessage(duplicate: boolean, odometer: unknown): RefuelSavedMessage {
  if (duplicate) return { message: "This refuel was already recorded.", needsAttention: false };
  if (odometer === "needs_review")
    return {
      message:
        "Refuel recorded. The odometer reading conflicts with others, so it's set aside for review in My Garage.",
      needsAttention: true
    };
  if (odometer === "rejected")
    return {
      message:
        "Refuel recorded. This exact odometer reading is marked as wrong. Restore it in My Garage to use it.",
      needsAttention: true
    };
  return {
    message: odometer === "recorded" ? "Refuel and odometer reading recorded." : "Refuel recorded.",
    needsAttention: false
  };
}

/**
 * Existing locations of the chosen chain for "Other station…", best matches first: those starting
 * with the typed text, then those containing it (case-insensitive), at most `limit`.
 */
export function stationSuggestions(
  stations: readonly StationOption[],
  chain: FuelChain | "",
  query: string,
  limit = 6
): StationOption[] {
  if (chain === "") return [];
  const key = stationLocationKey(query);
  const sameChain = stations.filter((station) => station.chain === chain);
  const rank = (station: StationOption) => {
    const location = stationLocationKey(station.location);
    if (key === "") return 1;
    if (location.startsWith(key)) return 0;
    return location.includes(key) ? 1 : 2;
  };
  return sameChain
    .filter((station) => rank(station) < 2)
    .sort(
      (a, b) =>
        rank(a) - rank(b) || a.location.localeCompare(b.location) || a.id.localeCompare(b.id)
    )
    .slice(0, limit);
}

/** The station chips of the form; an edited refuel's own station is added when not among them. */
export function chipsWithCurrent(
  chips: readonly StationOption[],
  current: StationOption | null
): StationOption[] {
  if (!current || chips.some((chip) => chip.id === current.id)) return [...chips];
  return [current, ...chips];
}

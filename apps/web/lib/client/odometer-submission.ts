/**
 * Manual odometer submission shared by My Garage and the Overview "Record odometer" quick action.
 * The server remains authoritative for validation, future-time rejection, idempotent replay, the
 * question about a jump and the chronology review; this module only shapes the request and
 * interprets the documented response.
 */
import { zonedDateTimeInputValue, zonedDateTimeToInstant } from "@mboard/domain";

import { sendJson, vehicleApiPath, type OdometerJumpJson } from "./maintenance-forms";

export type OdometerRequestBody = { km: number; measuredAt: string; confirmJump?: true };

/** Builds the API body; the typed `datetime-local` value is Tallinn time, as in the refuel form. */
export function odometerRequestBody(
  kmText: string,
  measuredAtTallinn: string
): OdometerRequestBody | null {
  const measuredAt = zonedDateTimeToInstant(measuredAtTallinn);
  if (kmText.trim() === "" || !measuredAt) return null;
  return { km: Number(kmText), measuredAt: measuredAt.toISOString() };
}

/** "Now" as a `datetime-local` value in Tallinn time, whatever the browser's own zone is. */
export function odometerTimeNow(now = new Date()): string {
  return zonedDateTimeInputValue(now);
}

export type OdometerSubmissionResult =
  | { ok: true; outcome: "recorded" | "duplicate" | "needs_review" | "rejected" }
  /** Nothing is saved yet: the reading is far above the last one. */
  | { ok: false; jump: OdometerJumpJson }
  | { ok: false; jump?: undefined; message: string };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export async function submitOdometerReading(
  vehicleId: string,
  body: OdometerRequestBody,
  fetchImplementation: FetchLike = fetch
): Promise<OdometerSubmissionResult> {
  const result = await sendJson<{ reviewStatus?: string } | undefined>(
    vehicleApiPath(vehicleId, "odometer-readings"),
    "POST",
    body,
    fetchImplementation
  );
  if (!result.ok) {
    if (result.code === "odometer_jump_confirmation_required" && result.detail.jump)
      return { ok: false, jump: result.detail.jump };
    if (result.status === 404)
      return { ok: false, message: "This vehicle is no longer available." };
    if (result.code === "invalid_request")
      return {
        ok: false,
        message:
          "The reading was not saved. Use whole kilometres (0 or more) and a time that is not in the future."
      };
    return { ok: false, message: result.message };
  }
  const status = result.data?.reviewStatus;
  if (result.duplicate)
    return { ok: true, outcome: status === "rejected" ? "rejected" : "duplicate" };
  return { ok: true, outcome: status === "needs_review" ? "needs_review" : "recorded" };
}

export function odometerOutcomeMessage(
  outcome: Extract<OdometerSubmissionResult, { ok: true }>["outcome"]
): string {
  if (outcome === "duplicate") return "This exact reading was already recorded.";
  if (outcome === "rejected")
    return "This exact reading is marked as wrong. Restore it in My Garage to use it.";
  if (outcome === "needs_review")
    return "Recorded, but it conflicts with existing readings and needs chronological review. If another reading is wrong, mark that one in My Garage.";
  return "Reading recorded.";
}

const kilometres = new Intl.NumberFormat("en-GB");

/** "That's 758,000 km more than the last reading. Save anyway?" */
export function odometerJumpQuestion(jump: Pick<OdometerJumpJson, "differenceKm">): string {
  return `That's ${kilometres.format(jump.differenceKm)} km more than the last reading. Save anyway?`;
}

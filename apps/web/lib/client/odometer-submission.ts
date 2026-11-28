/**
 * Manual odometer submission shared by My Garage and the Overview "Record odometer" quick action.
 * The server remains authoritative for validation, future-time rejection, idempotent replay and
 * chronology review; this module only shapes the request and interprets the documented response.
 */

export type OdometerRequestBody = { km: number; measuredAt: string };

/** Builds the existing API body; `datetime-local` values are interpreted in the browser's zone. */
export function odometerRequestBody(
  kmText: string,
  measuredAtLocal: string
): OdometerRequestBody | null {
  const measuredAt = new Date(measuredAtLocal);
  if (kmText.trim() === "" || Number.isNaN(measuredAt.getTime())) return null;
  return { km: Number(kmText), measuredAt: measuredAt.toISOString() };
}

/** Formats a `Date` as a `datetime-local` input value in the browser's local time. */
export function localDateTimeInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export type OdometerSubmissionResult =
  { ok: true; outcome: "recorded" | "duplicate" | "needs_review" } | { ok: false; message: string };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export async function submitOdometerReading(
  vehicleId: string,
  body: OdometerRequestBody,
  fetchImplementation: FetchLike = fetch
): Promise<OdometerSubmissionResult> {
  let response: Response;
  try {
    response = await fetchImplementation(
      `/api/v1/vehicles/${encodeURIComponent(vehicleId)}/odometer-readings`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      }
    );
  } catch {
    return { ok: false, message: "The reading could not be sent. Check your connection." };
  }
  if (!response.ok) {
    if (response.status === 404)
      return { ok: false, message: "This vehicle is no longer available." };
    if (response.status === 401) return { ok: false, message: "Sign in again to continue." };
    return {
      ok: false,
      message:
        "The reading was not saved. Use whole kilometres (0 or more) and a time that is not in the future."
    };
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: { reviewStatus?: string };
    meta?: { duplicate?: boolean };
  } | null;
  if (payload?.meta?.duplicate) return { ok: true, outcome: "duplicate" };
  if (payload?.data?.reviewStatus === "needs_review") return { ok: true, outcome: "needs_review" };
  return { ok: true, outcome: "recorded" };
}

export function odometerOutcomeMessage(
  outcome: Extract<OdometerSubmissionResult, { ok: true }>["outcome"]
): string {
  if (outcome === "duplicate") return "This exact reading was already recorded.";
  if (outcome === "needs_review")
    return "Recorded, but it conflicts with existing readings and needs chronological review.";
  return "Reading recorded.";
}

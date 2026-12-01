/**
 * Request shaping for the wheels and tires forms. The server stays authoritative for validation,
 * ownership, placement, idempotency and constraints; these helpers turn form text into the
 * documented API bodies with friendly messages.
 */
import type {
  DistanceBeforeKind,
  RecordPrecision,
  TireDatePrecision,
  TireType
} from "@mboard/domain";

import { optionalText, parseEuroInput, parseOptionalWhole, type Parsed } from "./maintenance-forms";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^\d{4}-\d{2}$/;
const MARKING_PATTERN = /^[0-9A-Za-z/() ]{1,16}$/;

/** A number in 0.5 steps within a range, or empty (`null`). */
export function parseHalfStep(
  text: string,
  label: string,
  minimum: number,
  maximum: number
): Parsed<number | null> {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return { ok: true, value: null };
  const value = Number(trimmed);
  if (!/^\d+(\.\d+)?$/.test(trimmed) || value < minimum || value > maximum || (value * 2) % 1 !== 0)
    return { ok: false, message: `${label} must be ${minimum}–${maximum} in steps of 0.5.` };
  return { ok: true, value };
}

/** A whole number within a range (may be negative), or empty (`null`). */
export function parseOptionalInteger(
  text: string,
  label: string,
  minimum: number,
  maximum: number
): Parsed<number | null> {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^-?\d+$/.test(trimmed) || Number(trimmed) < minimum || Number(trimmed) > maximum)
    return { ok: false, message: `${label} must be a whole number from ${minimum} to ${maximum}.` };
  return { ok: true, value: Number(trimmed) };
}

function required<T>(parsed: Parsed<T | null>, message: string): Parsed<T> {
  if (!parsed.ok) return parsed;
  return parsed.value === null ? { ok: false, message } : { ok: true, value: parsed.value };
}

// ---------------------------------------------------------------------------------------------
// Wheels

export type WheelAxleDraft = { diameter: string; width: string; offset: string };

export type WheelSetDraft = {
  brand: string;
  model: string;
  /** "Same front and rear" (checked by default); staggered wheels uncheck it. */
  sameAxles: boolean;
  front: WheelAxleDraft;
  rear: WheelAxleDraft;
  /** Empty = none (0 mm). */
  frontSpacer: string;
  rearSpacer: string;
  notes: string;
};

export function emptyWheelSetDraft(): WheelSetDraft {
  const axle = { diameter: "", width: "", offset: "" };
  return {
    brand: "",
    model: "",
    sameAxles: true,
    front: axle,
    rear: { ...axle },
    frontSpacer: "",
    rearSpacer: "",
    notes: ""
  };
}

export type WheelAxleBody = {
  diameterIn: number | null;
  widthIn: number | null;
  offsetMm: number | null;
};

export type WheelSetBody = {
  brand: string | null;
  model: string | null;
  front: WheelAxleBody;
  rear: WheelAxleBody;
  frontSpacerMm: number;
  rearSpacerMm: number;
  notes: string | null;
};

function wheelAxleBody(draft: WheelAxleDraft, axle: string): Parsed<WheelAxleBody> {
  const diameter = parseHalfStep(draft.diameter, `${axle} rim diameter`, 10, 30);
  if (!diameter.ok) return diameter;
  const width = parseHalfStep(draft.width, `${axle} rim width`, 3, 15);
  if (!width.ok) return width;
  const offset = parseOptionalInteger(draft.offset, `${axle} offset (ET)`, -100, 150);
  if (!offset.ok) return offset;
  return {
    ok: true,
    value: { diameterIn: diameter.value, widthIn: width.value, offsetMm: offset.value }
  };
}

export function wheelSetBody(draft: WheelSetDraft): Parsed<WheelSetBody> {
  const brand = optionalText(draft.brand);
  const model = optionalText(draft.model);
  if (brand === null && model === null)
    return { ok: false, message: "Enter the wheels' brand, model or both." };
  const front = wheelAxleBody(draft.front, "Front");
  if (!front.ok) return front;
  const rear = draft.sameAxles ? front : wheelAxleBody(draft.rear, "Rear");
  if (!rear.ok) return rear;
  const frontSpacer = parseOptionalInteger(draft.frontSpacer, "Front spacer", 0, 50);
  if (!frontSpacer.ok) return frontSpacer;
  const rearSpacer = parseOptionalInteger(draft.rearSpacer, "Rear spacer", 0, 50);
  if (!rearSpacer.ok) return rearSpacer;
  return {
    ok: true,
    value: {
      brand,
      model,
      front: front.value,
      rear: { ...rear.value },
      frontSpacerMm: frontSpacer.value ?? 0,
      rearSpacerMm: rearSpacer.value ?? 0,
      notes: optionalText(draft.notes)
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Tires

export type TireSizeDraft = { width: string; aspect: string; rim: string; marking: string };

/** The "Distance on these tires so far" choice. */
export type DistanceChoice = "new" | "about" | "exactly" | "unknown";

export type TireSetDraft = {
  brand: string;
  model: string;
  type: TireType;
  /** "Same front and rear" (checked by default); staggered sets uncheck it. */
  sameSizes: boolean;
  front: TireSizeDraft;
  rear: TireSizeDraft;
  /** `""` = not mounted on wheels. */
  wheelSetId: string;
  distance: DistanceChoice;
  distanceKm: string;
  notes: string;
};

export function emptyTireSetDraft(): TireSetDraft {
  const size = { width: "", aspect: "", rim: "", marking: "" };
  return {
    brand: "",
    model: "",
    type: "summer",
    sameSizes: true,
    front: size,
    rear: { ...size },
    wheelSetId: "",
    distance: "new",
    distanceKm: "",
    notes: ""
  };
}

export type TireSizeBody = {
  widthMm: number;
  aspectRatio: number;
  rimDiameterIn: number;
  marking: string | null;
};

export type TireSetBody = {
  brand: string;
  model: string;
  type: TireType;
  front: TireSizeBody;
  rear: TireSizeBody;
  wheelSetId: string | null;
  distanceBefore: { kind: DistanceBeforeKind; km: number | null };
  notes: string | null;
};

function tireSizeBody(draft: TireSizeDraft, axle: string): Parsed<TireSizeBody> {
  const width = required(
    parseOptionalWhole(draft.width, `${axle} tire width`),
    `Enter the ${axle.toLowerCase()} tire width in mm, for example 255.`
  );
  if (!width.ok) return width;
  if (width.value < 125 || width.value > 405 || width.value % 5 !== 0)
    return { ok: false, message: `${axle} tire width must be 125–405 mm in steps of 5.` };
  const aspect = required(
    parseOptionalWhole(draft.aspect, `${axle} aspect ratio`),
    `Enter the ${axle.toLowerCase()} aspect ratio, for example 35.`
  );
  if (!aspect.ok) return aspect;
  if (aspect.value < 20 || aspect.value > 95)
    return { ok: false, message: `${axle} aspect ratio must be 20–95.` };
  const rim = required(
    parseHalfStep(draft.rim, `${axle} rim diameter`, 10, 30),
    `Enter the ${axle.toLowerCase()} rim diameter in inches, for example 18.`
  );
  if (!rim.ok) return rim;
  const marking = draft.marking.trim();
  if (marking !== "" && !MARKING_PATTERN.test(marking))
    return { ok: false, message: `${axle} marking: use a short text such as 94V or 92Y XL.` };
  return {
    ok: true,
    value: {
      widthMm: width.value,
      aspectRatio: aspect.value,
      rimDiameterIn: rim.value,
      marking: marking === "" ? null : marking
    }
  };
}

export function tireSetBody(draft: TireSetDraft): Parsed<TireSetBody> {
  const brand = draft.brand.trim();
  const model = draft.model.trim();
  if (brand === "" || model === "")
    return { ok: false, message: "Enter the tires' brand and model." };
  const front = tireSizeBody(draft.front, "Front");
  if (!front.ok) return front;
  const rear = draft.sameSizes ? front : tireSizeBody(draft.rear, "Rear");
  if (!rear.ok) return rear;
  let distanceBefore: TireSetBody["distanceBefore"];
  if (draft.distance === "new") distanceBefore = { kind: "new", km: 0 };
  else if (draft.distance === "unknown") distanceBefore = { kind: "unknown", km: null };
  else {
    const km = required(
      parseOptionalWhole(draft.distanceKm, "Distance so far"),
      "Enter the distance driven on these tires so far, or choose Unknown."
    );
    if (!km.ok) return km;
    distanceBefore = { kind: draft.distance === "about" ? "approximate" : "exact", km: km.value };
  }
  return {
    ok: true,
    value: {
      brand,
      model,
      type: draft.type,
      front: front.value,
      rear: { ...rear.value },
      wheelSetId: draft.wheelSetId === "" ? null : draft.wheelSetId,
      distanceBefore,
      notes: optionalText(draft.notes)
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Swap points and periods

export type SwapPointDraft = { date: string; km: string; kmPrecision: RecordPrecision };

export type SwapPointBody = {
  date: string;
  km: number | null;
  kmPrecision: RecordPrecision | null;
};

/** Date (required, not in the future) and an optional odometer with About/Exactly. */
export function swapPointBody(draft: SwapPointDraft, today: string): Parsed<SwapPointBody> {
  if (!DATE_PATTERN.test(draft.date)) return { ok: false, message: "Enter the date." };
  if (draft.date > today) return { ok: false, message: "The date cannot be in the future." };
  const km = parseOptionalWhole(draft.km, "Odometer");
  if (!km.ok) return km;
  return {
    ok: true,
    value: {
      date: draft.date,
      km: km.value,
      kmPrecision: km.value === null ? null : draft.kmPrecision
    }
  };
}

export type FittingCostDraft = { amount: string; performer: string };

/** The optional fitting cost; an empty amount and performer records no expense. */
export function fittingCostBody(draft: FittingCostDraft): Parsed<{
  amountCents: number | null;
  amountPrecision: "exact";
  performer: string | null;
} | null> {
  const amount = parseEuroInput(draft.amount);
  if (!amount.ok) return amount;
  const performer = optionalText(draft.performer);
  if (amount.value === null && performer === null) return { ok: true, value: null };
  return { ok: true, value: { amountCents: amount.value, amountPrecision: "exact", performer } };
}

export type BoundaryDraft = {
  /** `YYYY-MM-DD`, or `YYYY-MM` when `monthOnly`. */
  date: string;
  monthOnly: boolean;
  km: string;
  kmPrecision: RecordPrecision;
};

export type BoundaryBody = {
  on: string;
  precision: TireDatePrecision;
  km: number | null;
  kmPrecision: RecordPrecision | null;
};

export function boundaryBody(draft: BoundaryDraft, label: string): Parsed<BoundaryBody> {
  const date = draft.date.trim();
  let on: string;
  if (draft.monthOnly) {
    const monthText = DATE_PATTERN.test(date) ? date.slice(0, 7) : date;
    if (!MONTH_PATTERN.test(monthText)) return { ok: false, message: `Enter the ${label} month.` };
    on = `${monthText}-01`;
  } else {
    if (!DATE_PATTERN.test(date)) return { ok: false, message: `Enter the ${label} date.` };
    on = date;
  }
  const km = parseOptionalWhole(draft.km, `${label[0]?.toUpperCase()}${label.slice(1)} odometer`);
  if (!km.ok) return km;
  return {
    ok: true,
    value: {
      on,
      precision: draft.monthOnly ? "month" : "exact",
      km: km.value,
      kmPrecision: km.value === null ? null : draft.kmPrecision
    }
  };
}

/** A boundary from a stored one, for editing. */
export function boundaryDraft(boundary: BoundaryBody): BoundaryDraft {
  return {
    date: boundary.precision === "month" ? boundary.on.slice(0, 7) : boundary.on,
    monthOnly: boundary.precision === "month",
    km: boundary.km === null ? "" : String(boundary.km),
    kmPrecision: boundary.kmPrecision ?? "exact"
  };
}

/** The date a boundary draft refers to, for the nearest-reading lookup (`null` when incomplete). */
export function boundaryLookupDate(draft: BoundaryDraft): string | null {
  const date = draft.date.trim();
  if (draft.monthOnly) return MONTH_PATTERN.test(date) ? `${date}-15` : null;
  return DATE_PATTERN.test(date) ? date : null;
}

export type ReviewReadingJson = { km: number; measuredAt: string; provenance: "manual" | "bmw" };

export type TireErrorDetailJson = {
  otherTireSet?: { id: string; name: string };
  review?: { before: ReviewReadingJson | null; after: ReviewReadingJson | null };
};

export type TireSendResult<T> =
  | { ok: true; status: number; data: T; meta: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string; detail: TireErrorDetailJson };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** A same-origin JSON request to a tire route, keeping the error detail for the dialog. */
export async function sendTireRequest<T>(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
  fetchImplementation: FetchLike = fetch
): Promise<TireSendResult<T>> {
  let response: Response;
  try {
    response = await fetchImplementation(url, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network",
      message: "The request could not be sent. Check your connection and try again.",
      detail: {}
    };
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    meta?: Record<string, unknown>;
    error?: { code?: string; message?: string; detail?: TireErrorDetailJson };
  } | null;
  if (!response.ok) {
    const code = payload?.error?.code ?? "error";
    const message =
      response.status === 401
        ? "Sign in again to continue."
        : code === "not_found"
          ? "This record or vehicle is no longer available."
          : code === "invalid_request"
            ? "Check the highlighted fields and try again."
            : (payload?.error?.message ?? "The change could not be saved. Try again.");
    return {
      ok: false,
      status: response.status,
      code,
      message,
      detail: payload?.error?.detail ?? {}
    };
  }
  return { ok: true, status: response.status, data: payload?.data as T, meta: payload?.meta ?? {} };
}

/** Wheels & Tires API paths under the vehicle. */
export function tireApiPath(vehicleId: string, ...segments: string[]): string {
  return [
    "/api/v1/vehicles",
    encodeURIComponent(vehicleId),
    ...segments.map(encodeURIComponent)
  ].join("/");
}

/**
 * Request shaping for the maintenance, history, expense and action-item forms. The server stays
 * authoritative for validation, ownership, idempotency and constraints; these helpers only turn
 * form text into the documented API bodies and interpret responses.
 */
import type {
  ActionItemKind,
  ActionItemPriority,
  ActionItemStatus,
  Coverage,
  ExpenseCategory,
  MaintenanceCatalogueKey,
  OwnershipScope,
  RecordPrecision
} from "@mboard/domain";

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

/** Optional text: trimmed, empty means unknown (`null`). */
export function optionalText(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
}

/** EUR text such as "149", "149.5" or "149,50" to cents; empty means unknown (`null`). */
export function parseEuroInput(text: string): Parsed<number | null> {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(trimmed))
    return { ok: false, message: "Enter an amount in euros, for example 149.90." };
  return { ok: true, value: Math.round(Number(trimmed) * 100) };
}

/** Whole non-negative number or empty (`null`). */
export function parseOptionalWhole(
  text: string,
  label: string,
  minimum = 0
): Parsed<number | null> {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed) || Number(trimmed) < minimum || Number(trimmed) > 9_999_999)
    return {
      ok: false,
      message: `${label} must be a whole number${minimum > 0 ? ` of at least ${minimum}` : ""}.`
    };
  return { ok: true, value: Number(trimmed) };
}

export type WorkItemDraft = {
  key: string;
  description: string;
  /** `""` = free text (no schedule link). */
  scheduleId: string;
  performed: boolean;
};

export type ScheduleOption = { id: string; name: string };

/** Names of the schedules this visit will reset: only performed work items linked to one. */
export function schedulesToReset(
  workItems: readonly WorkItemDraft[],
  schedules: readonly ScheduleOption[]
): string[] {
  const names = new Map(schedules.map((schedule) => [schedule.id, schedule.name]));
  const reset = new Set<string>();
  for (const item of workItems)
    if (item.performed && item.scheduleId && names.has(item.scheduleId))
      reset.add(names.get(item.scheduleId) as string);
  return [...reset];
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The latest possible date of an approximate date ("" when the date is exact). It is required
 * with "Approximate date" and may not be before the earliest date (M5c).
 */
export function parseDateRange(
  occurredOn: string,
  dateApproximate: boolean,
  latest: string
): Parsed<string | null> {
  if (!dateApproximate) return { ok: true, value: null };
  const trimmed = latest.trim();
  if (!DATE_PATTERN.test(trimmed))
    return { ok: false, message: "Enter the latest possible date, or clear Approximate date." };
  if (trimmed < occurredOn)
    return {
      ok: false,
      message: "The latest possible date cannot be before the earliest date."
    };
  return { ok: true, value: trimmed };
}

export type ServiceEventDraft = {
  /** "Done by a previous owner": history only, never with costs. */
  previousOwner: boolean;
  /** The earliest possible date when `dateApproximate`. */
  occurredOn: string;
  dateApproximate: boolean;
  occurredOnLatest: string;
  odometerKm: string;
  odometerApproximate: boolean;
  performer: string;
  notes: string;
  coverage: Coverage;
  workItems: WorkItemDraft[];
};

/** The M5c "More details" fields are open in the form only when one of them is set. */
export function eventDetailsSet(draft: ServiceEventDraft): boolean {
  return (
    draft.previousOwner ||
    draft.dateApproximate ||
    draft.odometerApproximate ||
    draft.coverage !== "none"
  );
}

export type ServiceEventBody = {
  ownershipScope: OwnershipScope;
  occurredOn: string;
  occurredOnLatest: string | null;
  odometerKm: number | null;
  odometerPrecision: RecordPrecision | null;
  performer: string | null;
  notes: string | null;
  coverage: Coverage;
  workItems: Array<{ description: string; scheduleId: string | null; performed: boolean }>;
};

export function serviceEventBody(draft: ServiceEventDraft): Parsed<ServiceEventBody> {
  if (!DATE_PATTERN.test(draft.occurredOn))
    return {
      ok: false,
      message: draft.dateApproximate
        ? "Enter the earliest possible date of the work."
        : "Enter the date of the work."
    };
  const latest = parseDateRange(draft.occurredOn, draft.dateApproximate, draft.occurredOnLatest);
  if (!latest.ok) return latest;
  const odometer = parseOptionalWhole(draft.odometerKm, "Odometer");
  if (!odometer.ok) return odometer;
  if (draft.odometerApproximate && odometer.value === null)
    return {
      ok: false,
      message: "Enter the approximate odometer reading, or clear Approximate odometer."
    };
  const workItems = draft.workItems
    .map((item) => ({
      description: item.description.trim(),
      scheduleId: item.scheduleId === "" ? null : item.scheduleId,
      performed: item.performed
    }))
    .filter((item) => item.description !== "");
  if (workItems.length === 0)
    return { ok: false, message: "Add at least one work item with a description." };
  return {
    ok: true,
    value: {
      ownershipScope: draft.previousOwner ? "previous_owner" : "owner",
      occurredOn: draft.occurredOn,
      occurredOnLatest: latest.value,
      odometerKm: odometer.value,
      odometerPrecision:
        odometer.value === null ? null : draft.odometerApproximate ? "approximate" : "exact",
      performer: optionalText(draft.performer),
      notes: optionalText(draft.notes),
      coverage: draft.coverage,
      workItems
    }
  };
}

export type EventCostDraft = {
  record: boolean;
  category: ExpenseCategory;
  amount: string;
  amountApproximate: boolean;
  description: string;
};

/** EUR text to cents plus its precision; an approximate amount must be entered (M5c). */
function parseAmount(
  amount: string,
  approximate: boolean
): Parsed<{
  amountCents: number | null;
  amountPrecision: RecordPrecision;
}> {
  const parsed = parseEuroInput(amount);
  if (!parsed.ok) return parsed;
  if (approximate && parsed.value === null)
    return { ok: false, message: "Enter the approximate amount, or clear Approximate amount." };
  return {
    ok: true,
    value: { amountCents: parsed.value, amountPrecision: approximate ? "approximate" : "exact" }
  };
}

export function eventCreateBody(
  draft: ServiceEventDraft,
  cost: EventCostDraft,
  idempotencyKey: string
): Parsed<
  ServiceEventBody & {
    idempotencyKey: string;
    expense: {
      category: ExpenseCategory;
      amountCents: number | null;
      amountPrecision: RecordPrecision;
      description: string | null;
    } | null;
  }
> {
  const event = serviceEventBody(draft);
  if (!event.ok) return event;
  // A previous owner's work never carries a cost: the cost section is hidden and ignored.
  if (!cost.record || draft.previousOwner)
    return { ok: true, value: { ...event.value, idempotencyKey, expense: null } };
  const amount = parseAmount(cost.amount, cost.amountApproximate);
  if (!amount.ok) return amount;
  return {
    ok: true,
    value: {
      ...event.value,
      idempotencyKey,
      expense: {
        category: cost.category,
        ...amount.value,
        description: optionalText(cost.description)
      }
    }
  };
}

export type ExpenseDraft = {
  occurredOn: string;
  dateApproximate: boolean;
  occurredOnLatest: string;
  category: ExpenseCategory;
  amount: string;
  amountApproximate: boolean;
  description: string;
  /** `""` = standalone. */
  eventId: string;
  /** M6: `""` = no tire set. */
  tireSetId: string;
  /** M9: `""` = no modification. An expense belongs to a tire set or a modification, not both. */
  modificationId: string;
};

export function expenseDetailsSet(draft: ExpenseDraft): boolean {
  return (
    draft.dateApproximate ||
    draft.amountApproximate ||
    draft.tireSetId !== "" ||
    (draft.modificationId !== "" && draft.category !== "fuel")
  );
}

export function expenseBody(draft: ExpenseDraft): Parsed<{
  occurredOn: string;
  occurredOnLatest: string | null;
  category: ExpenseCategory;
  amountCents: number | null;
  amountPrecision: RecordPrecision;
  description: string | null;
  eventId: string | null;
  tireSetId: string | null;
  modificationId: string | null;
}> {
  if (!DATE_PATTERN.test(draft.occurredOn))
    return {
      ok: false,
      message: draft.dateApproximate
        ? "Enter the earliest possible payment date."
        : "Enter the payment date."
    };
  const latest = parseDateRange(draft.occurredOn, draft.dateApproximate, draft.occurredOnLatest);
  if (!latest.ok) return latest;
  const amount = parseAmount(draft.amount, draft.amountApproximate);
  if (!amount.ok) return amount;
  return {
    ok: true,
    value: {
      occurredOn: draft.occurredOn,
      occurredOnLatest: latest.value,
      category: draft.category,
      ...amount.value,
      description: optionalText(draft.description),
      eventId: draft.eventId === "" ? null : draft.eventId,
      tireSetId: draft.tireSetId === "" ? null : draft.tireSetId,
      // Fuel is recorded through refuels and never belongs to a modification.
      modificationId:
        draft.modificationId === "" || draft.category === "fuel" ? null : draft.modificationId
    }
  };
}

export type ScheduleDraft = {
  intervalKm: string;
  intervalMonths: string;
  notes: string;
  baselineOn: string;
  baselineKm: string;
};

export type ScheduleTypeDraft =
  | { kind: "catalogue"; key: MaintenanceCatalogueKey }
  | { kind: "custom"; customTypeId: string }
  | { kind: "new_custom"; name: string };

export function scheduleFieldsBody(draft: ScheduleDraft): Parsed<{
  intervalKm: number | null;
  intervalMonths: number | null;
  notes: string | null;
  baselineOn: string | null;
  baselineKm: number | null;
}> {
  const intervalKm = parseOptionalWhole(draft.intervalKm, "Distance interval", 1);
  if (!intervalKm.ok) return intervalKm;
  const intervalMonths = parseOptionalWhole(draft.intervalMonths, "Time interval", 1);
  if (!intervalMonths.ok) return intervalMonths;
  if (intervalKm.value === null && intervalMonths.value === null)
    return { ok: false, message: "Set a distance interval, a time interval, or both." };
  if (intervalMonths.value !== null && intervalMonths.value > 600)
    return { ok: false, message: "Time interval must be 600 months or less." };
  const baselineKm = parseOptionalWhole(draft.baselineKm, "Baseline odometer");
  if (!baselineKm.ok) return baselineKm;
  const baselineOn = draft.baselineOn.trim();
  return {
    ok: true,
    value: {
      intervalKm: intervalKm.value,
      intervalMonths: intervalMonths.value,
      notes: optionalText(draft.notes),
      baselineOn: baselineOn === "" ? null : baselineOn,
      baselineKm: baselineKm.value
    }
  };
}

export function scheduleCreateBody(type: ScheduleTypeDraft, draft: ScheduleDraft) {
  if (type.kind === "new_custom" && type.name.trim() === "")
    return { ok: false, message: "Name the custom maintenance type." } as const;
  const fields = scheduleFieldsBody(draft);
  if (!fields.ok) return fields;
  return {
    ok: true,
    value: {
      type: type.kind === "new_custom" ? { kind: "new_custom", name: type.name.trim() } : type,
      ...fields.value
    }
  } as const;
}

export type ActionItemDraft = {
  kind: ActionItemKind;
  title: string;
  status: ActionItemStatus;
  priority: ActionItemPriority;
  deadlineOn: string;
  estimatedCost: string;
  notes: string;
  /** `""` = no resolving event. */
  resolvedByEventId: string;
};

export function actionItemBody(draft: ActionItemDraft): Parsed<{
  kind: ActionItemKind;
  title: string;
  status: ActionItemStatus;
  priority: ActionItemPriority;
  deadlineOn: string | null;
  estimatedCostCents: number | null;
  notes: string | null;
  resolvedByEventId: string | null;
}> {
  const title = draft.title.trim();
  if (title === "") return { ok: false, message: "Give the action item a title." };
  const estimate = parseEuroInput(draft.estimatedCost);
  if (!estimate.ok) return estimate;
  const resolvedByEventId = draft.resolvedByEventId === "" ? null : draft.resolvedByEventId;
  if (resolvedByEventId !== null && draft.status !== "completed")
    return { ok: false, message: "Only a completed item can be linked to a resolving event." };
  return {
    ok: true,
    value: {
      kind: draft.kind,
      title,
      status: draft.status,
      priority: draft.priority,
      deadlineOn: draft.deadlineOn.trim() === "" ? null : draft.deadlineOn.trim(),
      estimatedCostCents: estimate.value,
      notes: optionalText(draft.notes),
      resolvedByEventId
    }
  };
}

export type SendResult<T> =
  | { ok: true; status: number; data: T; duplicate: boolean }
  | { ok: false; status: number; code: string; message: string };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Sends a same-origin JSON request and normalizes the documented `{ data } | { error }` shape. */
export async function sendJson<T>(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
  fetchImplementation: FetchLike = fetch
): Promise<SendResult<T>> {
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
      message: "The request could not be sent. Check your connection and try again."
    };
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    meta?: { duplicate?: boolean };
    error?: { code?: string; message?: string };
  } | null;
  if (!response.ok) {
    const code = payload?.error?.code ?? "error";
    const message =
      response.status === 401
        ? "Sign in again to continue."
        : response.status === 404
          ? "This record or vehicle is no longer available."
          : code === "invalid_request"
            ? "Check the highlighted fields and try again."
            : (payload?.error?.message ?? "The change could not be saved. Try again.");
    return { ok: false, status: response.status, code, message };
  }
  return {
    ok: true,
    status: response.status,
    data: payload?.data as T,
    duplicate: payload?.meta?.duplicate === true
  };
}

export function vehicleApiPath(vehicleId: string, ...segments: string[]): string {
  return [
    "/api/v1/vehicles",
    encodeURIComponent(vehicleId),
    ...segments.map(encodeURIComponent)
  ].join("/");
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

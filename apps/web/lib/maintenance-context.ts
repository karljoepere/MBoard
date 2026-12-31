import type {
  ActionItemRecord,
  ExpenseRecord,
  MaintenanceScheduleRecord,
  ServiceEventRecord
} from "@mboard/domain";

import type {
  ActionItemDraft,
  ExpenseDraft,
  ScheduleDraft,
  ServiceEventDraft
} from "./client/maintenance-forms";
import { eventChoiceLabel } from "./maintenance-presentation";

/** Accepts the domain view or its JSON form (dates as strings) from the API. */
export type MaintenanceViewLike = {
  vehicle: { id: string };
  today: string;
  odometer: { km: number; measuredAt: Date | string; provenance: "manual" | "bmw" } | null;
  active: ScheduleLike[];
  inactive: ScheduleLike[];
};

type ScheduleLike = {
  name: string;
  schedule: { id: string };
  evaluation: { lastPerformed: { date: string | null; eventId: string | null } | null };
};

function scheduleChoice({ name, schedule, evaluation }: ScheduleLike, active: boolean) {
  const last = evaluation.lastPerformed;
  return {
    id: schedule.id,
    name,
    active,
    lastDone: last?.date ? { on: last.date, eventId: last.eventId } : null
  };
}

export function logContextFromView(view: MaintenanceViewLike) {
  return {
    vehicleId: view.vehicle.id,
    today: view.today,
    odometer: view.odometer
      ? {
          km: view.odometer.km,
          measuredAt:
            typeof view.odometer.measuredAt === "string"
              ? view.odometer.measuredAt
              : view.odometer.measuredAt.toISOString(),
          provenance: view.odometer.provenance
        }
      : null,
    schedules: [
      ...view.active.map((item) => scheduleChoice(item, true)),
      ...view.inactive.map((item) => scheduleChoice(item, false))
    ]
  };
}

export function eventChoices(
  events: ReadonlyArray<{
    id: string;
    occurredOn: string;
    occurredOnLatest?: string | null;
    workItems: ReadonlyArray<{ description: string }>;
  }>
) {
  return events.map((event) => ({ id: event.id, label: eventChoiceLabel(event) }));
}

let draftKey = 0;

export function eventDraft(event: ServiceEventRecord): ServiceEventDraft {
  return {
    previousOwner: event.ownershipScope === "previous_owner",
    occurredOn: event.occurredOn,
    dateApproximate: event.occurredOnLatest !== null,
    occurredOnLatest: event.occurredOnLatest ?? "",
    odometerKm: event.odometerKm === null ? "" : String(event.odometerKm),
    odometerApproximate: event.odometerPrecision === "approximate",
    performer: event.performer ?? "",
    notes: event.notes ?? "",
    coverage: event.coverage,
    workItems: event.workItems.map((item) => {
      draftKey += 1;
      return {
        key: `${item.id}-${draftKey}`,
        description: item.description,
        scheduleId: item.scheduleId ?? "",
        performed: item.performed
      };
    }),
    updatedAt: event.updatedAt.toISOString()
  };
}

function centsText(cents: number | null): string {
  return cents === null ? "" : (cents / 100).toFixed(2);
}

export function expenseDraft(expense: ExpenseRecord): ExpenseDraft {
  return {
    occurredOn: expense.occurredOn,
    dateApproximate: expense.occurredOnLatest !== null,
    occurredOnLatest: expense.occurredOnLatest ?? "",
    category: expense.category,
    amount: centsText(expense.amountCents),
    amountApproximate: expense.amountPrecision === "approximate",
    description: expense.description ?? "",
    eventId: expense.eventId ?? "",
    tireSetId: expense.tireSetId ?? "",
    modificationId: expense.modificationId ?? "",
    updatedAt: expense.updatedAt.toISOString()
  };
}

export function actionItemDraft(item: ActionItemRecord): ActionItemDraft {
  return {
    kind: item.kind,
    title: item.title,
    status: item.status,
    priority: item.priority,
    deadlineOn: item.deadlineOn ?? "",
    estimatedCost: centsText(item.estimatedCostCents),
    notes: item.notes ?? "",
    resolvedByEventId: item.resolvedByEventId ?? "",
    updatedAt: item.updatedAt.toISOString()
  };
}

export function scheduleDraft(schedule: MaintenanceScheduleRecord): ScheduleDraft {
  return {
    intervalKm: schedule.intervalKm === null ? "" : String(schedule.intervalKm),
    intervalMonths: schedule.intervalMonths === null ? "" : String(schedule.intervalMonths),
    notes: schedule.notes ?? "",
    baselineOn: schedule.baselineOn ?? "",
    baselineKm: schedule.baselineKm === null ? "" : String(schedule.baselineKm),
    updatedAt: schedule.updatedAt.toISOString()
  };
}

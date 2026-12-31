/**
 * Milestone 11b — the guest view model (ADR-025). The boundary between an owner's records and what
 * a guest link shows: `buildGuestView` copies the allowed fields one by one, and a section or field
 * the link doesn't include is absent, not empty. Statuses, distances, costs and labels come from
 * the same functions as the owner's own pages. Pure; nothing here reads a database.
 */
import type { AttachmentKind, AttachmentLink, AttachmentRecord } from "./attachments";
import {
  categoryTotals,
  expensePeriod,
  ownerPeriodExpenses,
  summarizeAmounts,
  type StatisticsExpense
} from "./expense-statistics";
import {
  factoryFactGroups,
  factoryOptionView,
  groupFactoryOptions,
  type FactoryFactRecord,
  type FactoryOptionRecord
} from "./factory";
import { galleryPhotoDate } from "./gallery";
import { formatGalleryPlace } from "./gallery-place";
import type { GalleryPhotoRecord } from "./gallery-service";
import type { GuestScope } from "./guest-links";
import {
  DEFAULT_HISTORY_FILTER,
  buildHistory,
  localCalendarDate,
  sortActionItems,
  type ActionItemKind,
  type ActionItemPriority,
  type ActionItemRecord,
  type Coverage,
  type DueEvaluation,
  type ExpenseCategory,
  type ExpenseRecord,
  type MaintenanceScheduleRecord,
  type RecordPrecision,
  type ScheduleWorkItem,
  type ServiceEventRecord
} from "./maintenance";
import { composeScheduleViews } from "./maintenance-service";
import { composeModificationViews, type ModificationView } from "./modification-service";
import type { ModificationFields, ModificationPoint, ModificationRecord } from "./modifications";
import { composeWheelsTires, currentTireSetup } from "./tire-service";
import {
  tireSetName,
  type TireDistance,
  type TireSetRecord,
  type TireSetStatus,
  type TireSize,
  type TireType,
  type TireUsagePeriodRecord,
  type WheelAxleSpec,
  type WheelSetRecord
} from "./tires";
import type { OdometerRecord, VehicleRecord } from "./vehicle-service";

// ---------------------------------------------------------------------------------------------
// Costs

/**
 * Categories a guest never sees an amount of, wherever the expense is linked (owner decision of
 * 11 Dec 2026). The purchase price isn't an expense and is never read for a guest at all.
 */
export const GUEST_HIDDEN_EXPENSE_CATEGORIES: readonly ExpenseCategory[] = [
  "fuel",
  "insurance",
  "taxes_fees"
];

export function guestVisibleExpenses<T extends { category: ExpenseCategory }>(
  expenses: readonly T[]
): T[] {
  return expenses.filter((expense) => !GUEST_HIDDEN_EXPENSE_CATEGORIES.includes(expense.category));
}

/** A total a guest sees; `cents: null` = unknown. */
export type GuestCost = { cents: number | null; approximate: boolean; unknownCount: number };

type CostRow = Pick<
  ExpenseRecord,
  "category" | "amountCents" | "amountPrecision" | "occurredOnLatest"
>;

/** The total of the visible expenses; `null` when there is none to show (never €0). */
export function guestCost(expenses: readonly CostRow[]): GuestCost | null {
  const rows = guestVisibleExpenses(expenses);
  if (rows.length === 0) return null;
  const { cents, approximate, unknownCount } = summarizeAmounts(rows, expensePeriod(null));
  if (cents === 0) return unknownCount > 0 ? { cents: null, approximate, unknownCount } : null;
  return { cents, approximate, unknownCount };
}

export type GuestSpending = {
  /** The acquisition date; the only acquisition detail a link with costs shows. */
  since: string | null;
  total: GuestCost | null;
  categories: Array<{ category: ExpenseCategory; cost: GuestCost }>;
};

/** "Spent on the car": all recorded spending but fuel, insurance, taxes and the purchase. */
export function guestSpending(
  expenses: readonly StatisticsExpense[],
  acquiredOn: string | null
): GuestSpending {
  const rows = guestVisibleExpenses(ownerPeriodExpenses(expenses));
  return {
    since: acquiredOn,
    total: guestCost(rows),
    categories: categoryTotals(rows, expensePeriod(null)).flatMap(({ category }) => {
      const cost = guestCost(rows.filter((row) => row.category === category));
      return cost ? [{ category, cost }] : [];
    })
  };
}

// ---------------------------------------------------------------------------------------------
// Documents

/**
 * Whether a link may open an attachment: documents are included and the file is attached to a
 * record the page shows. A file attached only to an expense or an action item is never shown.
 */
export function guestDocumentAllowed(links: readonly AttachmentLink[], scope: GuestScope): boolean {
  if (!scope.documents) return false;
  return links.some(({ kind }) => {
    switch (kind) {
      case "service_event":
        return scope.history;
      case "modification":
        return scope.modifications;
      case "tire_set":
        return scope.wheelsTires;
      case "factory_specification":
        return scope.factory;
      default:
        return false;
    }
  });
}

export type GuestDocument = { id: string; name: string; kind: AttachmentKind };

// ---------------------------------------------------------------------------------------------
// The view model

export type GuestEvent = {
  occurredOn: string;
  occurredOnLatest: string | null;
  odometerKm: number | null;
  odometerPrecision: RecordPrecision | null;
  performer: string | null;
  coverage: Coverage;
  workItems: Array<{ description: string; performed: boolean }>;
  notes: string | null;
  cost?: GuestCost | null;
  documents?: GuestDocument[];
};

export type GuestService = { name: string; evaluation: DueEvaluation };

export type GuestActionItem = {
  kind: ActionItemKind;
  title: string;
  priority: ActionItemPriority;
  inProgress: boolean;
  description: string | null;
};

export type GuestModificationCost =
  { kind: "came_with_car" } | { kind: "recorded"; cost: GuestCost };

export type GuestModification = Pick<
  ModificationFields,
  | "name"
  | "category"
  | "brand"
  | "partNumber"
  | "notes"
  | "status"
  | "fittedBeforeOwnership"
  | "originalPartKept"
> & {
  installed: ModificationPoint;
  removed: ModificationPoint;
  cost?: GuestModificationCost | null;
  documents?: GuestDocument[];
};

export type GuestWheels = {
  brand: string | null;
  model: string | null;
  front: WheelAxleSpec;
  rear: WheelAxleSpec;
};

export type GuestTireSet = {
  name: string;
  status: TireSetStatus;
  type: TireType;
  front: TireSize;
  rear: TireSize;
  distance: TireDistance;
  wheels: GuestWheels | null;
  cost?: GuestCost | null;
  documents?: GuestDocument[];
};

export type GuestFactory = {
  groups: Array<{
    label: string;
    rows: Array<{ label: string; value: string; code: string | null }>;
  }>;
  options: Array<{ label: string; options: Array<{ code: string; name: string | null }> }>;
  documents?: GuestDocument[];
};

export type GuestPhoto = {
  id: string;
  caption: string | null;
  date: { kind: "taken" | "added"; date: string };
  /** "Tartu, Estonia"; only with photo places. */
  place?: string;
  width: number;
  height: number;
  thumbnailWidth: number;
  thumbnailHeight: number;
};

export type GuestAlbum = { name: string; photos: GuestPhoto[] };

export type GuestView = {
  expiresAt: Date;
  summary: {
    model: string;
    /** "F87", "2020", "S55", "Long Beach Blue": the known parts. */
    facts: string[];
    /** The latest odometer reading and its Europe/Tallinn date. */
    odometer: { km: number; on: string } | null;
    tires: string | null;
    vin?: string;
    /** The vehicle image's attachment. */
    imageId: string | null;
    /** The owner's own picture instead of BMW's (M12i): it isn't mirrored. */
    imageIsOwn?: true;
  };
  history?: { events: GuestEvent[]; previousOwners: GuestEvent[] };
  maintenance?: { services: GuestService[]; items: GuestActionItem[] };
  spending?: GuestSpending;
  modifications?: { installed: GuestModification[]; removed: GuestModification[] };
  wheelsTires?: { sets: GuestTireSet[] };
  factory?: GuestFactory;
  albums?: GuestAlbum[];
};

/** What the repository reads for a link; lists the link doesn't need stay empty. */
export type GuestSnapshot = {
  today: string;
  vehicle: Pick<VehicleRecord, "model" | "chassis" | "modelYear" | "engine" | "vin" | "acquiredOn">;
  odometer: Pick<OdometerRecord, "km" | "measuredAt"> | null;
  facts: readonly FactoryFactRecord[];
  options: readonly FactoryOptionRecord[];
  imageAttachmentId: string | null;
  imageIsOwn: boolean;
  wheelSets: readonly WheelSetRecord[];
  tireSets: readonly TireSetRecord[];
  tirePeriods: readonly TireUsagePeriodRecord[];
  tireSetExpenses: readonly ExpenseRecord[];
  events: readonly ServiceEventRecord[];
  schedules: readonly MaintenanceScheduleRecord[];
  scheduleWorkItems: readonly ScheduleWorkItem[];
  actionItems: readonly ActionItemRecord[];
  modifications: readonly ModificationRecord[];
  modificationExpenses: readonly ExpenseRecord[];
  expenses: readonly StatisticsExpense[];
  attachments: readonly AttachmentRecord[];
  albums: ReadonlyArray<{ name: string; photos: readonly GalleryPhotoRecord[] }>;
};

/** Due status without the id of the event it is anchored on. */
function guestEvaluation(evaluation: DueEvaluation): DueEvaluation {
  const { status, partial, lastPerformed, distance, time, progress } = evaluation;
  return {
    status,
    partial,
    lastPerformed:
      lastPerformed?.source === "event" ? { ...lastPerformed, eventId: "" } : lastPerformed,
    distance,
    time,
    progress
  };
}

function guestWheels(wheels: WheelSetRecord | null): GuestWheels | null {
  return wheels
    ? { brand: wheels.brand, model: wheels.model, front: wheels.front, rear: wheels.rear }
    : null;
}

function guestPoint(point: ModificationPoint): ModificationPoint {
  return { on: point.on, precision: point.precision, km: point.km, kmPrecision: point.kmPrecision };
}

export function buildGuestView(
  snapshot: GuestSnapshot,
  scope: GuestScope,
  expiresAt: Date
): GuestView {
  const { vehicle, odometer } = snapshot;
  const documentsOf = (kind: AttachmentLink["kind"], id: string | null): GuestDocument[] =>
    snapshot.attachments
      .filter(
        ({ links }) =>
          guestDocumentAllowed(links, scope) &&
          links.some((link) => link.kind === kind && (id === null || link.id === id))
      )
      .map((file) => ({ id: file.id, name: file.displayName, kind: file.kind }));
  const documents = (kind: AttachmentLink["kind"], id: string | null) =>
    scope.documents ? { documents: documentsOf(kind, id) } : {};

  // Summary (always)
  const fact = (key: FactoryFactRecord["key"]) =>
    snapshot.facts.find((entry) => entry.key === key)?.value ?? null;
  const tires = composeWheelsTires({
    wheelSets: snapshot.wheelSets,
    tireSets: snapshot.tireSets,
    periods: snapshot.tirePeriods,
    expenses: snapshot.tireSetExpenses,
    attachmentCounts: {},
    reading: odometer
  });
  const setup = currentTireSetup(tires);
  const view: GuestView = {
    expiresAt,
    summary: {
      model: vehicle.model,
      facts: [
        vehicle.chassis ?? fact("series"),
        vehicle.modelYear === null
          ? (fact("production_date")?.slice(0, 4) ?? null)
          : String(vehicle.modelYear),
        vehicle.engine ?? fact("engine"),
        fact("paint")
      ].filter((part): part is string => part !== null && part.trim() !== ""),
      odometer: odometer ? { km: odometer.km, on: localCalendarDate(odometer.measuredAt) } : null,
      tires: setup ? tireSetName(setup.set) : null,
      ...(scope.vin && vehicle.vin ? { vin: vehicle.vin } : {}),
      imageId: snapshot.imageAttachmentId,
      ...(snapshot.imageAttachmentId && snapshot.imageIsOwn ? { imageIsOwn: true as const } : {})
    }
  };

  if (scope.history) {
    const history = buildHistory({
      events: snapshot.events,
      standaloneExpenses: [],
      filter: DEFAULT_HISTORY_FILTER
    });
    const event = (record: ServiceEventRecord): GuestEvent => ({
      occurredOn: record.occurredOn,
      occurredOnLatest: record.occurredOnLatest,
      odometerKm: record.odometerKm,
      odometerPrecision: record.odometerPrecision,
      performer: record.performer,
      coverage: record.coverage,
      workItems: record.workItems.map(({ description, performed }) => ({ description, performed })),
      notes: record.notes,
      ...(scope.costs ? { cost: guestCost(record.expenses) } : {}),
      ...documents("service_event", record.id)
    });
    view.history = {
      events: history.entries.flatMap((entry) =>
        entry.kind === "event" ? [event(entry.event)] : []
      ),
      previousOwners: history.previousOwnerEvents.map(event)
    };
  }

  if (scope.maintenance) {
    const schedules = composeScheduleViews({
      schedules: snapshot.schedules,
      workItems: snapshot.scheduleWorkItems,
      currentKm: odometer?.km ?? null,
      today: snapshot.today
    });
    view.maintenance = {
      services: schedules
        .filter(({ schedule }) => schedule.active)
        .map(({ name, evaluation }) => ({ name, evaluation: guestEvaluation(evaluation) })),
      // Issues first, then tasks, each in the owner's priority order (M11b follow-up).
      items: sortActionItems(snapshot.actionItems.filter(({ status }) => status !== "completed"))
        .sort((a, b) => Number(a.kind === "task") - Number(b.kind === "task"))
        .map((item) => ({
          kind: item.kind,
          title: item.title,
          priority: item.priority,
          inProgress: item.status === "in_progress",
          description: item.notes
        }))
    };
  }

  if (scope.costs) view.spending = guestSpending(snapshot.expenses, vehicle.acquiredOn);

  if (scope.modifications) {
    const cost = ({ record, expenses }: ModificationView): GuestModificationCost | null => {
      const total = guestCost(expenses);
      if (total) return { kind: "recorded", cost: total };
      return record.fittedBeforeOwnership ? { kind: "came_with_car" } : null;
    };
    const all = composeModificationViews({
      records: snapshot.modifications,
      expenses: snapshot.modificationExpenses,
      attachmentCounts: {}
    }).map((entry): GuestModification => {
      const { record } = entry;
      return {
        name: record.name,
        category: record.category,
        brand: record.brand,
        partNumber: record.partNumber,
        notes: record.notes,
        status: record.status,
        fittedBeforeOwnership: record.fittedBeforeOwnership,
        originalPartKept: record.originalPartKept,
        installed: guestPoint(record.installed),
        removed: guestPoint(record.removed),
        ...(scope.costs ? { cost: cost(entry) } : {}),
        ...documents("modification", record.id)
      };
    });
    view.modifications = {
      installed: all.filter(({ status }) => status === "installed"),
      removed: all.filter(({ status }) => status === "removed")
    };
  }

  if (scope.wheelsTires)
    view.wheelsTires = {
      sets: tires.tireSets.map((entry): GuestTireSet => ({
        name: tireSetName(entry.set),
        status: entry.status,
        type: entry.set.type,
        front: entry.set.front,
        rear: entry.set.rear,
        distance: entry.breakdown.distance,
        wheels: guestWheels(entry.status === "on_car" && setup ? setup.wheels : entry.wheels),
        ...(scope.costs ? { cost: guestCost(entry.expenses) } : {}),
        ...documents("tire_set", entry.set.id)
      }))
    };

  if (scope.factory)
    view.factory = {
      groups: factoryFactGroups(snapshot.facts, scope.vin ? vehicle.vin : null).map((group) => ({
        label: group.label,
        rows: group.rows.map(({ label, value, code }) => ({ label, value, code }))
      })),
      options: groupFactoryOptions(snapshot.options.map(factoryOptionView)).map((group) => ({
        label: group.label,
        options: group.options.map(({ code, name }) => ({ code, name }))
      })),
      ...documents("factory_specification", null)
    };

  const albums = snapshot.albums.filter(({ photos }) => photos.length > 0);
  if (albums.length > 0)
    view.albums = albums.map((album) => ({
      name: album.name,
      photos: album.photos.map((photo): GuestPhoto => ({
        id: photo.id,
        caption: photo.caption,
        date: galleryPhotoDate(photo),
        ...(scope.photoPlaces && photo.place ? { place: formatGalleryPlace(photo.place) } : {}),
        width: photo.width,
        height: photo.height,
        thumbnailWidth: photo.thumbnailWidth,
        thumbnailHeight: photo.thumbnailHeight
      }))
    }));
  return view;
}

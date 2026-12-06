/**
 * Milestone 5c one-off history import: the versioned file format and the pure rules the importer
 * applies before anything is written. File I/O, hashing, identifiers and the database live in the
 * server-side runner; everything here is deterministic and unit-tested with synthetic data only.
 */
import { z } from "zod";

import {
  COVERAGES,
  EXPENSE_CATEGORY_KEYS,
  IMPORT_RECORD_SOURCES,
  MAINTENANCE_CATALOGUE_KEYS,
  OWNERSHIP_SCOPES,
  RECORD_PRECISIONS,
  compareCalendarDates,
  isCalendarDate,
  isValidSourceReference,
  type Coverage,
  type ExpenseCategory,
  type ExpenseRecord,
  type MaintenanceCatalogueKey,
  type OwnershipScope,
  type RecordPrecision,
  type ServiceEventRecord
} from "./maintenance";
import type { ExpenseCreateInput, ServiceEventCreateInput } from "./maintenance-service";
import type { VehicleRecord } from "./vehicle-service";

export const HISTORY_IMPORT_FORMAT = "mboard-history-import";
export const HISTORY_IMPORT_VERSION = 1;
/** The JSON file itself; documents are separate files with their own 20 MB upload limit. */
export const HISTORY_IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;

export type ImportSource = (typeof IMPORT_RECORD_SOURCES)[number];

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const recordKey = z
  .string()
  .min(1)
  .max(100)
  .refine(
    (value) => value === value.trim() && !CONTROL.test(value),
    "Keys are trimmed text without control characters."
  );
const calendarDate = z.string().refine(isCalendarDate, "Expected a calendar date (YYYY-MM-DD).");
const kilometres = z.number().int().min(0).max(9_999_999);
const cents = z.number().int().min(0).max(1_000_000_000);
const sourceReference = z
  .string()
  .refine(isValidSourceReference, "Expected 1–120 trimmed characters without control characters.");
const trimmedText = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value === value.trim(), "Text must not start or end with spaces.");

const expenseCommon = {
  key: recordKey,
  category: z.enum(EXPENSE_CATEGORY_KEYS),
  /** `null` = unknown amount (never zero). */
  amountCents: cents.nullable(),
  amountPrecision: z.enum(RECORD_PRECISIONS),
  description: trimmedText(200).nullable(),
  documents: z.array(recordKey).max(20).optional()
};

/** A standalone expense: every field is explicit. */
const standaloneExpenseSchema = z
  .object({
    ...expenseCommon,
    date: calendarDate,
    dateLatest: calendarDate.nullable(),
    source: z.enum(IMPORT_RECORD_SOURCES),
    sourceReference: sourceReference.nullable()
  })
  .strict();

/** An event's expense: dates and provenance default to the event's. */
const eventExpenseSchema = z
  .object({
    ...expenseCommon,
    date: calendarDate.optional(),
    dateLatest: calendarDate.nullable().optional(),
    source: z.enum(IMPORT_RECORD_SOURCES).optional(),
    sourceReference: sourceReference.nullable().optional()
  })
  .strict();

const eventSchema = z
  .object({
    key: recordKey,
    ownership: z.enum(OWNERSHIP_SCOPES),
    date: calendarDate,
    dateLatest: calendarDate.nullable(),
    odometerKm: kilometres.nullable(),
    odometerPrecision: z.enum(RECORD_PRECISIONS).nullable(),
    performer: trimmedText(120).nullable(),
    coverage: z.enum(COVERAGES),
    source: z.enum(IMPORT_RECORD_SOURCES),
    sourceReference: sourceReference.nullable(),
    notes: z.string().min(1).max(2000).nullable(),
    workItems: z
      .array(
        z
          .object({
            description: trimmedText(300),
            schedule: z.enum(MAINTENANCE_CATALOGUE_KEYS).nullable()
          })
          .strict()
      )
      .min(1)
      .max(50),
    expenses: z.array(eventExpenseSchema).max(20).optional(),
    documents: z.array(recordKey).max(20).optional()
  })
  .strict();

export const historyImportFileSchema = z
  .object({
    format: z.literal(HISTORY_IMPORT_FORMAT),
    version: z.literal(HISTORY_IMPORT_VERSION),
    vehicle: z
      .object({
        vin: z.string().regex(/^[A-HJ-NPR-Z0-9]{17}$/i, "Expected a 17-character VIN."),
        acquisition: z
          .object({
            date: calendarDate,
            odometerKm: kilometres.nullable().optional(),
            priceCents: cents.nullable().optional(),
            /** Shown in the dry-run output only; never stored. */
            note: z.string().max(500).nullable().optional()
          })
          .strict()
          .optional()
      })
      .strict(),
    documents: z
      .array(
        z
          .object({
            key: recordKey,
            path: z.string().min(1).max(500),
            sha256: z.string().regex(/^[0-9a-f]{64}$/i, "Expected 64 hexadecimal characters."),
            displayName: trimmedText(120).refine(
              (value) => [...value].length >= 5,
              "Display names are 5–120 characters."
            )
          })
          .strict()
      )
      .max(200)
      .optional(),
    events: z.array(eventSchema).max(500).optional(),
    expenses: z.array(standaloneExpenseSchema).max(1000).optional()
  })
  .strict();

export type HistoryImportFile = z.infer<typeof historyImportFileSchema>;

// ---------------------------------------------------------------------------------------------
// Normalized plan input (defaults applied)

export type ImportExpense = {
  key: string;
  occurredOn: string;
  occurredOnLatest: string | null;
  category: ExpenseCategory;
  amountCents: number | null;
  amountPrecision: RecordPrecision;
  description: string | null;
  source: ImportSource;
  sourceReference: string | null;
  documents: string[];
};

export type ImportEvent = {
  key: string;
  ownershipScope: OwnershipScope;
  occurredOn: string;
  occurredOnLatest: string | null;
  odometerKm: number | null;
  odometerPrecision: RecordPrecision | null;
  performer: string | null;
  coverage: Coverage;
  source: ImportSource;
  sourceReference: string | null;
  notes: string | null;
  workItems: Array<{ description: string; schedule: MaintenanceCatalogueKey | null }>;
  documents: string[];
  expenses: ImportExpense[];
};

export type ImportDocument = {
  key: string;
  path: string;
  sha256: string;
  displayName: string;
};

export type ImportAcquisition = {
  date: string;
  odometerKm: number | null;
  priceCents: number | null;
  note: string | null;
};

export type NormalizedHistoryImport = {
  vin: string;
  acquisition: ImportAcquisition | null;
  documents: ImportDocument[];
  events: ImportEvent[];
  /** Standalone expenses. */
  expenses: ImportExpense[];
};

function issuePath(path: ReadonlyArray<PropertyKey>): string {
  return path.reduce<string>(
    (text, part) =>
      typeof part === "number"
        ? `${text}[${part}]`
        : text
          ? `${text}.${String(part)}`
          : String(part),
    ""
  );
}

/**
 * Parses and validates an import file. Error messages name the JSON path and the rule, never a
 * value from the file.
 */
export function parseHistoryImport(
  json: unknown
): { ok: true; value: NormalizedHistoryImport } | { ok: false; errors: string[] } {
  const parsed = historyImportFileSchema.safeParse(json);
  if (!parsed.success)
    return {
      ok: false,
      errors: parsed.error.issues.map(
        (issue) => `${issuePath(issue.path) || "file"}: ${issue.message}`
      )
    };
  const file = parsed.data;
  const value: NormalizedHistoryImport = {
    vin: file.vehicle.vin.toUpperCase(),
    acquisition: file.vehicle.acquisition
      ? {
          date: file.vehicle.acquisition.date,
          odometerKm: file.vehicle.acquisition.odometerKm ?? null,
          priceCents: file.vehicle.acquisition.priceCents ?? null,
          note: file.vehicle.acquisition.note ?? null
        }
      : null,
    documents: (file.documents ?? []).map((document) => ({
      ...document,
      sha256: document.sha256.toLowerCase()
    })),
    events: (file.events ?? []).map((event) => ({
      key: event.key,
      ownershipScope: event.ownership,
      occurredOn: event.date,
      occurredOnLatest: event.dateLatest,
      odometerKm: event.odometerKm,
      odometerPrecision: event.odometerPrecision,
      performer: event.performer,
      coverage: event.coverage,
      source: event.source,
      sourceReference: event.sourceReference,
      notes: event.notes,
      workItems: event.workItems,
      documents: event.documents ?? [],
      expenses: (event.expenses ?? []).map((expense) => ({
        key: expense.key,
        occurredOn: expense.date ?? event.date,
        // Without its own date an expense takes the event's whole date (range included).
        occurredOnLatest:
          expense.date === undefined
            ? expense.dateLatest === undefined
              ? event.dateLatest
              : expense.dateLatest
            : (expense.dateLatest ?? null),
        category: expense.category,
        amountCents: expense.amountCents,
        amountPrecision: expense.amountPrecision,
        description: expense.description,
        source: expense.source ?? event.source,
        sourceReference:
          expense.sourceReference === undefined ? event.sourceReference : expense.sourceReference,
        documents: expense.documents ?? []
      }))
    })),
    expenses: (file.expenses ?? []).map((expense) => ({
      key: expense.key,
      occurredOn: expense.date,
      occurredOnLatest: expense.dateLatest,
      category: expense.category,
      amountCents: expense.amountCents,
      amountPrecision: expense.amountPrecision,
      description: expense.description,
      source: expense.source,
      sourceReference: expense.sourceReference,
      documents: expense.documents ?? []
    }))
  };
  const errors = historyImportRuleErrors(value);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}

function dateRangeValid(occurredOn: string, latest: string | null): boolean {
  return latest === null || compareCalendarDates(latest, occurredOn) >= 0;
}

/** Cross-record rules that the schema alone cannot express. */
export function historyImportRuleErrors(value: NormalizedHistoryImport): string[] {
  const errors: string[] = [];
  const recordKeys = new Map<string, string>();
  const claimKey = (key: string, where: string) => {
    const previous = recordKeys.get(key);
    if (previous) errors.push(`${where}: key "${key}" is already used by ${previous}.`);
    else recordKeys.set(key, where);
  };
  const documentKeys = new Set<string>();
  const documentHashes = new Map<string, string>();
  const referenced = new Set<string>();
  value.documents.forEach((document, index) => {
    const where = `documents[${index}]`;
    if (documentKeys.has(document.key))
      errors.push(`${where}: document key "${document.key}" is listed twice.`);
    documentKeys.add(document.key);
    const sameFile = documentHashes.get(document.sha256);
    if (sameFile)
      errors.push(`${where}: the same file (SHA-256) is already listed as "${sameFile}".`);
    else documentHashes.set(document.sha256, document.key);
  });
  const checkDocuments = (keys: readonly string[], where: string) => {
    const seen = new Set<string>();
    for (const key of keys) {
      if (!documentKeys.has(key)) errors.push(`${where}: unknown document key "${key}".`);
      if (seen.has(key)) errors.push(`${where}: document key "${key}" is referenced twice.`);
      seen.add(key);
      referenced.add(key);
    }
  };
  const checkExpense = (expense: ImportExpense, where: string) => {
    claimKey(expense.key, where);
    if (!dateRangeValid(expense.occurredOn, expense.occurredOnLatest))
      errors.push(`${where}: dateLatest is before date.`);
    if (expense.amountPrecision === "approximate" && expense.amountCents === null)
      errors.push(`${where}: an approximate amount needs amountCents.`);
    checkDocuments(expense.documents, `${where}.documents`);
  };
  value.events.forEach((event, index) => {
    const where = `events[${index}]`;
    claimKey(event.key, where);
    if (!dateRangeValid(event.occurredOn, event.occurredOnLatest))
      errors.push(`${where}: dateLatest is before date.`);
    if ((event.odometerKm === null) !== (event.odometerPrecision === null))
      errors.push(`${where}: odometerPrecision must be null exactly when odometerKm is null.`);
    if (event.ownershipScope === "previous_owner") {
      if (event.expenses.length > 0)
        errors.push(`${where}: a previous owner's event cannot have expenses.`);
      event.workItems.forEach((item, itemIndex) => {
        if (item.schedule !== null)
          errors.push(
            `${where}.workItems[${itemIndex}]: previous-owner work is imported without a schedule link (schedule must be null).`
          );
      });
    }
    checkDocuments(event.documents, `${where}.documents`);
    event.expenses.forEach((expense, expenseIndex) =>
      checkExpense(expense, `${where}.expenses[${expenseIndex}]`)
    );
  });
  value.expenses.forEach((expense, index) => checkExpense(expense, `expenses[${index}]`));
  value.documents.forEach((document, index) => {
    if (!referenced.has(document.key))
      errors.push(
        `documents[${index}]: document "${document.key}" is not referenced by any record.`
      );
  });
  return errors;
}

// ---------------------------------------------------------------------------------------------
// Plan rules

export type ActiveScheduleRef = { id: string; catalogueKey: MaintenanceCatalogueKey | null };

export type ScheduleResolution =
  | { kind: "linked"; scheduleId: string }
  | { kind: "unlinked" }
  | { kind: "missing"; catalogueKey: MaintenanceCatalogueKey };

/**
 * A work item links to the vehicle's single active schedule with that catalogue key. A missing
 * schedule is an error unless `allowUnlinked`, when the item is imported unlinked (a warning).
 */
export function resolveWorkItemSchedule(
  catalogueKey: MaintenanceCatalogueKey | null,
  active: readonly ActiveScheduleRef[],
  allowUnlinked: boolean
): ScheduleResolution {
  if (catalogueKey === null) return { kind: "unlinked" };
  const matches = active.filter((schedule) => schedule.catalogueKey === catalogueKey);
  const [match] = matches;
  if (matches.length === 1 && match) return { kind: "linked", scheduleId: match.id };
  return allowUnlinked ? { kind: "unlinked" } : { kind: "missing", catalogueKey };
}

export type AcquisitionField = "acquiredOn" | "acquisitionKm" | "acquisitionPriceEurCents";

export type AcquisitionDecision =
  | {
      ok: true;
      /** Fields to set (currently unknown in MBoard). */
      set: Partial<Pick<VehicleRecord, AcquisitionField>>;
      /** Fields already holding the identical value (no-op). */
      unchanged: AcquisitionField[];
    }
  | { ok: false; conflicts: AcquisitionField[] };

/**
 * The file's acquisition fills unknown vehicle fields; an identical value is a no-op and a
 * different stored value is an error (never overwritten). A value the file leaves out is kept.
 */
export function decideAcquisition(
  vehicle: Pick<VehicleRecord, AcquisitionField>,
  acquisition: ImportAcquisition | null
): AcquisitionDecision {
  if (!acquisition) return { ok: true, set: {}, unchanged: [] };
  const wanted: Array<[AcquisitionField, string | number | null]> = [
    ["acquiredOn", acquisition.date],
    ["acquisitionKm", acquisition.odometerKm],
    ["acquisitionPriceEurCents", acquisition.priceCents]
  ];
  const set: Partial<Pick<VehicleRecord, AcquisitionField>> = {};
  const unchanged: AcquisitionField[] = [];
  const conflicts: AcquisitionField[] = [];
  for (const [field, value] of wanted) {
    if (value === null) continue;
    const current = vehicle[field];
    if (current === null) Object.assign(set, { [field]: value });
    else if (current === value) unchanged.push(field);
    else conflicts.push(field);
  }
  return conflicts.length > 0 ? { ok: false, conflicts } : { ok: true, set, unchanged };
}

/** The create input for one imported event (work items performed; expenses added separately). */
export function importedEventInput(
  event: ImportEvent,
  scheduleIds: ReadonlyArray<string | null>,
  idempotencyKey: string
): ServiceEventCreateInput {
  return {
    ownershipScope: event.ownershipScope,
    occurredOn: event.occurredOn,
    occurredOnLatest: event.occurredOnLatest,
    odometerKm: event.odometerKm,
    odometerPrecision: event.odometerPrecision,
    performer: event.performer,
    notes: event.notes,
    coverage: event.coverage,
    source: event.source,
    sourceReference: event.sourceReference,
    workItems: event.workItems.map((item, index) => ({
      description: item.description,
      scheduleId: scheduleIds[index] ?? null,
      performed: true
    })),
    idempotencyKey,
    expense: null
  };
}

export function importedExpenseInput(
  expense: ImportExpense,
  eventId: string | null,
  idempotencyKey: string
): ExpenseCreateInput {
  return {
    occurredOn: expense.occurredOn,
    occurredOnLatest: expense.occurredOnLatest,
    category: expense.category,
    amountCents: expense.amountCents,
    amountPrecision: expense.amountPrecision,
    description: expense.description,
    eventId,
    tireSetId: null,
    modificationId: null,
    source: expense.source,
    sourceReference: expense.sourceReference,
    idempotencyKey
  };
}

/**
 * Fields in which an already stored event differs from the planned import (empty = the same
 * content, so a re-run reports "already imported"). Expenses are compared separately.
 */
export function importedEventDifferences(
  existing: ServiceEventRecord,
  planned: ServiceEventCreateInput
): string[] {
  const fields: Array<[string, unknown, unknown]> = [
    ["ownership", existing.ownershipScope, planned.ownershipScope],
    ["date", existing.occurredOn, planned.occurredOn],
    ["dateLatest", existing.occurredOnLatest, planned.occurredOnLatest],
    ["odometerKm", existing.odometerKm, planned.odometerKm],
    ["odometerPrecision", existing.odometerPrecision, planned.odometerPrecision],
    ["performer", existing.performer, planned.performer],
    ["coverage", existing.coverage, planned.coverage],
    ["source", existing.source, planned.source],
    ["sourceReference", existing.sourceReference, planned.sourceReference],
    ["notes", existing.notes, planned.notes]
  ];
  const differences = fields.filter(([, a, b]) => a !== b).map(([name]) => name);
  const sameWork =
    existing.workItems.length === planned.workItems.length &&
    existing.workItems.every((item, index) => {
      const wanted = planned.workItems[index];
      return (
        wanted !== undefined &&
        item.description === wanted.description &&
        item.scheduleId === wanted.scheduleId &&
        item.performed === wanted.performed
      );
    });
  if (!sameWork) differences.push("workItems");
  return differences;
}

export function importedExpenseDifferences(
  existing: ExpenseRecord,
  planned: ExpenseCreateInput
): string[] {
  const fields: Array<[string, unknown, unknown]> = [
    ["date", existing.occurredOn, planned.occurredOn],
    ["dateLatest", existing.occurredOnLatest, planned.occurredOnLatest],
    ["category", existing.category, planned.category],
    ["amountCents", existing.amountCents, planned.amountCents],
    ["amountPrecision", existing.amountPrecision, planned.amountPrecision],
    ["description", existing.description, planned.description],
    ["event", existing.eventId, planned.eventId],
    ["source", existing.source, planned.source],
    ["sourceReference", existing.sourceReference, planned.sourceReference]
  ];
  return fields.filter(([, a, b]) => a !== b).map(([name]) => name);
}

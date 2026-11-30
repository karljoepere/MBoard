/**
 * Milestone 5c one-off history importer (owner-run CLI; see docs/IMPORT_FORMAT.md and ADR-017).
 *
 * Dry run by default: the file, owner, vehicle, schedules, documents and idempotency state are
 * validated and a plan is printed, with nothing written (no rows, no files). With `apply` every
 * database write happens in one transaction through the same domain services and owner-scoped
 * repositories as the web app, on the application role with the owner's RLS context. Document
 * files are written (file before row, through `AttachmentService`) and removed again if the run
 * fails. Output never contains document contents; audit rows never contain file names.
 */
import "server-only";

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import {
  ATTACHMENT_MAX_BYTES,
  AttachmentService,
  HISTORY_IMPORT_MAX_FILE_BYTES,
  MaintenanceService,
  VehicleService,
  decideAcquisition,
  importedEventDifferences,
  importedEventInput,
  importedExpenseDifferences,
  importedExpenseInput,
  parseHistoryImport,
  resolveWorkItemSchedule,
  summarizeRecordedCosts,
  type ActiveScheduleRef,
  type AttachmentLogger,
  type AttachmentRecord,
  type AttachmentTarget,
  type ApplicationPrincipal,
  type ExpenseCreateInput,
  type FileStorage,
  type ImportDocument,
  type ImportEvent,
  type ImportExpense,
  type NormalizedHistoryImport,
  type ServiceEventCreateInput,
  type UploadProcessorPort,
  type VehicleRecord,
  type VehicleWrite
} from "@mboard/domain";
import {
  AttachmentRepository,
  GarageRepository,
  IdentityRepository,
  MaintenanceRepository,
  OdometerRepository,
  transactionScopedDatabase,
  type MBoardDatabase
} from "@mboard/db";

import {
  formatDateRange,
  formatEuroCents,
  formatEuroCentsWithPrecision
} from "../maintenance-presentation";

/** Fixed MBoard namespace for import idempotency keys (UUIDv5). Never change it. */
export const HISTORY_IMPORT_NAMESPACE = "5c1d8e0a-7b42-4f6e-9a3d-2e8b6f4c1a90";

function uuidBytes(uuid: string): Buffer {
  const hex = uuid.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new RangeError("Invalid UUID namespace.");
  return Buffer.from(hex, "hex");
}

/** RFC 9562 UUID version 5 (SHA-1, name-based). */
export function uuidV5(namespace: string, name: string): string {
  const digest = createHash("sha1")
    .update(uuidBytes(namespace))
    .update(Buffer.from(name, "utf8"))
    .digest();
  const bytes = digest.subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The deterministic idempotency key of one imported record: namespace + vehicle + kind + key.
 * Record keys contain no control characters, so the newline separator is unambiguous.
 */
export function importIdempotencyKey(
  vehicleId: string,
  kind: "event" | "expense",
  key: string
): string {
  return uuidV5(HISTORY_IMPORT_NAMESPACE, `${vehicleId}\n${kind}\n${key}`);
}

export type HistoryImportOptions = {
  filePath: string;
  ownerEmail: string;
  apply: boolean;
  allowUnlinked: boolean;
  appEnv: string;
  /** The application (runtime) role connection; never the migration owner. */
  db: MBoardDatabase;
  storage: FileStorage;
  processor: UploadProcessorPort;
  quotaBytes: number;
  write: (line: string) => void;
  clock?: () => Date;
  /**
   * Test hook for fault injection: called inside the apply transaction after each record or
   * document link was written. Throwing rolls everything back.
   */
  afterWrite?: (step: {
    kind: "event" | "expense" | "document" | "vehicle";
    key: string;
  }) => void | Promise<void>;
};

export type HistoryImportOutcome =
  | { ok: true; mode: "dry_run" | "applied" | "nothing_to_do" }
  | { ok: false; stage: "refused" | "invalid" | "plan" | "apply" };

class ImportFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportFailure";
  }
}

/** Passes every operation through and remembers the keys it wrote (for cleanup on failure). */
class RecordingFileStorage implements FileStorage {
  readonly written: string[] = [];
  constructor(private readonly inner: FileStorage) {}
  async put(data: Uint8Array): Promise<string> {
    const key = await this.inner.put(data);
    this.written.push(key);
    return key;
  }
  readStream(key: string) {
    return this.inner.readStream(key);
  }
  delete(key: string) {
    return this.inner.delete(key);
  }
  exists(key: string) {
    return this.inner.exists(key);
  }
  entries() {
    return this.inner.entries();
  }
}

/** The dry run must never write a file; any attempt is a programming error. */
class NoWriteFileStorage extends RecordingFileStorage {
  override async put(): Promise<string> {
    throw new Error("The dry run must not write files.");
  }
}

type DocumentPlan = {
  document: ImportDocument;
  bytes: Uint8Array;
  /** SHA-256 of the stored form (PDFs unchanged; images processed to WebP). */
  storedSha256: string;
  existing: AttachmentRecord | null;
  targets: Array<{
    target: AttachmentTarget | null;
    recordKey: string;
    recordKind: "event" | "expense";
  }>;
};

type ExpensePlan = {
  expense: ImportExpense;
  idempotencyKey: string;
  parentKey: string | null;
  existing: string | null;
};

type EventPlan = {
  event: ImportEvent;
  idempotencyKey: string;
  scheduleIds: Array<string | null>;
  existing: string | null;
  expenses: ExpensePlan[];
};

type Plan = {
  principal: ApplicationPrincipal;
  vehicle: VehicleRecord;
  file: NormalizedHistoryImport;
  events: EventPlan[];
  expenses: ExpensePlan[];
  documents: DocumentPlan[];
  acquisitionSet: Partial<VehicleWrite>;
  acquisitionUnchanged: string[];
  warnings: string[];
};

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function services(db: MBoardDatabase, options: HistoryImportOptions, storage: FileStorage) {
  const garage = new GarageRepository(db);
  const odometer = new OdometerRepository(db);
  const log: AttachmentLogger = (event, detail) =>
    options.write(`  [storage] ${event}${detail?.code ? ` code=${detail.code}` : ""}`);
  return {
    vehicles: new VehicleService(garage, odometer),
    maintenance: new MaintenanceService(
      garage,
      odometer,
      new MaintenanceRepository(db),
      options.clock
    ),
    attachments: new AttachmentService(
      garage,
      new AttachmentRepository(db),
      storage,
      options.processor,
      { quotaBytes: options.quotaBytes, log }
    )
  };
}

function vehicleWrite(vehicle: VehicleRecord): VehicleWrite {
  return {
    registrationNumber: vehicle.registrationNumber,
    vin: vehicle.vin,
    model: vehicle.model,
    chassis: vehicle.chassis,
    modelYear: vehicle.modelYear,
    engine: vehicle.engine,
    fuelType: vehicle.fuelType,
    preferredFuelGrade: vehicle.preferredFuelGrade,
    fuelTankLiters: vehicle.fuelTankLiters,
    acquiredOn: vehicle.acquiredOn,
    acquisitionKm: vehicle.acquisitionKm,
    acquisitionPriceEurCents: vehicle.acquisitionPriceEurCents
  };
}

const ACQUISITION_LABEL: Record<string, string> = {
  acquiredOn: "acquisition date",
  acquisitionKm: "acquisition odometer",
  acquisitionPriceEurCents: "acquisition price"
};

/** Reads the document files (inside the import file's directory only) and checks each SHA-256. */
async function readDocuments(
  file: NormalizedHistoryImport,
  baseDirectory: string,
  errors: string[]
): Promise<Map<string, Uint8Array>> {
  const contents = new Map<string, Uint8Array>();
  for (const [index, document] of file.documents.entries()) {
    const where = `documents[${index}] "${document.key}"`;
    const full = resolve(baseDirectory, document.path);
    const fromBase = relative(baseDirectory, full);
    if (
      isAbsolute(document.path) ||
      fromBase === "" ||
      fromBase === ".." ||
      fromBase.startsWith(`..${sep}`) ||
      isAbsolute(fromBase)
    ) {
      errors.push(`${where}: the path must be relative and inside the import file's directory.`);
      continue;
    }
    try {
      const info = await stat(full);
      if (!info.isFile()) {
        errors.push(`${where}: the path is not a file.`);
        continue;
      }
      if (info.size > ATTACHMENT_MAX_BYTES) {
        errors.push(`${where}: the file is larger than 20 MB.`);
        continue;
      }
      const bytes = new Uint8Array(await readFile(full));
      if (sha256Hex(bytes) !== document.sha256) {
        errors.push(`${where}: SHA-256 mismatch; the file differs from the one listed.`);
        continue;
      }
      contents.set(document.key, bytes);
    } catch {
      errors.push(`${where}: the file cannot be read.`);
    }
  }
  return contents;
}

async function buildPlan(
  options: HistoryImportOptions,
  file: NormalizedHistoryImport,
  errors: string[]
): Promise<Plan | null> {
  const principal = await new IdentityRepository(options.db).principalByEmail(options.ownerEmail);
  if (!principal) {
    errors.push("Owner: no admitted MBoard user has this email.");
    return null;
  }
  const { vehicles, maintenance, attachments } = services(
    options.db,
    options,
    new NoWriteFileStorage(options.storage)
  );
  // Only this owner's active vehicles are searched: another owner's VIN is simply not found.
  const vehicle =
    (await vehicles.list(principal)).find(
      (candidate) => candidate.vin?.toUpperCase() === file.vin
    ) ?? null;
  if (!vehicle) {
    errors.push("Vehicle: this owner has no active vehicle with the file's VIN.");
    return null;
  }

  const warnings: string[] = [];
  const acquisition = decideAcquisition(vehicle, file.acquisition);
  if (!acquisition.ok)
    errors.push(
      `Acquisition: the vehicle already has a different ${acquisition.conflicts
        .map((field) => ACQUISITION_LABEL[field])
        .join(", ")}; it is never overwritten.`
    );

  const view = await maintenance.view(principal, vehicle.id);
  if (!view) {
    errors.push("Vehicle: the maintenance view could not be read.");
    return null;
  }
  const active: ActiveScheduleRef[] = view.active.map((item) => ({
    id: item.schedule.id,
    catalogueKey: item.schedule.type.kind === "catalogue" ? item.schedule.type.key : null
  }));

  const acquiredOn = file.acquisition?.date ?? vehicle.acquiredOn;
  const eventIds = new Map<string, string | null>();
  const planExpense = async (
    expense: ImportExpense,
    where: string,
    parentKey: string | null
  ): Promise<ExpensePlan> => {
    const idempotencyKey = importIdempotencyKey(vehicle.id, "expense", expense.key);
    const found = await maintenance.expenseByIdempotencyKey(principal, vehicle.id, idempotencyKey);
    if (found === "conflict") {
      errors.push(`${where}: its key is already used by a record of another vehicle.`);
      return { expense, idempotencyKey, parentKey, existing: null };
    }
    if (found) {
      const parentId = parentKey === null ? null : (eventIds.get(parentKey) ?? "missing");
      const differences = importedExpenseDifferences(
        found,
        importedExpenseInput(expense, parentId, idempotencyKey)
      );
      if (differences.length > 0)
        errors.push(
          `${where}: already imported with different content (${differences.join(", ")}).`
        );
      return { expense, idempotencyKey, parentKey, existing: found.id };
    }
    return { expense, idempotencyKey, parentKey, existing: null };
  };

  const events: EventPlan[] = [];
  for (const [index, event] of file.events.entries()) {
    const where = `events[${index}] "${event.key}"`;
    const scheduleIds = event.workItems.map((item, itemIndex) => {
      const resolution = resolveWorkItemSchedule(item.schedule, active, options.allowUnlinked);
      if (resolution.kind === "linked") return resolution.scheduleId;
      if (item.schedule !== null) {
        if (resolution.kind === "missing")
          errors.push(
            `${where}.workItems[${itemIndex}]: the vehicle has no single active "${item.schedule}" schedule (create it, or use --allow-unlinked).`
          );
        else
          warnings.push(
            `${where}.workItems[${itemIndex}]: no single active "${item.schedule}" schedule; imported unlinked (--allow-unlinked).`
          );
      }
      return null;
    });
    if (acquiredOn && event.ownershipScope === "previous_owner" && event.occurredOn > acquiredOn)
      warnings.push(`${where}: a previous owner's job is dated after the acquisition date.`);
    if (
      acquiredOn &&
      event.ownershipScope === "owner" &&
      (event.occurredOnLatest ?? event.occurredOn) < acquiredOn
    )
      warnings.push(`${where}: an owner-period job is dated before the acquisition date.`);
    const idempotencyKey = importIdempotencyKey(vehicle.id, "event", event.key);
    const found = await maintenance.eventByIdempotencyKey(principal, vehicle.id, idempotencyKey);
    let existing: string | null = null;
    if (found === "conflict")
      errors.push(`${where}: its key is already used by a record of another vehicle.`);
    else if (found) {
      existing = found.id;
      const differences = importedEventDifferences(
        found,
        importedEventInput(event, scheduleIds, idempotencyKey)
      );
      if (differences.length > 0)
        errors.push(
          `${where}: already imported with different content (${differences.join(", ")}).`
        );
    }
    eventIds.set(event.key, existing);
    const expenses: ExpensePlan[] = [];
    for (const [expenseIndex, expense] of event.expenses.entries())
      expenses.push(
        await planExpense(expense, `${where}.expenses[${expenseIndex}] "${expense.key}"`, event.key)
      );
    events.push({ event, idempotencyKey, scheduleIds, existing, expenses });
  }
  const expenses: ExpensePlan[] = [];
  for (const [index, expense] of file.expenses.entries())
    expenses.push(await planExpense(expense, `expenses[${index}] "${expense.key}"`, null));

  // Documents: read, verify, check they will be accepted, and find copies already stored.
  const contents = await readDocuments(file, dirname(resolve(options.filePath)), errors);
  const stored = await attachments.vehicleAttachments(principal, vehicle.id);
  const storedBySha = new Map((stored?.attachments ?? []).map((record) => [record.sha256, record]));
  const recordIds = new Map<string, { kind: "event" | "expense"; id: string | null }>();
  for (const plan of events) {
    recordIds.set(plan.event.key, { kind: "event", id: plan.existing });
    for (const expense of plan.expenses)
      recordIds.set(expense.expense.key, { kind: "expense", id: expense.existing });
  }
  for (const plan of expenses)
    recordIds.set(plan.expense.key, { kind: "expense", id: plan.existing });
  const references = new Map<string, string[]>();
  const reference = (documentKeys: readonly string[], recordKey: string) => {
    for (const key of documentKeys)
      references.set(key, [...(references.get(key) ?? []), recordKey]);
  };
  for (const plan of events) {
    reference(plan.event.documents, plan.event.key);
    for (const expense of plan.expenses) reference(expense.expense.documents, expense.expense.key);
  }
  for (const plan of expenses) reference(plan.expense.documents, plan.expense.key);

  const documents: DocumentPlan[] = [];
  for (const [index, document] of file.documents.entries()) {
    const bytes = contents.get(document.key);
    if (!bytes) continue;
    const processed = await options.processor.process(bytes, document.displayName);
    if (!processed.ok) {
      errors.push(
        `documents[${index}] "${document.key}": the file would be refused (${processed.error}).`
      );
      continue;
    }
    const existing = storedBySha.get(processed.value.sha256) ?? null;
    documents.push({
      document,
      bytes,
      storedSha256: processed.value.sha256,
      existing,
      targets: (references.get(document.key) ?? []).map((recordKey) => {
        const record = recordIds.get(recordKey);
        return {
          recordKey,
          recordKind: record?.kind ?? "event",
          target:
            record?.id != null
              ? { kind: record.kind === "event" ? "service_event" : "expense", id: record.id }
              : null
        };
      })
    });
  }

  return {
    principal,
    vehicle,
    file,
    events,
    expenses,
    documents,
    acquisitionSet: acquisition.ok ? acquisition.set : {},
    acquisitionUnchanged: acquisition.ok ? acquisition.unchanged : [],
    warnings
  };
}

function isLinked(document: DocumentPlan, target: AttachmentTarget | null): boolean {
  return (
    target !== null &&
    document.existing !== null &&
    document.existing.links.some((link) => link.kind === target.kind && link.id === target.id)
  );
}

function amountText(expense: ImportExpense): string {
  return formatEuroCentsWithPrecision(expense.amountCents, expense.amountPrecision);
}

function status(existing: string | null): string {
  return existing ? "already imported" : "new";
}

function printPlan(plan: Plan, options: HistoryImportOptions): number {
  const { write } = options;
  const allExpenses = [...plan.events.flatMap((event) => event.expenses), ...plan.expenses];
  const costs = summarizeRecordedCosts(allExpenses.map((plan) => plan.expense));
  const workItems = plan.events.flatMap((event) => event.scheduleIds);
  const linked = workItems.filter((id) => id !== null).length;
  const owner = plan.events.filter((event) => event.event.ownershipScope === "owner").length;
  const links = plan.documents.flatMap((document) =>
    document.targets.map((target) => isLinked(document, target.target))
  );
  const newRecords =
    plan.events.filter((event) => !event.existing).length +
    allExpenses.filter((expense) => !expense.existing).length;

  write(`Vehicle: ${plan.vehicle.model} (matched by VIN within the owner's garage)`);
  const setFields = Object.keys(plan.acquisitionSet);
  if (!plan.file.acquisition) write("Acquisition: not in the file");
  else {
    write(
      `Acquisition: ${
        setFields.length
          ? `will set ${setFields.map((field) => ACQUISITION_LABEL[field]).join(", ")}`
          : "nothing to set"
      }${
        plan.acquisitionUnchanged.length
          ? ` · already identical: ${plan.acquisitionUnchanged.map((field) => ACQUISITION_LABEL[field]).join(", ")}`
          : ""
      }`
    );
    if (!options.apply && plan.file.acquisition.note)
      write(`  Note (dry run only, not stored): ${plan.file.acquisition.note}`);
  }
  write(
    `Events: ${plan.events.length} (${owner} owner, ${plan.events.length - owner} previous owner) · ${
      plan.events.filter((event) => !event.existing).length
    } new · ${plan.events.filter((event) => event.existing).length} already imported`
  );
  write(
    `Work items: ${workItems.length} (${linked} linked to schedules, ${workItems.length - linked} unlinked)`
  );
  write(
    `Expenses: ${allExpenses.length} · total ${costs.approximateCount ? "≈" : ""}${formatEuroCents(
      costs.recordedCents
    )} across ${costs.knownCount} known amounts${
      costs.approximateCount ? ` (${costs.approximateCount} approximate)` : ""
    }${costs.unknownCount ? ` · ${costs.unknownCount} unknown amount(s)` : ""} · ${
      allExpenses.filter((expense) => !expense.existing).length
    } new · ${allExpenses.filter((expense) => expense.existing).length} already imported`
  );
  write(
    `Documents: ${plan.documents.length} (${plan.documents.filter((document) => !document.existing).length} to upload, ${
      plan.documents.filter((document) => document.existing).length
    } already stored)`
  );
  write(
    `Document links: ${links.length} (${links.filter((done) => !done).length} new, ${links.filter(Boolean).length} existing)`
  );
  write("Records:");
  for (const event of plan.events) {
    const amounts = event.expenses.map((expense) => amountText(expense.expense));
    write(
      `  event   ${event.event.key} · ${formatDateRange(event.event.occurredOn, event.event.occurredOnLatest)} · ${
        event.event.performer ?? "—"
      } · ${amounts.length ? amounts.join(" + ") : "no cost"}${
        event.event.ownershipScope === "previous_owner" ? " · previous owner" : ""
      } · ${status(event.existing)}`
    );
    for (const expense of event.expenses)
      write(
        `    expense ${expense.expense.key} · ${formatDateRange(expense.expense.occurredOn, expense.expense.occurredOnLatest)} · ${
          event.event.performer ?? "—"
        } · ${amountText(expense.expense)} · ${status(expense.existing)}`
      );
  }
  for (const expense of plan.expenses)
    write(
      `  expense ${expense.expense.key} · ${formatDateRange(expense.expense.occurredOn, expense.expense.occurredOnLatest)} · — · ${amountText(
        expense.expense
      )} · ${status(expense.existing)}`
    );
  if (plan.warnings.length) {
    write(`Warnings (${plan.warnings.length}):`);
    for (const warning of plan.warnings) write(`  - ${warning}`);
  }
  return (
    newRecords + links.filter((done) => !done).length + Object.keys(plan.acquisitionSet).length
  );
}

function failure(result: { ok: false; error: string }, what: string): never {
  throw new ImportFailure(`${what}: refused (${result.error}).`);
}

/** All writes of one run, inside the caller's transaction. */
async function applyPlan(
  plan: Plan,
  db: MBoardDatabase,
  options: HistoryImportOptions,
  storage: RecordingFileStorage
): Promise<void> {
  const { vehicles, maintenance, attachments } = services(db, options, storage);
  const { principal, vehicle } = plan;
  const step = async (kind: "event" | "expense" | "document" | "vehicle", key: string) => {
    if (options.afterWrite) await options.afterWrite({ kind, key });
  };

  if (Object.keys(plan.acquisitionSet).length > 0) {
    const current = (await vehicles.list(principal)).find((item) => item.id === vehicle.id);
    if (!current) throw new ImportFailure("Vehicle: no longer available.");
    const decision = decideAcquisition(current, plan.file.acquisition);
    if (!decision.ok) throw new ImportFailure("Acquisition: changed since the plan was made.");
    if (Object.keys(decision.set).length > 0) {
      const updated = await vehicles.update(principal, vehicle.id, {
        ...vehicleWrite(current),
        ...decision.set
      });
      if (!updated) throw new ImportFailure("Acquisition: the vehicle could not be updated.");
      await step("vehicle", "acquisition");
    }
  }

  const ids = new Map<string, { kind: "event" | "expense"; id: string }>();
  const createExpense = async (planned: ExpensePlan, eventId: string | null) => {
    if (planned.existing) {
      ids.set(planned.expense.key, { kind: "expense", id: planned.existing });
      return;
    }
    const input: ExpenseCreateInput = importedExpenseInput(
      planned.expense,
      eventId,
      planned.idempotencyKey
    );
    const result = await maintenance.createExpense(principal, vehicle.id, input);
    if (!result.ok) failure(result, `Expense "${planned.expense.key}"`);
    if (!result.value.created) {
      const differences = importedExpenseDifferences(result.value.record, input);
      if (differences.length)
        throw new ImportFailure(`Expense "${planned.expense.key}": stored with different content.`);
    }
    ids.set(planned.expense.key, { kind: "expense", id: result.value.record.id });
    await step("expense", planned.expense.key);
  };

  for (const planned of plan.events) {
    let eventId = planned.existing;
    if (!eventId) {
      const input: ServiceEventCreateInput = importedEventInput(
        planned.event,
        planned.scheduleIds,
        planned.idempotencyKey
      );
      const result = await maintenance.createEvent(principal, vehicle.id, input);
      if (!result.ok) failure(result, `Event "${planned.event.key}"`);
      if (!result.value.created && importedEventDifferences(result.value.record, input).length)
        throw new ImportFailure(`Event "${planned.event.key}": stored with different content.`);
      eventId = result.value.record.id;
      await step("event", planned.event.key);
    }
    ids.set(planned.event.key, { kind: "event", id: eventId });
    for (const expense of planned.expenses) await createExpense(expense, eventId);
  }
  for (const planned of plan.expenses) await createExpense(planned, null);

  for (const planned of plan.documents) {
    const targets = planned.targets.map(({ recordKey }) => {
      const record = ids.get(recordKey);
      if (!record) throw new ImportFailure(`Document "${planned.document.key}": unknown record.`);
      return {
        kind: record.kind === "event" ? ("service_event" as const) : ("expense" as const),
        id: record.id
      };
    });
    let attachmentId = planned.existing?.id ?? null;
    const remaining = [...targets];
    if (!attachmentId) {
      const first = remaining.shift();
      if (!first) continue;
      const uploaded = await attachments.upload(principal, vehicle.id, {
        target: first,
        originalName: planned.document.displayName,
        bytes: planned.bytes
      });
      if (!uploaded.ok) failure(uploaded, `Document "${planned.document.key}"`);
      if (uploaded.value.sha256 !== planned.storedSha256)
        throw new ImportFailure(`Document "${planned.document.key}": stored content differs.`);
      attachmentId = uploaded.value.id;
      await step("document", planned.document.key);
    }
    for (const target of remaining) {
      if (
        planned.existing?.links.some((link) => link.kind === target.kind && link.id === target.id)
      )
        continue;
      const linked = await attachments.link(principal, vehicle.id, attachmentId, target);
      if (!linked.ok) failure(linked, `Document "${planned.document.key}"`);
      await step("document", planned.document.key);
    }
  }
}

/** Runs the importer; returns the outcome and writes human-readable output through `write`. */
export async function runHistoryImport(
  options: HistoryImportOptions
): Promise<HistoryImportOutcome> {
  const { write } = options;
  write(
    options.apply
      ? "MBoard history import · APPLY (one transaction; all or nothing)"
      : "MBoard history import · DRY RUN (nothing will be written)"
  );
  if (options.appEnv === "production") {
    write("Refused: the history importer does not run with APP_ENV=production.");
    return { ok: false, stage: "refused" };
  }

  let json: unknown;
  try {
    const info = await stat(options.filePath);
    if (!info.isFile() || info.size > HISTORY_IMPORT_MAX_FILE_BYTES) {
      write("Error: the import file is missing, not a file or larger than 5 MB.");
      return { ok: false, stage: "invalid" };
    }
    json = JSON.parse(await readFile(options.filePath, "utf8"));
  } catch {
    write("Error: the import file cannot be read as UTF-8 JSON.");
    return { ok: false, stage: "invalid" };
  }
  const parsed = parseHistoryImport(json);
  if (!parsed.ok) {
    write(`The import file is invalid (${parsed.errors.length} problem(s)):`);
    for (const error of parsed.errors) write(`  - ${error}`);
    return { ok: false, stage: "invalid" };
  }

  const errors: string[] = [];
  const plan = await buildPlan(options, parsed.value, errors);
  if (plan) printPlan(plan, options);
  if (errors.length > 0 || !plan) {
    write(`Errors (${errors.length}) — nothing was written:`);
    for (const error of errors) write(`  - ${error}`);
    return { ok: false, stage: "plan" };
  }
  const pending =
    plan.events.some((event) => !event.existing || event.expenses.some((e) => !e.existing)) ||
    plan.expenses.some((expense) => !expense.existing) ||
    plan.documents.some(
      (document) =>
        !document.existing || document.targets.some((target) => !isLinked(document, target.target))
    ) ||
    Object.keys(plan.acquisitionSet).length > 0;

  if (!options.apply) {
    write(
      pending
        ? "Dry run complete; nothing was written. Run again with --apply to import."
        : "Dry run complete; nothing was written. Everything in the file is already imported."
    );
    return { ok: true, mode: "dry_run" };
  }
  if (!pending) {
    write("Nothing to import: every record and link is already in MBoard. Nothing was changed.");
    return { ok: true, mode: "nothing_to_do" };
  }

  const storage = new RecordingFileStorage(options.storage);
  try {
    await options.db.transaction(async (tx) => {
      await applyPlan(plan, transactionScopedDatabase(tx), options, storage);
    });
  } catch (error) {
    // Roll back the files too: none of this run's files may outlive its rolled-back rows.
    for (const key of storage.written) {
      try {
        await options.storage.delete(key);
      } catch {
        write("  [storage] import.cleanup_failed (run pnpm storage:verify)");
      }
    }
    write(
      `Import failed and was rolled back; nothing was written. ${
        error instanceof ImportFailure ? error.message : "Unexpected error (details withheld)."
      }`
    );
    if (!(error instanceof ImportFailure)) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code: unknown }).code)
          : "unknown";
      write(`  error code: ${code}`);
    }
    return { ok: false, stage: "apply" };
  }
  write("Import complete: every record above was written in one transaction.");
  return { ok: true, mode: "applied" };
}

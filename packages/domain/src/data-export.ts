/**
 * Milestone 11a (ADR-024): "Download all my data". Pure rules only: what the ZIP contains, how
 * its entries are named, the CSV files and the manifest. The owner-scoped read and the ZIP
 * stream are ports; nothing here performs I/O.
 *
 * Every row type names its fields explicitly. Storage keys travel only in `ExportFile.storageKey`
 * (never in an entry's content), and no type has a credential, checksum or raw telemetry field.
 */
import { sanitizeDisplayName } from "./attachments";
import { fuelGradeLabel, fuelStationName, type FuelGrade, type FuelStationRef } from "./fuel";
import { gallerySortTime, zonedWallTime } from "./gallery";
import { expenseCategoryLabel, type ExpenseCategory } from "./maintenance";
import type { ApplicationPrincipal } from "./vehicle-service";

// ---------------------------------------------------------------------------------------------
// The snapshot (one consistent read of everything the owner has)

/** A row whose fields are exported as they are. */
export type ExportRow = Record<string, unknown> & { id?: string };

export type ExportVehicle = ExportRow & {
  id: string;
  model: string;
  vin: string | null;
  archivedAt: Date | null;
};

export type ExportExpense = ExportRow & {
  id: string;
  vehicleId: string;
  occurredOn: string;
  category: ExpenseCategory;
  /** `null` = unknown, never zero. */
  amountCents: number | null;
  amountPrecision: "exact" | "approximate";
  description: string | null;
  eventId: string | null;
  tireSetId: string | null;
  modificationId: string | null;
};

export type ExportServiceEvent = ExportRow & {
  id: string;
  vehicleId: string;
  occurredOn: string;
  occurredOnLatest: string | null;
  odometerKm: number | null;
  odometerPrecision: "exact" | "approximate" | null;
  performer: string | null;
  notes: string | null;
  ownershipScope: "owner" | "previous_owner";
  coverage: "none" | "warranty" | "insurance";
  workItems: Array<ExportRow & { description: string; performed: boolean }>;
};

export type ExportRefuel = ExportRow & {
  id: string;
  vehicleId: string;
  stationId: string;
  refuelledAt: Date;
  grade: FuelGrade;
  litres: number;
  totalCents: number;
  expenseId: string;
};

export type ExportAttachment = {
  id: string;
  vehicleId: string;
  storageKey: string;
  displayName: string;
  mediaType: string;
  kind: "document" | "image";
  byteSize: number;
  createdAt: Date;
  links: Array<{ kind: string; id: string }>;
};

export type ExportGalleryPhoto = {
  id: string;
  vehicleId: string;
  storageKey: string;
  byteSize: number;
  width: number;
  height: number;
  caption: string | null;
  takenLocal: string | null;
  placeName: string | null;
  placeCountryCode: string | null;
  createdAt: Date;
};

export type ExportSnapshot = {
  owner: { email: string; role: "member" | "administrator" };
  /** The newest applied migration's name. */
  migration: string | null;
  vehicles: ExportVehicle[];
  odometerReadings: ExportRow[];
  maintenanceCustomTypes: ExportRow[];
  maintenanceSchedules: ExportRow[];
  serviceEvents: ExportServiceEvent[];
  expenses: ExportExpense[];
  actionItems: ExportRow[];
  attachments: ExportAttachment[];
  wheelSets: ExportRow[];
  tireSets: ExportRow[];
  tireUsagePeriods: ExportRow[];
  fuelStations: Array<ExportRow & { id: string } & FuelStationRef>;
  refuels: ExportRefuel[];
  modifications: ExportRow[];
  factoryFacts: ExportRow[];
  factoryOptions: ExportRow[];
  factoryAttachments: Array<{
    vehicleId: string;
    attachmentId: string;
    role: string;
    /** Where the vehicle image came from (M12i); `null` for documents. */
    imageSource?: string | null;
  }>;
  galleryPhotos: ExportGalleryPhoto[];
  galleryAlbums: ExportRow[];
  /** Share links (M11b): their choices and dates, never the secret or its hash. */
  guestLinks: ExportRow[];
  /** The email reminder switches (M12d); one row, also when nothing was changed. */
  reminderPreferences: ExportRow[];
  bmwConnections: ExportRow[];
  bmwVehicleLinks: ExportRow[];
  telemetryLatest: ExportRow[];
};

// ---------------------------------------------------------------------------------------------
// The plan (what goes into the ZIP)

export type ExportTextEntry = { path: string; content: string };
export type ExportFile = { path: string; storageKey: string; byteSize: number; modifiedAt: Date };
export type MissingExportFile = { path: string; id: string };

export type ExportPlan = {
  filename: string;
  exportedAt: Date;
  /** JSON, CSV and the README, written first. */
  textEntries: ExportTextEntry[];
  files: ExportFile[];
  counts: Record<string, number>;
  /** Source bytes of every text entry and file, before compression (the audit's byte total). */
  byteTotal: number;
  /** The manifest, written last so that it can name the files that had disappeared. */
  manifest(missingPaths: readonly string[]): ExportTextEntry;
};

/** "MBoard export 2026-12-11.zip" (Tallinn date). */
export function exportFilename(now: Date): string {
  return `MBoard export ${zonedWallTime(now).slice(0, 10)}.zip`;
}

// ---------------------------------------------------------------------------------------------
// Names inside the ZIP

/** Names Windows refuses for a file or folder, whatever the extension. */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/** One safe folder name for a vehicle model (the M5b display-name rules, without extension). */
export function exportFolderName(model: string): string {
  const flattened = model.replace(/[\\/]/g, "_");
  // The suffix makes the sanitizer keep a model's own dots; it is removed again here.
  const name = sanitizeDisplayName(`${flattened}.pdf`, "document").slice(0, -".pdf".length);
  return RESERVED_NAME.test(name) ? `_${name}` : name;
}

/** Hands out unique names, ignoring case: "name", "name (2)", "name (3)"… */
export function uniqueNames(): (base: string, extension?: string) => string {
  const used = new Set<string>();
  return (base, extension = "") => {
    for (let index = 1; ; index += 1) {
      const candidate = `${base}${index === 1 ? "" : ` (${index})`}${extension}`;
      const key = candidate.normalize("NFC").toLowerCase();
      if (!used.has(key)) {
        used.add(key);
        return candidate;
      }
    }
  };
}

function splitExtension(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/** "2026-12-11 Invoice.pdf": the day the file was added (Tallinn) and its display name. */
function attachmentBaseName(attachment: ExportAttachment): [string, string] {
  const safe = sanitizeDisplayName(attachment.displayName, attachment.kind);
  const [base, extension] = splitExtension(safe);
  return [`${zonedWallTime(attachment.createdAt).slice(0, 10)} ${base}`, extension];
}

// ---------------------------------------------------------------------------------------------
// CSV

/**
 * A text cell that a spreadsheet would run as a formula is prefixed with an apostrophe, also when
 * spaces come first, which some spreadsheets ignore (M12g).
 */
export function csvText(value: string | null): string {
  if (value === null) return "";
  return /^(?:[\t\r]|\s*[=+\-@])/.test(value) ? `'${value}` : value;
}

/** Whole cents as "1234.50" (two decimals, dot); unknown stays empty. */
export function csvEuros(cents: number | null): string {
  if (cents === null) return "";
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

/** RFC 4180: CRLF lines, quotes only where needed, quotes doubled; UTF-8 with BOM for Excel. */
export function csvDocument(header: readonly string[], rows: readonly (readonly string[])[]) {
  const cell = (value: string) =>
    /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  const line = (cells: readonly string[]) => cells.map(cell).join(",");
  return `\uFEFF${[header, ...rows].map(line).join("\r\n")}\r\n`;
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

type Labels = { vehicle: (id: string) => string };

function expensesCsv(snapshot: ExportSnapshot, labels: Labels): string {
  const refuelOfExpense = new Map(snapshot.refuels.map((refuel) => [refuel.expenseId, refuel.id]));
  return csvDocument(
    [
      "Date",
      "Vehicle",
      "Category",
      "Amount EUR",
      "Approximate",
      "Description",
      "Linked record type",
      "Linked record ID"
    ],
    snapshot.expenses.map((expense) => {
      const links = (
        [
          ["service_event", expense.eventId],
          ["tire_set", expense.tireSetId],
          ["modification", expense.modificationId],
          ["refuel", refuelOfExpense.get(expense.id) ?? null]
        ] as const
      ).filter(([, id]) => id !== null);
      return [
        expense.occurredOn,
        csvText(labels.vehicle(expense.vehicleId)),
        csvText(expenseCategoryLabel(expense.category)),
        csvEuros(expense.amountCents),
        expense.amountCents === null ? "" : yesNo(expense.amountPrecision === "approximate"),
        csvText(expense.description),
        links.map(([type]) => type).join("; "),
        links.map(([, id]) => id).join("; ")
      ];
    })
  );
}

function refuelsCsv(snapshot: ExportSnapshot, labels: Labels): string {
  const stations = new Map(snapshot.fuelStations.map((station) => [station.id, station]));
  return csvDocument(
    ["Time (UTC)", "Vehicle", "Station", "Grade", "Litres", "Total EUR", "Refuel ID"],
    snapshot.refuels.map((refuel) => {
      const station = stations.get(refuel.stationId);
      return [
        refuel.refuelledAt.toISOString(),
        csvText(labels.vehicle(refuel.vehicleId)),
        csvText(station ? fuelStationName(station) : null),
        csvText(fuelGradeLabel(refuel.grade)),
        refuel.litres.toFixed(2),
        csvEuros(refuel.totalCents),
        refuel.id
      ];
    })
  );
}

function serviceHistoryCsv(snapshot: ExportSnapshot, labels: Labels): string {
  const byEvent = new Map<string, ExportExpense[]>();
  for (const expense of snapshot.expenses)
    if (expense.eventId !== null)
      byEvent.set(expense.eventId, [...(byEvent.get(expense.eventId) ?? []), expense]);
  return csvDocument(
    [
      "Date",
      "Latest possible date",
      "Vehicle",
      "Odometer km",
      "Odometer approximate",
      "Performer",
      "Work",
      "Notes",
      "Previous owner",
      "Covered by",
      "Total EUR",
      "Total approximate",
      "Expenses with unknown amount",
      "Service event ID"
    ],
    snapshot.serviceEvents.map((event) => {
      const linked = byEvent.get(event.id) ?? [];
      const known = linked.flatMap(({ amountCents, amountPrecision }) =>
        amountCents === null
          ? []
          : [{ amountCents, approximate: amountPrecision === "approximate" }]
      );
      return [
        event.occurredOn,
        event.occurredOnLatest ?? "",
        csvText(labels.vehicle(event.vehicleId)),
        event.odometerKm === null ? "" : String(event.odometerKm),
        event.odometerKm === null ? "" : yesNo(event.odometerPrecision === "approximate"),
        csvText(event.performer),
        csvText(
          event.workItems
            .map((item) => `${item.description}${item.performed ? "" : " (not performed)"}`)
            .join("; ")
        ),
        csvText(event.notes),
        yesNo(event.ownershipScope === "previous_owner"),
        event.coverage === "none" ? "" : event.coverage,
        csvEuros(
          known.length === 0 ? null : known.reduce((sum, { amountCents }) => sum + amountCents, 0)
        ),
        known.length === 0 ? "" : yesNo(known.some(({ approximate }) => approximate)),
        String(linked.length - known.length),
        event.id
      ];
    })
  );
}

// ---------------------------------------------------------------------------------------------
// The whole plan

const README = `MBoard export
=============

manifest.json     When this export was made, your vehicles, how many records of each kind it
                  contains, and the files that could not be included (missingFiles).
data/             Every record, one JSON file per kind. IDs connect them: for example an
                  expense's eventId is the id of a record in data/service-events.json.
csv/              Expenses, refuels and service history as tables for a spreadsheet program.
files/documents/  The documents and photos attached to your records, by vehicle.
files/factory/    The factory specification's documents and vehicle image, by vehicle.
files/gallery/    Your gallery photos in full size, by vehicle.

Units
-----
Distances are kilometres, fuel is litres and money is euro cents in JSON (amountCents: 1250 is
12.50 EUR) and euros with two decimals in CSV. Times are UTC, except a photo's takenLocal, which
is the camera's own clock. Dates are calendar days.

Unknown values
--------------
A value nobody recorded is null in JSON and empty in CSV. It never means zero.

Text that begins with = + - or @ has an apostrophe in front of it in CSV, so that a spreadsheet
program shows it as text instead of running it as a formula.
`;

function json(path: string, rows: unknown): ExportTextEntry {
  return { path, content: `${JSON.stringify(rows, null, 2)}\n` };
}

/** UTF-8 bytes. */
function byteLength(text: string): number {
  let total = 0;
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    total += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return total;
}

export function buildExportPlan(
  snapshot: ExportSnapshot,
  context: { exportedAt: Date; appVersion: string }
): ExportPlan {
  // One label (CSV) and one folder (files) per vehicle; two vehicles of one model stay apart.
  const labelNames = uniqueNames();
  const folderNames = uniqueNames();
  const labels = new Map<string, string>();
  const folders = new Map<string, string>();
  for (const vehicle of snapshot.vehicles) {
    labels.set(vehicle.id, labelNames(vehicle.model));
    folders.set(vehicle.id, folderNames(exportFolderName(vehicle.model)));
  }
  const folderOf = (vehicleId: string) => folders.get(vehicleId) ?? "Unknown vehicle";

  const namesIn = new Map<string, ReturnType<typeof uniqueNames>>();
  const pathIn = (folder: string, base: string, extension: string) => {
    const names = namesIn.get(folder) ?? uniqueNames();
    namesIn.set(folder, names);
    return `${folder}/${names(base, extension)}`;
  };

  const files: ExportFile[] = [];
  const fileIds = new Map<string, string>();
  const addFile = (id: string, file: ExportFile) => {
    files.push(file);
    fileIds.set(file.path, id);
  };

  const factoryIds = new Set(snapshot.factoryAttachments.map(({ attachmentId }) => attachmentId));
  const attachmentPaths = new Map<string, string>();
  for (const attachment of snapshot.attachments) {
    const area = factoryIds.has(attachment.id) ? "factory" : "documents";
    const [base, extension] = attachmentBaseName(attachment);
    const path = pathIn(`files/${area}/${folderOf(attachment.vehicleId)}`, base, extension);
    attachmentPaths.set(attachment.id, path);
    addFile(attachment.id, {
      path,
      storageKey: attachment.storageKey,
      byteSize: attachment.byteSize,
      modifiedAt: attachment.createdAt
    });
  }
  const photoPaths = new Map<string, string>();
  for (const photo of snapshot.galleryPhotos) {
    const base = `${gallerySortTime(photo).slice(0, 10)} ${photo.id.slice(0, 8)}`;
    const path = pathIn(`files/gallery/${folderOf(photo.vehicleId)}`, base, ".webp");
    photoPaths.set(photo.id, path);
    addFile(photo.id, {
      path,
      storageKey: photo.storageKey,
      byteSize: photo.byteSize,
      modifiedAt: photo.createdAt
    });
  }

  const entities: Record<string, readonly unknown[]> = {
    vehicles: snapshot.vehicles,
    "odometer-readings": snapshot.odometerReadings,
    "maintenance-custom-types": snapshot.maintenanceCustomTypes,
    "maintenance-schedules": snapshot.maintenanceSchedules,
    "service-events": snapshot.serviceEvents,
    expenses: snapshot.expenses,
    "action-items": snapshot.actionItems,
    // Named fields only: the storage key stays out of the content.
    attachments: snapshot.attachments.map((attachment) => ({
      id: attachment.id,
      vehicleId: attachment.vehicleId,
      displayName: attachment.displayName,
      mediaType: attachment.mediaType,
      kind: attachment.kind,
      byteSize: attachment.byteSize,
      createdAt: attachment.createdAt,
      path: attachmentPaths.get(attachment.id) ?? null,
      links: attachment.links
    })),
    "wheel-sets": snapshot.wheelSets,
    "tire-sets": snapshot.tireSets,
    "tire-usage-periods": snapshot.tireUsagePeriods,
    "fuel-stations": snapshot.fuelStations,
    refuels: snapshot.refuels,
    modifications: snapshot.modifications,
    "factory-facts": snapshot.factoryFacts,
    "factory-options": snapshot.factoryOptions,
    "factory-attachments": snapshot.factoryAttachments.map((link) => ({
      ...link,
      path: attachmentPaths.get(link.attachmentId) ?? null
    })),
    "gallery-photos": snapshot.galleryPhotos.map((photo) => ({
      id: photo.id,
      vehicleId: photo.vehicleId,
      caption: photo.caption,
      takenLocal: photo.takenLocal,
      placeName: photo.placeName,
      placeCountryCode: photo.placeCountryCode,
      width: photo.width,
      height: photo.height,
      byteSize: photo.byteSize,
      createdAt: photo.createdAt,
      path: photoPaths.get(photo.id) ?? null
    })),
    "gallery-albums": snapshot.galleryAlbums,
    "guest-links": snapshot.guestLinks,
    "reminder-preferences": snapshot.reminderPreferences,
    "bmw-connections": snapshot.bmwConnections,
    "bmw-vehicle-links": snapshot.bmwVehicleLinks,
    "telemetry-latest": snapshot.telemetryLatest
  };
  const counts = Object.fromEntries(
    Object.entries(entities).map(([name, rows]) => [name, rows.length])
  );

  const csvLabels: Labels = { vehicle: (id) => labels.get(id) ?? "" };
  const textEntries: ExportTextEntry[] = [
    { path: "README.txt", content: README.replaceAll("\n", "\r\n") },
    ...Object.entries(entities).map(([name, rows]) => json(`data/${name}.json`, rows)),
    { path: "csv/expenses.csv", content: expensesCsv(snapshot, csvLabels) },
    { path: "csv/refuels.csv", content: refuelsCsv(snapshot, csvLabels) },
    { path: "csv/service-history.csv", content: serviceHistoryCsv(snapshot, csvLabels) }
  ];

  return {
    filename: exportFilename(context.exportedAt),
    exportedAt: context.exportedAt,
    textEntries,
    files,
    counts,
    byteTotal:
      textEntries.reduce((sum, { content }) => sum + byteLength(content), 0) +
      files.reduce((sum, { byteSize }) => sum + byteSize, 0),
    manifest: (missingPaths) =>
      json("manifest.json", {
        exportedAt: context.exportedAt.toISOString(),
        appVersion: context.appVersion,
        latestMigration: snapshot.migration,
        owner: { email: snapshot.owner.email, role: snapshot.owner.role },
        vehicles: snapshot.vehicles.map((vehicle) => ({
          id: vehicle.id,
          model: vehicle.model,
          vin: vehicle.vin,
          archived: vehicle.archivedAt !== null
        })),
        counts,
        files: files.length - missingPaths.length,
        missingFiles: missingPaths.map((path): MissingExportFile => ({
          path,
          id: fileIds.get(path) ?? ""
        }))
      })
  };
}

// ---------------------------------------------------------------------------------------------
// Service

export interface DataExportRepositoryPort {
  /** Everything the owner has, read in one read-only REPEATABLE READ transaction. */
  snapshot(principal: ApplicationPrincipal): Promise<ExportSnapshot>;
  /** Records that an export was handed out: counts and a byte total only. */
  recordDownload(ownerId: string, summary: string): Promise<void>;
}

export class DataExportService {
  constructor(
    private readonly repository: DataExportRepositoryPort,
    private readonly options: { appVersion: string }
  ) {}

  async prepare(principal: ApplicationPrincipal, now = new Date()): Promise<ExportPlan> {
    const plan = buildExportPlan(await this.repository.snapshot(principal), {
      exportedAt: now,
      appVersion: this.options.appVersion
    });
    const records = Object.values(plan.counts).reduce((sum, count) => sum + count, 0);
    await this.repository.recordDownload(
      principal.userId,
      `Owner downloaded a data export (vehicles: ${plan.counts.vehicles ?? 0}, records: ${records}, files: ${plan.files.length}, bytes: ${plan.byteTotal}).`
    );
    return plan;
  }
}

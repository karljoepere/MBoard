/** Presentation of the Settings pages (pure; shared by server pages and client components). */
import { MEGABYTE, type ConnectionHealth } from "@mboard/domain";

import { formatEuroCents } from "./maintenance-presentation";

export const SETTINGS_SECTIONS = [
  { key: "account", href: "/settings/account", label: "Account" },
  { key: "garage", href: "/settings/garage", label: "My Garage" },
  { key: "bmw", href: "/settings/bmw", label: "BMW CarData" },
  { key: "data", href: "/settings/data", label: "Data & storage" },
  { key: "sharing", href: "/settings/sharing", label: "Sharing" },
  // M12c: short guides written from the real UI (static content, `lib/help-content.ts`).
  { key: "help", href: "/settings/help", label: "Help" },
  { key: "admin", href: "/settings/admin", label: "Administration" }
] as const;

export type SettingsSectionKey = (typeof SETTINGS_SECTIONS)[number]["key"];

/** The sections a role can open; Administration exists for administrators only. */
export function settingsSections(role: "member" | "administrator") {
  return SETTINGS_SECTIONS.filter(({ key }) => key !== "admin" || role === "administrator");
}

export function roleLabel(role: "member" | "administrator"): string {
  return role === "administrator" ? "Administrator" : "Member";
}

// ---------------------------------------------------------------------------------------------
// Phone list subtitles

export const ACCOUNT_SUBTITLE = "Password, sessions";
export const HELP_SUBTITLE = "How MBoard works";
export const ADMINISTRATION_SUBTITLE = "Users, invitations, health";

/** Active (not archived) vehicles: "No vehicles", "1 vehicle", "3 vehicles". */
export function garageSubtitle(activeVehicles: number): string {
  if (activeVehicles === 0) return "No vehicles";
  return activeVehicles === 1 ? "1 vehicle" : `${activeVehicles} vehicles`;
}

/** The selected vehicle's connection; `null` when no vehicle is selected. */
export function bmwSubtitle(health: ConnectionHealth | null): string {
  switch (health) {
    case null:
      return "No vehicle";
    case "none":
      return "Not set up";
    case "live":
    case "connected_not_streaming":
      return "Connected";
    case "action_needed":
      return "Action needed";
    case "disconnected":
      return "Disconnected";
  }
}

/** "No active links", "1 active link", "3 active links". */
export function sharingSubtitle(activeLinks: number): string {
  if (activeLinks === 0) return "No active links";
  return activeLinks === 1 ? "1 active link" : `${activeLinks} active links`;
}

/** Rounded megabytes: "0 MB", "Less than 1 MB", "38 MB". */
export function roundedMegabytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  if (bytes < MEGABYTE) return "Less than 1 MB";
  return `${Math.round(bytes / MEGABYTE).toLocaleString("en-GB")} MB`;
}

export function storageSubtitle(bytes: number): string {
  return bytes <= 0 ? "Nothing stored" : `${roundedMegabytes(bytes)} used`;
}

// ---------------------------------------------------------------------------------------------
// Storage

/** "38 MB of 250 MB". */
export function storageLine(usedBytes: number, quotaBytes: number): string {
  return `${roundedMegabytes(usedBytes)} of ${roundedMegabytes(quotaBytes)}`;
}

/** The bar's filled percentage, 0–100. */
export function storagePercent(usedBytes: number, quotaBytes: number): number {
  if (quotaBytes <= 0) return 100;
  return Math.min(100, Math.max(0, (usedBytes / quotaBytes) * 100));
}

export function storageNearlyFull(usedBytes: number, quotaBytes: number): boolean {
  return storagePercent(usedBytes, quotaBytes) >= 90;
}

/** Disk and instance totals: gigabytes with one decimal from 1 GB, else rounded megabytes. */
export function formatDiskSpace(bytes: number): string {
  const gigabytes = bytes / (1024 * MEGABYTE);
  return gigabytes >= 1
    ? `${gigabytes.toLocaleString("en-GB", { maximumFractionDigits: 1 })} GB`
    : roundedMegabytes(bytes);
}

// ---------------------------------------------------------------------------------------------
// Permanent vehicle deletion

export type DeletionCounts = {
  serviceEvents: number;
  expenses: number;
  expenseTotalCents: number;
  expensesWithUnknownAmount: number;
  refuels: number;
  tireSets: number;
  modifications: number;
  documents: number;
  galleryPhotos: number;
  odometerReadings: number;
};

function counted(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString("en-GB")} ${count === 1 ? singular : plural}`;
}

/** What the deletion removes, one line each; kinds with nothing recorded are left out. */
export function deletionLines(counts: DeletionCounts): string[] {
  const unknown =
    counts.expensesWithUnknownAmount === 0
      ? ""
      : `, ${counts.expensesWithUnknownAmount} with an unknown amount`;
  const total =
    counts.expenses === counts.expensesWithUnknownAmount
      ? "no recorded amount"
      : `${formatEuroCents(counts.expenseTotalCents)} recorded${unknown}`;
  const lines: Array<[number, string]> = [
    [counts.serviceEvents, counted(counts.serviceEvents, "service event")],
    [counts.expenses, `${counted(counts.expenses, "expense")} (${total})`],
    [counts.refuels, counted(counts.refuels, "refuel")],
    [counts.tireSets, counted(counts.tireSets, "tire set")],
    [counts.modifications, counted(counts.modifications, "modification")],
    [counts.documents, counted(counts.documents, "document")],
    [counts.galleryPhotos, counted(counts.galleryPhotos, "gallery photo")],
    [counts.odometerReadings, counted(counts.odometerReadings, "odometer reading")]
  ];
  return lines.filter(([count]) => count > 0).map(([, line]) => line);
}

// ---------------------------------------------------------------------------------------------
// Administration → Health: backups and the worker (M12a)

/** The worker counts as stale when its heartbeat is older than this (it beats every minute). */
export const WORKER_STALE_AFTER_MS = 5 * 60_000;

const shortTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Europe/Tallinn"
});

/** "14 Dec 03:10" in Europe/Tallinn. */
export function formatShortTime(value: Date | string): string {
  const parts = shortTimeFormatter.formatToParts(
    typeof value === "string" ? new Date(value) : value
  );
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("hour")}:${part("minute")}`;
}

export type StatusLine = { text: string; tone: "normal" | "danger" };

export type BackupStatusInput = {
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  /** The last failure is only a full disk; that backup itself was saved. */
  diskLow: boolean;
  backupBytes: number | null;
};

/** Daily backups: later than this means one was missed (24 hours plus the check's 2 h grace). */
export const BACKUP_STALE_AFTER_MS = 26 * 60 * 60_000;

/**
 * "Last backup 14 Dec 02:10 · 41 MB" or, as warnings, "No backup since 6 Dec 02:10" after 26
 * hours, "Last backup failed 14 Dec 02:10" and "… · server disk almost full" (that backup itself
 * was saved). "No backup yet" on a new server.
 */
export function backupStatusLine(status: BackupStatusInput, now: Date): StatusLine {
  const success = status.lastSuccessAt ? new Date(status.lastSuccessAt).getTime() : null;
  const failure = status.lastFailureAt ? new Date(status.lastFailureAt).getTime() : null;
  const failedLast = failure !== null && (success === null || failure > success);
  if (success !== null && now.getTime() - success > BACKUP_STALE_AFTER_MS) {
    const attempt = failedLast
      ? ` · last try failed ${formatShortTime(status.lastFailureAt!)}`
      : "";
    return {
      text: `No backup since ${formatShortTime(status.lastSuccessAt!)}${attempt}`,
      tone: "danger"
    };
  }
  if (failedLast && success !== null && status.diskLow)
    return {
      text: `Last backup ${formatShortTime(status.lastSuccessAt!)} · server disk almost full`,
      tone: "danger"
    };
  if (failedLast)
    return { text: `Last backup failed ${formatShortTime(status.lastFailureAt!)}`, tone: "danger" };
  if (success !== null) {
    const size = status.backupBytes === null ? "" : ` · ${formatDiskSpace(status.backupBytes)}`;
    return { text: `Last backup ${formatShortTime(status.lastSuccessAt!)}${size}`, tone: "normal" };
  }
  return { text: "No backup yet", tone: "normal" };
}

/** The daily backup reports `disk_low` below the same share (`infra/ops/mboard-ops.sh`). */
export const DISK_LOW_BELOW_PERCENT = 15;

/** "38.2 GB free", as a warning below 15 % of the disk. */
export function diskStatusLine(freeBytes: number | null, totalBytes: number | null): StatusLine {
  if (freeBytes === null) return { text: "Free space unknown", tone: "normal" };
  const low = totalBytes !== null && freeBytes * 100 < totalBytes * DISK_LOW_BELOW_PERCENT;
  return { text: `${formatDiskSpace(freeBytes)} free`, tone: low ? "danger" : "normal" };
}

function secondsAgo(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  return `${Math.floor(seconds / 60)} min ago`;
}

/** "Running · seen 20 s ago", "Not seen since 14 Dec 03:10" (danger) or "Not seen yet". */
export function workerStatusLine(lastSeenAt: string | null, now: Date): StatusLine {
  if (!lastSeenAt) return { text: "Not seen yet", tone: "normal" };
  const elapsed = now.getTime() - new Date(lastSeenAt).getTime();
  if (elapsed > WORKER_STALE_AFTER_MS)
    return { text: `Not seen since ${formatShortTime(lastSeenAt)}`, tone: "danger" };
  return { text: `Running · seen ${secondsAgo(elapsed)}`, tone: "normal" };
}

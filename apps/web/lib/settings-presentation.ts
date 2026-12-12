/** Presentation of the Settings pages (pure; shared by server pages and client components). */
import { MEGABYTE, type ConnectionHealth } from "@mboard/domain";

import { formatEuroCents } from "./maintenance-presentation";

export const SETTINGS_SECTIONS = [
  { key: "account", href: "/settings/account", label: "Account" },
  { key: "garage", href: "/settings/garage", label: "My Garage" },
  { key: "bmw", href: "/settings/bmw", label: "BMW CarData" },
  { key: "data", href: "/settings/data", label: "Data & storage" },
  { key: "sharing", href: "/settings/sharing", label: "Sharing" },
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

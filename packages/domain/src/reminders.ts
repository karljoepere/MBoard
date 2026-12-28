import {
  catalogueLabel,
  daysBetween,
  evaluateDueStatus,
  lastPerformedDateApproximate,
  lastPerformedKmApproximate,
  localCalendarDate,
  type DueEvaluation,
  type MaintenanceCatalogueKey,
  type ScheduleIntervals,
  type ScheduleWorkItem
} from "./maintenance";

/**
 * Milestone 12d (ADR-028): which reminders a user's daily email contains and how each line reads.
 * Everything here is pure. "Coming up" and "due" come from `evaluateDueStatus`, so the email and
 * the app always agree; nothing here calculates a due status of its own.
 */

export const REMINDER_TIME_ZONE = "Europe/Tallinn";
/** The daily run may start at this local hour. */
export const REMINDER_HOUR = 8;
/** An issue or task is announced this many days before its deadline. */
export const DEADLINE_NOTICE_DAYS = 7;
/** A BMW connection that still needs its owner is mentioned once more after this many days. */
export const BMW_FOLLOW_UP_DAYS = 3;
/** "Send me a preview" per user and local day. */
export const REMINDER_PREVIEWS_PER_DAY = 3;

export const REMINDER_TYPES = ["maintenance", "deadlines", "bmw"] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];
export type ReminderPreferences = Record<ReminderType, boolean>;

export const DEFAULT_REMINDER_PREFERENCES: ReminderPreferences = {
  maintenance: true,
  deadlines: true,
  bmw: true
};

export const REMINDER_KINDS = [
  "maintenance_approaching",
  "maintenance_due",
  "deadline_approaching",
  "deadline_due",
  "bmw_reauthorization",
  "bmw_reauthorization_followup",
  "bmw_sign_in_unfinished",
  "bmw_sign_in_unfinished_followup"
] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

const TYPE_OF_KIND: Record<ReminderKind, ReminderType> = {
  maintenance_approaching: "maintenance",
  maintenance_due: "maintenance",
  deadline_approaching: "deadlines",
  deadline_due: "deadlines",
  bmw_reauthorization: "bmw",
  bmw_reauthorization_followup: "bmw",
  bmw_sign_in_unfinished: "bmw",
  bmw_sign_in_unfinished_followup: "bmw"
};

export function reminderType(kind: ReminderKind): ReminderType {
  return TYPE_OF_KIND[kind];
}

// ---------------------------------------------------------------------------------------------
// When the daily run happens

const clockParts = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hourCycle: "h23",
  timeZone: REMINDER_TIME_ZONE
});

/**
 * The local day whose email may be sent now, or `null` before 08:00 Europe/Tallinn. A worker that
 * was down at 08:00 catches up any time later the same day; after midnight only the new day
 * counts, so a previous day's email is never sent late. Local wall-clock time, so both
 * daylight-saving changes keep 08:00.
 */
export function reminderRunDay(now: Date): string | null {
  const hour = Number(clockParts.formatToParts(now).find(({ type }) => type === "hour")?.value);
  return hour >= REMINDER_HOUR ? localCalendarDate(now, REMINDER_TIME_ZONE) : null;
}

/** The day of the latest daily run time (08:00) that has passed at `instant`. */
function latestRunDay(instant: Date): string {
  const today = localCalendarDate(instant, REMINDER_TIME_ZONE);
  if (reminderRunDay(instant) !== null) return today;
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

/**
 * Whether a daily run time passed between turning a type off and back on. Only then was something
 * missed that must stay silent; a switch turned off and on again between two runs changes nothing.
 */
export function dailyRunPassedBetween(from: Date, to: Date): boolean {
  return latestRunDay(from) < latestRunDay(to);
}

// ---------------------------------------------------------------------------------------------
// Facts and records

export type ReminderSchedule = ScheduleIntervals & {
  id: string;
  catalogueKey: MaintenanceCatalogueKey | null;
  customName: string | null;
  /** Performed work items linked to this schedule. */
  performed: ReadonlyArray<Omit<ScheduleWorkItem, "scheduleId" | "performed">>;
};

export type ReminderActionItem = { id: string; title: string; deadlineOn: string };

/**
 * Present only while the connection needs its owner: a new sign-in, or (M12f) one that was started
 * more than an hour ago and isn't finished.
 */
export type ReminderBmwConnection = {
  id: string;
  status: "reauthorization_required" | "authorization_pending" | "mapping_required";
  stateVersion: number;
  tokenVersion: number;
  /** When the connection entered this state (its last change). */
  since: Date;
};

export type ReminderVehicle = {
  id: string;
  model: string;
  /** The newest accepted odometer reading; `null` when there is none. */
  currentKm: number | null;
  /** Active schedules only. */
  schedules: readonly ReminderSchedule[];
  /** Items that are not completed and have a deadline. */
  actionItems: readonly ReminderActionItem[];
  bmw: ReminderBmwConnection | null;
};

/** What identifies a reminder: it is sent at most once per (kind, subject, cycle). */
export type ReminderKey = { kind: ReminderKind; subjectId: string; cycleKey: string };

/** A reminder that went into an email, or that was silenced when its type was turned back on. */
export type ReminderRecord = ReminderKey & { recordedOn: string };

export type ReminderFacts = {
  preferences: ReminderPreferences;
  /** Not archived, oldest first. */
  vehicles: readonly ReminderVehicle[];
  records: readonly ReminderRecord[];
};

export type DueReminder = ReminderKey & {
  vehicleId: string;
  text: string;
  /** The app path the line opens; never a secret. */
  path: string;
};

// ---------------------------------------------------------------------------------------------
// Cycle keys: a new key starts new reminders

/**
 * The schedule's due point. Logging the work, a new baseline or a changed interval moves it; a new
 * odometer reading doesn't.
 */
export function maintenanceCycleKey(evaluation: DueEvaluation): string {
  const km = "nextDueKm" in evaluation.distance ? evaluation.distance.nextDueKm : null;
  const on = "nextDueOn" in evaluation.time ? evaluation.time.nextDueOn : null;
  return `km:${km ?? "-"}|on:${on ?? "-"}`;
}

export function deadlineCycleKey(deadlineOn: string): string {
  return `on:${deadlineOn}`;
}

/** Both versions only grow: signing in again always leaves this pair behind. */
export function bmwCycleKey(
  connection: Pick<ReminderBmwConnection, "stateVersion" | "tokenVersion">
): string {
  return `state:${connection.stateVersion}|token:${connection.tokenVersion}`;
}

// ---------------------------------------------------------------------------------------------
// Wording

const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const calendarFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeZone: "UTC"
});

function kmText(km: number): string {
  return `${integer.format(km)} km`;
}

function dateText(value: string): string {
  return calendarFormatter.format(new Date(`${value}T00:00:00Z`));
}

/** One line of text: line breaks and control characters become spaces, direction marks go. */
export function singleLine(value: string): string {
  return value
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * "overdue since 23 Sept 2026", "due now" or "due in 800 km or by 25 Sept 2027". Only known
 * dimensions are named, so an unknown distance is left out and never reads as zero; an approximate
 * anchor keeps the app's "≈".
 */
export function maintenanceReminderText(evaluation: DueEvaluation): string {
  const { distance, time } = evaluation;
  const km = lastPerformedKmApproximate(evaluation.lastPerformed) ? "≈" : "";
  const day = lastPerformedDateApproximate(evaluation.lastPerformed) ? "≈" : "";
  if (evaluation.status === "overdue") {
    const parts = [
      time.state === "known" && time.level === "overdue"
        ? `since ${day}${dateText(time.nextDueOn)}`
        : null,
      distance.state === "known" && distance.level === "overdue"
        ? `by ${km}${kmText(-distance.remainingKm)}`
        : null
    ].filter((part): part is string => part !== null);
    return `overdue ${parts.join(" and ")}`;
  }
  if (evaluation.status === "due")
    return time.state === "known" && time.level === "due" ? `${day}due today` : `${km}due now`;
  const parts = [
    distance.state === "known" ? `in ${km}${kmText(distance.remainingKm)}` : null,
    time.state === "known" ? `by ${day}${dateText(time.nextDueOn)}` : null
  ].filter((part): part is string => part !== null);
  return `due ${parts.join(" or ")}`;
}

function deadlineText(deadlineOn: string, today: string): string {
  const days = daysBetween(today, deadlineOn);
  if (days === 0) return `deadline today, ${dateText(deadlineOn)}`;
  return `${days < 0 ? "deadline was" : "deadline"} ${dateText(deadlineOn)}`;
}

// ---------------------------------------------------------------------------------------------
// Which reminders are due

const BMW_REMINDERS = {
  reauthorization: {
    first: { kind: "bmw_reauthorization", text: "BMW connection needs you to sign in again" },
    followUp: {
      kind: "bmw_reauthorization_followup",
      text: "BMW connection still needs you to sign in again"
    }
  },
  unfinished: {
    first: { kind: "bmw_sign_in_unfinished", text: "BMW sign-in not finished" },
    followUp: { kind: "bmw_sign_in_unfinished_followup", text: "BMW sign-in still not finished" }
  }
} as const;

function candidatesFor(
  vehicle: ReminderVehicle,
  today: string,
  recorded: (key: ReminderKey) => ReminderRecord | undefined
): DueReminder[] {
  const found: DueReminder[] = [];

  for (const schedule of vehicle.schedules) {
    const evaluation = evaluateDueStatus({
      schedule,
      performed: schedule.performed.map((item) => ({
        ...item,
        scheduleId: schedule.id,
        performed: true
      })),
      currentKm: vehicle.currentKm,
      today
    });
    const due = evaluation.status === "due" || evaluation.status === "overdue";
    if (!due && evaluation.status !== "approaching") continue;
    const key = { subjectId: schedule.id, cycleKey: maintenanceCycleKey(evaluation) };
    // A correction (a lower odometer) after the "due" email never adds a "coming up" one.
    if (!due && recorded({ kind: "maintenance_due", ...key })) continue;
    const name = schedule.catalogueKey
      ? catalogueLabel(schedule.catalogueKey)
      : (schedule.customName ?? "Maintenance");
    found.push({
      ...key,
      kind: due ? "maintenance_due" : "maintenance_approaching",
      vehicleId: vehicle.id,
      text: `${singleLine(name)} · ${maintenanceReminderText(evaluation)}`,
      path: "/maintenance"
    });
  }

  for (const item of vehicle.actionItems) {
    const days = daysBetween(today, item.deadlineOn);
    if (days > DEADLINE_NOTICE_DAYS) continue;
    found.push({
      kind: days <= 0 ? "deadline_due" : "deadline_approaching",
      subjectId: item.id,
      cycleKey: deadlineCycleKey(item.deadlineOn),
      vehicleId: vehicle.id,
      text: `${singleLine(item.title)} · ${deadlineText(item.deadlineOn, today)}`,
      path: `/maintenance?item=${encodeURIComponent(item.id)}`
    });
  }

  if (vehicle.bmw) {
    const key = { subjectId: vehicle.bmw.id, cycleKey: bmwCycleKey(vehicle.bmw) };
    const wording =
      vehicle.bmw.status === "reauthorization_required"
        ? BMW_REMINDERS.reauthorization
        : BMW_REMINDERS.unfinished;
    const first = recorded({ kind: wording.first.kind, ...key });
    const line = !first
      ? wording.first
      : daysBetween(first.recordedOn, today) >= BMW_FOLLOW_UP_DAYS
        ? wording.followUp
        : null;
    if (line) found.push({ ...key, ...line, vehicleId: vehicle.id, path: "/settings/bmw" });
  }
  return found;
}

const keyText = (key: ReminderKey) => `${key.kind}\n${key.subjectId}\n${key.cycleKey}`;

/** The reminders for today's email: triggered now, switched on and not recorded before. */
export function dueReminders(facts: ReminderFacts, today: string): DueReminder[] {
  const records = new Map(facts.records.map((record) => [keyText(record), record]));
  const recorded = (key: ReminderKey) => records.get(keyText(key));
  return facts.vehicles.flatMap((vehicle) =>
    candidatesFor(vehicle, today, recorded).filter(
      (reminder) => facts.preferences[reminderType(reminder.kind)] && !recorded(reminder)
    )
  );
}

/**
 * What to record silently when `type` is turned back on after a daily run passed: everything that
 * is already triggered, so only future thresholds send. A BMW episode keeps its start day, so a
 * follow-up that is still ahead arrives on time and one that already passed doesn't.
 */
export function remindersToSilence(
  facts: ReminderFacts,
  type: ReminderType,
  today: string
): Array<ReminderRecord & { vehicleId: string }> {
  const silenced: Array<ReminderRecord & { vehicleId: string }> = [];
  let current: ReminderFacts = {
    ...facts,
    preferences: { maintenance: false, deadlines: false, bmw: false, [type]: true }
  };
  // The second pass finds a BMW follow-up that is already due once the first one is recorded.
  for (let pass = 0; pass < 2; pass += 1) {
    const found = dueReminders(current, today).map((reminder) => {
      const vehicle = facts.vehicles.find(({ id }) => id === reminder.vehicleId);
      const recordedOn =
        (reminder.kind === "bmw_reauthorization" || reminder.kind === "bmw_sign_in_unfinished") &&
        vehicle?.bmw
          ? localCalendarDate(vehicle.bmw.since, REMINDER_TIME_ZONE)
          : today;
      return {
        kind: reminder.kind,
        subjectId: reminder.subjectId,
        cycleKey: reminder.cycleKey,
        vehicleId: reminder.vehicleId,
        recordedOn: recordedOn < today ? recordedOn : today
      };
    });
    if (found.length === 0) break;
    silenced.push(...found);
    current = { ...current, records: [...current.records, ...found] };
  }
  return silenced;
}

// ---------------------------------------------------------------------------------------------
// The digest

export const REMINDER_TYPE_HEADINGS: Record<ReminderType, string> = {
  maintenance: "Maintenance",
  deadlines: "Issues and tasks",
  bmw: "BMW CarData"
};

export type ReminderDigest = {
  subject: string;
  /** Empty when there is nothing to say (only a preview is sent then). */
  vehicles: Array<{
    model: string;
    groups: Array<{ heading: string; lines: Array<{ text: string; path: string }> }>;
  }>;
};

/** Groups the reminders by vehicle, then by type, in the order of the facts. */
export function buildReminderDigest(
  facts: Pick<ReminderFacts, "vehicles">,
  reminders: readonly DueReminder[]
): ReminderDigest {
  const vehicles = facts.vehicles
    .map((vehicle) => ({
      model: singleLine(vehicle.model),
      groups: REMINDER_TYPES.map((type) => ({
        heading: REMINDER_TYPE_HEADINGS[type],
        lines: reminders
          .filter(
            (reminder) => reminder.vehicleId === vehicle.id && reminderType(reminder.kind) === type
          )
          .map(({ text, path }) => ({ text, path }))
      })).filter(({ lines }) => lines.length > 0)
    }))
    .filter(({ groups }) => groups.length > 0);
  const [only] = vehicles;
  if (!only) return { subject: "MBoard: nothing to remind you about today", vehicles };
  const count = `${reminders.length} reminder${reminders.length === 1 ? "" : "s"}`;
  const target = vehicles.length === 1 ? only.model : `${vehicles.length} vehicles`;
  return { subject: `MBoard: ${count} for ${target}`, vehicles };
}

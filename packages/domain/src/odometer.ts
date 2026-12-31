/**
 * Milestone 12h (ADR-032) — the rules for odometer readings, shared by manual entry, BMW values
 * and the check that runs again after a correction. Pure functions; km are whole kilometres.
 *
 * - Chronology (ADR-011): a reading may not be lower than an accepted reading before it, higher
 *   than one after it, or differ from one of the same moment.
 * - Jump: a reading that would become the current one, more than 5,000 km above the last accepted
 *   reading or more than 1,000 km for each day since it (at least one day counts), is asked about
 *   before it is saved. The person can confirm it.
 * - BMW: nobody can be asked, so a value more than 1,000 km for each day since the last accepted
 *   reading is set aside for review. The 5,000 km limit doesn't apply there: after a long time
 *   without data a real value is far above the last one.
 */

import { compareCalendarDates, daysBetween, localCalendarDate } from "./maintenance";

/** More than this far above the last reading is always asked about. */
export const ODOMETER_JUMP_KM = 5_000;
/** More than this for each day since the last reading isn't normal driving. */
export const ODOMETER_JUMP_KM_PER_DAY = 1_000;

const DAY_MS = 86_400_000;

export type OdometerPoint = { km: number; measuredAt: Date };

/** The accepted readings around one moment; `null` when there is none. */
export type OdometerNeighbours = {
  /** The newest accepted reading before the moment. */
  before: OdometerPoint | null;
  /** An accepted reading of exactly the moment. */
  same: OdometerPoint | null;
  /** The oldest accepted reading after the moment. */
  after: OdometerPoint | null;
};

export function fitsChronology(km: number, neighbours: OdometerNeighbours): boolean {
  const { before, same, after } = neighbours;
  return !(same && same.km !== km) && !(before && km < before.km) && !(after && km > after.km);
}

/** Days from one moment to another; less than a day counts as one. */
function daysCounted(from: Date, to: Date): number {
  return Math.max(1, (to.getTime() - from.getTime()) / DAY_MS);
}

/** Only a reading that would become the current one can jump; `after` bounds every other. */
function reachable(reading: OdometerPoint, neighbours: OdometerNeighbours): OdometerPoint | null {
  return neighbours.after || neighbours.same ? null : neighbours.before;
}

/** More than 1,000 km for each day since the last accepted reading. */
export function exceedsDailyLimit(reading: OdometerPoint, neighbours: OdometerNeighbours): boolean {
  const last = reachable(reading, neighbours);
  if (!last) return false;
  return (
    reading.km - last.km >
    ODOMETER_JUMP_KM_PER_DAY * daysCounted(last.measuredAt, reading.measuredAt)
  );
}

/** What the person is asked about: how far above which reading. */
export type OdometerJump = { differenceKm: number; lastKm: number; lastMeasuredAt: Date };

/** The question before saving a manual reading, or `null` when there is nothing to ask. */
export function odometerJump(
  reading: OdometerPoint,
  neighbours: OdometerNeighbours
): OdometerJump | null {
  const last = reachable(reading, neighbours);
  if (!last) return null;
  const differenceKm = reading.km - last.km;
  if (differenceKm <= ODOMETER_JUMP_KM && !exceedsDailyLimit(reading, neighbours)) return null;
  return { differenceKm, lastKm: last.km, lastMeasuredAt: last.measuredAt };
}

/**
 * The same question for a record that has a calendar day instead of a time (service events and tire
 * changes): against the newest accepted reading up to that day, when no later one bounds it.
 */
export function odometerJumpOnDay(
  day: string,
  km: number,
  readings: readonly (OdometerPoint & { reviewStatus: string })[]
): OdometerJump | null {
  let last: OdometerPoint | null = null;
  for (const reading of readings) {
    if (reading.reviewStatus !== "accepted") continue;
    if (compareCalendarDates(localCalendarDate(reading.measuredAt), day) > 0) return null;
    if (!last || reading.measuredAt > last.measuredAt) last = reading;
  }
  if (!last) return null;
  const differenceKm = km - last.km;
  const days = Math.max(1, daysBetween(localCalendarDate(last.measuredAt), day));
  if (differenceKm <= Math.min(ODOMETER_JUMP_KM, ODOMETER_JUMP_KM_PER_DAY * days)) return null;
  return { differenceKm, lastKm: last.km, lastMeasuredAt: last.measuredAt };
}

/** A car whose readings are typed is asked for a new one after this many Tallinn days (M12i). */
export const ODOMETER_OLD_AFTER_DAYS = 30;

export function odometerIsOld(newestMeasuredAt: Date | null, now: Date): boolean {
  if (!newestMeasuredAt) return false;
  return (
    daysBetween(localCalendarDate(newestMeasuredAt), localCalendarDate(now)) >
    ODOMETER_OLD_AFTER_DAYS
  );
}

/** The neighbours of a moment among readings that are already accepted. */
export function odometerNeighbours(
  accepted: readonly OdometerPoint[],
  measuredAt: Date
): OdometerNeighbours {
  const at = measuredAt.getTime();
  let before: OdometerPoint | null = null;
  let same: OdometerPoint | null = null;
  let after: OdometerPoint | null = null;
  for (const point of accepted) {
    const time = point.measuredAt.getTime();
    if (time === at) same ??= point;
    else if (time < at) {
      // Two accepted readings of one moment have the same km, so the order between them is moot.
      if (!before || time > before.measuredAt.getTime()) before = point;
    } else if (!after || time < after.measuredAt.getTime()) after = point;
  }
  return { before, same, after };
}

/**
 * After a correction: which set-aside readings fit now, oldest first, each one counted for the
 * next. A value beyond the daily limit stays set aside, so a second typing error isn't accepted.
 */
export function acceptableAfterCorrection<T extends OdometerPoint>(
  accepted: readonly OdometerPoint[],
  setAside: readonly T[]
): T[] {
  const known = [...accepted];
  const result: T[] = [];
  for (const reading of [...setAside].sort(
    (a, b) => a.measuredAt.getTime() - b.measuredAt.getTime()
  )) {
    const neighbours = odometerNeighbours(known, reading.measuredAt);
    if (!fitsChronology(reading.km, neighbours) || exceedsDailyLimit(reading, neighbours)) continue;
    known.push(reading);
    result.push(reading);
  }
  return result;
}

/** Raised before anything is written: the reading is far above the last one and unconfirmed. */
export class OdometerJumpError extends Error {
  constructor(readonly jump: OdometerJump) {
    super("The reading is far above the last one and needs a confirmation.");
    this.name = "OdometerJumpError";
  }
}

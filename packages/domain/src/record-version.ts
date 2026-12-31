/**
 * Milestone 12h (ADR-032): an edit names the version of the record it was made from, its
 * `updatedAt`. Another value under the row lock means that someone saved in between (another tab
 * or device), and then nothing is written. Without a version (the history importer) there is no
 * check.
 */
export const RECORD_CHANGED_MESSAGE = "This record was changed elsewhere. Reload it.";

export function recordChanged(current: { updatedAt: Date }, expected: Date | undefined): boolean {
  return expected !== undefined && current.updatedAt.getTime() !== expected.getTime();
}

/** For edits whose repository answers with a record or `null` instead of an error code. */
export class RecordChangedError extends Error {
  constructor() {
    super(RECORD_CHANGED_MESSAGE);
    this.name = "RecordChangedError";
  }
}

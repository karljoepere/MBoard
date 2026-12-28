import { z } from "zod";

/** Free text: one line has no control characters at all; notes may have tabs and line breaks. */
const ONE_LINE = /^[^\p{Cc}]*$/u;
const SEVERAL_LINES = /^[\t\n\r\P{Cc}]*$/u;
const MESSAGE = "Control characters are not allowed.";

/** One trimmed line without control characters (a tab or line break at its end is trimmed). */
export const oneLine = () => z.string().trim().regex(ONE_LINE, MESSAGE);

/** A required line of 1–`maximum` characters. */
export const requiredText = (maximum: number) => oneLine().min(1).max(maximum);

const emptyAsUnknown = (value: string | null) => (value === null || value === "" ? null : value);

/** An optional line: bounded, and an empty string is stored as unknown (`null`). */
export const optionalText = (maximum: number) =>
  oneLine().max(maximum).nullable().transform(emptyAsUnknown);

/** Optional notes: they keep their tabs and line breaks; other control characters are refused. */
export const optionalNotes = (maximum: number) =>
  z.string().trim().regex(SEVERAL_LINES, MESSAGE).max(maximum).nullable().transform(emptyAsUnknown);

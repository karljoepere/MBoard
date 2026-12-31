import {
  CUSTOM_FACTS_MAX,
  CUSTOM_FACT_LABEL_MAX_LENGTH,
  FACTORY_FACT_KEYS,
  FACT_CODE_MAX_LENGTH,
  FACT_VALUE_MAX_LENGTH,
  FACTORY_FACT_DEFINITIONS,
  MANUAL_FACTORY_SOURCES,
  OPTION_LIST_MAX_CODES,
  OPTION_NAME_MAX_LENGTH
} from "@mboard/domain";
import { z } from "zod";

import { requiredText } from "./text-validation";

/*
 * Request bodies of the Milestone 10a factory specification routes. Bodies are strict (unknown
 * fields are refused); the domain service and the database CHECKs enforce the rules again.
 */

const NO_CONTROL = /^[^\p{Cc}]*$/u;

const optionalText = (maximum: number) =>
  z
    .string()
    .max(maximum * 2)
    .regex(NO_CONTROL, "Control characters are not allowed.")
    .nullable()
    .optional()
    .transform((value) => {
      const cleaned = value?.replace(/\s+/g, " ").trim() ?? "";
      return cleaned === "" ? null : cleaned;
    })
    .refine((value) => value === null || [...value].length <= maximum, "Too long.");

const factEdit = z
  .object({
    key: z.enum(FACTORY_FACT_KEYS),
    label: optionalText(CUSTOM_FACT_LABEL_MAX_LENGTH),
    value: optionalText(FACT_VALUE_MAX_LENGTH),
    code: optionalText(FACT_CODE_MAX_LENGTH),
    source: z.enum(MANUAL_FACTORY_SOURCES).default("owner")
  })
  .strict();

/** One request may touch every standard fact plus a full set of custom facts (and renames). */
const MAX_FACT_EDITS = FACTORY_FACT_DEFINITIONS.length + CUSTOM_FACTS_MAX * 2;

export const factEditsSchema = z
  .object({ facts: z.array(factEdit).min(1).max(MAX_FACT_EDITS) })
  .strict()
  .transform(({ facts }) =>
    facts.map((edit) => ({
      key: edit.key,
      label: edit.label,
      value: edit.value,
      code: edit.code,
      source: edit.source
    }))
  );

export const optionCreateSchema = z
  .object({
    code: requiredText(8),
    name: optionalText(OPTION_NAME_MAX_LENGTH),
    source: z.enum(MANUAL_FACTORY_SOURCES).default("owner")
  })
  .strict()
  .transform((body) => ({ code: body.code, name: body.name, source: body.source }));

/** Several codes from a pasted list (M12i), with one source for all. */
export const optionListSchema = z
  .object({
    options: z
      .array(
        z.object({ code: requiredText(8), name: optionalText(OPTION_NAME_MAX_LENGTH) }).strict()
      )
      .min(1)
      .max(OPTION_LIST_MAX_CODES),
    source: z.enum(MANUAL_FACTORY_SOURCES).default("owner")
  })
  .strict()
  .transform(({ options, source }) => options.map(({ code, name }) => ({ code, name, source })));

export const optionRenameSchema = z
  .object({ name: optionalText(OPTION_NAME_MAX_LENGTH) })
  .strict()
  .transform((body) => ({ name: body.name }));

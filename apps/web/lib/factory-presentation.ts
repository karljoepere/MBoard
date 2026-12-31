/**
 * Milestone 10a — display text for the Factory Specification page and its import preview.
 */
import type { ImportImageChange, ImportPlan, PlannedFactValue } from "@mboard/domain";

export const FACTORY_EMPTY_LINE =
  "Import your BMW CarData archive (MyBMW portal → BMW CarData) or enter the details yourself.";
/** For a car that never had a BMW link (M12i). */
export const FACTORY_EMPTY_LINE_MANUAL =
  "Enter the details with Edit, and the option codes from the build sheet below.";

export function plannedValueText(value: PlannedFactValue): string {
  return value.code ? `${value.value} (${value.code})` : value.value;
}

export const IMPORT_IMAGE_TEXT: Record<ImportImageChange, string> = {
  new: "The BMW image will be added.",
  replaced: "The BMW image will be replaced with the archive's image.",
  unchanged: "The BMW image is unchanged.",
  not_in_archive: "The archive has no image; the current image is kept.",
  kept_own: "Your own picture is kept."
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One sentence per option change, with the codes ("2 options added: 0712, 02MK"). */
export function optionChangeLines(plan: ImportPlan): string[] {
  const lines: string[] = [];
  const { added, removed, unchanged, keptManual } = plan.options;
  if (added.length > 0)
    lines.push(`${plural(added.length, "option", "options")} added: ${added.join(", ")}`);
  if (removed.length > 0)
    lines.push(
      `${plural(removed.length, "option", "options")} no longer in the archive, removed: ${removed.join(", ")}`
    );
  if (unchanged + keptManual > 0)
    lines.push(`${plural(unchanged + keptManual, "option", "options")} already listed`);
  if (lines.length === 0) lines.push("No option codes in the archive.");
  return lines;
}

export function importAppliedMessage(plan: ImportPlan): string {
  if (!plan.changes) return "Import applied. Nothing had changed.";
  const facts = plan.facts.filter((change) => change.kind !== "kept").length;
  const parts = [
    facts > 0 ? plural(facts, "fact", "facts") + " updated" : null,
    plan.options.added.length > 0
      ? `${plural(plan.options.added.length, "option", "options")} added`
      : null,
    plan.options.removed.length > 0
      ? `${plural(plan.options.removed.length, "option", "options")} removed`
      : null,
    plan.image === "new" || plan.image === "replaced" ? "image updated" : null
  ].filter((part): part is string => part !== null);
  return `Import applied: ${parts.join(", ")}.`;
}

import type { ActionItemKind, ActionItemPriority, ActionItemStatus } from "@mboard/domain";

import { formatCalendarDate } from "./maintenance-presentation";

/*
 * Action-item presentation (M5d): the priority badge, the compact row facts and the Issues/Tasks
 * headings. Pure and client-safe.
 */

export const PRIORITY_LABEL: Record<ActionItemPriority, string> = {
  high: "High",
  medium: "Medium",
  low: "Low"
};

/**
 * Priority badge styles from the `priority-*` design tokens (globals.css, DESIGN_SYSTEM.md). The
 * text label is always shown, so colour is never the only signal; each text colour meets WCAG AA
 * (≥ 4.5:1) on the dark surfaces and on its own tinted badge background.
 */
export const PRIORITY_BADGE_CLASS: Record<ActionItemPriority, string> = {
  high: "border-priority-high/50 bg-priority-high/10 text-priority-high",
  medium: "border-priority-medium/50 bg-priority-medium/10 text-priority-medium",
  low: "border-border bg-white/[0.04] text-priority-low"
};

export function priorityBadge(priority: ActionItemPriority): { label: string; className: string } {
  return { label: PRIORITY_LABEL[priority], className: PRIORITY_BADGE_CLASS[priority] };
}

export const ACTION_ITEM_KIND_LABEL: Record<ActionItemKind, string> = {
  issue: "Issue",
  task: "Task"
};

/** Column and switch heading with the visible count, for example "Issues (2)". */
export function actionItemsHeading(kind: ActionItemKind, count: number): string {
  return `${kind === "issue" ? "Issues" : "Tasks"} (${count})`;
}

/** Accessible attachment count, for example "2 attachments". */
export function attachmentCountLabel(count: number): string {
  return `${count} ${count === 1 ? "attachment" : "attachments"}`;
}

/**
 * The compact row's facts besides the title and priority: the status when it is not plain "Open"
 * ("In progress", or "Completed" when completed items are listed) and the deadline when set.
 */
export function actionItemFacts(item: { status: ActionItemStatus; deadlineOn: string }): string[] {
  return [
    item.status === "in_progress"
      ? "In progress"
      : item.status === "completed"
        ? "Completed"
        : null,
    item.deadlineOn ? `Deadline ${formatCalendarDate(item.deadlineOn)}` : null
  ].filter((fact): fact is string => fact !== null);
}

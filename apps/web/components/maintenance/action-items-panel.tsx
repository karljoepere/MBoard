"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import { fieldClassName } from "@/components/auth-shell";
import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { deleteFailureMessage, deleteQuery } from "@/components/maintenance/history-actions";
import { ActionItemLauncher } from "@/components/maintenance/launchers";
import type { EventChoice } from "@/components/maintenance/record-forms";
import type { AttachmentPanelData } from "@/lib/attachment-context";
import { deletedFilesText } from "@/lib/attachment-presentation";
import { sendJson, vehicleApiPath, type ActionItemDraft } from "@/lib/client/maintenance-forms";
import { formatCalendarDate, formatEuroCents } from "@/lib/maintenance-presentation";

export type ActionItemRow = {
  id: string;
  draft: ActionItemDraft;
  resolvedByLabel: string | null;
  attachments: AttachmentPanelData;
  /** Files attached only to this item (deleted with it). */
  deletedFileCount: number;
};

const STATUS_LABEL = { open: "Open", in_progress: "In progress", completed: "Completed" } as const;
const PRIORITY_LABEL = { low: "Low", medium: "Medium", high: "High" } as const;
const KIND_LABEL = { issue: "Issue", task: "Task" } as const;

export function ActionItemsPanel({
  vehicleId,
  items,
  events
}: {
  vehicleId: string;
  items: ActionItemRow[];
  events: EventChoice[];
}) {
  const router = useRouter();
  const [kind, setKind] = useState<"all" | "issue" | "task">("all");
  const [status, setStatus] = useState<"active" | "all" | "open" | "in_progress" | "completed">(
    "active"
  );
  const visible = items.filter(
    (item) =>
      (kind === "all" || item.draft.kind === kind) &&
      (status === "all" ||
        (status === "active" ? item.draft.status !== "completed" : item.draft.status === status))
  );
  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block text-sm font-medium">
          Type
          <select
            className={fieldClassName}
            value={kind}
            onChange={(event) => setKind(event.target.value as typeof kind)}
          >
            <option value="all">Issues and tasks</option>
            <option value="issue">Issues</option>
            <option value="task">Tasks</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Status
          <select
            className={fieldClassName}
            value={status}
            onChange={(event) => setStatus(event.target.value as typeof status)}
          >
            <option value="active">Open and in progress</option>
            <option value="open">Open</option>
            <option value="in_progress">In progress</option>
            <option value="completed">Completed</option>
            <option value="all">All</option>
          </select>
        </label>
        <ActionItemLauncher vehicleId={vehicleId} events={events} variant="outline" />
      </div>
      {items.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No action items yet.</p>
      ) : visible.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No action items match these filters.</p>
      ) : (
        <ul
          className="mt-4 divide-y divide-border rounded-xl border border-border"
          aria-label="Action items"
        >
          {visible.map((item) => (
            <li key={item.id} data-testid="action-item" className="space-y-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words font-medium">{item.draft.title}</p>
                <span className="text-xs text-muted">
                  {KIND_LABEL[item.draft.kind]} · {STATUS_LABEL[item.draft.status]} ·{" "}
                  {PRIORITY_LABEL[item.draft.priority]} priority
                </span>
              </div>
              <p className="text-xs text-muted">
                {[
                  item.draft.deadlineOn
                    ? `Deadline ${formatCalendarDate(item.draft.deadlineOn)}`
                    : null,
                  item.draft.estimatedCost
                    ? `Estimated ${formatEuroCents(Math.round(Number(item.draft.estimatedCost) * 100))} (not an expense)`
                    : null,
                  item.resolvedByLabel ? `Resolved by ${item.resolvedByLabel}` : null
                ]
                  .filter(Boolean)
                  .join(" · ") || "No deadline or estimate"}
              </p>
              <div className="flex flex-wrap gap-2">
                <ActionItemLauncher
                  vehicleId={vehicleId}
                  events={events}
                  initial={{ id: item.id, draft: item.draft }}
                  label="Edit"
                  variant="outline"
                  size="sm"
                />
                {item.draft.status !== "completed" ? (
                  <ActionItemLauncher
                    vehicleId={vehicleId}
                    events={events}
                    initial={{ id: item.id, draft: { ...item.draft, status: "completed" } }}
                    label="Close"
                    variant="outline"
                    size="sm"
                  />
                ) : null}
                <ConfirmDialog
                  triggerLabel="Delete"
                  triggerVariant="ghost"
                  title="Delete this action item?"
                  description={
                    <>
                      <p>The action item is removed. Linked service events are kept.</p>
                      {deletedFilesText(item.deletedFileCount) ? (
                        <p className="font-medium text-foreground">
                          {deletedFilesText(item.deletedFileCount)}
                        </p>
                      ) : null}
                    </>
                  }
                  confirmLabel="Delete action item"
                  onConfirm={async () => {
                    const result = await sendJson(
                      `${vehicleApiPath(vehicleId, "action-items", item.id)}${deleteQuery({
                        confirmAttachmentDeletion: item.deletedFileCount > 0
                      })}`,
                      "DELETE"
                    );
                    if (!result.ok)
                      return {
                        ok: false,
                        message: deleteFailureMessage(result.code, result.message)
                      };
                    router.refresh();
                    return { ok: true };
                  }}
                />
              </div>
              <AttachmentsSection
                vehicleId={vehicleId}
                data={item.attachments}
                recordLabel={`the action item "${item.draft.title}"`}
                collapsible
                id={`attachments-action-item-${item.id}`}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

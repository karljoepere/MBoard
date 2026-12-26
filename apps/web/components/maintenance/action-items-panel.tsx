"use client";

import type { ActionItemKind } from "@mboard/domain";
import { ChevronDown, Paperclip } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import { fieldClassName } from "@/components/auth-shell";
import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { deleteFailureMessage, deleteQuery } from "@/components/maintenance/history-actions";
import { ActionItemLauncher } from "@/components/maintenance/launchers";
import { PriorityBadge } from "@/components/maintenance/priority-badge";
import type { EventChoice } from "@/components/maintenance/record-forms";
import {
  actionItemFacts,
  actionItemsHeading,
  attachmentCountLabel
} from "@/lib/action-item-presentation";
import type { AttachmentPanelData } from "@/lib/attachment-context";
import { deletedFilesText } from "@/lib/attachment-presentation";
import { sendJson, vehicleApiPath, type ActionItemDraft } from "@/lib/client/maintenance-forms";
import { useHydrated } from "@/lib/client/use-hydrated";
import { formatEuroCents } from "@/lib/maintenance-presentation";
import { cn } from "@/lib/utils";

export type ActionItemRow = {
  id: string;
  draft: ActionItemDraft;
  resolvedByLabel: string | null;
  attachments: AttachmentPanelData;
  /** Files attached only to this item (deleted with it). */
  deletedFileCount: number;
};

type StatusFilter = "active" | "all" | "open" | "in_progress" | "completed";

const KINDS: readonly ActionItemKind[] = ["issue", "task"];

const EMPTY_TEXT: Record<ActionItemKind, { none: string; filtered: string }> = {
  issue: { none: "No issues recorded.", filtered: "No issues match this status." },
  task: { none: "No tasks recorded.", filtered: "No tasks match this status." }
};

function matchesStatus(item: ActionItemRow, status: StatusFilter): boolean {
  if (status === "all") return true;
  if (status === "active") return item.draft.status !== "completed";
  return item.draft.status === status;
}

function ActionItemDetails({
  vehicleId,
  item,
  events
}: {
  vehicleId: string;
  item: ActionItemRow;
  events: EventChoice[];
}) {
  const router = useRouter();
  const estimate = item.draft.estimatedCost
    ? `Estimated ${formatEuroCents(Math.round(Number(item.draft.estimatedCost) * 100))} (not an expense)`
    : null;
  const resolved = item.resolvedByLabel ? `Resolved by ${item.resolvedByLabel}` : null;
  return (
    <div className="space-y-2">
      {item.draft.notes ? (
        <p className="whitespace-pre-line break-words text-sm">{item.draft.notes}</p>
      ) : null}
      <p className="text-xs text-muted">
        {[estimate, resolved].filter(Boolean).join(" · ") ||
          (item.draft.notes ? "No estimate" : "No notes or estimate")}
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
    </div>
  );
}

/**
 * Action items (M5d): Issues and Tasks side by side from 1024 px, and behind a two-option switch
 * with counts below it. One status filter (default open + in progress) applies to both. Items
 * arrive sorted (priority, deadline, newest). Each is a compact row — title, priority badge,
 * status when not open, deadline and attachment count — that expands in place (one at a time)
 * to show notes, the estimate, the actions and the attachments.
 */
export function ActionItemsPanel({
  vehicleId,
  items,
  events,
  openItemId = null
}: {
  vehicleId: string;
  items: ActionItemRow[];
  events: EventChoice[];
  /** The item a link leads to (`/maintenance?item=…`, reminder emails): shown and expanded. */
  openItemId?: string | null;
}) {
  const linked = items.find((item) => item.id === openItemId) ?? null;
  const [status, setStatus] = useState<StatusFilter>(
    linked && !matchesStatus(linked, "active") ? "all" : "active"
  );
  const [expanded, setExpanded] = useState<string | null>(linked?.id ?? null);
  const linkedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    linkedRow.current?.scrollIntoView({ block: "center" });
  }, []);
  const [shownKind, setShownKind] = useState<ActionItemKind>(() => {
    if (linked) return linked.draft.kind;
    return items.some((item) => item.draft.kind === "issue" && matchesStatus(item, "active")) ||
      !items.some((item) => item.draft.kind === "task" && matchesStatus(item, "active"))
      ? "issue"
      : "task";
  });
  const idPrefix = useId();
  // Until hydration a click could not expand a row or switch the list.
  const hydrated = useHydrated();
  const visible = items.filter((item) => matchesStatus(item, status));
  const byKind = (kind: ActionItemKind) => visible.filter((item) => item.draft.kind === kind);

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block text-sm font-medium">
          Status
          <select
            className={fieldClassName}
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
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
      ) : (
        <>
          <div
            role="group"
            aria-label="Show issues or tasks"
            data-testid="action-kind-switch"
            className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-border p-1 lg:hidden"
          >
            {KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                aria-pressed={shownKind === kind}
                aria-controls={`${idPrefix}-${kind}`}
                disabled={!hydrated}
                onClick={() => setShownKind(kind)}
                className={cn(
                  "min-h-11 rounded-lg px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed",
                  shownKind === kind
                    ? "bg-primary text-white"
                    : "text-muted hover:bg-white/5 hover:text-foreground"
                )}
              >
                {actionItemsHeading(kind, byKind(kind).length)}
              </button>
            ))}
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {KINDS.map((kind) => {
              const columnItems = byKind(kind);
              const headingId = `${idPrefix}-${kind}-heading`;
              const anyOfKind = items.some((item) => item.draft.kind === kind);
              return (
                <section
                  key={kind}
                  id={`${idPrefix}-${kind}`}
                  aria-labelledby={headingId}
                  data-testid={`action-column-${kind}`}
                  className={cn("min-w-0", shownKind !== kind && "max-lg:hidden")}
                >
                  {/* Visible from 1024 px; below it the switch shows the same text. */}
                  <h3 id={headingId} className="mb-2 text-sm font-semibold max-lg:sr-only">
                    {actionItemsHeading(kind, columnItems.length)}
                  </h3>
                  {columnItems.length === 0 ? (
                    <p className="text-sm text-muted">
                      {anyOfKind ? EMPTY_TEXT[kind].filtered : EMPTY_TEXT[kind].none}
                    </p>
                  ) : (
                    <ul
                      aria-labelledby={headingId}
                      className="divide-y divide-border rounded-xl border border-border"
                    >
                      {columnItems.map((item) => {
                        const open = expanded === item.id;
                        const panelId = `${idPrefix}-item-${item.id}`;
                        const facts = actionItemFacts(item.draft);
                        const files = item.attachments.attachments.length;
                        return (
                          <li
                            key={item.id}
                            {...(item.id === linked?.id ? { ref: linkedRow } : {})}
                            data-testid="action-item"
                            data-kind={item.draft.kind}
                            data-priority={item.draft.priority}
                          >
                            <button
                              type="button"
                              aria-expanded={open}
                              aria-controls={panelId}
                              disabled={!hydrated}
                              onClick={() => setExpanded(open ? null : item.id)}
                              data-testid="action-item-toggle"
                              className="flex min-h-11 w-full items-start gap-2 rounded-xl p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed"
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block break-words font-medium">
                                  {item.draft.title}
                                </span>
                                {facts.length > 0 || files > 0 ? (
                                  <span className="mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-muted">
                                    {facts.length > 0 ? <span>{facts.join(" · ")}</span> : null}
                                    {files > 0 ? (
                                      <span
                                        data-testid="action-item-files"
                                        className="inline-flex items-center gap-0.5"
                                      >
                                        {facts.length > 0 ? (
                                          <span aria-hidden="true">·</span>
                                        ) : null}
                                        <Paperclip className="size-3" aria-hidden="true" />
                                        <span aria-hidden="true">{files}</span>
                                        <span className="sr-only">
                                          {attachmentCountLabel(files)}
                                        </span>
                                      </span>
                                    ) : null}
                                  </span>
                                ) : null}
                              </span>
                              <PriorityBadge priority={item.draft.priority} />
                              <ChevronDown
                                className={cn(
                                  "mt-0.5 size-4 shrink-0 text-muted transition-transform",
                                  open && "rotate-180"
                                )}
                                aria-hidden="true"
                              />
                            </button>
                            <div
                              id={panelId}
                              hidden={!open}
                              data-testid="action-item-details"
                              className="px-3 pb-3"
                            >
                              <ActionItemDetails
                                vehicleId={vehicleId}
                                item={item}
                                events={events}
                              />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

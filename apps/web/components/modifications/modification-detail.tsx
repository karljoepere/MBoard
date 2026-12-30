import {
  expenseCategoryLabel,
  installedDateLabel,
  modificationCategoryLabel,
  removedLabel,
  type ModificationFields,
  type ModificationView
} from "@mboard/domain";
import { ArrowLeft, ExternalLink } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import { ModificationCategoryIcon } from "@/components/modifications/category-icon";
import {
  DeleteModificationButton,
  MarkRemovedLauncher,
  ModificationLauncher
} from "@/components/modifications/launchers";
import { Card } from "@/components/ui/card";
import type { AttachmentPanelData } from "@/lib/attachment-context";
import { formatDateRange, formatEuroCentsWithPrecision } from "@/lib/maintenance-presentation";
import {
  modificationCostTotal,
  modificationLinkText,
  originalPartKeptLabel,
  pointLines
} from "@/lib/modification-presentation";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-border pt-4" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-2 text-sm">{children}</div>
    </section>
  );
}

// A narrower label column on phones keeps values readable at 320 px.
const factsClassName =
  "grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 sm:grid-cols-[8.5rem_minmax(0,1fr)]";

/** The editable fields of a record (what PATCH replaces). */
function fieldsOf(view: ModificationView): ModificationFields {
  const { record } = view;
  return {
    name: record.name,
    category: record.category,
    brand: record.brand,
    partNumber: record.partNumber,
    url: record.url,
    notes: record.notes,
    status: record.status,
    fittedBeforeOwnership: record.fittedBeforeOwnership,
    installed: record.installed,
    removed: record.removed,
    originalPartKept: record.originalPartKept,
    customFields: record.customFields
  };
}

/**
 * The full detail of one modification. Like the tire-set detail it replaces the page content
 * (with "Back to Modifications") and is deep-linkable at `?mod=<id>`.
 */
export function ModificationDetail({
  view,
  vehicleId,
  today,
  acquiredOn,
  files,
  backHref
}: {
  view: ModificationView;
  vehicleId: string;
  today: string;
  acquiredOn: string | null;
  files: AttachmentPanelData;
  backHref: string;
}) {
  const { record } = view;
  const fields = fieldsOf(view);
  const removed = record.status === "removed";
  // A part fitted before ownership reads "Before <acquisition date>" or "Came with the car".
  const installedLines = record.fittedBeforeOwnership
    ? [
        installedDateLabel(record, acquiredOn) ?? "Came with the car",
        ...pointLines(record.installed)
      ]
    : pointLines(record.installed);
  const removedLines = pointLines(record.removed);
  const kept = originalPartKeptLabel(record.originalPartKept);
  return (
    <div data-testid="modification-detail">
      <Link
        href={backHref}
        className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Back to Modifications
      </Link>
      <Card className="space-y-4 p-4 sm:p-5">
        <header className="flex items-start gap-3">
          <ModificationCategoryIcon category={record.category} />
          <div className="min-w-0 space-y-1">
            <h2 className="break-words text-xl font-semibold">{record.name}</h2>
            <p className="text-sm text-muted" data-testid="modification-status">
              {removed ? removedLabel(record) : "Installed"}
            </p>
          </div>
        </header>
        <div className="flex flex-wrap gap-2" data-testid="modification-actions">
          <ModificationLauncher
            vehicleId={vehicleId}
            today={today}
            initial={{ id: record.id, fields, updatedAt: record.updatedAt.toISOString() }}
            label="Edit"
            variant="outline"
            size="sm"
          />
          {removed ? null : (
            <MarkRemovedLauncher
              vehicleId={vehicleId}
              today={today}
              modificationId={record.id}
              fields={fields}
              updatedAt={record.updatedAt.toISOString()}
            />
          )}
          {view.deletable ? (
            <DeleteModificationButton vehicleId={vehicleId} modificationId={record.id} />
          ) : null}
        </div>
        {view.deletable ? null : (
          <p className="text-xs text-muted" data-testid="modification-delete-note">
            Linked expenses or files keep this record.
            {removed ? "" : " If the part is no longer on the car, mark it as removed."}
          </p>
        )}

        <Section title="Details">
          <dl className={factsClassName}>
            <dt className="text-muted">Category</dt>
            <dd>{modificationCategoryLabel(record.category)}</dd>
            {record.brand ? (
              <>
                <dt className="text-muted">Brand</dt>
                <dd className="break-words">{record.brand}</dd>
              </>
            ) : null}
            {record.partNumber ? (
              <>
                <dt className="text-muted">Part number</dt>
                <dd className="break-words">{record.partNumber}</dd>
              </>
            ) : null}
            {record.url ? (
              <>
                <dt className="text-muted">Link</dt>
                <dd className="min-w-0">
                  <a
                    href={record.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-full items-center gap-1 text-accent underline [overflow-wrap:anywhere]"
                    data-testid="modification-link"
                  >
                    {modificationLinkText(record.url)}
                    <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </dd>
              </>
            ) : null}
            {kept ? (
              <>
                <dt className="text-muted">Original part kept</dt>
                <dd>{kept}</dd>
              </>
            ) : null}
          </dl>
        </Section>

        <Section title="Installed">
          {installedLines.length === 0 ? (
            <p className="text-muted">Date and odometer not recorded.</p>
          ) : (
            <ul data-testid="modification-installed">
              {installedLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </Section>

        {removed ? (
          <Section title="Removed">
            {removedLines.length === 0 ? (
              <p className="text-muted">Date and odometer not recorded.</p>
            ) : (
              <ul data-testid="modification-removed">
                {removedLines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </Section>
        ) : null}

        {record.customFields.length > 0 ? (
          <Section title="Custom fields">
            <dl className={factsClassName} data-testid="modification-custom-fields">
              {record.customFields.map((field) => (
                <div key={field.label} className="contents">
                  <dt className="break-words text-muted">{field.label}</dt>
                  <dd className="break-words">{field.value}</dd>
                </div>
              ))}
            </dl>
          </Section>
        ) : null}

        <Section title="Costs">
          <p className="font-medium" data-testid="modification-cost-total">
            {modificationCostTotal(view.cost)}
          </p>
          {view.expenses.length > 0 ? (
            <ul className="mt-2 divide-y divide-border" data-testid="modification-expenses">
              {view.expenses.map((expense) => (
                <li key={expense.id}>
                  <Link
                    className="flex min-h-11 items-start justify-between gap-3 py-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    href={`/history?entry=${encodeURIComponent(
                      expense.eventId ? `event:${expense.eventId}` : `expense:${expense.id}`
                    )}`}
                  >
                    <span className="min-w-0">
                      <span className="block break-words">
                        {expense.description ?? expenseCategoryLabel(expense.category)}
                      </span>
                      <span className="block text-xs text-muted">
                        {formatDateRange(expense.occurredOn, expense.occurredOnLatest)} ·{" "}
                        {expenseCategoryLabel(expense.category)}
                      </span>
                    </span>
                    <span className="shrink-0 text-right font-medium">
                      {formatEuroCentsWithPrecision(expense.amountCents, expense.amountPrecision)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-muted">
              Link an expense to this modification from the expense form, under More details.
            </p>
          )}
        </Section>

        <Section title="Notes">
          <p className="whitespace-pre-wrap break-words">{record.notes ?? "No notes."}</p>
        </Section>

        <div className="border-t border-border pt-2">
          <AttachmentsSection
            vehicleId={vehicleId}
            data={files}
            recordLabel="this modification"
            title="Photos and documents"
            id="attachments"
          />
        </div>
      </Card>
    </div>
  );
}

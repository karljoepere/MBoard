import {
  expenseCategoryLabel,
  formatTireSizeWithMarking,
  formatWheelSpec,
  tireSetName,
  wheelSetName,
  type TireSetView,
  type TireUsagePeriodRecord,
  type WheelSetRecord
} from "@mboard/domain";
import { ArrowLeft, TriangleAlert } from "lucide-react";
import Link from "next/link";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import {
  ChangeWheelsLauncher,
  PeriodLauncher,
  TireActionButton,
  TireSetLauncher
} from "@/components/tires/launchers";
import { TireTypeBadge } from "@/components/tires/tire-type-icon";
import { Card } from "@/components/ui/card";
import type { AttachmentPanelData } from "@/lib/attachment-context";
import { boundaryDraft, tireApiPath } from "@/lib/client/tire-forms";
import { formatDateRange, formatEuroCentsWithPrecision } from "@/lib/maintenance-presentation";
import { tireSetDraft, type TireContext } from "@/lib/tire-context";
import {
  distanceBeforeText,
  distanceNote,
  formatTireDistance,
  periodDatesText,
  periodDistanceText,
  periodKmText,
  spacerLine,
  tireSetCostsLine,
  tireStatusLabel
} from "@/lib/tire-presentation";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-border pt-4" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-2 text-sm">{children}</div>
    </section>
  );
}

function WheelsFacts({ wheels }: { wheels: WheelSetRecord | null }) {
  if (!wheels) return <p>Not mounted on wheels</p>;
  const front = formatWheelSpec(wheels.front);
  const rear = formatWheelSpec(wheels.rear);
  return (
    <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1">
      <dt className="text-muted">Wheels</dt>
      <dd>{wheelSetName(wheels)}</dd>
      <dt className="text-muted">Front</dt>
      <dd>{front ?? "Spec not recorded"}</dd>
      <dt className="text-muted">Rear</dt>
      <dd>{rear ?? "Spec not recorded"}</dd>
      <dt className="text-muted">Front spacer</dt>
      <dd>{spacerLine(wheels.frontSpacerMm)}</dd>
      <dt className="text-muted">Rear spacer</dt>
      <dd>{spacerLine(wheels.rearSpacerMm)}</dd>
    </dl>
  );
}

function PeriodRow({
  period,
  view,
  wheelsById,
  context
}: {
  period: TireUsagePeriodRecord;
  view: TireSetView;
  wheelsById: Map<string, WheelSetRecord>;
  context: TireContext;
}) {
  const wheels = wheelsById.get(period.wheelSetId);
  const distance = view.breakdown.periods.find((entry) => entry.periodId === period.id);
  return (
    <li className="space-y-1 py-3" data-testid="usage-period">
      <p className="font-medium">{periodDatesText(period)}</p>
      <p className="text-muted">{periodKmText(period)}</p>
      <p className="text-muted">On {wheels ? wheelSetName(wheels) : "unknown"} wheels</p>
      {distance ? <p>{periodDistanceText(distance)}</p> : null}
      <div className="flex flex-wrap gap-2 pt-1">
        <PeriodLauncher
          context={context}
          tireSetId={view.set.id}
          defaultWheelSetId={period.wheelSetId}
          label="Edit period"
          initial={{
            id: period.id,
            wheelSetId: period.wheelSetId,
            start: boundaryDraft(period.start),
            end: period.end ? boundaryDraft(period.end) : null
          }}
        />
        <TireActionButton
          url={tireApiPath(context.vehicleId, "tire-periods", period.id)}
          method="DELETE"
          triggerLabel="Delete period"
          title="Delete this usage period?"
          description={
            period.end === null ? (
              <p>
                This is the current period. Deleting it means no tire set is recorded on the car;
                the set&apos;s distance loses this period.
              </p>
            ) : (
              <p>The set&apos;s distance no longer includes this period.</p>
            )
          }
          confirmLabel="Delete period"
          destructive
        />
      </div>
    </li>
  );
}

/**
 * The full detail of one tire set. It replaces the page content (with "Back to Wheels & Tires"),
 * like the History detail on phones: the set's periods, costs and photos are too long for an
 * in-place expanding row, and a full view works the same at every width and is deep-linkable.
 */
export function TireSetDetail({
  view,
  wheelSets,
  context,
  photos
}: {
  view: TireSetView;
  wheelSets: WheelSetRecord[];
  context: TireContext;
  photos: AttachmentPanelData;
}) {
  const { set, breakdown } = view;
  const wheelsById = new Map(wheelSets.map((wheels) => [wheels.id, wheels]));
  const name = tireSetName(set);
  const note = distanceNote(breakdown.distance);
  const archived = view.status === "archived";
  return (
    <div data-testid="tire-set-detail">
      <Link
        href="/wheels-tires"
        className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Back to Wheels & Tires
      </Link>
      <Card className="space-y-4 p-4 sm:p-5">
        <header className="space-y-1">
          <TireTypeBadge type={set.type} />
          <h2 className="text-xl font-semibold">{name}</h2>
          <p className="text-sm text-muted" data-testid="tire-set-status">
            {tireStatusLabel(view.status)}
          </p>
        </header>
        <div className="flex flex-wrap gap-2" data-testid="tire-set-actions">
          <TireSetLauncher
            context={context}
            label="Edit"
            variant="outline"
            size="sm"
            initial={{ id: set.id, draft: tireSetDraft(set), onCar: view.status === "on_car" }}
          />
          {view.status === "on_car" ? (
            <ChangeWheelsLauncher context={context} tireSetId={set.id} />
          ) : null}
          <PeriodLauncher
            context={context}
            tireSetId={set.id}
            defaultWheelSetId={set.wheelSetId}
            label="Add past period"
          />
          {archived ? (
            <TireActionButton
              url={tireApiPath(context.vehicleId, "tire-sets", set.id, "unarchive")}
              method="POST"
              triggerLabel="Unarchive"
              title="Unarchive this tire set?"
              description={
                <p>
                  It returns to the stored sets. If its former wheels are archived or used by
                  another set now, it comes back not mounted on wheels.
                </p>
              }
              confirmLabel="Unarchive"
            />
          ) : view.status === "stored" ? (
            <TireActionButton
              url={tireApiPath(context.vehicleId, "tire-sets", set.id, "archive")}
              method="POST"
              triggerLabel="Archive"
              title="Archive this tire set?"
              description={
                <p>
                  For retired, sold or worn-out tires. Its usage history, distance and costs are
                  kept; add any detail to the notes.
                </p>
              }
              confirmLabel="Archive"
            />
          ) : null}
          {view.deletable ? (
            <TireActionButton
              url={tireApiPath(context.vehicleId, "tire-sets", set.id)}
              method="DELETE"
              triggerLabel="Delete"
              title="Delete this tire set?"
              description={<p>It was never used, so nothing else is deleted with it.</p>}
              confirmLabel="Delete tire set"
              destructive
              redirectTo="/wheels-tires"
            />
          ) : null}
        </div>

        <Section title="Sizes">
          <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted">Front</dt>
            <dd>{formatTireSizeWithMarking(set.front)}</dd>
            <dt className="text-muted">Rear</dt>
            <dd>{formatTireSizeWithMarking(set.rear)}</dd>
          </dl>
        </Section>

        <Section title="Wheels">
          <WheelsFacts wheels={view.wheels} />
        </Section>

        <Section title="Distance">
          <p className="text-lg font-semibold" data-testid="tire-set-distance">
            {formatTireDistance(breakdown.distance)}
          </p>
          {note ? <p className="text-xs text-muted">{note}</p> : null}
          {breakdown.conflict ? (
            <p role="alert" className="mt-2 flex items-start gap-2 text-warning">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              The latest odometer reading is lower than the current period&apos;s start, so the
              current period is not counted. Check the odometer or the period&apos;s start km.
            </p>
          ) : null}
          <dl className="mt-2 grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted">Before tracking</dt>
            <dd>{distanceBeforeText(breakdown.before)}</dd>
            {view.periods.map((period) => {
              const distance = breakdown.periods.find((entry) => entry.periodId === period.id);
              return distance ? (
                <div key={period.id} className="contents">
                  <dt className="text-muted">{periodDatesText(period)}</dt>
                  <dd>{periodDistanceText(distance)}</dd>
                </div>
              ) : null;
            })}
          </dl>
        </Section>

        <Section title="Usage periods">
          {view.periods.length === 0 ? (
            <p className="text-muted">No usage recorded yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {view.periods.map((period) => (
                <PeriodRow
                  key={period.id}
                  period={period}
                  view={view}
                  wheelsById={wheelsById}
                  context={context}
                />
              ))}
            </ul>
          )}
        </Section>

        <Section title="Linked expenses">
          {view.expenses.length === 0 ? (
            <p className="text-muted">No expenses are linked to this set.</p>
          ) : (
            <>
              <p className="font-medium" data-testid="tire-set-costs">
                {tireSetCostsLine(view.costs)}
              </p>
              <ul className="mt-2 divide-y divide-border">
                {view.expenses.map((expense) => (
                  <li key={expense.id} className="py-2">
                    <Link
                      className="block hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      href={`/history?entry=${encodeURIComponent(
                        expense.eventId ? `event:${expense.eventId}` : `expense:${expense.id}`
                      )}`}
                    >
                      <span className="block">
                        {formatEuroCentsWithPrecision(expense.amountCents, expense.amountPrecision)}
                      </span>
                      <span className="block text-xs text-muted">
                        {formatDateRange(expense.occurredOn, expense.occurredOnLatest)}
                      </span>
                      <span className="block text-xs text-muted">
                        {expense.description ?? expenseCategoryLabel(expense.category)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        <Section title="Notes">
          <p className="whitespace-pre-wrap break-words">{set.notes ?? "No notes."}</p>
        </Section>

        <div className="border-t border-border pt-2">
          <AttachmentsSection
            vehicleId={context.vehicleId}
            data={photos}
            recordLabel="this tire set"
            title="Photos"
            id="photos"
          />
        </div>
      </Card>
    </div>
  );
}

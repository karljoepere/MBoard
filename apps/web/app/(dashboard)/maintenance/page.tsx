import { Wrench } from "lucide-react";
import Link from "next/link";
import { sortActionItems, type ScheduleStatusView } from "@mboard/domain";

import { ActionItemsPanel } from "@/components/maintenance/action-items-panel";
import { LogMaintenanceLauncher, ScheduleLauncher } from "@/components/maintenance/launchers";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { ScheduleActions } from "@/components/maintenance/schedule-actions";
import { DueProgress, DueStatusBadge } from "@/components/maintenance/schedule-status";
import { StampedText } from "@/components/measurement-time";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { attachmentPanel, filesDeletedWith } from "@/lib/attachment-context";
import {
  actionItemDraft,
  eventChoices,
  logContextFromView,
  scheduleDraft
} from "@/lib/maintenance-context";
import {
  dueDetailLines,
  eventChoiceLabel,
  intervalText,
  lastPerformedText,
  maintenanceOdometerLine
} from "@/lib/maintenance-presentation";
import { requirePrincipal } from "@/lib/server/session";
import { attachmentService, maintenanceService, vehicleService } from "@/lib/server/services";

function ScheduleCard({
  view,
  vehicleId,
  today
}: {
  view: ScheduleStatusView;
  vehicleId: string;
  today: string;
}) {
  const { schedule, evaluation, name } = view;
  return (
    <li data-testid="schedule" className="min-w-0">
      <Card className="h-full p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="break-words font-semibold">{name}</h3>
            <p className="text-xs text-muted">{intervalText(schedule)}</p>
          </div>
          <DueStatusBadge status={evaluation.status} partial={evaluation.partial} />
        </div>
        <ul className="mt-3 space-y-1 text-sm">
          {dueDetailLines(evaluation).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted">
          Last performed: {lastPerformedText(evaluation.lastPerformed)}
        </p>
        <DueProgress evaluation={evaluation} label={name} />
        {schedule.notes ? (
          <p className="mt-2 whitespace-pre-line break-words text-xs text-muted">
            {schedule.notes}
          </p>
        ) : null}
        <div className="mt-3">
          <ScheduleActions
            vehicleId={vehicleId}
            today={today}
            schedule={{
              id: schedule.id,
              name,
              active: schedule.active,
              draft: scheduleDraft(schedule)
            }}
          />
        </div>
      </Card>
    </li>
  );
}

export default async function MaintenancePage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { item: linkedItem } = await searchParams;
  const principal = await requirePrincipal();
  const vehicle = await vehicleService.selected(principal);
  if (!vehicle)
    return (
      <>
        <PageHeader title="Maintenance" icon={Wrench} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings/garage">
              Settings
            </Link>{" "}
            to track its maintenance.
          </CardContent>
        </Card>
      </>
    );

  const [view, items, events, customTypes, files] = await Promise.all([
    maintenanceService.view(principal, vehicle.id),
    maintenanceService.actionItems(principal, vehicle.id),
    maintenanceService.events(principal, vehicle.id),
    maintenanceService.types(principal),
    attachmentService.vehicleAttachments(principal, vehicle.id)
  ]);
  if (!view || !files) return null;
  const context = logContextFromView(view);
  const odometerLine = maintenanceOdometerLine(view.odometer, new Date());
  const choices = eventChoices(events);
  // Recent service is the owner's own work; previous owners' jobs stay in History (M5c).
  const ownerEvents = events.filter((event) => event.ownershipScope === "owner");
  const labels = new Map(events.map((event) => [event.id, eventChoiceLabel(event)]));
  // Priority high → low, then the nearest deadline (none last), then the newest item (M5d).
  const rows = sortActionItems(items).map((item) => ({
    id: item.id,
    draft: actionItemDraft(item),
    resolvedByLabel: item.resolvedByEventId ? (labels.get(item.resolvedByEventId) ?? null) : null,
    attachments: attachmentPanel(files, { kind: "action_item", id: item.id }),
    deletedFileCount: filesDeletedWith(files, [{ kind: "action_item", id: item.id }])
  }));

  return (
    <>
      <PageHeader title="Maintenance" icon={Wrench} />
      <div data-testid="page-actions" className={pageActionRowClassName}>
        <LogMaintenanceLauncher context={context} className={pageActionButtonClassName} />
        <ScheduleLauncher
          vehicleId={vehicle.id}
          today={view.today}
          customTypes={customTypes}
          label="Add schedule"
          variant="outline"
          className={pageActionButtonClassName}
        />
      </div>
      <p data-testid="maintenance-odometer" className="mb-4 text-sm text-muted">
        <StampedText {...odometerLine} />
      </p>

      <section aria-labelledby="schedules-heading">
        <h2 id="schedules-heading" className="mb-3 text-lg font-semibold">
          Schedules
        </h2>
        {view.active.length === 0 ? (
          <Card data-testid="maintenance-empty">
            <CardHeader>
              <div>
                <h3 className="font-semibold">No maintenance schedules yet</h3>
                <p className="mt-1 text-sm text-muted">
                  Create your first schedule with your own distance and/or time interval. MBoard has
                  no default intervals and never guesses when work was last done.
                </p>
              </div>
            </CardHeader>
            <CardContent>
              <ScheduleLauncher
                vehicleId={vehicle.id}
                today={view.today}
                customTypes={customTypes}
                label="Create the first schedule"
              />
            </CardContent>
          </Card>
        ) : (
          <ul
            className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3"
            aria-label="Schedules by urgency"
          >
            {view.active.map((item) => (
              <ScheduleCard
                key={item.schedule.id}
                view={item}
                vehicleId={vehicle.id}
                today={view.today}
              />
            ))}
          </ul>
        )}
        {view.inactive.length > 0 ? (
          <details className="mt-4">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-accent">
              Inactive schedules ({view.inactive.length})
            </summary>
            <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {view.inactive.map((item) => (
                <ScheduleCard
                  key={item.schedule.id}
                  view={item}
                  vehicleId={vehicle.id}
                  today={view.today}
                />
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      <section id="action-items" aria-labelledby="action-items-heading" className="mt-8">
        <h2 id="action-items-heading" className="mb-3 text-lg font-semibold">
          Action items
        </h2>
        <Card className="p-4">
          {typeof linkedItem === "string" && !rows.some(({ id }) => id === linkedItem) ? (
            <p data-testid="linked-item-missing" className="mb-4 text-sm text-muted">
              That issue or task isn’t on this vehicle. It may belong to another vehicle, or it was
              deleted.
            </p>
          ) : null}
          <ActionItemsPanel
            key={String(linkedItem ?? "")}
            vehicleId={vehicle.id}
            items={rows}
            events={choices}
            openItemId={typeof linkedItem === "string" ? linkedItem : null}
          />
        </Card>
      </section>

      {ownerEvents.length > 0 ? (
        <section aria-labelledby="recent-service-heading" className="mt-8">
          <h2 id="recent-service-heading" className="mb-3 text-lg font-semibold">
            Recent service
          </h2>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {ownerEvents.slice(0, 3).map((event) => (
              <li key={event.id}>
                <Link
                  className="flex min-h-11 items-center px-3 text-sm text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  href={`/history?entry=event:${event.id}`}
                >
                  <span className="min-w-0 break-words">{eventChoiceLabel(event)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

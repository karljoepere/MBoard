import {
  HISTORY_PAGE_SIZE,
  coverageLabel,
  expenseCategoryLabel,
  historyCategoryChoices,
  sourceLine,
  type ExpenseRecord,
  type ServiceEventRecord,
  type VehicleAttachments
} from "@mboard/domain";
import { ArrowLeft, History } from "lucide-react";
import Link from "next/link";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import { fieldClassName } from "@/components/auth-shell";
import { DeleteEventButton, DeleteExpenseButton } from "@/components/maintenance/history-actions";
import { HistoryDetailPane } from "@/components/maintenance/history-detail-pane";
import { HistoryFilters } from "@/components/maintenance/history-filters";
import { HistoryTimeline } from "@/components/maintenance/history-timeline";
import { PreviousOwnersSection } from "@/components/maintenance/previous-owners-section";
import {
  EditEventLauncher,
  ExpenseLauncher,
  LogMaintenanceLauncher
} from "@/components/maintenance/launchers";
import type { ModificationOption, TireSetOption } from "@/components/maintenance/record-forms";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { attachmentPanel, filesDeletedWith } from "@/lib/attachment-context";
import { eventSummary, historyHref, historyRowView } from "@/lib/history-presentation";
import {
  eventChoices,
  eventDraft,
  expenseDraft,
  logContextFromView
} from "@/lib/maintenance-context";
import {
  activeHistoryFilterCount,
  formatDateRange,
  formatEuroCentsWithPrecision,
  formatKmWithPrecision,
  previousOwnersHeading,
  recordedCostsLine
} from "@/lib/maintenance-presentation";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { parseHistoryFilter } from "@/lib/server/maintenance-validation";
import { requirePrincipal } from "@/lib/server/session";
import {
  attachmentService,
  maintenanceService,
  modificationService,
  tireService,
  vehicleService
} from "@/lib/server/services";
import { cn } from "@/lib/utils";

function expenseAmount(expense: ExpenseRecord): string {
  return formatEuroCentsWithPrecision(expense.amountCents, expense.amountPrecision);
}

function eventKm(event: ServiceEventRecord): string | null {
  return event.odometerKm === null
    ? null
    : formatKmWithPrecision(event.odometerKm, event.odometerPrecision);
}

/** A linked expense repeats its source only when it differs from its event's. */
function expenseSourceDiffers(expense: ExpenseRecord, event: ServiceEventRecord): boolean {
  return expense.source !== event.source || expense.sourceReference !== event.sourceReference;
}

function EventDetail({
  event,
  scheduleNames,
  vehicleId,
  today,
  context,
  choices,
  tireSets,
  modifications,
  listHref,
  files
}: {
  event: ServiceEventRecord;
  scheduleNames: Map<string, string>;
  vehicleId: string;
  today: string;
  context: ReturnType<typeof logContextFromView>;
  choices: ReturnType<typeof eventChoices>;
  tireSets: TireSetOption[];
  modifications: ModificationOption[];
  listHref: string;
  files: VehicleAttachments;
}) {
  const previousOwner = event.ownershipScope === "previous_owner";
  const covered = coverageLabel(event.coverage);
  return (
    <article
      aria-labelledby="history-detail-heading"
      data-testid="history-detail"
      className="break-words"
    >
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">
        {previousOwner ? "Service event · previous owner" : "Service event"}
      </p>
      <h2 id="history-detail-heading" className="mt-1 text-xl font-semibold">
        {formatDateRange(event.occurredOn, event.occurredOnLatest)}
      </h2>
      {covered ? (
        <p data-testid="event-coverage" className="mt-1 text-sm">
          {covered}
        </p>
      ) : null}
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Details</h3>
        <dl className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
          <dt className="text-muted">Odometer</dt>
          <dd>{event.odometerKm === null ? "Not recorded" : `${eventKm(event)} (event only)`}</dd>
          <dt className="text-muted">Workshop</dt>
          <dd className="break-words">{event.performer ?? "Not recorded"}</dd>
          {event.notes ? (
            <>
              <dt className="text-muted">Notes</dt>
              <dd className="whitespace-pre-line break-words">{event.notes}</dd>
            </>
          ) : null}
        </dl>
      </section>
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Work items</h3>
        <ul className="mt-2 space-y-1 text-sm">
          {event.workItems.map((item) => (
            <li key={item.id} className="break-words">
              {item.description}
              <span className="text-muted">
                {" · "}
                {item.scheduleId
                  ? `${scheduleNames.get(item.scheduleId) ?? "Schedule"}${item.performed ? " · resets schedule" : ""}`
                  : "Not linked"}
                {item.performed ? "" : " · not performed"}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Costs</h3>
        {previousOwner ? (
          <p className="mt-2 text-sm text-muted">
            Work done by a previous owner carries no costs in MBoard.
          </p>
        ) : event.expenses.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            {covered ? `${covered}; no cost recorded.` : "No cost recorded for this event."}
          </p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {event.expenses.map((expense) => (
              <li key={expense.id} className="rounded-xl border border-border p-3">
                <p className="font-medium">
                  {expenseAmount(expense)} · {expenseCategoryLabel(expense.category)}
                </p>
                <p className="text-xs text-muted">
                  Paid {formatDateRange(expense.occurredOn, expense.occurredOnLatest)}
                  {expense.description ? ` · ${expense.description}` : ""}
                </p>
                {expenseSourceDiffers(expense, event) ? (
                  <p className="text-xs text-muted">
                    {sourceLine(expense.source, expense.sourceReference)}
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  <ExpenseLauncher
                    vehicleId={vehicleId}
                    today={today}
                    events={choices}
                    tireSets={tireSets}
                    modifications={modifications}
                    initial={{ id: expense.id, draft: expenseDraft(expense) }}
                    label="Edit expense"
                    variant="outline"
                    size="sm"
                  />
                  <DeleteExpenseButton
                    vehicleId={vehicleId}
                    expenseId={expense.id}
                    amount={expense}
                    deletedFileCount={filesDeletedWith(files, [
                      { kind: "expense", id: expense.id }
                    ])}
                    afterHref={null}
                  />
                </div>
                <AttachmentsSection
                  vehicleId={vehicleId}
                  data={attachmentPanel(files, { kind: "expense", id: expense.id })}
                  recordLabel="this expense"
                  collapsible
                  id={`attachments-expense-${expense.id}`}
                />
              </li>
            ))}
          </ul>
        )}
        {previousOwner ? null : (
          <div className="mt-2">
            <ExpenseLauncher
              vehicleId={vehicleId}
              today={today}
              events={choices}
              tireSets={tireSets}
              modifications={modifications}
              initial={{
                draft: {
                  occurredOn: event.occurredOn,
                  dateApproximate: event.occurredOnLatest !== null,
                  occurredOnLatest: event.occurredOnLatest ?? "",
                  category: "maintenance",
                  amount: "",
                  amountApproximate: false,
                  description: "",
                  eventId: event.id,
                  tireSetId: "",
                  modificationId: ""
                }
              }}
              label="Add expense to this event"
              variant="ghost"
              size="sm"
            />
          </div>
        )}
      </section>
      <AttachmentsSection
        vehicleId={vehicleId}
        data={attachmentPanel(files, { kind: "service_event", id: event.id })}
        recordLabel="this service event"
        id="attachments"
      />
      <p data-testid="record-source" className="mt-4 text-xs text-muted">
        {sourceLine(event.source, event.sourceReference)}
      </p>
      <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
        <EditEventLauncher
          context={context}
          eventId={event.id}
          initial={eventDraft(event)}
          linkedExpenseCount={event.expenses.length}
          expensesOnSameDate={
            event.expenses.filter(
              (expense) =>
                expense.occurredOn === event.occurredOn &&
                expense.occurredOnLatest === event.occurredOnLatest
            ).length
          }
        />
        <DeleteEventButton
          vehicleId={vehicleId}
          eventId={event.id}
          linkedExpenses={event.expenses.map(({ amountCents, amountPrecision }) => ({
            amountCents,
            amountPrecision
          }))}
          deletedFileCount={filesDeletedWith(files, [
            { kind: "service_event", id: event.id },
            ...event.expenses.map((expense) => ({ kind: "expense" as const, id: expense.id }))
          ])}
          listHref={listHref}
        />
      </div>
    </article>
  );
}

export default async function HistoryPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const principal = await requirePrincipal();
  const params = await searchParams;
  const vehicle = await vehicleService.selected(principal);
  if (!vehicle)
    return (
      <>
        <PageHeader title="History" icon={History} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings/garage">
              Settings
            </Link>{" "}
            to see its history.
          </CardContent>
        </Card>
      </>
    );

  const filter = parseHistoryFilter(params);
  const selectedKey = typeof params.entry === "string" ? params.entry : null;
  const [history, view, allEvents, files, tireSets, modifications, expenses] = await Promise.all([
    maintenanceService.historyPage(
      principal,
      vehicle.id,
      filter,
      { after: null, limit: HISTORY_PAGE_SIZE },
      selectedKey
    ),
    maintenanceService.view(principal, vehicle.id),
    maintenanceService.events(principal, vehicle.id),
    attachmentService.vehicleAttachments(principal, vehicle.id),
    tireService.tireSetChoices(principal, vehicle.id),
    modificationService.choices(principal, vehicle.id),
    // Refuel expenses are already excluded; only standalone fuel expenses count here.
    maintenanceService.expenses(principal, vehicle.id)
  ]);
  const hasStandaloneFuelExpenses = expenses.some((expense) => expense.category === "fuel");
  if (!history || !view || !files) return null;
  // The deep-linked entry is found in the whole filtered timeline, even beyond the first page.
  const selected = history.selected;
  const previousOwnerSelected =
    selected !== null &&
    selected.kind === "event" &&
    selected.event.ownershipScope === "previous_owner";
  const context = logContextFromView(view);
  const choices = eventChoices(allEvents.filter((event) => event.ownershipScope === "owner"));
  const scheduleNames = new Map(context.schedules.map((schedule) => [schedule.id, schedule.name]));
  const listHref = historyHref(filter);
  const filtered = activeHistoryFilterCount(filter) > 0;
  const hasPreviousOwners = history.previousOwnerEvents.length > 0;

  return (
    /*
     * From 1024 px the page fills the viewport below the main padding (2 rem + 2.5 rem): the
     * header, actions, filters and costs line keep their natural height and the two panes share
     * the rest (at least 28 rem, so short screens scroll the page instead of squashing them).
     */
    <div className="lg:flex lg:min-h-[calc(100dvh-4.5rem)] lg:flex-col">
      <PageHeader title="History" icon={History} />
      <div data-testid="page-actions" className={pageActionRowClassName}>
        <LogMaintenanceLauncher context={context} className={pageActionButtonClassName} />
        <ExpenseLauncher
          vehicleId={vehicle.id}
          today={view.today}
          events={choices}
          tireSets={tireSets}
          modifications={modifications}
          variant="outline"
          className={pageActionButtonClassName}
        />
      </div>

      <HistoryFilters activeCount={activeHistoryFilterCount(filter)} hidden={selected !== null}>
        <label className="block text-sm font-medium">
          Type
          <select name="type" className={fieldClassName} defaultValue={filter.type}>
            <option value="all">Events and expenses</option>
            <option value="events">Service events</option>
            <option value="expenses">Standalone expenses</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Category
          <select name="category" className={fieldClassName} defaultValue={filter.category ?? ""}>
            <option value="">All categories</option>
            {historyCategoryChoices(hasStandaloneFuelExpenses, filter.category).map((category) => (
              <option key={category.key} value={category.key}>
                {category.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          From
          <input
            type="date"
            name="from"
            className={fieldClassName}
            defaultValue={filter.from ?? ""}
          />
        </label>
        <label className="block text-sm font-medium">
          To
          <input type="date" name="to" className={fieldClassName} defaultValue={filter.to ?? ""} />
        </label>
        <div className="flex items-end gap-2">
          <button
            type="submit"
            className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Apply
          </button>
          {filtered ? (
            <Link
              href="/history"
              className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Reset
            </Link>
          ) : null}
        </div>
      </HistoryFilters>

      {/* The costs always summarise the whole filtered timeline, not only the loaded entries. */}
      <p data-testid="history-costs" className={cn("mb-4 text-sm", selected && "max-lg:hidden")}>
        {recordedCostsLine(history.costs)}
        <span className="text-muted">
          {" · "}
          {filtered ? "for the current filter" : "all dates and categories"}
        </span>
      </p>

      {history.totalCount === 0 && !hasPreviousOwners ? (
        <Card data-testid="history-empty">
          <CardContent className="p-5 text-sm text-muted">
            {filtered
              ? "No entries match these filters."
              : "No service events or expenses are recorded yet. Log maintenance or add an expense to start the history."}
          </CardContent>
        </Card>
      ) : (
        <div
          data-testid="history-panes"
          className="lg:relative lg:min-h-[28rem] lg:grow lg:basis-0"
        >
          {/*
           * Absolutely filling the grown wrapper gives both panes the same definite height from
           * 1024 px; each scrolls on its own. Each pane is also `relative`, so absolutely
           * positioned descendants (screen-reader-only text, file inputs) stay clipped inside it
           * instead of stretching the page. Below 1024 px the list and the detail stack (only one
           * is shown at a time), exactly as before.
           */}
          <div className="grid gap-4 lg:absolute lg:inset-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] lg:grid-rows-[minmax(0,1fr)]">
            <div
              data-testid="history-list-pane"
              className={cn(
                "min-w-0 space-y-4 lg:relative lg:overflow-y-auto lg:overscroll-contain lg:px-1 lg:pb-1",
                selected && "max-lg:hidden"
              )}
            >
              {history.totalCount === 0 ? (
                <Card data-testid="history-empty">
                  <CardContent className="p-5 text-sm text-muted">
                    {filtered
                      ? "No entries match these filters."
                      : "No service events or expenses of your own are recorded yet. Log maintenance or add an expense to start your history."}
                  </CardContent>
                </Card>
              ) : (
                <HistoryTimeline
                  key={listHref}
                  vehicleId={vehicle.id}
                  filter={filter}
                  initialRows={history.entries.map(historyRowView)}
                  initialNextCursor={history.nextCursor}
                  totalCount={history.totalCount}
                  version={history.version}
                  selectedKey={selected?.key ?? null}
                />
              )}
              {hasPreviousOwners ? (
                <PreviousOwnersSection
                  heading={previousOwnersHeading(history.previousOwnerEvents.length)}
                  defaultOpen={previousOwnerSelected}
                  rows={history.previousOwnerEvents.map((event) => ({
                    key: event.id,
                    href: historyHref(filter, `event:${event.id}`),
                    date: formatDateRange(event.occurredOn, event.occurredOnLatest),
                    km: eventKm(event),
                    performer: event.performer,
                    summary: eventSummary(event),
                    coverage: coverageLabel(event.coverage),
                    active: selected?.key === `event:${event.id}`
                  }))}
                />
              ) : null}
            </div>
            <HistoryDetailPane
              selectedKey={selected?.key ?? null}
              className={cn(
                "lg:relative lg:overflow-y-auto lg:overscroll-contain",
                !selected && "max-lg:hidden"
              )}
            >
              {selected ? (
                <>
                  <Link
                    href={listHref}
                    className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-accent lg:hidden"
                  >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                    Back to history
                  </Link>
                  {selected.kind === "event" ? (
                    <EventDetail
                      event={selected.event}
                      scheduleNames={scheduleNames}
                      vehicleId={vehicle.id}
                      today={view.today}
                      context={context}
                      choices={choices}
                      tireSets={tireSets}
                      modifications={modifications}
                      listHref={listHref}
                      files={files}
                    />
                  ) : (
                    <article
                      aria-labelledby="history-detail-heading"
                      data-testid="history-detail"
                      className="break-words"
                    >
                      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">
                        Expense
                      </p>
                      <h2 id="history-detail-heading" className="mt-1 text-xl font-semibold">
                        {expenseAmount(selected.expense)}
                      </h2>
                      <dl className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
                        <dt className="text-muted">Date</dt>
                        <dd>
                          {formatDateRange(
                            selected.expense.occurredOn,
                            selected.expense.occurredOnLatest
                          )}
                        </dd>
                        <dt className="text-muted">Category</dt>
                        <dd>{expenseCategoryLabel(selected.expense.category)}</dd>
                        <dt className="text-muted">Description</dt>
                        <dd className="break-words">
                          {selected.expense.description ?? "Not recorded"}
                        </dd>
                      </dl>
                      <AttachmentsSection
                        vehicleId={vehicle.id}
                        data={attachmentPanel(files, { kind: "expense", id: selected.expense.id })}
                        recordLabel="this expense"
                        id="attachments"
                      />
                      <p data-testid="record-source" className="mt-4 text-xs text-muted">
                        {sourceLine(selected.expense.source, selected.expense.sourceReference)}
                      </p>
                      <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
                        <ExpenseLauncher
                          vehicleId={vehicle.id}
                          today={view.today}
                          events={choices}
                          tireSets={tireSets}
                          modifications={modifications}
                          initial={{
                            id: selected.expense.id,
                            draft: expenseDraft(selected.expense)
                          }}
                          label="Edit expense"
                          variant="outline"
                          size="sm"
                        />
                        <DeleteExpenseButton
                          vehicleId={vehicle.id}
                          expenseId={selected.expense.id}
                          amount={{
                            amountCents: selected.expense.amountCents,
                            amountPrecision: selected.expense.amountPrecision
                          }}
                          deletedFileCount={filesDeletedWith(files, [
                            { kind: "expense", id: selected.expense.id }
                          ])}
                          afterHref={listHref}
                        />
                      </div>
                    </article>
                  )}
                </>
              ) : (
                <p data-testid="history-detail-prompt" className="text-sm text-muted">
                  Select an entry to see its details
                </p>
              )}
            </HistoryDetailPane>
          </div>
        </div>
      )}
    </div>
  );
}
